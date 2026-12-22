import type { Attachment, BoneData, IkConstraintData, PointAttachment, SkeletonData, SliderData, SlotData } from './types';
import { apply, compose, identity, matRotation, matScale, mul, parseColor, type Color, type Mat } from './math';
import { applyIk1, applyIk2 } from './ik';
import { DistanceConstraint, PathConstraint, PhysicsConstraint, TransformConstraint } from './constraints';
import { pointInPolygon } from './mesh';
import { applyAnimation } from './animation';

export type PhysicsMode = 'none' | 'pose' | 'update' | 'reset';

export class Bone {
  parent: Bone | null = null;
  children: Bone[] = [];
  x = 0;
  y = 0;
  rotation = 0;
  scaleX = 1;
  scaleY = 1;
  shearX = 0;
  shearY = 0;
  world: Mat = identity();

  constructor(public data: BoneData) {
    this.setToSetup();
  }

  setToSetup() {
    this.x = this.data.x;
    this.y = this.data.y;
    this.rotation = this.data.rotation;
    this.scaleX = this.data.scaleX;
    this.scaleY = this.data.scaleY;
    this.shearX = this.data.shearX ?? 0;
    this.shearY = this.data.shearY ?? 0;
  }

  get local(): Mat {
    return compose(this.x, this.y, this.rotation, this.scaleX, this.scaleY, this.shearX, this.shearY);
  }

  updateWorld() {
    if (!this.parent) {
      this.world = this.local;
      return;
    }
    const inhRot = this.data.inheritRotation !== false;
    const inhScale = this.data.inheritScale !== false;
    const pw = this.parent.world;
    if (inhRot && inhScale) {
      this.world = mul(pw, this.local);
      return;
    }
    // Position always follows the parent; only the orientation part drops the non-inherited components
    // (the parent's skew is dropped as well).
    const pos = apply(pw, this.x, this.y);
    const s = matScale(pw);
    const det = pw.a * pw.d - pw.b * pw.c;
    const sy = det < 0 ? -s.y : s.y;
    const parentOrient = compose(0, 0, inhRot ? matRotation(pw) : 0, inhScale ? s.x : 1, inhScale ? sy : 1);
    const localOrient = compose(0, 0, this.rotation, this.scaleX, this.scaleY, this.shearX, this.shearY);
    const m = mul(parentOrient, localOrient);
    this.world = { a: m.a, b: m.b, c: m.c, d: m.d, tx: pos.x, ty: pos.y };
  }

  /** Recompute this bone and all descendants. */
  updateWorldRecursive() {
    this.updateWorld();
    for (const c of this.children) c.updateWorldRecursive();
  }

  /** Recompute only descendants (after this bone's world matrix was set directly). */
  updateWorldChildren() {
    for (const c of this.children) c.updateWorldRecursive();
  }
}

export class Slot {
  attachment: string | null;
  /** Active deform offsets for the current attachment (from deform timelines), or null. */
  deform: number[] | null = null;
  color: Color;
  /** Additive dark tint, or null when black (no effect). */
  darkColor: Color | null;
  /** Frame index override for a sequence attachment (null = the sequence's setupIndex). */
  sequenceIndex: number | null = null;
  constructor(public data: SlotData, public bone: Bone) {
    this.attachment = data.attachment;
    this.color = parseColor(data.color);
    this.darkColor = darkOf(data.darkColor);
  }
  setToSetup() {
    this.attachment = this.data.attachment;
    this.deform = null;
    this.color = parseColor(this.data.color);
    this.darkColor = darkOf(this.data.darkColor);
    this.sequenceIndex = null;
  }
}

function darkOf(hex: string | undefined): Color | null {
  if (!hex) return null;
  const c = parseColor(hex);
  return c.r <= 0.002 && c.g <= 0.002 && c.b <= 0.002 ? null : { ...c, a: 1 };
}

export class Slider {
  value: number;
  mix: number;
  constructor(public data: SliderData) {
    this.value = data.value;
    this.mix = data.mix;
  }
  setToSetup() {
    this.value = this.data.value;
    this.mix = this.data.mix;
  }
}

