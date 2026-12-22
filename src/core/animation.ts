import type {
  AnimationData,
  AttachmentKey,
  ColorKey,
  Curve,
  DeformKey,
  DrawOrderKey,
  EventKey,
  IkKey,
  PathMixKey,
  DistanceKey,
  PhysicsKey,
  RotateKey,
  SequenceKey,
  SliderKey,
  TransformKey,
  ValueKey,
  XYKey,
} from './types';
import { isBezier, isVertexAttachment } from './types';
import { bezierY, lerp, lerpColor, parseColor, wrapAngle, type Color } from './math';
import type { PhysicsMode, Skeleton } from './skeleton';

interface TimedKey {
  time: number;
}

/** Index of the last key with key.time <= time, or -1. */
export function findFrame<K extends TimedKey>(keys: K[], time: number): number {
  let lo = 0;
  let hi = keys.length - 1;
  let result = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].time <= time) {
      result = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return result;
}

/** Elastic ease-out: overshoots past 1 and settles (amplitude >= 1, period in 0..1). */
export function elasticOut(t: number, amplitude = 1, period = 0.3): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const a = Math.max(1, amplitude);
  const p = Math.max(0.05, period);
  const s = (p / (2 * Math.PI)) * Math.asin(1 / a);
  return a * Math.pow(2, -10 * t) * Math.sin(((t - s) * 2 * Math.PI) / p) + 1;
}

/** Map a normalized progress 0..1 through a curve. */
export function curveT(curve: Curve | undefined, t: number): number {
  if (!curve || curve === 'linear') return t;
  if (curve === 'stepped') return t >= 1 ? 1 : 0;
  if (isBezier(curve)) return bezierY(t, curve[0], curve[1], curve[2], curve[3]);
  if (curve === 'elastic') return elasticOut(t);
  if (curve.type === 'elastic') return elasticOut(t, curve.amplitude, curve.period);
  return t;
}

/** Interpolation factor 0..1 between key a and b at `time`, honouring a's curve. */
export function segmentT(a: TimedKey & { curve: Curve }, b: TimedKey, time: number): number {
  if (a.curve === 'stepped') return 0;
  const span = b.time - a.time;
  if (span <= 0) return 0;
  const t = Math.min(1, Math.max(0, (time - a.time) / span));
  return curveT(a.curve, t);
}

/** Fold a running time into a forward-then-backward sweep over `duration` (ping-pong). */
export function pingPongTime(time: number, duration: number): number {
  if (duration <= 0) return 0;
  const cycle = duration * 2;
  let c = time % cycle;
  if (c < 0) c += cycle;
  return c <= duration ? c : cycle - c;
}

/** Generic interpolation over a key list with a value extractor. */
function evalKeys<K extends TimedKey & { curve: Curve }, V>(keys: K[], time: number, get: (k: K) => V, mix: (a: V, b: V, t: number) => V): V | undefined {
  if (keys.length === 0) return undefined;
  const i = findFrame(keys, time);
  if (i < 0) return get(keys[0]);
  if (i >= keys.length - 1) return get(keys[i]);
  return mix(get(keys[i]), get(keys[i + 1]), segmentT(keys[i], keys[i + 1], time));
}

export function evalRotate(keys: RotateKey[], time: number): number {
  return evalKeys(keys, time, (k) => k.value, lerp) ?? 0;
}

export function evalValue(keys: ValueKey[], time: number, fallback: number): number {
  return evalKeys(keys, time, (k) => k.value, lerp) ?? fallback;
}

export function evalXY(keys: XYKey[], time: number, fallback: { x: number; y: number }): { x: number; y: number } {
  return evalKeys(keys, time, (k) => ({ x: k.x, y: k.y }), (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) })) ?? fallback;
}

export function evalColor(keys: ColorKey[], time: number): Color | undefined {
  return evalKeys(keys, time, (k) => parseColor(k.color), lerpColor);
}

