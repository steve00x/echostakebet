<script setup lang="ts">
// The playable table: the 3D scene, aiming (drag on the table, fine-tune with
// the arrows), power, spin, Shoot, and placing the cue ball when you have ball
// in hand. It never decides a shot's result: `play()` replays a shot the parent
// got from the server (or from practice) with sounds and vibration.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { PoolScene, type Look } from '@/pool/scene';
import { canPlace, predictAim, simulate, type Ball, type Shot, type Vec } from '@shared/pool';
import { sfx } from '@/utils/gameAudio';
import { load, save } from '@/utils/storage';

const props = withDefaults(
  defineProps<{
    balls: Ball[];
    look: Look;
    /** It's your turn and nothing is moving. */
    canShoot: boolean;
    ballInHand?: boolean;
    kitchen?: boolean;
    /** Longer aiming lines (practice / easy help). */
    longGuide?: boolean;
    showcase?: boolean;
  }>(),
  { ballInHand: false, kitchen: false, longGuide: false, showcase: false },
);
const emit = defineEmits<{ shoot: [Shot] }>();

const canvas = ref<HTMLCanvasElement | null>(null);
const wrap = ref<HTMLElement | null>(null);
let scene: PoolScene | null = null;
const aim = ref<Vec>({ x: 1, y: 0 });
const power = ref(0.55);
const spin = ref(0);
const placed = ref<Vec | null>(null);
const moving = ref(false);
const haptics = ref<boolean>(load<boolean>('es.pool.haptics', true));
watch(haptics, (v) => save('es.pool.haptics', v));
const buzz = (ms: number) => haptics.value && navigator.vibrate?.(ms);

const cueBall = computed(() => {
  if (placed.value) return placed.value;
  const c = props.balls.find((b) => b.n === 0);
  return c ? { x: c.x, y: c.y } : { x: -0.56, y: 0 };
});

function refreshAim() {
  if (!scene) return;
  if (!props.canShoot || moving.value || props.showcase) {
    scene.setAim(null, 0, null);
    return;
  }
  const others = props.balls.map((b) => (b.n === 0 ? { ...b, ...cueBall.value, on: true } : b));
  const hit = predictAim(others, cueBall.value, aim.value);
  scene.setAim(aim.value, power.value, hit, { guideLength: props.longGuide ? 0.9 : 0.3 });
  scene.setBallInHand(!!props.ballInHand, !!props.kitchen);
}

onMounted(() => {
  scene = new PoolScene(canvas.value!, props.look, props.showcase ? 'showcase' : 'play');
  scene.setBalls(props.balls);
  refreshAim();
  const ro = new ResizeObserver(() => scene?.resize());
  ro.observe(wrap.value!);
  onBeforeUnmount(() => ro.disconnect());
  document.addEventListener('visibilitychange', onVisible);
});
const onVisible = () => {
  scene?.setRunning(document.visibilityState === 'visible');
  if (document.visibilityState !== 'visible') scene?.finishNow();
};
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisible);
  scene?.dispose();
  scene = null;
});

// A new table from outside (start of turn, server state): show it as it is.
watch(
  () => props.balls,
  (b) => {
    if (moving.value) return;
    placed.value = null;
    scene?.setBalls(b);
    refreshAim();
  },
  { deep: true },
);
watch(() => [props.canShoot, props.ballInHand, props.kitchen, props.longGuide], refreshAim);
watch([aim, power], refreshAim, { deep: true });
watch(() => props.look, (l) => {
  scene?.setLook(l);
  scene?.setBalls(props.balls);
  refreshAim();
}, { deep: true });

