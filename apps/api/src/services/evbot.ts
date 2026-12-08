// Start and stop the owner's Basketball EV bot from the admin area (CEO and Directors).
// The bot is a separate program in its own folder with its own .env; EchoStake only
// launches it. It is off unless EVBOT_DIR is set on this machine, so a server without
// the bot never offers it. Its output goes to a log file in the temp folder (never the
// database), so the bot keeps running, and stays watched, when EchoStake restarts.
// If it stops without anyone pressing Stop, the CEO and Directors get an alert, and
// with auto-restart on it is started again (up to 3 times in 30 minutes).
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, appendFileSync, fstatSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DB } from '../db.ts';
import { alertAdmins } from './admin-alerts.ts';
import { getSettings, updateSettings } from './settings.ts';

export type EvBotMode = 'scan' | 'dashboard';
interface BotState { pid: number; mode: EvBotMode; startedAt: number }

/** Restart waits (1st, 2nd, 3rd crash within the window) and how often to look. Tests shorten them. */
export const evBotTiming = { restartDelays: [30_000, 120_000, 300_000], crashWindow: 30 * 60_000, checkEvery: 10_000 };

// Only what Windows, Node and the bot's browser need. EchoStake's own keys (M-PESA,
// Odds API, JWT...) must never reach the bot: it reads its own .env.
const PASS_ENV = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'TEMP', 'TMP',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'USERNAME', 'COMPUTERNAME', 'LANG', 'TZ',
];

let child: ChildProcess | null = null;
let exitInfo: { code: number | null; at: number; expected: boolean } | null = null;
let crashes: number[] = [];
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let restartAt: number | null = null;
let gaveUp = false;
let lastCheck = 0;

export const evBotDir = () => process.env.EVBOT_DIR?.trim() || '';
const port = () => Number(process.env.EVBOT_PORT) || 3000;
// Where the owner opens the dashboard from (e.g. a tunnel). Kept in .env, never in the code.
const dashUrl = () => {
  const u = process.env.EVBOT_URL?.trim().replace(/\/+$/, '') || '';
  return /^https?:\/\/[^\s]+$/.test(u) ? u : '';
};
const stateDir = () => process.env.EVBOT_STATE_DIR?.trim() || tmpdir();
const STATE_FILE = () => join(stateDir(), 'echostake-evbot.json');
const LOG_FILE = () => join(stateDir(), 'echostake-evbot.log');
const available = () => {
  const dir = evBotDir();
  return !!dir && existsSync(join(dir, 'bin', 'ev-bot.js'));
};

function readState(): BotState | null {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE(), 'utf8')) as BotState;
    return Number.isInteger(s.pid) && s.pid > 0 ? s : null;
  } catch {
    return null;
  }
}
const clearState = () => rmSync(STATE_FILE(), { force: true });

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of PASS_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

function note(text: string) {
  try {
    appendFileSync(LOG_FILE(), `\n[EchoStake] ${text}\n`);
  } catch {
    /* the note is a bonus */
  }
}

