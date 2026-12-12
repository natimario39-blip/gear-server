// GEAR FURNITURE STUDIO — one-time database setup, run automatically when the server starts.
// Give the server the database OWNER connection string as DATABASE_ADMIN_URL (for example the one Neon shows).
// On first start it creates the tables, roles and security rules from schema.sql, gives the restricted
// login role gfs_api a strong password derived from the owner password, and creates the platform
// administrator from ADMIN_EMAIL / ADMIN_PASSWORD. The API itself then connects only as gfs_api.
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { Pool, configFromUrl } = require('./pg.js');

function splitSql(sql) {   // split on ; outside $$ blocks, quotes and comments
  const out = []; let cur = '', i = 0, dollar = false, q = false;
  while (i < sql.length) {
    const ch = sql[i], two = sql.slice(i, i + 2);
    if (!q && !dollar && two === '--') { const e = sql.indexOf('\n', i); i = e < 0 ? sql.length : e; continue; }
    if (!q && two === '$$') { dollar = !dollar; cur += two; i += 2; continue; }
    if (!dollar && ch === "'") q = !q;
    if (!q && !dollar && ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue; }
    cur += ch; i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function schemaSql() {
  for (const p of [path.join(__dirname, 'schema.sql'), path.join(__dirname, '../db/schema.sql')]) if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  throw new Error('schema.sql not found next to the server');
}
/** Use the direct (not pooled) endpoint: the API relies on per-transaction settings. Neon pooled hosts contain "-pooler". */
function directUrl(url) { const u = new URL(url); u.hostname = u.hostname.replace('-pooler.', '.'); return u.toString(); }
/** Stable strong password for gfs_api, derived from the owner password so no extra setting is needed. */
function apiPassword(adminUrl, explicit) {
  if (explicit) return explicit;
  const u = new URL(adminUrl);
  return 'Gfs' + crypto.createHmac('sha256', decodeURIComponent(u.password) || 'x').update('gfs_api|' + u.hostname + '|' + u.pathname).digest('base64url').slice(0, 40);
}
function apiUrlFrom(adminUrl, pw) { const u = new URL(directUrl(adminUrl)); u.username = 'gfs_api'; u.password = encodeURIComponent(pw); return u.toString(); }

async function ensureDatabase(opts) {
  const log = opts.log || (() => {});
  const adminUrl = directUrl(opts.adminUrl);
  const pool = new Pool(configFromUrl(adminUrl), 1);
  const c = await pool.acquire();
  try {
    const exists = (await c.query("SELECT to_regclass('gfs.workshops') IS NOT NULL AS ok")).rows[0].ok;
    if (!exists) {
      log('Database is empty — creating tables and security rules…');
      for (const stmt of splitSql(schemaSql())) await c.query(stmt);
      log('Database tables created.');
    }
    const pw = apiPassword(opts.adminUrl, opts.apiPassword);
    await c.query(`ALTER ROLE gfs_api LOGIN PASSWORD '${pw.replace(/'/g, "''")}'`);
    if (opts.adminEmail && opts.adminPassword) {
      if (String(opts.adminPassword).length < 10) log('ADMIN_PASSWORD is shorter than 10 characters — platform admin not created.');
      else {
        const email = String(opts.adminEmail).trim().toLowerCase();
        const have = await c.query('SELECT id FROM gfs.users WHERE email = $1', [email]);
        if (!have.rows.length) {
          await c.query('INSERT INTO gfs.users(email, full_name, password_hash, is_platform_admin) VALUES ($1, $2, $3, true)', [email, 'Platform admin', opts.hashPassword(opts.adminPassword)]);
          log('Platform administrator created: ' + email);
        } else await c.query('UPDATE gfs.users SET is_platform_admin = true WHERE id = $1', [have.rows[0].id]);
      }
    }
    return apiUrlFrom(opts.adminUrl, pw);
  } finally { pool.release(c); pool.end(); }
}

module.exports = { ensureDatabase, splitSql, directUrl, apiPassword, apiUrlFrom };
