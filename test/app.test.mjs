import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testApp } from './turso.mjs';
import { QUESTIONS } from '../lib/questions.mjs';
import { asks, worded } from '../lib/logic.mjs';
import { match, compare, suits, isComplete, cleanAnswers } from '../lib/score.mjs';

const HOUR = 3_600_000;
const all = (opt, imp = 1) => Object.fromEntries(QUESTIONS.map((q) => [q.id, [q.multi ? 1 << opt : Math.min(opt, q.options.length - 1), imp, ...(q.fact ? [2 ** q.options.length - 1] : [])]]));
function setup(dbPath = ':memory:') {
  let t = 1_800_000_000_000, last;
  const app = testApp({ dbPath, master: randomBytes(32), now: () => t, sendOtp: async (_p, c) => { last = c; } });
  const join = async (phone, gender, name, answers = all(0)) => {
    await app.requestOtp({ phone }, phone);
    const token = await app.verifyOtp({ phone, code: last }, phone);
    await app.saveProfile(token, { gender, name, place: 'Kozhikode', relation: 'Wali', adult: true });
    await app.saveAnswers(token, { answers });
    return token;
  };
  return { app, join, tick: (ms) => { t += ms; }, otp: () => last };
}

test('approval gives both the same percentage and nothing personal', async () => {
  const { app, join } = setup();
  const boy = await join('9000000001', 'boy', 'Boyname'), girl = await join('9000000002', 'girl', 'Girlname', all(1));
  await app.ask(boy, { code: (await app.state(girl)).code, note: 'From the meeting' }, 'x');
  assert.equal((await app.state(boy)).pairs[0].score, null);
  const seen = await app.state(girl);
  assert.equal(seen.pairs[0].label, 'From the meeting');
  assert.equal(seen.pairs[0].score, null); assert.equal(seen.pairs[0].detail, null); // nothing before approval
  await assert.rejects(async () => app.decide(boy, { id: seen.pairs[0].id, approve: true }), /no longer waiting/);
  await app.decide(girl, { id: seen.pairs[0].id, approve: true });
  const a = await app.state(boy), b = await app.state(girl);
  assert.ok(a.pairs[0].score >= 5 && a.pairs[0].score === b.pairs[0].score);
  assert.doesNotMatch(JSON.stringify(a), /Girlname|9000000002|Wali|girl/);
  assert.doesNotMatch(JSON.stringify(b), /Boyname|9000000001/);
  assert.deepEqual(Object.keys(a.pairs[0]).sort(), ['at', 'detail', 'id', 'label', 'mine', 'score', 'state']);
  assert.deepEqual(a.pairs[0].detail, b.pairs[0].detail);
  assert.deepEqual(Object.keys(a.pairs[0].detail).sort(), ['areas', 'missed']);
});

test('one result per pair, even after answers and codes change', async () => {
  const { app, join } = setup();
  const boy = await join('9000000001', 'boy', 'A'), girl = await join('9000000002', 'girl', 'B');
  await app.ask(boy, { code: (await app.state(girl)).code }, 'x');
  await app.decide(girl, { id: (await app.state(girl)).pairs[0].id, approve: true });
  const before = (await app.state(boy)).pairs[0].score;
  await app.saveAnswers(boy, { answers: all(2) }); await app.changeCode(girl);
  assert.equal((await app.state(boy)).pairs[0].score, before);
  await assert.rejects(async () => app.ask(boy, { code: (await app.state(girl)).code }, 'x'), /one result/);
  await assert.rejects(async () => app.ask(girl, { code: (await app.state(boy)).code }, 'x'), /one result/);
});

test('codes change by hand and every 24 hours, and old ones stop', async () => {
  const { app, join, tick } = setup();
  const boy = await join('9000000001', 'boy', 'A'), girl = await join('9000000002', 'girl', 'B');
  const first = (await app.state(girl)).code;
  assert.match(first, /^[A-HJ-NP-Z2-9]{6}$/);
  await app.changeCode(girl);
  const second = (await app.state(girl)).code;
  assert.notEqual(first, second);
  await assert.rejects(async () => app.ask(boy, { code: first }, 'x'), /does not work/);
  tick(23 * HOUR); assert.equal((await app.state(girl)).code, second);
  tick(HOUR);
  await assert.rejects(async () => app.ask(boy, { code: second }, 'x'), /does not work/); // dead even before she opens the page
  assert.notEqual((await app.state(girl)).code, second);
});

