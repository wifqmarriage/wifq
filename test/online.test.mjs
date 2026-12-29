import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createApp } from '../lib/app.mjs';
import { openTurso } from '../lib/db.mjs';
import { QUESTIONS } from '../lib/questions.mjs';
import { fakeTurso } from './turso.mjs';

const answers = Object.fromEntries(QUESTIONS.map((q) => [q.id, [q.multi ? 1 : 0, 1, ...(q.fact ? [2 ** q.options.length - 1] : [])]]));
function setup() {
  const base = fakeTurso(), master = randomBytes(32), codes = new Map(); let t = 1_800_000_000_000;
  const copy = () => createApp({ db: base.connect(), master, now: () => t, wait: true, sendOtp: async (p, c) => { codes.set(p, c); } });
  const join = async (app, phone, gender) => { await app.requestOtp({ phone }, phone); const k = await app.verifyOtp({ phone, code: codes.get(`91${phone}`) }, phone);
    await app.saveProfile(k, { gender, name: 'Secretname', place: 'Kozhikode', relation: 'Father', adult: true }); await app.saveAnswers(k, { answers }); return k; };
  return { base, copy, join, tick: (ms) => { t += ms; }, count: (table) => base.raw.prepare(`SELECT count(*) n FROM ${table}`).get().n };
}
test('two copies of the site at once: nothing is lost, and every person gets their own code', async () => {
  const s = setup(), a = s.copy(), b = s.copy();
  const all = await Promise.all(['01', '02', '03', '04', '05', '06'].map((n, i) => s.join(i % 2 ? a : b, `90000000${n}`, i % 2 ? 'boy' : 'girl')));
  const seen = await Promise.all(all.map((k) => a.state(k)));
  assert.ok(seen.every((x) => x.complete && x.code)); assert.equal(new Set(seen.map((x) => x.code)).size, 6);
  const tries = await Promise.allSettled([a, b, a, b].map((x) => x.ask(all[1], { code: seen[0].code }, 'x')));
  assert.equal(tries.filter((x) => x.status === 'fulfilled').length, 1); assert.equal(s.count('pair'), 1); // the same request four times at once counts once
});
test('wrong codes are counted across copies and restarts', async () => {
  const s = setup(), a = s.copy(), boy = await s.join(a, '9000000001', 'boy');
  for (let i = 0; i < 5; i++) await assert.rejects(s.copy().ask(boy, { code: 'nope' }, `ip${i}`), /does not work/);
  await assert.rejects(a.ask(boy, { code: 'nope' }, 'other'), /Too many wrong/);
  s.tick(3_600_001); await assert.rejects(a.ask(boy, { code: 'nope' }, 'other'), /does not work/);
});
test('if the connection breaks halfway, nothing half-done is saved', async () => {
  const s = setup(), a = s.copy(), k = await s.join(a, '9000000001', 'girl'), before = (await a.state(k)).code;
  for (const at of [2, 3, 4, 5]) { s.base.fail(at); await assert.rejects(a.changeCode(k), /Database/); s.base.drop(); }
  assert.equal((await a.state(k)).code, before); await a.changeCode(k); assert.notEqual((await a.state(k)).code, before);
});
test('deleting removes everything, also where the database does not do it by itself', async () => {
  const s = setup(), a = s.copy(), boy = await s.join(a, '9000000001', 'boy'), girl = await s.join(a, '9000000002', 'girl');
  await a.ask(boy, { code: (await a.state(girl)).code, note: 'Secretnote' }, 'x');
  assert.doesNotMatch(JSON.stringify(['person', 'pair', 'hit', 'session'].map((t) => s.base.raw.prepare(`SELECT * FROM ${t}`).all().map((r) => Object.values(r).map((v) => v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v)))), /Secret|Kozhikode|900000000/);
  await a.remove(boy); assert.equal(s.count('pair'), 0); assert.equal(s.count('session'), 1);
  s.tick(181 * 86_400_000); await a.tidy(); for (const t of ['person', 'pair', 'session', 'device', 'hit']) assert.equal(s.count(t), 0, t);
});
test('the key goes only to the database address', async () => {
  assert.throws(() => openTurso('http://example.com', 'key')); const asked = [];
  const db = openTurso('libsql://x.turso.io', 'key', { send: async (u) => { asked.push(u.host); return Response.json({ baton: 'b', base_url: 'https://evil.test', results: [{ type: 'ok', response: { result: { cols: [], rows: [], affected_row_count: 0 } } }, { type: 'ok', response: {} }] }); } });
  await db.tx(() => db.run('SELECT 1')); assert.deepEqual([...new Set(asked)], ['x.turso.io']);
});
test('as on Vercel: password, pages, sign-in, and the daily clean-up', async () => {
  const base = fakeTurso(), real = globalThis.fetch;
  globalThis.fetch = (url, o) => url instanceof URL && url.hostname === 'test.turso.io' ? base.send(url, o) : real(url, o);
  Object.assign(process.env, { VERCEL: '1', TURSO_DATABASE_URL: 'libsql://test.turso.io', TURSO_AUTH_TOKEN: 'key', MASTER_KEY: randomBytes(32).toString('hex'), PREVIEW_PASSWORD: 'a long password', CRON_SECRET: 'x'.repeat(20) });
  const { default: handler } = await import('../api/index.mjs'), server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`, authorization = `Basic ${Buffer.from('me:a long password').toString('base64')}`; let cookie = '';
  const post = async (name, body) => { const r = await fetch(`${url}/api/${name}`, { method: 'POST', headers: { authorization, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }); cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie; return r.json(); };
  try {
    for (const p of ['/', '/api/state', '/app.js', '/index.html']) assert.equal((await fetch(url + p)).status, 401, p);
    for (const p of ['/', '/app.js', '/ml.js', '/logic.js', '/privacy', '/icon-192.png', '/download', '/health']) assert.equal((await fetch(url + p, { headers: { authorization } })).status, 200, p);
    const { testCode } = await post('otp', { phone: '9000000001' }); assert.match(testCode, /^\d{6}$/);
    assert.equal((await post('verify', { phone: '9000000001', code: testCode })).signedIn, true);
    await post('profile', { gender: 'boy', name: 'A', place: 'B', adult: true }); assert.equal((await post('answers', { answers })).complete, true);
    assert.equal((await fetch(`${url}/api/tidy`)).status, 404); assert.equal((await fetch(`${url}/api/tidy`, { headers: { authorization: `Bearer ${'x'.repeat(20)}` } })).status, 200);
  } finally { globalThis.fetch = real; server.closeAllConnections(); server.close(); }
});
