// Minimal PostgreSQL client (protocol 3.0) with no dependencies.
// Supports TCP / Unix socket, optional TLS, trust / cleartext / MD5 / SCRAM-SHA-256 auth,
// parameterised queries (extended protocol, text format) and a small connection pool.
'use strict';
const net = require('node:net'), tls = require('node:tls'), crypto = require('node:crypto');

class PgError extends Error { constructor(f) { super(f.M || 'PostgreSQL error'); this.code = f.C; this.detail = f.D; this.severity = f.S; } }

function parseValue(oid, s) {
  if (s === null) return null;
  switch (oid) {
    case 16: return s === 't';
    case 20: case 21: case 23: case 26: return parseInt(s, 10);
    case 700: case 701: case 1700: return parseFloat(s);
    case 114: case 3802: return JSON.parse(s);
    case 1009: case 1015: return s === '{}' ? [] : s.slice(1, -1).split(',').map(x => x.replace(/^"|"$/g, ''));
    default: return s;
  }
}
function serialize(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 't' : 'f';
  if (Buffer.isBuffer(v)) return '\\x' + v.toString('hex');
  if (Array.isArray(v) && v.every(x => typeof x === 'string')) return '{' + v.map(x => '"' + x.replace(/(["\\])/g, '\\$1') + '"').join(',') + '}';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

class Connection {
  constructor(cfg) { this.cfg = cfg; this.buf = Buffer.alloc(0); this.queue = []; this.waiters = []; }
  async connect() {
    const c = this.cfg;
    let sock = await new Promise((res, rej) => { const s = c.socketPath ? net.connect({ path: c.socketPath }) : net.connect({ host: c.host || 'localhost', port: c.port || 5432 }); s.once('connect', () => res(s)); s.once('error', rej); });
    if (c.ssl) {
      sock.write(this.int32buf(8, 80877103));
      const ans = await new Promise(res => sock.once('data', d => res(String.fromCharCode(d[0]))));
      if (ans !== 'S') throw new Error('Server does not support TLS');
      sock = await new Promise((res, rej) => { const t = tls.connect({ socket: sock, servername: c.host, rejectUnauthorized: c.ssl !== 'no-verify' }); t.once('secureConnect', () => res(t)); t.once('error', rej); });
    }
    this.sock = sock;
    sock.on('data', d => { this.buf = Buffer.concat([this.buf, d]); this.drain(); });
    sock.on('error', e => this.fail(e)); sock.on('close', () => this.fail(new Error('connection closed')));
    const params = ['user', c.user, 'database', c.database, 'client_encoding', 'UTF8', 'application_name', 'gfs-api'];
    const body = Buffer.concat([this.int32buf(196608), ...params.map(p => Buffer.from(p + '\0')), Buffer.from('\0')]);
    sock.write(Buffer.concat([this.int32buf(body.length + 4), body]));
    await this.authenticate();
  }
  int32buf(...ns) { const b = Buffer.alloc(4 * ns.length); ns.forEach((n, i) => b.writeInt32BE(n, 4 * i)); return b; }
  msg(type, ...parts) { const body = Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p) : p)); const h = Buffer.alloc(5); h.write(type, 0); h.writeInt32BE(body.length + 4, 1); return Buffer.concat([h, body]); }
  drain() {
    while (this.buf.length >= 5) {
      const len = this.buf.readInt32BE(1); if (this.buf.length < len + 1) return;
      const m = { type: String.fromCharCode(this.buf[0]), body: this.buf.subarray(5, len + 1) }; this.buf = this.buf.subarray(len + 1);
      if (m.type === 'N' || m.type === 'S' || m.type === 'K' || m.type === 'A') continue;   // notices, parameter status, key data, notifications
      const w = this.waiters.shift(); if (w) w.res(m); else this.queue.push(m);
    }
  }
  fail(e) { this.dead = e; while (this.waiters.length) this.waiters.shift().rej(e); }
  next() { if (this.queue.length) return Promise.resolve(this.queue.shift()); if (this.dead) return Promise.reject(this.dead); return new Promise((res, rej) => this.waiters.push({ res, rej })); }
  errorFields(body) { const f = {}; let i = 0; while (i < body.length && body[i] !== 0) { const k = String.fromCharCode(body[i]); const e = body.indexOf(0, i + 1); f[k] = body.toString('utf8', i + 1, e); i = e + 1; } return f; }
  async authenticate() {
    const c = this.cfg; let scram = null;
    for (;;) {
      const m = await this.next();
      if (m.type === 'E') throw new PgError(this.errorFields(m.body));
      if (m.type === 'Z') return;
      if (m.type !== 'R') continue;
      const code = m.body.readInt32BE(0);
      if (code === 0) continue;
      if (code === 3) this.sock.write(this.msg('p', (c.password || '') + '\0'));
      else if (code === 5) { const salt = m.body.subarray(4, 8); const inner = crypto.createHash('md5').update((c.password || '') + c.user).digest('hex'); const outer = crypto.createHash('md5').update(Buffer.concat([Buffer.from(inner), salt])).digest('hex'); this.sock.write(this.msg('p', 'md5' + outer + '\0')); }
      else if (code === 10) {
        const nonce = crypto.randomBytes(18).toString('base64'); const first = 'n=*,r=' + nonce;
        scram = { nonce, first }; const data = Buffer.from('n,,' + first);
        this.sock.write(this.msg('p', 'SCRAM-SHA-256\0', this.int32buf(data.length), data));
      } else if (code === 11) {
        const sf = m.body.subarray(4).toString(); const a = Object.fromEntries(sf.split(',').map(x => [x[0], x.slice(2)]));
        if (!a.r.startsWith(scram.nonce)) throw new Error('SCRAM nonce mismatch');
        const salted = crypto.pbkdf2Sync(c.password || '', Buffer.from(a.s, 'base64'), +a.i, 32, 'sha256');
        const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
        const clientKey = hmac(salted, 'Client Key'), storedKey = crypto.createHash('sha256').update(clientKey).digest();
        const without = 'c=biws,r=' + a.r, auth = scram.first + ',' + sf + ',' + without;
        const sig = hmac(storedKey, auth), proof = Buffer.from(clientKey.map((b, i) => b ^ sig[i]));
        scram.serverKey = hmac(salted, 'Server Key'); scram.auth = auth;
        this.sock.write(this.msg('p', without + ',p=' + proof.toString('base64')));
      } else if (code === 12) {
        const v = m.body.subarray(4).toString().split('=').slice(1).join('=');
        const expect = crypto.createHmac('sha256', scram.serverKey).update(scram.auth).digest('base64');
        if (v !== expect) throw new Error('SCRAM server signature mismatch');
      } else throw new Error('Unsupported auth method ' + code);
    }
  }
  query(text, params = []) {
    const run = async () => {
      const vals = params.map(serialize);
      const bind = [Buffer.from('\0\0'), Buffer.from([0, 0]), (() => { const b = Buffer.alloc(2); b.writeInt16BE(vals.length); return b; })()];
      for (const v of vals) { if (v === null) bind.push(this.int32buf(-1)); else { const b = Buffer.from(v); bind.push(this.int32buf(b.length), b); } }
      bind.push(Buffer.from([0, 0]));
      this.sock.write(Buffer.concat([this.msg('P', '\0', text + '\0', Buffer.from([0, 0])), this.msg('B', ...bind), this.msg('D', 'P\0'), this.msg('E', '\0', this.int32buf(0)), this.msg('S')]));
      let fields = [], rows = [], err = null, command = '';
      for (;;) {
        const m = await this.next();
        if (m.type === 'T') { const n = m.body.readInt16BE(0); let i = 2; fields = []; for (let k = 0; k < n; k++) { const e = m.body.indexOf(0, i); const name = m.body.toString('utf8', i, e); i = e + 1; const oid = m.body.readInt32BE(i + 6); i += 18; fields.push({ name, oid }); } }
        else if (m.type === 'D') { const n = m.body.readInt16BE(0); let i = 2; const r = {}; for (let k = 0; k < n; k++) { const len = m.body.readInt32BE(i); i += 4; const s = len < 0 ? null : m.body.toString('utf8', i, i + len); if (len > 0) i += len; r[fields[k].name] = parseValue(fields[k].oid, s); } rows.push(r); }
        else if (m.type === 'C') command = m.body.toString('utf8', 0, m.body.length - 1);
        else if (m.type === 'E') err = new PgError(this.errorFields(m.body));
        else if (m.type === 'Z') { if (err) throw err; const rc = parseInt(command.split(' ').pop(), 10); return { rows, rowCount: isNaN(rc) ? rows.length : rc, command }; }
      }
    };
    const p = (this.chain || Promise.resolve()).then(run, run); this.chain = p.catch(() => {}); return p;
  }
  close() { try { this.sock.write(this.msg('X')); this.sock.end(); } catch (e) { } }
}

class Pool {
  constructor(cfg, size = 5) { this.cfg = cfg; this.size = size; this.idle = []; this.all = 0; this.waiting = []; }
  async acquire() {
    while (this.idle.length) { const c = this.idle.pop(); if (!c.dead) return c; this.all--; }
    if (this.all < this.size) { this.all++; const c = new Connection(this.cfg); try { await c.connect(); } catch (e) { this.all--; throw e; } return c; }
    return new Promise(res => this.waiting.push(res));
  }
  release(c) { if (c.dead) { this.all--; return; } const w = this.waiting.shift(); if (w) w(c); else this.idle.push(c); }
  async query(text, params) { const c = await this.acquire(); try { return await c.query(text, params); } finally { this.release(c); } }
  /** Run fn(client) inside BEGIN/COMMIT; rolls back on error. */
  async tx(fn) { const c = await this.acquire(); try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { try { await c.query('ROLLBACK'); } catch (e2) { } throw e; } finally { this.release(c); } }
  end() { this.idle.forEach(c => c.close()); this.idle = []; }
}

function configFromUrl(url) {
  const u = new URL(url);
  const cfg = { user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1), host: u.hostname, port: +u.port || 5432 };
  const host = u.searchParams.get('host'); if (host && host.startsWith('/')) { cfg.socketPath = host + '/.s.PGSQL.' + cfg.port; }
  const ssl = u.searchParams.get('sslmode'); if (ssl === 'require') cfg.ssl = 'no-verify'; if (ssl === 'verify-full') cfg.ssl = true;
  return cfg;
}
module.exports = { Pool, Connection, PgError, configFromUrl };
