<script setup lang="ts">
import { askConfirm, askPrompt, dialog } from '@/utils/dialog';
// Full-screen status viewer: progress bars, tap right/left for next/previous,
// hold to pause. Others' statuses: reply (goes to your private chat) and report.
// Your own: who viewed it, and delete.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { ApiError, blobUrl } from '@/api/client';
import { useUi } from '@/stores/ui';
import { STATUS_BGS, useStatus, type StatusItem, type StatusPerson } from '@/stores/status';
import { timeAgo } from '@/utils/format';
import { t } from '@/i18n';

const props = defineProps<{ person: StatusPerson; items: StatusItem[]; mine?: boolean; start?: number }>();
const emit = defineEmits<{ close: []; finished: [] }>();
const status = useStatus();
const ui = useUi();
const i = ref(props.start ?? 0);
const cur = computed(() => props.items[i.value] ?? null);
const img = ref<string | null>(null);
const progress = ref(0);
const paused = ref(false);
const replyText = ref('');
const viewersOpen = ref(false);
const viewers = ref<(StatusPerson & { viewedAt: number })[]>([]);
const DURATION = 6000;
const vidEl = ref<HTMLVideoElement | null>(null);
let raf = 0;
let last = 0;

async function show() {
  progress.value = 0;
  if (img.value) URL.revokeObjectURL(img.value);
  img.value = null;
  const s = cur.value;
  if (!s) return;
  if (!props.mine) void status.markSeen(s.id);
  if (s.kind !== 'text') img.value = await blobUrl(`/status/${s.id}/image`);
}
function next() {
  if (i.value < props.items.length - 1) i.value++;
  else {
    emit('finished');
    emit('close');
  }
}
function prev() {
  if (i.value > 0) i.value--;
  else progress.value = 0;
}
const tick = (ts: number) => {
  raf = requestAnimationFrame(tick);
  const dt = last ? ts - last : 0;
  last = ts;
  if (cur.value?.kind === 'video') {
    // Video: the progress follows the clip; it moves on when the clip ends.
    const v = vidEl.value;
    if (v) {
      if ((paused.value || viewersOpen.value || dialog.value) && !v.paused) v.pause();
      else if (!paused.value && !viewersOpen.value && !dialog.value && v.paused && !v.ended) void v.play().catch(() => undefined);
      if (v.duration) progress.value = v.currentTime / v.duration;
    }
    return;
  }
  if (paused.value || viewersOpen.value || dialog.value || (cur.value?.kind === 'image' && !img.value)) return;
  progress.value += dt / DURATION;
  if (progress.value >= 1) next();
};
watch(i, show);
onMounted(() => {
  void show();
  raf = requestAnimationFrame(tick);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  if (img.value) URL.revokeObjectURL(img.value);
});