export function evalAttachment(keys: AttachmentKey[], time: number): string | null | undefined {
  if (keys.length === 0) return undefined;
  const i = findFrame(keys, time);
  if (i < 0) return undefined; // before the first key: keep setup attachment
  return keys[i].name;
}

export function evalDrawOrder(keys: DrawOrderKey[], time: number): string[] | null | undefined {
  if (keys.length === 0) return undefined;
  const i = findFrame(keys, time);
  if (i < 0) return undefined;
  return keys[i].order;
}

export function evalDeform(keys: DeformKey[], time: number, vertexCount: number): number[] | null {
  if (keys.length === 0) return null;
  const size = vertexCount * 2;
  const pad = (arr: number[]) => (arr.length >= size ? arr.slice(0, size) : [...arr, ...new Array(size - arr.length).fill(0)]);
  return (
    evalKeys(
      keys,
      time,
      (k) => pad(k.offsets),
      (a, b, t) => a.map((v, i) => lerp(v, b[i], t)),
    ) ?? null
  );
}

export function evalIk(keys: IkKey[], time: number): { mix: number; bendPositive: boolean } | null {
  return (
    evalKeys(
      keys,
      time,
      (k) => ({ mix: k.mix, bendPositive: k.bendPositive }),
      (a, b, t) => ({ mix: lerp(a.mix, b.mix, t), bendPositive: a.bendPositive }),
    ) ?? null
  );
}

export function evalTransform(keys: TransformKey[], time: number): { rotateMix: number; translateMix: number; scaleMix: number } | null {
  return (
    evalKeys(
      keys,
      time,
      (k) => ({ rotateMix: k.rotateMix, translateMix: k.translateMix, scaleMix: k.scaleMix }),
      (a, b, t) => ({ rotateMix: lerp(a.rotateMix, b.rotateMix, t), translateMix: lerp(a.translateMix, b.translateMix, t), scaleMix: lerp(a.scaleMix, b.scaleMix, t) }),
    ) ?? null
  );
}

export function evalPathMix(keys: PathMixKey[], time: number): { rotateMix: number; translateMix: number } | null {
  return (
    evalKeys(
      keys,
      time,
      (k) => ({ rotateMix: k.rotateMix, translateMix: k.translateMix }),
      (a, b, t) => ({ rotateMix: lerp(a.rotateMix, b.rotateMix, t), translateMix: lerp(a.translateMix, b.translateMix, t) }),
    ) ?? null
  );
}

export function evalSlider(keys: SliderKey[], time: number): { value: number; mix: number } | null {
  return evalKeys(keys, time, (k) => ({ value: k.value, mix: k.mix }), (a, b, t) => ({ value: lerp(a.value, b.value, t), mix: lerp(a.mix, b.mix, t) })) ?? null;
}

export function evalPhysics(keys: PhysicsKey[], time: number): number | null {
  return evalKeys(keys, time, (k) => k.mix, lerp) ?? null;
}

export function evalDistance(keys: DistanceKey[], time: number): number | null {
  return evalKeys(keys, time, (k) => k.mix, lerp) ?? null;
}

/** Frame index of a sequence at `time` (null before the first key). */
export function evalSequence(keys: SequenceKey[], time: number, frameCount: number): number | null {
  if (keys.length === 0 || frameCount <= 0) return null;
  const i = findFrame(keys, time);
  if (i < 0) return null;
  const k = keys[i];
  if (k.delay <= 0 || k.mode === 'hold') return clampIndex(k.index, frameCount);
  const elapsed = Math.max(0, time - k.time);
  const f = Math.floor(elapsed / k.delay);
  const n = frameCount;
  switch (k.mode) {
    case 'once':
      return clampIndex(k.index + f, n);
    case 'loop':
      return (((k.index + f) % n) + n) % n;
    case 'onceReverse':
      return clampIndex(k.index - f, n);
    case 'loopReverse':
      return (((k.index - f) % n) + n) % n;
    case 'pingpong':
    case 'pingpongReverse': {
      const period = Math.max(1, n * 2 - 2);
      let pos = (k.mode === 'pingpong' ? k.index + f : k.index - f) % period;
      if (pos < 0) pos += period;
      return pos < n ? pos : period - pos;
    }
  }
  return clampIndex(k.index, n);
}