export class IkConstraint {
  mix: number;
  bendPositive: boolean;
  constructor(public data: IkConstraintData, public bones: Bone[], public target: Bone) {
    this.mix = data.mix;
    this.bendPositive = data.bendPositive;
  }
  setToSetup() {
    this.mix = this.data.mix;
    this.bendPositive = this.data.bendPositive;
  }
  apply() {
    if (this.mix <= 0) return;
    const tx = this.target.world.tx;
    const ty = this.target.world.ty;
    if (this.bones.length === 1) applyIk1(this.bones[0], tx, ty, this.mix);
    else if (this.bones.length === 2) applyIk2(this.bones[0], this.bones[1], tx, ty, this.bendPositive, this.mix, this.data.stretch, this.data.softness);
  }
}

/**
 * Runtime instance of a skeleton: holds the current pose and world transforms.
 * Shared by every renderer.
 */
export type ConstraintKind = 'ik' | 'transform' | 'path' | 'physics' | 'distance';
export const CONSTRAINT_KINDS: readonly ConstraintKind[] = ['ik', 'transform', 'path', 'physics', 'distance'];

export class Skeleton {
  bones: Bone[] = []; // parents always before children
  slots: Slot[] = []; // setup draw order
  /** Current draw order (back to front). */
  drawOrder: Slot[] = [];
  ik: IkConstraint[] = [];
  transform: TransformConstraint[] = [];
  path: PathConstraint[] = [];
  physics: PhysicsConstraint[] = [];
  distance: DistanceConstraint[] = [];
  sliders: Slider[] = [];
  /** Seconds to advance physics on the next updateWorldTransform('update'). */
  deltaTime = 0;
  private _skin: string | null = null;
  /** Bones inactive under the current skin (listed in another skin's rig). */
  private inactiveBones = new Set<string>();
  private inactiveConstraints = new Set<string>();
  private boneMap = new Map<string, Bone>();
  private slotMap = new Map<string, Slot>();
  private ikMap = new Map<string, IkConstraint>();
  private transformMap = new Map<string, TransformConstraint>();
  private pathMap = new Map<string, PathConstraint>();
  private physicsMap = new Map<string, PhysicsConstraint>();
  private distanceMap = new Map<string, DistanceConstraint>();
  private sliderMap = new Map<string, Slider>();

  constructor(public data: SkeletonData) {
    this.rebuild();
  }

  /** Active skin name or null for the default skin only. */
  get skin(): string | null {
    return this._skin;
  }
  set skin(name: string | null) {
    this._skin = name;
    this.refreshSkinRig();
  }

  /** Recompute which bones/constraints are disabled by skin rigs (call after editing data.skinRig). */
  refreshSkinRig() {
    this.inactiveBones.clear();
    this.inactiveConstraints.clear();
    for (const [skinName, rig] of Object.entries(this.data.skinRig ?? {})) {
      if (skinName === this._skin) continue;
      for (const b of rig.bones ?? []) this.inactiveBones.add(b);
      for (const k of CONSTRAINT_KINDS) for (const c of rig[k] ?? []) this.inactiveConstraints.add(`${k}:${c}`);
    }
    // a bone claimed by the active skin is always active
    const own = this.data.skinRig?.[this._skin ?? ''];
    for (const b of own?.bones ?? []) this.inactiveBones.delete(b);
    for (const k of CONSTRAINT_KINDS) for (const c of own?.[k] ?? []) this.inactiveConstraints.delete(`${k}:${c}`);
  }

  isBoneActive(name: string): boolean {
    return !this.inactiveBones.has(name);
  }

  isConstraintActive(kind: ConstraintKind, name: string): boolean {
    return !this.inactiveConstraints.has(`${kind}:${name}`);
  }

