import { apply, compose, invert, matRotation, matScale, RAD2DEG, wrapAngle, type Mat } from './math';
import { pathPoint, samplePath } from './path';
import type { Bone, Skeleton, Slot } from './skeleton';
import type { DistanceConstraintData, PathConstraintData, PhysicsConstraintData, TransformConstraintData } from './types';

/** World-space decomposition of a bone matrix (keeps the sign of scaleY for flips). */
export function decompose(m: Mat): { x: number; y: number; rotation: number; scaleX: number; scaleY: number } {
  const s = matScale(m);
  const det = m.a * m.d - m.b * m.c;
  return { x: m.tx, y: m.ty, rotation: matRotation(m), scaleX: s.x, scaleY: det < 0 ? -s.y : s.y };
}

/**
 * Decomposition that also recovers the skew: `shear` is the angle (degrees) the Y axis deviates from
 * the perpendicular of the X axis, so `compose(x, y, rotation, sx, sy, 0, shear)` rebuilds the matrix.
 */
export function decomposeFull(m: Mat): { x: number; y: number; rotation: number; scaleX: number; scaleY: number; shear: number } {
  const d = decompose(m);
  // y axis direction as composed: c = -sin(ry)·sy, d = cos(ry)·sy  (sy signed)
  const sy = d.scaleY;
  const ry = sy === 0 ? d.rotation : Math.atan2(-m.c / sy, m.d / sy) * RAD2DEG;
  return { ...d, shear: wrapAngle(ry - d.rotation) };
}

/** Overwrite a bone's world matrix (optionally with skew) and refresh its descendants. */
function setWorld(bone: Bone, x: number, y: number, rotation: number, scaleX: number, scaleY: number, shear = 0) {
  bone.world = compose(x, y, rotation, scaleX, scaleY, 0, shear);
  bone.updateWorldChildren();
}

const clampTo = (v: number, range?: [number, number]) => (range ? Math.min(range[1], Math.max(range[0], v)) : v);

// ---------------------------------------------------------------------------

export class TransformConstraint {
  rotateMix: number;
  translateMix: number;
  scaleMix: number;
  shearMix: number;

  constructor(public data: TransformConstraintData, public bones: Bone[], public target: Bone) {
    this.rotateMix = data.rotateMix;
    this.translateMix = data.translateMix;
    this.scaleMix = data.scaleMix;
    this.shearMix = data.shearMix ?? 0;
  }

  setToSetup() {
    this.rotateMix = this.data.rotateMix;
    this.translateMix = this.data.translateMix;
    this.scaleMix = this.data.scaleMix;
    this.shearMix = this.data.shearMix ?? 0;
  }

  apply() {
    const { rotateMix, translateMix, scaleMix, shearMix } = this;
    if (rotateMix <= 0 && translateMix <= 0 && scaleMix <= 0 && shearMix <= 0) return;
    const d = this.data;
    if (d.local) return this.applyLocal();
    if (d.relative) return this.applyRelativeWorld();
    const L = d.limits;
    const t = decomposeFull(this.target.world);
    const offset = apply(this.target.world, d.offsetX, d.offsetY);
    const tx = clampTo(offset.x, L?.x);
    const ty = clampTo(offset.y, L?.y);
    const tr = clampTo(t.rotation + d.offsetRotation, L?.rotation);
    const tsx = clampTo(t.scaleX + d.offsetScaleX, L?.scaleX);
    const tsy = clampTo(t.scaleY + d.offsetScaleY, L?.scaleY);
    for (const bone of this.bones) {
      const b = decomposeFull(bone.world);
      let rotation = b.rotation;
      if (rotateMix > 0) rotation += wrapAngle(tr - b.rotation) * rotateMix;
      let x = b.x;
      let y = b.y;
      if (translateMix > 0) {
        x += (tx - b.x) * translateMix;
        y += (ty - b.y) * translateMix;
      }
      let sx = b.scaleX;
      let sy = b.scaleY;
      if (scaleMix > 0) {
        sx += (tsx - b.scaleX) * scaleMix;
        sy += (tsy - b.scaleY) * scaleMix;
      }
      const shear = shearMix > 0 ? b.shear + wrapAngle(t.shear - b.shear) * shearMix : b.shear;
      setWorld(bone, x, y, rotation, sx, sy, shear);
    }
  }

