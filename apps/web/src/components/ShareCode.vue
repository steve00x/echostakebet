<script setup lang="ts">
// A bet's share code: tap to get it, then copy it or send it (WhatsApp, SMS…).
// Whoever opens it gets the same selections in their own betslip; never the stake.
import { ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

const props = defineProps<{
  /** Makes (or fetches) the code. */
  load: () => Promise<string>;
  /** Already known code, if any. */
  code?: string | null;
  compact?: boolean;
}>();
const ui = useUi();
const code = ref<string | null>(props.code ?? null);
const busy = ref(false);

const link = (c: string) => `${location.origin}/share/${c}`;
const message = (c: string) => t('Bet with me on EchoStake! Use code {code} or open {link}', { code: c, link: link(c) });

async function ensure(): Promise<string | null> {
  if (code.value) return code.value;
  busy.value = true;
  try {
    code.value = await props.load();
    return code.value;
  } catch {
    ui.toast(t('Could not create a share code'), 'error');
    return null;
  } finally {
    busy.value = false;
  }
}
async function copy() {
  const c = await ensure();
  if (!c) return;
  try {
    await navigator.clipboard.writeText(c);
    ui.toast(t('Code {code} copied', { code: c }), 'success');
  } catch {
    /* the code is on screen */
  }
}
async function send() {
  const c = await ensure();
  if (!c) return;
  if (navigator.share) {
    await navigator.share({ title: t('My EchoStake bet'), text: message(c), url: link(c) }).catch(() => undefined);
  } else {
    try {
      await navigator.clipboard.writeText(message(c));
      ui.toast(t('Message with the code copied: paste it in WhatsApp or SMS'), 'success');
    } catch {
      /* shown on screen */
    }
  }
}
</script>

<template>
  <div class="share" :class="{ compact }">
    <template v-if="code">
      <span class="lbl small muted">{{ $t('Share code') }}</span>
      <strong class="num code">{{ code }}</strong>
      <button class="btn btn-ghost btn-sm" type="button" @click="copy"><AppIcon name="copy" :size="14" /> {{ $t('Copy') }}</button>
      <button class="btn btn-primary btn-sm" type="button" @click="send"><AppIcon name="share" :size="14" /> {{ $t('Share') }}</button>
    </template>
    <button v-else class="btn btn-ghost btn-sm" type="button" :disabled="busy" :aria-busy="busy" @click="ensure"><AppIcon name="share" :size="14" /> {{ $t('Get share code') }}</button>
  </div>
</template>

<style scoped>
.share {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px dashed var(--border);
}
.share.compact {
  padding: 0;
  border: 0;
}
.code {
  font-size: var(--fs-lg);
  letter-spacing: 0.12em;
}
.lbl {
  flex-basis: 100%;
}
.compact .lbl {
  display: none;
}
</style>
