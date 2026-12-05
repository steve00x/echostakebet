<script setup lang="ts">
// A photo or voice note in a chat bubble. Photos open full screen on tap;
// voice notes have a simple play / pause bar. Files load only when shown.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '../AppIcon.vue';
import { get } from '@/api/client';
import { mediaUrl } from '@/utils/chatMedia';

const props = withDefaults(
  defineProps<{ media: { id: number; kind: 'image' | 'audio' | 'video'; durationMs: number | null; width: number | null; height: number | null; expired?: boolean; expiresAt?: number | null }; mine?: boolean; base?: string }>(),
  { mine: false, base: '/chat/media' },
);
const url = ref<string | null>(null);
const failed = ref(false);
const root = ref<HTMLElement | null>(null);
let seen: IntersectionObserver | undefined;

let streamed = false;
async function load() {
  // Chat videos stream: they start playing while they download.
  if (props.media.kind === 'video' && props.base === '/chat/media' && !streamed) {
    streamed = true;
    try {
      const { path } = await get<{ path: string }>(`/chat/media/${props.media.id}/link`);
      url.value = '/api/v1' + path;
      return;
    } catch {
      // Fall back to downloading it whole.
    }
  }
  const u = await mediaUrl(`${props.base}/${props.media.id}`);
  if (u) url.value = u;
  else failed.value = true;
}
onMounted(() => {
  // Videos load only when tapped (they're big: no surprise data use).
  if (props.media.kind === 'video') return;
  // Voice notes load straight away (small); photos when they scroll into view.
  if (props.media.kind === 'audio' || typeof IntersectionObserver === 'undefined') return void load();
  seen = new IntersectionObserver((e) => {
    if (e.some((x) => x.isIntersecting)) {
      seen?.disconnect();
      void load();
    }
  }, { rootMargin: '200px' });
  if (root.value) seen.observe(root.value);
});
onBeforeUnmount(() => {
  seen?.disconnect();
  audio.value?.pause();
});

const vLoading = ref(false);
// If streaming fails (an old link, a tunnel page), download the whole file instead.
function onVideoError() {
  if (!url.value?.startsWith('/api/v1/')) return void (failed.value = true);
  url.value = null;
  void load();
}
// ---- Photo ----
const ratio = computed(() => (props.media.width && props.media.height ? `${props.media.width} / ${props.media.height}` : '4 / 3'));
const full = ref(false);

