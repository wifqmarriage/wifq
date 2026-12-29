import { asks, worded } from '/logic.js';
const main = document.getElementById('main'), $ = (s) => main.querySelector(s);
// Texts are written in English here and looked up in ml.js for Malayalam. {0} marks where a value goes.
let lang = 'en', ML = {}, RAW = [];
const L = (text, ...v) => (ML[text] ?? text).replace(/\{(\d)\}/g, (_, i) => v[i]);
const h = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const LOCK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 7V5a4 4 0 0 1 8 0v2h1v8H3V7zm2 0h4V5a2 2 0 0 0-4 0z"/></svg>';
const secret = (t = 'Not shared with the person you send your code to.') => `<p class="private">${LOCK}${L(t)}</p>`;
// One leaf of the logo, 2r wide, moved sideways by x (and a little down, as in the logo).
const leaf = (r, x) => { const y = x * .41, s = r * .2, l = x - r, t = y - r, e = x + r, d = y + r, f = (...n) => n.map((v) => +v.toFixed(1)).join(' ');
  return `M${f(x, t)}L${f(e - s, t)}A${s} ${s} 0 0 1 ${f(e, t + s)}L${f(e, y)}A${r} ${r} 0 0 1 ${f(x, d)}L${f(l + s, d)}A${s} ${s} 0 0 1 ${f(l, d - s)}L${f(l, y)}A${r} ${r} 0 0 1 ${f(x, t)}Z`; };

