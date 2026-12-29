import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPORTS } from '../lib/app.mjs';
import { testApp, online } from './turso.mjs';
import { QUESTIONS } from '../lib/questions.mjs';
import { vault } from '../lib/vault.mjs';
import { listReports, stop, allow } from '../lib/reports.mjs';

const HOUR = 3_600_000, A = 'https://fcm.googleapis.com/fcm/send/a', B = 'https://web.push.apple.com/b';
const answers = Object.fromEntries(QUESTIONS.map((q) => [q.id, [q.multi ? 1 : 0, 1, ...(q.fact ? [2 ** q.options.length - 1] : [])]]));
const MARRIED = { ...answers, married: [4, 1, 31] };
function setup(dbPath = ':memory:') {
  let t = 1_800_000_000_000, last; const sent = [], master = randomBytes(32);
  const app = testApp({ dbPath, master, now: () => t, sendOtp: async (_p, c) => { last = c; }, push: { key: 'k', send: async (a) => { sent.push(a); return true; } } });
  const signIn = async (phone) => { t += 61_000; await app.requestOtp({ phone }, phone); return await app.verifyOtp({ phone, code: last }, phone); };
  const details = (gender, name) => ({ gender, name, place: 'Kozhikode', relation: 'Father', adult: true });
  const join = async (phone, gender, a = answers) => { const k = await signIn(phone); await app.saveProfile(k, details(gender, `N${phone.slice(-1)}`)); await app.saveAnswers(k, { answers: a }); return k; };
  const another = async (k, gender, name) => { t += 1000; await app.saveProfile(k, { ...details(gender, name), another: true }); await app.saveAnswers(k, { answers }); return (await app.state(k)).family.find((p) => p.me).id; };
  const ask = async (from, to, note) => { t += 1000; return await app.ask(from, { code: (await app.state(to)).code, note }, 'x'); };
  return { app, master, join, signIn, another, details, ask, sent, tick: (ms) => { t += ms; }, settle: () => new Promise((r) => setTimeout(r, 20)), first: async (k) => (await app.state(k)).pairs[0] };
}
const two = async (s, him) => [await s.join('9000000001', 'boy', him), await s.join('9000000002', 'girl')];

