// ---------------------------------------------------------------------------
// Procedural gestures use the bones present in each rig and scale with the character's height.
// Clips can also be retargeted by bone name and played through a shared state machine.
// ---------------------------------------------------------------------------
import { apply, matRotation, wrapAngle } from '../math';
import { Skeleton } from '../skeleton';
import type { AnimationData, BoneTimelines, Curve, SkeletonData, StateMachineData, TransitionData } from '../types';

const GESTURES = ['wave', 'head_tilt', 'cheer', 'slump', 'flinch', 'celebrate', 'transform'] as const;
export type MotionPreset = 'idle' | typeof GESTURES[number];
export const MOTION_PRESETS: MotionPreset[] = ['idle', ...GESTURES];

const EASE: Curve = [0.42, 0, 0.58, 1];
const r2 = (v: number) => Math.round(v * 100) / 100;

const ALIASES: Record<string, string[]> = {
  hips: ['hips', 'pelvis', 'root_hips'],
  torso: ['torso', 'chest', 'spine', 'body'],
  neck: ['neck'],
  head: ['head'],
  arm_upper_l: ['arm_upper_l', 'upper_arm_l', 'shoulder_l', 'arm_l'],
  arm_upper_r: ['arm_upper_r', 'upper_arm_r', 'shoulder_r', 'arm_r'],
  arm_lower_l: ['arm_lower_l', 'forearm_l'],
  arm_lower_r: ['arm_lower_r', 'forearm_r'],
  hand_l: ['hand_l'], hand_r: ['hand_r'],
  leg_upper_l: ['leg_upper_l', 'thigh_l', 'leg_l'], leg_upper_r: ['leg_upper_r', 'thigh_r', 'leg_r'],
  leg_lower_l: ['leg_lower_l', 'shin_l'], leg_lower_r: ['leg_lower_r', 'shin_r'],
  foot_l: ['foot_l'], foot_r: ['foot_r'],
  hair_back: ['hair_back', 'hair_back_1'],
};

/** Resolve canonical rig roles to the bones this document actually has (by alias, then by the part tree). */
export function rigBones(d: SkeletonData): Record<string, string> {
  const names = new Set(d.bones.map((b) => b.name));
  const out: Record<string, string> = {};
  for (const [role, aliases] of Object.entries(ALIASES)) {
    const matchedBone = aliases.find((a) => names.has(a));
    if (matchedBone) out[role] = matchedBone;
  }
  for (const p of d.parts?.items ?? []) {
    if (!p.bone || p.role === 'group') continue;
    const key = `${p.role}${p.side ? `_${p.side}` : ''}`;
    if (!out[key] && names.has(p.bone) && key in ALIASES) out[key] = p.bone;
  }
  return out;
}

/** Vertical extent of the rig (bone origins and tips) in world units; falls back to the source canvas. */
export function characterHeight(d: SkeletonData): number {
  const skel = new Skeleton(d);
  let minY = Infinity, maxY = -Infinity;
  for (const b of skel.bones) {
    const tip = apply(b.world, b.data.length, 0);
    minY = Math.min(minY, b.world.ty, tip.y); maxY = Math.max(maxY, b.world.ty, tip.y);
  }
  const h = maxY - minY;
  if (Number.isFinite(h) && h > 50) return h;
  return d.parts?.source?.height ?? 1000;
}

type KeyList = Array<[number, number]>;
type XYList = Array<[number, number, number]>;

function rot(tl: BoneTimelines, keys: KeyList, curve: Curve = EASE) {
  tl.rotate = keys.map(([time, value]) => ({ time: r2(time), value: r2(value), curve }));
}
function xy(tl: BoneTimelines, prop: 'translate' | 'scale' | 'shear', keys: XYList, curve: Curve = EASE) {
  tl[prop] = keys.map(([time, x, y]) => ({ time: r2(time), x: r2(x), y: r2(y), curve }));
}

/** Rotation delta (degrees, clamped) that would point `bone` toward a world angle. */
function deltaToWorldAngle(skel: Skeleton, bone: string, targetDeg: number, clamp: number): number {
  const b = skel.findBone(bone);
  if (!b) return 0;
  const cur = matRotation(b.world);
  const dlt = wrapAngle(targetDeg - cur);
  return Math.max(-clamp, Math.min(clamp, dlt));
}

