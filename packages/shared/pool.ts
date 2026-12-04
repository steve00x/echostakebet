// EchoStake Pool: the table, the physics and the 8-ball rules, shared by the
// server (which decides every shot) and the app (which shows it at once).
//
// Determinism: the simulation uses only + - * / and Math.sqrt on plain numbers
// with a fixed time step, so the server and every browser compute the same
// result from the same shot. The server's result is still the one that counts.
//
// Units are metres and seconds. x runs along the table (head string on the
// left, foot spot on the right), y across it; (0, 0) is the centre.

export const TABLE = {
  /** Playing area between the cushion noses (an 8-foot table). */
  length: 2.24,
  width: 1.12,
  /** Balls 20% larger than regulation (easier to see and play on a phone); pockets scaled with them. */
  ballR: 0.028575 * 1.2,
  /** Corner and side pocket mouths (where the cushions stop). */
  cornerMouth: 0.072 * 1.2,
  sideMouth: 0.058 * 1.2,
  /** A ball whose centre comes this close to a pocket centre drops. */
  cornerCatch: 0.062 * 1.2,
  sideCatch: 0.056 * 1.2,
};
/** How much the balls and pockets are scaled from regulation size. */
export const BALL_SCALE = 1.2;
const HL = TABLE.length / 2;
const HW = TABLE.width / 2;
const R = TABLE.ballR;

export interface Vec { x: number; y: number }
export const POCKETS: Vec[] = [
  { x: -HL, y: -HW }, { x: 0, y: -HW - 0.018 * 1.2 }, { x: HL, y: -HW },
  { x: -HL, y: HW }, { x: 0, y: HW + 0.018 * 1.2 }, { x: HL, y: HW },
];
/** The cushion ends beside each pocket ("knuckles"): balls bounce off them, so pockets rattle. */
const JAWS: Vec[] = (() => {
  const c = TABLE.cornerMouth;
  const s = TABLE.sideMouth;
  const out: Vec[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    out.push({ x: sx * (HL - c), y: sy * HW }, { x: sx * HL, y: sy * (HW - c) });
  }
  for (const sy of [-1, 1]) out.push({ x: -s, y: sy * HW }, { x: s, y: sy * HW });
  return out;
})();

/** The head string: on the break (and after some fouls) the cue ball goes behind it. */
export const HEAD_STRING_X = -HL / 2;
export const FOOT_SPOT: Vec = { x: HL / 2, y: 0 };

// ---------------------------------------------------------------------------
// Balls and the rack

export interface Ball { n: number; x: number; y: number; on: boolean }
export const isSolid = (n: number) => n >= 1 && n <= 7;
export const isStripe = (n: number) => n >= 9 && n <= 15;
export type Group = 'solids' | 'stripes';
export const groupOf = (n: number): Group | null => (isSolid(n) ? 'solids' : isStripe(n) ? 'stripes' : null);

/** A standard 8-ball rack: the 1 at the apex, the 8 in the middle, a solid and a stripe in the back corners. */
export function rack(): Ball[] {
  // Fixed back corners: one solid, one stripe.
  const rows: number[][] = [[1], [9, 2], [10, 8, 3], [11, 4, 12, 13], [5, 14, 6, 15, 7]];
  const balls: Ball[] = [{ n: 0, x: HEAD_STRING_X, y: 0, on: true }];
  const gap = R * 2 + 0.0004;
  const dx = gap * 0.8660254037844386; // cos 30°
  rows.forEach((row, r) => {
    row.forEach((n, i) => {
      balls.push({ n, x: FOOT_SPOT.x + r * dx, y: (i - (row.length - 1) / 2) * gap, on: true });
    });
  });
  return balls.sort((a, b) => a.n - b.n);
}

// ---------------------------------------------------------------------------
// Physics

