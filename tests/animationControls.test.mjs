import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnimationState, Skeleton, applyAnimation, poseSkeleton } from '../dist-runtime/skel-runtime.js';
import { bone, makeSkeletonData, near } from './helpers/skeleton.mjs';

test('sliders apply another animation at a value', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('b', 'root')],
    sliders: [{ name: 'look', animation: 'pose', value: 0.5, mix: 1 }],
    animations: {
      pose: { duration: 1, bones: { b: { rotate: [{ time: 0, value: -20, curve: 'linear' }, { time: 1, value: 20, curve: 'linear' }] } }, slots: {} },
      main: { duration: 1, bones: {}, slots: {}, sliders: { look: [{ time: 0, value: 1, mix: 1, curve: 'linear' }] } },
    },
  });
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  assert.ok(near(s.findBone('b').rotation, 0), 'setup value 0.5 → middle of -20..20');
  poseSkeleton(s, d.animations.main, 0, false);
  assert.ok(near(s.findBone('b').rotation, 20), 'slider key drives value to 1');
});

test('additive blend layers relative values; skin rigs deactivate bones/constraints', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('b', 'root', { rotation: 10 }), bone('hat', 'root')],
    skins: { red: {}, blue: {} },
    skinRig: { red: { bones: ['hat'] } },
    animations: {
      a: { duration: 1, bones: { b: { rotate: [{ time: 0, value: 30, curve: 'linear' }] } }, slots: {} },
      add: { duration: 1, bones: { b: { rotate: [{ time: 0, value: 5, curve: 'linear' }] } }, slots: {} },
    },
  });
  const s = new Skeleton(d);
  s.setToSetupPose();
  applyAnimation(s, d.animations.a, 0, false);
  applyAnimation(s, d.animations.add, 0, false, { blend: 'add', alpha: 0.5 });
  assert.ok(near(s.findBone('b').rotation, 10 + 30 + 2.5), `add blend: ${s.findBone('b').rotation}`);
  assert.equal(s.isBoneActive('hat'), false, 'hat inactive without skin red');
  s.skin = 'red';
  assert.equal(s.isBoneActive('hat'), true);
  s.skin = 'blue';
  assert.equal(s.isBoneActive('hat'), false);
  const st = new AnimationState(d);
  const e = st.setAnimation(1, 'add', true);
  e.mixBlend = 'add';
  assert.equal(e.mixBlend, 'add');
});
