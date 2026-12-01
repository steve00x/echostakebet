<script setup lang="ts">
// Help assistant chat. Answers come from the API's rule-based assistant, which
// uses the player's own account when they are logged in.
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from './AppIcon.vue';
import { post, ApiError } from '@/api/client';
import { useUi } from '@/stores/ui';
import { lang, t } from '@/i18n';

interface Link { label: string; to: string }
interface Msg { id: number; from: 'bot' | 'me'; text: string; links?: Link[]; chips?: string[]; handoff?: boolean }

const ui = useUi();
const route = useRoute();
const hidden = computed(() => route.matched.some((r) => r.meta.layout === 'admin') || route.name === 'betslip');

// Kept outside open/close so the conversation survives closing the panel.
const msgs = ref<Msg[]>([]);
const draft = ref('');
const busy = ref(false);
const list = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
let n = 0;

function greet() {
  msgs.value = [{
    id: ++n, from: 'bot',
    text: t('Hi! I am the EchoStake assistant. Ask me about deposits, withdrawals, your bets or your account.'),
    chips: [t('My deposit failed'), t('Check my last bet'), t('Where is my withdrawal?'), t('My balance'), t('Talk to a person')],
  }];
}

async function scrollDown() {
  await nextTick();
  list.value?.scrollTo({ top: list.value.scrollHeight, behavior: 'smooth' });
}

async function send(text = draft.value) {
  const message = text.trim().slice(0, 300);
  if (!message || busy.value) return;
  draft.value = '';
  msgs.value.push({ id: ++n, from: 'me', text: message });
  busy.value = true;
  scrollDown();
  try {
    const { reply } = await post<{ reply: { text: string; links: Link[]; chips: string[]; handoff: boolean } }>('/assistant', { message, lang: lang.value });
    msgs.value.push({ id: ++n, from: 'bot', ...reply });
  } catch (e) {
    const text = e instanceof ApiError && e.code === 'NETWORK' ? t('You seem to be offline. Check your connection and try again.') : t('Sorry, something went wrong. Please try again.');
    msgs.value.push({ id: ++n, from: 'bot', text });
  } finally {
    busy.value = false;
    scrollDown();
    input.value?.focus();
  }
}

watch(
  () => ui.chatOpen,
  async (open) => {
    if (!open) return;
    if (!msgs.value.length) greet();
    await nextTick();
    input.value?.focus();
    scrollDown();
  },
);
// Changing language restarts an untouched conversation in that language.
watch(lang, () => {
  if (msgs.value.length <= 1) greet();
});

const isExternal = (to: string) => /^(https?:|tel:|mailto:)/.test(to);
const onLink = () => {
  if (window.matchMedia('(max-width: 1022px)').matches) ui.chatOpen = false;
};
</script>

<template>
  <template v-if="!hidden">
    <button v-show="!ui.chatOpen" class="launch" type="button" :aria-label="$t('Open help chat')" @click="ui.chatOpen = true">
      <AppIcon name="chat" :size="22" />
      <span class="lbl">{{ $t('Help') }}</span>
    </button>

    <Transition name="pop">
      <section v-if="ui.chatOpen" class="chat" role="dialog" :aria-label="$t('Help chat')" @keydown.esc="ui.chatOpen = false">
        <header>
          <span class="av" aria-hidden="true"><AppIcon name="chat" :size="18" /></span>
          <div class="who">
            <strong>{{ $t('EchoStake assistant') }}</strong>
            <span class="small">{{ $t('Instant answers, any time') }}</span>
          </div>
          <button class="x" type="button" :aria-label="$t('Close help chat')" @click="ui.chatOpen = false"><AppIcon name="close" :size="18" /></button>
        </header>

        <div ref="list" class="msgs" aria-live="polite">
          <div v-for="m in msgs" :key="m.id" class="msg" :class="m.from">
            <p class="bubble">{{ m.text }}</p>
            <div v-if="m.links?.length" class="links">
              <template v-for="l in m.links" :key="l.to">
                <a v-if="isExternal(l.to)" :href="l.to" target="_blank" rel="noopener" class="lnk">{{ l.label }} <AppIcon name="chevron-right" :size="14" /></a>
                <RouterLink v-else :to="l.to" class="lnk" @click="onLink">{{ l.label }} <AppIcon name="chevron-right" :size="14" /></RouterLink>
              </template>
            </div>
            <div v-if="m.chips?.length && m.id === msgs[msgs.length - 1]?.id" class="chips">
              <button v-for="c in m.chips" :key="c" type="button" class="chip" :disabled="busy" @click="send(c)">{{ c }}</button>
            </div>
          </div>
          <div v-if="busy" class="msg bot"><p class="bubble typing" :aria-label="$t('Typing')"><i /><i /><i /></p></div>
        </div>

        <form class="compose" @submit.prevent="send()">
          <input ref="input" v-model="draft" type="text" maxlength="300" :placeholder="$t('Type your question')" :aria-label="$t('Type your question')" autocomplete="off" />
          <button class="go" type="submit" :disabled="!draft.trim() || busy" :aria-label="$t('Send')"><AppIcon name="arrow-up" :size="18" /></button>
        </form>
        <p class="note">{{ $t('Never share your M-Pesa PIN or password, even with support.') }}</p>
      </section>
    </Transition>
  </template>
