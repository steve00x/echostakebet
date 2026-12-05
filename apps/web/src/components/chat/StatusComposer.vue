<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue';
// Post a status: text on a coloured background, or a photo with a caption.
import { ref } from 'vue';
import BottomSheet from '@/components/BottomSheet.vue';
import { ApiError } from '@/api/client';
import { useUi } from '@/stores/ui';
import { STATUS_BGS, useStatus } from '@/stores/status';
import { blobToDataUrl, prepareVideo, shrinkPhoto } from '@/utils/chatMedia';
import { t } from '@/i18n';

const open = defineModel<boolean>('open', { default: false });
const status = useStatus();
const ui = useUi();
const mode = ref<'text' | 'photo'>('text');
// Who can see it; the last choice is remembered on this phone.
const AUD_KEY = 'es-status-audience';
const readAudience = (): 'contacts' | 'everyone' => {
  try {
    return localStorage.getItem(AUD_KEY) === 'everyone' ? 'everyone' : 'contacts';
  } catch {
    return 'contacts';
  }
};
const audience = ref<'contacts' | 'everyone'>(readAudience());
function setAudience(a: 'contacts' | 'everyone') {
  audience.value = a;
  try {
    localStorage.setItem(AUD_KEY, a);
  } catch {
    /* private mode */
  }
}
const text = ref('');
const bg = ref('emerald');
const photo = ref<{ data: string; width: number; height: number } | null>(null);
const video = ref<{ blob: Blob; url: string; width: number; height: number; durationMs: number } | null>(null);
const prep = ref<number | null>(null);
const caption = ref('');
const busy = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

