// Motion presets, the state machine preset and retargeting
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeleton, validateSkeleton, applyMotionPreset, presetStateMachine, retargetAnimation, rigBones, characterHeight, MOTION_PRESETS, StateMachine, AnimationState, Skeleton, autoMeshFromAlpha, autoWeights } from '../dist-runtime/skel-runtime.js';

const region = (image, x, y, w, h) => ({ type: 'region', image, x, y, rotation: 0, scaleX: 1, scaleY: 1, width: w, height: h });
const img = (w, h) => ({ width: w, height: h, src: 'data:,' });
function rigDoc(scale = 1) {
  const s = scale;
  return parseSkeleton({ version: 1, name: 'character', fps: 30, bones: [
    { name: 'root', parent: null }, { name: 'hips', parent: 'root', x: 0, y: 300 * s, rotation: 90, length: 60 * s }, { name: 'torso', parent: 'hips', x: 60 * s, y: 0, length: 120 * s },
    { name: 'neck', parent: 'torso', x: 120 * s, y: 0, length: 20 * s }, { name: 'head', parent: 'neck', x: 20 * s, y: 0, length: 80 * s },
    { name: 'arm_upper_l', parent: 'torso', x: 110 * s, y: 40 * s, rotation: 160, length: 70 * s }, { name: 'arm_lower_l', parent: 'arm_upper_l', x: 70 * s, y: 0, rotation: -20, length: 60 * s },
    { name: 'arm_upper_r', parent: 'torso', x: 110 * s, y: -40 * s, rotation: -160, length: 70 * s }, { name: 'arm_lower_r', parent: 'arm_upper_r', x: 70 * s, y: 0, rotation: 20, length: 60 * s },
    { name: 'leg_upper_l', parent: 'hips', x: 0, y: 25 * s, rotation: 180, length: 120 * s }, { name: 'leg_lower_l', parent: 'leg_upper_l', x: 120 * s, y: 0, length: 110 * s },
    { name: 'hair_back_1', parent: 'head', x: 70 * s, y: 20 * s, rotation: 10, length: 60 * s },
  ], slots: [{ name: 'body', bone: 'torso', attachment: 'body' }, { name: 'head', bone: 'head', attachment: 'head' }],
    attachments: { body: { body: region('body', 60 * s, 0, 100 * s, 140 * s) }, head: { head: region('head', 40 * s, 0, 90 * s, 90 * s) } },
    images: { body: img(100, 140), head: img(90, 90) }, physics: [{ name: 'p', bone: 'hair_back_1', x: 0, y: 0, rotate: 1, inertia: 0.5, strength: 0.1, damping: 0.85, mass: 1, wind: 0, gravity: 0, mix: 1, limit: 40 }] });
}

test('motion presets key the bones the rig has, scale with size, and skip what is missing', () => {
  const d = rigDoc();
  assert.deepEqual(Object.keys(rigBones(d)).sort(), ['arm_lower_l', 'arm_lower_r', 'arm_upper_l', 'arm_upper_r', 'hair_back', 'head', 'hips', 'leg_lower_l', 'leg_upper_l', 'neck', 'torso']);
  const h = characterHeight(d);
  assert.ok(h > 500 && h < 900, `height ${h}`);
  for (const p of MOTION_PRESETS) {
    const r = applyMotionPreset(d, p);
    assert.equal(r.animation, p); assert.ok(r.bones.length >= 3, p);
    assert.ok(d.animations[p].duration > 0);
  }
  assert.ok(d.animations.idle.bones.torso.scale.length === 3 && d.animations.idle.bones.head.rotate.length === 4);
  assert.equal(d.animations.idle.bones.hair_back_1, undefined, 'hair with physics is left to the physics');
  // cheer raises both arms toward the sky: left arm (screen left) and right arm get opposite-signed deltas
  const wl = d.animations.cheer.bones.arm_upper_l.rotate[1].value, wr = d.animations.cheer.bones.arm_upper_r.rotate[1].value;
  assert.ok(Math.abs(wl) > 10 && Math.abs(wr) > 10 && Math.sign(wl) !== Math.sign(wr), `${wl} ${wr}`);
  // translation scales with character size
  const big = rigDoc(2); applyMotionPreset(big, 'cheer');
  assert.ok(big.animations.cheer.bones.hips.translate[2].y > d.animations.cheer.bones.hips.translate[2].y * 1.5);
  assert.throws(() => applyMotionPreset(d, 'idle'), /exists/);
  assert.ok(validateSkeleton(d).ok, validateSkeleton(d).errors.join('; '));
  // a rig with no known bones is rejected with a helpful message
  assert.throws(() => applyMotionPreset(parseSkeleton({ version: 1, name: 'x', bones: [{ name: 'root', parent: null }, { name: 'thing', parent: 'root' }] }), 'idle'), /no rig bones/);
});