</template>

<style scoped>
.launch {
  position: fixed;
  z-index: 40;
  left: calc(var(--rail-w) + 18px);
  bottom: 18px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 48px;
  padding: 0 18px 0 14px;
  border-radius: var(--pill);
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font-weight: 700;
  box-shadow: var(--shadow);
  transition: transform 0.2s var(--ease);
}
.launch:hover {
  transform: translateY(-2px);
}
.launch :deep(svg) {
  color: var(--coral);
}
.chat {
  position: fixed;
  z-index: 70;
  left: calc(var(--rail-w) + 18px);
  bottom: 18px;
  width: 370px;
  height: min(560px, calc(100vh - 110px));
  display: flex;
  flex-direction: column;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--border);
  box-shadow: var(--shadow);
  overflow: hidden;
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 12px 12px 14px;
  background: linear-gradient(135deg, #ff7a45, #ff3d6e);
  color: #fff;
}
.av {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.2);
}
.who {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  line-height: 1.25;
}
.who .small {
  opacity: 0.85;
  font-size: var(--fs-xs);
}
.x {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: #fff;
  background: transparent;
  border: 0;
}
.x:hover {
  background: rgba(255, 255, 255, 0.18);
}
.msgs {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overscroll-behavior: contain;
}
.msg {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 88%;
}
.msg.me {
  align-self: flex-end;
  align-items: flex-end;
}
.bubble {
  margin: 0;
  padding: 9px 12px;
  border-radius: 14px;
  font-size: var(--fs-md);
  line-height: 1.45;
  white-space: pre-line;
  background: var(--surface-3);
  color: var(--text);
  border-bottom-left-radius: 4px;
}
.me .bubble {
  background: var(--coral);
  color: var(--coral-ink);
  border-bottom-left-radius: 14px;
  border-bottom-right-radius: 4px;
}
.links,
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.lnk {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 6px 10px;
  border-radius: var(--pill);
  font-size: var(--fs-sm);
  font-weight: 700;
  color: var(--coral-strong);
  background: var(--coral-soft);
  text-decoration: none;
}
.chip {
  padding: 7px 12px;
  border-radius: var(--pill);
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--text);
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--text) 22%, transparent);
}
.chip:hover:not(:disabled) {
  border-color: var(--coral);
}
.typing {
  display: flex;
  gap: 4px;
  padding: 12px 14px;
}
.typing i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--faint);
  animation: blink 1s infinite;
}
.typing i:nth-child(2) {
  animation-delay: 0.15s;
}
.typing i:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes blink {
  0%, 80%, 100% { opacity: 0.3; }
  40% { opacity: 1; }
}
.compose {
  display: flex;
  gap: 8px;
  padding: 10px 12px 4px;
  border-top: 1px solid var(--border);
}
.compose input {
  flex: 1;
  min-width: 0;
  height: 42px;
  padding: 0 14px;
  border-radius: var(--pill);
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 16px; /* no zoom on iPhone */
}
.compose input:focus {
  outline: 2px solid color-mix(in srgb, var(--coral) 60%, transparent);
  outline-offset: 1px;
}
.go {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 0;
  display: grid;
  place-items: center;
  color: var(--coral-ink);
  background: var(--coral);
}
.go:disabled {
  opacity: 0.45;
}
.note {
  margin: 0;
  padding: 4px 14px 10px;
  font-size: var(--fs-xs);
  color: var(--faint);
  text-align: center;
}
.pop-enter-active,
.pop-leave-active {
  transition: opacity 0.2s, transform 0.25s var(--ease);
}
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.98);
}
@media (prefers-reduced-motion: reduce) {
  .pop-enter-active,
  .pop-leave-active,
  .launch {
    transition: none;
  }
  .typing i {
    animation: none;
  }
}

/* Phones & tablets: small round button above the bottom bar, full-screen panel. */
@media (max-width: 1022px) {
  .launch {
    left: auto;
    right: 14px;
    bottom: calc(var(--bottom-nav-h) + 14px + env(safe-area-inset-bottom, 0px));
    width: 48px;
    padding: 0;
    justify-content: center;
  }
  .launch .lbl {
    display: none;
  }
  .chat {
    inset: 0;
    width: auto;
    height: auto;
    border-radius: 0;
    border: 0;
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
}
</style>