// ---------- input ----------
let dragging: 'aim' | 'ball' | null = null;
function onDown(e: PointerEvent) {
  if (!props.canShoot || moving.value || !scene) return;
  const p = scene.toTable(e.clientX, e.clientY);
  if (!p) return;
  (e.target as Element).setPointerCapture?.(e.pointerId);
  const c = cueBall.value;
  const near = (p.x - c.x) ** 2 + (p.y - c.y) ** 2 < 0.07 * 0.07;
  dragging = props.ballInHand && near ? 'ball' : 'aim';
  onMove(e);
}
function onMove(e: PointerEvent) {
  if (!dragging || !scene) return;
  const p = scene.toTable(e.clientX, e.clientY);
  if (!p) return;
  if (dragging === 'ball') {
    if (canPlace(props.balls, p, !!props.kitchen)) {
      placed.value = p;
      scene.moveCueBall(p);
      refreshAim();
    }
    return;
  }
  const c = cueBall.value;
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  if (dx * dx + dy * dy > 1e-5) aim.value = { x: dx, y: dy };
}
function onUp() {
  dragging = null;
}
/** Fine aiming: turn by a fraction of a degree. */
function nudge(deg: number) {
  const a = (deg * Math.PI) / 180;
  const { x, y } = aim.value;
  aim.value = { x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) };
}
function setSpin(e: PointerEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const k = 1 - ((e.clientY - r.top) / r.height) * 2;
  spin.value = Math.max(-1, Math.min(1, Math.round(k * 4) / 4));
}

function shoot() {
  if (!props.canShoot || moving.value) return;
  emit('shoot', { dx: aim.value.x, dy: aim.value.y, power: power.value, spin: spin.value, place: props.ballInHand ? cueBall.value : null });
}

/** Replays a shot from `before` (the result the server or practice decided). */
function play(before: Ball[], shot: Shot): Promise<void> {
  return new Promise((resolve) => {
    if (!scene) return resolve();
    moving.value = true;
    scene.setBalls(before.map((b) => (b.n === 0 && shot.place ? { ...b, x: shot.place.x, y: shot.place.y, on: true } : b)));
    const sim = simulate(before, shot, true);
    sfx.poolCue(shot.power);
    buzz(10);
    let lastRail = 0;
    scene.play(sim.frames!, sim.balls.map((b) => b.n), sim.events, shot.power, () => {
      moving.value = false;
      placed.value = null;
      resolve();
    }, (ev) => {
      if (ev.kind === 'ball' || ev.kind === 'cue') sfx.poolClack(ev.speed);
      else if (ev.kind === 'rail' && ev.t - lastRail > 0.03) {
        lastRail = ev.t;
        sfx.poolRail(ev.speed);
      } else if (ev.kind === 'pocket') {
        sfx.poolPocket();
        buzz(25);
      }
    });
  });
}
defineExpose({ play, busy: moving });
const spinLabel = computed(() => (spin.value > 0 ? 'Follow' : spin.value < 0 ? 'Draw' : 'Centre'));
</script>