test('her side is told before approving that he is already married', async () => {
  const s = setup(), [boy, girl] = await two(s, MARRIED);
  await s.ask(boy, girl);
  assert.equal((await s.first(girl)).married, true); assert.equal('married' in await s.first(boy), false);
  await s.app.decide(girl, { id: (await s.first(girl)).id, approve: true });
  assert.equal((await s.first(girl)).detail.married, true);
});
test('when her side asked, she learns it only after he approves; others are never mentioned', async () => {
  const s = setup(), [boy, girl] = await two(s, MARRIED), single = await s.join('9000000003', 'boy');
  await s.ask(girl, boy); assert.equal('married' in await s.first(girl), false); assert.equal('married' in await s.first(boy), false);
  await s.app.decide(boy, { id: (await s.first(boy)).id, approve: true }); assert.equal((await s.first(girl)).detail.married, true);
  await s.ask(single, girl); assert.equal('married' in await s.first(girl), false);
  await s.app.decide(girl, { id: (await s.first(girl)).id, approve: true }); assert.equal('married' in (await s.app.state(single)).pairs[0].detail, false);
});
test('blocking: the request is gone, he sees only “not approved”, and no code or second profile gets through', async () => {
  const s = setup(), [boy, girl] = await two(s);
  await s.ask(boy, girl, 'Hello'); const old = (await s.app.state(girl)).code;
  await s.app.block(girl, { id: (await s.first(girl)).id });
  assert.equal((await s.app.state(girl)).pairs.length, 0); assert.equal((await s.app.state(girl)).blocked, 1); assert.equal((await s.first(boy)).state, 'declined');
  assert.notEqual((await s.app.state(girl)).code, old); assert.equal('blocked' in await s.first(boy), false);
  await s.another(boy, 'boy', 'Brother');
  await assert.rejects(async () => s.ask(boy, girl), /does not work/); // the same words as for a wrong code
  await assert.rejects(async () => s.ask(girl, boy), /blocked this family/);
  await s.app.unblock(girl); assert.equal((await s.app.state(girl)).blocked, 0);
  await assert.rejects(async () => s.ask(boy, girl), /already asked/);
});
test('blocking after a result hides it on one side, and undoing brings it back', async () => {
  const s = setup(), [boy, girl] = await two(s);
  await s.ask(boy, girl); await s.app.decide(girl, { id: (await s.first(girl)).id, approve: true });
  await s.app.block(girl, { id: (await s.first(girl)).id }); assert.equal((await s.app.state(girl)).pairs.length, 0); assert.equal((await s.first(boy)).state, 'done');
  await s.app.unblock(girl); assert.equal((await s.first(girl)).state, 'done');
});
test('nobody can block or report a match that is not theirs', async () => {
  const s = setup(), [boy, girl] = await two(s), other = await s.join('9000000003', 'boy');
  await s.ask(boy, girl); const { id } = await s.first(girl);
  await assert.rejects(async () => s.app.block(other, { id }), /no longer here/); await assert.rejects(async () => s.app.block(girl, { id: 'x', reason: REPORTS[0] }), /no longer here/);
  await assert.rejects(async () => s.app.block(girl, { id, reason: 'made up' }), /what is wrong/); assert.equal((await s.app.state(girl)).blocked, 0);
});
test('a report also blocks, is stored sealed without a number, and can stop that number', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wifq-')), file = join(dir, 'x.db');
  try {
    const s = setup(file), [boy, girl] = await two(s);
    await s.ask(boy, girl, 'Rudenote'); await s.app.block(girl, { id: (await s.first(girl)).id, reason: REPORTS[0], words: 'Secretwords' });
    assert.equal((await s.app.state(girl)).blocked, 1);
    s.app.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const w of ['Rudenote', 'Secretwords', REPORTS[0], '9000000001']) assert.ok(!readFileSync(file, 'latin1').includes(w), w);
    const [r] = await listReports(s.app.db, vault(s.master));
    assert.equal(r.reason, REPORTS[0]); assert.equal(r.words, 'Secretwords'); assert.equal(r.note, 'Rudenote'); assert.doesNotMatch(JSON.stringify(r), /9000000001|N1/);
    assert.equal(await stop(s.app.db, 'nothing'), false); assert.equal(await stop(s.app.db, r.id), true);
    assert.equal((await s.app.state(boy)).signedIn, false); await assert.rejects(s.signIn('9000000001'), /no longer use/);
    assert.equal(await allow(s.app.db, r.id), true); assert.equal((await s.app.state(await s.signIn('9000000001'))).code, null);
    s.tick(181 * 24 * HOUR); await s.app.tidy(); assert.equal((await listReports(s.app.db, vault(s.master))).length, 0);
    s.app.close();
  } finally { rmSync(dir, { recursive: true }); }
});
test('several children on one number: each with their own answers, code and matches', async () => {
  const s = setup(), [boy, dad] = await two(s), first = await s.app.state(dad), id = await s.another(dad, 'girl', 'Second');
  const second = await s.app.state(dad);
  assert.equal(second.details.name, 'Second'); assert.notEqual(second.code, first.code);
  assert.deepEqual(second.family.map((p) => [p.name, p.me]), [['N2', false], ['Second', true]]);
  await s.ask(boy, dad); await s.app.switchProfile(dad, { id: first.family[0].id });
  assert.equal((await s.app.state(dad)).code, first.code); assert.equal((await s.app.state(dad)).pairs.length, 0); assert.equal((await s.app.state(dad)).family[1].waiting, 1);
  assert.equal((await s.app.news(dad)).news.length, 1); assert.deepEqual((await s.app.state(dad)).news, (await s.app.news(dad)).news); // alerts cover every child
  await assert.rejects(async () => s.app.switchProfile(boy, { id }), /no longer here/);
  s.tick(1000); await s.app.switchProfile(dad, { id }); assert.equal((await s.app.state(await s.signIn('9000000002'))).details.name, 'Second'); // the last one used
});
test('one number cannot ask the same person twice, match itself, or add profiles without end', async () => {
  const s = setup(), [boy, girl] = await two(s);
  await s.ask(boy, girl); const one = (await s.app.state(boy)).family[0].id;
  await s.another(boy, 'boy', 'Brother'); await assert.rejects(async () => s.ask(boy, girl), /Someone on your number/);
  await s.another(boy, 'girl', 'Sister'); const { code } = await s.app.state(boy); await s.app.switchProfile(boy, { id: one });
  await assert.rejects(async () => s.app.ask(boy, { code }, 'x'), /your own number/);
  await s.another(boy, 'boy', 'C'); await assert.rejects(async () => s.another(boy, 'boy', 'D'), /3 profiles a day/);
  s.tick(25 * HOUR); await s.another(boy, 'boy', 'D'); await s.another(boy, 'boy', 'E'); assert.equal((await s.app.state(boy)).more, false);
  s.tick(25 * HOUR); await assert.rejects(async () => s.another(boy, 'boy', 'F'), /up to 6/);
});
test('deleting one child keeps the others, their sign-in and their alerts', async () => {
  const s = setup(), [boy, dad] = await two(s); await s.another(dad, 'girl', 'Second');
  await s.app.addDevice(dad, { address: B }); assert.equal(await s.app.remove(dad), true);
  assert.equal((await s.app.state(dad)).details.name, 'N2'); assert.equal((await s.app.checkDevice(dad, { address: B })).on, true);
  await s.ask(boy, dad); await s.settle(); assert.deepEqual(s.sent, [B]);
  assert.equal(await s.app.remove(dad), false); assert.equal((await s.app.state(dad)).signedIn, false);
});
test('using one child keeps the whole family from being deleted as unused', async () => {
  const s = setup(), dad = await s.join('9000000002', 'girl'); await s.another(dad, 'girl', 'Second');
  for (let i = 0; i < 40; i++) { s.tick(6 * 24 * HOUR); const k = await s.signIn('9000000002'); assert.equal((await s.app.state(k)).details.name, 'Second'); await s.app.tidy(); }
  assert.equal(s.app.db.raw.prepare('SELECT count(*) n FROM person').get().n, 2);
});
test('a database from before is moved over with everything in it', { skip: online }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wifq-')), file = join(dir, 'x.db');
  try {
    const s = setup(file), [boy, girl] = await two(s); await s.app.addDevice(girl, { address: A }); await s.ask(boy, girl); s.app.close();
    const db = new DatabaseSync(file), cols = 'id,phone_mac,phone,gender,details,answers,complete,code,code_until,seen,prefs,paused';
    db.exec(`PRAGMA foreign_keys=OFF; DROP INDEX person_phone; CREATE TABLE old(id TEXT PRIMARY KEY, phone_mac TEXT UNIQUE NOT NULL, phone BLOB NOT NULL, gender TEXT, details BLOB, answers BLOB, complete INTEGER NOT NULL DEFAULT 0, code TEXT UNIQUE, code_until INTEGER, seen INTEGER NOT NULL, prefs BLOB, paused INTEGER NOT NULL DEFAULT 0);
      INSERT INTO old(${cols}) SELECT ${cols} FROM person; DROP TABLE person; ALTER TABLE old RENAME TO person;`); db.close();
    const app = testApp({ dbPath: file, master: s.master, now: () => 1_800_000_200_000, sendOtp: async () => {} });
    assert.equal((await app.state(girl)).pairs[0].state, 'waiting'); assert.equal((await app.state(girl)).details.name, 'N2');
    await app.saveProfile(girl, { ...s.details('girl', 'Second'), another: true }); assert.equal((await app.state(girl)).family.length, 2);
    assert.equal(app.db.raw.prepare('PRAGMA foreign_key_check').all().length, 0); assert.equal(app.db.raw.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    await app.remove(girl); await app.remove(girl); assert.equal(app.db.raw.prepare('SELECT count(*) n FROM pair').get().n, 0); app.close();
  } finally { rmSync(dir, { recursive: true }); }
});
