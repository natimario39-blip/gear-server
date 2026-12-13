// GEAR FURNITURE STUDIO — cloud API (Node 20+, no dependencies).
// Environment: DATABASE_URL (role gfs_api), PORT, CORS_ORIGIN, NODE_ENV, SMS/EMAIL settings for password reset,
// GEMINI_API_KEY (+ optional GEMINI_MODEL, GEMINI_BASE_URL, AI_DAILY_LIMIT) for the AI assistant and photo-to-design.
'use strict';
const http = require('node:http'), crypto = require('node:crypto');
const { Pool, configFromUrl } = require('./pg.js');
const { createAI } = require('./ai.js');

const SYNC_COLLS = {             // collection -> permission needed to write it (mirrors core.js PERMS)
  customers: 'customers', projects: 'project', remnants: 'remnants', stock: 'inventory', materials: 'inventory', suppliers: 'inventory',
  movements: 'inventory', docs: 'quotes', payments: 'quotes', expenses: 'owner', machines: 'manager', catalog: 'inventory', settings: 'owner', workshop: 'owner'
};
const PERMS = {
  owner: ['*'], manager: ['design', 'production', 'inventory', 'remnants', 'customers', 'reports', 'quotes', 'project', 'manager'],
  designer: ['design', 'project'], cutter: ['remnants', 'project'], carpenter: ['project'], assembler: ['project'],
  storekeeper: ['inventory', 'remnants'], sales: ['customers', 'quotes', 'project'], installer: ['project']
};
const can = (role, perm) => { const p = PERMS[role] || []; return p.includes('*') || p.includes(perm); };
const ROLES = Object.keys(PERMS);

/* ---------------- passwords & tokens ---------------- */
function hashPassword(pw) { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }); return 'scrypt$' + salt.toString('base64') + '$' + h.toString('base64'); }
function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$'); if (alg !== 'scrypt') return false;
  const want = Buffer.from(h, 'base64'), got = crypto.scryptSync(pw, Buffer.from(s, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got);
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

function normPhone(s) { const d = String(s || '').replace(/[^\d+]/g, ''); const m = d.match(/^(?:\+?251|0)?([79]\d{8})$/); return m ? '+251' + m[1] : null; }
const validPassword = p => typeof p === 'string' && p.length >= 8 && p.length <= 128;

/* ---------------- HTTP helpers ---------------- */
class ApiError extends Error { constructor(status, code, message) { super(message || code); this.status = status; this.code = code; } }
const bad = (code, msg) => new ApiError(400, code, msg);
async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 5 * 1024 * 1024) throw new ApiError(413, 'too_large'); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { throw bad('invalid_json'); }
}

