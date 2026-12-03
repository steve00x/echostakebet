<script setup lang="ts">
// Choose a profile picture: one of the built-in avatars (what other players
// see, e.g. in the Crash bet list) and, optionally, your own photo, which only
// you see on your account and in the menus.
import { ref } from 'vue';
import BottomSheet from './BottomSheet.vue';
import AppIcon from './AppIcon.vue';
import PlayerAvatar from './ui/PlayerAvatar.vue';
import { ApiError, del, put } from '@/api/client';
import type { User } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { AVATAR_KEYS, PHOTO_MAX_BYTES } from '@shared/avatars';
import { t } from '@/i18n';

const open = defineModel<boolean>('open', { required: true });
const auth = useAuth();
const ui = useUi();
const busy = ref<string | null>(null);
const fileEl = ref<HTMLInputElement | null>(null);

async function choose(key: string) {
  if (busy.value || key === auth.user?.avatar) return;
  busy.value = key;
  try {
    auth.setUser((await put<{ user: User }>('/me/avatar', { avatar: key })).user);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save your avatar'), 'error');
  } finally {
    busy.value = null;
  }
}

/** Crops the photo to a centred square and shrinks it to 320 px JPEG before upload. */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 320 });
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 320, 320);
  bitmap.close();
  for (const q of [0.85, 0.7, 0.55]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if ((url.length - 23) * 0.75 < PHOTO_MAX_BYTES) return url;
  }
  throw new Error(t('That photo is too big. Try another one.'));
}

async function upload(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  if (!/^image\//.test(file.type)) return ui.toast(t('Use a JPG, PNG or WebP photo'), 'error');
  busy.value = 'photo';
  try {
    const data = await shrink(file);
    auth.setUser((await put<{ user: User }>('/me/photo', { data })).user);
    ui.toast(t('Photo saved. Only you can see it.'), 'success');
  } catch (err) {
    ui.toast(err instanceof Error ? err.message : t('Could not save your photo'), 'error');
  } finally {
    busy.value = null;
  }
}

async function removePhoto() {
  busy.value = 'photo';
  try {
    auth.setUser((await del<{ user: User }>('/me/photo')).user);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not remove your photo'), 'error');
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <BottomSheet v-model:open="open" :title="$t('Profile picture')">
    <div v-if="auth.user" class="pp">
      <div class="now">
        <PlayerAvatar :avatar="auth.user.avatar" :photo="auth.photo" :size="88" ring />
        <PlayerAvatar v-if="auth.photo" :avatar="auth.user.avatar" :size="52" class="public" />
        <p class="small muted">
          {{ auth.photo ? $t('Your photo is private: only you see it. Other players see your avatar.') : $t('Other players see this avatar, for example in the Crash bet list.') }}
        </p>
      </div>

      <h3>{{ $t('Choose an avatar') }}</h3>
      <div class="grid" role="radiogroup" :aria-label="$t('Avatars')">
        <button
          v-for="(k, i) in AVATAR_KEYS"
          :key="k"
          type="button"
          class="opt"
          :class="{ on: auth.user.avatar === k }"
          role="radio"
          :aria-checked="auth.user.avatar === k"
          :aria-label="$t('Avatar {n}', { n: i + 1 })"
          :disabled="!!busy"
          @click="choose(k)"
        >
          <PlayerAvatar :avatar="k" :size="56" />
          <AppIcon v-if="auth.user.avatar === k" name="check" :size="14" class="tick" />
        </button>
      </div>

      <h3>{{ $t('Your own photo') }}</h3>
      <div class="photo-row">
        <input ref="fileEl" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" @change="upload" />
        <button type="button" class="btn btn-ghost btn-sm" :aria-busy="busy === 'photo'" :disabled="!!busy" @click="fileEl?.click()">
          <AppIcon name="plus" :size="16" /> {{ auth.photo ? $t('Change photo') : $t('Upload a photo') }}
        </button>
        <button v-if="auth.photo" type="button" class="btn btn-ghost btn-sm danger" :disabled="!!busy" @click="removePhoto"><AppIcon name="trash" :size="16" /> {{ $t('Remove') }}</button>
      </div>
      <p class="small muted">{{ $t('Only you see your photo. We crop it to a square and make it small before it leaves your phone.') }}</p>
    </div>
  </BottomSheet>
</template>

<style scoped>
.pp {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 16px 18px;
}
.now {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
  padding-top: 6px;
}
.now .public {
  position: absolute;
  top: 54px;
  left: calc(50% + 22px);
  box-shadow: 0 0 0 3px var(--surface);
}
.now p {
  margin: 0;
  max-width: 300px;
}
h3 {
  margin: 6px 0 0;
  font-size: var(--fs-sm);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
  gap: 10px;
}
.opt {
  position: relative;
  display: grid;
  place-items: center;
  padding: 4px;
  border: 2px solid transparent;
  border-radius: 50%;
  background: none;
  transition: transform 0.15s var(--ease), border-color 0.15s;
}
.opt:hover:not(:disabled) {
  transform: scale(1.06);
}
.opt.on {
  border-color: var(--coral);
}
.tick {
  position: absolute;
  right: 0;
  bottom: 0;
  padding: 3px;
  box-sizing: content-box;
  border-radius: 50%;
  background: var(--coral);
  color: var(--coral-ink);
}
.photo-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.danger {
  color: var(--danger);
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
</style>
