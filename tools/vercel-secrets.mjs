// Run once, by the owner: node tools/vercel-secrets.mjs
// Makes the three secrets for the Vercel test site, keeps a copy in secrets/vercel-test.txt (never uploaded,
// never in git) and gives them to the linked Vercel project. Nothing secret is printed.
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const home = new URL('../', import.meta.url), file = new URL('secrets/vercel-test.txt', home);
if (!existsSync(new URL('.vercel/project.json', home))) { console.error('First run: npx vercel link'); process.exit(1); }
const word = () => Array.from({ length: 4 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)]).join('');
mkdirSync(new URL('secrets/', home), { recursive: true, mode: 0o700 });
if (!existsSync(file)) writeFileSync(file, `PREVIEW_PASSWORD=${[word(), word(), word(), word()].join('-')}\nMASTER_KEY=${randomBytes(32).toString('hex')}\nCRON_SECRET=${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
let bad = 0;
for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
  const i = line.indexOf('='), name = line.slice(0, i);
  const r = spawnSync('npx', ['--yes', 'vercel', 'env', 'add', name, 'production'], { cwd: home, input: line.slice(i + 1), encoding: 'utf8' });
  if (r.status === 0) console.log(`${name}: saved in Vercel`);
  else { bad++; console.log(`${name}: ${/already exists/i.test(r.stderr + r.stdout) ? 'was already there, not changed' : `not saved (error ${r.status})`}`); }
}
console.log(`\nYour own copy, with the site's password: secrets/vercel-test.txt${bad ? '' : '\nAll three are saved. Now tell Claude.'}`);
