// Reads and answers reports. Run it where the server runs, with the same settings:
//   node tools/reports.mjs                 lists them, newest first
//   node tools/reports.mjs stop ab12cd34   stops the reported number
//   node tools/reports.mjs allow ab12cd34  lets it back in
import { existsSync } from 'node:fs';
import { masterKey } from '../lib/master.mjs';
import { openDb } from '../lib/db.mjs';
import { vault } from '../lib/vault.mjs';
import { listReports, stop, allow } from '../lib/reports.mjs';

const home = new URL('../', import.meta.url), env = new URL('.env', home);
if (existsSync(env)) process.loadEnvFile(env);
const path = process.env.DB_PATH ?? new URL('data/wifq.db', home).pathname, [what, id] = process.argv.slice(2);
if (!process.env.TURSO_DATABASE_URL && !existsSync(path)) { console.error(`No database at ${path}`); process.exit(1); }
const db = openDb(process.env, path);
if (what === 'stop' || what === 'allow') {
  const ok = what === 'stop' ? await stop(db, id ?? '') : await allow(db, id ?? '');
  console.log(ok ? (what === 'stop' ? 'Stopped. This number is signed out and cannot come back.' : 'This number can sign in again. Its codes stay off until it turns matching on.') : 'Nothing changed. Check the report’s id.');
  process.exitCode = ok ? 0 : 1;
} else {
  const all = await listReports(db, vault(masterKey(home)));
  for (const r of all) console.log(`${r.id}  ${r.date}  ${r.reason}${r.stopped ? '  [stopped]' : ''}\n  Families who reported this number: ${r.reports}${r.note ? `\n  Message they were sent: ${r.note}` : ''}${r.words ? `\n  In their words: ${r.words}` : ''}\n`);
  if (!all.length) console.log('No reports.');
}
db.close();