  /** relative + world: add the target's world rotation/position/scale (plus offsets) scaled by the mixes. */
  private applyRelativeWorld() {
    const { rotateMix, translateMix, scaleMix, shearMix } = this;
    const d = this.data;
    const L = d.limits;
    const t = decomposeFull(this.target.world);
    const tx = clampTo(t.x + d.offsetX, L?.x);
    const ty = clampTo(t.y + d.offsetY, L?.y);
    const tr = clampTo(t.rotation + d.offsetRotation, L?.rotation);
    const tsx = clampTo(t.scaleX + d.offsetScaleX, L?.scaleX);
    const tsy = clampTo(t.scaleY + d.offsetScaleY, L?.scaleY);
    for (const bone of this.bones) {
      const b = decomposeFull(bone.world);
      const rotation = b.rotation + tr * rotateMix;
      const x = b.x + tx * translateMix;
      const y = b.y + ty * translateMix;
      const sx = b.scaleX * (1 + (tsx - 1) * scaleMix);
      const sy = b.scaleY * (1 + (tsy - 1) * scaleMix);
      setWorld(bone, x, y, rotation, sx, sy, b.shear + t.shear * shearMix);
    }
  }

  /** local: read the target's local transform and write the bones' local transforms. */
  private applyLocal() {
    const { rotateMix, translateMix, scaleMix, shearMix } = this;
    const d = this.data;
    const L = d.limits;
    const t = this.target;
    const tx = clampTo(t.x + d.offsetX, L?.x);
    const ty = clampTo(t.y + d.offsetY, L?.y);
    const tr = clampTo(t.rotation + d.offsetRotation, L?.rotation);
    const tsx = clampTo(t.scaleX + d.offsetScaleX, L?.scaleX);
    const tsy = clampTo(t.scaleY + d.offsetScaleY, L?.scaleY);
    for (const bone of this.bones) {
      if (d.relative) {
        bone.rotation += tr * rotateMix;
        bone.x += tx * translateMix;
        bone.y += ty * translateMix;
        bone.scaleX *= 1 + (tsx - 1) * scaleMix;
        bone.scaleY *= 1 + (tsy - 1) * scaleMix;
        bone.shearX += t.shearX * shearMix;
        bone.shearY += t.shearY * shearMix;
      } else {
        bone.rotation += wrapAngle(tr - bone.rotation) * rotateMix;
        bone.x += (tx - bone.x) * translateMix;
        bone.y += (ty - bone.y) * translateMix;
        bone.scaleX += (tsx - bone.scaleX) * scaleMix;
        bone.scaleY += (tsy - bone.scaleY) * scaleMix;
        bone.shearX += (t.shearX - bone.shearX) * shearMix;
        bone.shearY += (t.shearY - bone.shearY) * shearMix;
      }
      bone.updateWorldRecursive();
    }
  }
}

// ---------------------------------------------------------------------------

/** Keep `bone` closer than / further than / exactly at `distance` from `target` (world space). */
export class DistanceConstraint {
  mix: number;

  constructor(public data: DistanceConstraintData, public bone: Bone, public target: Bone) {
    this.mix = data.mix;
  }

  setToSetup() {
    this.mix = this.data.mix;
  }

  apply() {
    const mix = this.mix;
    if (mix <= 0) return;
    const d = this.data;
    const bw = this.bone.world;
    const tw = this.target.world;
    let dx = bw.tx - tw.tx;
    let dy = bw.ty - tw.ty;
    let dist = Math.hypot(dx, dy);
    if (dist < 1e-6) {
      // coincident: push along the target's +X axis
      const s = Math.hypot(tw.a, tw.b) || 1;
      dx = tw.a / s;
      dy = tw.b / s;
      dist = 1;
      if (d.mode === 'closer') return;
    }
    let want = dist;
    switch (d.mode) {
      case 'closer': want = Math.min(dist, d.distance); break;
      case 'further': want = Math.max(dist, d.distance); break;
      case 'exact': want = d.distance; break;
    }
    if (Math.abs(want - dist) < 1e-9) return;
    const k = want / dist;
    const nx = tw.tx + dx * k;
    const ny = tw.ty + dy * k;
    this.bone.world = { ...bw, tx: bw.tx + (nx - bw.tx) * mix, ty: bw.ty + (ny - bw.ty) * mix };
    this.bone.updateWorldChildren();
  }
}

