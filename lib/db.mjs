import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
// Where everything is stored: a file on this computer or server, or a Turso database online
// (for hosts without a permanent disk, such as Vercel). Both run the same SQL.
// tx() runs one action from start to finish with nothing else in between: all of it is saved, or none.
export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS person(id TEXT PRIMARY KEY, phone_mac TEXT NOT NULL, phone BLOB NOT NULL,
    gender TEXT, details BLOB, answers BLOB, complete INTEGER NOT NULL DEFAULT 0,
    code TEXT UNIQUE, code_until INTEGER, seen INTEGER NOT NULL, prefs BLOB, paused INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS otp(phone_mac TEXT PRIMARY KEY, hash TEXT NOT NULL, until INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS session(hash TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES person ON DELETE CASCADE, until INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS pair(id TEXT PRIMARY KEY, low TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    high TEXT NOT NULL REFERENCES person ON DELETE CASCADE, asker TEXT NOT NULL, note BLOB, shown_code TEXT,
    state TEXT NOT NULL, score INTEGER, at INTEGER NOT NULL, detail BLOB, UNIQUE(low, high));
  CREATE TABLE IF NOT EXISTS device(mac TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    session TEXT NOT NULL, address BLOB NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS block(mine TEXT NOT NULL, theirs TEXT NOT NULL, PRIMARY KEY(mine, theirs));
  CREATE TABLE IF NOT EXISTS report(id TEXT PRIMARY KEY, at INTEGER NOT NULL, about TEXT NOT NULL, by_mac TEXT NOT NULL, body BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS stopped(mac TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS hit(name TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS meta(name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS hit_name ON hit(name, at);
  CREATE INDEX IF NOT EXISTS pair_high ON pair(high)`;
const PHONE_INDEX = 'CREATE INDEX IF NOT EXISTS person_phone ON person(phone_mac)';
const inside = new AsyncLocalStorage(); // the action that is running now
const now = () => inside.getStore() ?? (() => { throw new Error('Database used outside tx()'); })();
const ask = { get: (sql, ...a) => now().get(sql, a), all: (sql, ...a) => now().all(sql, a), run: (sql, ...a) => now().run(sql, a) };

export const openDb = (env, path) => env.TURSO_DATABASE_URL ? openTurso(env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN) : openFile(path);

export function openFile(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000; ${SCHEMA}`);
  const add = (table, name, type) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`); };
  add('pair', 'detail', 'BLOB'); add('person', 'prefs', 'BLOB'); add('person', 'paused', 'INTEGER NOT NULL DEFAULT 0');
  // Older files allowed only one profile per number. SQLite can drop that rule only by copying the table.
  if (/phone_mac TEXT UNIQUE/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name='person'").get().sql)) {
    const cols = 'id, phone_mac, phone, gender, details, answers, complete, code, code_until, seen, prefs, paused';
    db.exec(`PRAGMA foreign_keys=OFF; BEGIN;
      CREATE TABLE person_new(id TEXT PRIMARY KEY, phone_mac TEXT NOT NULL, phone BLOB NOT NULL, gender TEXT, details BLOB, answers BLOB,
        complete INTEGER NOT NULL DEFAULT 0, code TEXT UNIQUE, code_until INTEGER, seen INTEGER NOT NULL, prefs BLOB, paused INTEGER NOT NULL DEFAULT 0);
      INSERT INTO person_new(${cols}) SELECT ${cols} FROM person; DROP TABLE person; ALTER TABLE person_new RENAME TO person; COMMIT; PRAGMA foreign_keys=ON;`);
  }
  db.exec(PHONE_INDEX);
  const q = { get: async (sql, a) => db.prepare(sql).get(...a), all: async (sql, a) => db.prepare(sql).all(...a), run: async (sql, a) => Number(db.prepare(sql).run(...a).changes) };
  let last = Promise.resolve();
  return {
    ...ask, raw: db, start: async () => {}, close: () => db.close(),
    // keep(error) says whether what was saved before an error stays, such as the count of wrong codes.
    tx(fn, { keep = () => false } = {}) {
      const turn = last.then(async () => {
        db.exec('BEGIN IMMEDIATE');
        try { const out = await inside.run(q, fn); db.exec('COMMIT'); return out; }
        catch (e) { if (db.isTransaction) db.exec(keep(e) ? 'COMMIT' : 'ROLLBACK'); throw e; }
      });
      last = turn.catch(() => {});
      return turn;
    },
  };
}

// Turso's HTTP address: one open transaction is a chain of requests, each carrying the last one's "baton".
const LONGEST = 4000; // Turso ends a transaction after 5 seconds; stop before that
const pack = (v) => v === null || v === undefined ? { type: 'null' } : typeof v === 'number' ? (Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'float', value: v })
  : typeof v === 'string' ? { type: 'text', value: v } : { type: 'blob', base64: Buffer.from(v).toString('base64') };
const unpack = (v) => v.type === 'null' ? null : v.type === 'integer' ? Number(v.value) : v.type === 'blob' ? Buffer.from(v.base64, 'base64') : v.value;
const failed = (e) => Object.assign(new Error(`Database: ${String(e?.message ?? 'no answer').slice(0, 200)}`), { busy: /busy|locked|conflict/i.test(`${e?.code} ${e?.message}`) });

export function openTurso(address, token, { send = fetch } = {}) {
  const home = new URL(address.replace(/^libsql:/, 'https:'));
  if (home.protocol !== 'https:' && home.hostname !== '127.0.0.1') throw new Error('TURSO_DATABASE_URL must start with libsql:// or https://');
  function line() {
    let baton = null, base = home;
    return async (...requests) => {
      const res = await send(new URL('/v2/pipeline', base), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify({ baton, requests }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.results) throw failed(data ?? { message: `HTTP ${res.status}` });
      baton = data.baton;
      if (data.base_url) { const next = new URL(data.base_url); if (next.hostname === home.hostname || next.hostname.endsWith('.turso.io')) base = next; } // the token goes nowhere else
      return data.results.map((r) => { if (r.type !== 'ok') throw failed(r.error); return r.response.result; });
    };
  }
  const one = (sql, args = []) => ({ type: 'execute', stmt: { sql, args: args.map(pack) } }), end = { type: 'close' };
  async function attempt(fn, keep, begin) {
    const go = line(), since = Date.now();
    await go(one(begin));
    const exec = async (sql, args) => {
      if (Date.now() - since > LONGEST) throw new Error('Database: this took too long');
      return (await go(one(sql, args)))[0];
    };
    const all = async (sql, a) => { const r = await exec(sql, a); return r.rows.map((row) => Object.fromEntries(row.map((v, i) => [r.cols[i].name, unpack(v)]))); };
    const q = { all, get: async (sql, a) => (await all(sql, a))[0], run: async (sql, a) => (await exec(sql, a)).affected_row_count };
    let out;
    try { out = await inside.run(q, fn); }
    catch (e) { const kept = keep(e); await go(one(kept ? 'COMMIT' : 'ROLLBACK'), end).catch((x) => { if (kept) throw x; }); throw e; }
    await go(one('COMMIT'), end);
    return out;
  }
  return {
    ...ask, close() {},
    async start() { await line()(...[...SCHEMA.split(';'), PHONE_INDEX].map((s) => one(s.trim())), end); },
    // Two people saving at the same moment: one waits a little and does the whole action again.
    async tx(fn, { keep = () => false, read = false } = {}) {
      for (let i = 0; ; i++) {
        try { return await attempt(fn, keep, read && !i ? 'BEGIN' : 'BEGIN IMMEDIATE'); }
        catch (e) { if (!e.busy || i >= 7) throw e; await new Promise((r) => setTimeout(r, 30 * 2 ** i * (.5 + Math.random()))); }
      }
    },
  };
}