const clampIndex = (i: number, n: number) => Math.min(n - 1, Math.max(0, i));

/** Wrap or clamp a time into the animation range. */
export function normalizeTime(anim: AnimationData, time: number, loop: boolean): number {
  const duration = anim.duration;
  if (duration <= 0) return 0;
  if (loop) {
    let t = time % duration;
    if (t < 0) t += duration;
    return t;
  }
  return Math.min(Math.max(time, 0), duration);
}

/**
 * Events whose time lies in (lastTime, time]. Handles looping when time wrapped
 * past the duration (lastTime > time).
 */
export function eventsBetween(anim: AnimationData, lastTime: number, time: number, loop: boolean): EventKey[] {
  const events = anim.events ?? [];
  if (events.length === 0) return [];
  const out: EventKey[] = [];
  const d = anim.duration;
  if (!loop || d <= 0) {
    for (const e of events) if (e.time > lastTime && e.time <= time) out.push(e);
    return out;
  }
  const a = normalizeTime(anim, lastTime, true);
  const b = normalizeTime(anim, time, true);
  if (time - lastTime >= d) return events.slice(); // more than one loop: fire everything once
  if (b >= a) {
    for (const e of events) if (e.time > a && e.time <= b) out.push(e);
  } else {
    for (const e of events) if (e.time > a || e.time <= b) out.push(e);
  }
  return out;
}

export interface ApplyOptions {
  /** Blend factor 0..1 against the skeleton's current pose. Default 1 (overwrite). */
  alpha?: number;
  /** Apply attachment / draw order switches (non-interpolatable). Default true. */
  discrete?: boolean;
  /**
   * 'replace' (default): blend the current pose toward the animated pose by alpha.
   * 'add': add the animation's relative values (scaled by alpha) on top of the current pose,
   * for layering breathing or a head tilt over another motion.
   */
  blend?: 'replace' | 'add';
  /**
   * Which timelines to apply: 'relative' = bone transforms + mesh deform (the channels 'add' layers), 'absolute' =
   * attachment / colour / draw order / constraint mixes / sliders (always interpolated). Default 'all'.
   */
  channels?: 'all' | 'relative' | 'absolute';
  /**
   * Per-channel alpha override (channel ids: "bone:<n>:rotate", "slot:<n>:color", "deform:<slot>:<att>", "ik:<n>", …).
   * Used by 1D blends so each channel is weighted by the clips that actually key it.
   */
  alphaFor?: (channel: string, alpha: number) => number;
}

/**
 * Apply an animation on top of the CURRENT pose of the skeleton, blending by `alpha`.
 * Call skeleton.setToSetupPose() first for a clean result.
 */