/** The last lines of the bot's output (the end of its log file, colours removed). */
function logTail(max = 200): string[] {
  let fd: number | null = null;
  try {
    fd = openSync(LOG_FILE(), 'r');
    const size = fstatSync(fd).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    // eslint-disable-next-line no-control-regex
    const text = buf.toString('utf8').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    return text.split(/\r?\n/).filter((l) => l.trim()).slice(-max);
  } catch {
    return [];
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Is something answering on the bot's dashboard port (started here or by hand)? */
async function dashboardUp(): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port()}/favicon.ico`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

export async function evBotStatus(db: DB) {
  const ok = available();
  const st = readState();
  const watched = !!st && alive(st.pid);
  return {
    available: ok,
    running: watched || (ok && (await dashboardUp())),
    startedHere: watched,
    mode: watched ? st!.mode : null,
    startedAt: watched ? st!.startedAt : null,
    exit: watched ? null : exitInfo,
    autoRestart: getSettings(db).evBotAutoRestart,
    restartAt,
    gaveUp,
    port: port(),
    url: dashUrl(),
    log: logTail(),
  };
}

function cancelRestart() {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  restartAt = null;
}

function launch(db: DB, m: EvBotMode, fresh: boolean) {
  const dir = evBotDir();
  // A restart adds to the log, so the output from before the crash is still there.
  const out = openSync(LOG_FILE(), fresh ? 'w' : 'a');
  let p: ChildProcess;
  try {
    // Detached with its output in a file: it keeps running when EchoStake restarts.
    p = spawn(process.execPath, ['bin/ev-bot.js', m], { cwd: dir, env: cleanEnv(), windowsHide: true, detached: true, stdio: ['ignore', out, out] });
  } finally {
    closeSync(out);
  }
  child = p;
  exitInfo = null;
  if (p.pid) writeFileSync(STATE_FILE(), JSON.stringify({ pid: p.pid, mode: m, startedAt: Date.now() } satisfies BotState));
  p.on('error', (e) => note(`Could not start: ${e.message}`));
  p.on('exit', (code) => {
    if (child !== p) return;
    child = null;
    if (readState()?.pid === p.pid) stoppedOnItsOwn(db, m, code);
  });
}

/** The bot stopped without anyone pressing Stop: tell the CEO and Directors, and maybe restart it. */
function stoppedOnItsOwn(db: DB, m: EvBotMode, code: number | null, now = Date.now()) {
  clearState();
  exitInfo = { code, at: now, expected: false };
  note(`Bot stopped on its own${code === null ? '' : ` (exit code ${code})`}.`);
  crashes = [...crashes.filter((t) => now - t < evBotTiming.crashWindow), now];
  const n = crashes.length;
  const auto = getSettings(db).evBotAutoRestart;
  let body: string;
  if (auto && n <= evBotTiming.restartDelays.length) {
    const wait = evBotTiming.restartDelays[n - 1]!;
    restartAt = now + wait;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      restartAt = null;
      if (readState() || !available()) return; // started by hand meanwhile, or no longer set up
      note('Restarting the bot.');
      launch(db, m, false);
    }, wait);
    body = `Restarting it in ${wait < 60_000 ? `${Math.round(wait / 1000)} seconds` : `${Math.round(wait / 60_000)} minutes`}.`;
  } else if (auto) {
    gaveUp = true;
    body = `It stopped ${n} times in ${Math.round(evBotTiming.crashWindow / 60_000)} minutes, so it won't be restarted. Check its output.`;
  } else {
    body = 'Open the page to see its last output and start it again.';
  }
  alertAdmins(db, 'ev_bot', 'Basketball EV bot stopped', body, '/admin/basketball-ev-bot', now, 'ev-bot');
}

export async function startEvBot(db: DB, m: EvBotMode): Promise<void> {
  if (!available()) throw new Error('The bot is not set up on this machine (EVBOT_DIR).');
  const st = readState();
  if (st && alive(st.pid)) throw new Error('The bot is already running.');
  if (await dashboardUp()) throw new Error('The bot is already running (started outside EchoStake). Stop it there first.');
  cancelRestart();
  crashes = [];
  gaveUp = false;
  launch(db, m, true);
}

/** Kill a process and everything it started (the bot's browser too). */
function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => resolve());
    else {
      try {
        process.kill(-pid, 'SIGTERM'); // its process group (it was started detached)
      } catch {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          /* already gone */
        }
      }
      resolve();
    }
  });
}

/** Make sure a pid from the state file still belongs to a node process before killing it. */
function isNode(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(alive(pid));
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], (err, out) => resolve(!err && /"node\.exe"/i.test(out)));
  });
}

export async function stopEvBot(): Promise<boolean> {
  const hadRestart = !!restartTimer;
  cancelRestart();
  const st = readState();
  clearState(); // first, so the exit isn't taken for a crash
  if (!st || !(await isNode(st.pid))) return hadRestart;
  await killTree(st.pid);
  exitInfo = { code: null, at: Date.now(), expected: true };
  note('Bot stopped.');
  return true;
}

/**
 * Called every second; looks every few seconds. Notices a bot started before EchoStake
 * restarted that has since stopped (one started in this run is caught by its exit event).
 */
export function evBotTick(db: DB, now = Date.now()) {
  if (now - lastCheck < evBotTiming.checkEvery) return;
  lastCheck = now;
  if (child || !available()) return;
  const st = readState();
  if (st && !alive(st.pid)) stoppedOnItsOwn(db, st.mode, null, now);
}

export function setEvBotAutoRestart(db: DB, on: boolean) {
  updateSettings(db, { evBotAutoRestart: on });
  if (on) gaveUp = false;
  else cancelRestart();
}