export interface Shot {
  /** Aim direction (normalised by the simulation). */
  dx: number;
  dy: number;
  /** 0..1 */
  power: number;
  /** -1 (draw / backspin) .. 1 (follow / topspin) */
  spin: number;
  /** -1 (left English) .. 1 (right English): spin about the vertical axis. Optional (0). */
  side?: number;
  /** Ball in hand: where the cue ball was placed before the shot. */
  place?: Vec | null;
}

export const MAX_SPEED = 6.6; // m/s, a hard break
export const MIN_SPEED = 0.35;
const DT = 1 / 480;
const MAX_TIME = 18;
/*
 * Real billiard-ball physics (the standard two-phase model):
 *  - Sliding: while the cloth contact point slips, sliding friction (mu_s * g)
 *    slows the ball AND turns it until it rolls naturally (the slip dies 3.5x
 *    faster than the speed). A centre-ball "stun" hit starts with no spin, so
 *    on a full hit the cue ball stops dead; backspin pulls it back (draw);
 *    topspin drives it on (follow). Object balls leave a collision without
 *    spin, skid, then roll on at about 5/7 of their speed.
 *  - Rolling: a much smaller rolling resistance, so balls carry a long way.
 *  - Cushions take energy out and scrub off part of the spin.
 * Only + - * / and sqrt are used, so server and phones get identical results.
 */
const G = 9.81;
const MU_SLIDE = 0.2; // ball-cloth sliding friction
const SLIDE_DECEL = MU_SLIDE * G; // m/s² while sliding
const ROLL_DECEL = 0.17; // m/s² rolling resistance of a fast cloth
const BALL_E = 0.95; // ball-ball restitution (phenolic resin)
const RAIL_E = 0.8; // cushion restitution
const RAIL_GRIP = 0.95; // speed kept along the cushion
const RAIL_SPIN = 0.55; // share of the spin a ball keeps off a cushion
const RAIL_ENGLISH = 0.32; // how strongly side spin bends a cushion rebound
const SIDE_DECAY = 9; // rad/s² the cloth takes off side spin (it fades slowly)
const SQUIRT = 0.025; // rad: side spin pushes the cue ball slightly off the aim line
const MU_BALL = 0.05; // ball-ball friction: "throw" on cut shots and with side spin
const SOLVER_PASSES = 4; // collision passes per step, so clusters settle without overlap
const STOP = 0.004; // m/s: counted as stopped
/** Strongest tip offset (half a radius) gives 1.25x the natural roll spin. */
const SPIN_MAX = 1.25;
/** Values per ball in a recorded frame: x, y, on, spin x, spin y (rad/s). */
export const FRAME_STRIDE = 5;

export interface PotEvent { n: number; pocket: number; t: number }
export interface SimEvent { kind: 'ball' | 'rail' | 'pocket' | 'cue'; t: number; n: number; m?: number; speed: number }
export interface SimResult {
  balls: Ball[];
  /** The first object ball the cue ball touched (null: none). */
  firstHit: number | null;
  pots: PotEvent[];
  /** Any ball reached a cushion after the cue ball's first contact. */
  railAfterContact: boolean;
  /** How many different object balls reached a cushion (break rule). */
  railBalls: number;
  events: SimEvent[];
  duration: number;
  /** Sampled at 60 fps for the replay: frames[f][i*5..] = x, y, on, spin x, spin y of balls[i]. */
  frames?: number[][];
}

export const speedOf = (power: number) => MIN_SPEED + Math.max(0, Math.min(1, power)) * (MAX_SPEED - MIN_SPEED);

