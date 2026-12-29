import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
// The lock on a preview without WhatsApp. It opens with the password or with the share link, and a
// browser that has opened it once is remembered for 30 days by a cookie. The link's key and the cookie are
// made from the password: they do not show it, and changing the password ends both.
const from = (password, what) => createHmac('sha256', password).update(`wifq preview ${what}`).digest('base64url').slice(0, 32);
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
export const linkKey = (password) => from(password, 'link');
export function gate(password, now = Date.now) {
  const tries = new Map(), HOUR = 3_600_000, pass = from(password, 'cookie');
  // 20 wrong tries from one address, and it has to wait an hour.
  const guess = (ip, ok) => {
    const [n, until] = tries.get(ip) ?? [0, 0], waiting = until > now();
    if (waiting && n >= 20) return false;
    if (ok()) return true;
    if (tries.size > 10_000) tries.clear();
    tries.set(ip, [waiting ? n + 1 : 1, now() + HOUR]);
    return false;
  };
  return {
    allowed({ cookie = '', authorization = '' }, ip) {
      const had = /(?:^|;\s*)wifq_open=([\w-]+)/.exec(cookie)?.[1];
      if (had && same(had, pass)) return true;
      const given = /^Basic (.+)$/.exec(authorization)?.[1]; // for scripts and tests; the user name can be anything
      return !!given && guess(ip, () => same(Buffer.from(given, 'base64').toString().replace(/^[^:]*:/, ''), password));
    },
    // Gives the cookie, or null when the key or password is wrong.
    open({ key, password: typed }, ip) {
      const ok = guess(ip, () => typeof key === 'string' ? same(key, linkKey(password)) : typeof typed === 'string' && same(typed.trim(), password));
      return ok ? `wifq_open=${pass}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000` : null;
    },
  };
}
