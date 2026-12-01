<script setup lang="ts">
// Sound effects and music switches, shared by every game page. Starting a
// game page plays its music theme (when music is on) and stops it on leave.
import { onBeforeUnmount, onMounted } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { music, musicOn, sfx, soundOn, type Theme } from '@/utils/gameAudio';

const props = defineProps<{ theme: Theme }>();
onMounted(() => music.play(props.theme));
onBeforeUnmount(() => {
  music.stop(true);
  sfx.engineStop();
});
</script>

<template>
  <div class="toggles" role="group" :aria-label="$t('Sound')">
    <button class="btn btn-ghost btn-sm" type="button" :aria-pressed="soundOn" :title="soundOn ? $t('Sound effects on') : $t('Sound effects off')" @click="sfx.toggle()">
      <AppIcon :name="soundOn ? 'volume' : 'mute'" :size="16" /> <span class="lbl">{{ $t('Sound') }}</span>
    </button>
    <button class="btn btn-ghost btn-sm" type="button" :aria-pressed="musicOn" :title="musicOn ? $t('Music on') : $t('Music off')" @click="music.toggle()">
      <AppIcon name="music" :size="16" /> <span class="lbl">{{ $t('Music') }}</span>
    </button>
  </div>
</template>

<style scoped>
.toggles {
  display: flex;
  gap: 6px;
}
.btn[aria-pressed='true'] {
  color: var(--coral);
  border-color: color-mix(in srgb, var(--coral) 45%, var(--border));
  background: var(--coral-soft);
}
.btn[aria-pressed='false'] :deep(svg) {
  opacity: 0.6;
}
@media (max-width: 420px) {
  .lbl {
    display: none;
  }
}
</style>