/** Runs one shot to rest. `record` keeps 60 fps frames for the replay. */
export function simulate(start: Ball[], shot: Shot, record = false): SimResult {
  const balls = start.map((b) => ({ ...b }));
  const n = balls.length;
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  // Spin about the two table axes (rad/s). Rolling without slip: wy = vx / R, wx = -vy / R.
  const wx = new Float64Array(n);
  const wy = new Float64Array(n);
  // Side spin (about the vertical axis, rad/s; positive = anticlockwise from above).
  const wz = new Float64Array(n);
  const cueI = balls.findIndex((b) => b.n === 0);
  const cue = balls[cueI]!;
  if (shot.place) {
    cue.x = shot.place.x;
    cue.y = shot.place.y;
    cue.on = true;
  }
  const len = Math.sqrt(shot.dx * shot.dx + shot.dy * shot.dy) || 1;
  const side = Math.max(-1, Math.min(1, shot.side || 0));
  // Squirt: an off-centre hit pushes the cue ball a touch the OTHER way (right English: slightly left).
  // Small-angle turn (positive = anticlockwise = to the left); no trig, so every device agrees exactly.
  const sq = side * SQUIRT;
  const ax = shot.dx / len - sq * (shot.dy / len);
  const ay = shot.dy / len + sq * (shot.dx / len);
  const al = Math.sqrt(ax * ax + ay * ay);
  const ux = ax / al;
  const uy = ay / al;
  const v0 = speedOf(shot.power);
  vx[cueI] = ux * v0;
  vy[cueI] = uy * v0;
  // The tip's height on the ball sets top (follow) or back (draw) spin; centre = none (stun).
  const spin = Math.max(-1, Math.min(1, shot.spin || 0));
  const w0 = (spin * SPIN_MAX * v0) / R;
  wy[cueI] = w0 * ux;
  wx[cueI] = -w0 * uy;
  // Right English (struck right of centre) spins the ball anticlockwise seen from above (torque = offset x force).
  wz[cueI] = (side * SPIN_MAX * v0) / R;

  const res: SimResult = { balls, firstHit: null, pots: [], railAfterContact: false, railBalls: 0, events: [], duration: 0 };
  const railed = new Set<number>();
  const frames: number[][] | undefined = record ? [] : undefined;
  const snap = () => frames!.push(balls.flatMap((b, i) => [b.x, b.y, b.on ? 1 : 0, wx[i]!, wy[i]!]));
  if (record) snap();

  let t = 0;
  let step = 0;
  const per = 8; // 480 / 8 = 60 fps
  for (; t < MAX_TIME; t += DT, step++) {
    let moving = false;
    // Move and slow down.
    for (let i = 0; i < n; i++) {
      const b = balls[i]!;
      if (!b.on) continue;
      // Slip of the contact point on the cloth.
      const sx = vx[i]! - R * wy[i]!;
      const sy = vy[i]! + R * wx[i]!;
      const slip = Math.sqrt(sx * sx + sy * sy);
      const sp = Math.sqrt(vx[i]! * vx[i]! + vy[i]! * vy[i]!);
      if (wz[i] !== 0) {
        const d = SIDE_DECAY * DT;
        wz[i] = wz[i]! > d ? wz[i]! - d : wz[i]! < -d ? wz[i]! + d : 0;
      }
      if (sp < STOP && slip < STOP) {
        vx[i] = 0;
        vy[i] = 0;
        wx[i] = 0;
        wy[i] = 0;
        wz[i] = 0;
        continue;
      }
      moving = true;
      if (slip > STOP) {
        // Sliding: friction against the slip slows the ball and spins it up towards rolling.
        const fx = sx / slip;
        const fy = sy / slip;
        if (slip <= 3.5 * SLIDE_DECEL * DT) {
          // Reaches natural roll within this step: speed loses 2/7 of the slip.
          vx[i] = vx[i]! - (2 / 7) * sx;
          vy[i] = vy[i]! - (2 / 7) * sy;
          wy[i] = vx[i]! / R;
          wx[i] = -vy[i]! / R;
        } else {
          vx[i] = vx[i]! - SLIDE_DECEL * fx * DT;
          vy[i] = vy[i]! - SLIDE_DECEL * fy * DT;
          wx[i] = wx[i]! - ((2.5 * SLIDE_DECEL) / R) * fy * DT;
          wy[i] = wy[i]! + ((2.5 * SLIDE_DECEL) / R) * fx * DT;
        }
      } else {
        // Rolling: a little resistance; the spin follows the speed.
        const ns = Math.max(0, sp - ROLL_DECEL * DT);
        vx[i] = sp > 0 ? (vx[i]! / sp) * ns : 0;
        vy[i] = sp > 0 ? (vy[i]! / sp) * ns : 0;
        wy[i] = vx[i]! / R;
        wx[i] = -vy[i]! / R;
      }
      b.x += vx[i]! * DT;
      b.y += vy[i]! * DT;
    }
    if (!moving) break;

    // Pockets, cushions and jaws.
    for (let i = 0; i < n; i++) {
      const b = balls[i]!;
      if (!b.on) continue;
      // Into a pocket?
      for (let p = 0; p < 6; p++) {
        const pk = POCKETS[p]!;
        const ddx = b.x - pk.x;
        const ddy = b.y - pk.y;
        const catchR = p === 1 || p === 4 ? TABLE.sideCatch : TABLE.cornerCatch;
        if (ddx * ddx + ddy * ddy < catchR * catchR) {
          const sp = Math.sqrt(vx[i]! * vx[i]! + vy[i]! * vy[i]!);
          b.on = false;
          vx[i] = 0;
          vy[i] = 0;
          wx[i] = 0;
          wy[i] = 0;
          wz[i] = 0;
          res.pots.push({ n: b.n, pocket: p, t });
          res.events.push({ kind: 'pocket', t, n: b.n, m: p, speed: sp });
          break;
        }
      }
      if (!b.on) continue;
      const inCornerX = Math.abs(b.x) > HL - TABLE.cornerMouth;
      const inCornerY = Math.abs(b.y) > HW - TABLE.cornerMouth;
      const inSide = Math.abs(b.x) < TABLE.sideMouth;
      let hitRail = false;
      // Long cushions (top and bottom).
      if (!inCornerX && !inSide) {
        if (b.y > HW - R && vy[i]! > 0) {
          b.y = HW - R;
          vy[i] = -vy[i]! * RAIL_E;
          vx[i] = vx[i]! * RAIL_GRIP;
          vx[i] = vx[i]! - RAIL_ENGLISH * R * wz[i]! * (-1);
          vy[i] = vy[i]! - RAIL_ENGLISH * R * wz[i]! * (0);
          wz[i] = wz[i]! * 0.6;
          hitRail = true;
        } else if (b.y < -HW + R && vy[i]! < 0) {
          b.y = -HW + R;
          vy[i] = -vy[i]! * RAIL_E;
          vx[i] = vx[i]! * RAIL_GRIP;
          vx[i] = vx[i]! - RAIL_ENGLISH * R * wz[i]! * (1);
          vy[i] = vy[i]! - RAIL_ENGLISH * R * wz[i]! * (0);
          wz[i] = wz[i]! * 0.6;
          hitRail = true;
        }
      }
      // Short cushions (ends).
      if (!inCornerY) {
        if (b.x > HL - R && vx[i]! > 0) {
          b.x = HL - R;
          vx[i] = -vx[i]! * RAIL_E;
          vy[i] = vy[i]! * RAIL_GRIP;
          vx[i] = vx[i]! - RAIL_ENGLISH * R * wz[i]! * (0);
          vy[i] = vy[i]! - RAIL_ENGLISH * R * wz[i]! * (1);
          wz[i] = wz[i]! * 0.6;
          hitRail = true;
        } else if (b.x < -HL + R && vx[i]! < 0) {
          b.x = -HL + R;
          vx[i] = -vx[i]! * RAIL_E;
          vy[i] = vy[i]! * RAIL_GRIP;
          vx[i] = vx[i]! - RAIL_ENGLISH * R * wz[i]! * (0);
          vy[i] = vy[i]! - RAIL_ENGLISH * R * wz[i]! * (-1);
          wz[i] = wz[i]! * 0.6;
          hitRail = true;
        }
      }
      // Pocket jaws: the rounded cushion ends.
      for (const j of JAWS) {
        const ddx = b.x - j.x;
        const ddy = b.y - j.y;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 < R * R && d2 > 1e-12) {
          const d = Math.sqrt(d2);
          const nx = ddx / d;
          const ny = ddy / d;
          const vn = vx[i]! * nx + vy[i]! * ny;
          if (vn < 0) {
            vx[i] = vx[i]! - (1 + RAIL_E) * vn * nx;
            vy[i] = vy[i]! - (1 + RAIL_E) * vn * ny;
            hitRail = true;
          }
          b.x = j.x + nx * R;
          b.y = j.y + ny * R;
        }
      }
      // Escaped past a cushion end without dropping (very fast into a pocket): it drops.
      if (Math.abs(b.x) > HL + 0.04 || Math.abs(b.y) > HW + 0.05) {
        let best = 0;
        let bd = Infinity;
        POCKETS.forEach((pk, p) => {
          const d = (b.x - pk.x) * (b.x - pk.x) + (b.y - pk.y) * (b.y - pk.y);
          if (d < bd) {
            bd = d;
            best = p;
          }
        });
        b.on = false;
        res.pots.push({ n: b.n, pocket: best, t });
        res.events.push({ kind: 'pocket', t, n: b.n, m: best, speed: 0 });
        vx[i] = 0;
        vy[i] = 0;
        wx[i] = 0;
        wy[i] = 0;
        continue;
      }
      if (hitRail) {
        wx[i] = wx[i]! * RAIL_SPIN;
        wy[i] = wy[i]! * RAIL_SPIN;
        const sp = Math.sqrt(vx[i]! * vx[i]! + vy[i]! * vy[i]!);
        res.events.push({ kind: 'rail', t, n: b.n, speed: sp });
        if (res.firstHit !== null) res.railAfterContact = true;
        if (b.n !== 0) railed.add(b.n);
      }
    }

    // Ball-ball collisions: repeated passes so clusters (the break) separate cleanly in the same step.
    for (let pass = 0; pass < SOLVER_PASSES; pass++) {
    let contacts = 0;
    for (let i = 0; i < n; i++) {
      const a = balls[i]!;
      if (!a.on) continue;
      for (let k = i + 1; k < n; k++) {
        const b = balls[k]!;
        if (!b.on) continue;
        const ddx = b.x - a.x;
        const ddy = b.y - a.y;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 >= 4 * R * R || d2 < 1e-14) continue;
        contacts++;
        const d = Math.sqrt(d2);
        const nx = ddx / d;
        const ny = ddy / d;
        const rel = (vx[i]! - vx[k]!) * nx + (vy[i]! - vy[k]!) * ny;
        // Push apart so they just touch.
        const push = (2 * R - d) / 2;
        a.x -= nx * push;
        a.y -= ny * push;
        b.x += nx * push;
        b.y += ny * push;
        if (rel <= 0) continue;
        // Equal masses: the normal part of the speed passes across; spin stays with each ball.
        const j = ((1 + BALL_E) / 2) * rel;
        vx[i] = vx[i]! - j * nx;
        vy[i] = vy[i]! - j * ny;
        vx[k] = vx[k]! + j * nx;
        vy[k] = vy[k]! + j * ny;
        // Throw: the balls grip for an instant. The sliding of the contact points along the
        // tangent (from the cut and from side spin) nudges the object ball off the pure line.
        const tx = -ny;
        const ty = nx;
        const slipT = (vx[i]! - vx[k]!) * tx + (vy[i]! - vy[k]!) * ty + R * (wz[i]! + wz[k]!);
        const jt = Math.max(-MU_BALL * j, Math.min(MU_BALL * j, slipT / 6));
        vx[i] = vx[i]! - jt * tx;
        vy[i] = vy[i]! - jt * ty;
        vx[k] = vx[k]! + jt * tx;
        vy[k] = vy[k]! + jt * ty;
        res.events.push({ kind: a.n === 0 || b.n === 0 ? 'cue' : 'ball', t, n: a.n, m: b.n, speed: rel });
        if (i === cueI || k === cueI) {
          const other = i === cueI ? b : a;
          if (res.firstHit === null) res.firstHit = other.n;
        }
      }
    }
    if (!contacts) break;
    }
    if (record && step % per === 0) snap();
  }
  res.duration = t;
  res.railBalls = railed.size;
  if (record) {
    snap();
    res.frames = frames;
  }
  return res;
}