async function pick(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!f) return;
  if (f.type.startsWith('video/')) {
    photo.value = null;
    prep.value = 0;
    try {
      const v = await prepareVideo(f, (k) => (prep.value = k));
      video.value = { ...v, url: URL.createObjectURL(v.blob) };
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      ui.toast(m === 'TOO_LONG' ? t('Videos can be up to 30 seconds') : m === 'TOO_BIG' ? t('That video is too big. Try a shorter one.') : t('That video could not be used. Try another one.'), 'error');
    } finally {
      prep.value = null;
    }
    return;
  }
  if (!f.type.startsWith('image/')) return ui.toast(t('Choose a photo or video'), 'error');
  try {
    video.value = null;
    photo.value = await shrinkPhoto(f);
  } catch {
    ui.toast(t('That photo could not be used. Try another one.'), 'error');
  }
}
async function postIt() {
  busy.value = true;
  try {
    if (mode.value === 'text') {
      if (!text.value.trim()) return;
      await status.postText(text.value.trim(), bg.value, audience.value);
    } else {
      if (video.value) await status.postVideo(await blobToDataUrl(video.value.blob), video.value.width, video.value.height, video.value.durationMs, caption.value.trim(), audience.value);
      else if (photo.value) await status.postPhoto(photo.value.data, photo.value.width, photo.value.height, caption.value.trim(), audience.value);
      else return;
    }
    ui.toast(t('Status posted. It disappears after 24 hours.'), 'success');
    text.value = '';
    caption.value = '';
    photo.value = null;
    video.value = null;
    open.value = false;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not post your status'), 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BottomSheet v-model:open="open" :title="$t('New status')">
    <div class="sc">
      <div class="seg">
        <button :class="{ on: mode === 'text' }" @click="mode = 'text'"><AppIcon name="edit" :size="16" class="ei" /> {{ $t('Text') }}</button>
        <button :class="{ on: mode === 'photo' }" @click="mode = 'photo'"><AppIcon name="camera" :size="16" class="ei" /> {{ $t('Photo / Video') }}</button>
      </div>
      <template v-if="mode === 'text'">
        <div class="preview" :style="{ background: STATUS_BGS[bg] }">
          <textarea v-model="text" maxlength="300" :placeholder="$t('Type a status')" :aria-label="$t('Status text')" />
        </div>
        <div class="bgs" role="radiogroup" :aria-label="$t('Background')">
          <button v-for="(css, k) in STATUS_BGS" :key="k" class="sw" :class="{ on: bg === k }" :style="{ background: css }" role="radio" :aria-checked="bg === k" :aria-label="k" @click="bg = String(k)" />
        </div>
      </template>
      <template v-else>
        <input ref="fileInput" type="file" accept="image/*,video/*" class="sr-only" @change="pick" />
        <div v-if="prep !== null" class="pickbox prep"><AppIcon name="video" :size="16" class="ei" /> {{ $t('Preparing video… {p}%', { p: Math.round(prep * 100) }) }}</div>
        <video v-else-if="video" :src="video.url" class="ph" controls playsinline @click.stop />
        <img v-else-if="photo" :src="photo.data" class="ph" alt="" @click="fileInput?.click()" />
        <button v-else class="pickbox" @click="fileInput?.click()"><AppIcon name="camera" :size="22" class="ei" /> {{ $t('Choose a photo or video') }}</button>
        <button v-if="video || photo" class="btn btn-ghost btn-sm" @click="fileInput?.click()">{{ $t('Choose another') }}</button>
        <input v-model="caption" class="input" maxlength="300" :placeholder="$t('Add a caption (optional)')" />
      </template>
      <div class="aud" role="radiogroup" :aria-label="$t('Who can see it')">
        <span class="small muted">{{ $t('Who can see it') }}</span>
        <div class="seg">
          <button role="radio" :aria-checked="audience === 'contacts'" :class="{ on: audience === 'contacts' }" @click="setAudience('contacts')"><AppIcon name="users" :size="15" class="ei" /> {{ $t('My contacts') }}</button>
          <button role="radio" :aria-checked="audience === 'everyone'" :class="{ on: audience === 'everyone' }" @click="setAudience('everyone')"><AppIcon name="globe" :size="15" class="ei" /> {{ $t('Everyone') }}</button>
        </div>
      </div>
      <p class="small muted">{{ audience === 'everyone' ? $t('Anyone on EchoStake chat can see it. Statuses are moderated and disappear after 24 hours.') : $t('Only people you chat with privately can see it. Statuses are moderated and disappear after 24 hours.') }}</p>
      <button class="btn btn-primary btn-block" :disabled="busy || prep !== null || (mode === 'text' ? !text.trim() : !photo && !video)" @click="postIt">{{ $t('Post status') }}</button>
    </div>
  </BottomSheet>
</template>

<style scoped>
.sc {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.seg {
  display: flex;
  gap: 6px;
}
.aud {
  display: grid;
  gap: 6px;
}
.seg button {
  flex: 1;
  min-height: 40px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--muted);
  font-weight: 800;
}
.seg button.on {
  background: var(--gold-grad);
  color: #15110a;
  border-color: transparent;
}
.preview {
  display: grid;
  place-items: center;
  aspect-ratio: 4 / 3;
  border-radius: 18px;
  padding: 16px;
}
.preview textarea {
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
  color: #fff;
  font-family: var(--display);
  font-size: 22px;
  font-weight: 700;
  text-align: center;
  resize: none;
  outline: none;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
}
.preview textarea::placeholder {
  color: rgba(255, 255, 255, 0.6);
}
.bgs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.sw {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 2px solid transparent;
}
.sw.on {
  border-color: #fff;
  box-shadow: 0 0 0 2px #d6b46a;
}
.pickbox {
  aspect-ratio: 4 / 3;
  border-radius: 18px;
  border: 2px dashed rgba(214, 180, 106, 0.5);
  background: rgba(214, 180, 106, 0.06);
  color: var(--text);
  font-weight: 800;
}
.prep {
  display: grid;
  place-items: center;
  font-weight: 800;
}
.ph {
  width: 100%;
  max-height: 320px;
  object-fit: contain;
  border-radius: 18px;
  background: #000;
}
</style>