test('guessing is stopped after 5 wrong codes', async () => {
  const { app, join, tick } = setup();
  const boy = await join('9000000001', 'boy', 'A'), girl = await join('9000000002', 'girl', 'B');
  for (let i = 0; i < 5; i++) await assert.rejects(async () => app.ask(boy, { code: 'nope' }, 'x'), /does not work/);
  await assert.rejects(async () => app.ask(boy, { code: (await app.state(girl)).code }, 'x'), /Too many wrong/);
  tick(HOUR + 1); await app.ask(boy, { code: (await app.state(girl)).code }, 'x');
});

test('sign-in code: single use, 5 tries, 5 minutes', async () => {
  const { app, tick, otp } = setup(), phone = '9000000001';
  await app.requestOtp({ phone }, 'x');
  await assert.rejects(app.requestOtp({ phone }, 'x'), /wait one minute/);
  const good = otp(), bad = good === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await assert.rejects(async () => app.verifyOtp({ phone, code: bad }, 'x'), /not right/);
  await assert.rejects(async () => app.verifyOtp({ phone, code: good }, 'x'), /expired/);
  tick(61_000); await app.requestOtp({ phone }, 'x'); tick(5 * 60_000);
  await assert.rejects(async () => app.verifyOtp({ phone, code: otp() }, 'x'), /expired/);
  await app.requestOtp({ phone }, 'x'); await app.verifyOtp({ phone, code: otp() }, 'x');
  await assert.rejects(async () => app.verifyOtp({ phone, code: otp() }, 'x'), /expired/);
});

test('scoring: both directions, must-match, blunt ends', () => {
  assert.equal(match(all(0), all(0)), 95);
  const a = all(0), b = all(0); b.loans = [2, 1];
  const mild = match(a, b); a.loans = [0, 2];
  assert.ok(mild > 90 && match(a, b) <= 50);
  assert.equal(match(a, b), match(b, a));
});

test('facts are judged by what each person accepts', () => {
  const a = all(0), b = all(0); // age 0 = youngest group
  b.age = [3, 1, 0b0001]; // b is older and accepts a
  a.age = [0, 1, 0b0110]; // a does not accept b's age
  const mild = match(a, b);
  assert.ok(mild < 100 && mild > 90);
  a.age = [0, 2, 0b0110];
  assert.ok(match(a, b) <= 50); // halved
  a.age = [0, 2, 0b1000];
  assert.equal(match(a, b), 95);
});

test('optional questions count only when both people answered them', () => {
  const only = Object.fromEntries(QUESTIONS.filter((q) => q.core).map((q) => [q.id, all(0)[q.id]]));
  assert.ok(isComplete(cleanAnswers(only, 'girl'), 'girl'));
  assert.ok(!isComplete(cleanAnswers({ ...only, prayer: undefined }, 'girl'), 'girl'));
  assert.equal(match(only, { ...all(2), ...only }), 95); // differences in optional answers are not used
  assert.ok(match(all(0), { ...all(2), ...only }) < 80);
  assert.deepEqual(cleanAnswers({ age: [0, 1], married: [0, 1, 99], kids: [0, 1, 0], prayer: [9, 1], made_up: [0, 1] }, 'boy'), {});
});

const G = QUESTIONS, bit = (id) => 2 ** G.find((q) => q.id === id).options.length - 1;
const clean = (over, gender) => cleanAnswers({ ...all(0), ...over }, gender);

