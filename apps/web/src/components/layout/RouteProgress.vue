<script setup lang="ts">
// Thin progress bar at the top while a page (and its code chunk) loads.
// Only appears if navigation takes longer than 120 ms, so fast pages don't flicker.
import { onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';

const router = useRouter();
const width = ref(0);
const visible = ref(false);
let showTimer: ReturnType<typeof setTimeout> | undefined;
let trickle: ReturnType<typeof setInterval> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function start() {
  clearTimeout(hideTimer);
  clearTimeout(showTimer);
  showTimer = setTimeout(() => {
    visible.value = true;
    width.value = 12;
    clearInterval(trickle);
    trickle = setInterval(() => (width.value += (90 - width.value) * 0.08), 200);
  }, 120);
}

function done() {
  clearTimeout(showTimer);
  clearInterval(trickle);
  if (!visible.value) return;
  width.value = 100;
  hideTimer = setTimeout(() => {
    visible.value = false;
    width.value = 0;
  }, 260);
}

const offBefore = router.beforeEach(() => {
  start();
});
const offAfter = router.afterEach(done);
const offError = router.onError(done);
onBeforeUnmount(() => {
  offBefore();
  offAfter();
  offError();
  clearTimeout(showTimer);
  clearInterval(trickle);
  clearTimeout(hideTimer);
});
</script>

<template>
  <div class="rp" :class="{ on: visible }" aria-hidden="true"><span :style="{ width: `${width}%` }" /></div>
</template>

<style scoped>
.rp {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  z-index: 100;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.25s;
}
.rp.on {
  opacity: 1;
}
.rp span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--gold), var(--coral));
  box-shadow: 0 0 10px var(--coral);
  transition: width 0.2s var(--ease);
}
</style>
