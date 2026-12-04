// Game audio for EchoStake: sound effects and original background music, all
// synthesised live with Web Audio. There are no audio files, so nothing to
// license and nothing to download. Sound and music are separate switches,
// both off until the player turns them on (browsers also require a tap first).
import { ref, watch } from 'vue';
import { load, save } from './storage';

// Old crash-only setting carries over.
const legacy = load<boolean>('es.crash.sound', false);
export const soundOn = ref<boolean>(load<{ on?: boolean }>('es.sound', { on: legacy }).on ?? legacy);
export const musicOn = ref<boolean>(load<{ on?: boolean }>('es.music', { on: false }).on ?? false);
watch(soundOn, (v) => save('es.sound', { on: v }));
watch(musicOn, (v) => {
  save('es.music', { on: v });
  if (!v) music.stop();
  else if (wanted) music.play(wanted);
});

let ctx: AudioContext | null = null;
let sfxBus: GainNode | null = null;
let musicBus: GainNode | null = null;
let musicFilter: BiquadFilterNode | null = null;

function context(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!ctx) {
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.connect(ctx.destination);
    sfxBus = ctx.createGain();
    sfxBus.gain.value = 0.9;
    sfxBus.connect(comp);
    musicFilter = ctx.createBiquadFilter();
    musicFilter.type = 'lowpass';
    musicFilter.frequency.value = 1400;
    musicBus = ctx.createGain();
    musicBus.gain.value = 0.32;
    musicFilter.connect(musicBus).connect(comp);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

type Out = 'sfx' | 'music';
const busOf = (o: Out) => (o === 'sfx' ? sfxBus! : musicFilter!);

function tone(o: Out, freq: number, at: number, dur: number, type: OscillatorType = 'sine', gain = 0.12, endFreq?: number, attack = 0.012) {
  const a = ctx!;
  const osc = a.createOscillator();
  const g = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), at + dur);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(g).connect(busOf(o));
  osc.start(at);
  osc.stop(at + dur + 0.05);
}

