// Start and stop the owner's Basketball EV bot from the admin area (CEO and Directors).
// The bot is a separate program in its own folder with its own .env; EchoStake only
// launches it. It is off unless EVBOT_DIR is set on this machine, so a server without
// the bot never offers it. Its output is kept in memory only, never in the database.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type EvBotMode = 'scan' | 'dashboard';

const MAX_LINES = 400;
const PID_FILE = join(tmpdir(), 'echostake-evbot.pid');
// Only what Windows, Node and the bot's browser need. EchoStake's own keys (M-PESA,
// Odds API, JWT...) must never reach the bot: it reads its own .env.
const PASS_ENV = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'TEMP', 'TMP',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'USERNAME', 'COMPUTERNAME', 'LANG', 'TZ',
];

let child: ChildProcess | null = null;
let mode: EvBotMode | null = null;
let startedAt: number | null = null;
let exitInfo: { code: number | null; at: number } | null = null;
let lines: string[] = [];

export const evBotDir = () => process.env.EVBOT_DIR?.trim() || '';
const port = () => Number(process.env.EVBOT_PORT) || 3000;
// Where the owner opens the dashboard from (e.g. a tunnel). Kept in .env, never in the code.
const dashUrl = () => {
  const u = process.env.EVBOT_URL?.trim().replace(/\/+$/, '') || '';
  return /^https?:\/\/[^\s]+$/.test(u) ? u : '';
};

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of PASS_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

function addOutput(chunk: Buffer) {
  // eslint-disable-next-line no-control-regex
  const text = chunk.toString('utf8').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  for (const l of text.split(/\r?\n/)) if (l.trim()) lines.push(l);
  if (lines.length > MAX_LINES) lines = lines.slice(-MAX_LINES);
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

export async function evBotStatus() {
  const dir = evBotDir();
  const available = !!dir && existsSync(join(dir, 'bin', 'ev-bot.js'));
  return {
    available,
    running: !!child || (available && (await dashboardUp())),
    startedHere: !!child,
    mode,
    startedAt,
    exit: child ? null : exitInfo,
    port: port(),
    url: dashUrl(),
    log: lines.slice(-200),
  };
}

export async function startEvBot(m: EvBotMode): Promise<void> {
  const dir = evBotDir();
  if (!dir || !existsSync(join(dir, 'bin', 'ev-bot.js'))) throw new Error('The bot is not set up on this machine (EVBOT_DIR).');
  if (child) throw new Error('The bot is already running.');
  if (await dashboardUp()) throw new Error('The bot is already running (started outside EchoStake). Stop it there first.');
  lines = [];
  exitInfo = null;
  const p = spawn(process.execPath, ['bin/ev-bot.js', m], { cwd: dir, env: cleanEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child = p;
  mode = m;
  startedAt = Date.now();
  if (p.pid) writeFileSync(PID_FILE, String(p.pid));
  p.stdout?.on('data', addOutput);
  p.stderr?.on('data', addOutput);
  p.on('error', (e) => addOutput(Buffer.from(`Could not start: ${e.message}`)));
  p.on('exit', (code) => {
    if (child !== p) return;
    child = null;
    exitInfo = { code, at: Date.now() };
    addOutput(Buffer.from(`Bot stopped${code === null ? '' : ` (exit code ${code})`}.`));
    rmSync(PID_FILE, { force: true });
  });
}

/** Kill a process and everything it started (the bot's browser too). */
function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => resolve());
    else {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
      resolve();
    }
  });
}

/** A bot left running by an earlier EchoStake run (the dev server restarts on file changes). */
function orphanPid(): Promise<number | null> {
  return new Promise((resolve) => {
    if (!existsSync(PID_FILE)) return resolve(null);
    const pid = Number(readFileSync(PID_FILE, 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0) return resolve(null);
    if (process.platform !== 'win32') return resolve(pid);
    // Make sure that number still belongs to a node process before killing it.
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], (err, out) => resolve(!err && /"node\.exe"/i.test(out) ? pid : null));
  });
}

export async function stopEvBot(): Promise<boolean> {
  if (child?.pid) {
    await killTree(child.pid);
    return true;
  }
  const pid = await orphanPid();
  rmSync(PID_FILE, { force: true });
  if (!pid) return false;
  await killTree(pid);
  addOutput(Buffer.from('Bot stopped.'));
  return true;
}