/** Is the limb on the viewer's left of the torso (its tip x smaller than the torso x)? */
function screenLeft(skel: Skeleton, bone: string, torso: string | undefined): boolean {
  const b = skel.findBone(bone);
  if (!b) return true;
  const tip = apply(b.world, b.data.length, 0);
  const tx = torso ? skel.findBone(torso)?.world.tx ?? 0 : 0;
  return tip.x < tx;
}

export interface MotionResult { animation: string; preset: MotionPreset; duration: number; bones: string[]; skipped: string[]; ikOff: string[] }

/**
 * Key every IK constraint's mix to 0 for the whole clip. The procedural presets are FK clips:
 * with limb IK active the targets would pin hands and feet in place and undo the rotation keys,
 * and a hips jump would stretch the arms. Apps that want IK during a clip key the mix back on. Returns the names.
 */
export function disableIkInAnimation(d: SkeletonData, anim: AnimationData, constraints?: string[]): string[] {
  const names = constraints ?? d.ik.map((c) => c.name);
  if (!names.length) return [];
  anim.ik ??= {};
  for (const n of names) {
    const c = d.ik.find((x) => x.name === n);
    if (!c) continue;
    anim.ik[n] = [{ time: 0, mix: 0, bendPositive: c.bendPositive, curve: 'stepped' }];
  }
  return names;
}

/**
 * Build one preset animation for this rig. Amplitudes scale with the character height (1000 units = 1x).
 * Existing animations of the same name are replaced only with overwrite:true.
 */
export interface MotionPresetOptions {
  name?: string;
  overwrite?: boolean;
  ik?: 'off' | 'keep';
  /** Multiplies every rotate / translate offset of the clip (default 1). */
  strength?: number;
  /** Multiplies only the arm and hand rotations (default 1). */
  arms?: number;
}

