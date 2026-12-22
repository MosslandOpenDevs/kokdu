// ---------------------------------------------------------------------------
// Face expression presets: blink / talk clips built from attachment variants (*_open / *_closed) or face control bones, wired as
// an auto-cycling "face" layer of the state machine. Pure TS.
// ---------------------------------------------------------------------------
import { type AnimationData, type SkeletonData, type StateMachineLayerData, type XYKey } from '../types';
import { partLeaves } from './parts';
import { visemeAttachment } from './lipsync';
import { localizeScaleKeys } from './axes';
import { Skeleton } from '../skeleton';
import { apply, invert } from '../math';

export interface ExpressionResult {
  animations: string[];
  machine: string | null;
  layer: string | null;
  eyes: Array<{ slot: string; method: 'attachment' | 'bone' | 'attachment+squash' }>;
  mouth: { slot: string; method: 'attachment' | 'bone' | 'attachment+squash' } | null;
}

type FaceControl = ExpressionResult['eyes'][number];

/** A control may share its bone with its own pupil or outline, never with a different part. */
function dedicatedBone(doc: SkeletonData, name: string): string | null {
  const slot = doc.slots.find((item) => item.name === name);
  if (!slot || !doc.bones.find((bone) => bone.name === slot.bone)?.parent) return null;
  const shared = doc.slots.some((other) =>
    other.bone === slot.bone && other.name !== name && !other.name.startsWith(`${name}_`),
  );
  return shared ? null : slot.bone;
}

function scaleKey(time: number, x: number, y: number, curve: XYKey['curve'] = [0.42, 0, 0.58, 1]): XYKey {
  return { time, x, y, curve };
}

function addBlink(doc: SkeletonData, blink: AnimationData, slot: string): FaceControl | null {
  const bone = dedicatedBone(doc, slot);
  const variants = Object.keys(doc.attachments[slot] ?? {});
  const closed = variants.find((name) => /closed|shut|blink/i.test(name));
  const open = variants.find((name) => /open/i.test(name)) ?? doc.slots.find((item) => item.name === slot)?.attachment;
  if (!closed || !open) {
    if (!bone) return null;
    blink.bones[bone] = {
      scale: [scaleKey(0, 1, 1), scaleKey(0.07, 1, 0.1), scaleKey(0.11, 1, 0.1), scaleKey(0.18, 1, 1, 'linear')],
    };
    return { slot, method: 'bone' };
  }

  // Hide helper drawings for exactly the interval that the closed eye is visible.
  const closeAt = bone ? 0.07 : 0.06;
  const reopenAt = bone ? 0.15 : 0.14;
  const swap = (visible: string, hidden: string | null) => ({
    attachment: [
      { time: 0, name: visible },
      { time: closeAt, name: hidden },
      { time: reopenAt, name: visible },
    ],
  });
  blink.slots[slot] = swap(open, closed);
  for (const suffix of ['pupil', 'line']) {
    const helper = doc.slots.find((item) => item.name === `${slot}_${suffix}`);
    if (helper?.attachment) blink.slots[helper.name] = swap(helper.attachment, null);
  }
  if (!bone) return { slot, method: 'attachment' };

  blink.duration = 0.24;
  blink.bones[bone] = {
    scale: [
      scaleKey(0, 1, 1, [0.4, 0, 0.7, 1]),
      scaleKey(closeAt, 1.04, 0.3, 'stepped'),
      scaleKey(0.075, 1, 1, 'stepped'),
      scaleKey(reopenAt, 1.04, 0.3, [0.3, 0, 0.5, 1]),
      scaleKey(blink.duration, 1, 1, 'linear'),
    ],
  };
  return { slot, method: 'attachment+squash' };
}

function addTalk(doc: SkeletonData, talk: AnimationData, slot: string): FaceControl | null {
  const bone = dedicatedBone(doc, slot);
  const variants = Object.keys(doc.attachments[slot] ?? {});
  const open = variants.find((name) => /open/i.test(name));
  const closed = variants.find((name) => /closed|shut/i.test(name));
  const visemes = ['A', 'C', 'B', 'D', 'E', 'A'].map((v) => visemeAttachment(variants, v, closed ?? null));

  if (new Set(visemes.filter(Boolean)).size >= 4) {
    const attachment = visemes.map((name, i) => ({ time: i / 10, name }));
    attachment.push({ time: talk.duration, name: visemes[0] });
    talk.slots[slot] = { attachment };
    if (bone) {
      talk.bones[bone] = {
        scale: [
          scaleKey(0, 1, 1), scaleKey(0.15, 1.02, 1.06), scaleKey(0.3, 1, 1),
          scaleKey(0.4, 1.03, 1.08), scaleKey(0.6, 1, 1, 'linear'),
        ],
      };
    }
  } else if (open && closed) {
    talk.slots[slot] = {
      attachment: [
        { time: 0, name: closed }, { time: 0.15, name: open }, { time: 0.3, name: closed },
        { time: 0.45, name: open }, { time: 0.6, name: closed },
      ],
    };
    if (bone) {
      // Compress the open drawing just before each swap. Keep the closed drawing at full size.
      const scale = [scaleKey(0, 1, 1, 'stepped')];
      for (const start of [0, 0.3]) {
        scale.push(
          scaleKey(start + 0.15, 1, 0.5, [0.2, 0, 0.4, 1]),
          scaleKey(start + 0.23, 1.03, 1.05, [0.4, 0, 0.7, 1]),
          scaleKey(start + 0.29, 1, 0.55, 'stepped'),
          scaleKey(start + 0.3, 1, 1, 'stepped'),
        );
      }
      talk.bones[bone] = { scale };
    }
  } else {
    if (!bone) return null;
    talk.bones[bone] = {
      scale: [
        scaleKey(0, 1, 1), scaleKey(0.15, 1.05, 0.55), scaleKey(0.3, 1, 1),
        scaleKey(0.45, 1.05, 0.65), scaleKey(0.6, 1, 1, 'linear'),
      ],
    };
    return { slot, method: 'bone' };
  }
  return { slot, method: bone ? 'attachment+squash' : 'attachment' };
}