let noiseBuf: AudioBuffer | null = null;
function noise(o: Out, at: number, dur: number, gain = 0.15, type: BiquadFilterType = 'lowpass', freq = 1000, endFreq?: number) {
  const a = ctx!;
  if (!noiseBuf) {
    noiseBuf = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = a.createBufferSource();
  src.buffer = noiseBuf;
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, at);
  if (endFreq) f.frequency.exponentialRampToValueAtTime(endFreq, at + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(gain, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  src.connect(f).connect(g).connect(busOf(o));
  src.start(at, Math.random() * 1.5);
  src.stop(at + dur + 0.05);
}

const midi = (n: number) => 440 * 2 ** ((n - 69) / 12);

/**
 * A struck object as a few ringing partials ("modes"), each a sine that starts at
 * once and dies away exponentially: [frequency Hz, ring time s, loudness].
 * Real balls and cue tips ring like this, which is what makes hits sound solid
 * rather than like plain noise. A little random detune keeps every hit different.
 */
function strike(at: number, modes: [number, number, number][], gain: number, pan = 0) {
  const a = ctx!;
  const out = a.createGain();
  out.gain.value = gain;
  let dest: AudioNode = sfxBus!;
  if (pan && a.createStereoPanner) {
    const p = a.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(sfxBus!);
    dest = p;
  }
  out.connect(dest);
  const wob = 1 + (Math.random() - 0.5) * 0.04;
  for (const [f, ring, g] of modes) {
    const osc = a.createOscillator();
    const env = a.createGain();
    osc.frequency.value = f * wob;
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(g, at + 0.0015);
    env.gain.exponentialRampToValueAtTime(0.0001, at + ring);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + ring + 0.02);
  }
}

// ---- Rolling balls: a continuous low rumble that follows how fast they move ----
let roll: { src: AudioBufferSourceNode; f: BiquadFilterNode; g: GainNode } | null = null;
function rollNode() {
  const a = ctx!;
  if (roll) return roll;
  if (!noiseBuf) {
    noiseBuf = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = a.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = a.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = 220;
  f.Q.value = 2.2;
  const g = a.createGain();
  g.gain.value = 0;
  src.connect(f).connect(g).connect(sfxBus!);
  src.start();
  roll = { src, f, g };
  return roll;
}

/** Runs a sound effect if sound is on. */
function fx(play: (t: number) => void) {
  if (!soundOn.value) return;
  const a = context();
  if (a) play(a.currentTime + 0.005);
}

// ---- Continuous rocket engine (Crash) ----
let engine: { osc: OscillatorNode; sub: OscillatorNode; g: GainNode; f: BiquadFilterNode } | null = null;

export const sfx = {
  /** Sound on/off; called from a tap so audio can start. */
  toggle() {
    soundOn.value = !soundOn.value;
    if (soundOn.value) fx((t) => tone('sfx', 660, t, 0.12, 'sine', 0.08));
    else sfx.engineStop();
  },
  click: () => fx((t) => tone('sfx', 900, t, 0.05, 'triangle', 0.05)),
  bet: () => fx((t) => {
    tone('sfx', 520, t, 0.08, 'triangle', 0.08);
    tone('sfx', 780, t + 0.06, 0.1, 'triangle', 0.07);
  }),
  cancel: () => fx((t) => tone('sfx', 500, t, 0.14, 'triangle', 0.07, 300)),
  /** Countdown beep: 3, 2, 1. */
  tick: (n = 1) => fx((t) => tone('sfx', n === 1 ? 990 : n === 2 ? 880 : 784, t, 0.09, 'square', 0.035)),
  /** "Go": bright chord plus a rising whoosh. */
  go: () => fx((t) => {
    for (const n of [76, 80, 83]) tone('sfx', midi(n), t, 0.35, 'triangle', 0.05);
    noise('sfx', t, 0.9, 0.12, 'bandpass', 400, 3000);
  }),
  takeoff: () => fx((t) => tone('sfx', 160, t, 0.9, 'sawtooth', 0.04, 520)),
  engineStart() {
    if (!soundOn.value || engine) return;
    const a = context();
    if (!a) return;
    const osc = a.createOscillator();
    const sub = a.createOscillator();
    const f = a.createBiquadFilter();
    const g = a.createGain();
    osc.type = 'sawtooth';
    sub.type = 'sine';
    osc.frequency.value = 70;
    sub.frequency.value = 35;
    f.type = 'lowpass';
    f.frequency.value = 300;
    g.gain.setValueAtTime(0.0001, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.035, a.currentTime + 0.4);
    osc.connect(f);
    sub.connect(f);
    f.connect(g).connect(sfxBus!);
    osc.start();
    sub.start();
    engine = { osc, sub, g, f };
  },
  /** Engine pitch and brightness follow the multiplier. */
  engineSet(m: number) {
    if (!engine || !ctx) return;
    const k = Math.min(1, Math.log(m) / Math.log(20));
    const t = ctx.currentTime;
    engine.osc.frequency.setTargetAtTime(70 + k * 160, t, 0.1);
    engine.sub.frequency.setTargetAtTime(35 + k * 80, t, 0.1);
    engine.f.frequency.setTargetAtTime(300 + k * 1800, t, 0.1);
  },
  engineStop() {
    if (!engine || !ctx) return;
    const e = engine;
    engine = null;
    const t = ctx.currentTime;
    e.g.gain.cancelScheduledValues(t);
    e.g.gain.setTargetAtTime(0.0001, t, 0.08);
    e.osc.stop(t + 0.5);
    e.sub.stop(t + 0.5);
  },
  cashout: () => fx((t) => {
    tone('sfx', midi(79), t, 0.16, 'triangle', 0.1);
    tone('sfx', midi(84), t + 0.08, 0.2, 'triangle', 0.1);
    tone('sfx', midi(88), t + 0.16, 0.36, 'triangle', 0.1);
    for (let i = 0; i < 5; i++) tone('sfx', 2400 + i * 300, t + 0.2 + i * 0.04, 0.08, 'sine', 0.025);
  }),
  crash: () => {
    sfx.engineStop();
    fx((t) => {
      noise('sfx', t, 0.7, 0.28, 'lowpass', 1800, 120);
      tone('sfx', 140, t, 0.6, 'sine', 0.2, 38);
      tone('sfx', 70, t + 0.02, 0.5, 'square', 0.04, 30);
    });
  },
  win: () => fx((t) => {
    [72, 76, 79, 84].forEach((n, i) => tone('sfx', midi(n), t + i * 0.07, 0.26, 'triangle', 0.09));
  }),
  bigWin: () => fx((t) => {
    [72, 76, 79, 84, 88, 91].forEach((n, i) => tone('sfx', midi(n), t + i * 0.06, 0.4, 'triangle', 0.09));
    noise('sfx', t + 0.3, 0.8, 0.05, 'highpass', 6000);
  }),
  lose: () => fx((t) => {
    tone('sfx', midi(57), t, 0.18, 'triangle', 0.08);
    tone('sfx', midi(52), t + 0.14, 0.3, 'triangle', 0.08, midi(50));
  }),
  /** Dice: a short rattle. */
  roll: () => fx((t) => {
    for (let i = 0; i < 7; i++) noise('sfx', t + i * 0.045 + Math.random() * 0.01, 0.03, 0.12, 'bandpass', 2200 + Math.random() * 1500);
  }),
  /** Mines: a gem; pitch rises with each safe tile. */
  gem: (k = 1) => fx((t) => {
    const n = 76 + Math.min(k, 12) * 1;
    tone('sfx', midi(n), t, 0.12, 'sine', 0.1);
    tone('sfx', midi(n + 7), t + 0.05, 0.22, 'sine', 0.07);
  }),
  bomb: () => fx((t) => {
    noise('sfx', t, 0.8, 0.3, 'lowpass', 2500, 90);
    tone('sfx', 110, t, 0.7, 'sine', 0.22, 30);
  }),
  coins: () => fx((t) => {
    for (let i = 0; i < 8; i++) tone('sfx', 1800 + Math.random() * 1400, t + i * 0.05, 0.09, 'triangle', 0.04);
  }),
  // ---- Pool (synthesised from how the real things ring: a leather tip, phenolic
  // resin balls, rubber cushions on a wooden rail, a leather-lined pocket) ----
  /** The cue tip striking the cue ball: a tight leather "tock" with a woody body; harder = brighter. */
  poolCue: (power = 0.5) => fx((t) => {
    const p = Math.max(0.05, Math.min(1, power));
    noise('sfx', t, 0.006, 0.12 + p * 0.25, 'bandpass', 2600 + p * 1600);
    strike(t, [[820 + p * 160, 0.05, 0.5], [1650 + p * 200, 0.03, 0.28], [2900, 0.016, 0.16], [190, 0.07, 0.3]], 0.16 + p * 0.3);
  }),
  /** Two balls colliding: the sharp, glassy click of phenolic resin. Harder = louder and crisper. */
  poolClack: (speed = 1, pan = 0) => fx((t) => {
    const k = Math.max(0.04, Math.min(1, speed / 4));
    noise('sfx', t, 0.004, 0.08 + k * 0.35, 'highpass', 3500 + k * 3000);
    strike(t, [[2350, 0.045, 0.6], [3920, 0.03, 0.42], [6150, 0.018, 0.26 * (0.4 + k)], [8800, 0.01, 0.12 * k]], 0.08 + k * 0.42, pan);
  }),
  /** A ball against a cushion: a rubbery thump with the wooden rail behind it. */
  poolRail: (speed = 1, pan = 0) => fx((t) => {
    const k = Math.max(0.04, Math.min(1, speed / 4));
    noise('sfx', t, 0.05, 0.05 + k * 0.16, 'lowpass', 600 + k * 700, 180);
    strike(t, [[118, 0.11, 0.7], [236, 0.06, 0.3], [540, 0.035, 0.18 * (0.5 + k)]], 0.07 + k * 0.3, pan);
  }),
  /** Into a pocket: a soft thud in the leather, then the ball knocking as it settles. */
  poolPocket: (pan = 0) => fx((t) => {
    strike(t, [[92, 0.16, 0.8], [180, 0.08, 0.3]], 0.32, pan);
    noise('sfx', t, 0.12, 0.09, 'lowpass', 700, 150);
    let at = t + 0.1;
    let g = 0.13;
    for (let i = 0; i < 3; i++) {
      strike(at, [[1450 - i * 90, 0.03, 0.6], [2500, 0.016, 0.25]], g, pan);
      at += 0.07 + Math.random() * 0.05 - i * 0.012;
      g *= 0.55;
    }
  }),
  /** Balls rolling on the cloth: `level` is their combined speed (m/s); 0 fades it out. */
  poolRoll: (level: number) => {
    if (!soundOn.value || !ctx) {
      if (roll) roll.g.gain.setTargetAtTime(0, ctx?.currentTime ?? 0, 0.05);
      return;
    }
    const r = rollNode();
    const v = Math.max(0, Math.min(6, level));
    const now = ctx.currentTime;
    r.g.gain.setTargetAtTime(v < 0.03 ? 0 : Math.min(0.22, 0.03 + v * 0.045), now, 0.06);
    r.f.frequency.setTargetAtTime(160 + v * 70, now, 0.08);
  },
  /** Referee whistle: kick-off or full time (long). */
  whistle: (long = false) => fx((t) => {
    const blasts = long ? [0, 0.32, 0.64] : [0];
    for (const b of blasts) {
      const d = long && b === 0.64 ? 0.7 : 0.24;
      tone('sfx', 2900, t + b, d, 'sine', 0.06, 3000);
      noise('sfx', t + b, d, 0.04, 'bandpass', 3000);
    }
  }),
  /** Goal: crowd swell and a horn. */
  goal: () => fx((t) => {
    noise('sfx', t, 1.6, 0.16, 'bandpass', 700, 1400);
    tone('sfx', midi(62), t + 0.05, 0.5, 'sawtooth', 0.035);
    tone('sfx', midi(66), t + 0.05, 0.5, 'sawtooth', 0.03);
    tone('sfx', midi(69), t + 0.55, 0.6, 'sawtooth', 0.035);
  }),
};

// ---- Background music: three original loops, scheduled ahead of time ----
export type Theme = 'crash' | 'casino' | 'virtuals';
interface Song { bpm: number; chords: number[][]; bass: number[]; play: (step: number, t: number, chord: number[], root: number, len: number, k: number) => void }

const SONGS: Record<Theme, Song> = {
  // Driving synth arpeggio in A minor: Am - F - C - G.
  crash: {
    bpm: 112,
    chords: [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]],
    bass: [33, 29, 36, 31],
    play(step, t, chord, root, len, k) {
      const s = step % 16;
      if (s % 2 === 0) tone('music', midi(root + (s % 4 === 2 ? 12 : 0)), t, len * 1.8, 'sawtooth', 0.05, undefined, 0.005);
      const arp = [0, 1, 2, 1, 2, 0, 2, 1];
      tone('music', midi(chord[arp[s % 8]!]! + 12 + (s >= 8 ? 12 : 0)), t, len * 0.9, 'triangle', 0.035, undefined, 0.004);
      if (s % 4 === 0) tone('music', 120, t, 0.18, 'sine', 0.12, 45, 0.003); // kick
      if (k > 0.35 && s % 4 === 2) noise('music', t, 0.05, 0.05, 'highpass', 7000); // hat
      if (k > 0.65 && s % 8 === 4) noise('music', t, 0.14, 0.08, 'bandpass', 1800); // clap
    },
  },
  // Relaxed lounge chords: Dm7 - G7 - Cmaj7 - Am7.
  casino: {
    bpm: 88,
    chords: [[62, 65, 69, 72], [59, 62, 65, 67], [60, 64, 67, 71], [57, 60, 64, 67]],
    bass: [38, 43, 36, 45],
    play(step, t, chord, root, len) {
      const s = step % 16;
      if (s === 0 || s === 6 || s === 10) for (const n of chord) tone('music', midi(n), t, len * 5, 'sine', 0.025, undefined, 0.02);
      if (s % 4 === 0) tone('music', midi(root + (s === 8 ? 7 : 0)), t, len * 3.5, 'triangle', 0.07, undefined, 0.01);
      if (s % 2 === 1) noise('music', t, 0.03, 0.02, 'highpass', 8000);
    },
  },
  // Stadium groove: E - A - B - A with drums.
  virtuals: {
    bpm: 120,
    chords: [[64, 68, 71], [57, 61, 64], [59, 63, 66], [57, 61, 64]],
    bass: [40, 45, 47, 45],
    play(step, t, chord, root, len) {
      const s = step % 16;
      if (s % 4 === 0) tone('music', 110, t, 0.2, 'sine', 0.13, 45, 0.003);
      if (s % 8 === 4) noise('music', t, 0.16, 0.1, 'bandpass', 1500);
      if (s % 2 === 0) noise('music', t, 0.03, 0.03, 'highpass', 7000);
      if (s === 0 || s === 3 || s === 8 || s === 11) tone('music', midi(root), t, len * 1.6, 'square', 0.035, undefined, 0.005);
      if (s === 0 || s === 10) for (const n of chord) tone('music', midi(n), t, len * 2, 'sawtooth', 0.016, undefined, 0.01);
    },
  },
};

let wanted: Theme | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let step = 0;
let nextAt = 0;
let intensity = 0;

export const music = {
  /** Starts a theme (if music is on); remembers it so turning music on plays it. */
  play(theme: Theme) {
    wanted = theme;
    if (!musicOn.value) return;
    const a = context();
    if (!a) return;
    if (timer) clearInterval(timer);
    const song = SONGS[theme];
    const len = 60 / song.bpm / 4;
    step = 0;
    nextAt = a.currentTime + 0.1;
    musicBus!.gain.cancelScheduledValues(a.currentTime);
    musicBus!.gain.setTargetAtTime(0.32, a.currentTime, 0.3);
    timer = setInterval(() => {
      while (nextAt < a.currentTime + 0.15) {
        const bar = Math.floor(step / 16) % song.chords.length;
        song.play(step, nextAt, song.chords[bar]!, song.bass[bar]!, len, intensity);
        step++;
        nextAt += len;
      }
    }, 30);
  },
  /** 0-1: opens the filter and adds drums (Crash uses the multiplier). */
  intensity(k: number) {
    intensity = Math.max(0, Math.min(1, k));
    if (musicFilter && ctx) musicFilter.frequency.setTargetAtTime(1400 + intensity * 5200, ctx.currentTime, 0.2);
  },
  stop(forget = false) {
    if (forget) wanted = null;
    if (timer) clearInterval(timer);
    timer = null;
    if (musicBus && ctx) musicBus.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.15);
  },
  /** Music on/off; called from a tap so audio can start. */
  toggle() {
    musicOn.value = !musicOn.value;
  },
};

// Pause everything while the tab is hidden.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      music.stop();
      sfx.engineStop();
    } else if (musicOn.value && wanted) music.play(wanted);
  });
}
