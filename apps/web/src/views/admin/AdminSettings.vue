<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, get, put } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';

interface Settings {
  bettingEnabled: boolean; crashEnabled: boolean; registrationsEnabled: boolean;
  minStakeKes: number; maxStakeKes: number; maxPayoutKes: number; exciseRate: number; whtRate: number;
  announcement: string; announcementLevel: 'info' | 'warning';
  oddsMargin: number; derivedExtraMargin: number; feedDailyBudget: number; feedInPlay: boolean;
}

const ui = useUi();
const { data, loading } = useAsync(() => get<{ settings: Settings }>('/admin/settings'));
const form = reactive<Partial<Settings>>({});
const saving = ref(false);

watch(data, (d) => d && Object.assign(form, d.settings), { immediate: true });

const dirty = computed(() => !!data.value && (Object.keys(form) as (keyof Settings)[]).some((k) => form[k] !== data.value!.settings[k]));
const invalid = computed(() => (form.minStakeKes ?? 0) > (form.maxStakeKes ?? 0));

const TOGGLES = [
  { key: 'bettingEnabled', label: 'Sports betting', hint: 'Turn off to pause all new bets (cash outs and settlement continue).' },
  { key: 'crashEnabled', label: 'Crash game', hint: 'Turn off to stop new crash bets.' },
  { key: 'registrationsEnabled', label: 'New registrations', hint: 'Turn off to temporarily close sign-ups.' },
] as const;

async function save() {
  if (!data.value) return;
  const patch = Object.fromEntries((Object.keys(form) as (keyof Settings)[]).filter((k) => form[k] !== data.value!.settings[k]).map((k) => [k, form[k]]));
  saving.value = true;
  try {
    const r = await put<{ settings: Settings }>('/admin/settings', patch);
    data.value = r;
    ui.toast('Settings saved', 'success');
    ui.loadConfig();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed to save', 'error');
  } finally {
    saving.value = false;
  }
}

function reset() {
  if (data.value) Object.assign(form, data.value.settings);
}
</script>

<template>
  <SkeletonBlock v-if="loading" :rows="6" :height="48" />
  <form v-else class="st" @submit.prevent="save">
    <section class="card card-pad">
      <h2><AppIcon name="settings" :size="18" /> Features</h2>
      <label v-for="t in TOGGLES" :key="t.key" class="tg">
        <span><strong>{{ t.label }}</strong><span class="muted small">{{ t.hint }}</span></span>
        <span class="switch"><input v-model="form[t.key]" type="checkbox" :aria-label="t.label" /><span /></span>
      </label>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="ticket" :size="18" /> Betting limits &amp; tax</h2>
      <div class="grid">
        <div class="field"><label for="s-min">Minimum stake (KES)</label><input id="s-min" v-model.number="form.minStakeKes" class="input" type="number" min="1" :aria-invalid="invalid" /></div>
        <div class="field"><label for="s-max">Maximum stake (KES)</label><input id="s-max" v-model.number="form.maxStakeKes" class="input" type="number" min="10" :aria-invalid="invalid" /></div>
        <div class="field"><label for="s-pay">Maximum payout (KES)</label><input id="s-pay" v-model.number="form.maxPayoutKes" class="input" type="number" min="1000" /></div>
        <div class="field"><label for="s-ex">Excise duty (0–0.5)</label><input id="s-ex" v-model.number="form.exciseRate" class="input" type="number" step="0.005" min="0" max="0.5" /></div>
        <div class="field"><label for="s-wht">Withholding tax (0–0.5)</label><input id="s-wht" v-model.number="form.whtRate" class="input" type="number" step="0.005" min="0" max="0.5" /></div>
      </div>
      <p v-if="invalid" class="field-error">Minimum stake cannot exceed maximum stake.</p>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="trend" :size="18" /> Real-data feed</h2>
      <p class="muted small">Applies when the server runs with DATA_SOURCE=oddsapi.</p>
      <div class="grid">
        <div class="field"><label for="s-margin">Odds margin (0–0.25)</label><input id="s-margin" v-model.number="form.oddsMargin" class="input" type="number" step="0.005" min="0" max="0.25" /></div>
        <div class="field"><label for="s-dmargin">Extra margin on derived markets</label><input id="s-dmargin" v-model.number="form.derivedExtraMargin" class="input" type="number" step="0.005" min="0" max="0.25" /></div>
        <div class="field"><label for="s-budget">Daily credit budget</label><input id="s-budget" v-model.number="form.feedDailyBudget" class="input" type="number" min="0" step="10" /></div>
      </div>
      <label class="tg">
        <span><strong>In-play betting on real matches</strong><span class="muted small">Keeps markets open during play and refreshes odds every 10 minutes per league (much higher credit use). Off: markets close at kick-off.</span></span>
        <span class="switch"><input v-model="form.feedInPlay" type="checkbox" aria-label="In-play betting on real matches" /><span /></span>
      </label>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="megaphone" :size="18" /> Site announcement</h2>
      <div class="field">
        <label for="s-ann">Banner text (leave empty to hide) · {{ form.announcement?.length ?? 0 }}/240</label>
        <input id="s-ann" v-model="form.announcement" class="input" maxlength="240" placeholder="e.g. Scheduled maintenance tonight at 23:00 EAT" />
      </div>
      <div class="field">
        <label for="s-lvl">Style</label>
        <select id="s-lvl" v-model="form.announcementLevel" class="input"><option value="info">Information</option><option value="warning">Warning</option></select>
      </div>
    </section>

    <div class="actions">
      <span v-if="dirty" class="muted small">You have unsaved changes</span>
      <button type="button" class="btn btn-ghost btn-sm" :disabled="!dirty || saving" @click="reset">Discard</button>
      <button class="btn btn-primary btn-sm" :disabled="!dirty || invalid || saving">{{ saving ? 'Saving…' : 'Save settings' }}</button>
    </div>
  </form>
</template>

<style scoped>
.st {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 900px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-md);
  margin-bottom: 12px;
}
.tg {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
  cursor: pointer;
}
.tg strong {
  display: block;
}
.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.actions {
  position: sticky;
  bottom: 12px;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  padding: 12px;
  border-radius: var(--r-lg);
  background: color-mix(in srgb, var(--surface) 90%, transparent);
  backdrop-filter: blur(10px);
  border: 1px solid var(--border);
}
.actions .muted {
  margin-right: auto;
}
@media (max-width: 700px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
