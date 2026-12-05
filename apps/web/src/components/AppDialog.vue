<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { dialog } from '@/utils/dialog';

const text = ref('');
const input = ref<HTMLTextAreaElement | null>(null);
const okBtn = ref<HTMLButtonElement | null>(null);

watch(dialog, async (d) => {
  if (!d) return;
  text.value = d.value;
  await nextTick();
  if (d.kind === 'prompt') {
    input.value?.focus();
    input.value?.select();
  } else okBtn.value?.focus();
});

function ok() {
  const d = dialog.value;
  if (d) d.resolve(d.kind === 'confirm' ? true : text.value);
}
function cancel() {
  const d = dialog.value;
  if (d) d.resolve(d.kind === 'confirm' ? false : null);
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') cancel();
  else if (e.key === 'Enter' && !e.shiftKey && dialog.value?.kind === 'prompt') {
    e.preventDefault();
    ok();
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="dialog" class="dlg-back" @click.self="cancel" @keydown="onKey">
      <div class="dlg card" role="alertdialog" aria-modal="true" aria-labelledby="dlg-msg">
        <p id="dlg-msg" class="msg">{{ dialog.message }}</p>
        <textarea v-if="dialog.kind === 'prompt'" ref="input" v-model="text" class="input" rows="2" />
        <div class="row">
          <button type="button" class="btn btn-ghost" @click="cancel">{{ $t('Cancel') }}</button>
          <button ref="okBtn" type="button" class="btn btn-primary" @click="ok">{{ $t('OK') }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.dlg-back {
  position: fixed;
  inset: 0;
  z-index: 9000;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(3px);
}
.dlg {
  width: min(400px, 100%);
  padding: 20px;
  border: 1px solid var(--hairline);
  background: var(--surface);
  box-shadow: var(--shadow);
  animation: pop 0.14s ease-out;
}
.msg {
  margin: 0 0 16px;
  color: var(--text);
  line-height: 1.5;
  white-space: pre-line;
}
textarea {
  width: 100%;
  margin-bottom: 16px;
  resize: vertical;
}
.row {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
@keyframes pop {
  from {
    transform: scale(0.96);
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dlg {
    animation: none;
  }
}
</style>
