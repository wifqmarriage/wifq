// The link that opens the private preview without typing its password:
//   node tools/share-link.mjs | pbcopy
// Anyone who has it can open the site. Changing PREVIEW_PASSWORD in Vercel ends every link.
import { readFileSync } from 'node:fs';
import { linkKey } from '../lib/gate.mjs';
const password = process.env.PREVIEW_PASSWORD ?? /^PREVIEW_PASSWORD=(.+)$/m.exec(readFileSync(new URL('../secrets/vercel-test.txt', import.meta.url), 'utf8'))[1].trim();
process.stdout.write(`${process.argv[2] ?? 'https://wifq.vercel.app'}/open#${linkKey(password)}`);