test('children are asked about only when they can exist', () => {
  // never married, accepts only never married: no question about children at all
  const never = clean({ married: [0, 1, 1] }, 'girl');
  for (const id of ['divorcedone', 'iddah', 'marriedlong', 'wifeknows', 'kids', 'kidslive', 'stepkids']) assert.ok(!(id in never), id);
  assert.ok(isComplete(never, 'girl'));
  // never married but accepts divorced: asked only what she accepts
  const accepts = clean({ married: [0, 1, 0b00011] }, 'girl');
  assert.equal(accepts.kids[0], -1); assert.ok(accepts.kids[2] > 0); assert.ok(accepts.stepkids);
  assert.ok(!('wifeknows' in accepts));
  // divorced, accepts only never married: asked only about himself
  const divorced = clean({ married: [1, 1, 1], kids: [2, 1, 15] }, 'boy');
  assert.deepEqual(divorced.kids, [2, 0, 0]); assert.deepEqual(divorced.kidslive, [0, 0, 0]); assert.ok(divorced.stepkids);
  assert.ok(!('iddah' in divorced)); // iddah is hers, and he accepts only never married
  assert.ok(!('kidslive' in clean({ married: [1, 1, 1], kids: [0, 1, 15] }, 'boy')));
});

test('changing an answer drops its follow-ups, and newly relevant ones are asked', () => {
  const divorced = clean({ married: [1, 1, 1], kids: [2, 1, 1] }, 'boy');
  const now = cleanAnswers({ ...divorced, married: [0, 1, 1] }, 'boy');
  assert.ok(!now.kids && !now.stepkids && isComplete(now, 'boy'));
  const wider = cleanAnswers({ ...divorced, married: [1, 1, 3] }, 'boy'); // now accepts divorced too
  assert.ok(!wider.kids); assert.ok(!isComplete(wider, 'boy')); // must say what he accepts
});

test('every rule points to an earlier question, and random people always reach the end', () => {
  assert.equal(new Set(G.map((q) => q.id)).size, G.length); // no id used twice
  const ids = G.map((q) => q.id), rnd = (n) => Math.floor(Math.random() * n);
  for (const [i, q] of G.entries()) for (const w of (q.when ?? []).flat()) { const j = ids.indexOf(w.id); assert.ok(j >= 0 && j < i, q.id); assert.ok(w.in.every((x) => G[j].options[x]), q.id); }
  const person = (gender, onlyCore) => { const a = {}; let n = 0;
    for (const q of G) { const k = asks(q, a, gender); if (!k || onlyCore && !q.core) continue; n++;
      const max = q.boysOnly !== undefined && gender === 'girl' ? q.options.length - 1 : q.options.length;
      a[q.id] = q.fact ? [k.own ? rnd(max) : -1, k.seek ? rnd(3) : 0, k.seek ? 1 + rnd(bit(q.id)) : 0] : [q.multi ? 1 + rnd(bit(q.id)) : rnd(q.options.length), rnd(3)]; }
    return [cleanAnswers(a, gender), n]; };
  const seen = new Set();
  for (let i = 0; i < 1500; i++) {
    const [g, n] = person('girl', i % 2), [b] = person('boy', i % 3 === 0);
    assert.equal(Object.keys(g).length, n); assert.ok(isComplete(g, 'girl') && isComplete(b, 'boy'));
    const s = match(g, b); assert.ok(Number.isInteger(s) && s >= 5 && s <= 95 && s === match(b, g));
    for (const id of [...Object.keys(g), ...Object.keys(b)]) seen.add(id);
  }
  assert.equal(seen.size, G.length); // no question is unreachable
});

test('choose several: scored by overlap, and never used in a rule', () => {
  const foods = G.find((q) => q.id === 'foods');
  assert.equal(suits(foods, [0b0011, 1], [0b0110, 1]), 0.5);
  assert.equal(suits(foods, [0b0001, 1], [0b0111, 1]), 1);
  assert.equal(suits(foods, [0b0001, 1], [0b0010, 1]), 0);
  assert.equal(suits(foods, [0b0001, 1], [2 ** foods.any, 1]), 1);
  assert.ok(!cleanAnswers({ foods: [0, 1] }, 'boy').foods);
  for (const q of G) for (const w of (q.when ?? []).flat()) assert.ok(!G.find((x) => x.id === w.id).multi, q.id);
});

