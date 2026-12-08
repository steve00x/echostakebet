<script setup lang="ts">
// The owner's own Basketball EV bot (CEO and Directors only). The bot is a separate program
// in its own folder with its own .env and dashboard. EchoStake can start and stop it on the
// PC where EVBOT_DIR is set, and shows its dashboard; no bot code, keys or bookmaker logins
// live in EchoStake.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, ApiError, get, post } from '@/api/client';
import AppIcon from '@/components/AppIcon.vue';
import { useUi } from '@/stores/ui';
import { askConfirm } from '@/utils/dialog';

interface BotStatus {
  available: boolean;
  running: boolean;
  startedHere: boolean;
  mode: 'scan' | 'dashboard' | null;
  startedAt: number | null;
  exit: { code: number | null; at: number; expected: boolean } | null;
  autoRestart: boolean;
  restartAt: number | null;
  gaveUp: boolean;
  port: number;
  url: string;
  log: string[];
}
const ui = useUi();
const bot = ref<BotStatus | null>(null);
const busy = ref(false);
const showLog = ref(false);

async function loadBot() {
  try {
    const was = bot.value?.running;
    bot.value = await get<BotStatus>('/admin/ev-bot');
    // Unless an address was saved here, use EVBOT_URL, or the bot's port on this PC (EVBOT_PORT).
    const own = bot.value.url || 'http://localhost:' + bot.value.port;
    if (!localStorage.getItem(STORE) && url.value !== own) {
      url.value = draft.value = own;
      reload();
      return;
    }
    if (bot.value.running !== was) setTimeout(reload, 1500); // give its dashboard a moment to open
  } catch {
    /* the page still works as a viewer */
  }
}

async function act(path: string, body?: unknown) {
  busy.value = true;
  try {
    bot.value = await post<BotStatus>(`/admin/ev-bot/${path}`, body);
    setTimeout(reload, 2500);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Something went wrong', 'error');
  } finally {
    busy.value = false;
  }
}

async function startScan() {
  if (!(await askConfirm('Start the bot scanning? It follows its own .env: if live betting is on there, it places real bets on your account.'))) return;
  await act('start', { mode: 'scan' });
}
const startDashboard = () => act('start', { mode: 'dashboard' });
async function stop() {
  if (!(await askConfirm('Stop the bot?'))) return;
  await act('stop');
}
const cancelRestart = () => act('stop');

async function setAutoRestart(on: boolean) {
  busy.value = true;
  try {
    bot.value = await api<BotStatus>('PUT', '/admin/ev-bot/auto-restart', { on });
    ui.toast(on ? 'The bot will be started again if it stops on its own.' : 'Auto-restart is off.', 'info');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Something went wrong', 'error');
  } finally {
    busy.value = false;
  }
}
const restartIn = (at: number) => Math.max(0, Math.round((at - Date.now()) / 1000));
const restartText = (at: number) => {
  const s = restartIn(at);
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
};

const STORE = 'echostake.evbot.url';
const DEFAULT_URL = 'http://localhost:3000';

const saved = localStorage.getItem(STORE) || DEFAULT_URL;
const url = ref(saved);
const draft = ref(saved);
const state = ref<'checking' | 'up' | 'down'>('checking');
const frameKey = ref(0);

const isLocal = computed(() => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(url.value));
// A browser won't show an http:// page from another PC inside an https:// page.
const canEmbed = computed(() => isLocal.value || url.value.startsWith('https:') || location.protocol === 'http:');

async function check() {
  state.value = 'checking';
  try {
    // An opaque reply is enough: it means something is listening there.
    await fetch(`${url.value.replace(/\/$/, '')}/favicon.ico`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(3000) });
    state.value = 'up';
  } catch {
    state.value = 'down';
  }
}

function save() {
  const v = draft.value.trim().replace(/\/$/, '');
  if (!/^https?:\/\/[^\s/]+(:\d+)?$/.test(v)) return;
  url.value = v;
  localStorage.setItem(STORE, v);
  frameKey.value++;
  void check();
}

function reload() {
  frameKey.value++;
  void check();
}

