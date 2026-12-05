<script setup lang="ts">
// The playable table: the 3D scene, aiming (drag on the table, fine-tune with
// the arrows), spin, pull-to-shoot power (drag the cue on the right down and
// let go), and placing the cue ball when you have ball
// in hand. It never decides a shot's result: `play()` replays a shot the parent
// got from the server (or from practice) with sounds and vibration.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { CAMERA_VIEWS, PoolScene, type CameraView, type Look } from '@/pool/scene';
import { canPlace, predictAim, simulate, type Ball, type Shot, type SimEvent, type Vec } from '@shared/pool';
import { sfx } from '@/utils/gameAudio';
import { load, save } from '@/utils/storage';
import { t } from '@/i18n';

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
/** How far the cue is pulled back (0..1) while you drag the power cue. */
const power = ref(0);
const pulling = ref(false);
const pullTrack = ref<HTMLElement | null>(null);
let pullStartY = 0;
let lastTick = 0;
const spin = ref(0);
const side = ref(0);
const placed = ref<Vec | null>(null);
const moving = ref(false);
const haptics = ref<boolean>(load<boolean>('es.pool.haptics', true));
watch(haptics, (v) => save('es.pool.haptics', v));
const buzz = (ms: number) => haptics.value && navigator.vibrate?.(ms);
// Camera view, remembered on this device.
const savedView = load<string>('es.pool.camera', '3d');
const view = ref<CameraView>(CAMERA_VIEWS.includes(savedView as CameraView) ? (savedView as CameraView) : '3d');
watch(view, (v) => {
  save('es.pool.camera', v);
  scene?.setView(v);
});
const VIEW_LABELS: Record<CameraView, string> = { top: 'Top-Down', '3d': '3D', cinematic: 'Cinematic' };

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
  scene = new PoolScene(canvas.value!, props.look, props.showcase ? 'showcase' : 'play', view.value);
  if (!props.showcase) scene.onRoll = (v) => sfx.poolRoll(v);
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
  sfx.poolRoll(0);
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
/** Where the tip strikes the cue ball: up/down = follow/draw, left/right = side spin (English). */
function setSpin(e: PointerEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  let k = 1 - ((e.clientY - r.top) / r.height) * 2;
  let s = ((e.clientX - r.left) / r.width) * 2 - 1;
  // Keep the tip on the ball (inside the circle).
  const d = Math.sqrt(k * k + s * s);
  if (d > 1) {
    k /= d;
    s /= d;
  }
  spin.value = Math.round(k * 4) / 4;
  side.value = Math.round(s * 4) / 4;
}

function shoot() {
  if (!props.canShoot || moving.value || power.value < MIN_PULL) return;
  emit('shoot', { dx: aim.value.x, dy: aim.value.y, power: power.value, spin: spin.value, side: side.value, place: props.ballInHand ? cueBall.value : null });
  power.value = 0;
}

// ---------- pull to shoot ----------
/** Below this the release cancels (you slid the cue back to the top). */
const MIN_PULL = 0.04;
function pullDown(e: PointerEvent) {
  if (!props.canShoot || moving.value) return;
  (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  pulling.value = true;
  pullStartY = e.clientY;
  lastTick = 0;
  power.value = 0;
}
function pullMove(e: PointerEvent) {
  if (!pulling.value || !pullTrack.value) return;
  const h = pullTrack.value.getBoundingClientRect().height * 0.82;
  power.value = Math.max(0, Math.min(1, (e.clientY - pullStartY) / h));
  // A light tick every quarter of power.
  const q = Math.floor(power.value * 4);
  if (q !== lastTick) {
    lastTick = q;
    if (q > 0) buzz(6);
  }
}
function pullUp() {
  if (!pulling.value) return;
  pulling.value = false;
  if (power.value >= MIN_PULL) shoot();
  else power.value = 0;
}
function pullCancel() {
  pulling.value = false;
  power.value = 0;
}
/** Keyboard: arrows set the power, Enter or Space shoots. */
function pullKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') power.value = Math.min(1, Math.round((power.value + 0.05) * 100) / 100);
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') power.value = Math.max(0, Math.round((power.value - 0.05) * 100) / 100);
  else if (e.key === 'Enter' || e.key === ' ') shoot();
  else return;
  e.preventDefault();
}