test('group follow-ups: Salafi people see Salafi groups, Sunni people see Sunni groups', () => {
  const salafi = clean({ group: [2, 1, 0b100], salafigroup: [2, 1, 0b111] }, 'boy');
  assert.deepEqual(salafi.salafigroup, [2, 1, 7]); assert.ok(!salafi.sunnigroup && !salafi.tariqa);
  const sunni = clean({ group: [1, 1, 0b110], sunnigroup: [0, 1, 1], salafigroup: [0, 1, 0b100] }, 'girl');
  assert.deepEqual(sunni.salafigroup, [-1, 1, 4]); assert.equal(sunni.sunnigroup[0], 0); // Sunni, but accepts Salafi
  assert.ok(!clean({ group: [0, 1, 1] }, 'girl').sunnigroup);
});

test('Salafi people are not asked which madhhab or school of aqeedah they follow', () => {
  const only = clean({ group: [2, 1, 0b100] }, 'boy'); // Salafi, accepts only Salafi
  assert.ok(!only.tawassul && !only.ziyarah && only.mawlidp);
  assert.ok(!only.madhhab && !only.madhhabrule && !only.aqeedah && isComplete(only, 'boy'));
  const open = clean({ group: [2, 1, 0b110], madhhab: [0, 1, 0b0001] }, 'boy'); // also accepts Sunni
  assert.deepEqual(open.madhhab, [-1, 1, 1]);
  assert.deepEqual(clean({ group: [1, 1, 0b100], madhhab: [0, 1, 1] }, 'girl').madhhab, [0, 0, 0]);
  // A Sunni who wants a Shafi‘i spouse but accepts Salafi loses nothing for the unasked question.
  const sunni = clean({ group: [1, 1, 127], madhhab: [0, 2, 1] }, 'girl');
  assert.equal(match(sunni, clean({ group: [2, 1, 127] }, 'boy')), 95);
});

test('a parent who wants no more children is still asked how to raise the ones they have', () => {
  const none = { married: [0, 1, 1], children: [3, 1] };
  assert.ok(!clean(none, 'girl').school);
  const parent = clean({ married: [1, 1, 1], kids: [1, 1, 1], children: [3, 1] }, 'girl');
  assert.ok(parent.school && parent.discipline && !parent.number);
});

test('category results: same for both, in steps of 10, hidden when few answers are shared', () => {
  const areas = [...new Set(G.map((q) => q.area))], one = Object.fromEntries(compare(all(0), all(0)).areas);
  assert.deepEqual(Object.keys(one), areas);
  assert.equal(one.Faith, 90); // all the same still says only "90%+"
  assert.equal(one['About you'], null); // accepting everyone on every fact leaves nothing to show
  const few = { ...all(0) }; let kept = 0;
  for (const q of G) if (q.area === 'Food' && ++kept > 3) delete few[q.id];
  assert.equal(Object.fromEntries(compare(few, all(1)).areas).Food, null);
  const b = all(0); for (const q of G) if (q.area === 'Money') b[q.id] = [q.options.length - 1, 1];
  const mixed = Object.fromEntries(compare(all(0), b).areas);
  assert.ok(mixed.Money <= 20 && mixed.Faith === 90); // a difference shows in its own category only
  const rnd = () => Object.fromEntries(G.map((q) => [q.id, q.fact ? [0, 1, 1 + Math.floor(Math.random() * bit(q.id))] : [q.multi ? 1 + Math.floor(Math.random() * bit(q.id)) : Math.floor(Math.random() * q.options.length), Math.floor(Math.random() * 3)]]));
  for (let i = 0; i < 200; i++) { const x = rnd(), y = rnd(), r = compare(x, y);
    assert.deepEqual(r, compare(y, x));
    for (const [, n] of r.areas) assert.ok(n === null || (n % 10 === 0 && n >= 10 && n <= 90)); }
  // An unmet must-match is said once for the whole result, never tied to a category.
  const x = all(0), y = all(0); x.loans = [0, 2]; y.loans = [2, 1];
  assert.equal(compare(x, y).missed, true); assert.ok(compare(x, y).areas.every((r) => r.length === 2));
});