  rebuild() {
    this.bones = [];
    this.boneMap.clear();
    this.slotMap.clear();
    this.ikMap.clear();
    this.transformMap.clear();
    this.pathMap.clear();
    this.physicsMap.clear();
    this.distanceMap.clear();
    this.sliderMap.clear();

    const pending = new Map<string, BoneData>(this.data.bones.map((b) => [b.name, b]));
    const visit = (bd: BoneData) => {
      if (!pending.delete(bd.name)) return;
      const bone = new Bone(bd);
      if (bd.parent) {
        let parent = this.boneMap.get(bd.parent);
        if (!parent) {
          const pd = this.data.bones.find((b) => b.name === bd.parent);
          if (pd) {
            visit(pd);
            parent = this.boneMap.get(bd.parent);
          }
        }
        if (parent) {
          bone.parent = parent;
          parent.children.push(bone);
        }
      }
      this.bones.push(bone);
      this.boneMap.set(bd.name, bone);
    };
    for (const bd of this.data.bones) visit(bd);

    this.slots = this.data.slots.map((sd) => {
      const bone = this.boneMap.get(sd.bone) ?? this.bones[0];
      const slot = new Slot(sd, bone);
      this.slotMap.set(sd.name, slot);
      return slot;
    });
    this.drawOrder = this.slots.slice();

    this.ik = [];
    for (const ikd of this.data.ik ?? []) {
      const bones = ikd.bones.map((n) => this.boneMap.get(n)).filter((b): b is Bone => !!b);
      const target = this.boneMap.get(ikd.target);
      if (!target || bones.length === 0 || bones.length !== ikd.bones.length) continue;
      const c = new IkConstraint(ikd, bones, target);
      this.ik.push(c);
      this.ikMap.set(ikd.name, c);
    }
    this.transform = [];
    for (const td of this.data.transform ?? []) {
      const bones = td.bones.map((n) => this.boneMap.get(n)).filter((b): b is Bone => !!b);
      const target = this.boneMap.get(td.target);
      if (!target || bones.length === 0) continue;
      const c = new TransformConstraint(td, bones, target);
      this.transform.push(c);
      this.transformMap.set(td.name, c);
    }
    this.path = [];
    for (const pd of this.data.path ?? []) {
      const bones = pd.bones.map((n) => this.boneMap.get(n)).filter((b): b is Bone => !!b);
      const target = this.slotMap.get(pd.target);
      if (!target || bones.length === 0) continue;
      const c = new PathConstraint(pd, bones, target);
      this.path.push(c);
      this.pathMap.set(pd.name, c);
    }
    this.physics = [];
    for (const pd of this.data.physics ?? []) {
      const bone = this.boneMap.get(pd.bone);
      if (!bone) continue;
      const c = new PhysicsConstraint(pd, bone);
      this.physics.push(c);
      this.physicsMap.set(pd.name, c);
    }
    this.distance = [];
    for (const dd of this.data.distance ?? []) {
      const bone = this.boneMap.get(dd.bone);
      const target = this.boneMap.get(dd.target);
      if (!bone || !target) continue;
      const c = new DistanceConstraint(dd, bone, target);
      this.distance.push(c);
      this.distanceMap.set(dd.name, c);
    }
    this.sliders = [];
    for (const sd of this.data.sliders ?? []) {
      const c = new Slider(sd);
      this.sliders.push(c);
      this.sliderMap.set(sd.name, c);
    }
    this.refreshSkinRig();
    this.updateWorldTransform('none');
  }

  findBone(name: string): Bone | undefined {
    return this.boneMap.get(name);
  }

  findSlot(name: string): Slot | undefined {
    return this.slotMap.get(name);
  }

  findIk(name: string): IkConstraint | undefined {
    return this.ikMap.get(name);
  }

  findTransform(name: string): TransformConstraint | undefined {
    return this.transformMap.get(name);
  }

  findPath(name: string): PathConstraint | undefined {
    return this.pathMap.get(name);
  }

  findPhysics(name: string): PhysicsConstraint | undefined {
    return this.physicsMap.get(name);
  }

  findDistance(name: string): DistanceConstraint | undefined {
    return this.distanceMap.get(name);
  }

  findSlider(name: string): Slider | undefined {
    return this.sliderMap.get(name);
  }

  /** Resolve the image to draw for a region/mesh attachment, honouring sequences. */
  imageFor(slot: Slot, att: { image: string; sequence?: { images: string[]; setupIndex: number } }): string {
    const seq = att.sequence;
    if (!seq || seq.images.length === 0) return att.image;
    const i = slot.sequenceIndex ?? seq.setupIndex;
    return seq.images[Math.min(seq.images.length - 1, Math.max(0, i))] ?? att.image;
  }

  /** World position + rotation of a point attachment (null when the slot has none). */
  getPoint(slotName: string, attachmentName?: string): { x: number; y: number; rotation: number } | null {
    const slot = this.slotMap.get(slotName);
    if (!slot) return null;
    const att = attachmentName ? this.getAttachmentByName(slotName, attachmentName) : this.getAttachment(slot);
    if (!att || att.type !== 'point') return null;
    return pointWorld(slot.bone.world, att);
  }

  /** Advance the physics clock; applied on the next updateWorldTransform('update'). */
  update(dt: number) {
    this.deltaTime += dt;
  }

  /** Attachment by name for a slot, looking in the active skin first, then the default skin. */
  getAttachmentByName(slotName: string, attachmentName: string): Attachment | undefined {
    if (this.skin) {
      const a = this.data.skins?.[this.skin]?.[slotName]?.[attachmentName];
      if (a) return a;
    }
    return this.data.attachments[slotName]?.[attachmentName];
  }