// ---------- replay ----------
/** The last shot played, and whether it potted an object ball (worth a replay). */
let lastShot: { before: Ball[]; shot: Shot } | null = null;
const canReplay = ref(false);
const replaying = ref(false);
let replayHide: ReturnType<typeof setTimeout> | undefined;
function offerReplay(potted: boolean) {
  clearTimeout(replayHide);
  canReplay.value = potted && !props.showcase;
  if (potted) replayHide = setTimeout(() => (canReplay.value = false), 9000);
}
/** The last shot again, at half speed, from the cinematic camera. */
function replay() {
  if (!scene || !lastShot || moving.value) return;
  const { before, shot } = lastShot;
  canReplay.value = false;
  replaying.value = true;
  moving.value = true;
  const back = view.value;
  scene.setView('cinematic');
  scene.setAim(null, 0, null);
  scene.setBalls(before.map((b) => (b.n === 0 && shot.place ? { ...b, x: shot.place.x, y: shot.place.y, on: true } : b)));
  const sim = simulate(before, shot, true);
  sfx.poolCue(shot.power);
  scene.play(sim.frames!, sim.balls.map((b) => b.n), sim.events, shot.power, () => {
    replaying.value = false;
    moving.value = false;
    scene?.setView(back);
    scene?.setBalls(props.balls);
    refreshAim();
  }, soundFor, 0.5);
}
let lastRail = 0;
function soundFor(ev: SimEvent) {
  const pan = scene?.panOf(ev.n) ?? 0;
  if (ev.kind === 'ball' || ev.kind === 'cue') sfx.poolClack(ev.speed, pan);
  else if (ev.kind === 'rail' && Math.abs(ev.t - lastRail) > 0.03) {
    lastRail = ev.t;
    sfx.poolRail(ev.speed, pan);
  } else if (ev.kind === 'pocket') {
    sfx.poolPocket(pan);
    if (!replaying.value) buzz(25);
  }
}

/** Replays a shot from `before` (the result the server or practice decided). */
function play(before: Ball[], shot: Shot): Promise<void> {
  return new Promise((resolve) => {
    if (!scene) return resolve();
    // A new shot ends a replay at once.
    if (replaying.value) scene.finishNow();
    clearTimeout(replayHide);
    canReplay.value = false;
    lastShot = { before, shot };
    moving.value = true;
    scene.setBalls(before.map((b) => (b.n === 0 && shot.place ? { ...b, x: shot.place.x, y: shot.place.y, on: true } : b)));
    const sim = simulate(before, shot, true);
    sfx.poolCue(shot.power);
    buzz(10);
    lastRail = 0;
    scene.play(sim.frames!, sim.balls.map((b) => b.n), sim.events, shot.power, () => {
      moving.value = false;
      placed.value = null;
      offerReplay(sim.pots.some((p) => p.n !== 0));
      resolve();
    }, soundFor);
  });
}
defineExpose({ play, busy: moving });
const spinLabel = computed(() => {
  const v = spin.value > 0 ? 'Follow' : spin.value < 0 ? 'Draw' : '';
  const h = side.value > 0 ? 'Right' : side.value < 0 ? 'Left' : '';
  // Already translated (each part on its own), e.g. "Follow + Right".
  return v && h ? `${t(v)} + ${t(h)}` : t(v || h || 'Centre');
});
</script>