export function applyMotionPreset(d: SkeletonData, preset: MotionPreset, o: MotionPresetOptions = {}): MotionResult {
  const name = o.name ?? preset;
  if (d.animations[name] && !o.overwrite) throw new Error(`animation "${name}" exists (pass overwrite:true)`);
  const rb = rigBones(d);
  const skel = new Skeleton(d);
  const k = characterHeight(d) / 1000;
  const anim: AnimationData = { duration: 1, bones: {}, slots: {} };
  const used: string[] = [];
  const skipped: string[] = [];
  const tl = (role: string): BoneTimelines | null => {
    const bone = rb[role];
    if (!bone) { skipped.push(role); return null; }
    used.push(bone);
    return (anim.bones[bone] ??= {});
  };
  const hasPhysics = (bone: string) => d.physics.some((p) => p.bone === bone);
  const armsRaise = (t0: number, tHold: number, tEnd: number, clamp = 120, outward = true) => {
    for (const side of ['l', 'r'] as const) {
      const bone = rb[`arm_upper_${side}`];
      if (!bone) { skipped.push(`arm_upper_${side}`); continue; }
      const left = screenLeft(skel, bone, rb.torso);
      const target = outward ? (left ? 125 : 55) : (left ? 100 : 80);
      const dlt = deltaToWorldAngle(skel, bone, target, clamp);
      used.push(bone);
      rot((anim.bones[bone] ??= {}), [[0, 0], [t0, dlt], [tHold, dlt], [tEnd, 0]]);
    }
  };
  const armsHang = (t0: number, tEnd: number, factor = 0.6) => {
    for (const side of ['l', 'r'] as const) {
      const bone = rb[`arm_upper_${side}`];
      if (!bone) continue;
      const dlt = deltaToWorldAngle(skel, bone, -90, 70) * factor;
      used.push(bone);
      rot((anim.bones[bone] ??= {}), [[0, 0], [t0, dlt], [tEnd, dlt]]);
    }
  };
  switch (preset) {
    case 'idle': {
      anim.duration = 2;
      const torso = tl('torso'); if (torso) xy(torso, 'scale', [[0, 1, 1], [1, 1.015, 1.03], [2, 1, 1]]);
      const head = tl('head'); if (head) rot(head, [[0, 0], [0.8, 2], [1.6, -1.5], [2, 0]]);
      const hips = tl('hips'); if (hips) xy(hips, 'translate', [[0, 0, 0], [1, 0, -3 * k], [2, 0, 0]]);
      const al = tl('arm_upper_l'); if (al) rot(al, [[0, 0], [1, 2.5], [2, 0]]);
      const ar = tl('arm_upper_r'); if (ar) rot(ar, [[0, 0], [1, -2.5], [2, 0]]);
      for (const role of ['hair_back']) {
        const bone = rb[role];
        if (!bone || hasPhysics(bone)) continue; // physics already moves it
        used.push(bone);
        rot((anim.bones[bone] ??= {}), [[0, 0], [1, 4], [2, 0]]);
      }
      break;
    }
    case 'wave': {
      // The shoulder leads. The elbow and wrist follow a little later on each sweep.
      const side = rb.arm_upper_r ? 'r' : 'l';
      const arm = rb[`arm_upper_${side}`];
      if (!arm) throw new Error('wave requires an upper arm');
      const left = screenLeft(skel, arm, rb.torso);
      const sign = left ? -1 : 1;
      const lift = deltaToWorldAngle(skel, arm, left ? 158 : 22, 115);
      const upper = tl(`arm_upper_${side}`)!;
      const lower = tl(`arm_lower_${side}`);
      const hand = tl(`hand_${side}`);
      const head = tl('head');
      const torso = tl('torso');
      anim.duration = 1.8;
      const sweep = lower ? 3 : 12;
      rot(upper, [[0, 0], [.12, -4 * sign], [.5, lift], [.72, lift + sweep * sign],
        [.94, lift - sweep * sign], [1.16, lift + sweep * sign], [1.34, lift], [1.76, 0], [1.8, 0]]);
      if (lower) {
        const forearm = rb[`arm_lower_${side}`];
        const bend = deltaToWorldAngle(skel, forearm, (left ? 114 : 66) - lift, 48);
        rot(lower, [[0, 0], [.16, 0], [.55, bend], [.77, bend + 9 * sign],
          [.99, bend - 8 * sign], [1.21, bend + 8 * sign], [1.4, bend], [1.8, 0]]);
      }
      if (hand) rot(hand, [[0, 0], [.34, -8 * sign], [.6, 9 * sign], [.82, 19 * sign],
        [1.04, -11 * sign], [1.26, 15 * sign], [1.5, -5 * sign], [1.8, 0]]);
      if (torso) rot(torso, [[0, 0], [.45, 2 * sign], [1.25, sign], [1.8, 0]]);
      if (head) rot(head, [[0, 0], [.58, 3 * sign], [1.24, 2 * sign], [1.8, 0]]);
      break;
    }
    case 'head_tilt': {
      // A small shoulder shift precedes the tilt. Hold briefly, then ease back to rest.
      const head = tl('head');
      if (!head) throw new Error('head_tilt requires a head');
      const neck = tl('neck');
      const torso = tl('torso');
      anim.duration = 1.6;
      if (torso) rot(torso, [[0, 0], [.35, -1.5], [.94, -1], [1.52, 0], [1.6, 0]]);
      if (neck) rot(neck, [[0, 0], [.44, -2], [1, -1.5], [1.56, 0], [1.6, 0]]);
      rot(head, [[0, 0], [.14, 1], [.55, neck ? -7 : -9], [1.04, -6], [1.46, .7], [1.6, 0]]);
      break;
    }
    case 'cheer': {
      anim.duration = 1.2;
      const hips = tl('hips'); if (hips) xy(hips, 'translate', [[0, 0, 0], [0.25, 0, -8 * k], [0.55, 0, 70 * k], [0.9, 0, 0], [1.2, 0, 0]]);
      const torso = tl('torso'); if (torso) xy(torso, 'scale', [[0, 1, 1], [0.25, 1.08, 0.92], [0.55, 0.96, 1.06], [0.9, 1.04, 0.96], [1.2, 1, 1]]);
      const head = tl('head'); if (head) rot(head, [[0, 0], [0.55, -6], [1.0, -6], [1.2, 0]]);
      armsRaise(0.55, 1.0, 1.2);
      break;
    }
    case 'celebrate': {
      anim.duration = 2;
      const hips = tl('hips'); if (hips) xy(hips, 'translate', [[0, 0, 0], [0.2, 0, -8 * k], [0.5, 0, 80 * k], [0.8, 0, 0], [1.0, 0, -6 * k], [1.3, 0, 60 * k], [1.6, 0, 0], [2, 0, 0]]);
      const torso = tl('torso'); if (torso) xy(torso, 'scale', [[0, 1, 1], [0.2, 1.1, 0.9], [0.5, 0.95, 1.08], [0.8, 1.06, 0.95], [1.0, 1.08, 0.92], [1.3, 0.96, 1.06], [1.6, 1.03, 0.97], [2, 1, 1]]);
      const head = tl('head'); if (head) rot(head, [[0, 0], [0.5, -8], [1.3, 8], [2, 0]]);
      armsRaise(0.5, 1.6, 2, 130);
      break;
    }
    case 'slump': {
      anim.duration = 1.5;
      const torso = tl('torso'); if (torso) rot(torso, [[0, 0], [0.6, -10], [1.5, -10]]);
      const head = tl('head'); if (head) rot(head, [[0, 0], [0.7, -14], [1.5, -14]]);
      const hips = tl('hips'); if (hips) xy(hips, 'translate', [[0, 0, 0], [0.7, 0, -12 * k], [1.5, 0, -12 * k]]);
      armsHang(0.7, 1.5);
      break;
    }
    case 'transform': {
      // Bend, turn once in the air and settle into the starting pose.
      anim.duration = 1.2;
      const hips = tl('hips');
      if (hips) {
        xy(hips, 'translate', [[0, 0, 0], [0.2, 0, -12 * k], [0.55, 0, 90 * k], [0.95, 0, 0], [1.2, 0, 0]]);
        // 0 → 360 over the jump, then a stepped key back to 0 so the crossfade into idle does not reverse the turn
        hips.rotate = [{ time: 0, value: 0, curve: 'linear' }, { time: 0.2, value: 0, curve: [0.3, 0, 0.2, 1] }, { time: 0.85, value: 360, curve: 'stepped' }, { time: 0.86, value: 0, curve: 'linear' }, { time: 1.2, value: 0, curve: 'linear' }];
      }
      const torso = tl('torso'); if (torso) xy(torso, 'scale', [[0, 1, 1], [0.2, 1.18, 0.82], [0.5, 0.86, 1.22], [0.85, 1.1, 0.92], [1.05, 0.97, 1.03], [1.2, 1, 1]]);
      const head = tl('head'); if (head) xy(head, 'scale', [[0, 1, 1], [0.2, 1.05, 0.95], [0.55, 0.95, 1.08], [0.9, 1, 1], [1.2, 1, 1]]);
      armsRaise(0.5, 0.85, 1.2, 140);
      break;
    }
    case 'flinch': {
      anim.duration = 0.5;
      const hips = tl('hips'); if (hips) xy(hips, 'translate', [[0, 0, 0], [0.1, -18 * k, 0], [0.5, 0, 0]]);
      const torso = tl('torso'); if (torso) rot(torso, [[0, 0], [0.1, 7], [0.5, 0]]);
      const head = tl('head'); if (head) rot(head, [[0, 0], [0.12, 10], [0.5, 0]]);
      break;
    }
  }
  if (!used.length) throw new Error(`no rig bones found for preset "${preset}" (expected hips/torso/head/arm_upper_*; have: ${d.bones.map((b) => b.name).join(', ')})`);
  // amplitude controls: offsets are relative to setup, so scaling the values scales the motion
  const armBones = new Set(Object.entries(rb).filter(([role]) => /^(arm_upper|arm_lower|hand)(_[lr])?$/.test(role)).map(([, b]) => b));
  for (const [bone, tl] of Object.entries(anim.bones)) {
    const f = (o.strength ?? 1) * (armBones.has(bone) ? (o.arms ?? 1) : 1);
    if (f === 1) continue;
    for (const k of tl.rotate ?? []) k.value = Math.round(k.value * f * 100) / 100;
    for (const k of tl.translate ?? []) { k.x = Math.round(k.x * (o.strength ?? 1) * 100) / 100; k.y = Math.round(k.y * (o.strength ?? 1) * 100) / 100; }
  }
  const ikOff = o.ik === 'keep' ? [] : disableIkInAnimation(d, anim);
  d.animations[name] = anim;
  return { animation: name, preset, duration: anim.duration, bones: [...new Set(used)], skipped: [...new Set(skipped)], ikOff };
}

