<script setup lang="ts">
// Practice: free play on your phone. No opponent, nothing at stake. Long aiming
// lines (optional), and shot statistics saved to your profile.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import PoolTable from '@/components/pool/PoolTable.vue';
import { post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { usePool } from '@/stores/pool';
import { canPlace, HEAD_STRING_X, rack, simulate, type Ball, type Shot } from '@shared/pool';
import { sfx } from '@/utils/gameAudio';
import { t } from '@/i18n';
import { useGameFullscreen } from '@/pool/fullscreen';
import { goBack } from '@/pool/goBack';
import { useRouter } from 'vue-router';

const router = useRouter();

const fs = useGameFullscreen();

const auth = useAuth();
const pool = usePool();
const balls = ref<Ball[]>(rack());
const ballInHand = ref(true);
const kitchen = ref(true);
const assist = ref(true);
const animating = ref(false);
const table = ref<InstanceType<typeof PoolTable> | null>(null);
const stats = ref({ shots: 0, pots: 0, run: 0, best: 0 });
const saved = ref({ shots: 0, pots: 0 });
const note = ref<string | null>(null);
let noteTimer: ReturnType<typeof setTimeout> | undefined;
const flash = (s: string) => {
  note.value = s;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => (note.value = null), 1600);
};

const look = computed(() => ({ cloth: pool.profile?.equipped.cloth ?? 'cloth-emerald', cue: pool.profile?.equipped.cue ?? 'cue-maple', balls: pool.profile?.equipped.balls ?? 'balls-classic' }));
const accuracy = computed(() => (stats.value.shots ? Math.round((stats.value.pots / stats.value.shots) * 100) : 0));
const left = computed(() => balls.value.filter((b) => b.on && b.n !== 0).length);

onMounted(() => {
  if (auth.loggedIn && !pool.profile) void pool.loadMe().catch(() => undefined);
});

async function onShoot(shot: Shot) {
  if (animating.value) return;
  animating.value = true;
  const before = balls.value;
  const r = simulate(before, shot);
  await table.value?.play(before, shot);
  const potted = r.pots.filter((p) => p.n !== 0).length;
  const scratch = r.pots.some((p) => p.n === 0);
  stats.value.shots++;
  stats.value.pots += potted;
  if (potted && !scratch) {
    stats.value.run += potted;
    stats.value.best = Math.max(stats.value.best, stats.value.run);
    flash(potted > 1 ? t('{n} balls!', { n: potted }) : t('Potted!'));
  } else {
    stats.value.run = 0;
    if (!potted && r.firstHit === null) flash(t('Missed everything'));
  }
  let next = r.balls.map((b) => ({ n: b.n, x: b.x, y: b.y, on: b.on }));
  ballInHand.value = false;
  kitchen.value = false;
  if (scratch) {
    // Cue ball back on the table: ball in hand behind the line.
    const spot = [{ x: HEAD_STRING_X, y: 0 }, { x: HEAD_STRING_X - 0.1, y: 0.2 }, { x: HEAD_STRING_X - 0.1, y: -0.2 }].find((p) => canPlace(next, p, true)) ?? { x: HEAD_STRING_X, y: 0 };
    next = next.map((b) => (b.n === 0 ? { ...b, ...spot, on: true } : b));
    ballInHand.value = true;
    kitchen.value = true;
    flash(t('Scratch: ball in hand'));
  }
  balls.value = next;
  animating.value = false;
  if (!next.some((b) => b.on && b.n !== 0)) {
    sfx.bigWin();
    flash(t('Table cleared! Racking again'));
    setTimeout(rerack, 1400);
  }
}
function rerack() {
  balls.value = rack();
  ballInHand.value = true;
  kitchen.value = true;
}

// Practice totals go to your profile (for statistics and a little XP) when you leave.
async function save() {
  const shots = stats.value.shots - saved.value.shots;
  const pots = stats.value.pots - saved.value.pots;
  if (!auth.loggedIn || shots <= 0) return;
  saved.value = { shots: stats.value.shots, pots: stats.value.pots };
  try {
    await post('/pool/practice', { shots, pots });
  } catch {
    /* not important */
  }
}
const autosave = setInterval(save, 60_000);
onBeforeUnmount(() => {
  clearInterval(autosave);
  void save();
});
</script>

