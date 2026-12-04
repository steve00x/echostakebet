import { describe, expect, it } from 'vitest';
import { FRAME_STRIDE, POCKETS, rack, simulate, TABLE, type Ball } from '../../../packages/shared/pool.ts';

const R = TABLE.ballR;
const HL = TABLE.length / 2;
const HW = TABLE.width / 2;
const at = (n: number, x: number, y: number): Ball => ({ n, x, y, on: true });
const ball = (r: ReturnType<typeof simulate>, n: number) => r.balls.find((b) => b.n === n)!;

/** Smallest distance between any two balls on the table, over every recorded frame. */
function minGap(frames: number[][], count: number) {
  let min = Infinity;
  for (const f of frames) {
    for (let i = 0; i < count; i++) {
      if (f[i * FRAME_STRIDE + 2] !== 1) continue;
      for (let k = i + 1; k < count; k++) {
        if (f[k * FRAME_STRIDE + 2] !== 1) continue;
        const dx = f[i * FRAME_STRIDE]! - f[k * FRAME_STRIDE]!;
        const dy = f[i * FRAME_STRIDE + 1]! - f[k * FRAME_STRIDE + 1]!;
        min = Math.min(min, Math.sqrt(dx * dx + dy * dy));
      }
    }
  }
  return min;
}

describe('billiards physics', () => {
  it('is deterministic: the same shot always gives exactly the same result (server = phones)', () => {
    const shot = { dx: 1, dy: 0.013, power: 1, spin: 0.3, side: -0.4 };
    expect(simulate(rack(), shot, true)).toEqual(simulate(rack(), shot, true));
  });

  it('the break: everything separates without overlapping, stays on the table and comes to rest', () => {
    const r = simulate(rack(), { dx: 1, dy: 0.008, power: 1, spin: 0 }, true);
    expect(r.duration).toBeLessThan(18);
    expect(minGap(r.frames!, r.balls.length)).toBeGreaterThan(2 * R - 0.002);
    for (const b of r.balls.filter((x) => x.on)) {
      expect(Math.abs(b.x)).toBeLessThanOrEqual(HL - R + 1e-9);
      expect(Math.abs(b.y)).toBeLessThanOrEqual(HW - R + 1e-9);
    }
    expect(r.railBalls).toBeGreaterThan(3);
  });

  it('stun, draw and follow behave like a real cue ball on a full hit', () => {
    const two = () => [at(0, -0.3, 0), at(1, 0, 0)];
    const stun = simulate(two(), { dx: 1, dy: 0, power: 0.25, spin: 0 });
    const draw = simulate(two(), { dx: 1, dy: 0, power: 0.25, spin: -1 });
    const follow = simulate(two(), { dx: 1, dy: 0, power: 0.25, spin: 1 });
    const contactX = -2 * R;
    // From further away a centre-ball hit has started to roll by contact: it runs on a little (a 'stun-run').
    expect(ball(stun, 0).x - contactX).toBeGreaterThan(0);
    // A true stop shot from close range: the cue ball stops dead at the contact point.
    // (Measured 0.6 s after the hit, before the object ball can come back off the far cushion.)
    const stop = simulate([at(0, -0.12, 0), at(1, 0, 0)], { dx: 1, dy: 0, power: 0.4, spin: 0 }, true);
    const hitT = stop.events.find((e) => e.kind === 'cue')!.t;
    const cueAfter = stop.frames![Math.round((hitT + 0.6) * 60)]![0]!;
    expect(Math.abs(cueAfter - contactX)).toBeLessThan(0.04);
    // Draw: it comes back well behind where it started from... contact.
    expect(ball(draw, 0).x).toBeLessThan(contactX - 0.15);
    // Follow: it runs on past the object ball's starting spot.
    expect(ball(follow, 0).x).toBeGreaterThan(0.15);
    // Order: draw < stun < follow.
    expect(ball(draw, 0).x).toBeLessThan(ball(stun, 0).x);
    expect(ball(stun, 0).x).toBeLessThan(ball(follow, 0).x);
  });

  it('balls that are not hit stay completely still', () => {
    const r = simulate([at(0, -0.8, -0.3), at(1, -0.2, -0.3), at(9, 0.9, 0.4)], { dx: 1, dy: 0, power: 0.2, spin: 0 });
    expect(ball(r, 9)).toEqual(at(9, 0.9, 0.4));
  });

  it('bank shot: rebounds off the cushion with energy lost, and side spin bends the rebound', () => {
    const shot = (side: number) => simulate([at(0, -0.6, 0)], { dx: 1, dy: 1, power: 0.35, spin: 0, side }, true);
    const plain = shot(0);
    const rail = plain.events.find((e) => e.kind === 'rail')!;
    expect(rail).toBeTruthy();
    const f = plain.frames!;
    const k = Math.round(rail.t * 60);
    const before = { x: f[k - 2]![0]! - f[k - 4]![0]!, y: f[k - 2]![1]! - f[k - 4]![1]! };
    const after = { x: f[k + 4]![0]! - f[k + 2]![0]!, y: f[k + 4]![1]! - f[k + 2]![1]! };
    expect(before.y).toBeGreaterThan(0);
    expect(after.y).toBeLessThan(0); // came off the cushion
    expect(after.x).toBeGreaterThan(0); // still travelling along the table
    expect(Math.hypot(after.x, after.y)).toBeLessThan(Math.hypot(before.x, before.y)); // lost speed
    // English: right and left side spin send the ball off the cushion on different lines.
    const right = ball(shot(1), 0);
    const left = ball(shot(-1), 0);
    expect(Math.hypot(right.x - left.x, right.y - left.y)).toBeGreaterThan(0.05);
  });

  it('no tunnelling at full power: a fast cue ball always hits the ball in its path', () => {
    const r = simulate([at(0, -1, 0.1), at(5, 0.3, 0.1)], { dx: 1, dy: 0, power: 1, spin: 0 });
    expect(r.firstHit).toBe(5);
    expect(r.events.some((e) => e.kind === 'cue' && e.m === 5)).toBe(true);
  });

  it('frozen balls (touching) both move off cleanly, without overlapping', () => {
    const r = simulate([at(0, -0.5, 0), at(1, 0, 0), at(2, 2 * R + 0.0001, 0)], { dx: 1, dy: 0, power: 0.4, spin: 0 }, true);
    expect(ball(r, 2).on ? ball(r, 2).x : 1).toBeGreaterThan(2 * R + 0.05);
    expect(minGap(r.frames!, 3)).toBeGreaterThan(2 * R - 0.002);
  });

  it('pocket shot: a ball sent at the corner drops into that pocket', () => {
    const target = POCKETS[5]!; // top right corner (x = HL, y = HW)
    const start = { x: target.x - 0.5, y: target.y - 0.5 };
    const r = simulate([at(0, start.x, start.y)], { dx: target.x - start.x, dy: target.y - start.y, power: 0.3, spin: 0 });
    expect(r.pots).toEqual([expect.objectContaining({ n: 0, pocket: 5 })]);
  });
});