function tap(e: PointerEvent) {
  const x = e.clientX / window.innerWidth;
  if (x < 0.3) prev();
  else next();
}
async function sendReply() {
  const s = cur.value;
  if (!s || !replyText.value.trim()) return;
  try {
    await status.reply(s.id, replyText.value.trim());
    replyText.value = '';
    ui.toast(t('Reply sent to your chat'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not send'), 'error');
  }
}
async function openViewers() {
  if (!cur.value) return;
  viewers.value = await status.viewers(cur.value.id).catch(() => []);
  viewersOpen.value = true;
}
async function remove() {
  if (!cur.value || !await askConfirm(t('Delete this status?'))) return;
  await status.remove(cur.value.id);
  emit('close');
}
async function report() {
  if (!cur.value) return;
  const reason = await askPrompt(t('What is wrong with this status?'));
  if (!reason || reason.trim().length < 3) return;
  try {
    await status.report(cur.value.id, reason.trim());
    ui.toast(t('Thanks. Our moderators will look into it.'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not send the report'), 'error');
  }
}
</script>

<template>
  <div v-if="cur" class="sv" role="dialog" :aria-label="$t('Status from {name}', { name: person.username })">
    <!-- the status -->
    <div class="stage" :style="cur.kind === 'text' ? { background: STATUS_BGS[cur.bg] ?? STATUS_BGS.emerald } : {}" @pointerdown="paused = true" @pointerup="paused = false; tap($event)" @pointercancel="paused = false">
      <p v-if="cur.kind === 'text'" class="txt">{{ cur.body }}</p>
      <template v-else-if="cur.kind === 'video'">
        <video v-if="img" ref="vidEl" :src="img" class="photo" autoplay playsinline @ended="next" />
        <div v-else class="loading" />
        <p v-if="cur.body" class="cap">{{ cur.body }}</p>
      </template>
      <template v-else>
        <img v-if="img" :src="img" class="photo" alt="" />
        <div v-else class="loading" />
        <p v-if="cur.body" class="cap">{{ cur.body }}</p>
      </template>
    </div>

    <!-- top: progress, who, close -->
    <div class="top">
      <div class="bars">
        <span v-for="(s, k) in items" :key="s.id" class="bar"><i :style="{ width: `${k < i ? 100 : k === i ? Math.min(100, progress * 100) : 0}%` }" /></span>
      </div>
      <div class="who">
        <PlayerAvatar :avatar="person.avatar" :size="36" />
        <span class="nm"><strong>{{ mine ? $t('My status') : person.username }}<UserBadges v-if="!mine" :user-id="person.id" :size="13" /></strong><span class="small">{{ timeAgo(cur.createdAt) }}<template v-if="cur.audience === 'everyone'"> · <AppIcon name="globe" :size="11" class="ei" /> {{ $t('Public') }}</template></span></span>
        <button v-if="!mine" class="ic" :aria-label="$t('Report')" @click="report"><AppIcon name="flag" :size="18" /></button>
        <button v-else class="ic" :aria-label="$t('Delete')" @click="remove"><AppIcon name="trash" :size="18" /></button>
        <button class="ic" :aria-label="$t('Close')" @click="emit('close')"><AppIcon name="close" :size="22" /></button>
      </div>
    </div>

    <!-- bottom: reply, or who viewed -->
    <form v-if="!mine" class="bottom" @submit.prevent="sendReply">
      <input v-model="replyText" class="reply" maxlength="500" :placeholder="$t('Reply…')" @focus="paused = true" @blur="paused = false" />
      <button class="send" :disabled="!replyText.trim()" :aria-label="$t('Send')">➤</button>
    </form>
    <button v-else class="bottom seen" @click="openViewers"><AppIcon name="eye" :size="16" class="ei" /> {{ $t('{n} views', { n: cur.views ?? 0 }) }}</button>

    <div v-if="viewersOpen" class="viewers" @click.self="viewersOpen = false">
      <div class="vbox">
        <h3>{{ $t('Seen by') }}</h3>
        <p v-if="!viewers.length" class="small muted">{{ $t('Nobody yet') }}</p>
        <div v-for="v in viewers" :key="v.id" class="vrow">
          <PlayerAvatar :avatar="v.avatar" :size="32" /><strong>{{ v.username }}</strong><span class="small muted">{{ timeAgo(v.viewedAt) }}</span>
        </div>
        <button class="btn btn-ghost btn-sm" @click="viewersOpen = false">{{ $t('Close') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sv {
  position: fixed;
  inset: 0;
  z-index: 84;
  background: #000;
  color: #fff;
  user-select: none;
}
.stage {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 90px 24px 90px;
  touch-action: none;
}
.txt {
  margin: 0;
  max-width: 560px;
  font-family: var(--display);
  font-size: clamp(22px, 6vw, 34px);
  font-weight: 700;
  line-height: 1.3;
  text-align: center;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.35);
}
.photo {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.loading {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 3px solid rgba(255, 255, 255, 0.2);
  border-top-color: #d6b46a;
  animation: svs 0.9s linear infinite;
}
.cap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 84px;
  margin: 0;
  padding: 10px 16px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.7));
  text-align: center;
}
.top {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  padding: max(10px, env(safe-area-inset-top)) 12px 10px;
  background: linear-gradient(rgba(0, 0, 0, 0.55), transparent);
}
.bars {
  display: flex;
  gap: 4px;
}
.bar {
  flex: 1;
  height: 3px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.3);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  background: #fff;
}
.who {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}
.nm {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.ic {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.3);
  color: #fff;
}
.bottom {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: max(16px, env(safe-area-inset-bottom));
  display: flex;
  gap: 8px;
}
.reply {
  flex: 1;
  min-height: 46px;
  padding: 0 16px;
  border-radius: 23px;
  border: 1px solid rgba(255, 255, 255, 0.35);
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 15px;
}
.send {
  width: 46px;
  height: 46px;
  border: 0;
  border-radius: 50%;
  background: var(--gold-grad);
  color: #15110a;
  font-size: 18px;
}
.seen {
  justify-content: center;
  align-items: center;
  min-height: 46px;
  border: 0;
  border-radius: 23px;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-weight: 800;
}
.viewers {
  position: absolute;
  inset: 0;
  display: grid;
  align-items: end;
  background: rgba(0, 0, 0, 0.5);
}
.vbox {
  max-height: 60vh;
  overflow-y: auto;
  padding: 16px;
  border-radius: 20px 20px 0 0;
  background: var(--surface);
  color: var(--text);
}
.vbox h3 {
  margin: 0 0 10px;
}
.vrow {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
}
.vrow strong {
  flex: 1;
}
@keyframes svs {
  to {
    transform: rotate(360deg);
  }
}
</style>
