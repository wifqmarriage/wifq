import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testApp } from './turso.mjs';
import { pushAddress, pusher } from '../lib/push.mjs';
import { QUESTIONS } from '../lib/questions.mjs';

const answers = Object.fromEntries(QUESTIONS.map((q) => [q.id, [q.multi ? 1 : 0, 1, ...(q.fact ? [2 ** q.options.length - 1] : [])]]));
const HOUR = 3_600_000, A = 'https://fcm.googleapis.com/fcm/send/a', B = 'https://web.push.apple.com/b';
function setup(reply = () => true) {
  let t = 1_800_000_000_000, last; const sent = [];
  const app = testApp({ dbPath: ':memory:', master: randomBytes(32), now: () => t, sendOtp: async (_p, c) => { last = c; }, push: { key: 'k', send: async (a) => { sent.push(a); return reply(a); } } });
  const signIn = async (phone) => { t += 61_000; await app.requestOtp({ phone }, phone); return await app.verifyOtp({ phone, code: last }, phone); };
  const join = async (phone, gender) => { const k = await signIn(phone); await app.saveProfile(k, { gender, name: 'Name', place: 'Kozhikode', relation: 'Wali', adult: true }); await app.saveAnswers(k, { answers }); return k; };
  return { app, join, signIn, sent, tick: (ms) => { t += ms; }, settle: () => new Promise((r) => setTimeout(r, 20)) };
}
const pair = async (s) => [await s.join('9000000001', 'boy'), await s.join('9000000002', 'girl')];