/** Create blink and speech clips from the available face controls and attach a face layer. */
export function presetExpressions(
  d: SkeletonData,
  o: { machine?: string; blinkEvery?: number; overwrite?: boolean } = {},
): ExpressionResult {
  const result: ExpressionResult = { animations: [], machine: null, layer: null, eyes: [], mouth: null };
  const leaves = partLeaves(d.parts);
  const mouthSlot = leaves.find((part) => part.role === 'mouth' && part.slot)?.slot;
  const install = (name: string, clip: AnimationData) => {
    if (d.animations[name] && !o.overwrite) throw new Error(`animation "${name}" exists (pass overwrite:true)`);
    d.animations[name] = clip;
    result.animations.push(name);
  };

  const blink: AnimationData = { duration: 0.18, bones: {}, slots: {} };
  for (const part of leaves) {
    if (part.role !== 'eye' || !part.slot) continue;
    const eye = addBlink(d, blink, part.slot);
    if (eye) result.eyes.push(eye);
  }
  if (result.eyes.length) install('blink', blink);

  if (mouthSlot) {
    const talk: AnimationData = { duration: 0.6, bones: {}, slots: {} };
    result.mouth = addTalk(d, talk, mouthSlot);
    if (result.mouth) install('talk', talk);
  }
  if (!result.animations.length) return result;
  // squash keys above are screen-space (y = vertical); map them onto each control bone's actual axes
  const skelForAxes = new Skeleton(d);
  skelForAxes.updateWorldTransform('none');
  for (const name of result.animations) localizeScaleKeys(skelForAxes, d.animations[name].bones);
  // ---- face layer ----
  const blinkEvery = o.blinkEvery ?? 3;
  d.animations.face_idle ??= { duration: blinkEvery, bones: {}, slots: {} };
  result.animations.push('face_idle');
  const machineName = o.machine ?? (d.stateMachines.body ? 'body' : 'face');
  const machine = (d.stateMachines[machineName] ??= { initial: 'face_rest', states: { face_rest: { animation: 'face_idle', loop: true, track: 0 } }, transitions: [] });
  const layer: StateMachineLayerData = { initial: 'eyes_open', states: { eyes_open: { animation: 'face_idle', loop: false, track: 1 } }, transitions: [] };
  if (d.animations.blink) {
    layer.states.blink = { animation: 'blink', loop: false, track: 1 };
    layer.transitions.push({ from: 'eyes_open', to: 'blink', exitTime: 1, mix: 0 }, { from: 'blink', to: 'eyes_open', when: 'complete', mix: 0 });
  }
  if (d.animations.talk) {
    layer.states.talk = { animation: 'talk', loop: true, track: 1 };
    layer.transitions.push({ from: '*', to: 'talk', on: 'talk', mix: 0.05 }, { from: 'talk', to: 'eyes_open', on: 'quiet', mix: 0.05 });
  }
  machine.layers ??= {};
  machine.layers.face = layer;
  result.machine = machineName;
  result.layer = 'face';
  return result;
}

// ---------------------------------------------------------------------------
// Gaze: a 1D "look" blend (-1 left … 0 … 1 right) on its own state-machine layer. Eyes on control bones slide
// sideways, the head turns a few degrees. The app drives it with machine.set('look', v).
// ---------------------------------------------------------------------------
export interface LookOptions {
  machine?: string;
  /** Head turn at full look (default 6°, or 0 when the eyes have split pupils — then only the pupils move). */
  headDegrees?: number;
  /** px the pupils (or, without pupils, the eyes) slide at full look (default 11% / 18% of the eye width — the iris stays inside the white). */
  eyeShift?: number;
  /** With pupils: fraction of the pupil travel the whole eye follows (default 0 = eye stays still). */
  eyeFollow?: number;
  overwrite?: boolean;
}
export interface LookResult { animations: string[]; machine: string | null; layer: string | null; param: string; head: string | null; eyes: string[] }