/** Each available gesture can start from any state and returns to idle on completion. */
export function presetStateMachine(d: SkeletonData, o: { name?: string; mix?: number; overwrite?: boolean } = {}): { name: string; states: string[]; transitions: number } {
  const name = o.name ?? 'body';
  if (d.stateMachines[name] && !o.overwrite) throw new Error(`state machine "${name}" exists (pass overwrite:true)`);
  if (!d.animations.idle) throw new Error('an "idle" animation is required (applyMotionPreset idle)');
  const mix = o.mix ?? 0.15;
  const sm: StateMachineData = { initial: 'idle', states: { idle: { animation: 'idle', loop: true, track: 0 } }, transitions: [] };
  const transitions: TransitionData[] = [];
  for (const clip of GESTURES) {
    if (!d.animations[clip]) continue;
    sm.states[clip] = { animation: clip, loop: false, track: 0 };
    transitions.push({ from: '*', to: clip, on: clip, mix, priority: clip === 'flinch' ? -1 : 0 });
    transitions.push({ from: clip, to: 'idle', when: 'complete', mix: 0.2 });
  }
  sm.transitions = transitions;
  d.stateMachines[name] = sm;
  return { name, states: Object.keys(sm.states), transitions: transitions.length };
}

export interface RetargetResult { animation: string; scale: number; mapped: string[]; dropped: string[] }

