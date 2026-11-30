<script setup lang="ts">
import { LANGS, lang, setLang } from '@/i18n';

withDefaults(defineProps<{ full?: boolean }>(), { full: false });
</script>

<template>
  <div class="lang" role="group" aria-label="Language / Lugha">
    <button
      v-for="l in LANGS"
      :key="l.code"
      type="button"
      :class="{ on: lang === l.code }"
      :aria-pressed="lang === l.code"
      :lang="l.code"
      :title="l.label"
      @click="setLang(l.code)"
    >
      {{ full ? l.label : l.short }}
    </button>
  </div>
</template>

<style scoped>
.lang {
  display: inline-flex;
  padding: 3px;
  border-radius: var(--pill);
  background: var(--surface-2);
  border: 1px solid var(--border);
}
button {
  border: 0;
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.04em;
  padding: 5px 10px;
  border-radius: var(--pill);
  cursor: pointer;
}
button.on {
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}
</style>
