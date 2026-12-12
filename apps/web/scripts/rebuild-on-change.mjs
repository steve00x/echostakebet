// Keeps the site you open (served by the API from apps/web/dist) up to date: whenever the web app's code changes,
// rebuild it. Runs with `npm run dev`; one copy at a time (a second one sees the first and exits).
// Changes are gathered for a few seconds first, and a change during a build starts one more build after it.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(WEB, '..', '..');
const LOCK = join(tmpdir(), 'echostake-site-watch.pid'); // outside dist: dist is served to the public
const WATCH = [join(WEB, 'src'), join(WEB, 'public'), join(ROOT, 'packages', 'shared')].filter(existsSync);
const QUIET_MS = 4000;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
if (existsSync(LOCK)) {
  const pid = Number(readFileSync(LOCK, 'utf8'));
  if (pid && pid !== process.pid && alive(pid)) {
    console.log(`[site] already kept up to date by process ${pid}`);
    process.exit(0);
  }
}
writeFileSync(LOCK, String(process.pid));
const release = () => { try { if (Number(readFileSync(LOCK, 'utf8')) === process.pid) rmSync(LOCK); } catch { /* gone */ } };
process.on('exit', release);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));

let timer = null, building = false, again = false;
const stamp = () => new Date().toLocaleTimeString();
function build() {
  if (building) { again = true; return; }
  building = true;
  const t0 = Date.now();
  console.log(`[site] ${stamp()} rebuilding...`);
  const p = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: WEB, shell: process.platform === 'win32', stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  p.on('exit', (code) => {
    building = false;
    console.log(code === 0 ? `[site] ${stamp()} up to date (${Math.round((Date.now() - t0) / 1000)} s)` : `[site] ${stamp()} build FAILED - the site keeps the last good version\n${err}`);
    if (again) { again = false; build(); }
  });
}
const changed = (file) => {
  if (!file || /(^|[\\/])(\.|node_modules)|~$|\.swp$|\.test\.ts$/.test(String(file))) return;
  clearTimeout(timer);
  timer = setTimeout(build, QUIET_MS);
};
for (const dir of WATCH) watch(dir, { recursive: true }, (_e, file) => changed(file));
console.log(`[site] watching the web app; the site rebuilds itself when it changes`);
