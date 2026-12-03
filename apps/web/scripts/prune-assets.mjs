// After a build: keep the previous builds' files for a week, so a phone still
// running an older copy of the app can load its screens; then remove them.
import { readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const dir = join(dist, 'assets');
const KEEP_MS = 7 * 24 * 3600_000;
const current = readFileSync(join(dist, 'index.html'), 'utf8');
let removed = 0;
for (const f of readdirSync(dir)) {
  const p = join(dir, f);
  if (current.includes(f)) continue;
  if (Date.now() - statSync(p).mtimeMs > KEEP_MS) {
    unlinkSync(p);
    removed++;
  }
}
console.log(`assets: ${readdirSync(dir).length} kept, ${removed} older than 7 days removed`);
