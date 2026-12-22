import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeleton, Skeleton, AnimationState } from '../dist-runtime/skel-runtime.js';
import { bone, near } from './helpers/skeleton.mjs';

test('crossfade eases channels the incoming animation does not key back to setup (no snap at the end)', () => {
  const d = parseSkeleton({
    version: 1, name: 't', fps: 60,
    bones: [bone('root', null), bone('arm', 'root')],
    slots: [{ name: 's', bone: 'arm', attachment: null, color: '#ffffffff' }],
    animations: {
      a: { duration: 1, bones: { arm: { rotate: [{ time: 0, value: 90, curve: 'linear' }, { time: 1, value: 90, curve: 'linear' }] } }, slots: { s: { color: [{ time: 0, color: '#ff0000ff', curve: 'linear' }] } } },
      b: { duration: 1, bones: { root: { translate: [{ time: 0, x: 10, y: 0, curve: 'linear' }] } }, slots: {} },
    },
  });
  const skel = new Skeleton(d);
  const state = new AnimationState(d);
  state.setAnimation(0, 'a', true);
  state.update(0.5);
  state.apply(skel);
  assert.ok(near(skel.findBone('arm').rotation, 90));
  state.setAnimation(0, 'b', true, 1);
  const samples = [];
  for (let i = 0; i < 100; i++) {
    state.update(0.01);
    state.apply(skel);
    samples.push(skel.findBone('arm').rotation);
  }
  const at = (t) => samples[Math.round(t * 100) - 1];
  assert.ok(near(at(0.5), 45, 2), `half way ≈ 45° (got ${at(0.5)})`);
  assert.ok(at(0.99) < 3, `nearly back to setup before the mix ends (got ${at(0.99)})`);
  for (let i = 1; i < samples.length; i++) assert.ok(samples[i] <= samples[i - 1] + 1e-6, 'monotonic fade');
  assert.ok(near(skel.findBone('root').x, 10), 'incoming channel fully applied');
  assert.ok(near(skel.findSlot('s').color.g, 1, 0.05), 'slot colour eased back toward white');
});

test('crossfade still lets the incoming animation own channels keyed by both', () => {
  const d = parseSkeleton({
    version: 1, name: 't', fps: 60,
    bones: [bone('root', null)],
    animations: {
      a: { duration: 1, bones: { root: { rotate: [{ time: 0, value: 90, curve: 'linear' }] } }, slots: {} },
      b: { duration: 1, bones: { root: { rotate: [{ time: 0, value: 30, curve: 'linear' }] } }, slots: {} },
    },
  });
  const skel = new Skeleton(d);
  const state = new AnimationState(d);
  state.setAnimation(0, 'a', true);
  state.update(0.1);
  state.setAnimation(0, 'b', true, 1);
  state.update(0.5);
  state.apply(skel);
  assert.ok(near(skel.findBone('root').rotation, 60, 1), `half way between 90 and 30 (got ${skel.findBone('root').rotation})`);
});
