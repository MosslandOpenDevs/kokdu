// ---------------------------------------------------------------------------
// Secondary-motion baking: simulate a spring/pendulum on a bone chain driven by the
// animated pose (hair, sashes, tails, cloth strips) and write the result as rotate keys.
// The baked clip plays back as plain keyframes. Springs that run during playback are in constraints.ts.
// ---------------------------------------------------------------------------
import { poseSkeleton } from './animation';
import { apply, invert, RAD2DEG, wrapAngle } from './math';
import { Skeleton } from './skeleton';
import type { AnimationData, RotateKey, SkeletonData } from './types';

export interface SpringOptions {
  /** Pull of each bone tip back toward its animated rest position per frame, 0..1. Default 0.12. */
  stiffness?: number;
  /** Velocity retained per frame, 0..1 (1 = never settles). Default 0.85. */
  damping?: number;
  /** Downward acceleration in px/s² (Y up, so this pulls toward -Y). Default 0. */
  gravity?: number;
  /** Constant acceleration in px/s² (e.g. {x: 300, y: 0} for a breeze). */
  wind?: { x: number; y: number };
  /** Max deviation from the rest rotation in degrees. Default 60. */
  limit?: number;
  /** Extra loops simulated before baking so a looping animation starts settled. Default 2. */
  warmup?: number;
  /** Simulation/bake rate; default the document fps. */
  fps?: number;
  /** Key simplification tolerance in degrees (0 = key every frame). Default 0.25. */
  tolerance?: number;
  /** Treat the animation as a loop: warm up, and force the last key equal to the first. Default true. */
  loop?: boolean;
}

export interface SpringResult {
  /** Baked rotate keys per bone (values relative to the setup pose, as stored in timelines). */
  keys: Record<string, RotateKey[]>;
  /** Frames simulated in the baked pass. */
  frames: number;
  /** Largest |offset| reached per bone, in degrees. Useful to judge the parameters. */
  maxOffset: Record<string, number>;
}

/**
 * Simulate `chain` (ordered root→tip; each bone need not be a child of the previous, but usually is)
 * over `animName` and return rotate keys that replace the chain bones' rotate timelines.
 * Existing rotate keys on the chain act as the rest (target) motion; the spring adds an offset on top.
 */