<template>
  <div ref="wrap" class="ptable" :class="{ showcase }">
    <canvas ref="canvas" class="cv" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp" />
    <template v-if="!showcase">
      <p v-if="ballInHand && canShoot" class="hint small">{{ kitchen ? $t('Ball in hand: drag the cue ball behind the line') : $t('Ball in hand: drag the cue ball anywhere') }}</p>
      <!-- Controls: fine aim, spin, power, shoot -->
      <div class="ctrls" :class="{ off: !canShoot || moving }">
        <div class="fine">
          <button type="button" :aria-label="$t('Aim left')" @click="nudge(-0.35)" @dblclick.prevent="nudge(-2)">‹</button>
          <button type="button" :aria-label="$t('Aim right')" @click="nudge(0.35)" @dblclick.prevent="nudge(2)">›</button>
        </div>
        <button type="button" class="spin" :aria-label="$t('Spin: {s}', { s: $t(spinLabel) })" @pointerdown="setSpin">
          <span class="dot" :style="{ top: `${50 - spin * 38}%` }" />
          <span class="sl">{{ $t(spinLabel) }}</span>
        </button>
        <label class="power">
          <span class="pl small">{{ $t('Power') }} <strong class="num">{{ Math.round(power * 100) }}</strong></span>
          <input v-model.number="power" type="range" min="0.05" max="1" step="0.01" :aria-label="$t('Shot power')" />
          <span class="fill" :style="{ width: `${power * 100}%` }" />
        </label>
        <button type="button" class="shoot" :disabled="!canShoot || moving" @click="shoot">{{ $t('SHOOT') }}</button>
        <button type="button" class="hap" :class="{ on: haptics }" :aria-label="$t('Vibration')" :title="$t('Vibration')" @click="haptics = !haptics"><AppIcon name="phone" :size="16" /></button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ptable {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 300px;
  display: flex;
  flex-direction: column;
}
.cv {
  flex: 1;
  width: 100%;
  min-height: 0;
  display: block;
  touch-action: none;
  border-radius: 18px;
  background: #070908;
}
.showcase .cv {
  border-radius: 24px;
  pointer-events: none;
}
.hint {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  margin: 0;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(16, 20, 18, 0.78);
  border: 1px solid rgba(57, 221, 160, 0.45);
  color: #39dda0;
  font-weight: 700;
  white-space: nowrap;
  pointer-events: none;
}
.ctrls {
  display: grid;
  grid-template-columns: auto auto 1fr auto auto;
  align-items: center;
  gap: 10px;
  padding: 10px 4px 16px;
  transition: opacity 0.2s;
}
.ctrls.off {
  opacity: 0.45;
  pointer-events: none;
}
.fine {
  display: flex;
  gap: 4px;
}
.fine button,
.hap {
  width: 40px;
  height: 44px;
  border-radius: 12px;
  border: 1px solid rgba(214, 180, 106, 0.35);
  background: linear-gradient(180deg, #1a201d, #101412);
  color: #f5f1e7;
  font-size: 22px;
  font-weight: 800;
}
.hap {
  display: grid;
  place-items: center;
  color: rgba(245, 241, 231, 0.45);
}
.hap.on {
  color: #39dda0;
}
.spin {
  position: relative;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  border: 2px solid #d6b46a;
  background: radial-gradient(circle at 38% 32%, #ffffff, #e9e4d6 55%, #b9b2a2);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
}
.spin .dot {
  position: absolute;
  left: 50%;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border-radius: 50%;
  background: #c81e3a;
  transition: top 0.15s;
}
.spin .sl {
  position: absolute;
  bottom: -16px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 10px;
  color: rgba(245, 241, 231, 0.7);
  white-space: nowrap;
}
.power {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.pl {
  color: rgba(245, 241, 231, 0.75);
}
.pl strong {
  color: #d6b46a;
}
.power input {
  width: 100%;
  height: 26px;
  margin: 0;
  appearance: none;
  background: transparent;
  position: relative;
  z-index: 2;
}
.power input::-webkit-slider-runnable-track {
  height: 10px;
  border-radius: 6px;
  background: rgba(245, 241, 231, 0.12);
}
.power input::-webkit-slider-thumb {
  appearance: none;
  width: 26px;
  height: 26px;
  margin-top: -8px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #fff6d8, #d6b46a 60%, #8a6a26);
  border: 2px solid #101412;
  box-shadow: 0 0 12px rgba(214, 180, 106, 0.6);
}
.power input::-moz-range-thumb {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #d6b46a;
  border: 2px solid #101412;
}
.power .fill {
  position: absolute;
  left: 0;
  bottom: 8px;
  height: 10px;
  border-radius: 6px;
  background: linear-gradient(90deg, #39dda0, #d6b46a 60%, #e0533a);
  pointer-events: none;
  z-index: 1;
}
.shoot {
  min-width: 96px;
  height: 52px;
  padding: 0 18px;
  border: 0;
  border-radius: 16px;
  background: linear-gradient(135deg, #e9cf8d, #d6b46a 45%, #a9873d);
  color: #101412;
  font-weight: 900;
  font-size: 16px;
  letter-spacing: 0.08em;
  box-shadow: 0 8px 22px rgba(214, 180, 106, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.5);
  transition: transform 0.1s, box-shadow 0.2s;
}
.shoot:active:not(:disabled) {
  transform: scale(0.96);
}
.shoot:disabled {
  filter: grayscale(0.6);
}
@media (max-width: 520px) {
  .ctrls {
    grid-template-columns: auto auto 1fr auto;
  }
  .hap {
    display: none;
  }
  .shoot {
    min-width: 84px;
  }
}
</style>