/**
 * Copy an animation from another rig by bone name (aliases + an explicit map), scaling translate keys by the
 * ratio of character heights. Rotation/scale/shear keys copy as-is; slot/constraint timelines are dropped unless
 * the same slot/constraint exists.
 */
export function retargetAnimation(src: AnimationData, srcDoc: SkeletonData, dst: SkeletonData, o: { name: string; boneMap?: Record<string, string>; overwrite?: boolean }): RetargetResult {
  if (dst.animations[o.name] && !o.overwrite) throw new Error(`animation "${o.name}" exists (pass overwrite:true)`);
  const scale = characterHeight(dst) / Math.max(1, characterHeight(srcDoc));
  const srcRoles = rigBones(srcDoc), dstRoles = rigBones(dst);
  const roleOfSrcBone = new Map(Object.entries(srcRoles).map(([role, bone]) => [bone, role]));
  const dstNames = new Set(dst.bones.map((b) => b.name));
  const mapBone = (name: string): string | null => {
    if (o.boneMap?.[name] && dstNames.has(o.boneMap[name])) return o.boneMap[name];
    if (dstNames.has(name)) return name;
    const role = roleOfSrcBone.get(name);
    if (role && dstRoles[role]) return dstRoles[role];
    return null;
  };
  const out: AnimationData = { duration: src.duration, bones: {}, slots: {} };
  const mapped: string[] = [], dropped: string[] = [];
  for (const [bone, tl] of Object.entries(src.bones)) {
    const target = mapBone(bone);
    if (!target) { dropped.push(bone); continue; }
    const t: BoneTimelines = {};
    if (tl.rotate) t.rotate = tl.rotate.map((k) => ({ ...k }));
    if (tl.translate) t.translate = tl.translate.map((k) => ({ ...k, x: r2(k.x * scale), y: r2(k.y * scale) }));
    if (tl.scale) t.scale = tl.scale.map((k) => ({ ...k }));
    if (tl.shear) t.shear = tl.shear.map((k) => ({ ...k }));
    out.bones[target] = t;
    mapped.push(`${bone}→${target}`);
  }
  const dstSlots = new Set(dst.slots.map((s) => s.name));
  for (const [slot, tl] of Object.entries(src.slots)) if (dstSlots.has(slot)) out.slots[slot] = JSON.parse(JSON.stringify(tl)); else dropped.push(`slot:${slot}`);
  if (src.events) out.events = src.events.map((e) => ({ ...e }));
  if (src.ik) { out.ik = {}; for (const [n, keys] of Object.entries(src.ik)) if (dst.ik.some((c) => c.name === n)) out.ik[n] = keys.map((k) => ({ ...k })); }
  dst.animations[o.name] = out;
  return { animation: o.name, scale: r2(scale), mapped, dropped };
}