export function applyAnimation(skeleton: Skeleton, anim: AnimationData, time: number, loop: boolean, opts: ApplyOptions = {}) {
  const discrete = opts.discrete ?? true;
  const add = opts.blend === 'add';
  const channels = opts.channels ?? 'all';
  const doRelative = channels !== 'absolute', doAbsolute = channels !== 'relative';
  let alpha = opts.alpha ?? 1; // reassigned per channel below
  const base = alpha;
  if (alpha <= 0) return;
  const t = normalizeTime(anim, time, loop);
  // per-channel alpha: blends weight each channel by the clips that key it
  const aOf = (id: string) => (opts.alphaFor ? Math.max(0, Math.min(1, opts.alphaFor(id, base))) : base);
  const mixN = (cur: number, target: number) => (alpha >= 1 ? target : cur + (target - cur) * alpha);
  const mixA = (cur: number, target: number) => (alpha >= 1 ? target : cur + wrapAngle(target - cur) * alpha);

  if (doRelative) for (const [boneName, tl] of Object.entries(anim.bones)) {
    const bone = skeleton.findBone(boneName);
    if (!bone) continue;
    if (tl.rotate && tl.rotate.length) {
      alpha = aOf(`bone:${boneName}:rotate`);
      const r = evalRotate(tl.rotate, t);
      bone.rotation = add ? bone.rotation + r * alpha : mixA(bone.rotation, bone.data.rotation + r);
    }
    if (tl.translate && tl.translate.length) {
      alpha = aOf(`bone:${boneName}:translate`);
      const v = evalXY(tl.translate, t, { x: 0, y: 0 });
      if (add) {
        bone.x += v.x * alpha;
        bone.y += v.y * alpha;
      } else {
        bone.x = mixN(bone.x, bone.data.x + v.x);
        bone.y = mixN(bone.y, bone.data.y + v.y);
      }
    }
    if (tl.scale && tl.scale.length) {
      alpha = aOf(`bone:${boneName}:scale`);
      const v = evalXY(tl.scale, t, { x: 1, y: 1 });
      if (add) {
        bone.scaleX *= 1 + (v.x - 1) * alpha;
        bone.scaleY *= 1 + (v.y - 1) * alpha;
      } else {
        bone.scaleX = mixN(bone.scaleX, bone.data.scaleX * v.x);
        bone.scaleY = mixN(bone.scaleY, bone.data.scaleY * v.y);
      }
    }
    if (tl.shear && tl.shear.length) {
      alpha = aOf(`bone:${boneName}:shear`);
      const v = evalXY(tl.shear, t, { x: 0, y: 0 });
      if (add) {
        bone.shearX += v.x * alpha;
        bone.shearY += v.y * alpha;
      } else {
        bone.shearX = mixN(bone.shearX, (bone.data.shearX ?? 0) + v.x);
        bone.shearY = mixN(bone.shearY, (bone.data.shearY ?? 0) + v.y);
      }
    }
  }

  for (const [slotName, tl] of Object.entries(anim.slots)) {
    const slot = skeleton.findSlot(slotName);
    if (!slot) continue;
    if (doAbsolute && tl.attachment && discrete) {
      const name = evalAttachment(tl.attachment, t);
      // deform offsets belong to one attachment: a switch drops them (a later deform key of the new mesh re-creates them)
      if (name !== undefined && name !== slot.attachment) { slot.attachment = name; slot.deform = null; }
    }
    if (doAbsolute && tl.color && tl.color.length) {
      alpha = aOf(`slot:${slotName}:color`);
      const c = evalColor(tl.color, t);
      if (c) slot.color = alpha >= 1 ? c : lerpColor(slot.color, c, alpha);
    }
    if (doAbsolute && tl.dark && tl.dark.length) {
      alpha = aOf(`slot:${slotName}:dark`);
      const c = evalColor(tl.dark, t);
      if (c) {
        const cur = slot.darkColor ?? { r: 0, g: 0, b: 0, a: 1 };
        const next = alpha >= 1 ? c : lerpColor(cur, c, alpha);
        slot.darkColor = next.r <= 0.002 && next.g <= 0.002 && next.b <= 0.002 ? null : { ...next, a: 1 };
      }
    }
    if (doAbsolute && tl.sequence && tl.sequence.length && discrete) {
      const att = skeleton.getAttachment(slot);
      const seq = att && (att.type === 'region' || att.type === 'mesh') ? att.sequence : undefined;
      if (seq) {
        const idx = evalSequence(tl.sequence, t, seq.images.length);
        if (idx !== null) slot.sequenceIndex = idx;
      }
    }
    // deform is a relative channel (offsets from the mesh): 'add' layers it, 'replace' blends toward it
    if (doRelative && tl.deform && slot.attachment && tl.deform[slot.attachment]) {
      const att = skeleton.getAttachment(slot);
      if (isVertexAttachment(att)) {
        alpha = aOf(`deform:${slotName}:${slot.attachment}`);
        const n = att.vertices.length / 2;
        const target = evalDeform(tl.deform[slot.attachment], t, n);
        if (target) {
          // an array of another size belongs to a previous attachment: never add onto it
          const prior = slot.deform && slot.deform.length === n * 2 ? slot.deform : new Array(n * 2).fill(0);
          if (add) slot.deform = prior.map((v, i) => v + (target[i] ?? 0) * alpha);
          else if (alpha >= 1 || !slot.deform || slot.deform.length !== n * 2) slot.deform = alpha >= 1 ? target : target.map((v) => v * alpha);
          else slot.deform = slot.deform.map((v, i) => v + ((target[i] ?? 0) - v) * alpha);
        }
      }
    }
  }

  if (doAbsolute && anim.drawOrder && discrete) {
    const order = evalDrawOrder(anim.drawOrder, t);
    if (order !== undefined) skeleton.setDrawOrder(order);
  }

  if (doAbsolute && anim.ik) {
    for (const [name, keys] of Object.entries(anim.ik)) {
      const c = skeleton.findIk(name);
      const v = c && evalIk(keys, t);
      if (c && v) {
        alpha = aOf(`ik:${name}`);
        c.mix = mixN(c.mix, v.mix);
        if (alpha >= 0.5) c.bendPositive = v.bendPositive;
      }
    }
  }
  if (doAbsolute && anim.transform) {
    for (const [name, keys] of Object.entries(anim.transform)) {
      const c = skeleton.findTransform(name);
      const v = c && evalTransform(keys, t);
      if (c && v) {
        alpha = aOf(`transform:${name}`);
        c.rotateMix = mixN(c.rotateMix, v.rotateMix);
        c.translateMix = mixN(c.translateMix, v.translateMix);
        c.scaleMix = mixN(c.scaleMix, v.scaleMix);
      }
    }
  }
  if (doAbsolute && anim.sliders) {
    for (const [name, keys] of Object.entries(anim.sliders)) {
      const c = skeleton.findSlider(name);
      const v = c && evalSlider(keys, t);
      if (c && v) {
        alpha = aOf(`slider:${name}`);
        c.value = mixN(c.value, v.value);
        c.mix = mixN(c.mix, v.mix);
      }
    }
  }
  if (doAbsolute && anim.physics) {
    for (const [name, keys] of Object.entries(anim.physics)) {
      const c = skeleton.findPhysics(name);
      if (!c) continue;
      alpha = aOf(`physics:${name}`);
      const v = evalPhysics(keys, t);
      if (v !== null) c.mix = mixN(c.mix, v);
      // a reset key fires while the playhead sits on it (within half a frame at 60 fps)
      const i = findFrame(keys, t);
      if (i >= 0 && keys[i].reset && Math.abs(keys[i].time - t) < 1 / 120) c.requestReset();
    }
  }
  if (doAbsolute && anim.distance) {
    for (const [name, keys] of Object.entries(anim.distance)) {
      const c = skeleton.findDistance(name);
      const v = c && evalDistance(keys, t);
      if (c && v !== null && v !== undefined) { alpha = aOf(`distance:${name}`); c.mix = mixN(c.mix, v); }
    }
  }
  if (doAbsolute && anim.path) {
    for (const [name, tl] of Object.entries(anim.path)) {
      const c = skeleton.findPath(name);
      if (!c) continue;
      alpha = aOf(`path:${name}`);
      if (tl.position?.length) c.position = mixN(c.position, evalValue(tl.position, t, c.data.position));
      if (tl.spacing?.length) c.spacing = mixN(c.spacing, evalValue(tl.spacing, t, c.data.spacing));
      if (tl.mix?.length) {
        const v = evalPathMix(tl.mix, t);
        if (v) {
          c.rotateMix = mixN(c.rotateMix, v.rotateMix);
          c.translateMix = mixN(c.translateMix, v.translateMix);
        }
      }
    }
  }
}

/** Pose the skeleton at `time` of `anim` (or setup pose when anim is null). */
export function poseSkeleton(skeleton: Skeleton, anim: AnimationData | null, time: number, loop = false, physics: PhysicsMode = 'update') {
  skeleton.setToSetupPose();
  if (anim) applyAnimation(skeleton, anim, time, loop);
  skeleton.updateWorldTransform(physics);
}
