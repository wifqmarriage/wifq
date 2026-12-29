import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { openFile } from './db.mjs';
import { vault, newCode, newOtp, cleanCode, cleanPhone } from './vault.mjs';
import { compare, cleanAnswers, isComplete } from './score.mjs';
import { pushAddress } from './push.mjs';
import { QUESTIONS } from './questions.mjs';
import { asks } from './logic.mjs';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const RELATIONS = ['Father', 'Mother', 'Wali', 'Someone else in the family'];
export const REPORTS = ['Rude or unwanted messages', 'Asked for money', 'Gave false information', 'Someone may be under 18 or forced', 'Something else'];
const CHILDREN = 6; // profiles on one number
const MARRIED = QUESTIONS.find((q) => q.id === 'married').boysOnly; // "Married now, looking for another wife"
export class Refused extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const text = (v, max) => String(v ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function createApp({ dbPath, db = openFile(dbPath), master, sendOtp, push = null, now = Date.now, wait = false }) {
  const v = vault(master), { get, all, run } = db;

  // Once per start. The core set can grow: anyone missing a new core question is asked it before matching again.
  async function prepare() {
    await db.start();
    const rules = createHash('sha256').update(JSON.stringify(QUESTIONS) + cleanAnswers + isComplete + asks).digest('hex');
    const old = await db.tx(async () => (await get("SELECT value FROM meta WHERE name='rules'"))?.value === rules ? [] : all('SELECT id FROM person WHERE answers IS NOT NULL'));
    for (const { id } of old) await db.tx(async () => {
      const p = await get('SELECT id, gender, answers FROM person WHERE id=?', id);
      if (!p?.answers) return;
      const kept = cleanAnswers(v.open(p.id, 'answers', p.answers), p.gender);
      await run('UPDATE person SET answers=?, complete=? WHERE id=?', v.seal(p.id, 'answers', kept), isComplete(kept, p.gender) ? 1 : 0, p.id);
    });
    await db.tx(() => run("INSERT OR REPLACE INTO meta VALUES('rules',?)", rules));
  }
  let started;
  const begin = () => started ??= prepare().catch((e) => { started = null; throw e; });
  // Every action below runs through this. What was counted before a refusal stays, such as wrong codes.
  // Alerts and messages wait until everything is saved.
  const later = new AsyncLocalStorage(), then = (fn) => later.getStore().push(fn);
  const action = (fn, how) => async (...a) => {
    await begin();
    let jobs;
    const out = await db.tx(() => { jobs = []; return later.run(jobs, () => fn(...a)); }, { keep: (e) => e instanceof Refused, ...how });
    const done = Promise.all(jobs.map((job) => job())).catch((e) => console.error(e.message));
    if (wait) await done;
    return out;
  };

  // Requests are counted in the database, so a restart or a second server does not reset them. Numbers and addresses are scrambled.
  const recent = async (key, span) => (await get('SELECT count(*) n FROM hit WHERE name=? AND at>?', v.mac('limit', key), now() - span)).n;
  async function limit(key, max, span, message) {
    if (await recent(key, span) >= max) throw new Refused(message, 429);
    await run('INSERT INTO hit VALUES(?,?)', v.mac('limit', key), now());
  }

  async function setCode(id) {
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      if (await get('SELECT 1 FROM person WHERE code=?', code)) continue;
      await run('UPDATE person SET code=?, code_until=? WHERE id=?', code, now() + DAY, id);
      return;
    }
    throw new Error('Could not make a code');
  }
  async function who(token) {
    const row = token && await get('SELECT p.* FROM session s JOIN person p ON p.id=s.person WHERE s.hash=? AND s.until>?', v.mac('session', token), now());
    if (!row) throw new Refused('Please sign in again.', 401);
    return row;
  }
  // Everyone on the same number: one parent can look for several children.
  const FAMILY = '(SELECT id FROM person WHERE phone_mac=?)';
  const family = (p) => all('SELECT * FROM person WHERE phone_mac=? ORDER BY rowid', p.phone_mac);
  const otherOf = (pair, id) => get('SELECT * FROM person WHERE id=?', pair.low === id ? pair.high : pair.low);
  const blocked = async (mine, theirs) => !!await get('SELECT 1 FROM block WHERE mine=? AND theirs=?', mine, theirs);
  // The one answer Wifq ever passes on, and only to her side. The question itself says so.
  const isMarried = (p) => p.gender === 'boy' && !!p.answers && v.open(p.id, 'answers', p.answers).married?.[0] === MARRIED;
  // The matches one profile can see: not what was declined, and nothing from a blocked family.
  const seenBy = (p) => all(`SELECT x.* FROM pair x JOIN person o ON o.id=CASE WHEN x.low=?1 THEN x.high ELSE x.low END
    WHERE (x.low=?1 OR x.high=?1) AND (x.asker=?1 OR x.state<>'declined') AND NOT EXISTS(SELECT 1 FROM block WHERE mine=?2 AND theirs=o.phone_mac) ORDER BY x.at DESC`, p.id, p.phone_mac);
  const seenByAll = async (list) => { const out = []; for (const p of list) out.push([p, await seenBy(p)]); return out; };
  const newsIn = (seen) => seen.flatMap(([p, pairs]) => { const want = prefs(p); return pairs.filter((x) => x.asker === p.id ? want.results && x.state !== 'waiting' : want.requests && x.state === 'waiting').map((x) => x.id); });
  const newsFor = async (me) => newsIn(await seenByAll(await family(me)));
  // Everything about one profile goes. Written out, because an online database may not do it by itself.
  async function erase(id) {
    await run('DELETE FROM session WHERE person=?', id); await run('DELETE FROM device WHERE person=?', id);
    await run('DELETE FROM pair WHERE low=?1 OR high=?1', id); await run('DELETE FROM person WHERE id=?', id);
  }
  async function newPerson(mac, phone) {
    const id = randomUUID();
    await run('INSERT INTO person(id,phone_mac,phone,seen) VALUES(?,?,?,?)', id, mac, v.seal(id, 'phone', phone), now());
    return id;
  }
  const prefs = (p) => ({ requests: true, results: true, ...(p.prefs ? v.open(p.id, 'prefs', p.prefs) : {}) });
  // Tells a person's devices that something is new. It never waits for, or fails, the action itself.
  async function notify(id, kind) {
    if (!push) return;
    const to = await db.tx(async () => { const p = await get('SELECT * FROM person WHERE id=?', id); return p && prefs(p)[kind] ? all(`SELECT * FROM device WHERE person IN ${FAMILY}`, p.phone_mac) : []; }, { read: true });
    await Promise.all(to.map(async (d) => {
      try { if (await push.send(v.open(d.person, 'device', d.address)) === false) await db.tx(() => run('DELETE FROM device WHERE mac=?', d.mac)); }
      catch (e) { console.error(e.message); }
    }));
  }
  function checkDetails(body, gender) {
    const name = text(body.name, 60), place = text(body.place, 80);
    if (!name || !place) throw new Refused('Please fill in the name and place.');
    if (gender === 'girl' && !RELATIONS.includes(body.relation)) throw new Refused('Please say whose WhatsApp number this is.');
    return { name, place, ...(gender === 'girl' && { relation: body.relation }) };
  }
  async function ready(token) {
    const me = await who(token);
    if (!me.gender || !me.complete) throw new Refused('Please finish your answers first.', 409);
    return me;
  }

  const newOtpFor = action(async (raw, ip) => {
    const phone = cleanPhone(raw);
    if (!phone) throw new Refused('Please enter a full WhatsApp number.');
    const mac = v.mac('phone', phone);
    await limit(`otp-ip:${ip}`, 20, HOUR, 'Too many codes requested. Please try again in an hour.');
    if (await recent(`otp-gap:${mac}`, MIN)) throw new Refused('A code was just sent. Please wait one minute.', 429);
    await limit(`otp:${mac}`, 5, HOUR, 'Too many codes requested. Please try again in an hour.');
    await limit(`otp-gap:${mac}`, 1, MIN, 'A code was just sent. Please wait one minute.');
    const code = newOtp();
    await run('INSERT OR REPLACE INTO otp(phone_mac,hash,until,tries) VALUES(?,?,?,0)', mac, v.mac('otp', `${mac}/${code}`), now() + 5 * MIN);
    return { phone, code };
  });

  const actions = {
    async verifyOtp({ phone: raw, code }, ip) {
      await limit(`verify-ip:${ip}`, 60, HOUR, 'Too many tries. Please try again in an hour.');
      const phone = cleanPhone(raw), mac = phone && v.mac('phone', phone);
      const row = mac && await get('SELECT * FROM otp WHERE phone_mac=?', mac);
      if (!row || row.until <= now() || row.tries >= 5) throw new Refused('This code has expired. Please ask for a new one.');
      if (row.hash !== v.mac('otp', `${mac}/${String(code ?? '').trim()}`)) {
        await run('UPDATE otp SET tries=tries+1 WHERE phone_mac=?', mac);
        throw new Refused('That code is not right.');
      }
      await run('DELETE FROM otp WHERE phone_mac=?', mac);
      if (await get('SELECT 1 FROM stopped WHERE mac=?', mac)) throw new Refused('This number can no longer use Wifq.', 403);
      const id = (await get('SELECT id FROM person WHERE phone_mac=? ORDER BY seen DESC, rowid LIMIT 1', mac))?.id ?? await newPerson(mac, phone);
      const token = randomBytes(32).toString('base64url');
      await run('INSERT INTO session VALUES(?,?,?)', v.mac('session', token), id, now() + 7 * DAY);
      return token;
    },
    async logout(token) {
      if (!token) return;
      const hash = v.mac('session', token);
      await run('DELETE FROM device WHERE session=?', hash); await run('DELETE FROM session WHERE hash=?', hash);
    },
    async logoutOthers(token) {
      const me = await who(token), hash = v.mac('session', token);
      await run(`DELETE FROM device WHERE person IN ${FAMILY} AND session<>?`, me.phone_mac, hash); await run(`DELETE FROM session WHERE person IN ${FAMILY} AND hash<>?`, me.phone_mac, hash);
    },

    async saveDetails(token, body) {
      const me = await who(token);
      if (!me.gender) throw new Refused('Please add your details first.', 409);
      await run('UPDATE person SET details=? WHERE id=?', v.seal(me.id, 'details', checkDetails(body, me.gender)), me.id);
    },
    async saveSettings(token, body) {
      const me = await who(token), next = prefs(me);
      for (const k of ['requests', 'results']) if (typeof body[k] === 'boolean') next[k] = body[k];
      await run('UPDATE person SET prefs=? WHERE id=?', v.seal(me.id, 'prefs', next), me.id);
      if (typeof body.paused === 'boolean' && body.paused !== !!me.paused) {
        await run('UPDATE person SET paused=? WHERE id=?', body.paused ? 1 : 0, me.id);
        if (!body.paused && me.complete) await setCode(me.id); // a code shared before the pause does not come back
      }
    },
    async addDevice(token, body) {
      const me = await who(token), address = pushAddress(body.address);
      if (!push || !address) throw new Refused('Notifications do not work in this browser.');
      const mac = v.mac('device', address);
      if (!await get(`SELECT 1 FROM device WHERE mac=? AND person IN ${FAMILY}`, mac, me.phone_mac) && (await get(`SELECT count(*) n FROM device WHERE person IN ${FAMILY}`, me.phone_mac)).n >= 5) throw new Refused('Notifications are already on for 5 devices. Turn one off first.');
      await run('INSERT OR REPLACE INTO device VALUES(?,?,?,?,?)', mac, me.id, v.mac('session', token), v.seal(me.id, 'device', address), now());
    },
    async removeDevice(token, body) { await run(`DELETE FROM device WHERE mac=? AND person IN ${FAMILY}`, v.mac('device', String(body.address ?? '')), (await who(token)).phone_mac); },
    // A phone can be shared: if someone else had alerts here, they stop when a new person signs in.
    async checkDevice(token, body) {
      const me = await who(token), mac = v.mac('device', String(body.address ?? '')), d = await get('SELECT * FROM device WHERE mac=?', mac);
      if (!d) return { on: false };
      if (!(await family(me)).some((p) => p.id === d.person)) { await run('DELETE FROM device WHERE mac=?', mac); return { on: false }; }
      await run('UPDATE device SET session=? WHERE mac=?', v.mac('session', token), mac);
      return { on: true };
    },

    async saveProfile(token, body) {
      const me = await who(token), another = body.another === true && !!me.gender; // one more child on the same number
      if (me.gender && !another) throw new Refused('Your details are already saved.', 409);
      if (another && (await family(me)).length >= CHILDREN) throw new Refused('One number can have up to 6 profiles.', 409);
      if (!['boy', 'girl'].includes(body.gender)) throw new Refused('Please choose boy or girl.');
      const details = checkDetails(body, body.gender);
      if (body.adult !== true) throw new Refused('The person must be 18 or older and agree to take part.');
      if (another) await limit(`child:${me.phone_mac}`, 3, DAY, 'You can add 3 profiles a day. Please try tomorrow.');
      const id = another ? await newPerson(me.phone_mac, v.open(me.id, 'phone', me.phone)) : me.id;
      await run('UPDATE person SET gender=?, details=? WHERE id=?', body.gender, v.seal(id, 'details', details), id);
      if (another) await run('UPDATE session SET person=? WHERE hash=?', id, v.mac('session', token));
    },
    async switchProfile(token, body) {
      const me = await who(token), to = (await family(me)).find((p) => p.id === body.id);
      if (!to) throw new Refused('This profile is no longer here.', 404);
      await run('UPDATE session SET person=? WHERE hash=?', to.id, v.mac('session', token)); await run('UPDATE person SET seen=? WHERE id=?', now(), to.id);
    },
    async saveAnswers(token, body) {
      const me = await who(token);
      if (!me.gender) throw new Refused('Please add your details first.', 409);
      const answers = cleanAnswers({ ...(me.answers ? v.open(me.id, 'answers', me.answers) : {}), ...body.answers }, me.gender);
      const complete = isComplete(answers, me.gender);
      await run('UPDATE person SET answers=?, complete=? WHERE id=?', v.seal(me.id, 'answers', answers), complete ? 1 : 0, me.id);
      if (complete && !me.code) await setCode(me.id);
    },
    async changeCode(token) {
      const me = await ready(token);
      await limit(`rotate:${me.id}`, 10, HOUR, 'You changed your code many times. Please wait an hour.');
      await setCode(me.id);
    },
    async ask(token, body, ip) {
      const me = await ready(token), code = cleanCode(body.code), wrong = 'Too many wrong codes. Please try again in an hour.';
      if (me.paused) throw new Refused('Matching is paused. Turn it on in Settings first.', 409);
      if (await recent(`wrong:${me.phone_mac}`, HOUR) >= 5 || await recent(`wrong-ip:${ip}`, HOUR) >= 30) throw new Refused(wrong, 429);
      const other = code && await get('SELECT * FROM person WHERE code=? AND code_until>? AND complete=1 AND paused=0', code, now());
      if (!other || await blocked(other.phone_mac, me.phone_mac)) { // a blocked family is told nothing more
        await limit(`wrong:${me.phone_mac}`, 5, HOUR, wrong); await limit(`wrong-ip:${ip}`, 30, HOUR, wrong);
        throw new Refused('That code does not work. Codes change every 24 hours, so ask for the newest one.');
      }
      if (other.id === me.id) throw new Refused('This is your own code. Enter the other person’s code.');
      if (other.phone_mac === me.phone_mac) throw new Refused('This code belongs to someone on your own number.');
      if (await blocked(me.phone_mac, other.phone_mac)) throw new Refused('You have blocked this family. You can undo that in Settings.', 409);
      if (other.gender === me.gender) throw new Refused('This code cannot be matched with your profile.');
      const [low, high] = [me.id, other.id].sort();
      const old = await get('SELECT * FROM pair WHERE low=? AND high=?', low, high);
      if (old?.state === 'waiting' && old.asker !== me.id) throw new Refused('They have already asked you. Approve it in your requests.', 409);
      if (old) throw new Refused('You have already asked this person. Each pair gets one result.', 409);
      // Otherwise a second profile with other answers could be used to work out what she or he answered.
      if (await get(`SELECT 1 FROM pair WHERE (low=?1 AND high IN (SELECT id FROM person WHERE phone_mac=?2)) OR (high=?1 AND low IN (SELECT id FROM person WHERE phone_mac=?2))`, other.id, me.phone_mac)) throw new Refused('Someone on your number has already asked this person.', 409);
      await limit(`ask:${me.phone_mac}`, 10, DAY, 'You can send 10 requests a day. Please try tomorrow.');
      const id = randomUUID(), note = text(body.note, 60);
      await run('INSERT INTO pair(id,low,high,asker,note,shown_code,state,at) VALUES(?,?,?,?,?,?,?,?)', id, low, high, me.id, note ? v.seal(id, 'note', note) : null, code, 'waiting', now());
      then(() => notify(other.id, 'requests'));
    },
    async decide(token, body) {
      const me = await ready(token);
      const pair = await get("SELECT * FROM pair WHERE id=? AND state='waiting' AND asker<>? AND (low=? OR high=?)", String(body.id ?? ''), me.id, me.id, me.id);
      if (!pair) throw new Refused('This request is no longer waiting.', 404);
      if (body.approve !== true) { await run("UPDATE pair SET state='declined' WHERE id=?", pair.id); then(() => notify(pair.asker, 'results')); return; }
      const asker = await get('SELECT * FROM person WHERE id=?', pair.asker);
      if (!asker.complete) throw new Refused('They have a few new questions to answer first. Please try again later.', 409);
      const married = isMarried(me) || isMarried(asker);
      const { score, missed, areas } = compare(v.open(me.id, 'answers', me.answers), v.open(asker.id, 'answers', asker.answers));
      await run("UPDATE pair SET state='done', score=?, detail=? WHERE id=?", score, v.seal(pair.id, 'detail', { missed, areas, ...(married && { married }) }), pair.id);
      then(() => notify(pair.asker, 'results')); // the same alert as for a decline, so it gives nothing away
    },
    // Ends all contact between two families. The other side sees only "Not approved".
    async block(token, body) {
      const me = await who(token), pair = (await seenBy(me)).find((p) => p.id === body.id);
      if (!pair) throw new Refused('This match is no longer here.', 404);
      const other = await otherOf(pair, me.id);
      if (body.reason !== undefined) {
        if (!REPORTS.includes(body.reason)) throw new Refused('Please choose what is wrong.');
        await limit(`report:${me.phone_mac}`, 5, DAY, 'You can send 5 reports a day. Please try tomorrow.');
        const id = randomBytes(4).toString('hex'), note = pair.asker === other.id && pair.note ? v.open(pair.id, 'note', pair.note) : '';
        await run('INSERT INTO report VALUES(?,?,?,?,?)', id, now(), other.phone_mac, me.phone_mac, v.seal(id, 'report', { reason: body.reason, words: text(body.words, 500), note }));
        console.log('A new report is waiting. Read it with: node tools/reports.mjs');
      }
      await run('INSERT OR IGNORE INTO block VALUES(?,?)', me.phone_mac, other.phone_mac);
      await run(`UPDATE pair SET state='declined' WHERE state='waiting' AND ((low IN ${FAMILY} AND high IN ${FAMILY}) OR (low IN ${FAMILY} AND high IN ${FAMILY}))`, me.phone_mac, other.phone_mac, other.phone_mac, me.phone_mac);
      if (me.code) await setCode(me.id);
    },
    async unblock(token) { await run('DELETE FROM block WHERE mine=?', (await who(token)).phone_mac); },
    // Deletes one profile. True if another child is still on this number, who is then shown instead.
    async remove(token) {
      const me = await who(token), next = (await family(me)).find((p) => p.id !== me.id);
      if (next) {
        await run('UPDATE session SET person=? WHERE person=?', next.id, me.id);
        for (const d of await all('SELECT * FROM device WHERE person=?', me.id)) await run('UPDATE device SET person=?, address=? WHERE mac=?', next.id, v.seal(next.id, 'device', v.open(me.id, 'device', d.address)), d.mac);
      }
      await erase(me.id);
      if (!next) await run('DELETE FROM block WHERE mine=?', me.phone_mac);
      return !!next;
    },

    // Everything the browser is ever told. Nothing here comes from the other person
    // except the note they typed and the shared result: percentages, never answers.
    // One exception: her side is told that he is already married, before she approves.
    async state(token) {
      let me;
      try { me = await who(token); } catch (e) { if (e instanceof Refused) return { signedIn: false }; throw e; }
      const live = me.complete && !me.paused;
      if (live && me.code_until <= now()) { await setCode(me.id); me = await who(token); }
      if (now() - me.seen > HOUR) await run('UPDATE person SET seen=? - (id<>?) WHERE phone_mac=?', now(), me.id, me.phone_mac); // the one in use stays newest
      const phone = v.open(me.id, 'phone', me.phone);
      const kin = await family(me), seen = await seenByAll(kin), married = new Set(), mine = seen.find(([p]) => p.id === me.id)[1];
      if (me.gender === 'girl') for (const x of mine) if (x.state === 'waiting' && x.asker !== me.id && isMarried(await get('SELECT * FROM person WHERE id=?', x.asker))) married.add(x.id);
      const pairs = mine
        .map((p) => ({
          id: p.id, state: p.state, score: p.score, detail: p.detail ? v.open(p.id, 'detail', p.detail) : null, at: p.at, mine: p.asker === me.id,
          ...(married.has(p.id) && { married: true }),
          label: p.asker === me.id ? `${p.shown_code.slice(0, 3)}-${p.shown_code.slice(3)}` : (p.note ? v.open(p.id, 'note', p.note) : ''),
        }));
      return {
        signedIn: true, phone: `+${phone}`, gender: me.gender, details: me.details ? v.open(me.id, 'details', me.details) : null,
        answers: me.answers ? v.open(me.id, 'answers', me.answers) : {}, complete: !!me.complete,
        code: live ? me.code : null, codeLeft: live ? me.code_until - now() : null, pairs,
        settings: { ...prefs(me), paused: !!me.paused }, pushKey: push?.key ?? null,
        blocked: (await get('SELECT count(*) n FROM block WHERE mine=?', me.phone_mac)).n, news: newsIn(seen), more: kin.length < CHILDREN,
        family: seen.filter(([p]) => p.gender).map(([p, pairs]) => ({ id: p.id, name: v.open(p.id, 'details', p.details).name, gender: p.gender, me: p.id === me.id,
          waiting: pairs.filter((x) => x.asker !== p.id && x.state === 'waiting').length })),
      };
    },
    // For the phone apps, which look in the background now and then: only the ids of what is new.
    // It does not count as using Wifq, so an unused profile is still deleted on time.
    async news(token) {
      let me;
      try { me = await who(token); } catch (e) { if (e instanceof Refused) return { news: null }; throw e; }
      return { news: await newsFor(me) };
    },
    // Runs hourly: changes due codes, clears what has expired, deletes profiles unused for 180 days.
    async tidy() {
      for (const p of await all('SELECT id FROM person WHERE seen<?', now() - 180 * DAY)) await erase(p.id);
      await run('DELETE FROM session WHERE until<=?', now()); await run('DELETE FROM otp WHERE until<=?', now());
      await run('DELETE FROM report WHERE at<?', now() - 180 * DAY); await run('DELETE FROM block WHERE mine NOT IN (SELECT phone_mac FROM person)');
      for (const p of await all('SELECT id FROM person WHERE complete=1 AND paused=0 AND code_until<=?', now())) await setCode(p.id);
      await run('DELETE FROM hit WHERE at<?', now() - DAY);
    },
  };
  const how = { state: { read: true }, news: { read: true } };
  return {
    db, close: () => db.close(), health: () => action(() => get('SELECT 1 ok'), { read: true })(),
    async requestOtp({ phone: raw }, ip) {
      const { phone, code } = await newOtpFor(raw, ip); // saved first, so a slow message holds nobody up
      return (await sendOtp(phone, code)) ?? {};
    },
    ...Object.fromEntries(Object.entries(actions).map(([name, fn]) => [name, action(fn, how[name])])),
  };
}