// ---------------------------------------------------------------------------

/**
 * Runtime spring/pendulum on one bone. Rotation: the bone tip is a Verlet particle pulled toward
 * the animated tip; translation: a lag offset driven by the bone origin's world motion (inertia).
 * Coefficients are per-frame fractions at 60 fps so they behave the same at any frame rate.
 */
export class PhysicsConstraint {
  mix: number;
  /** Runtime agitation (reactions): 1 = as authored; >1 swings more (less pull-back, more lag); 0 = frozen to the pose. */
  intensity = 1;
  private inited = false;
  private px = 0;
  private py = 0;
  private ppx = 0;
  private ppy = 0;
  private ox = 0;
  private oy = 0;
  private opx = 0;
  private opy = 0;
  private lastX = 0;
  private lastY = 0;
  private pendingReset = false;

  constructor(public data: PhysicsConstraintData, public bone: Bone) {
    this.mix = data.mix;
  }

  setToSetup() {
    this.mix = this.data.mix;
    // `intensity` is runtime state owned by the player's reaction, not part of the pose: it survives setToSetupPose()
  }

  /** Forget the simulation state (next apply starts at rest). */
  reset() {
    this.inited = false;
    this.pendingReset = false;
  }

  /** Mark for reset on the next step (used by timeline reset keys). */
  requestReset() {
    this.pendingReset = true;
  }

  apply(dt: number) {
    const d = this.data;
    const bone = this.bone;
    if (this.mix <= 0) return;
    if (this.pendingReset) this.reset();
    const len = Math.max(bone.data.length, 1);
    const parentWorld = bone.parent ? bone.parent.world : IDENTITY;
    bone.updateWorld();
    const ox = bone.world.tx;
    const oy = bone.world.ty;
    const q = apply(bone.world, len, 0);
    if (!this.inited) {
      this.px = this.ppx = q.x;
      this.py = this.ppy = q.y;
      this.ox = this.oy = this.opx = this.opy = 0;
      this.lastX = ox;
      this.lastY = oy;
      this.inited = true;
    }
    if (dt > 0) {
      const frames = dt * 60;
      const k = Math.max(0, this.intensity);
      const retention = k === 0 ? 0 : Math.pow(Math.max(0, Math.min(1, d.damping)), frames);
      const pull = k === 0 ? 1 : 1 - Math.pow(1 - Math.max(0, Math.min(1, d.strength / k)), frames);
      const inertia = Math.max(0, Math.min(1, d.inertia * k));
      const ax = (d.wind / Math.max(d.mass, 1e-3)) * dt * dt;
      const ay = (-d.gravity / Math.max(d.mass, 1e-3)) * dt * dt;
      // rotation: pendulum tip
      if (d.rotate > 0) {
        let nx = this.px + (this.px - this.ppx) * retention + (q.x - this.px) * pull + ax;
        let ny = this.py + (this.py - this.ppy) * retention + (q.y - this.py) * pull + ay;
        const dx = nx - ox;
        const dy = ny - oy;
        const dist = Math.hypot(dx, dy) || 1e-6;
        nx = ox + (dx / dist) * len;
        ny = oy + (dy / dist) * len;
        this.ppx = this.px;
        this.ppy = this.py;
        this.px = nx;
        this.py = ny;
      }
      // translation: lag behind the origin's motion
      if (d.x > 0 || d.y > 0) {
        const mx = ox - this.lastX;
        const my = oy - this.lastY;
        const vx = (this.ox - this.opx) * retention;
        const vy = (this.oy - this.opy) * retention;
        this.opx = this.ox;
        this.opy = this.oy;
        this.ox = this.ox + vx - this.ox * pull - mx * inertia + ax;
        this.oy = this.oy + vy - this.oy * pull - my * inertia + ay;
      }
      this.lastX = ox;
      this.lastY = oy;
    }
    // apply rotation offset (in the parent's local space so flips are handled)
    if (d.rotate > 0) {
      const inv = invert(parentWorld);
      const lq = apply(inv, q.x, q.y);
      const lp = apply(inv, this.px, this.py);
      const rest = Math.atan2(lq.y - bone.y, lq.x - bone.x) * RAD2DEG;
      let off = wrapAngle(Math.atan2(lp.y - bone.y, lp.x - bone.x) * RAD2DEG - rest);
      if (Math.abs(off) > d.limit) {
        off = Math.sign(off) * d.limit;
        const a = (rest + off) / RAD2DEG;
        const w = apply(parentWorld, bone.x + Math.cos(a) * len, bone.y + Math.sin(a) * len);
        this.px = w.x;
        this.py = w.y;
      }
      bone.rotation += off * d.rotate * this.mix;
    }
    if (d.x > 0 || d.y > 0) {
      // translate in world space: convert the world offset into the parent's local space
      const inv = invert(parentWorld);
      const o = apply(inv, this.ox * d.x * this.mix, this.oy * d.y * this.mix);
      const z = apply(inv, 0, 0);
      bone.x += o.x - z.x;
      bone.y += o.y - z.y;
    }
    bone.updateWorldRecursive();
  }
}

