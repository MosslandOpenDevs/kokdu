// Weight smoothing and state machine helpers, against the built runtime (pnpm build:runtime first)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Skeleton, parseSkeleton, poseSkeleton, smoothWeights, autoWeights, StateMachine, AnimationState } from '../dist-runtime/skel-runtime.js';
import { bone, near } from './helpers/skeleton.mjs';

function doc() {
  return parseSkeleton({
    version: 1,
    name: 't',
    fps: 30,
    bones: [bone('root', null), bone('a', 'root', { x: 10, rotation: 90, length: 50 }), bone('b', 'root', { x: -30, y: 20, rotation: -45, scaleX: 2, scaleY: 2 })],
    slots: [{ name: 's', bone: 'a', attachment: 'img' }],
    images: { img: { src: 'data:image/png;base64,', width: 20, height: 20 } },
    attachments: {
      s: {
        img: { type: 'region', image: 'img', x: 5, y: 7, rotation: 10, scaleX: 1, scaleY: 1, width: 20, height: 20 },
        m: { type: 'mesh', image: 'img', vertices: [0, 0, 20, 0, 20, 20, 0, 20, 10, 10], uvs: [0, 1, 1, 1, 1, 0, 0, 0, 0.5, 0.5], triangles: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4], hull: 4 },
      },
    },
    animations: { idle: { duration: 1, bones: {}, slots: {} }, cheer: { duration: 0.5, bones: {}, slots: {} } },
  });
}

const worldOfRegion = (d) => {
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  const slot = s.findSlot('s');
  const att = d.attachments.s.img;
  const w = slot.bone.world;
  return { x: w.a * att.x + w.c * att.y + w.tx, y: w.b * att.x + w.d * att.y + w.ty, rot: (Math.atan2(w.b, w.a) * 180) / Math.PI + att.rotation };
};

test('smoothWeights averages neighbours and keeps weights normalised', () => {
  const d = doc();
  const skel = new Skeleton(d);
  poseSkeleton(skel, null, 0);
  const slot = skel.findSlot('s');
  let mesh = autoWeights(skel, slot, d.attachments.s.m, ['a', 'b'], 1, 2);
  // force a hard edge: vertex 0 fully on a, others fully on b
  mesh.weights = mesh.weights.map((_, i) => (i === 0 ? [{ bone: 'a', weight: 1 }] : [{ bone: 'b', weight: 1 }]));
  const out = smoothWeights(skel, slot, mesh, 2, 0.5, 2);
  const wa = (i) => out.weights[i].find((w) => w.bone === 'a')?.weight ?? 0;
  assert.ok(wa(0) < 1 && wa(0) > 0.2, 'hard vertex softened');
  assert.ok(wa(1) > 0 || wa(4) > 0, 'neighbours received some of a');
  for (const inf of out.weights) assert.ok(near(inf.reduce((s, w) => s + w.weight, 0), 1, 1e-6), 'normalised');
  assert.notEqual(out, mesh, 'returns a new mesh');
});

test('StateMachine wildcard + completion transitions', () => {
  const d = doc();
  d.stateMachines = { body: { initial: 'idle', states: { idle: { animation: 'idle', loop: true }, cheer: { animation: 'cheer', loop: false } }, transitions: [{ from: '*', to: 'cheer', on: 'cheer' }, { from: 'cheer', to: 'idle', when: 'complete' }], params: {} } };
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st).start();
  assert.equal(sm.state, 'idle');
  assert.equal(sm.fire('cheer'), 'cheer');
  for (let i = 0; i < 40; i++) {
    st.update(1 / 60);
    sm.update();
  }
  assert.equal(sm.state, 'idle', 'returns to idle after cheer completes');
});
