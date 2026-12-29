import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createApp } from '../lib/app.mjs';
import { openTurso } from '../lib/db.mjs';
// Stands in for Turso: the same requests and answers over real SQLite, one writer at a time, and with
// links between tables switched off. `npm test` runs every test twice, once with WIFQ_TEST=turso.
export const online = process.env.WIFQ_TEST === 'turso';
export function fakeTurso(path = ':memory:') {
  const raw = new DatabaseSync(path), lines = new Map(); let owner = null, calls = 0, breakAt = 0;
  raw.exec('PRAGMA foreign_keys=OFF; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON');
  const out = (v) => v === null ? { type: 'null' } : typeof v === 'number' ? { type: 'integer', value: String(v) } : typeof v === 'string' ? { type: 'text', value: v } : { type: 'blob', base64: Buffer.from(v).toString('base64').replace(/=+$/, '') };
  const back = (v) => { if (v.type === 'integer' && typeof v.value !== 'string') throw Error('integers must be text'); return v.type === 'null' ? null : v.type === 'integer' ? Number(v.value) : v.type === 'blob' ? Buffer.from(v.base64, 'base64') : v.value; };
  const busy = () => Object.assign(new Error('SQLite error: database is locked'), { code: 'SQLITE_BUSY' });
  function execute(id, { sql, args = [] }) {
    if (owner && owner !== id) throw busy();
    const s = raw.prepare(sql), cols = s.columns(), a = args.map(back); let rows = [], n = 0;
    if (cols.length) rows = s.all(...a).map((r) => cols.map((c) => out(r[c.name]))); else n = Number(s.run(...a).changes);
    if (/^BEGIN/.test(sql)) owner = id; if (/^(COMMIT|ROLLBACK)/.test(sql)) owner = null;
    return { cols: cols.map((c) => ({ name: c.name, decltype: null })), rows, affected_row_count: n, last_insert_rowid: null };
  }
  const send = async (url, o) => {
    if (url.href !== 'https://test.turso.io/v2/pipeline' || o.headers.authorization !== 'Bearer key') return new Response('{"error":"no"}', { status: 401 });
    if (++calls === breakAt) return new Response('gateway down', { status: 502 });
    await new Promise((r) => setImmediate(r));
    const { baton, requests } = JSON.parse(o.body), id = baton ? lines.get(baton) : randomUUID();
    if (!id) return new Response('{"message":"unknown baton"}', { status: 400 });
    lines.delete(baton); let open = true;
    const results = requests.map((r) => {
      if (r.type === 'close') { if (owner === id) { raw.exec('ROLLBACK'); owner = null; } open = false; return { type: 'ok', response: { type: 'close' } }; }
      try { return { type: 'ok', response: { type: 'execute', result: execute(id, r.stmt) } }; } catch (e) { return { type: 'error', error: { message: e.message, code: e.code } }; }
    });
    const next = open ? randomUUID() : null; if (open) lines.set(next, id);
    return Response.json({ baton: next, base_url: null, results });
  };
  // A second, separate connection to the same data, as another Vercel copy would have.
  const connect = () => Object.assign(openTurso('libsql://test.turso.io', 'key', { send }), { raw, close: () => raw.close() });
  return { raw, send, connect, calls: () => calls, fail: (n) => { breakAt = calls + n; }, drop: () => { if (owner) { raw.exec('ROLLBACK'); owner = null; } } };
}
export const testApp = ({ dbPath, ...o }) => createApp({ ...(online ? { db: fakeTurso(dbPath).connect(), wait: true } : { dbPath }), ...o });