function createServer(opts) {
  const pool = opts.pool || new Pool(configFromUrl(opts.databaseUrl), opts.poolSize || 8);
  const dev = opts.env === 'development' || opts.env === 'test';
  const routes = [];
  const route = (method, path, handler, auth) => routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, auth });
  // rate limit for login / reset: 10 attempts per 10 minutes per key
  const hits = new Map();
  const recent = key => (hits.get(key) || []).filter(t => Date.now() - t < 600000);
  const limit = key => { const a = recent(key); a.push(Date.now()); hits.set(key, a); if (a.length > 10) throw new ApiError(429, 'too_many_attempts'); };   // counts every call
  const guardFails = key => { if (recent(key).length >= 10) throw new ApiError(429, 'too_many_attempts'); };                                            // counts failures only
  const recordFail = key => { const a = recent(key); a.push(Date.now()); hits.set(key, a); };

  /** Run fn inside a transaction as gfs_app for one workshop: Row-Level Security enforces the tenant boundary. */
  const asTenant = (ctx, fn) => pool.tx(async c => {
    await c.query('SET LOCAL ROLE gfs_app');
    await c.query("SELECT set_config('app.workshop_id', $1, true), set_config('app.user_id', $2, true)", [ctx.workshopId, ctx.userId]);
    return fn(c);
  });
  const asAdmin = fn => pool.tx(async c => { await c.query('SET LOCAL ROLE gfs_admin'); return fn(c); });

  async function authenticate(req) {
    const h = req.headers.authorization || ''; const tok = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!tok) throw new ApiError(401, 'no_token');
    const r = await pool.query('SELECT s.id, s.user_id, s.workshop_id, s.device_id, u.full_name, u.is_platform_admin FROM gfs.sessions s JOIN gfs.users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()', [sha(tok)]);
    if (!r.rows.length) throw new ApiError(401, 'invalid_session');
    const s = r.rows[0], ctx = { sessionId: s.id, userId: s.user_id, workshopId: s.workshop_id, deviceId: s.device_id, name: s.full_name, admin: s.is_platform_admin };
    if (ctx.workshopId) {
      const m = await asAdmin(c => c.query('SELECT role, active FROM gfs.memberships WHERE workshop_id = $1 AND user_id = $2', [ctx.workshopId, ctx.userId]));
      if (!m.rows.length || !m.rows[0].active) throw new ApiError(403, 'account_not_active');
      ctx.role = m.rows[0].role;
      const dv = await asAdmin(c => c.query('SELECT active FROM gfs.devices WHERE id = $1', [ctx.deviceId]));
      if (ctx.deviceId && (!dv.rows.length || !dv.rows[0].active)) throw new ApiError(401, 'device_removed');
    }
    return ctx;
  }
  const licenseOf = async ws => (await asAdmin(c => c.query('SELECT gfs.license_status($1) AS status, expires_at, max_devices FROM gfs.licenses WHERE workshop_id = $1', [ws]))).rows[0] || { status: 'Pending Payment' };

  /* ---------------- account ---------------- */
  route('POST', '/api/register', async (req, body) => {
    // short sign-up: workshop name + phone. A password is optional (needed only to sign in on another phone later).
    const workshopName = String(body.workshopName || '').trim().slice(0, 80), phone = normPhone(body.phone);
    const ownerName = String(body.ownerName || '').trim().slice(0, 80) || workshopName;
    if (!workshopName) throw bad('missing_fields');
    if (!phone) throw bad('phone_required');
    const password = body.password ? String(body.password) : null;
    if (password && !validPassword(password)) throw bad('weak_password', 'Password must be at least 8 characters');
    limit('reg:' + (req.socket.remoteAddress || ''));
    const ids = await pool.tx(async c => {
      const dup = await c.query('SELECT 1 FROM gfs.users WHERE phone = $1', [phone]);
      if (dup.rows.length) throw new ApiError(409, 'account_exists');
      const u = await c.query('INSERT INTO gfs.users(phone, email, full_name, password_hash) VALUES ($1,NULL,$2,$3) RETURNING id', [phone, ownerName, hashPassword(password || newToken())]);
      await c.query('SET LOCAL ROLE gfs_admin');
      const code = 'WS-' + String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      const w = await c.query('INSERT INTO gfs.workshops(code, name, phone) VALUES ($1,$2,$3) RETURNING id, code', [code, workshopName, phone]);
      await c.query("INSERT INTO gfs.licenses(workshop_id, state) VALUES ($1, 'pending_payment')", [w.rows[0].id]);
      await c.query('RESET ROLE'); await c.query('SET LOCAL ROLE gfs_app');
      await c.query("SELECT set_config('app.workshop_id', $1, true), set_config('app.user_id', $2, true)", [w.rows[0].id, u.rows[0].id]);
      await c.query("INSERT INTO gfs.memberships(workshop_id, user_id, role, active) VALUES ($1, $2, 'owner', true)", [w.rows[0].id, u.rows[0].id]);
      return { userId: u.rows[0].id, ws: { workshop_id: w.rows[0].id, code: w.rows[0].code, name: workshopName, role: 'owner', active: true } };
    });
    const out = await openSession({ id: ids.userId, full_name: ownerName, is_platform_admin: false }, ids.ws, body);
    return { status: 201, body: Object.assign(out, { workshopId: ids.ws.workshop_id, workshopCode: ids.ws.code, userId: ids.userId, hasPassword: !!password }) };
  });

  /** Device + 30-day session for a user in a workshop (shared by sign-in and sign-up). */
  async function openSession(u, m, body) {
    const token = newToken(); let deviceId = null;
    if (m) {
      const fp = String(body.device || 'unknown').slice(0, 120);
      deviceId = await asTenantRaw(m.workshop_id, u.id, async c => {
        const d = await c.query('SELECT id, active FROM gfs.devices WHERE workshop_id = $1 AND fingerprint = $2', [m.workshop_id, fp]);
        if (d.rows.length) { if (!d.rows[0].active) await c.query('UPDATE gfs.devices SET active = true, last_seen = now() WHERE id = $1', [d.rows[0].id]); else await c.query('UPDATE gfs.devices SET last_seen = now() WHERE id = $1', [d.rows[0].id]); return d.rows[0].id; }
        return (await c.query('INSERT INTO gfs.devices(workshop_id, fingerprint, label, registered_by, last_seen) VALUES ($1,$2,$3,$4, now()) RETURNING id', [m.workshop_id, fp, String(body.deviceLabel || fp).slice(0, 60), u.id])).rows[0].id;
      }).catch(e => { if (String(e.message).startsWith('DEVICE_LIMIT')) throw new ApiError(403, 'device_limit', 'This workshop already has 5 active devices'); throw e; });
    }
    await pool.query("INSERT INTO gfs.sessions(user_id, workshop_id, device_id, token_hash, expires_at) VALUES ($1,$2,$3,$4, now() + interval '30 days')", [u.id, m ? m.workshop_id : null, deviceId, sha(token)]);
    return { token, user: { id: u.id, name: u.full_name, admin: u.is_platform_admin }, workshop: m ? { id: m.workshop_id, code: m.code, name: m.name, role: m.role } : null, license: m ? await licenseOf(m.workshop_id) : null };
  }

  route('POST', '/api/login', async (req, body) => {
    const login = String(body.login || '').trim(); const phone = normPhone(login), email = login.includes('@') ? login.toLowerCase() : null;
    guardFails('login:' + login);
    const r = await pool.query('SELECT id, full_name, password_hash, is_platform_admin FROM gfs.users WHERE (phone = $1 AND $1 IS NOT NULL) OR (email = $2 AND $2 IS NOT NULL)', [phone, email]);
    if (!r.rows.length || !verifyPassword(String(body.password || ''), r.rows[0].password_hash)) { recordFail('login:' + login); throw new ApiError(401, 'wrong_login'); }
    const u = r.rows[0];
    const ms = (await asAdmin(c => c.query('SELECT m.workshop_id, m.role, m.active, w.code, w.name FROM gfs.memberships m JOIN gfs.workshops w ON w.id = m.workshop_id WHERE m.user_id = $1', [u.id]))).rows;
    let m = body.workshopCode ? ms.find(x => x.code === body.workshopCode) : ms[0];
    if (!m && !u.is_platform_admin) throw new ApiError(403, 'no_workshop');
    if (m && !m.active) throw new ApiError(403, 'account_not_active');
    return { body: await openSession(u, m, body) };
  });
  const asTenantRaw = (ws, uid, fn) => asTenant({ workshopId: ws, userId: uid }, fn);

  route('POST', '/api/logout', async (req, body, ctx) => { await pool.query('UPDATE gfs.sessions SET revoked_at = now() WHERE id = $1', [ctx.sessionId]); return { body: { ok: true } }; }, true);
  route('POST', '/api/account/password', async (req, body, ctx) => {
    if (!validPassword(body.password)) throw bad('weak_password', 'Password must be at least 8 characters');
    await pool.query('UPDATE gfs.users SET password_hash = $2 WHERE id = $1', [ctx.userId, hashPassword(String(body.password))]);
    return { body: { ok: true } };
  }, true);
  route('GET', '/api/me', async (req, body, ctx) => ({ body: { user: { id: ctx.userId, name: ctx.name, admin: ctx.admin }, workshopId: ctx.workshopId, role: ctx.role, license: ctx.workshopId ? await licenseOf(ctx.workshopId) : null } }), true);

  route('POST', '/api/password-reset/request', async (req, body) => {
    const login = String(body.login || '').trim(); limit('reset:' + login);
    const r = await pool.query('SELECT id FROM gfs.users WHERE phone = $1 OR email = $2', [normPhone(login), login.toLowerCase()]);
    const out = { body: { sent: false, message: 'If the account exists, a code has been sent.' } };
    if (!r.rows.length) return out;
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    await pool.query("INSERT INTO gfs.password_resets(user_id, code_hash, expires_at) VALUES ($1, $2, now() + interval '15 minutes')", [r.rows[0].id, sha(code)]);
    if (opts.sendCode) { await opts.sendCode(login, code); out.body.sent = true; }
    else if (dev) out.body.devCode = code;           // no SMS / email provider configured: the code is only revealed in development
    return out;
  });
  route('POST', '/api/password-reset/confirm', async (req, body) => {
    const login = String(body.login || '').trim(); limit('reset:' + login);
    if (!validPassword(body.password)) throw bad('weak_password');
    return pool.tx(async c => {
      const r = await c.query("SELECT pr.id, pr.user_id, pr.code_hash, pr.attempts FROM gfs.password_resets pr JOIN gfs.users u ON u.id = pr.user_id WHERE (u.phone = $1 OR u.email = $2) AND NOT pr.used AND pr.expires_at > now() ORDER BY pr.id DESC LIMIT 1", [normPhone(login), login.toLowerCase()]);
      if (!r.rows.length) throw bad('invalid_code');
      const pr = r.rows[0];
      if (pr.attempts >= 5 || sha(String(body.code || '')) !== pr.code_hash) { await c.query('UPDATE gfs.password_resets SET attempts = attempts + 1 WHERE id = $1', [pr.id]); throw bad('invalid_code'); }
      await c.query('UPDATE gfs.password_resets SET used = true WHERE id = $1', [pr.id]);
      await c.query('UPDATE gfs.users SET password_hash = $1 WHERE id = $2', [hashPassword(body.password), pr.user_id]);
      await c.query('UPDATE gfs.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [pr.user_id]);   // sign out everywhere
      return { body: { ok: true } };
    });
  });

  /* ---------------- staff (owner only) ---------------- */
  const ownerOnly = ctx => { if (ctx.role !== 'owner') throw new ApiError(403, 'owner_only'); };
  route('GET', '/api/staff', async (req, body, ctx) => { ownerOnly(ctx); return { body: (await asTenant(ctx, c => c.query('SELECT m.user_id, m.role, m.active, u.full_name, u.phone FROM gfs.memberships m JOIN gfs.users u ON u.id = m.user_id ORDER BY u.full_name'))).rows }; }, true);
  route('POST', '/api/staff', async (req, body, ctx) => {
    ownerOnly(ctx); const phone = normPhone(body.phone);
    if (!body.name || !phone || !ROLES.includes(body.role) || body.role === 'owner') throw bad('invalid_staff');
    if (!validPassword(body.password)) throw bad('weak_password');
    return pool.tx(async c => {
      let u = (await c.query('SELECT id FROM gfs.users WHERE phone = $1', [phone])).rows[0];
      if (!u) u = (await c.query('INSERT INTO gfs.users(phone, full_name, password_hash) VALUES ($1,$2,$3) RETURNING id', [phone, body.name, hashPassword(body.password)])).rows[0];
      await c.query('SET LOCAL ROLE gfs_app'); await c.query("SELECT set_config('app.workshop_id', $1, true), set_config('app.user_id', $2, true)", [ctx.workshopId, ctx.userId]);
      await c.query('INSERT INTO gfs.memberships(workshop_id, user_id, role, active) VALUES ($1,$2,$3,false) ON CONFLICT (workshop_id, user_id) DO UPDATE SET role = EXCLUDED.role', [ctx.workshopId, u.id, body.role]);
      return { status: 201, body: { userId: u.id, active: false } };
    });
  }, true);
  route('POST', '/api/staff/:uid/(?<act>activate|deactivate)', async (req, body, ctx, prm) => {
    ownerOnly(ctx); if (prm.uid === ctx.userId) throw bad('cannot_change_self');
    const r = await asTenant(ctx, c => c.query('UPDATE gfs.memberships SET active = $1 WHERE user_id = $2 AND role <> \'owner\'', [prm.act === 'activate', prm.uid]));
    if (!r.rowCount) throw new ApiError(404, 'not_found');
    if (prm.act === 'deactivate') await pool.query('UPDATE gfs.sessions SET revoked_at = now() WHERE user_id = $1 AND workshop_id = $2 AND revoked_at IS NULL', [prm.uid, ctx.workshopId]);
    return { body: { ok: true } };
  }, true);
  route('GET', '/api/devices', async (req, body, ctx) => ({ body: (await asTenant(ctx, c => c.query('SELECT id, label, active, last_seen FROM gfs.devices ORDER BY created_at'))).rows }), true);
  route('POST', '/api/devices/:id/remove', async (req, body, ctx, prm) => {
    ownerOnly(ctx);
    await asTenant(ctx, c => c.query('UPDATE gfs.devices SET active = false WHERE id = $1', [prm.id]));
    await pool.query('UPDATE gfs.sessions SET revoked_at = now() WHERE device_id = $1 AND revoked_at IS NULL', [prm.id]);
    return { body: { ok: true } };
  }, true);

  /* ---------------- subscription ---------------- */
  const MONTHLY = Math.max(1, Number(opts.monthlyPrice) || 1500);
  const PLAN_LIST = [{ months: 1, discountPct: 0 }, { months: 3, discountPct: 5 }, { months: 6, discountPct: 10 }, { months: 12, discountPct: 15 }]
    .map(p => Object.assign({}, p, { amount: Math.round(MONTHLY * p.months * (1 - p.discountPct / 100)) }));
  route('GET', '/api/plans', async () => ({ body: { plans: PLAN_LIST, monthly: MONTHLY, payTo: String(opts.payTo || '') } }));
  route('GET', '/api/license', async (req, body, ctx) => ({ body: await licenseOf(ctx.workshopId) }), true);
  route('POST', '/api/payments', async (req, body, ctx) => {
    ownerOnly(ctx);
    const months = +body.months, plan = PLAN_LIST.find(p => p.months === months), amount = plan ? plan.amount : 0;   // the price is set here, never by the phone
    const method = String(body.method || 'telebirr').toLowerCase(), reference = String(body.reference || '').trim();
    if (!plan || !reference || !['telebirr', 'bank transfer'].includes(method)) throw bad('invalid_payment');
    const r = await asTenant(ctx, c => c.query("INSERT INTO gfs.subscription_payments(workshop_id, amount_etb, months, method, reference) VALUES ($1,$2,$3,$4,$5) RETURNING id, status", [ctx.workshopId, amount, months, method, reference.slice(0, 80)]))
      .catch(e => { if (e.code === '23505') throw new ApiError(409, 'duplicate_reference'); throw e; });
    return { status: 201, body: Object.assign(r.rows[0], { note: 'Waiting for verification. Payments are never activated automatically unless a provider API is configured.' }) };
  }, true);
  /* platform administrator */
  const adminOnly = ctx => { if (!ctx.admin) throw new ApiError(403, 'admin_only'); };
  route('GET', '/api/admin/payments', async (req, body, ctx) => { adminOnly(ctx); return { body: (await asAdmin(c => c.query("SELECT p.id, p.amount_etb, p.months, p.method, p.reference, p.status, p.created_at, w.code, w.name, w.phone FROM gfs.subscription_payments p JOIN gfs.workshops w ON w.id = p.workshop_id ORDER BY p.created_at DESC LIMIT 200"))).rows }; }, true);
  route('POST', '/api/admin/payments/:id/approve', async (req, body, ctx, prm) => { adminOnly(ctx); await asAdmin(c => c.query('SELECT gfs.approve_payment($1, $2)', [prm.id, ctx.userId])); return { body: { ok: true } }; }, true);
  route('POST', '/api/admin/payments/:id/reject', async (req, body, ctx, prm) => { adminOnly(ctx); await asAdmin(async c => { await c.query("UPDATE gfs.subscription_payments SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), note = $3 WHERE id = $1 AND status = 'submitted'", [prm.id, ctx.userId, String(body.note || '').slice(0, 200)]); await c.query("INSERT INTO gfs.admin_audit(admin_id, action, detail) VALUES ($1, 'reject_payment', $2)", [ctx.userId, { payment: prm.id }]); }); return { body: { ok: true } }; }, true);
  route('POST', '/api/admin/workshops/:id/(?<act>suspend|unsuspend)', async (req, body, ctx, prm) => { adminOnly(ctx); await asAdmin(async c => { await c.query("UPDATE gfs.licenses SET state = $2, updated_at = now() WHERE workshop_id = $1", [prm.id, prm.act === 'suspend' ? 'suspended' : 'active']); await c.query('INSERT INTO gfs.admin_audit(admin_id, action, workshop_id) VALUES ($1, $2, $3)', [ctx.userId, prm.act, prm.id]); }); return { body: { ok: true } }; }, true);

  /* ---------------- sync ---------------- */
  route('POST', '/api/sync/push', async (req, body, ctx) => {
    const changes = Array.isArray(body.changes) ? body.changes.slice(0, 500) : [];
    const lic = await licenseOf(ctx.workshopId);
    if (!['Active', 'Expiring Soon'].includes(lic.status)) throw new ApiError(402, 'license_inactive', 'Subscription is ' + lic.status);
    const results = [];
    await asTenant(ctx, async c => {
      for (const ch of changes) {
        const perm = SYNC_COLLS[ch.coll];
        if (!perm || typeof ch.id !== 'string' || ch.id.length > 80) { results.push({ coll: ch.coll, id: ch.id, status: 'rejected', reason: 'unknown_collection' }); continue; }
        if (!can(ctx.role, perm)) { results.push({ coll: ch.coll, id: ch.id, status: 'forbidden' }); continue; }
        const del = ch.action === 'delete', base = ch.baseVersion | 0;
        await c.query('SAVEPOINT s');
        try {
          if (!base) {
            const r = await c.query('INSERT INTO gfs.sync_records(workshop_id, coll, id, data, deleted, updated_by) VALUES (current_setting(\'app.workshop_id\')::uuid, $1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING version, updated_at', [ch.coll, ch.id, del ? null : ch.data, del, ctx.userId]);
            if (r.rows.length) { results.push({ coll: ch.coll, id: ch.id, status: 'ok', version: r.rows[0].version }); await c.query('RELEASE SAVEPOINT s'); continue; }
          } else {
            const r = await c.query('UPDATE gfs.sync_records SET data = $4, deleted = $5, updated_by = $6, updated_at = clock_timestamp() WHERE coll = $1 AND id = $2 AND version = $3 RETURNING version', [ch.coll, ch.id, base, del ? null : ch.data, del, ctx.userId]);
            if (r.rows.length) { results.push({ coll: ch.coll, id: ch.id, status: 'ok', version: r.rows[0].version }); await c.query('RELEASE SAVEPOINT s'); continue; }
          }
          // nothing written: someone else changed it first. Never overwrite silently.
          const cur = await c.query('SELECT version, data, deleted FROM gfs.sync_records WHERE coll = $1 AND id = $2', [ch.coll, ch.id]);
          await c.query('INSERT INTO gfs.sync_conflicts(workshop_id, tbl, row_id, client_version, server_version, client_data, server_data) VALUES (current_setting(\'app.workshop_id\')::uuid, $1, gen_random_uuid(), $2, $3, $4, $5)', [ch.coll + ':' + ch.id, base, cur.rows[0] ? cur.rows[0].version : null, ch.data || null, cur.rows[0] ? cur.rows[0].data : null]);
          results.push({ coll: ch.coll, id: ch.id, status: 'conflict', server: cur.rows[0] || null });
          await c.query('RELEASE SAVEPOINT s');
        } catch (e) { await c.query('ROLLBACK TO SAVEPOINT s'); results.push({ coll: ch.coll, id: ch.id, status: 'error', reason: e.code === '42501' ? 'license_inactive' : 'server_error' }); if (opts.log) opts.log(e); }
      }
    });
    return { body: { results } };
  }, true);
  route('GET', '/api/sync/pull', async (req, body, ctx, prm, url) => {
    const since = url.searchParams.get('since') || '1970-01-01T00:00:00Z';
    const r = await asTenant(ctx, c => c.query("SELECT coll, id, version, data, deleted, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS updated_at FROM gfs.sync_records WHERE updated_at > $1::timestamptz ORDER BY updated_at LIMIT 2000", [since]));
    return { body: { records: r.rows, cursor: r.rows.length ? r.rows[r.rows.length - 1].updated_at : since, more: r.rows.length === 2000 } };
  }, true);

  /* ---------------- AI (Gemini): assistant and photo-to-design ---------------- */
  const ai = opts.ai || createAI({ apiKey: opts.geminiKey, model: opts.geminiModel, baseUrl: opts.geminiBaseUrl });
  const aiUse = new Map(), aiDaily = opts.aiDailyLimit || 100;
  const aiGate = async ctx => {
    if (!ai.enabled) throw new ApiError(503, 'ai_not_configured', 'The AI key is not set on the server');
    const lic = await licenseOf(ctx.workshopId);
    if (!['Active', 'Expiring Soon'].includes(lic.status)) throw new ApiError(402, 'license_inactive', 'Subscription is ' + lic.status);
    const key = ctx.workshopId + ':' + new Date().toISOString().slice(0, 10), n = (aiUse.get(key) || 0) + 1;
    if (n > aiDaily) throw new ApiError(429, 'ai_daily_limit', 'Daily AI limit reached for this workshop');
    aiUse.set(key, n);
  };
  const aiErr = e => { const m = { ai_busy: [429, 'ai_busy'], ai_not_configured: [503, 'ai_not_configured'], ai_unreachable: [502, 'ai_unreachable'], ai_bad_answer: [502, 'ai_bad_answer'] }[e.code] || [502, 'ai_failed']; if (opts.log) opts.log(e); return new ApiError(m[0], m[1], e.message); };
  route('GET', '/api/ai/status', async (req, body, ctx) => ({ body: { enabled: ai.enabled, model: ai.enabled ? ai.model : null, dailyLimit: aiDaily } }), true);
  route('POST', '/api/ai/chat', async (req, body, ctx) => {
    if (!Array.isArray(body.messages) || !body.messages.length) throw bad('messages_required');
    await aiGate(ctx);
    try { return { body: { text: await ai.chat(body.messages, body.context || null, body.lang) } }; } catch (e) { throw aiErr(e); }
  }, true);
  route('POST', '/api/ai/photo', async (req, body, ctx) => {
    const img = String(body.image || '').replace(/^data:image\/[a-z+]+;base64,/i, '');
    if (!img || img.length < 100 || !/^[A-Za-z0-9+/=]+$/.test(img)) throw bad('image_required');
    if (!can(ctx.role, 'design')) throw new ApiError(403, 'forbidden');
    await aiGate(ctx);
    const known = body.known && Number(body.known.mm) > 0 ? { kind: ['height', 'width', 'depth'].includes(body.known.kind) ? body.known.kind : 'height', mm: Math.min(10000, Number(body.known.mm)) } : null;
    try { return { body: await ai.photoToDesign(img, 'image/jpeg', known, body.note, body.lang) }; } catch (e) { throw aiErr(e); }
  }, true);
  const imgOf = body => { const img = String(body.image || '').replace(/^data:image\/[a-z+]+;base64,/i, ''); if (!img || img.length < 100 || !/^[A-Za-z0-9+/=]+$/.test(img)) throw bad('image_required'); return img; };
  route('POST', '/api/ai/recheck', async (req, body, ctx) => {
    const img = imgOf(body);
    if (!can(ctx.role, 'design')) throw new ApiError(403, 'forbidden');
    if (!Array.isArray(body.pieces) || !body.pieces.length) throw bad('pieces_required');
    await aiGate(ctx);
    try { return { body: await ai.recheck(img, 'image/jpeg', body.pieces, body.lang) }; } catch (e) { throw aiErr(e); }
  }, true);
  route('POST', '/api/ai/room', async (req, body, ctx) => {
    const img = imgOf(body);
    if (!can(ctx.role, 'design')) throw new ApiError(403, 'forbidden');
    if (!Array.isArray(body.items) || !body.items.length) throw bad('items_required');
    await aiGate(ctx);
    try { return { body: await ai.roomPlace(img, 'image/jpeg', body.items, Number(body.wallMm) || 0, body.lang) }; } catch (e) { throw aiErr(e); }
  }, true);

  route('GET', '/api/health', async () => { await pool.query('SELECT 1'); return { body: { ok: true } }; });

  const server = http.createServer(async (req, res) => {
    const origin = opts.corsOrigin || '*';
    res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const url = new URL(req.url, 'http://x');
    try {
      const rt = routes.find(r => r.method === req.method && r.re.test(url.pathname));
      if (!rt) throw new ApiError(404, 'not_found');
      const prm = (url.pathname.match(rt.re) || {}).groups || {};
      const body = req.method === 'POST' ? await readJson(req) : {};
      const ctx = rt.auth ? await authenticate(req) : null;
      const out = await rt.handler(req, body, ctx, prm, url);
      res.writeHead(out.status || 200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(out.body));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 500;
      if (status === 500 && opts.log) opts.log(e);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: e instanceof ApiError ? e.code : 'server_error', message: e instanceof ApiError ? e.message : undefined }));
    }
  });
  server.pool = pool;
  return server;
}