test('alerts: her on a request, him on an answer, the same for yes and no', async () => {
  for (const approve of [true, false]) {
    const s = setup(), [boy, girl] = await pair(s);
    await s.app.addDevice(boy, { address: A }); await s.app.addDevice(girl, { address: B });
    await s.app.ask(boy, { code: (await s.app.state(girl)).code }, 'x'); await s.settle();
    assert.deepEqual(s.sent, [B]);
    await s.app.decide(girl, { id: (await s.app.state(girl)).pairs[0].id, approve }); await s.settle();
    assert.deepEqual(s.sent, [B, A]);
  }
});
test('alerts can be turned off, and dead devices are forgotten', async () => {
  const s = setup((a) => a !== A), [boy, girl] = await pair(s);
  await s.app.addDevice(boy, { address: A }); await s.app.addDevice(girl, { address: B });
  await s.app.saveSettings(girl, { requests: false, made_up: true });
  assert.deepEqual((await s.app.state(girl)).settings, { requests: false, results: true, paused: false });
  await s.app.ask(boy, { code: (await s.app.state(girl)).code }, 'x'); await s.settle();
  assert.deepEqual(s.sent, []);
  await s.app.decide(girl, { id: (await s.app.state(girl)).pairs[0].id, approve: true }); await s.settle();
  assert.deepEqual(s.sent, [A]); assert.equal((await s.app.checkDevice(boy, { address: A })).on, false);
});
test('a failing push service never breaks a request', async () => {
  const s = setup(() => { throw new Error('test: push is down'); }), [boy, girl] = await pair(s);
  await s.app.addDevice(girl, { address: B });
  await s.app.ask(boy, { code: (await s.app.state(girl)).code }, 'x'); await s.settle();
  assert.equal((await s.app.state(girl)).pairs.length, 1); assert.equal((await s.app.checkDevice(girl, { address: B })).on, true);
});
test('signing out, a new person on the phone, and deleting all stop alerts', async () => {
  const s = setup(), [boy, girl] = await pair(s), n = () => s.app.db.raw.prepare('SELECT count(*) n FROM device').get().n;
  await s.app.addDevice(girl, { address: B }); await s.app.logout(girl); assert.equal(n(), 0);
  const again = await s.signIn('9000000002'); await s.app.addDevice(again, { address: B });
  assert.equal((await s.app.checkDevice(boy, { address: B })).on, false); assert.equal(n(), 0);
  await s.app.addDevice(again, { address: B });
  const other = await s.signIn('9000000002'); await s.app.logoutOthers(other);
  assert.equal(n(), 0); assert.equal((await s.app.state(again)).signedIn, false); assert.equal((await s.app.state(other)).signedIn, true);
  await s.app.addDevice(other, { address: B }); await s.app.remove(other); assert.equal(n(), 0);
});
test('only real push services are ever called', () => {
  for (const ok of [A, B, 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-db5p.notify.windows.com/w/?token=x']) assert.equal(pushAddress(ok), ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 'https://evilfcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'https://127.0.0.1/', 'x', null]) assert.equal(pushAddress(bad), null, String(bad));
});
test('a push is signed correctly and carries no content', async () => {
  let call; const p = pusher(Buffer.alloc(32, 7), 'a@b.test', { now: () => 1e12, send: async (url, o) => { call = { url, o }; return { status: 201, ok: true }; } });
  assert.equal(await p.send(B), true); assert.equal(call.o.body, undefined); assert.equal(call.o.redirect, 'error');
  const [, head, body, sig, k] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(call.o.headers.authorization), pub = Buffer.from(k, 'base64url');
  assert.equal(k, p.key); assert.equal(pub.length, 65);
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url')), { aud: 'https://web.push.apple.com', exp: 1e9 + 43_200, sub: 'mailto:a@b.test' });
  const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(await pusher(Buffer.alloc(32, 7), 'a@b.test', { send: async () => ({ status: 410 }) }).send(B), false);
});
test('pausing stops the code, and coming back gives a new one', async () => {
  const s = setup(), [boy, girl] = await pair(s), code = (await s.app.state(girl)).code;
  await s.app.saveSettings(girl, { paused: true });
  assert.equal((await s.app.state(girl)).code, null);
  await assert.rejects(async () => s.app.ask(boy, { code }, 'x'), /does not work/); // says nothing about a pause
  await assert.rejects(async () => s.app.ask(girl, { code: (await s.app.state(boy)).code }, 'x'), /paused/);
  s.tick(30 * HOUR); await s.app.tidy(); await s.app.saveSettings(girl, { paused: false });
  assert.notEqual((await s.app.state(girl)).code, code); await s.app.ask(boy, { code: (await s.app.state(girl)).code }, 'x');
});
test('details can be corrected, but not the gender', async () => {
  const s = setup(), [, girl] = await pair(s);
  await assert.rejects(async () => s.app.saveDetails(girl, { name: 'New', place: '', relation: 'Wali' }), /name and place/);
  await assert.rejects(async () => s.app.saveDetails(girl, { name: 'New', place: 'Kannur', relation: 'Herself' }), /whose/);
  await s.app.saveDetails(girl, { name: 'New', place: 'Kannur', relation: 'Mother', gender: 'boy' });
  assert.deepEqual((await s.app.state(girl)).details, { name: 'New', place: 'Kannur', relation: 'Mother' }); assert.equal((await s.app.state(girl)).gender, 'girl');
});
test('online: refuses unsafe settings, and a preview needs its password', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wifq-')), PORT = String(20_000 + Math.floor(Math.random() * 20_000));
  const start = (env) => spawn(process.execPath, ['server.mjs'], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, NODE_ENV: 'production', DB_PATH: join(dir, 'a.db'), PORT, WHATSAPP_TOKEN: '', ...env } });
  const MASTER_KEY = randomBytes(32).toString('base64'), WA = { WHATSAPP_TOKEN: 'x', WHATSAPP_PHONE_ID: 'x', WHATSAPP_TEMPLATE: 'x' };
  for (const env of [{ PREVIEW_PASSWORD: 'long enough password' }, { MASTER_KEY }, { MASTER_KEY, PREVIEW_PASSWORD: 'short' }, { MASTER_KEY, ...WA }]) assert.notEqual(await new Promise((r) => start(env).on('exit', r)), 0);
  const p = start({ MASTER_KEY, PREVIEW_PASSWORD: 'long enough password' }), url = `http://127.0.0.1:${PORT}`;
  try {
    await new Promise((r) => p.stdout.once('data', r));
    const as = (pw) => ({ headers: { authorization: `Basic ${Buffer.from(`any:${pw}`).toString('base64')}` } });
    assert.equal((await fetch(`${url}/health`)).status, 200);
    for (const path of ['/', '/api/state', '/app.js']) assert.equal((await fetch(url + path)).status, 401);
    for (let i = 0; i < 20; i++) assert.equal((await fetch(url, as('wrong'))).status, 401);
    assert.equal((await fetch(url, as('long enough password'))).status, 401); // locked after 20 wrong tries
    p.kill('SIGTERM'); assert.equal(await new Promise((r) => p.on('exit', r)), 0);
    const q = start({ MASTER_KEY, PREVIEW_PASSWORD: 'long enough password' });
    try { await new Promise((r) => q.stdout.once('data', r)); for (const path of ['/', '/privacy', '/sw.js', '/icon-512.png']) assert.equal((await fetch(url + path, as('long enough password'))).status, 200); } finally { q.kill(); }
  } finally { p.kill(); rmSync(dir, { recursive: true, force: true }); }
});
test('the phone apps are told only what is new, and looking does not count as use', async () => {
  const s = setup(), [boy, girl] = await pair(s), news = async (k) => (await s.app.news(k)).news;
  assert.equal((await s.app.news('nobody')).news, null); assert.deepEqual([await news(boy), await news(girl)], [[], []]);
  await s.app.ask(boy, { code: (await s.app.state(girl)).code }, 'x');
  const { id } = (await s.app.state(girl)).pairs[0], seen = () => s.app.db.raw.prepare('SELECT max(seen) s FROM person').get().s, before = seen();
  s.tick(5 * HOUR); assert.deepEqual([await news(boy), await news(girl)], [[], [id]]); assert.equal(seen(), before);
  await s.app.saveSettings(girl, { requests: false }); assert.deepEqual(await news(girl), []);
  await s.app.decide(girl, { id, approve: false }); assert.deepEqual([await news(boy), await news(girl)], [[id], []]);
});
