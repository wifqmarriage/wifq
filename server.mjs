import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createApp, Refused, RELATIONS, REPORTS } from './lib/app.mjs';
import { openDb } from './lib/db.mjs';
import { masterKey } from './lib/master.mjs';
import { QUESTIONS } from './lib/questions.mjs';
import { whatsappSender } from './lib/whatsapp.mjs';
import { pusher } from './lib/push.mjs';
import { download } from './lib/downloads.mjs';
import { gate } from './lib/gate.mjs';

const here = new URL('.', import.meta.url), at = (p) => new URL(p, here);
if (existsSync(at('.env'))) process.loadEnvFile(at('.env'));
// On Vercel (api/index.mjs) nothing on the disk is kept, so the database is a Turso one.
const vercel = !!process.env.VERCEL, live = vercel || process.env.NODE_ENV === 'production', whatsapp = whatsappSender(process.env);
const { MASTER_KEY, CONTACT, PREVIEW_PASSWORD: preview } = process.env, contact = /^[^\s@<>&"]+@[^\s@<>&"]+\.[^\s@<>&"]+$/.test(CONTACT ?? '') ? CONTACT : null;
if (vercel && !(process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN)) throw new Error('Vercel needs TURSO_DATABASE_URL and TURSO_AUTH_TOKEN. See README.md');
if (live && !MASTER_KEY) throw new Error('Online mode needs MASTER_KEY. See README.md');
// Without WhatsApp the sign-in code is shown on the page, so anyone could use any number.
// Online, that is allowed only as a preview behind a password.
if (live && !whatsapp && !(preview?.length >= 12)) throw new Error('Online mode needs the WHATSAPP_* settings, or PREVIEW_PASSWORD (12+ characters) for a private preview. See README.md');
if (live && whatsapp && !contact) throw new Error('Online mode needs CONTACT, an email address people can write to. See README.md');

if (!vercel) mkdirSync(at('data'), { recursive: true, mode: 0o700 });
const master = masterKey(here);
const app = createApp({
  db: openDb(process.env, process.env.DB_PATH ?? at('data/wifq.db').pathname), master, wait: vercel, // Vercel may stop right after answering
  push: contact || !live ? pusher(master, contact ?? 'test@example.com') : null,
  // Test mode: nothing is sent, the code is shown on the page instead.
  sendOtp: whatsapp ?? (async (_to, code) => ({ testCode: code })),
});
const tidy = () => app.tidy().catch((e) => console.error(e.message));
if (!vercel) { await app.tidy(); setInterval(tidy, 3_600_000).unref(); } // on Vercel, once a day through /api/tidy

const FILES = { '/': ['index.html', 'text/html'], '/icon.svg': ['icon.svg', 'image/svg+xml'], '/open': ['open.html', 'text/html'], '/open.js': ['open.js', 'text/javascript'], '/app.js': ['app.js', 'text/javascript'], '/logic.js': ['../lib/logic.mjs', 'text/javascript'], '/style.css': ['style.css', 'text/css'],
  '/theme.js': ['theme.js', 'text/javascript'], '/ml.js': ['ml.js', 'text/javascript'], '/sw.js': ['sw.js', 'text/javascript'], '/privacy': ['privacy.html', 'text/html'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  ...Object.fromEntries([180, 192, 512].map((n) => [`/icon-${n}.png`, [`icon-${n}.png`, 'image/png']])) };
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  ...(live && { 'strict-transport-security': 'max-age=31536000' }),
};
const cookie = (value, age) => `wifq=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${live ? '; Secure' : ''}`;
async function body(req) {
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new Refused('Bad request.');
  let s = '';
  for await (const part of req) { s += part; if (s.length > 20_000) throw new Refused('Too much data.', 413); }
  try { const o = JSON.parse(s); if (o && typeof o === 'object') return o; } catch {}
  throw new Refused('Bad request.');
}
const ACTIONS = {
  profile: app.saveProfile, 'profile/switch': app.switchProfile, block: app.block, unblock: app.unblock, answers: app.saveAnswers, 'code/change': app.changeCode, ask: app.ask, decide: app.decide,
  details: app.saveDetails, settings: app.saveSettings, 'device/add': app.addDevice, 'device/remove': app.removeDevice, 'logout/others': app.logoutOthers,
};
const digest = (s) => createHash('sha256').update(s).digest();
const door = live && !whatsapp ? gate(preview) : null; // the lock of a private preview, see lib/gate.mjs
const DOOR = ['/open', '/open.js', '/style.css', '/theme.js', '/icon.svg', '/vajram.woff2']; // what its own page needs

export default async function handler(req, res) {
  const send = (status, data, extra) => { res.writeHead(status, { ...HEADERS, 'content-type': 'application/json', ...extra }); res.end(JSON.stringify(data)); };
  try {
    const path = new URL(req.url, 'http://x').pathname;
    // Behind a proxy, name the header it sets with the visitor's address (IP_HEADER), or use
    // TRUST_PROXY=1 if it adds that address last in x-forwarded-for.
    const ip = (vercel && req.headers['x-real-ip']) || (process.env.IP_HEADER && req.headers[process.env.IP_HEADER.toLowerCase()]) || (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
    if (path === '/health') { await app.health(); return send(200, { ok: true }); }
    if (path === '/api/tidy') { // Vercel's daily timer, which knows CRON_SECRET
      const { CRON_SECRET: secret } = process.env;
      if (!(secret?.length >= 16) || !timingSafeEqual(digest(req.headers.authorization ?? ''), digest(`Bearer ${secret}`))) return send(404, { error: 'Not found.' });
      await app.tidy(); return send(200, { ok: true });
    }
    const sameSite = () => { if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new Refused('Bad request.', 403); };
    if (!door && path === '/open') { res.writeHead(302, { ...HEADERS, location: '/' }); return res.end(); }
    if (door && req.method === 'POST' && path === '/api/open') {
      sameSite(); const key = door.open(await body(req), ip);
      return key ? send(200, { ok: true }, { 'set-cookie': key }) : send(401, { error: 'Not opened.' });
    }
    // Someone without the link or password sees only the door.
    if (door && !(req.method === 'GET' && DOOR.includes(path)) && !door.allowed(req.headers, ip)) {
      if (req.method !== 'GET' || !['/', '/privacy', '/download'].includes(path)) return send(401, { error: 'This preview is private.' });
      res.writeHead(401, { ...HEADERS, 'content-type': 'text/html; charset=utf-8' }); return res.end(readFileSync(at('public/open.html')));
    }
    if (req.method === 'GET' && Object.hasOwn(FILES, path)) {
      const [file, type] = FILES[path];
      let data = readFileSync(at(`public/${file}`));
      if (path === '/privacy') data = data.toString().replaceAll('{{CONTACT}}', contact ? `<a href="mailto:${contact}">${contact}</a>` : 'This is a test version, so there is no contact address yet.');
      const zip = type !== 'image/png' && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      res.writeHead(200, { ...HEADERS, 'content-type': type === 'image/png' ? type : `${type}; charset=utf-8`, ...(zip && { 'content-encoding': 'gzip' }) });
      return res.end(zip ? gzipSync(data) : data);
    }
    const got = req.method === 'GET' && download(path); // the download page and the app files
    if (got) { res.writeHead(200, { ...HEADERS, 'content-type': got.type, ...(got.name && { 'content-disposition': `attachment; filename="${got.name}"` }), ...(/^(image|font)/.test(got.type) && { 'cache-control': 'public, max-age=86400' }) }); return res.end(got.data); }
    const token = /(?:^|;\s*)wifq=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
    const state = async (t = token) => ({ test: !whatsapp, ...await app.state(t) });
    if (req.method === 'GET' && path === '/api/state') return send(200, await state());
    if (req.method === 'GET' && path === '/api/news') return send(200, await app.news(token));
    if (req.method === 'GET' && path === '/api/questions') return send(200, { questions: QUESTIONS, relations: RELATIONS, reports: REPORTS });
    if (req.method !== 'POST' || !path.startsWith('/api/')) return send(404, { error: 'Not found.' });
    sameSite();
    const input = await body(req), name = path.slice(5);
    if (name === 'otp') return send(200, await app.requestOtp(input, ip));
    if (name === 'verify') { const t = await app.verifyOtp(input, ip); return send(200, await state(t), { 'set-cookie': cookie(t, 604800) }); }
    if (name === 'device/check') return send(200, await app.checkDevice(token, input));
    if (name === 'logout' || name === 'delete') {
      if (name === 'delete' ? await app.remove(token) : await app.logout(token)) return send(200, await state()); // another child is still here
      return send(200, { test: !whatsapp, signedIn: false }, { 'set-cookie': cookie('', 0) });
    }
    if (!Object.hasOwn(ACTIONS, name)) return send(404, { error: 'Not found.' });
    await ACTIONS[name](token, input, ip);
    send(200, await state());
  } catch (e) {
    if (!(e instanceof Refused)) console.error(e.message); // never log what people typed
    send(e.status ?? 500, { error: e instanceof Refused ? e.message : 'Something went wrong. Please try again.' });
  }
}
if (!vercel) {
  const server = createServer(handler);
  server.listen(process.env.PORT ?? 4600, live ? '0.0.0.0' : '127.0.0.1', () => console.log(`Wifq: http://localhost:${process.env.PORT ?? 4600} (${whatsapp ? 'WhatsApp' : live ? 'private preview, no messages are sent' : 'test mode, no messages are sent'})`));
  // Finish writing before the host stops or replaces the app.
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => { app.close(); process.exit(0); }); server.closeAllConnections(); });
}