// The two leaves as glass: a solid pomegranate leaf behind, a frosted teal leaf in front.
// gap runs from 0 (one fully over the other) to 44 (apart). The blur is built from thin layers: with a real
// blur filter, some Android phones left part of the card around the picture undrawn.
let arts = 0;
const soft = (d) => [4, 13, 22, 31, 40, 50].map((w) => `<path d="${d}" fill="#ff6a4d" stroke="#ff6a4d" stroke-width="${w}" stroke-linejoin="round" opacity=".087"/>`).join('');
function art(gap, cls = '') {
  const k = `g${++arts}`, back = leaf(42, gap), front = leaf(42, -gap);
  return `<svg class="art ${cls}" viewBox="-92 -64 184 140" aria-hidden="true"><defs>
    <linearGradient id="${k}a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffc13d"/><stop offset="1" stop-color="#f0336b"/></linearGradient>
    <linearGradient id="${k}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5fe0b0" stop-opacity=".74"/><stop offset="1" stop-color="#006b4f" stop-opacity=".88"/></linearGradient>
    <linearGradient id="${k}c" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".45" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-color="#fff" stop-opacity=".5"/></linearGradient>
    <radialGradient id="${k}d" class="dim"><stop offset="0" stop-color="currentColor" stop-opacity=".62"/><stop offset=".5" stop-color="currentColor" stop-opacity=".3"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient><clipPath id="${k}e"><path d="${front}"/></clipPath></defs>
    <ellipse class="shade" cx="0" cy="62" rx="${66 + gap * .6}" ry="19" fill="url(#${k}d)"/>
    <g class="back"><path d="${back}" fill="url(#${k}a)"/><path d="${back}" fill="none" stroke="url(#${k}c)" stroke-width="1.4"/></g>
    <g class="front"><g clip-path="url(#${k}e)"><path d="${front}" class="base"/>${soft(leaf(28, gap))}<path d="${front}" fill="url(#${k}b)"/></g><path d="${front}" fill="none" stroke="url(#${k}c)" stroke-width="1.6"/></g></svg>`;
}
const TABS = ['home', 'matches', 'answers', 'settings'], bar = document.getElementById('tabs'), tabs = [...bar.children];
const icon = (d) => `<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
// A link sent with a code carries it after "#", which is never sent to a server. It waits here until they can use it.
let invited = '';
{ const c = /^#([A-Z0-9]{3})([A-Z0-9]{3})$/i.exec(location.hash); if (c) { sessionStorage.setItem('invited', `${c[1]}-${c[2]}`.toUpperCase()); history.replaceState(null, '', '/'); } addEventListener('hashchange', () => location.reload()); invited = sessionStorage.getItem('invited') ?? ''; }
let S, Q, relations, reports, phone = '', testCode = '', list = [], at, half = 0, draft = {}, shownAt = 0, lifted = 0, todo = false, inside = '', clock, tick, tab = 'home', fresh = false;

async function api(path, data, keepalive = false) {
  let res;
  try { res = await fetch(`/api/${path}`, data ? { method: 'POST', keepalive, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : {}); }
  catch { throw new Error('No connection. Please check your internet and try again.'); }
  const out = await res.json();
  if (res.status === 401) unsent = {}; // never kept for whoever signs in next
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}
// Answers wait here while someone goes through the questions, so no screen waits for the server.
// They are sent together at the end, on leaving the questions, and when the page is hidden or closed.
let unsent = {}, sending = Promise.resolve();
function keep(id, answer) {
  unsent[id] = answer; const a = { ...S.answers, [id]: answer }, out = {};
  // The same rule as cleanAnswers on the server: an answer that no longer applies goes.
  for (const q of RAW) { const x = a[q.id], need = x && asks(q, out, S.gender); if (need && !(need.own && x[0] < 0) && !(q.fact && need.seek && !(x[2] > 0))) out[q.id] = x; }
  S = { ...S, answers: out };
}
function sendAnswers() {
  const job = sending.then(async () => {
    const answers = { ...unsent }; if (!Object.keys(answers).length) return;
    const n = await api('answers', { answers }, true); // true: it still arrives if the page closes now
    // What was answered while this was on its way stays for the next time.
    unsent = Object.fromEntries(Object.entries(unsent).filter(([id, a]) => answers[id] !== a));
    const later = Object.entries(unsent); S = n; for (const [id, a] of later) keep(id, a);
  });
  sending = job.catch(() => {});
  return job;
}
const closing = () => { if (Object.keys(unsent).length) sendAnswers().catch(() => {}); };
document.addEventListener('visibilitychange', () => { if (document.hidden) closing(); }); addEventListener('pagehide', closing);
function say(t) { const el = document.getElementById('say'); el.textContent = L(t); clearTimeout(say.t); say.t = setTimeout(() => { el.textContent = ''; }, 4000); }
// Draws one screen. view picks the tab or 'question'; move is how it arrives: on, back, tab, or nothing.
function show(html, { view = 'signin', size = '', move = 'on', where = '', right = '' } = {}) {
  clearInterval(clock); clearInterval(tick);
  document.body.dataset.view = view; main.dataset.move = move;
  main.className = size; main.innerHTML = html;
  document.getElementById('where').innerHTML = where;
  const n = TABS.indexOf(view), waiting = S.signedIn ? S.pairs.filter((p) => !p.mine && p.state === 'waiting').length : 0;
  const jump = bar.hidden; bar.hidden = n < 0;
  for (const b of tabs) {
    b.toggleAttribute('aria-current', b.dataset.tab === view); if (b.dataset.tab === view) b.setAttribute('aria-current', 'page');
    b.querySelector('b')?.remove();
    const mark = b.dataset.tab === 'home' ? waiting : b.dataset.tab === 'matches' && fresh ? L('New') : 0;
    if (mark) b.insertAdjacentHTML('beforeend', `<b>${mark}</b>`);
  }
  if (n >= 0) lens.to(n, jump);
  tellBar();
  const out = document.getElementById('account'); out.innerHTML = right || (S.signedIn ? n < 0 ? `<button class="link" id="out">${L('Sign out')}</button>` : '' : `<button class="link" id="lang" lang="${lang === 'ml' ? 'en' : 'ml'}">${lang === 'ml' ? 'English' : 'മലയാളം'}</button>`);
  document.getElementById('lang')?.addEventListener('click', act(async () => { await speak(lang === 'ml' ? 'en' : 'ml'); start(''); }));
  document.getElementById('out')?.addEventListener('click', act(signOut));
  document.title = `${waiting ? `(${waiting}) ` : ''}${L('Wifq: private marriage matching')}`;
  main.focus({ preventScroll: true }); scrollTo(0, 0);
  // What has been on screen here does not need an alert later.
  window.phone?.({ do: 'seen', ids: S.news ?? [] });
}
// The Back button of an Android phone. Says false when there is nothing to go back to.
window.phoneBack = () => {
  const box = document.querySelector('dialog[open]'); if (box) { box.close(''); return true; }
  const b = ['prev', 'home', 'back'].map((id) => document.getElementById(id)).find((x) => x && !x.disabled); if (b) { b.click(); return true; }
  if (!bar.hidden && tab !== 'home') { tab = 'home'; portal('tab'); return true; }
  return false;
};
async function must(m) { const r = await window.phone(m); if (r.error) throw new Error(r.error); return r; }
async function signOut() { await sendAnswers(); await dropDevice(); S = await api('logout', {}); tab = 'home'; fresh = false; start(); }
const pick = (name) => { tab = name; portal('tab'); };
for (const b of tabs) b.addEventListener('click', () => pick(b.dataset.tab));
// The iPhone app has Apple's own tab bar in place of this one (WebController.swift). The page tells it what to show, and it calls phoneTab.
function tellBar() {
  if (!window.phoneBar) return;
  const away = bar.hidden || !!document.querySelector('dialog[open]');
  window.phone({ do: 'tabs', at: away ? -1 : tabs.findIndex((b) => b.hasAttribute('aria-current')), names: tabs.map((b) => b.querySelector('span').textContent), marks: tabs.map((b) => b.querySelector('b')?.textContent ?? '') });
}
if (window.phoneBar) {
  document.body.classList.add('own-bar');
  window.phoneTab = (name) => { if (!bar.hidden && TABS.includes(name)) pick(name); };
  new MutationObserver(tellBar).observe(document.body, { subtree: true, attributeFilter: ['open'] }); // a question box covers the page, so the bar steps aside
  addEventListener('pageshow', (e) => { if (e.persisted) tellBar(); }); // back from the privacy page
}
// The glass on the bottom bar. Touch it and it lifts, slide to carry it to another tab, let go to open that tab.
// It holds a bigger copy of the tabs, so what is under it looks magnified; the real ones are masked there (style.css).
const lens = (() => {
  const glass = document.createElement('div'), last = tabs.length - 1, calm = matchMedia('(prefers-reduced-motion: reduce)');
  glass.className = 'lens'; glass.setAttribute('aria-hidden', 'true'); glass.innerHTML = '<div class="lens-clip"><div class="lens-bend"><div class="lens-row"></div></div></div><div class="lens-rim"></div>'; bar.append(glass);
  const bends = [...document.querySelectorAll('#bend [data-k], #bend-text [data-k]')].map((el) => [el, Number(el.dataset.k)]);
  const maps = document.querySelectorAll('#bend feImage, #bend-text feImage'), size = (el, w, h) => { el.setAttribute('width', w.toFixed(1)); el.setAttribute('height', h.toFixed(1)); };
  let wide = 0, tall = 0; // the bar inside its edge. Older Android web views read a filter's 100% as the whole screen, so the maps get their size in pixels.
  new ResizeObserver(() => { wide = bar.offsetWidth; tall = bar.offsetHeight; if (wide) size(document.querySelector('#bend-bar feImage'), wide, tall); wide -= 8; tall -= 8; }).observe(bar);
  let x = 0, vx = 0, goal = 0, up = 0, vup = 0, home = 0, held = null, box, from = 0, over = 0, moved = false, chose = -1e9, then = 0, frame = 0;
  const draw = () => {
    const pull = calm.matches ? 0 : Math.min(14, Math.abs(vx) * 1.4);
    const e = up * 8 + pull * .5, y = up * 7 - pull * .22;
    // The edge shows a little colour only while a tab's icon or name is passing under it: none when the glass sits right on a tab.
    const off = Math.max(0, Math.min(1, (Math.abs(x - Math.round(x)) - .08) / .24)), tint = Math.max(0, up) * off * off * (3 - 2 * off);
    for (const [k, v] of [['--x', x.toFixed(4)], ['--up', Math.max(0, up).toFixed(3)], ['--e', `${e.toFixed(2)}px`], ['--y', `${y.toFixed(2)}px`], ['--tint', tint.toFixed(3)]]) bar.style.setProperty(k, v);
    // How strongly its edge bends what is under it. The filters are in index.html, made by tools/glass.py.
    const bent = up > .01; bar.classList.toggle('lifted', bent); if (!bent) return;
    for (const [el, k] of bends) el.setAttribute('scale', (k * Math.min(1.1, up)).toFixed(1)); for (const el of maps) size(el, wide / tabs.length + 2 * e, tall + 2 * y);
  };
  const step = (now) => {
    const time = Math.min(.05, (now - then) / 1000); then = now;
    for (let left = time; left > 0; left -= 1 / 240) { // two springs, in small steps so they behave the same at any frame rate
      const d = Math.min(left, 1 / 240), lift = held !== null || Math.abs(goal - x) > .3 ? 1 : 0;
      vx += ((goal - x) * (moved ? 900 : 300) - vx * (moved ? 52 : 27)) * d; x += vx * d;
      vup += ((lift - up) * 420 - vup * 27) * d; up += vup * d;
    }
    const still = held === null && Math.abs(goal - x) < .001 && Math.abs(vx) < .01 && Math.abs(up) < .002 && Math.abs(vup) < .02;
    if (still) { x = goal; vx = up = vup = 0; }
    draw(); frame = still ? 0 : requestAnimationFrame(step);
  };
  const go = () => {
    if (calm.matches || document.hidden) { cancelAnimationFrame(frame); frame = 0; x = goal; vx = vup = 0; up = held === null ? 0 : 1; draw(); } else if (!frame) { then = performance.now(); frame = requestAnimationFrame(step); }
  };
  const spot = (e) => { const p = (e.clientX - box.left) / box.width * tabs.length - .5; return p < 0 ? p * .15 : p > last ? last + (p - last) * .15 : p; };
  const near = (p) => Math.max(0, Math.min(last, Math.round(p)));
  const drop = () => { held = null; moved = false; goal = home; go(); };
  bar.addEventListener('pointerdown', (e) => {
    if (held !== null || !e.isPrimary || e.button) return;
    const a = tabs[0].getBoundingClientRect(), b = tabs[last].getBoundingClientRect();
    box = { left: a.left, width: b.right - a.left }; held = e.pointerId; from = e.clientX; moved = false; goal = over = near(spot(e));
    bar.setPointerCapture(held); go();
  });
  bar.addEventListener('pointermove', (e) => {
    if (e.pointerId !== held) return;
    if (!moved && Math.abs(e.clientX - from) < 6) return;
    moved = true; goal = spot(e); if (near(goal) !== over) { over = near(goal); if (window.WifqAndroid) window.phone({ do: 'tick' }); else navigator.vibrate?.(6); } go();
  });
  bar.addEventListener('pointerup', (e) => { if (e.pointerId !== held) return; home = near(goal); chose = performance.now(); drop(); pick(TABS[home]); });
  for (const k of ['pointercancel', 'lostpointercapture']) bar.addEventListener(k, (e) => { if (e.pointerId === held) drop(); });
  // Letting go already opened the tab, so the click that follows must not open it again. A keyboard's click has no detail.
  bar.addEventListener('click', (e) => { if (e.detail && performance.now() - chose < 600) e.stopPropagation(); }, true);
  bar.addEventListener('contextmenu', (e) => { if (held !== null) e.preventDefault(); });
  return { to(n, jump) {
    const row = tabs.map((b) => `<span class="copy">${b.innerHTML.replaceAll(' data-t=""', '')}</span>`).join('');
    glass.querySelector('.lens-row').innerHTML = row;
    home = n; if (held === null) goal = n; if (jump) { x = n; vx = up = vup = 0; draw(); } go();
  } };
})();
// Asks before something that cannot be undone.
function sure(title, text, yes) {
  const box = document.getElementById('sure'), set = (id, t) => { document.getElementById(id).textContent = L(t); };
  set('sure-t', title); set('sure-d', text); set('sure-yes', yes); box.returnValue = ''; box.showModal();
  return new Promise((done) => { box.onclose = () => done(box.returnValue === 'yes'); document.getElementById('sure-no').onclick = () => box.close(''); document.getElementById('sure-yes').onclick = () => box.close('yes'); });
}
// Runs one action at a time and puts any problem beside the form it came from.
function act(fn) {
  return async (e) => {
    e.preventDefault?.();
    const box = e.currentTarget, button = box.matches('form') ? box.querySelector('.main') : box, err = box.closest('form, .card, main')?.querySelector('.error');
    if (button.disabled) return;
    button.disabled = true; if (err) err.textContent = '';
    try { await fn(box.matches('form') ? Object.fromEntries(new FormData(box)) : null); }
    catch (x) {
      if (x.status === 401) { S = { ...S, signedIn: false }; start(); say(x.message); }
      else if (err?.isConnected) err.textContent = L(x.message); else say(x.message);
    } finally { button.disabled = false; }
  };
}
const on = (sel, fn, ev = 'click') => main.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, act(fn)));
const ERR = '<p class="error" role="alert"></p>';

function start(move = 'tab') {
  document.getElementById('test').hidden = !S.test;
  if (!S.signedIn) { tab = 'home'; return signIn(); }
  if (!S.gender) return profile();
  if (!S.complete) return ask(core());
  portal(move);
}

function signIn(move) {
  show(`<div class="intro">${art(24, 'big')}<h1>${L('See how well two people match, without showing anyone’s answers')}</h1>
    <p class="lead">${L('Answer some questions and share a code. Both sides see how well you match, never the answers.')}</p><p class="hint">${L('One exception: a girl’s family is told if the man is already married.')}</p></div>
    <div class="plain"><form><div><label for="p">${L('WhatsApp number')}</label><input id="p" name="phone" type="tel" autocomplete="tel" inputmode="tel" required value="${h(phone)}" aria-describedby="ph">
    <p class="hint" id="ph">${L('For a girl, use a parent’s, wali’s or family member’s number. Do not use her own.')}</p>${secret()}</div>
    ${ERR}<button class="main">${L('Send code on WhatsApp')}</button></form></div>`, { move });
  on('form', async (f) => { phone = f.phone; testCode = (await api('otp', { phone })).testCode ?? ''; otp(); }, 'submit');
}
function otp() {
  show(`<h1>${L('Enter the code')}</h1><p class="lead">${testCode ? L('Test mode: your code is {0}.', `<strong>${h(testCode)}</strong>`) : L('We sent 6 digits on WhatsApp to {0}.', h(phone))} ${L('It works for 5 minutes.')}</p>
    <div class="plain"><form><div><label for="c">${L('6-digit code')}</label><input id="c" class="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" title="${L('6 digits')}" required></div>
    ${ERR}<button class="main">${L('Continue')}</button></form></div><p class="foot"><button class="link" id="back">${L('Change number or send again')}</button></p>`);
  $('#c').focus(); $('#c').addEventListener('input', (e) => { if (/^\d{6}$/.test(e.target.value)) e.target.form.requestSubmit(); });
  on('form', async (f) => { S = await api('verify', { phone, code: f.code }); testCode = ''; start(); checkDevice(); }, 'submit');
  on('#back', () => signIn('back'));
}
function profile(another = false) {
  show(`<h1>${another ? L('Who else is this for?') : L('Who is this for?')}</h1><p class="lead">${L('These details stay private. Then come about 50 short questions. Every answer is saved, so you can stop and continue later.')}</p>
    <div class="plain"><form><fieldset><legend>${L('The person looking to marry is a')}</legend><div class="seg">
      <label class="pick"><input type="radio" name="gender" value="boy" required>${L('Boy')}</label><label class="pick"><input type="radio" name="gender" value="girl">${L('Girl')}</label></div></fieldset>
    <div><label for="n" id="nl">${L('Name')}</label><input id="n" name="name" maxlength="60" autocomplete="off" required>${secret()}</div>
    <div><label for="pl">${L('Place')}</label><input id="pl" name="place" maxlength="80" autocomplete="off" required>${secret()}</div>
    <div id="boy" hidden><span class="label">${L('Phone number')}</span><p>${h(S.phone)}</p>${secret()}</div>
    <div id="girl" hidden><label for="r">${L('Whose WhatsApp number is {0}?', h(S.phone))}</label><select id="r" name="relation"><option value="">${L('Choose')}</option>${relations.map((r) => `<option value="${h(r)}">${h(L(r))}</option>`).join('')}</select>
      <p class="hint">${L('We never ask for the girl’s own number. If this is hers, sign out and use a family number.')}</p>${secret()}</div>
    <label class="check"><input type="checkbox" name="adult" required><span>${L('This person is 18 or older, agrees to take part and will answer the questions personally.')}</span></label>
    ${ERR}<button class="main">${L('Start the questions')}</button></form></div>`, another ? { where: ' ', right: `<button class="round" id="home" aria-label="${L('Close')}">${icon('m6.5 6.5 11 11M17.5 6.5l-11 11')}</button>` } : {});
  if (another) document.getElementById('home').addEventListener('click', () => portal('back'));
  main.querySelectorAll('[name=gender]').forEach((el) => el.addEventListener('change', () => {
    const girl = el.value === 'girl'; $('#girl').hidden = !girl; $('#boy').hidden = girl; $('#r').required = girl; $('#nl').textContent = girl ? L('Girl’s name') : L('Boy’s name');
  }));
  on('form', async (f) => { S = await api('profile', { ...f, adult: f.adult === 'on', another }); tab = 'home'; fresh = false; start(); }, 'submit');
}
async function switchTo(id) { await sendAnswers(); S = await api('profile/switch', { id }); tab = 'home'; inside = ''; fresh = false; start(); }
const isMarried = () => S.gender === 'boy' && S.answers.married?.[0] === RAW.find((q) => q.id === 'married').boysOnly;
const core = () => Q.filter((q) => q.core), done = (l) => l.filter((q) => S.answers[q.id]).length;
const open = (l) => l.filter((q) => asks(q, S.answers, S.gender)); // the questions that apply right now
// With only = true, Next jumps over what is already answered.
function ask(questions, only = false) { list = questions; todo = only; draft = {}; const l = open(list); go(l.find((q) => !S.answers[q.id]) ?? l[0]); }
function go(q, move, part = 0) { at = q.id; half = part; question(move); }
// Back to where the questions were opened from: a category's list, or the page.
async function leaveQuestions() { await sendAnswers(); if (inside && S.complete) area(inside, 'back'); else { inside = ''; start(); } }
// Everything still open, in every category, one after another.
const left = () => open(Q).filter((q) => !S.answers[q.id]);
// Moves on by place in the full list, because an answer can add or remove what follows.
async function next() {
  const from = list.findIndex((q) => q.id === at), q = open(list.slice(from + 1)).find((x) => !todo || !S.answers[x.id]);
  // In the first round, a changed answer can also leave an earlier question open.
  const missed = q ? null : open(list).find((x) => x.core && !S.answers[x.id]);
  if (q ?? missed) go(q ?? missed); else { await leaveQuestions(); say('Answers saved'); }
}
// One small step per screen. A fact has two: my own answer, then what I accept in the other person.
// A tap answers and moves on by itself; the keyboard and screen readers use the Next button.
function question(move = 'on') {
  const q = Q.find((x) => x.id === at), old = S.answers[q.id], live = open(list), here = live.indexOf(q), part = live.filter((x) => x.area === q.area);
  const { own, seek } = asks(q, S.answers, S.gender), boy = S.gender === 'boy', two = own && seek, t = worded(q, S.gender);
  const other = !S.complete && S.family?.find((p) => !p.me); // someone else on this number to go back to
  const mine = draft[q.id] ?? old?.[0], accepting = seek && (!own || half === 1 && mine >= 0), weigh = accepting || !q.fact, last = here === live.length - 1 && (!two || accepting);
  const tone = (i) => q.tones ? `<svg class="tone" viewBox="0 0 24 24" aria-hidden="true">${q.tones[i] ? `<circle cx="12" cy="12" r="11.5" fill="${q.tones[i]}"/>` : '<circle class="none" cx="12" cy="12" r="10.5"/>'}</svg>` : '';
  const rows = (type, name, on, skip) => t.options.map((o, i) => i === skip ? '' : type === 'chip' ? `<label class="chip"><input type="checkbox" name="${name}" value="${i}" ${on(i) ? 'checked' : ''}><span>${tone(i)}${h(o)}</span></label>` : `<label class="pick"><input type="radio" name="${name}" value="${i}" required ${on(i) ? 'checked' : ''}>${q.tones ? `<span class="toned">${tone(i)}${h(o)}</span>` : h(o)}</label>`).join('');
  const body = accepting
    ? `<fieldset id="accept"><legend><h1>${h(q.seek ?? (boy ? L('Which answers would you accept from her?') : L('Which answers would you accept from him?')))}</h1></legend><p class="hint">${q.seek ? '' : `${h(/^Your /.test(q.text) ? q.text.replace('Your', boy ? 'Her' : 'His') : `“${q.text}”`)}. `}${L('Choose as many as you like.')}${own && (lang === 'ml' ? /ഞാൻ|എന്റെ|എനിക്ക|ഞങ്ങ/ : /\b(I|me|my)\b/).test(q.options) ? ` ${boy ? L('“I” and “my” here mean her.') : L('“I” and “my” here mean him.')}` : ''}</p>
      <button type="button" class="any" id="every"><span>${L('Any of these is fine')}</span></button><div class="chips">${rows('chip', 'ok', (i) => old && old[2] >> i & 1, boy ? q.boysOnly : -1)}</div></fieldset>`
    : `<fieldset><legend><h1>${h(t.text)}</h1></legend>${q.id === 'married' && boy ? `<p class="note">${L('If you are married now, her family is told before a match. It is the only answer Wifq ever passes on.')}</p>` : q.fact ? `<p class="hint">${L('Answer about yourself.')}</p>` : q.multi ? `<p class="hint">${L('Choose as many as you like.')}</p>` : ''}<div class="${q.multi ? 'chips' : 'tiles'}">${q.multi ? rows('chip', 'many', (i) => old && old[0] >> i & 1, -1) : rows('pick', 'o', (i) => mine === i, boy ? -1 : q.boysOnly)}</div></fieldset>`;
  show(`${live.length > 1 ? `<progress max="${live.length}" value="${here + (accepting && two ? .5 : 0)}" aria-label="${L('Progress')}"></progress>` : ''}
    <p class="who">${q.fact ? accepting ? `<b class="them">${boy ? L('About her') : L('About him')}</b>` : `<b>${L('About you')}</b>` : `<b>${L('Your view')}</b>`}<span>${two ? L('Step {0} of 2', accepting ? 2 : 1) : ''}</span></p>
    <form>${body}
    ${weigh ? `<p class="hint">${L('Then tap how important it is, and you go on. If a “Must match” is not met, the percentage is halved.')}</p>` : ''}${ERR}
    <div class="dock${weigh ? ' tall' : ''}">${weigh ? `<fieldset id="weigh"><legend>${L('How important is this to you?')}</legend><div class="seg">${['Flexible', 'Important', 'Must match'].map((o, i) => `<label class="pick"><input type="radio" name="i" value="${i}" ${(old?.[1] ?? 1) === i ? 'checked' : ''}>${L(o)}</label>`).join('')}</div></fieldset>` : ''}${q.core ? '' : `<button type="button" id="skip">${L('Skip')}</button>`}<button class="main">${last ? L('Save') : L('Next')}</button></div></form>
    ${S.test ? `<button class="link" id="fill">${L('Test only: fill the rest with random answers')}</button>` : ''}`, { view: 'question', move,
    where: `<button class="round" id="prev" aria-label="${L('Back')}" ${here || accepting && two || S.complete ? '' : 'disabled'}>${icon('m14.5 5-7 7 7 7')}</button><p class="where"><strong>${h(L(q.area))}</strong><span>${live.length > 1 ? L(q.core ? '{0} of {1}' : '{0} of {1}, optional', part.indexOf(q) + 1, part.length) : L('Change your answer')}</span></p>`,
    right: S.complete || other ? `<button class="round" id="home" aria-label="${L('Close')}">${icon('m6.5 6.5 11 11M17.5 6.5l-11 11')}</button>` : '' });
  shownAt = performance.now();
  const form = $('form'), bits = (sel) => [...main.querySelectorAll(sel)].reduce((n, el) => n + 2 ** el.value, 0);
  on('form', async (f) => {
    const accept = bits('#accept :checked'), many = bits('[name=many]:checked');
    if (two && !accepting) { draft[q.id] = +f.o; return go(q, 'on', 1); }
    if (q.multi && !many) throw new Error('Please choose at least one, or skip.');
    if (accepting && !accept) throw new Error('Please choose at least one answer you would accept.');
    keep(q.id, q.fact ? [own ? two ? mine : +f.o : -1, +(f.i ?? 0), accept] : [q.multi ? many : +f.o, +f.i]); delete draft[q.id]; await next();
  }, 'submit');
  // Only a finger or mouse moves on by itself. Arrow keys also "click" a radio, and a second tap can arrive from the last screen.
  form.addEventListener('pointerup', () => { lifted = performance.now(); });
  const tapped = () => performance.now() - lifted < 500 && lifted - shownAt > 350, send = () => setTimeout(() => { if (form.isConnected) form.requestSubmit(); }, 190);
  if (!q.multi && !accepting) main.querySelectorAll('[name=o]').forEach((el) => el.addEventListener('click', () => { if (!tapped()) return; if (!weigh) return send(); $('#weigh').classList.add('now'); }));
  main.querySelectorAll('[name=i]').forEach((el) => el.addEventListener('click', () => { if (tapped() && (q.multi ? bits('[name=many]:checked') : accepting ? bits('#accept :checked') : $('[name=o]:checked'))) send(); }));
  on('#skip', next);
  // Going back to a question with two steps opens its second one.
  const before = live[here - 1], back = before && asks(before, S.answers, S.gender);
  const leave = () => { if (two && accepting) return go(q, 'back', 0); if (before) return go(before, 'back', back.own && back.seek && S.answers[before.id] ? 1 : 0); return leaveQuestions(); };
  for (const [id, fn] of [['prev', leave], ['home', other ? () => switchTo(other.id) : leaveQuestions]]) document.getElementById(id)?.addEventListener('click', act(fn));
  document.getElementById('every')?.addEventListener('click', () => { main.querySelectorAll('#accept input').forEach((el) => { el.checked = true; }); $('[name=i][value="0"]').checked = true; send(); });
  on('#fill', async () => {
    const any = (n) => Math.floor(Math.random() * n), answers = { ...S.answers };
    for (const x of Q) {
      const a = !answers[x.id] && asks(x, answers, S.gender);
      if (a) answers[x.id] = x.fact ? [a.own ? any(2) : -1, a.seek ? any(2) : 0, a.seek ? (any(4) ? 3 : 1) : 0] : [x.multi ? 1 + any(2 ** x.options.length - 1) : any(2), any(2)];
    }
    S = await api('answers', { answers }); unsent = {}; start();
  });
}
// One category as a list: each question with my answer under it. A tap opens that one question and comes back here.
function area(name, move = 'on') {
  const all = Q.filter((q) => q.area === name), l = open(all), n = done(l), few = (o) => o.length > 3 ? L('{0} and {1} more', o.slice(0, 3).join(', '), o.length - 3) : o.join(', ');
  const line = (q) => {
    const a = S.answers[q.id], t = worded(q, S.gender), pick = (m) => t.options.filter((_, i) => m >> i & 1); if (!a) return '';
    const mine = q.multi ? few(pick(a[0])) : t.options[a[0]] ?? '', ok = pick(a[2] ?? 0);
    return [mine, ok.length && L('Accepts: {0}', ok.length >= t.options.length - (q.boysOnly === undefined ? 0 : 1) ? L('any') : few(ok))].filter(Boolean).join('. ');
  };
  show(`<h1>${h(L(name))}</h1><p class="lead">${L('{0} of {1} answered. Tap a question to change it.', n, l.length)}</p>${n < l.length ? `<button class="main wide" id="rest">${L('Answer the {0} left', l.length - n)}</button>` : ''}
    <ul class="list areas lines">${l.map((q) => { const a = S.answers[q.id], text = a && a[0] < 0 || !a && !asks(q, S.answers, S.gender).own ? q.seek ?? q.text : worded(q, S.gender).text; return `<li><button data-q="${q.id}"><span><strong>${h(text)}</strong><span class="${a ? 'mine' : 'open'}">${a ? h(line(q)) : L('Not answered yet')}</span></span></button></li>`; }).join('')}</ul>`,
  { view: 'question', size: 'mid', move, where: `<button class="round" id="prev" aria-label="${L('Back to all categories')}">${icon('m14.5 5-7 7 7 7')}</button><p class="where"><strong>${L('Your answers')}</strong></p>`, right: ' ' });
  document.getElementById('prev').addEventListener('click', () => { inside = ''; tab = 'answers'; portal('back'); });
  on('#rest', () => ask(all, true));
  for (const b of main.querySelectorAll('[data-q]')) b.addEventListener('click', () => { list = Q.filter((q) => q.id === b.dataset.q); todo = false; draft = {}; go(list[0]); });
}
// Ideas to talk about. They come with the category, not from anyone's answers.
const TALK = {
  'About you': 'your past, your plans and what each family expects', 'Your deen': 'prayer, Quran and the group you are close to', 'As husband and wife': 'what each of you can offer and what each expects', 'Looks and style': 'dress, grooming and what matters to each family', Practices: 'what you will do together and what you will leave to each other',
  'Learning and voices': 'who you learn from', Faith: 'how faith should look at home', Family: 'where to live and how much parents take part', Children: 'when to have children and how to raise them',
  'Work and study': 'the wife’s work, study and living abroad', Money: 'saving, loans and who pays for what', Wedding: 'mahr, gifts and the size of the wedding', 'Home life': 'housework and big decisions',
  Food: 'cooking and eating habits', Interests: 'how you like to spend free time', 'Your nature': 'how you each handle stress and anger', 'Understanding each other': 'arguments, phones and privacy', Lifestyle: 'habits, travel and social life', Health: 'health tests and conditions',
};
const word = (n) => n >= 80 ? 'Strong' : n >= 60 ? 'Good' : n >= 40 ? 'Mixed' : 'Ask about it';
// The man speaks with her wali, never with her. So each side is pointed to the wali.
const wali = (him, her) => S.gender === 'boy' ? him : her;
function detail(p, open) {
  if (!p.detail) return `<p class="hint">${L('This match was approved before category results were added, so only the total is shown.')}</p>`;
  const shown = p.detail.areas.filter(([, n]) => n !== null), few = p.detail.areas.filter(([, n]) => n === null).map(([a]) => a), low = shown.filter(([, n]) => n < 60).sort((a, b) => a[1] - b[1]).slice(0, 3);
  return `${p.detail.married ? married() : ''}${p.detail.missed ? `<p class="note">${L('At least one “Must match” was not met, so the total was halved.')} ${L(wali('Ask her wali about it before going further.', 'Let your wali ask about it before going further.'))}</p>` : ''}
    <details ${open ? 'open' : ''}><summary>${L('Result in each category')}</summary>
    <ul class="dials">${shown.map(([a, n]) => `<li>${dial(n)}<strong>${h(L(a))}</strong><span class="n">${L(word(n))}<span class="sr">, ${n === 90 ? '90%+' : n === 10 ? L('up to 10%') : L('about {0}%', n)}</span></span></li>`).join('')}</ul>
    <p class="hint near">${L('Percentages are rounded to the nearest 10.')}</p>
    ${low.length ? `<p class="talk"><strong>${L(wali('Good to ask her wali about', 'Good for your wali to ask about'))}</strong></p><ul class="talks">${low.map(([a]) => `<li>${h(L(a))}: ${L(TALK[a])}</li>`).join('')}</ul>` : ''}
    ${few.length ? `<p class="hint">${L('Too few shared answers to show: {0}.', few.map((a) => h(L(a))).join(', '))}</p>` : ''}</details>`;
}
// One ring per category. Good is marigold and a low one is rose; the word under it says the same.
const dial = (n) => `<svg class="dial${n < 60 ? ' low' : n < 80 ? ' mid' : ''}" viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="30"/><circle class="on" cx="36" cy="36" r="30" pathLength="100" stroke-dasharray="${n} 100"/><text x="36" y="42.5">${n === 90 ? '90+' : n === 10 ? '≤10' : n}</text></svg>`;
const date = (t) => new Date(t).toLocaleDateString(lang === 'ml' ? 'ml-IN' : undefined, { day: 'numeric', month: 'short' });
const from = (p) => p.mine ? L('Code {0}', h(p.label)) : h(p.label || L('Someone with your code'));
// The one answer that is passed on, and only between his side and hers.
const married = () => `<p class="note told"><strong>${wali(L('Her family was told that you are already married.'), L('He is already married.'))}</strong> ${wali('', L('He answered that he is married now and looking for another wife. Ask him directly about his wife and children.'))}</p>`;
// What Wifq cannot check, so the families should. The ticks stay in this browser.
const CHECKS = {
  boy: ['Speak to her wali, not to her directly', 'Get a letter from your own mahallu', 'Show your ID, and the papers from any earlier marriage', 'Make sure through her wali that she wants this marriage herself', 'Talk openly about health tests and debts', 'Meet the family in person, and never send money before that'],
  girl: ['Ask the mahallu where he lives about him and his family', 'See his ID, and check his name, age and address', 'Ask directly about any marriage, now or before, and see the papers', 'Confirm his job or business, also if he is abroad', 'Speak to two people who know him well, not only the ones he names', 'Talk openly about health tests and debts', 'Meet him and his family in person, and never send money'],
};
const ticks = (id) => (localStorage.getItem(`check-${id}`) ?? '').split(',').filter(Boolean);
function checklist(p) {
  const list = CHECKS[S.gender], on = ticks(p.id);
  return `<details class="checks"><summary>${L('Before you go further')}</summary><p class="hint">${L('Wifq cannot check who people are, so please check these yourselves. Your ticks stay on this device.')}</p>
    ${list.map((t, i) => `<label class="check"><input type="checkbox" data-check="${p.id}" value="${i}" ${on.includes(String(i)) ? 'checked' : ''}><span>${L(t)}</span></label>`).join('')}</details>`;
}
const stopLink = (p) => `<p class="stop"><button class="link" data-stop="${p.id}">${L('Block or report')}</button></p>`;
function stopPage(p) {
  show(`<h1>${L('Block this family?')}</h1><p class="lead">${from(p)}, ${date(p.at)}</p><p>${L('They can never ask you again from this number, your code changes, and this match disappears from your page. They are not told. If they asked you, they only see “Not approved”.')}</p>
    <div class="plain"><form><fieldset><legend>${L('Is something wrong?')}</legend><div class="tiles">
      <label class="pick"><input type="radio" name="reason" value="" checked>${L('No, just block')}</label>
      ${reports.map((r) => `<label class="pick"><input type="radio" name="reason" value="${h(r)}">${h(L(r))}</label>`).join('')}</div></fieldset>
    <div id="words" hidden><label for="t">${L('What happened? (optional)')}</label><textarea id="t" name="words" maxlength="500" rows="4"></textarea><p class="hint">${L('The people who run Wifq read this, together with any message you were sent. They can stop that number. If someone is in danger, call the police on 112.')}</p></div>
    ${ERR}<button class="main danger">${L('Block')}</button></form></div>`, { view: 'question', where: `<button class="round" id="prev" aria-label="${L('Back')}">${icon('m14.5 5-7 7 7 7')}</button><p class="where"></p>`, right: ' ' });
  document.getElementById('prev').addEventListener('click', () => portal('back'));
  main.querySelectorAll('[name=reason]').forEach((el) => el.addEventListener('change', () => { $('#words').hidden = !el.value; $('.main').textContent = el.value ? L('Report and block') : L('Block'); }));
  on('form', async (f) => { S = await api('block', { id: p.id, ...(f.reason && { reason: f.reason, words: f.words }) }); start(); say(f.reason ? 'Reported and blocked. Thank you.' : 'Blocked'); }, 'submit');
}
function result(p, i) {
  // The better the match, the more the two leaves cover each other.
  const pct = p.score >= 95 ? '95%+' : p.score <= 5 ? L('Up to 5%') : `${p.score}%`;
  return `<section class="card match"><div class="result">${art((100 - p.score) / 100 * 44, 'big')}<p class="pct">${pct}</p><p class="verdict">${L(p.score >= 60 ? `${word(p.score)} match` : word(p.score))}</p><p class="hint">${from(p)}, ${date(p.at)}</p></div>${detail(p, i === 0)}${checklist(p)}${stopLink(p)}</section>`;
}
// Each pair gets one result, so say what will stay hidden before it is made, not after.
function thin() {
  const n = [...new Set(Q.map((q) => q.area))].filter((a) => done(Q.filter((q) => q.area === a)) < 4).length;
  return n ? `<p class="note">${L(n === 1 ? 'You have fewer than 4 answers in 1 category, so its result will stay hidden. Each pair gets one result, so answer more first if you want to see it.' : 'You have fewer than 4 answers in {0} categories, so their results will stay hidden. Each pair gets one result, so answer more first if you want to see them.', n)}</p>` : '';
}
// One small ring per category, full when every question in it is answered.
const ring = (n, of) => `<svg class="ring" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="11.5"/>${n ? `<circle class="on" cx="14" cy="14" r="11.5" pathLength="100" stroke-dasharray="${n >= of ? 100 : n / of * 100} 100"/>` : ''}${n >= of ? '<path class="line" d="m9.5 14.5 3 3 6-6.5"/>' : ''}</svg>`;
// Everyone on this number, when there is more than one. A tap opens that person's page.
const people = () => S.family?.length > 1 ? `<div class="people" role="group" aria-label="${L('People on this number')}">${S.family.map((p) => `<button data-who="${p.id}" ${p.me ? 'aria-current="true"' : ''}>${h(p.name)}${p.waiting && !p.me ? `<b>${p.waiting}</b>` : ''}</button>`).join('')}</div>` : '';
const pages = {
  home() {
    const asks = S.pairs.filter((p) => !p.mine && p.state === 'waiting');
    const all = open(Q).length, n = done(Q), ready = S.pairs.filter((p) => p.state === 'done').length;
    const tiles = `<div class="pair"><button class="mini" ${n < all ? 'id="more"' : 'data-go="answers"'}>${ring(n, all)}<strong>${n < all ? L('Keep answering') : L('Answers')}</strong><span class="n">${n < all ? L('{0} left, optional', all - n) : L('{0} of {1}', n, all)}</span></button><button class="mini" data-go="matches">${art(ready ? 10 : 34)}<strong>${L('Matches')}</strong><span class="n">${ready ? L(ready === 1 ? '1 result' : '{0} results', ready) : L('None yet')}</span></button></div>`;
    return `<p class="salam">${L('Assalamu alaikum')}</p><h1>${L('{0}’s page', h(S.details.name))}</h1>${people()}${isMarried() ? `<p class="note">${L('You are already married, so her family is told this before a match. Your other answers stay private.')}</p>` : ''}<div class="portal two-up">
    ${asks.length ? `<section class="card full ask"><h2>${L('Waiting for your approval')}</h2><ul class="pairs">${asks.map((p) => `<li><strong>${from(p)}</strong>${p.married ? married() : ''}<p class="hint">${L('Asked on {0}.', date(p.at))} ${L('If you approve, you both see how well you match, overall and in each category. No answers, names or numbers are shown.')}</p>${thin()}<div class="row"><button data-no="${p.id}">${L('Decline')}</button><button class="main" data-yes="${p.id}">${L('Approve')}</button></div>${stopLink(p)}</li>`).join('')}</ul>${ERR}</section>` : ''}
    ${S.code ? `<div class="col"><section class="card pass">${art(12)}<h2>${L('Your code')}</h2><p class="hint">${L('Changes in {0}', '<span id="left"></span>')}</p><div class="mycode" role="img" aria-label="${dashed().split('').join(' ')}"><b>${S.code.slice(0, 3)}</b><i></i><b>${S.code.slice(3)}</b></div>
      <a class="button main wide" id="send" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text=${encodeURIComponent([L(wali('Assalamu alaikum. My Wifq code is {0}.', 'Assalamu alaikum. I am sending this as her family. The Wifq code is {0}.'), dashed()), L('It changes every 24 hours. Open {0} to see how well the answers match.', `${location.origin}/#${S.code}`), isMarried() ? '' : L('No names or answers are shown.')].filter(Boolean).join(' '))}">${L('Send on WhatsApp')}</a>
      <div class="row"><button id="copy">${L('Copy code')}</button><button id="new">${L('Change code')}</button></div>${secret('Safe to share. It shows no name, number, place or answers.')}${ERR}</section>${tiles}</div>
    <section class="card soft"><h2>${L('Enter their code')}</h2><p class="hint">${invited ? L('The code from your link is filled in. Tap “Ask to match”.') : L('Ask the other family for their 6-character code.')}</p><form><div><label for="k">${L('Code')}</label><input id="k" class="code" name="code" maxlength="7" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABC-123" value="${h(invited)}" required></div>
      <div><label for="w">${L('Message so they know it is you (optional)')}</label><input id="w" name="note" maxlength="60" autocomplete="off"><p class="hint">${L('They will see this message. Leave it empty to stay unnamed.')}</p></div>${thin()}${ERR}<button class="main">${L('Ask to match')}</button></form></section>`
    : `<section class="card full"><h2>${L('Matching is paused')}</h2><p class="hint">${L('Your code is off and nobody new can ask to match with you. Results you already have stay in Matches.')}</p><div class="row"><button class="main" id="resume">${L('Turn matching on')}</button></div><p class="error" role="alert"></p></section>${tiles}`}</div>`;
  },
  matches() {
    fresh = false;
    const ready = S.pairs.filter((p) => p.state === 'done'), rest = S.pairs.filter((p) => p.state !== 'done' && (p.mine || p.state !== 'waiting'));
    return `<h1>${L('Matches')}</h1><div class="portal">
    ${ready.map(result).join('')}
    ${rest.length ? `<section class="card soft"><h2>${L('Requests')}</h2><ul class="pairs">${rest.map((p) => `<li><strong>${from(p)}</strong><p class="hint">${p.state === 'waiting' ? L('Waiting for them to approve') : L('Not approved')}</p></li>`).join('')}</ul></section>` : ''}
    ${S.pairs.length && (ready.length || rest.length) ? '' : `<section class="empty">${art(43, 'big')}<h2>${L('No matches yet')}</h2><p class="hint">${L('Results appear here after both sides agree.')}</p></section>`}</div>
    ${ready.length ? `<p class="hint foot">${L('This shows how far your answers agree. It cannot tell you whether a marriage will be happy.')} ${L(wali('Before nikah, ask her wali directly about marital status, health and debts.', 'Before nikah, let your wali ask him directly about marital status, health and debts.'))}</p>` : ''}`;
  },
  answers() {
    return `<div class="total">${ring(done(Q), open(Q).length)}<div><h1>${L('Your answers')}</h1><p class="lead">${L('{0} of {1} answered. The extra questions are optional and make the result more exact.', done(Q), open(Q).length)}</p></div></div>${left().length ? `<button class="main wide" id="more">${L('Keep answering ({0} left)', left().length)}</button>` : ''}<div class="portal">
      <ul class="list areas">${[...new Set(Q.map((q) => q.area))].map((a) => { const l = open(Q.filter((q) => q.area === a)), n = done(l); return `<li><button data-area="${h(a)}">${ring(n, l.length)}<span>${h(L(a))}</span><span class="n">${L('{0} of {1}', n, l.length)}</span></button></li>`; }).join('')}</ul></div>
      <p class="hint foot">${L('Only questions both people answered are counted. A category needs at least 4 shared answers to show its result. Changing answers does not change results you already have.')}</p>`;
  },
};
const dashed = () => `${S.code.slice(0, 3)}-${S.code.slice(3)}`;
function portal(move = 'tab') {
  if (tab === 'settings') return settings(move);
  const due = Date.now() + S.codeLeft;
  show(pages[tab](), { view: tab, size: tab === 'home' ? 'wide' : 'mid', move });
  if ($('#left')) {
  const left = () => { const m = Math.max(0, Math.ceil((due - Date.now()) / 60000)); $('#left').textContent = m >= 60 ? L('{0} h {1} min', Math.floor(m / 60), m % 60) : L('{0} min', m); };
  left(); clock = setInterval(left, 15000);
  }
  // Looks for new requests and code changes, but never while someone is typing.
  tick = setInterval(async () => {
    if (document.hidden || main.contains(document.activeElement) && document.activeElement !== main || ($('#k')?.value ?? '') !== invited || $('#w')?.value) return;
    try { const n = await api('state'); if (!$('.portal') || tab === 'settings') return; if (!n.signedIn || n.code !== S.code || JSON.stringify([n.pairs, n.family]) !== JSON.stringify([S.pairs, S.family])) {
      const count = (x) => x.signedIn ? x.pairs.filter((p) => p.state === 'done').length : 0, more = count(n) > count(S);
      S = n; if (more) fresh = true; const y = scrollY; start(''); scrollTo(0, y); if (more) say(tab === 'matches' ? 'Your result is ready.' : 'Your result is ready. See Matches.');
    } } catch {}
  }, 8000);
  on('#copy', async () => { await navigator.clipboard.writeText(dashed()); say('Code copied'); });
  on('#new', async () => { S = await api('code/change', {}); start(); say('New code ready. The old one no longer works.'); });
  on('form', async (f) => { S = await api('ask', f); invited = ''; sessionStorage.removeItem('invited'); tab = 'matches'; start(); say('Request sent'); }, 'submit');
  for (const b of main.querySelectorAll('[data-yes],[data-no]')) b.addEventListener('click', act(async () => { S = await api('decide', { id: b.dataset.yes ?? b.dataset.no, approve: !!b.dataset.yes }); if (b.dataset.yes) tab = 'matches'; start(); say(b.dataset.yes ? 'Approved. Your result is ready.' : 'Declined'); }));
  for (const b of main.querySelectorAll('[data-area]')) b.addEventListener('click', () => { const l = Q.filter((q) => q.area === b.dataset.area); inside = b.dataset.area; if (done(l)) area(inside); else ask(l, true); });
  for (const b of main.querySelectorAll('[data-go]')) b.addEventListener('click', () => { tab = b.dataset.go; portal('tab'); });
  for (const b of main.querySelectorAll('[data-who]')) b.addEventListener('click', act(() => b.hasAttribute('aria-current') ? null : switchTo(b.dataset.who)));
  for (const b of main.querySelectorAll('[data-stop]')) b.addEventListener('click', () => stopPage(S.pairs.find((p) => p.id === b.dataset.stop)));
  for (const b of main.querySelectorAll('[data-check]')) b.addEventListener('change', () => localStorage.setItem(`check-${b.dataset.check}`, [...main.querySelectorAll(`[data-check="${b.dataset.check}"]:checked`)].map((x) => x.value).join()));
  on('#more', () => { inside = ''; ask(Q, true); });
  // Writes the dash and capitals for them, and drops anything that is not part of a code.
  $('#k')?.addEventListener('input', (e) => { const el = e.target, end = el.selectionStart === el.value.length, v = el.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); if (end) el.value = v.length > 3 ? `${v.slice(0, 3)}-${v.slice(3)}` : v; });
  on('#resume', async () => { S = await api('settings', { paused: false }); start(); say('Matching is on. You have a new code.'); });
}

