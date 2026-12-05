<script setup lang="ts">
// Post a status: text on a coloured background, or a photo with a caption.
import { ref } from 'vue';
import BottomSheet from '@/components/BottomSheet.vue';
import { ApiError } from '@/api/client';
import { useUi } from '@/stores/ui';
import { STATUS_BGS, useStatus } from '@/stores/status';
import { shrinkPhoto } from '@/utils/chatMedia';
import { t } from '@/i18n';

const open = defineModel<boolean>('open', { default: false });
const status = useStatus();
const ui = useUi();
const mode = ref<'text' | 'photo'>('text');
const text = ref('');
const bg = ref('emerald');
const photo = ref<{ data: string; width: number; height: number } | null>(null);
const caption = ref('');
const busy = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

async function pick(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!f) return;
  if (!f.type.startsWith('image/')) return ui.toast(t('Choose a photo'), 'error');
  try {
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
      await status.postText(text.value.trim(), bg.value);
    } else {
      if (!photo.value) return;
      await status.postPhoto(photo.value.data, photo.value.width, photo.value.height, caption.value.trim());
    }
    ui.toast(t('Status posted. It disappears after 24 hours.'), 'success');
    text.value = '';
    caption.value = '';
    photo.value = null;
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
        <button :class="{ on: mode === 'text' }" @click="mode = 'text'">✏️ {{ $t('Text') }}</button>
        <button :class="{ on: mode === 'photo' }" @click="mode = 'photo'">📷 {{ $t('Photo') }}</button>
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
        <input ref="fileInput" type="file" accept="image/*" class="sr-only" @change="pick" />
        <button v-if="!photo" class="pickbox" @click="fileInput?.click()">📷 {{ $t('Choose a photo') }}</button>
        <img v-else :src="photo.data" class="ph" alt="" @click="fileInput?.click()" />
        <input v-model="caption" class="input" maxlength="300" :placeholder="$t('Add a caption (optional)')" />
      </template>
      <p class="small muted">{{ $t('Only people you chat with privately can see it. Statuses are moderated and disappear after 24 hours.') }}</p>
      <button class="btn btn-primary btn-block" :disabled="busy || (mode === 'text' ? !text.trim() : !photo)" @click="postIt">{{ $t('Post status') }}</button>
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
.ph {
  width: 100%;
  max-height: 320px;
  object-fit: contain;
  border-radius: 18px;
  background: #000;
}
</style>