let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void check();
  void loadBot();
  timer = setInterval(loadBot, 5000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <section class="evbot">
    <div class="card card-pad head">
      <div>
        <h2>Basketball EV bot</h2>
        <p class="muted small">
          Your bot runs as its own program on your PC. Start, stop and watch it here. Only the CEO and Directors can see this page.
        </p>
      </div>
      <div class="actions">
        <span class="pill" :class="state">
          {{ state === 'up' ? 'Running' : state === 'down' ? 'Not running' : 'Checking…' }}
        </span>
        <button class="btn btn-ghost" type="button" @click="reload"><AppIcon name="refresh" :size="16" /> Reload</button>
        <a class="btn btn-ghost" :href="url" target="_blank" rel="noopener">Open in new tab</a>
      </div>
    </div>

    <div v-if="bot?.available" class="card card-pad run">
      <div class="run-state">
        <strong v-if="bot.running">
          {{ bot.mode === 'scan' ? 'Scanning' : bot.mode === 'dashboard' ? 'Dashboard only' : 'Running' }}
          <span v-if="bot.startedAt" class="muted small">since {{ new Date(bot.startedAt).toLocaleTimeString() }}</span>
          <span v-if="!bot.startedHere" class="muted small">(started outside this page)</span>
        </strong>
        <strong v-else>Stopped</strong>
        <span v-if="!bot.running && bot.exit" class="muted small">
          {{ bot.exit.expected ? 'Stopped' : 'Stopped on its own' }} at {{ new Date(bot.exit.at).toLocaleTimeString() }}{{ bot.exit.code ? ` with exit code ${bot.exit.code}` : '' }}
        </span>
        <span v-if="!bot.running && bot.restartAt" class="small restarting">Restarting in {{ restartText(bot.restartAt) }}…</span>
        <span v-if="!bot.running && bot.gaveUp" class="small gave-up">It stopped 3 times in 30 minutes, so it wasn't restarted. Check the output.</span>
      </div>
      <div class="actions">
        <button v-if="!bot.running && bot.restartAt" class="btn btn-ghost" type="button" :disabled="busy" @click="cancelRestart">Cancel restart</button>
        <template v-if="!bot.running">
          <button class="btn btn-primary" type="button" :disabled="busy" @click="startScan"><AppIcon name="trend" :size="16" /> Start bot</button>
          <button class="btn btn-ghost" type="button" :disabled="busy" @click="startDashboard">Dashboard only</button>
        </template>
        <button v-else class="btn btn-danger" type="button" :disabled="busy" @click="stop">Stop bot</button>
        <button v-if="bot.log.length" class="btn btn-ghost" type="button" @click="showLog = !showLog">{{ showLog ? 'Hide' : 'Show' }} output</button>
      </div>
      <label class="auto">
        <span class="switch">
          <input type="checkbox" :checked="bot.autoRestart" :disabled="busy" aria-label="Restart the bot if it stops on its own" @change="setAutoRestart(($event.target as HTMLInputElement).checked)" /><span />
        </span>
        <span>
          <strong>Restart if it stops on its own</strong>
          <span class="muted small">After 30 s, then 2 and 5 minutes; gives up after 3 stops in 30 minutes. You get a phone alert either way.</span>
        </span>
      </label>
      <pre v-if="showLog && bot.log.length" class="log">{{ bot.log.join('\n') }}</pre>
    </div>

    <div v-if="state === 'down' && !bot?.running" class="alert alert-warn" role="status">
      <strong>The bot isn't running at {{ url }}.</strong>
      <template v-if="bot?.available">Press <strong>Start bot</strong> above.</template>
      <template v-else>Start it on your PC from the bot's folder with <code>npm start</code>. To start it from here instead, set <code>EVBOT_DIR</code> to the bot's folder in EchoStake's <code>apps/api/.env</code> on that PC and restart EchoStake.</template>
    </div>

    <iframe
      v-if="canEmbed && state === 'up'"
      :key="frameKey"
      :src="url"
      title="Basketball EV bot dashboard"
      class="frame"
      referrerpolicy="no-referrer"
    />
    <div v-else-if="!canEmbed" class="alert alert-warn" role="status">
      This browser can't show the bot's page inside EchoStake from here. Use <strong>Open in new tab</strong>.
    </div>

    <details class="card card-pad">
      <summary>Bot address</summary>
      <p class="muted small">
        On the PC running the bot, leave it as <code>{{ DEFAULT_URL }}</code>. To use your phone on the same Wi-Fi,
        set <code>DASHBOARD_HOST=0.0.0.0</code> and a long <code>DASHBOARD_KEY</code> in the bot's <code>.env</code>,
        put the PC's address here (for example <code>http://192.168.1.20:3000</code>), then open it once in a new tab
        with <code>/?key=…</code> added. The key is never saved in EchoStake.
      </p>
      <form class="row" @submit.prevent="save">
        <input v-model="draft" class="input" inputmode="url" aria-label="Bot address" placeholder="http://localhost:3000" />
        <button class="btn btn-primary" type="submit">Save</button>
      </form>
    </details>
  </section>
</template>

<style scoped>
.evbot {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.pill {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: var(--fs-sm);
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.pill.up {
  color: var(--green, #16a34a);
}
.pill.down {
  color: var(--red, #dc2626);
}
.run {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.run-state {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.auto {
  flex-basis: 100%;
  display: flex;
  gap: 10px;
  align-items: flex-start;
  cursor: pointer;
}
.auto > span:last-child {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.restarting {
  color: var(--gold, #d97706);
}
.gave-up {
  color: var(--red, #dc2626);
}
.log {
  flex-basis: 100%;
  max-height: 320px;
  overflow: auto;
  margin: 0;
  padding: 10px;
  border-radius: var(--r);
  background: var(--bg, #0b0b0f);
  border: 1px solid var(--border);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}
.frame {
  width: 100%;
  height: calc(100vh - 260px);
  min-height: 520px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--surface);
}
.row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.row .input {
  flex: 1;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
</style>