export function presetLook(d: SkeletonData, o: LookOptions = {}): LookResult {
  const result: LookResult = { animations: [], machine: null, layer: null, param: 'look', head: null, eyes: [] };
  const leaves = partLeaves(d.parts);
  const names = new Set(d.bones.map((b) => b.name));
  const headBone = names.has('head') ? 'head' : leaves.find((p) => p.role === 'head' && p.bone)?.bone ?? null;
  const skel = new Skeleton(d);
  skel.updateWorldTransform('none');
  const left: AnimationData = { duration: 1, bones: {}, slots: {} };
  const right: AnimationData = { duration: 1, bones: {}, slots: {} };
  const keyRotation = (animation: AnimationData, bone: string, value: number) => {
    animation.bones[bone] = { rotate: [{ time: 0, value, curve: 'linear' }, { time: 1, value, curve: 'linear' }] };
  };
  const keyXY = (animation: AnimationData, bone: string, x: number, y: number) => {
    animation.bones[bone] = { translate: [{ time: 0, x, y, curve: 'linear' }, { time: 1, x, y, curve: 'linear' }] };
  };
  let hasPupils = false;
  const shiftKeys = (boneName: string, shift: number) => {
    const bone = skel.findBone(boneName);
    if (!bone?.parent) return false;
    // a screen-space horizontal shift expressed in the bone's parent space (where translate keys live)
    const inv = invert(bone.parent.world);
    const o0 = apply(inv, 0, 0), ox = apply(inv, shift, 0);
    const dx = Math.round((ox.x - o0.x) * 100) / 100, dy = Math.round((ox.y - o0.y) * 100) / 100;
    keyXY(left, boneName, -dx, -dy);
    keyXY(right, boneName, dx, dy);
    return true;
  };
  for (const p of leaves) {
    if (p.role !== 'eye' || !p.slot) continue;
    const sl = d.slots.find((s) => s.name === p.slot);
    if (!sl || !dedicatedBone(d, sl.name)) continue;
    const att = sl.attachment ? d.attachments[sl.name]?.[sl.attachment] : undefined;
    const width = att && (att.type === 'region' || att.type === 'mesh') ? att.width : 20;
    const pupil = leaves.find((q) => q.role === 'pupil' && q.slot === `${sl.name}_pupil`);
    const pupilBone = pupil ? d.slots.find((s) => s.name === pupil.slot)?.bone : undefined;
    if (pupilBone && pupilBone !== sl.bone) {
      // only the pupil slides inside the eye white (clipped); the eye itself stays put unless eyeFollow asks for it
      const travel = o.eyeShift ?? Math.round(width * 0.11 * 100) / 100;
      shiftKeys(pupilBone, travel);
      if (o.eyeFollow) shiftKeys(sl.bone, Math.round(travel * o.eyeFollow * 100) / 100);
      result.eyes.push(sl.name, pupil!.slot!);
      hasPupils = true;
      continue;
    }
    const shift = o.eyeShift ?? Math.round(width * 0.18 * 100) / 100;
    shiftKeys(sl.bone, shift);
    result.eyes.push(sl.name);
  }
  // head turn: default 6° when the eyes themselves slide, 0 when split pupils carry the gaze (only the pupils move)
  const deg = o.headDegrees ?? (hasPupils ? 0 : 6);
  if (headBone && names.has(headBone) && deg) {
    keyRotation(left, headBone, deg);
    keyRotation(right, headBone, -deg);
    result.head = headBone;
  }
  if (!result.head && !result.eyes.length) return result;
  for (const n of ['look_left', 'look_center', 'look_right']) if (d.animations[n] && !o.overwrite) throw new Error(`animation "${n}" exists (pass overwrite:true)`);
  d.animations.look_left = left;
  d.animations.look_center = { duration: 1, bones: {}, slots: {} };
  d.animations.look_right = right;
  result.animations.push('look_left', 'look_center', 'look_right');
  const machineName = o.machine ?? (d.stateMachines.body ? 'body' : 'face');
  const machine = (d.stateMachines[machineName] ??= { initial: 'rest', states: { rest: { animation: 'look_center', loop: true, track: 0 } }, transitions: [] });
  machine.params = { ...(machine.params ?? {}), look: 0 };
  machine.layers ??= {};
  const track = 1 + Object.keys(machine.layers).filter((l) => l !== 'gaze').length + 1; // above the face layer
  const blend = {
    param: 'look',
    animations: [
      { animation: 'look_left', value: -1 },
      { animation: 'look_center', value: 0 },
      { animation: 'look_right', value: 1 },
    ],
  };
  machine.layers.gaze = {
    initial: 'look',
    states: { look: { animation: 'look_center', loop: true, track, mixBlend: 'add', blend } },
    transitions: [],
  };
  result.machine = machineName;
  result.layer = 'gaze';
  return result;
}