// ---- Voice note ----
const audio = ref<HTMLAudioElement | null>(null);
const playing = ref(false);
const pos = ref(0);
const dur = ref((props.media.durationMs ?? 0) / 1000);
function toggle() {
  const a = audio.value;
  if (!a) return;
  if (a.paused) void a.play();
  else a.pause();
}
function onMeta() {
  const d = audio.value?.duration;
  if (d && Number.isFinite(d)) dur.value = d;
}
function seek(e: MouseEvent) {
  const a = audio.value;
  const bar = e.currentTarget as HTMLElement;
  if (!a || !dur.value) return;
  const k = Math.min(1, Math.max(0, (e.clientX - bar.getBoundingClientRect().left) / bar.clientWidth));
  a.currentTime = k * dur.value;
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
</script>

<template>
  <span ref="root" class="cm" :class="[media.kind, { mine }]">
    <template v-if="media.kind === 'image'">
      <button v-if="url" type="button" class="ph" :style="{ aspectRatio: ratio }" :aria-label="$t('Open photo')" @click.stop="full = true"><img :src="url" alt="" loading="lazy" /></button>
      <span v-else class="ph skel" :style="{ aspectRatio: ratio }"><AppIcon :name="failed ? 'info' : 'download'" :size="20" /></span>
      <Teleport to="body">
        <div v-if="full && url" class="viewer" role="dialog" :aria-label="$t('Photo')" @click="full = false">
          <img :src="url" alt="" />
          <button type="button" class="vclose" :aria-label="$t('Close')"><AppIcon name="close" :size="22" /></button>
        </div>
      </Teleport>
    </template>
    <template v-else-if="media.kind === 'video'">
      <span v-if="media.expired" class="vid gone"><AppIcon name="video" :size="16" class="ei" /> {{ $t('Video expired') }}</span>
      <span v-else class="vid" :style="{ aspectRatio: ratio }">
        <video v-if="url" :src="url" controls playsinline autoplay preload="auto" class="vplay" @click.stop @error="onVideoError" />
        <button v-else type="button" class="vtap" :aria-label="$t('Play video')" @click.stop="vLoading = true; load()">
          <span class="vbtn"><template v-if="vLoading && !failed">…</template><AppIcon v-else name="play" :size="22" filled /></span>
          <span class="vlen num">{{ clock((media.durationMs ?? 0) / 1000) }}</span>
        </button>
        <span v-if="media.expiresAt" class="vexp small">{{ $t('Disappears in {h} h', { h: Math.max(1, Math.ceil((media.expiresAt - Date.now()) / 3600_000)) }) }}</span>
      </span>
    </template>
    <template v-else>
      <button type="button" class="play" :disabled="!url" :aria-label="playing ? $t('Pause') : $t('Play voice note')" @click.stop="toggle">
        <svg v-if="!playing" viewBox="0 0 24 24" width="18" height="18"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
        <svg v-else viewBox="0 0 24 24" width="18" height="18"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor" /></svg>
      </button>
      <span class="track" @click.stop="seek">
        <span class="wave" aria-hidden="true"><i v-for="i in 22" :key="i" :style="{ height: `${30 + ((i * 37) % 60)}%` }" :class="{ on: dur && (i / 22) <= pos / dur }" /></span>
      </span>
      <span class="t num">{{ clock(playing || pos ? pos : dur) }}</span>
      <audio v-if="url" ref="audio" :src="url" preload="metadata" @loadedmetadata="onMeta" @play="playing = true" @pause="playing = false" @ended="playing = false; pos = 0" @timeupdate="pos = audio?.currentTime ?? 0" />
    </template>
  </span>
</template>

<style scoped>
.cm {
  display: block;
}
.vid {
  position: relative;
  display: block;
  width: min(240px, 62vw);
  max-height: 360px;
  border-radius: 12px;
  overflow: hidden;
  background: #000;
}
.vid.gone {
  aspect-ratio: auto;
  padding: 14px;
  background: var(--surface-3);
  color: var(--muted);
  font-style: italic;
}
.vplay {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}
.vtap {
  width: 100%;
  height: 100%;
  min-height: 140px;
  display: grid;
  place-items: center;
  border: 0;
  background: radial-gradient(circle at 50% 40%, #173a2b, #050706);
  color: #fff;
  cursor: pointer;
}
.vbtn {
  display: grid;
  place-items: center;
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: var(--gold-grad);
  color: #15110a;
  font-size: 22px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
}
.vlen {
  position: absolute;
  left: 8px;
  bottom: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.6);
  font-size: 12px;
}
.vexp {
  position: absolute;
  right: 8px;
  top: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.6);
  color: #e6c987;
  pointer-events: none;
}
.ph {
  display: block;
  width: min(240px, 62vw);
  max-height: 320px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  overflow: hidden;
  background: var(--surface-3);
  cursor: zoom-in;
}
.ph img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.skel {
  display: grid;
  place-items: center;
  color: var(--faint);
  cursor: default;
}
.viewer {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.92);
  cursor: zoom-out;
}
.viewer img {
  max-width: 96vw;
  max-height: 90vh;
  object-fit: contain;
}
.vclose {
  position: absolute;
  top: 14px;
  right: 14px;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
}
.audio {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 200px;
}
.play {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border: 0;
  border-radius: 50%;
  background: var(--coral);
  color: var(--coral-ink);
}
.mine .play {
  background: #fff;
  color: #e0345a;
}
.track {
  flex: 1;
  height: 28px;
  display: flex;
  align-items: center;
  cursor: pointer;
}
.wave {
  display: flex;
  align-items: center;
  gap: 2px;
  width: 100%;
  height: 100%;
}
.wave i {
  flex: 1;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.35;
  transition: opacity 0.15s;
}
.wave i.on {
  opacity: 1;
}
.t {
  font-size: 12px;
  min-width: 32px;
  text-align: right;
}
</style>
