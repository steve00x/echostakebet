<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BottomSheet from '@/components/BottomSheet.vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get } from '@/api/client';
import { canVerify, verifySeed, type Verification } from '@/utils/crashVerify';
import { formatKES } from '@/utils/format';
import type { RoundInfo } from './types';

const props = defineProps<{ roundId: number | null; currentHash?: string }>();
const open = defineModel<boolean>('open', { required: true });

const round = ref<RoundInfo | null>(null);
const seed = ref('');
const result = ref<Verification | null>(null);
const error = ref('');
const loading = ref(false);
const supported = canVerify();

async function verify() {
  result.value = null;
  error.value = '';
  const s = seed.value.trim();
  if (!s) return;
  if (!supported) {
    error.value = 'Your browser cannot run the check here (it needs a secure https connection).';
    return;
  }
  result.value = await verifySeed(s, round.value?.houseEdge);
}

watch(
  () => [open.value, props.roundId] as const,
  async ([o, id]) => {
    if (!o) return;
    round.value = null;
    result.value = null;
    error.value = '';
    seed.value = '';
    if (id == null) return;
    loading.value = true;
    try {
      round.value = (await get<{ round: RoundInfo }>(`/crash/rounds/${id}`)).round;
      if (round.value.serverSeed) {
        seed.value = round.value.serverSeed;
        await verify();
      }
    } catch (e) {
      error.value = e instanceof ApiError ? e.message : 'Could not load the round';
    } finally {
      loading.value = false;
    }
  },
  { immediate: true },
);

const edgePct = computed(() => Math.round((round.value?.houseEdge ?? 0.03) * 1000) / 10);
const keep = computed(() => Math.round((100 - edgePct.value) * 100) / 100);
const short = (h: string) => `${h.slice(0, 16)}…${h.slice(-8)}`;
</script>

<template>
  <BottomSheet v-model:open="open" :title="roundId != null ? `Round #${roundId} · fairness check` : 'Fairness check'">
    <div class="fair">
      <p class="small muted">
        Before betting opens, we publish the SHA-256 hash of a secret seed. When the round ends the seed is revealed. Anyone can recompute both the hash and the crash
        point from it, so the result cannot be changed after bets are placed. This check runs in your browser, not on our server.
      </p>

      <div v-if="loading" class="skeleton" style="height: 120px; border-radius: var(--r)" aria-label="Loading round" />
      <template v-else-if="round">
        <dl class="facts small">
          <div><dt>Crash point</dt><dd class="num">{{ round.crashPoint != null ? `${round.crashPoint.toFixed(2)}x` : 'In progress' }}</dd></div>
          <div><dt>Bets</dt><dd class="num">{{ round.bets }} · {{ formatKES(round.staked) }}</dd></div>
          <div><dt>Paid out</dt><dd class="num">{{ formatKES(round.paid) }}</dd></div>
        </dl>
        <div class="field">
          <label>Published hash (before the round)</label>
          <code class="mono">{{ round.seedHash }}</code>
        </div>
        <p v-if="!round.serverSeed" class="alert small">The seed is revealed when this round ends.</p>
      </template>
      <div v-else-if="currentHash" class="field">
        <label>Hash of the next round</label>
        <code class="mono">{{ currentHash }}</code>
      </div>

      <form class="field" @submit.prevent="verify">
        <label for="fair-seed">Server seed</label>
        <div class="seed-row">
          <input id="fair-seed" v-model="seed" class="input mono" placeholder="Paste a revealed seed to check it" autocomplete="off" spellcheck="false" />
          <button class="btn btn-sm" :disabled="!seed.trim()">Check</button>
        </div>
      </form>

      <p v-if="error" class="alert alert-error small">{{ error }}</p>
      <div v-if="result" class="out">
        <div class="line">
          <span>SHA-256(seed)</span>
          <code class="mono">{{ short(result.hash) }}</code>
          <span v-if="round" class="ok" :class="{ bad: result.hash !== round.seedHash }">
            <AppIcon :name="result.hash === round.seedHash ? 'check' : 'close'" :size="14" />
            {{ result.hash === round.seedHash ? 'Matches published hash' : 'Does not match' }}
          </span>
        </div>
        <div class="line">
          <span>HMAC-SHA256(seed, "echostake-crash")</span>
          <code class="mono">{{ short(result.hmac) }}</code>
        </div>
        <div class="line">
          <span>Crash point</span>
          <strong class="num">{{ result.crashPoint.toFixed(2) }}x</strong>
          <span v-if="round?.crashPoint != null" class="ok" :class="{ bad: result.crashPoint !== round.crashPoint }">
            <AppIcon :name="result.crashPoint === round.crashPoint ? 'check' : 'close'" :size="14" />
            {{ result.crashPoint === round.crashPoint ? 'Matches the round' : 'Does not match' }}
          </span>
        </div>
      </div>
      <details class="small muted">
        <summary>The formula</summary>
        <p>
          Take the first 13 hex digits of the HMAC as a number and divide by 2<sup>52</sup> to get <code>r</code> in [0, 1). The crash point is
          <code>floor({{ keep }} / (1 − r)) / 100</code>, at least 1.00x and at most 1000x. The {{ edgePct }}% is this round's house edge.
          <template v-if="round?.cappedAt"> This round reached its payout limit, so every bet still flying cashed out at {{ round.cappedAt.toFixed(2) }}x.</template>
        </p>
      </details>
    </div>
  </BottomSheet>
</template>

<style scoped>
.fair {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0 16px 16px;
  min-width: 0;
}
.fair > * {
  min-width: 0;
}
.facts {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin: 0;
}
.facts div {
  background: var(--surface-2);
  border-radius: var(--r);
  padding: 8px 10px;
}
dt {
  color: var(--muted);
}
dd {
  margin: 2px 0 0;
  font-weight: 800;
}
.mono {
  font-family: ui-monospace, monospace;
  font-size: 11px;
  word-break: break-all;
}
code.mono {
  display: block;
  padding: 8px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
}
.seed-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 6px;
}
.out {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: var(--r);
  border: 1px solid var(--border);
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  font-size: var(--fs-sm);
}
.line > span:first-child {
  color: var(--muted);
  flex-basis: 100%;
}
.line code.mono {
  display: inline;
  padding: 2px 6px;
}
.ok {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--success);
  font-weight: 700;
}
.ok.bad {
  color: var(--danger);
}
@media (max-width: 520px) {
  .facts {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