// ---------------------------------------------------------------------------
// Placing the cue ball (ball in hand)

/** Is this a legal spot for the cue ball? `kitchen`: only behind the head string. */
export function canPlace(balls: Ball[], p: Vec, kitchen: boolean): boolean {
  if (Math.abs(p.x) > HL - R || Math.abs(p.y) > HW - R) return false;
  if (kitchen && p.x > HEAD_STRING_X) return false;
  for (const b of balls) {
    if (!b.on || b.n === 0) continue;
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    if (dx * dx + dy * dy < (2 * R + 0.001) * (2 * R + 0.001)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 8-ball rules

export interface PoolState {
  balls: Ball[];
  /** Whose turn: player 0 or 1. */
  turn: 0 | 1;
  /** Each player's group once the table is decided. */
  groups: [Group | null, Group | null];
  /** Ball in hand for the player to shoot (after a foul, and on the break). */
  ballInHand: boolean;
  /** Ball in hand behind the head string only (the break). */
  kitchen: boolean;
  breakShot: boolean;
  winner: 0 | 1 | null;
  /** Why the game ended. */
  endReason: string | null;
  shots: number;
  /** Per-player counts for match statistics. */
  stats: [PlayerStats, PlayerStats];
}
export interface PlayerStats { shots: number; pots: number; fouls: number; bestRun: number; run: number }

export interface ShotOutcome {
  foul: string | null;
  /** The shooter keeps the table. */
  again: boolean;
  /** Balls the shooter potted this shot (object balls only). */
  potted: number[];
  /** A group was just decided. */
  assigned: Group | null;
  /** The game ended this shot. */
  winner: 0 | 1 | null;
  message: string;
}

export function newGame(first: 0 | 1 = 0): PoolState {
  const s = (): PlayerStats => ({ shots: 0, pots: 0, fouls: 0, bestRun: 0, run: 0 });
  return { balls: rack(), turn: first, groups: [null, null], ballInHand: true, kitchen: true, breakShot: true, winner: null, endReason: null, shots: 0, stats: [s(), s()] };
}

const remaining = (balls: Ball[], g: Group) => balls.filter((b) => b.on && groupOf(b.n) === g).length;
/** What the shooter must hit first: their group, or the 8 once their group is cleared. */
export function targetsFor(state: PoolState, player: 0 | 1): number[] {
  const g = state.groups[player];
  const on = state.balls.filter((b) => b.on && b.n !== 0);
  if (!g) return on.filter((b) => b.n !== 8).map((b) => b.n);
  const mine = on.filter((b) => groupOf(b.n) === g).map((b) => b.n);
  return mine.length ? mine : [8];
}

/** Checks a shot before simulating it (ball in hand placement, numbers in range). */
export function validShot(state: PoolState, shot: Shot): string | null {
  if (![shot.dx, shot.dy, shot.power, shot.spin, shot.side ?? 0].every((v) => typeof v === 'number' && Number.isFinite(v))) return 'Invalid shot';
  if ((shot.side ?? 0) < -1 || (shot.side ?? 0) > 1) return 'Invalid shot';
  if (shot.dx * shot.dx + shot.dy * shot.dy < 1e-8) return 'Aim somewhere';
  if (shot.power < 0 || shot.power > 1 || shot.spin < -1 || shot.spin > 1) return 'Invalid shot';
  if (shot.place) {
    if (!state.ballInHand) return 'You do not have ball in hand';
    if (!canPlace(state.balls, shot.place, state.kitchen)) return state.kitchen ? 'Place the cue ball behind the line' : 'The cue ball cannot go there';
  }
  return null;
}

/** Plays a shot on the state: physics, then the 8-ball rules. Returns the new state. */
export function applyShot(state: PoolState, shot: Shot, record = false): { state: PoolState; sim: SimResult; outcome: ShotOutcome } {
  const me = state.turn;
  const them = (1 - me) as 0 | 1;
  // Ball in hand but not moved: the cue ball stays where it is (in the kitchen on the break).
  const sim = simulate(state.balls, shot, record);
  const next: PoolState = JSON.parse(JSON.stringify(state));
  next.balls = sim.balls.map((b) => ({ n: b.n, x: b.x, y: b.y, on: b.on }));
  next.shots++;
  next.stats[me].shots++;
  const pottedAll = sim.pots.map((p) => p.n);
  const potted = pottedAll.filter((n) => n !== 0);
  const scratch = pottedAll.includes(0);
  const eight = potted.includes(8);
  const myGroup = state.groups[me];
  const wasBreak = state.breakShot;
  next.breakShot = false;
  next.kitchen = false;

  let foul: string | null = null;
  if (sim.firstHit === null) foul = 'The cue ball did not hit a ball';
  else if (!wasBreak) {
    const legal = targetsFor(state, me);
    if (!legal.includes(sim.firstHit)) foul = sim.firstHit === 8 ? 'Hit the 8 ball first' : myGroup ? `Hit the wrong group first` : 'Hit the 8 ball first';
    else if (!potted.length && !sim.railAfterContact) foul = 'No ball reached a cushion';
  }
  if (scratch) foul = 'Scratch: the cue ball went in a pocket';

  const outcome: ShotOutcome = { foul, again: false, potted, assigned: null, winner: null, message: '' };

  // The 8 ball.
  if (eight) {
    if (wasBreak) {
      // 8 on the break: it comes back to the foot spot and play goes on.
      const e = next.balls.find((b) => b.n === 8)!;
      const spot = freeSpot(next.balls, FOOT_SPOT);
      Object.assign(e, { ...spot, on: true });
      outcome.potted = potted.filter((n) => n !== 8);
    } else {
      const cleared = myGroup ? remaining(state.balls, myGroup) === 0 : false;
      const win = cleared && !foul;
      next.winner = win ? me : them;
      next.endReason = win ? 'Potted the 8 ball' : !cleared ? 'Potted the 8 ball too early' : `Potted the 8 ball with a foul (${foul})`;
      outcome.winner = next.winner;
      outcome.message = win ? 'Wins with the 8 ball!' : next.endReason;
      tally(next, me, potted.length);
      return { state: next, sim, outcome };
    }
  }

  // Groups: decided by the first legally potted ball after the break.
  let group = myGroup;
  if (!group && !wasBreak && !foul) {
    const first = sim.pots.find((p) => p.n !== 0 && p.n !== 8);
    if (first) {
      group = groupOf(first.n)!;
      next.groups[me] = group;
      next.groups[them] = group === 'solids' ? 'stripes' : 'solids';
      outcome.assigned = group;
    }
  }
  const mine = outcome.potted.filter((n) => (group ? groupOf(n) === group : n !== 8));
  if (foul) {
    next.turn = them;
    next.ballInHand = true;
    next.stats[me].fouls++;
    next.stats[me].run = 0;
    if (scratch) Object.assign(next.balls.find((b) => b.n === 0)!, { ...freeSpot(next.balls, { x: HEAD_STRING_X, y: 0 }), on: true });
    outcome.message = `Foul: ${foul}. Ball in hand.`;
  } else if (mine.length || (wasBreak && outcome.potted.length)) {
    outcome.again = true;
    next.ballInHand = false;
    outcome.message = outcome.assigned ? `${outcome.assigned === 'solids' ? 'Solids' : 'Stripes'}!` : 'Nice shot!';
  } else {
    next.turn = them;
    next.ballInHand = false;
    next.stats[me].run = 0;
    outcome.message = outcome.potted.length ? 'Potted the wrong ball' : 'No pot';
  }
  tally(next, me, mine.length);
  return { state: next, sim, outcome };
}

function tally(s: PoolState, p: 0 | 1, pots: number) {
  s.stats[p].pots += pots;
  if (pots) {
    s.stats[p].run += pots;
    s.stats[p].bestRun = Math.max(s.stats[p].bestRun, s.stats[p].run);
  }
}

/** The nearest free spot to `want` along the table's long axis (for re-spotting a ball). */
function freeSpot(balls: Ball[], want: Vec): Vec {
  for (let k = 0; k < 40; k++) {
    const p = { x: want.x + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (2 * R + 0.002), y: want.y };
    if (Math.abs(p.x) < HL - R && balls.every((b) => !b.on || b.n === 8 || (b.x - p.x) ** 2 + (b.y - p.y) ** 2 >= (2 * R + 0.001) ** 2)) return p;
  }
  return want;
}

/** Forfeits the turn (ran out of time): the opponent gets ball in hand. */
export function timeoutTurn(state: PoolState): PoolState {
  const next: PoolState = JSON.parse(JSON.stringify(state));
  next.stats[state.turn].fouls++;
  next.stats[state.turn].run = 0;
  next.turn = (1 - state.turn) as 0 | 1;
  next.ballInHand = true;
  next.kitchen = state.breakShot;
  return next;
}

// ---------------------------------------------------------------------------
// Aiming help: where the cue ball first meets something along a line.

export interface AimHit { kind: 'ball' | 'rail' | 'none'; point: Vec; ball?: number; objectDir?: Vec; cueDir?: Vec }
export function predictAim(balls: Ball[], from: Vec, dir: Vec): AimHit {
  const len = Math.sqrt(dir.x * dir.x + dir.y * dir.y) || 1;
  const ux = dir.x / len;
  const uy = dir.y / len;
  let best = Infinity;
  let hit: AimHit = { kind: 'none', point: from };
  for (const b of balls) {
    if (!b.on || b.n === 0) continue;
    const ox = b.x - from.x;
    const oy = b.y - from.y;
    const proj = ox * ux + oy * uy;
    if (proj <= 0) continue;
    const perp2 = ox * ox + oy * oy - proj * proj;
    const r2 = 4 * R * R;
    if (perp2 > r2) continue;
    const tHit = proj - Math.sqrt(r2 - perp2);
    if (tHit < best) {
      best = tHit;
      const px = from.x + ux * tHit;
      const py = from.y + uy * tHit;
      const nx = (b.x - px) / (2 * R);
      const ny = (b.y - py) / (2 * R);
      // The object ball goes along the line of centres; the cue ball off at 90° to it.
      const dot = ux * nx + uy * ny;
      hit = { kind: 'ball', point: { x: px, y: py }, ball: b.n, objectDir: { x: nx, y: ny }, cueDir: { x: ux - dot * nx, y: uy - dot * ny } };
    }
  }
  // Cushions.
  const walls: number[] = [];
  if (ux > 0) walls.push((HL - R - from.x) / ux);
  if (ux < 0) walls.push((-HL + R - from.x) / ux);
  if (uy > 0) walls.push((HW - R - from.y) / uy);
  if (uy < 0) walls.push((-HW + R - from.y) / uy);
  const wall = Math.min(...walls.filter((w) => w > 0));
  if (wall < best) hit = { kind: 'rail', point: { x: from.x + ux * wall, y: from.y + uy * wall } };
  return hit;
}