// Notifications. The browser keeps the address; the server keeps it only while they are on.
const pushWorks = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const device = async () => pushWorks() ? (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null : null;
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
let deviceOn = false, app = {};
async function checkDevice() {
  if (window.phone) { app = await window.phone({ do: 'status' }); deviceOn = !!app.alerts; return; }
  try {
    const sub = S.signedIn && S.pushKey && await device();
    deviceOn = !!sub && (await api('device/check', { address: sub.endpoint })).on;
    if (sub && !deviceOn) await sub.unsubscribe(); // left by someone else on a shared phone
  } catch { deviceOn = false; }
}
// They may have changed the phone's own settings meanwhile.
if (window.phone) document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDevice(); });
async function dropDevice() { if (window.phone) { await window.phone({ do: 'alerts', on: false }); deviceOn = false; return; } try { await (await device())?.unsubscribe(); } catch {} deviceOn = false; }
async function deviceSwitch(want) {
  if (window.phone) { deviceOn = !!(await must({ do: 'alerts', on: want })).alerts; return; }
  if (!want) { const sub = await device(); if (sub) S = await api('device/remove', { address: sub.endpoint }); await dropDevice(); return; }
  if (await Notification.requestPermission() !== 'granted') throw new Error('Your browser is blocking notifications. Allow them for this site in the browser’s settings, then try again.');
  let sub;
  try { await navigator.serviceWorker.register('/sw.js'); const reg = await navigator.serviceWorker.ready; sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(S.pushKey) }); }
  catch { throw new Error('This browser could not turn on notifications. Try Chrome, Edge, Firefox or Safari.'); }
  try { S = await api('device/add', { address: sub.endpoint }); deviceOn = true; } catch (e) { await sub.unsubscribe(); throw e; }
}
function settings(move) {
  const d = S.details, p = S.settings, girl = S.gender === 'girl', theme = document.documentElement.dataset.theme ?? 'auto';
  const iphone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const why = window.phone ? '' : !S.pushKey ? 'Notifications are not set up on this site yet.' : pushWorks() ? '' : iphone ? 'On iPhone, first add Wifq to your Home Screen: tap Share, then “Add to Home Screen”. Open it from there and come back here.' : 'This browser does not support notifications.';
  const flip = (id, title, hint, checked, off) => `<label class="switch"><span>${L(title)}<span class="hint">${L(hint)}</span></span><input type="checkbox" role="switch" id="${id}" ${checked ? 'checked' : ''} ${off ? 'disabled' : ''}></label>`;
  show(`<h1>${L('Settings')}</h1><div class="portal settings">
    <section class="card soft"><h2>${L('Notifications')}</h2>
      ${flip('device', 'On this device', why || (window.phone ? 'They only say “There is something new on your page”. No names or results. They may arrive a little late.' : 'They only say “There is something new on your page”. No names or results.'), deviceOn, why)}
      ${flip('requests', 'New requests', 'When someone enters your code', p.requests, !deviceOn)}
      ${flip('results', 'Replies', 'When someone answers your request', p.results, !deviceOn)}${ERR}</section>
    <section class="card soft"><h2>${L('Matching')}</h2>
      ${flip('on', 'Allow new matches', 'Turn off to take a break. Your code stops working, and you get a new one when you return.', !p.paused)}${ERR}</section>
    <section class="card soft"><h2>${L('Your details')}</h2><form id="details"><div><label for="n">${girl ? L('Girl’s name') : L('Boy’s name')}</label><input id="n" name="name" maxlength="60" autocomplete="off" required value="${h(d.name)}"></div>
      <div><label for="pl">${L('Place')}</label><input id="pl" name="place" maxlength="80" autocomplete="off" required value="${h(d.place)}"></div>
      ${girl ? `<div><label for="r">${L('Whose WhatsApp number is {0}?', h(S.phone))}</label><select id="r" name="relation">${relations.map((r) => `<option value="${h(r)}" ${r === d.relation ? 'selected' : ''}>${h(L(r))}</option>`).join('')}</select></div>` : `<div><span class="label">${L('WhatsApp number')}</span><p>${h(S.phone)}</p></div>`}
      ${secret('Not shared with anyone you match with.')}${ERR}<button class="main">${L('Save details')}</button></form></section>
    <section class="card soft"><h2>${L('Appearance')}</h2><fieldset><legend class="hint">${L('Saved on this device')}</legend><div class="seg">${[['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => `<label class="pick"><input type="radio" name="theme" value="${v}" ${v === theme ? 'checked' : ''}>${L(t)}</label>`).join('')}</div></fieldset></section>
    <section class="card soft"><h2>${L('Language')}</h2><fieldset><legend class="hint">${L('Saved on this device')}</legend><div class="seg">${[['en', 'English'], ['ml', 'മലയാളം']].map(([v, t]) => `<label class="pick" lang="${v}"><input type="radio" name="lang" value="${v}" ${v === lang ? 'checked' : ''}>${t}</label>`).join('')}</div></fieldset></section>
    <section class="card soft"><h2>${L('People on this number')}</h2><p class="hint">${L('A parent can look for more than one child. Each has their own answers, code and matches.')}</p>${people()}${S.more ? `<div class="row"><button id="another">${L('Add another person')}</button></div>` : ''}${ERR}</section>
    ${S.blocked ? `<section class="card soft"><h2>${L('Blocked families')}</h2><p class="hint">${L(S.blocked === 1 ? 'You have blocked 1 family.' : 'You have blocked {0} families.', S.blocked)}</p><div class="row"><button id="unblock">${L('Unblock all')}</button></div>${ERR}</section>` : ''}
    ${window.phone ? `<section class="card soft"><h2>${L('App lock')}</h2>${flip('lock', 'Ask before opening', app.canLock ? 'Uses this phone’s fingerprint, face or PIN' : 'First set a screen lock in your phone’s settings', app.lock, !app.canLock && !app.lock)}${ERR}</section>` : ''}
    <section class="card soft"><h2>${L('Sign-in')}</h2><p class="hint">${L('You stay signed in for 7 days. If you used a phone that is not yours, sign out there from here.')}</p><div class="row"><button id="others">${L('Sign out other devices')}</button><button id="out">${L('Sign out')}</button></div>${ERR}</section>
    <section class="card soft"><h2>${L('Your data')}</h2><p class="hint">${L('Download what Wifq holds about you, or delete it. Deleting removes your results for both sides.')} <a href="/privacy">${L('How your information is kept')}</a></p>
      <div class="row"><button id="get">${L('Download my data')}</button><button class="danger" id="del">${S.family.length > 1 ? L('Delete this person') : L('Delete everything')}</button></div>${ERR}</section>
    <p class="made">${L('Developed by {0}', '<a href="https://www.delogen.com/" target="_blank" rel="noopener">DELOGEN</a>')}</p></div>`, { view: 'settings', size: 'mid', move });
  const save = (id, fn) => $(`#${id}`).addEventListener('change', async (e) => {
    const el = e.currentTarget, err = el.closest('.card').querySelector('.error'), want = el.checked;
    el.disabled = true; err.textContent = '';
    try {
      await fn(want);
      if (id === 'device') for (const k of ['requests', 'results']) $(`#${k}`).disabled = !want;
      say('Saved');
    } catch (x) { if (x.status === 401) { S = { ...S, signedIn: false }; start(); say(x.message); } else { el.checked = !want; err.textContent = L(x.message); } }
    el.disabled = false;
  });
  save('device', deviceSwitch);
  if (window.phone) save('lock', async (v) => { app.lock = (await must({ do: 'lock', on: v })).lock; });
  for (const k of ['requests', 'results']) save(k, async (v) => { S = await api('settings', { [k]: v }); });
  save('on', async (v) => { S = await api('settings', { paused: !v }); });
  on('#details', async (f) => { S = await api('details', f); say('Details saved'); }, 'submit');
  main.querySelectorAll('[name=theme]').forEach((el) => el.addEventListener('change', () => {
    if (el.value === 'auto') { delete document.documentElement.dataset.theme; localStorage.removeItem('theme'); } else { document.documentElement.dataset.theme = el.value; localStorage.setItem('theme', el.value); }
  }));
  main.querySelectorAll('[name=lang]').forEach((el) => el.addEventListener('change', act(async () => { await speak(el.value); settings(''); })));
  for (const b of main.querySelectorAll('[data-who]')) b.addEventListener('click', act(() => b.hasAttribute('aria-current') ? null : switchTo(b.dataset.who)));
  on('#another', () => profile(true));
  on('#unblock', async () => { if (await sure('Unblock all?', 'These families can ask you again if they have your code. Matches you had with them come back.', 'Unblock')) { S = await api('unblock', {}); settings(''); say('Unblocked'); } });
  on('#others', async () => { S = await api('logout/others', {}); say('Other devices are signed out'); });
  on('#get', async () => {
    S = await api('state');
    if (!S.signedIn) throw Object.assign(new Error('Please sign in again.'), { status: 401 });
    const mine = Q.filter((q) => S.answers[q.id]).map((q) => { const [v, i, ok] = S.answers[q.id], t = worded(q, S.gender), pick = (m) => t.options.filter((_, n) => m >> n & 1);
      return { question: v < 0 ? q.seek ?? q.text : t.text, answer: q.multi ? pick(v) : t.options[v] ?? null, ...(q.fact && { accepts: pick(ok) }), importance: ['Flexible', 'Important', 'Must match'][i] }; });
    const data = { whatsapp: S.phone, for: S.gender, ...S.details, settings: S.settings, answers: mine, matches: S.pairs.map(({ label, state, score, detail, at }) => ({ label, state, percentage: score, detail, date: new Date(at).toISOString() })) };
    if (window.phone) { if ((await must({ do: 'save', name: 'my-wifq-data.json', text: JSON.stringify(data, null, 2) })).saved) say('Saved. This file is not encrypted, so keep it private.'); return; }
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: 'my-wifq-data.json' });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); say('Downloaded. This file is not encrypted, so keep it private.');
  });
  const more = S.family.length > 1; // only this person goes, the others on this number stay
  on('#del', async () => { if (await sure(more ? 'Delete this person?' : 'Delete everything?', more ? 'The details, answers and results of the person you see now will be deleted. The others on this number stay. This cannot be undone.' : 'Your details, answers and all results will be deleted. This cannot be undone.', 'Delete')) { if (!more) await dropDevice(); for (const p of S.pairs) localStorage.removeItem(`check-${p.id}`); S = await api('delete', {}); tab = 'home'; fresh = false; start(); say(more ? 'Deleted' : 'Everything was deleted'); } });
}
// Changes the language. A question's own wording can be set with "id/text" in ml.js.
async function speak(to) {
  if (to === 'ml') ML = (await import('/ml.js')).default; else ML = {};
  lang = to; document.documentElement.lang = to;
  const t = (id) => (x) => x && x !== '.' ? ML[`${id}/${x}`] ?? L(x) : x;
  Q = to === 'ml' ? RAW.map((q) => ({ ...q, text: t(q.id)(q.text), seek: t(q.id)(q.seek), options: q.options.map(t(q.id)), said: q.said && Object.fromEntries(Object.entries(q.said).map(([g, l]) => [g, l.map(t(q.id))])) })) : RAW;
  try { localStorage.setItem('lang', to); } catch {}
  for (const el of document.querySelectorAll('[data-t]')) { el.dataset.t ||= el.textContent; el.textContent = L(el.dataset.t); }
  bar.setAttribute('aria-label', L('Main'));
}
try {
  [S, { questions: RAW, relations, reports }] = await Promise.all([api('state'), api('questions')]); Q = RAW;
  if (document.documentElement.lang === 'ml') await speak('ml').catch(() => {});
  start(); checkDevice();
} catch { window.phone?.({ do: 'failed' }); main.innerHTML = `<h1>${L('Wifq could not open')}</h1><p class="lead">${L('Please check your connection and reload the page.')}</p>`; }