<template>
  <div class="practice">
    <header class="ph">
      <button type="button" class="back" :aria-label="$t('Back')" :title="$t('Back')" @click="goBack(router)"><AppIcon name="chevron-left" :size="20" /></button>
      <div class="ttl"><strong>{{ $t('Practice Mode') }}</strong><span class="small">{{ $t('Free play · nothing at stake') }}</span></div>
      <label class="assist small"><input v-model="assist" type="checkbox" /> {{ $t('Aiming help') }}</label>
      <button class="rr small" @click="rerack">{{ $t('Re-rack') }}</button>
      <button v-if="fs.supported" class="rr fsb" :aria-label="fs.active.value ? $t('Exit full screen') : $t('Full screen')" :title="fs.active.value ? $t('Exit full screen') : $t('Full screen')" @click="fs.toggle()"><AppIcon :name="fs.active.value ? 'shrink' : 'expand'" :size="18" /></button>
    </header>
    <div class="statrow">
      <span><b class="num">{{ stats.shots }}</b>{{ $t('Shots') }}</span>
      <span><b class="num">{{ stats.pots }}</b>{{ $t('Potted') }}</span>
      <span><b class="num">{{ accuracy }}%</b>{{ $t('Accuracy') }}</span>
      <span><b class="num">{{ stats.run }}</b>{{ $t('Run') }}</span>
      <span><b class="num">{{ stats.best }}</b>{{ $t('Best run') }}</span>
      <span><b class="num">{{ left }}</b>{{ $t('Left') }}</span>
    </div>
    <div class="tw">
      <PoolTable ref="table" :balls="balls" :look="look" :can-shoot="!animating" :ball-in-hand="ballInHand" :kitchen="kitchen" :long-guide="assist" @shoot="onShoot" />
      <transition name="nt"><div v-if="note" class="note">{{ note }}</div></transition>
    </div>
    <p v-if="!auth.loggedIn" class="small hint">{{ $t('Log in to save your practice statistics and earn XP.') }}</p>
  </div>
</template>

<style scoped>
.practice {
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* The game covers the whole screen (app bars included). */
  position: fixed;
  inset: 0;
  z-index: 50;
  height: 100dvh;
  padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  background: radial-gradient(90% 60% at 50% 40%, rgba(7, 91, 60, 0.45), transparent 70%), #0b0f0d;
  color: #f5f1e7;
}
@media (max-width: 1022px) {
  .practice {
    gap: 6px;
  }
}
.ph {
  display: flex;
  align-items: center;
  gap: 10px;
}
.back {
  border: 0;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: rgba(245, 241, 231, 0.06);
  color: #f5f1e7;
}
.ttl {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.ttl .small {
  color: rgba(245, 241, 231, 0.6);
}
.assist {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #39dda0;
  font-weight: 700;
}
.rr {
  min-height: 38px;
  padding: 0 12px;
  border-radius: 12px;
  border: 1px solid rgba(214, 180, 106, 0.4);
  background: rgba(214, 180, 106, 0.1);
  color: #d6b46a;
  font-weight: 800;
}
.fsb {
  display: grid;
  place-items: center;
  width: 40px;
  padding: 0;
}
.statrow {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 6px;
}
.statrow span {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 6px 4px;
  border-radius: 12px;
  background: rgba(16, 20, 18, 0.8);
  border: 1px solid rgba(245, 241, 231, 0.07);
  font-size: 11px;
  color: rgba(245, 241, 231, 0.6);
}
.statrow b {
  font-size: 17px;
  color: #d6b46a;
}
.tw {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}
.note {
  position: absolute;
  top: 36%;
  left: 50%;
  transform: translate(-50%, -50%);
  padding: 8px 18px;
  border-radius: 14px;
  background: rgba(16, 20, 18, 0.88);
  border: 1px solid rgba(57, 221, 160, 0.5);
  color: #39dda0;
  font-weight: 900;
  pointer-events: none;
}
.nt-enter-active,
.nt-leave-active {
  transition: opacity 0.2s, transform 0.2s;
}
.nt-enter-from,
.nt-leave-to {
  opacity: 0;
  transform: translate(-50%, -40%);
}
.hint {
  margin: 0;
  text-align: center;
  color: rgba(245, 241, 231, 0.55);
}
@media (max-width: 520px) {
  .statrow {
    grid-template-columns: repeat(3, 1fr);
  }
}
</style>
