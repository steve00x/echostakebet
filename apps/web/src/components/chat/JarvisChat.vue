<script setup lang="ts">
// Jarvis, the owner's Basketball EV bot assistant, as a chat (CEO and Directors only).
// Messages go to the bot running on the office PC through EchoStake; only you see this thread.
// Bets are never placed from here: a bet command shows its preview, and placing it stays on
// the bot's own dashboard.
import { nextTick, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, del, get, post } from '@/api/client';
import { useUi } from '@/stores/ui';
import { askConfirm } from '@/utils/dialog';
import { t } from '@/i18n';

interface Msg { id: number; fromMe: boolean; body: string; at: number }

const ui = useUi();
const msgs = ref<Msg[] | null>(null);
const configured = ref(true);
const text = ref('');
const thinking = ref(false);
const scroller = ref<HTMLElement | null>(null);
const SUGGEST = ['How am I doing today?', 'Any open bets?', 'Give me a briefing', 'Which games are live?'];

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
async function down() {
  await nextTick();
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight });
}

onMounted(async () => {
  try {
    const r = await get<{ configured: boolean; messages: Msg[] }>('/admin/ev-bot/jarvis');
    configured.value = r.configured;
    msgs.value = r.messages;
    void down();
  } catch (e) {
    msgs.value = [];
    ui.toast(e instanceof ApiError ? e.message : t('Could not load Jarvis'), 'error');
  }
});

async function send(q?: string) {
  const body = (q ?? text.value).trim();
  if (!body || thinking.value) return;
  text.value = '';
  // shown at once; replaced by the stored copy when the answer comes
  const temp: Msg = { id: -Date.now(), fromMe: true, body, at: Date.now() };
  msgs.value = [...(msgs.value ?? []), temp];
  thinking.value = true;
  void down();
  try {
    const r = await post<{ sent: Msg; reply: Msg }>('/admin/ev-bot/jarvis', { body });
    msgs.value = [...(msgs.value ?? []).filter((m) => m.id !== temp.id), r.sent, r.reply];
  } catch (e) {
    msgs.value = (msgs.value ?? []).filter((m) => m.id !== temp.id);
    text.value = body;
    ui.toast(e instanceof ApiError ? e.message : t('Jarvis did not answer. Try again.'), 'error');
  } finally {
    thinking.value = false;
    void down();
  }
}

async function clear() {
  if (!(await askConfirm(t('Clear your chat with Jarvis? What Jarvis remembers stays.')))) return;
  try {
    await del('/admin/ev-bot/jarvis');
    msgs.value = [];
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not clear the chat'), 'error');
  }
}
</script>

<template>
  <div class="jarvis">
    <header class="bar card">
      <RouterLink to="/chat" class="back" :aria-label="$t('Back to chats')"><AppIcon name="chevron-left" :size="22" /></RouterLink>
      <span class="av"><AppIcon name="sparkle" :size="20" /></span>
      <span class="title">
        <strong>Jarvis</strong>
        <span class="small muted">{{ thinking ? $t('thinking...') : $t('Basketball EV bot assistant · private') }}</span>
      </span>
      <RouterLink to="/admin/basketball-ev-bot" class="icon" :aria-label="$t('Bot controls')" :title="$t('Bot controls')"><AppIcon name="settings" :size="19" /></RouterLink>
      <button v-if="msgs?.length" type="button" class="icon" :aria-label="$t('Clear chat')" :title="$t('Clear chat')" @click="clear"><AppIcon name="trash" :size="19" /></button>
    </header>

    <div ref="scroller" class="msgs">
      <p class="note small muted"><AppIcon name="lock" :size="13" /> {{ $t('Only you see this chat. Jarvis answers from the bot on the office PC; bets are placed only from the bot dashboard.') }}</p>
      <p v-if="!configured" class="note small warn">{{ $t('The EV bot is not set up on this server, so Jarvis cannot answer here.') }}</p>
      <div v-if="!msgs" class="skeleton" style="height: 60px" />
      <div v-else-if="!msgs.length" class="hello">
        <span class="av big"><AppIcon name="sparkle" :size="30" /></span>
        <p>{{ $t('Ask Jarvis about your bets, results, live games or anything else.') }}</p>
      </div>
      <div v-for="m in msgs ?? []" :key="m.id" class="msg" :class="m.fromMe ? 'me' : 'bot'">
        <div class="bubble">{{ m.body }}<span class="at">{{ time(m.at) }}</span></div>
      </div>
      <div v-if="thinking" class="msg bot"><div class="bubble dots" :aria-label="$t('Jarvis is thinking')"><i /><i /><i /></div></div>
    </div>

    <div v-if="msgs && !msgs.length && !thinking" class="chips">
      <button v-for="s in SUGGEST" :key="s" type="button" class="chip" @click="send(s)">{{ $t(s) }}</button>
    </div>
    <form class="composer card" @submit.prevent="send()">
      <input v-model="text" class="input" maxlength="500" :placeholder="$t('Message Jarvis')" autocomplete="off" :disabled="thinking" />
      <button class="btn btn-primary send" type="submit" :disabled="thinking || !text.trim()" :aria-label="$t('Send')"><AppIcon name="arrow-up" :size="18" /></button>
    </form>
  </div>
</template>

<style scoped>
.jarvis {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  min-height: calc(100dvh - var(--topbar-h) - 40px);
}
.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
}
.back,
.icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--text);
  background: none;
  border: 0;
  cursor: pointer;
}
.back:hover,
.icon:hover {
  background: var(--surface-2);
}
.av {
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: var(--gold-ink, #1a1407);
  background: var(--gold-grad, var(--gold));
}
.av.big {
  width: 60px;
  height: 60px;
}
.title {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.msgs {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 2px;
}
.note {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-align: center;
  margin: 0 auto 6px;
  max-width: 460px;
}
.note.warn {
  color: var(--warn);
}
.hello {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  margin: auto;
  text-align: center;
  color: var(--muted);
  max-width: 280px;
}
.msg {
  display: flex;
}
.msg.me {
  justify-content: flex-end;
}
.bubble {
  max-width: min(78%, 560px);
  padding: 8px 12px 6px;
  border-radius: 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.4;
  background: var(--surface);
  border: 1px solid var(--border);
}
.msg.me .bubble {
  background: var(--emerald-grad, var(--success));
  color: #fff;
  border: 0;
  border-bottom-right-radius: 4px;
}
.msg.bot .bubble {
  border-bottom-left-radius: 4px;
}
.at {
  display: block;
  text-align: right;
  font-size: var(--fs-xs);
  opacity: 0.7;
  margin-top: 2px;
}
.dots {
  display: flex;
  gap: 4px;
  padding: 12px 14px;
}
.dots i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--muted);
  animation: blink 1.2s infinite ease-in-out;
}
.dots i:nth-child(2) {
  animation-delay: 0.2s;
}
.dots i:nth-child(3) {
  animation-delay: 0.4s;
}
@keyframes blink {
  0%,
  80%,
  100% {
    opacity: 0.25;
  }
  40% {
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dots i {
    animation: none;
  }
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  border-radius: var(--pill);
  padding: 6px 12px;
  font-size: var(--fs-sm);
  cursor: pointer;
}
.chip:hover {
  border-color: var(--gold);
}
.composer {
  display: flex;
  gap: 8px;
  padding: 8px;
}
.composer .input {
  flex: 1;
  min-width: 0;
}
.send {
  width: 44px;
  padding: 0;
  display: grid;
  place-items: center;
}
</style>
