import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, linkKey } from '../lib/gate.mjs';
const PASS = 'long enough password', jar = (s) => ({ cookie: s.split(';')[0] });
test('the share link and the password open the preview, and a new password ends both', () => {
  let t = 0; const g = gate(PASS, () => t), byLink = g.open({ key: linkKey(PASS) }, 'a'), byPass = g.open({ password: ` ${PASS} ` }, 'a');
  assert.equal(byLink, byPass); assert.match(byLink, /HttpOnly; Secure; SameSite=Lax/); assert.ok(!byLink.includes(linkKey(PASS)) && !byLink.includes(PASS));
  assert.equal(g.allowed(jar(byLink), 'b'), true); assert.equal(gate('another password').allowed(jar(byLink), 'b'), false); assert.equal(gate('another password').open({ key: linkKey(PASS) }, 'b'), null);
  for (const bad of [{}, { key: '' }, { key: 1 }, { key: PASS }, { password: linkKey(PASS) }, { key: ['x'] }]) assert.equal(g.open(bad, 'b'), null);
  for (const cookie of ['', 'wifq_open=', 'wifq_open=x', `x_wifq_open=${byLink.split(/[=;]/)[1]}`, `wifq_open=${linkKey(PASS)}`]) assert.equal(g.allowed({ cookie }, 'b'), false);
});
test('20 wrong tries lock guessing for an hour, but not people already let in', () => {
  let t = 0; const g = gate(PASS, () => t), cookie = jar(g.open({ key: linkKey(PASS) }, 'a'));
  for (let i = 0; i < 20; i++) assert.equal(g.open({ password: 'wrong' }, 'a'), null);
  assert.equal(g.open({ password: PASS }, 'a'), null); assert.equal(g.allowed(cookie, 'a'), true); assert.ok(g.open({ password: PASS }, 'b'));
  t += 3_600_001; assert.ok(g.open({ password: PASS }, 'a'));
});
test('online: only the door shows until the link is used, and other sites cannot open it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wifq-')), PORT = String(20_000 + Math.floor(Math.random() * 20_000)), url = `http://127.0.0.1:${PORT}`;
  const p = spawn(process.execPath, ['server.mjs'], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, NODE_ENV: 'production', DB_PATH: join(dir, 'a.db'), PORT, WHATSAPP_TOKEN: '', MASTER_KEY: 'ab'.repeat(32), PREVIEW_PASSWORD: PASS } });
  const open = (body, headers) => fetch(`${url}/api/open`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    await new Promise((r) => p.stdout.once('data', r));
    const shut = await fetch(url); assert.equal(shut.status, 401); assert.equal(shut.headers.get('www-authenticate'), null); assert.match(await shut.text(), /open\.js/);
    for (const path of ['/open', '/open.js', '/style.css', '/theme.js', '/icon.svg']) assert.equal((await fetch(url + path)).status, 200, path);
    for (const path of ['/app.js', '/ml.js', '/api/state', '/api/questions', '/privacy', '/download', '/secrets/vercel-test.txt', '/lib/gate.mjs']) assert.equal((await fetch(url + path)).status, 401, path);
    assert.equal((await fetch(`${url}/api/otp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"phone":"9000000001"}' })).status, 401);
    assert.equal((await open({ key: 'wrong' })).status, 401); assert.equal((await open({ key: linkKey(PASS) }, { origin: 'https://evil.example' })).status, 403);
    const ok = await open({ key: linkKey(PASS) }), cookie = ok.headers.get('set-cookie').split(';')[0]; assert.equal(ok.status, 200);
    for (const path of ['/', '/app.js', '/api/state', '/privacy']) assert.equal((await fetch(url + path, { headers: { cookie } })).status, 200, path);
  } finally { p.kill(); rmSync(dir, { recursive: true, force: true }); }
});