test('presetStateMachine wires idle ⇄ clips and runs in the runtime', () => {
  const d = rigDoc();
  for (const p of MOTION_PRESETS) applyMotionPreset(d, p);
  const r = presetStateMachine(d);
  assert.deepEqual(r.states.sort(), ['celebrate', 'cheer', 'flinch', 'head_tilt', 'idle', 'slump', 'transform', 'wave']);
  assert.equal(r.transitions, 14);
  assert.ok(validateSkeleton(d).ok, validateSkeleton(d).errors.join('; '));
  const skel = new Skeleton(d), st = new AnimationState(d);
  const sm = new StateMachine('body', d, st, skel).start();
  assert.equal(sm.state, 'idle');
  for (const clip of ['wave', 'head_tilt', 'cheer']) {
    assert.equal(sm.fire(clip), clip);
    for (let i = 0; i < 120; i++) { st.update(1 / 60); sm.update(); }
    assert.equal(sm.state, 'idle', `returns to idle after ${clip}`);
  }
  assert.equal(sm.fire('flinch'), 'flinch');
});

test('greeting follows the available arm and both gestures end at rest', () => {
  const d = rigDoc();
  d.bones.push({ name: 'hand_r', parent: 'arm_lower_r', x: 60, y: 0, rotation: 0, length: 18, scaleX: 1, scaleY: 1 });
  for (const clip of ['wave', 'head_tilt']) {
    applyMotionPreset(d, clip);
    const { bones, duration } = d.animations[clip];
    for (const { rotate } of Object.values(bones)) {
      assert.equal(rotate[0].value, 0);
      assert.equal(rotate.at(-1).time, duration);
      assert.equal(rotate.at(-1).value, 0);
    }
  }
  const wave = d.animations.wave.bones;
  assert.ok(wave.arm_upper_r.rotate[2].value > 0);
  assert.ok(wave.arm_lower_r.rotate[2].time > wave.arm_upper_r.rotate[2].time);
  assert.ok(wave.hand_r.rotate[2].time > wave.arm_lower_r.rotate[2].time);
  assert.equal(wave.arm_upper_l, undefined);
  const other = rigDoc();
  other.bones = other.bones.filter(b => !b.name.startsWith('arm_') || b.name === 'arm_upper_l');
  applyMotionPreset(other, 'wave');
  assert.ok(other.animations.wave.bones.arm_upper_l.rotate[2].value < 0);
  assert.ok(validateSkeleton(other).ok);
});

test('retargetAnimation maps bones by name/role and scales translations', () => {
  const src = rigDoc(1); applyMotionPreset(src, 'cheer');
  const dst = parseSkeleton({ version: 1, name: 'target', bones: [{ name: 'root', parent: null }, { name: 'pelvis', parent: 'root', y: 600, rotation: 90, length: 100 }, { name: 'chest', parent: 'pelvis', x: 100, length: 200 }, { name: 'head', parent: 'chest', x: 200, length: 150 }, { name: 'shoulder_l', parent: 'chest', x: 180, y: 60, rotation: 160, length: 120 }] });
  const r = retargetAnimation(src.animations.cheer, src, dst, { name: 'cheer' });
  assert.ok(r.scale > 1.5, `scale ${r.scale}`);
  assert.ok(r.mapped.includes('hips→pelvis') && r.mapped.includes('torso→chest') && r.mapped.includes('arm_upper_l→shoulder_l'), r.mapped.join());
  assert.ok(r.dropped.includes('arm_upper_r'));
  assert.ok(Math.abs(dst.animations.cheer.bones.pelvis.translate[2].y - src.animations.cheer.bones.hips.translate[2].y * r.scale) < 0.05);
  assert.equal(dst.animations.cheer.bones.chest.scale[1].x, src.animations.cheer.bones.torso.scale[1].x, 'scale keys copy unscaled');
  assert.ok(validateSkeleton(dst).ok);
});

test('applyMotionPreset strength / arms scale the offsets', async () => {
  const { parseSkeleton, applyMotionPreset } = await import('../dist-runtime/skel-runtime.js');
  const d = parseSkeleton({ version: 1, name: 'm', bones: [{ name: 'root', parent: null }, { name: 'hips', parent: 'root', y: 300 }, { name: 'torso', parent: 'hips', length: 200, rotation: 90 }, { name: 'head', parent: 'torso', x: 200, length: 100 }, { name: 'arm_upper_l', parent: 'torso', x: 180, length: 120 }, { name: 'arm_upper_r', parent: 'torso', x: 180, length: 120 }] });
  const full = applyMotionPreset(d, 'cheer', { name: 'cheer_full' });
  const soft = applyMotionPreset(d, 'cheer', { name: 'cheer_soft', arms: 0.45 });
  const half = applyMotionPreset(d, 'cheer', { name: 'cheer_half', strength: 0.5 });
  const peak = (n, b) => Math.max(...d.animations[n].bones[b].rotate.map((k) => Math.abs(k.value)));
  assert.ok(Math.abs(peak('cheer_soft', 'arm_upper_l') - peak('cheer_full', 'arm_upper_l') * 0.45) < 0.05);
  assert.equal(peak('cheer_soft', 'head'), peak('cheer_full', 'head'), 'arms only touches the arms');
  assert.ok(Math.abs(peak('cheer_half', 'head') - peak('cheer_full', 'head') * 0.5) < 0.05);
  assert.ok(full.bones.length && soft.bones.length && half.bones.length);
});