export function bakeSpring(data: SkeletonData, animName: string, chain: string[], opts: SpringOptions = {}): SpringResult {
  const anim: AnimationData | undefined = data.animations[animName];
  if (!anim) throw new Error(`unknown animation "${animName}"`);
  const skel = new Skeleton(data);
  const bones = chain.map((n) => {
    const b = skel.findBone(n);
    if (!b) throw new Error(`unknown bone "${n}"`);
    return b;
  });
  if (bones.length === 0) throw new Error('chain is empty');

  const fps = Math.max(1, Math.round(opts.fps ?? data.fps ?? 30));
  const dt = 1 / fps;
  const stiffness = clamp01(opts.stiffness ?? 0.12);
  const damping = clamp01(opts.damping ?? 0.85);
  const gravity = opts.gravity ?? 0;
  const wind = opts.wind ?? { x: 0, y: 0 };
  const limit = Math.abs(opts.limit ?? 60);
  const loop = opts.loop ?? true;
  const warmup = loop ? Math.max(0, Math.round(opts.warmup ?? 2)) : 0;
  const tolerance = Math.max(0, opts.tolerance ?? 0.25);

  const loopFrames = Math.max(1, Math.round(anim.duration * fps));
  const totalFrames = loopFrames * (warmup + 1) + (loop ? 1 : 0); // +1: sample t = duration too for the seam
  const ax = wind.x * dt * dt;
  const ay = (wind.y - gravity) * dt * dt;

  // per-bone state: tip position in world space
  const state = bones.map(() => ({ px: 0, py: 0, ppx: 0, ppy: 0, init: false }));
  const samples: number[][] = bones.map(() => []);
  const maxOffset: Record<string, number> = {};

  for (let f = 0; f < totalFrames; f++) {
    const frameInLoop = loop ? f % loopFrames : Math.min(f, loopFrames);
    const t = loop && f === totalFrames - 1 ? anim.duration : frameInLoop / fps;
    poseSkeleton(skel, anim, t, loop);

    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i];
      const st = state[i];
      const len = Math.max(bone.data.length, 1);
      const parentWorld = bone.parent ? bone.parent.world : IDENTITY;
      // rest: where the tip is under the animated pose (ancestors already carry their spring offsets)
      bone.updateWorld();
      const ox = bone.world.tx;
      const oy = bone.world.ty;
      const q = apply(bone.world, len, 0);
      if (!st.init) {
        st.px = st.ppx = q.x;
        st.py = st.ppy = q.y;
        st.init = true;
      }
      // Verlet step with a spring toward the rest tip, damping and constant acceleration
      let nx = st.px + (st.px - st.ppx) * damping + (q.x - st.px) * stiffness + ax;
      let ny = st.py + (st.py - st.ppy) * damping + (q.y - st.py) * stiffness + ay;
      // keep the tip on the circle around the bone origin
      let dx = nx - ox;
      let dy = ny - oy;
      let d = Math.hypot(dx, dy) || 1e-6;
      nx = ox + (dx / d) * len;
      ny = oy + (dy / d) * len;
      // offset angle measured in the parent's local space so flips/scales are handled
      const inv = invert(parentWorld);
      const lq = apply(inv, q.x, q.y);
      const lp = apply(inv, nx, ny);
      const restAngle = Math.atan2(lq.y - bone.y, lq.x - bone.x) * RAD2DEG;
      let offset = wrapAngle(Math.atan2(lp.y - bone.y, lp.x - bone.x) * RAD2DEG - restAngle);
      if (Math.abs(offset) > limit) {
        offset = Math.sign(offset) * limit;
        // project the tip back onto the limit so the next step starts from a valid place
        const a = ((restAngle + offset) / RAD2DEG);
        const lt = { x: bone.x + Math.cos(a) * len, y: bone.y + Math.sin(a) * len };
        const wt = apply(parentWorld, lt.x, lt.y);
        nx = wt.x;
        ny = wt.y;
      }
      st.ppx = st.px;
      st.ppy = st.py;
      st.px = nx;
      st.py = ny;

      bone.rotation += offset;
      bone.updateWorldRecursive();

      if (f >= totalFrames - loopFrames - (loop ? 1 : 0)) {
        samples[i].push(bone.rotation - bone.data.rotation); // relative to setup, like timeline values
        maxOffset[bone.data.name] = Math.max(maxOffset[bone.data.name] ?? 0, Math.abs(offset));
      }
    }
  }

  const keys: Record<string, RotateKey[]> = {};
  for (let i = 0; i < bones.length; i++) {
    const vals = samples[i];
    if (loop && vals.length > 1) vals[vals.length - 1] = vals[0]; // exact seam
    const pts = vals.map((v, k) => [Math.min(k / fps, anim.duration), v] as [number, number]);
    const kept = tolerance > 0 ? simplifyCurve(pts, tolerance) : pts;
    keys[bones[i].data.name] = kept.map(([time, value]) => ({ time: round4(time), value: round3(value), curve: 'linear' as const }));
  }
  return { keys, frames: loop ? loopFrames + 1 : loopFrames, maxOffset };
}

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const round4 = (v: number) => Math.round(v * 10000) / 10000;

/** Drop samples whose value is within `tol` of the linear interpolation of their neighbours (RDP on value). */
export function simplifyCurve(pts: [number, number][], tol: number): [number, number][] {
  if (pts.length <= 2) return pts;
  const [t0, v0] = pts[0];
  const [t1, v1] = pts[pts.length - 1];
  let maxD = -1;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const [t, v] = pts[i];
    const lerp = t1 === t0 ? v0 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    const d = Math.abs(v - lerp);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= tol) return [pts[0], pts[pts.length - 1]];
  const left = simplifyCurve(pts.slice(0, idx + 1), tol);
  const right = simplifyCurve(pts.slice(idx), tol);
  return left.slice(0, -1).concat(right);
}