module.exports = { createServer, hashPassword, verifyPassword, normPhone };

if (require.main === module) {
  const env = process.env, log = m => console.log(new Date().toISOString(), m);
  (async () => {
    let dbUrl = env.DATABASE_URL;
    if (env.DATABASE_ADMIN_URL) {
      // first start (and every start): make sure tables, roles and the platform admin exist, then connect as gfs_api
      const { ensureDatabase } = require('./setup.js');
      dbUrl = await ensureDatabase({ adminUrl: env.DATABASE_ADMIN_URL, apiPassword: env.GFS_API_PASSWORD, adminEmail: env.ADMIN_EMAIL, adminPassword: env.ADMIN_PASSWORD, hashPassword, log });
    }
    if (!dbUrl) { console.error('Set DATABASE_ADMIN_URL (or DATABASE_URL) — see README'); process.exit(1); }
    const s = createServer({ databaseUrl: dbUrl, env: env.NODE_ENV, corsOrigin: env.CORS_ORIGIN, log: e => console.error(e),
      geminiKey: env.GEMINI_API_KEY, geminiModel: env.GEMINI_MODEL, geminiBaseUrl: env.GEMINI_BASE_URL, aiDailyLimit: +env.AI_DAILY_LIMIT || 100, monthlyPrice: +env.MONTHLY_PRICE_ETB || 1500, payTo: env.PAY_TO || '' });
    if (!env.GEMINI_API_KEY) log('AI assistant is off: set GEMINI_API_KEY to turn it on');
    s.listen(+env.PORT || 8080, '0.0.0.0', () => log('Gear Furniture Studio API on port ' + (+env.PORT || 8080)));
  })().catch(e => { console.error('Start-up failed:', e.message); process.exit(1); });
}