const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

// ---------------------------------------------------------------------------

export class PathConstraint {
  position: number;
  spacing: number;
  rotateMix: number;
  translateMix: number;

  constructor(public data: PathConstraintData, public bones: Bone[], public target: Slot) {
    this.position = data.position;
    this.spacing = data.spacing;
    this.rotateMix = data.rotateMix;
    this.translateMix = data.translateMix;
  }

  setToSetup() {
    this.position = this.data.position;
    this.spacing = this.data.spacing;
    this.rotateMix = this.data.rotateMix;
    this.translateMix = this.data.translateMix;
  }

  apply(skeleton: Skeleton) {
    const { rotateMix, translateMix } = this;
    if ((rotateMix <= 0 && translateMix <= 0) || this.bones.length === 0) return;
    const att = skeleton.getAttachment(this.target);
    if (!att || att.type !== 'path' || att.vertices.length < 4) return;

    // path in world space
    const m = this.target.bone.world;
    const world = new Float32Array(att.vertices.length);
    for (let i = 0; i < att.vertices.length; i += 2) {
      const p = apply(m, att.vertices[i], att.vertices[i + 1]);
      world[i] = p.x;
      world[i + 1] = p.y;
    }
    const path = samplePath(world, att.closed);
    if (path.total <= 0) return;

    const d = this.data;
    const total = path.total;
    const boneLen = (b: Bone) => Math.abs(b.data.length * matScale(b.world).x);
    let pos = d.positionMode === 'percent' ? this.position * total : this.position;
    const spacingFor = (b: Bone) => {
      switch (d.spacingMode) {
        case 'length':
          return boneLen(b) + this.spacing;
        case 'fixed':
          return this.spacing;
        case 'percent':
          return this.spacing * total;
      }
    };

    const n = this.bones.length;
    for (let i = 0; i < n; i++) {
      const bone = this.bones[i];
      const cur = decomposeFull(bone.world);
      const p = pathPoint(path, pos);
      let rotation = p.angle + d.offsetRotation;
      let scaleX = cur.scaleX;
      if (d.rotateMode !== 'tangent') {
        const len = boneLen(bone);
        const next = pathPoint(path, pos + (d.rotateMode === 'chain' ? len : spacingFor(bone)));
        const dx = next.x - p.x;
        const dy = next.y - p.y;
        rotation = (Math.atan2(dy, dx) * 180) / Math.PI + d.offsetRotation;
        if (d.rotateMode === 'chainScale' && bone.data.length > 0) {
          const dist = Math.hypot(dx, dy);
          scaleX = (dist / bone.data.length) * (cur.scaleX < 0 ? -1 : 1);
        }
      }
      const x = cur.x + (p.x - cur.x) * translateMix;
      const y = cur.y + (p.y - cur.y) * translateMix;
      const rot = cur.rotation + wrapAngle(rotation - cur.rotation) * rotateMix;
      const sx = cur.scaleX + (scaleX - cur.scaleX) * rotateMix;
      setWorld(bone, x, y, rot, sx, cur.scaleY, cur.shear);
      pos += spacingFor(bone);
    }
  }
}