<template>
  <div ref="wrap" class="ptable" :class="{ showcase }">
    <div class="stage">
      <canvas ref="canvas" class="cv" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp" />
      <template v-if="!showcase">
        <transition name="rp">
          <button v-if="canReplay && !moving" type="button" class="replay" @click="replay"><AppIcon name="play" :size="12" filled class="ei" /> {{ $t('Replay') }}</button>
        </transition>
        <span v-if="replaying" class="replay-tag small" role="status">{{ $t('Replay · slow motion') }}</span>
        <div class="views" role="group" :aria-label="$t('Camera')">
          <button v-for="v in CAMERA_VIEWS" :key="v" type="button" :class="{ on: view === v }" :aria-pressed="view === v" @click="view = v">{{ $t(VIEW_LABELS[v]) }}</button>
        </div>
        <!-- Pull to shoot: drag the cue down for power, let go to shoot. -->
        <div
          ref="pullTrack"
          class="pull"
          :class="{ off: !canShoot || moving, active: pulling }"
          role="slider"
          tabindex="0"
          :aria-label="$t('Pull down to shoot')"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="Math.round(power * 100)"
          @pointerdown.prevent="pullDown"
          @pointermove="pullMove"
          @pointerup="pullUp"
          @pointercancel="pullCancel"
          @keydown="pullKey"
        >
          <span class="pfill" :style="{ height: `${power * 100}%` }" />
          <span class="pcue" :style="{ transform: `translateY(${power * 82}%)` }"><i /></span>
          <span class="pnum num">{{ Math.round(power * 100) }}</span>
        </div>
      </template>
    </div>
    <template v-if="!showcase">
      <p v-if="ballInHand && canShoot" class="hint small">{{ kitchen ? $t('Ball in hand: drag the cue ball behind the line') : $t('Ball in hand: drag the cue ball anywhere') }}</p>
      <!-- Controls: fine aim, spin, power, shoot -->
      <div class="ctrls" :class="{ off: !canShoot || moving }">
        <div class="fine">
          <button type="button" :aria-label="$t('Aim left')" @click="nudge(-0.35)" @dblclick.prevent="nudge(-2)">‹</button>
          <button type="button" :aria-label="$t('Aim right')" @click="nudge(0.35)" @dblclick.prevent="nudge(2)">›</button>
        </div>
        <button type="button" class="spin" :aria-label="$t('Spin: {s}', { s: spinLabel })" @pointerdown="setSpin">
          <span class="dot" :style="{ top: `${50 - spin * 38}%`, left: `${50 + side * 38}%` }" />
          <span class="sl">{{ spinLabel }}</span>
        </button>
        <p class="how small">
          <template v-if="pulling">{{ $t('Power') }} <strong class="num">{{ Math.round(power * 100) }}</strong> · {{ $t('Let go to shoot') }}</template>
          <template v-else>{{ $t('Aim on the table, then pull the cue down to shoot') }}</template>
        </p>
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
.stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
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
/* The lobby preview fills whatever frame it's put in (no minimum height). */
.ptable.showcase {
  min-height: 0;
}
.showcase .cv {
  border-radius: 20px;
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
.replay,
.replay-tag {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 3;
  min-height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  font-weight: 900;
}
.replay {
  border: 0;
  background: linear-gradient(135deg, #e9cf8d, #d6b46a 50%, #a9873d);
  color: #101412;
  box-shadow: 0 6px 18px rgba(214, 180, 106, 0.35);
}
.replay-tag {
  background: rgba(10, 12, 11, 0.72);
  border: 1px solid rgba(214, 180, 106, 0.4);
  color: #d6b46a;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  pointer-events: none;
}
.rp-enter-active,
.rp-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}
.rp-enter-from,
.rp-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
.views {
  position: absolute;
  left: 10px;
  bottom: 10px;
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: 12px;
  background: rgba(10, 12, 11, 0.72);
  border: 1px solid rgba(214, 180, 106, 0.3);
  backdrop-filter: blur(6px);
  z-index: 3;
}
.views button {
  min-height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: rgba(245, 241, 231, 0.7);
  font-size: 12px;
  font-weight: 800;
  transition: background 0.2s, color 0.2s;
}
.views button.on {
  background: linear-gradient(135deg, #e9cf8d, #d6b46a 50%, #a9873d);
  color: #101412;
}
.pull {
  position: absolute;
  right: 6px;
  top: 20%;
  bottom: 20%;
  width: 34px;
  border-radius: 17px;
  background: rgba(10, 12, 11, 0.5);
  border: 1px solid rgba(214, 180, 106, 0.35);
  backdrop-filter: blur(6px);
  overflow: hidden;
  touch-action: none;
  cursor: grab;
  z-index: 3;
  transition: opacity 0.2s, box-shadow 0.2s;
}
.pull.active {
  cursor: grabbing;
  box-shadow: 0 0 18px rgba(214, 180, 106, 0.45);
}
.pull.off {
  opacity: 0.4;
  pointer-events: none;
}
.pull:focus-visible {
  outline: 2px solid #39dda0;
  outline-offset: 2px;
}
.pfill {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  background: linear-gradient(180deg, rgba(57, 221, 160, 0.55), rgba(214, 180, 106, 0.6) 60%, rgba(224, 83, 58, 0.75));
  pointer-events: none;
}
/* The cue: tip at the top; it slides down as you pull. */
.pcue {
  position: absolute;
  left: 50%;
  top: 6px;
  width: 8px;
  height: 100%;
  margin-left: -4px;
  pointer-events: none;
}
.pcue i {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 6px 6px 3px 3px;
  background: linear-gradient(180deg, #2a6fc9 0 6px, #f5f1e7 6px 16px, #e2c48f 16px 55%, #d6b46a 55% 57%, #3a2414 57%);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
}
.pnum {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 6px;
  text-align: center;
  font-size: 11px;
  font-weight: 900;
  color: #f5f1e7;
  text-shadow: 0 1px 3px #000;
  pointer-events: none;
}
.how {
  margin: 0;
  min-width: 0;
  text-align: center;
  color: rgba(245, 241, 231, 0.65);
  line-height: 1.3;
}
.how strong {
  color: #d6b46a;
}
.ctrls {
  display: grid;
  grid-template-columns: auto auto 1fr auto;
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
@media (max-width: 520px) {
  .ctrls {
    grid-template-columns: auto auto 1fr;
  }
  .hap {
    display: none;
  }
}
</style>