test('questions for one side only: he or she answers, the other says what is acceptable', () => {
  const mine = G.filter((q) => q.area === 'As husband and wife');
  for (const g of ['boy', 'girl']) assert.ok(mine.filter((q) => q.of === g && q.seek).length >= 8, g);
  assert.ok(mine.every((q) => q.of && q.fact));
  const boy = clean({ dowryask: [2, 2, 1] }, 'boy'), girl = clean({ dowryask: [0, 2, 0b0011] }, 'girl');
  assert.deepEqual(boy.dowryask, [2, 0, 0]); assert.deepEqual(girl.dowryask, [-1, 2, 3]);
  assert.ok(match(girl, boy) <= 50); // she does not accept a demand for dowry
  assert.equal(match(clean({ dowryask: [0, 2, 0b0111] }, 'girl'), boy), 95);
  const a = clean({ waliknows: [2, 0, 1] }, 'girl'); assert.deepEqual(a.waliknows, [2, 0, 0]);
  assert.deepEqual(clean({ waliknows: [0, 1, 0b1001] }, 'boy').waliknows, [-1, 1, 9]);
  assert.ok(!('morewives' in clean({ married: [4, 0, 1] }, 'boy'))); // already has a wife, so another question covers it
});

test('each side reads the question in its own words, with the same answers behind it', () => {
  for (const q of G) for (const g of ['boy', 'girl']) {
    const t = worded(q, g); assert.ok(t.text && t.text !== '.', q.id);
    assert.equal(t.options.length, q.options.length, q.id); assert.equal(new Set(t.options).size, t.options.length, q.id); assert.ok(!t.options.includes('.'), q.id);
    if (q.said) assert.ok(q.said[g].length === 1 || q.said[g].length === q.options.length + 1, `${q.id} ${g}`);
  }
  const work = G.find((q) => q.id === 'wifework');
  assert.equal(worded(work, 'girl').text, 'Do you want to work after marriage?'); assert.equal(worded(work, 'boy').options[0], work.options[0]);
  for (const id of ['live', 'chores', 'decide']) assert.ok(G.find((q) => q.id === id).said, id); // the list names real questions
});

test('hijab and beard: one side describes, the other side accepts', () => {
  const girl = clean({ hijabnow: [2, 2, 1], beardnow: [3, 1, 0b0011] }, 'girl'), boy = clean({ hijabnow: [4, 2, 0b00011], beardnow: [1, 2, 1] }, 'boy');
  assert.deepEqual(girl.hijabnow, [2, 0, 0]); assert.deepEqual(girl.beardnow, [-1, 1, 3]);
  assert.deepEqual(boy.hijabnow, [-1, 2, 3]); assert.deepEqual(boy.beardnow, [1, 0, 0]);
  assert.ok(match(girl, boy) <= 50);
  boy.hijabnow = [-1, 2, 0b00111];
  assert.equal(match(girl, boy), 95); assert.equal(match(boy, girl), 95);
});

test('a married man must be accepted by her, and only a boy can give that answer', () => {
  const everyone = bit('married');
  assert.ok(!clean({ married: [4, 0, 1] }, 'girl').married);
  const boy = clean({ married: [4, 0, 1] }, 'boy');
  assert.deepEqual(boy.wifeknows, [0, 0, 0]);
  assert.ok(match(clean({ married: [0, 0, 0b01111] }, 'girl'), boy) <= 50); // halved even when flexible
  assert.ok(match(clean({ married: [0, 0, everyone] }, 'girl'), boy) > 50);
  assert.equal(clean({ married: [0, 1, 0b01111] }, 'boy').married[2], everyone);
});

test('the database file holds no readable personal details; delete removes both sides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wifq-')), file = join(dir, 'x.db');
  try {
    const s = setup(file), boy = await s.join('9000000001', 'boy', 'Boyname'), girl = await s.join('9000000002', 'girl', 'Girlname');
    await s.app.ask(boy, { code: (await s.app.state(girl)).code, note: 'Secretnote' }, 'x');
    s.app.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const raw = readFileSync(file, 'latin1');
    for (const w of ['Boyname', 'Girlname', 'Kozhikode', '9000000001', '9000000002', 'Secretnote', 'missed', 'prayer', 'Wali']) assert.ok(!raw.includes(w), w);
    await s.app.remove(boy);
    assert.equal((await s.app.state(girl)).pairs.length, 0);
    assert.equal((await s.app.state(boy)).signedIn, false);
    s.app.close();
  } finally { rmSync(dir, { recursive: true }); }
});
