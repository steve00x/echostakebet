// Call sounds made on the phone itself (no audio files): the incoming ring,
// the ringback the caller hears, and short "connected" / "ended" tones, each
// with a matching vibration. Shared by 1-to-1 and group calls.
let ctx: AudioContext | null = null;

/** Plays tones: [start offset s, frequencies, length s, volume]. */
export function tones(list: [number, number[], number, number][]) {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime;
    for (const [k, freqs, len, vol] of list) {
      for (const f of freqs) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + k);
        g.gain.exponentialRampToValueAtTime(vol, t0 + k + 0.02);
        g.gain.setValueAtTime(vol, t0 + k + Math.max(0.03, len - 0.05));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + k + len);
        o.connect(g).connect(ctx.destination);
        o.start(t0 + k);
        o.stop(t0 + k + len + 0.05);
      }
    }
  } catch {
    /* no audio until the user taps: the screen still shows the call */
  }
}

/** A ringer: ring(true) for an incoming call, ring(true, false) for the caller's ringback, ring(false) to stop. */
export function makeRinger() {
  let timer: ReturnType<typeof setInterval> | undefined;
  return function ring(on: boolean, incoming = true) {
    clearInterval(timer);
    navigator.vibrate?.(0);
    if (!on) return;
    const beep = () => {
      if (incoming) {
        tones([[0, [880], 0.16, 0.18], [0.18, [660], 0.16, 0.18], [0.36, [880], 0.16, 0.18]]);
        navigator.vibrate?.([400, 200, 400]);
      } else {
        // Ringback while it rings at their end: "ring-ring" (two short bursts of 400+450 Hz).
        tones([[0, [400, 450], 0.4, 0.035], [0.6, [400, 450], 0.4, 0.035]]);
      }
    };
    beep();
    timer = setInterval(beep, incoming ? 2000 : 3000);
  };
}

/** Connected: a short rising tone and a little buzz. */
export function connectedTone() {
  tones([[0, [660], 0.1, 0.08], [0.12, [990], 0.14, 0.08]]);
  navigator.vibrate?.(60);
}
/** Ended: a short falling tone and a double buzz. */
export function endedTone() {
  tones([[0, [660], 0.12, 0.07], [0.14, [440], 0.2, 0.07]]);
  navigator.vibrate?.([80, 60, 80]);
}
/** Someone joined or left a group call: one soft blip. */
export function blip(up: boolean) {
  tones([[0, [up ? 880 : 520], 0.09, 0.05]]);
}