  getAttachment(slot: Slot): Attachment | undefined {
    if (!slot.attachment) return undefined;
    return this.getAttachmentByName(slot.data.name, slot.attachment);
  }

  /** Set the draw order from slot names; slots not listed keep their setup order at the end. */
  setDrawOrder(order: string[] | null) {
    if (!order) {
      this.drawOrder = this.slots.slice();
      return;
    }
    const seen = new Set<string>();
    const out: Slot[] = [];
    for (const name of order) {
      const s = this.slotMap.get(name);
      if (s && !seen.has(name)) {
        out.push(s);
        seen.add(name);
      }
    }
    for (const s of this.slots) if (!seen.has(s.data.name)) out.push(s);
    this.drawOrder = out;
  }

  setToSetupPose() {
    for (const b of this.bones) b.setToSetup();
    for (const s of this.slots) s.setToSetup();
    for (const c of this.ik) c.setToSetup();
    for (const c of this.transform) c.setToSetup();
    for (const c of this.path) c.setToSetup();
    for (const c of this.physics) c.setToSetup();
    for (const c of this.distance) c.setToSetup();
    for (const c of this.sliders) c.setToSetup();
    this.drawOrder = this.slots.slice();
  }

  /**
   * Compute world transforms: sliders -> bones -> IK -> transform -> path -> distance -> physics.
   * `physics`: 'update' steps simulations by the accumulated deltaTime, 'pose' applies their current
   * state without stepping, 'reset' clears them, 'none' skips them.
   */
  updateWorldTransform(physics: PhysicsMode = 'update') {
    for (const s of this.sliders) {
      if (s.mix <= 0) continue;
      const anim = this.data.animations[s.data.animation];
      if (!anim) continue;
      applyAnimation(this, anim, Math.min(1, Math.max(0, s.value)) * anim.duration, false, { alpha: s.mix });
    }
    for (const b of this.bones) b.updateWorld();
    for (const c of this.ik) {
      if (!this.isConstraintActive('ik', c.data.name)) continue;
      c.apply();
      for (const b of c.bones) b.updateWorldRecursive();
    }
    for (const c of this.transform) if (this.isConstraintActive('transform', c.data.name)) c.apply();
    for (const c of this.path) if (this.isConstraintActive('path', c.data.name)) c.apply(this);
    for (const c of this.distance) if (this.isConstraintActive('distance', c.data.name)) c.apply();
    if (physics !== 'none') {
      const dt = physics === 'update' ? this.deltaTime : 0;
      for (const c of this.physics) {
        if (!this.isConstraintActive('physics', c.data.name)) continue;
        if (physics === 'reset') c.reset();
        else c.apply(dt);
      }
    }
    this.deltaTime = 0;
  }

  /** World polygons of all visible bounding box attachments. */
  getBoundingBoxes(): { slot: Slot; vertices: Float32Array }[] {
    const out: { slot: Slot; vertices: Float32Array }[] = [];
    for (const slot of this.slots) {
      const att = this.getAttachment(slot);
      if (att?.type !== 'boundingbox') continue;
      const v = new Float32Array(att.vertices.length);
      for (let i = 0; i < att.vertices.length; i += 2) {
        const p = apply(slot.bone.world, att.vertices[i] + (slot.deform?.[i] ?? 0), att.vertices[i + 1] + (slot.deform?.[i + 1] ?? 0));
        v[i] = p.x;
        v[i + 1] = p.y;
      }
      out.push({ slot, vertices: v });
    }
    return out;
  }

  /** Names of slots whose bounding boxes contain the world point. */
  hitTest(x: number, y: number): string[] {
    const hits: string[] = [];
    for (const { slot, vertices } of this.getBoundingBoxes()) {
      const poly: [number, number][] = [];
      for (let i = 0; i < vertices.length; i += 2) poly.push([vertices[i], vertices[i + 1]]);
      if (poly.length >= 3 && pointInPolygon(x, y, poly)) hits.push(slot.data.name);
    }
    return hits;
  }
}

/** World position/rotation of a point attachment given its slot bone's world matrix. */
export function pointWorld(world: Mat, att: PointAttachment): { x: number; y: number; rotation: number } {
  const p = apply(world, att.x, att.y);
  return { x: p.x, y: p.y, rotation: matRotation(world) + att.rotation };
}
