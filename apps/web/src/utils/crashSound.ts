// Crash sound effects, synthesised with Web Audio, so there are no audio files
// to license or download. Off by default; the player opts in with the speaker
// button, which also unlocks audio (browsers require a user gesture).
import { ref, watch } from 'vue';
import { load, save } from './storage';

export const soundOn = ref<boolean>(load('es.crash.sound', false));
watch(soundOn, (v) => save('es.crash.sound', v));

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  if (!soundOn.value || typeof window === 'undefined') return null;
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  ctx ??= new AC();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine', gain = 0.12, endFreq?: number) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + start;
  const osc = a.createOscillator();
  const g = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(a.destination);
  osc.start(t);
  osc.stop(t + dur + 0.05);
}

function noise(start: number, dur: number, gain = 0.18) {
  const a = audio();
  if (!a) return;
  const len = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
  const src = a.createBufferSource();
  src.buffer = buf;
  const filter = a.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 900;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(filter).connect(g).connect(a.destination);
  src.start(a.currentTime + start);
}

export const sfx = {
  /** Toggle sound; called from a click so audio can start. */
  toggle() {
    soundOn.value = !soundOn.value;
    if (soundOn.value) tone(660, 0, 0.12, 'sine', 0.08);
  },
  takeoff: () => tone(180, 0, 0.9, 'sawtooth', 0.05, 520),
  tick: () => tone(1200, 0, 0.05, 'square', 0.03),
  cashout: () => {
    tone(784, 0, 0.18, 'triangle', 0.12);
    tone(1175, 0.1, 0.32, 'triangle', 0.12);
  },
  crash: () => {
    noise(0, 0.5);
    tone(160, 0, 0.45, 'sine', 0.14, 50);
  },
};
