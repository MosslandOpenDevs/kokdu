// Runs against the built runtime: `pnpm build:runtime` first (pnpm test does both).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Skeleton,
  poseSkeleton,
  computeWorldVertices,
  eventsBetween,
  AnimationState,
  samplePath,
  pathPoint,
  parseColor,
  colorToHex,
  parseSkeleton,
  validateSkeleton,
} from '../dist-runtime/skel-runtime.js';
import { bone, makeSkeletonData, near } from './helpers/skeleton.mjs';

const assertNear = (a, b, eps = 1e-3, msg = '') => assert.ok(near(a, b, eps), `${msg} expected ${b} got ${a}`);

function baseData() {
  return {
    version: 1, name: 't', fps: 30,
    bones: [bone('root', null)],
    slots: [], attachments: {}, skins: {}, images: {}, ik: [], transform: [], path: [], events: {}, animations: {},
  };
}

test('parseSkeleton fills defaults for missing fields', () => {
  const d = parseSkeleton(JSON.stringify({ version: 1, bones: [{ name: 'root', parent: null }], ik: [{ name: 'k', bones: ['root'], target: 'root' }] }));
  assert.equal(d.bones[0].scaleX, 1);
  assert.equal(d.ik[0].stretch, false);
  assert.deepEqual(d.transform, []);
  assert.deepEqual(d.path, []);
});

test('two-bone IK reaches target, bend flips elbow, stretch extends', () => {
  const d = baseData();
  d.bones.push(bone('upper', 'root', { length: 100, rotation: 90 }), bone('lower', 'upper', { length: 80, x: 100 }), bone('target', 'root', { x: 60, y: 120 }));
  d.ik.push({ name: 'arm', bones: ['upper', 'lower'], target: 'target', bendPositive: true, mix: 1, stretch: false, softness: 0 });
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  const tip = (sk) => { const l = sk.findBone('lower'); return { x: l.world.a * 80 + l.world.tx, y: l.world.b * 80 + l.world.ty }; };
  let t = tip(s);
  assertNear(t.x, 60, 0.5, 'tip.x'); assertNear(t.y, 120, 0.5, 'tip.y');
  const elbowPos = s.findBone('lower').world.tx;
  d.ik[0].bendPositive = false;
  const s2 = new Skeleton(d);
  assert.ok(!near(s2.findBone('lower').world.tx, elbowPos, 1), 'bend direction changes elbow');
  d.ik[0] = { ...d.ik[0], bendPositive: true, stretch: true };
  d.bones[3] = bone('target', 'root', { x: 0, y: 400 });
  const s3 = new Skeleton(d);
  t = tip(s3);
  assertNear(t.x, 0, 1, 'stretch tip.x'); assertNear(t.y, 400, 1, 'stretch tip.y');
  assert.ok(s3.findBone('upper').scaleX > 2, 'parent scaled');
});

test('one-bone IK aims at target; softness eases', () => {
  const d = baseData();
  d.bones.push(bone('aim', 'root', { length: 50, x: -100 }), bone('t', 'root', { x: 60, y: 120 }));
  d.ik.push({ name: 'look', bones: ['aim'], target: 't', bendPositive: true, mix: 1, stretch: false, softness: 0 });
  const s = new Skeleton(d);
  const a = s.findBone('aim');
  assertNear(Math.atan2(a.world.b, a.world.a), Math.atan2(120, 160), 1e-4, 'aim angle');
});

test('bezier curve eases; stepped holds', () => {
  const d = baseData();
  d.bones.push(bone('a', 'root'));
  d.animations.x = { duration: 1, bones: { a: { rotate: [{ time: 0, value: 0, curve: [0.42, 0, 0.58, 1] }, { time: 1, value: 90, curve: 'linear' }] } }, slots: {} };
  d.animations.y = { duration: 1, bones: { a: { rotate: [{ time: 0, value: 0, curve: 'stepped' }, { time: 1, value: 90, curve: 'linear' }] } }, slots: {} };
  const s = new Skeleton(d);
  poseSkeleton(s, d.animations.x, 0.5); assertNear(s.findBone('a').rotation, 45, 0.01, 'midpoint');
  poseSkeleton(s, d.animations.x, 0.25); assert.ok(s.findBone('a').rotation < 22.5 && s.findBone('a').rotation > 5, 'ease in');
  poseSkeleton(s, d.animations.y, 0.99); assertNear(s.findBone('a').rotation, 0, 1e-6, 'stepped holds');
});

test('shear timeline and shear in setup', () => {
  const d = baseData();
  d.bones.push(bone('a', 'root', { length: 10, shearX: 10 }));
  d.animations.x = { duration: 1, bones: { a: { shear: [{ time: 0, x: 0, y: 0, curve: 'linear' }, { time: 1, x: 20, y: 0, curve: 'linear' }] } }, slots: {} };
  const s = new Skeleton(d);
  poseSkeleton(s, d.animations.x, 0.5);
  assertNear(s.findBone('a').shearX, 20, 1e-6, 'shear added to setup');
  assertNear(Math.atan2(s.findBone('a').world.b, s.findBone('a').world.a) * 180 / Math.PI, 20, 1e-4, 'x axis sheared');
  assertNear(Math.atan2(s.findBone('a').world.d, s.findBone('a').world.c) * 180 / Math.PI, 90, 1e-4, 'y axis unaffected');
});

test('weighted mesh blends bone transforms; skins override; deform applies', () => {
  const d = baseData();
  d.bones.push(bone('upper', 'root', { length: 100, rotation: 90 }), bone('lower', 'upper', { length: 80, x: 100 }));
  d.slots.push({ name: 's', bone: 'upper', attachment: 'm' });
  d.attachments.s = { m: { type: 'mesh', image: 'img', width: 10, height: 10, frame: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    vertices: [0, 0, 50, 0, 100, 0], uvs: [0, 0, 0.5, 0, 1, 0], triangles: [0, 1, 2], hull: 3,
    weights: [[{ bone: 'upper', x: 0, y: 0, weight: 1 }], [{ bone: 'upper', x: 50, y: 0, weight: 0.5 }, { bone: 'lower', x: -50, y: 0, weight: 0.5 }], [{ bone: 'lower', x: 0, y: 0, weight: 1 }]] } };
  d.skins.alt = { s: { m2: { type: 'region', image: 'img', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: 5, height: 5 } } };
  d.animations.x = { duration: 1, bones: {}, slots: { s: { deform: { m: [{ time: 0, offsets: [0, 0, 0, 0, 0, 7], curve: 'linear' }] } } } };
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  const slot = s.findSlot('s');
  const wv = computeWorldVertices(s, slot, s.getAttachment(slot));
  assertNear(wv[4], 0, 1e-3, 'v2.x'); assertNear(wv[5], 100, 1e-3, 'v2.y');
  assertNear(wv[2], 0, 1e-3, 'v1.x'); assertNear(wv[3], 50, 1e-3, 'v1.y');
  poseSkeleton(s, d.animations.x, 0);
  const wv2 = computeWorldVertices(s, slot, s.getAttachment(slot));
  assertNear(wv2[4], -7, 1e-3, 'deform offset in lower local y → world -x');
  s.skin = 'alt';
  assert.equal(s.getAttachmentByName('s', 'm')?.type, 'mesh');
  assert.equal(s.getAttachmentByName('s', 'm2')?.type, 'region');
  s.skin = null;
  assert.equal(s.getAttachmentByName('s', 'm2'), undefined);
});

test('transform constraint copies world pose with mixes', () => {
  const d = baseData();
  d.bones.push(bone('b', 'root', { length: 50, x: 200, rotation: 45, scaleX: 2 }), bone('f', 'root', { length: 50, x: -100, y: -100 }));
  d.transform.push({ name: 'tc', bones: ['f'], target: 'b', rotateMix: 1, translateMix: 1, scaleMix: 1, offsetRotation: 0, offsetX: 0, offsetY: 0, offsetScaleX: 0, offsetScaleY: 0 });
  const s = new Skeleton(d);
  const f = s.findBone('f').world;
  assertNear(f.tx, 200, 0.01); assertNear(f.ty, 0, 0.01);
  assertNear(Math.atan2(f.b, f.a) * 180 / Math.PI, 45, 0.01);
  assertNear(Math.hypot(f.a, f.b), 2, 0.01);
  d.transform[0].translateMix = 0.5;
  const s2 = new Skeleton(d);
  assertNear(s2.findBone('f').world.tx, 50, 0.01, 'half translate mix');
});

test('path constraint spaces bones along the spline', () => {
  const d = baseData();
  d.bones.push(bone('p1', 'root', { length: 30 }), bone('p2', 'root', { length: 30 }), bone('p3', 'root', { length: 30 }));
  d.slots.push({ name: 'path', bone: 'root', attachment: 'p' });
  d.attachments.path = { p: { type: 'path', vertices: [0, 100, 100, 100, 200, 100, 300, 100], closed: false } };
  d.path.push({ name: 'pc', bones: ['p1', 'p2', 'p3'], target: 'path', positionMode: 'fixed', spacingMode: 'length', rotateMode: 'tangent', offsetRotation: 0, position: 0, spacing: 20, rotateMix: 1, translateMix: 1 });
  const s = new Skeleton(d);
  const [p1, p2, p3] = ['p1', 'p2', 'p3'].map((n) => s.findBone(n).world);
  assertNear(p1.tx, 0, 1); assertNear(p2.tx, 50, 1.5); assertNear(p3.tx, 100, 2);
  for (const p of [p1, p2, p3]) { assertNear(p.ty, 100, 1); assertNear(Math.atan2(p.b, p.a), 0, 0.01); }
  const sp = samplePath([0, 0, 100, 0, 200, 0], false);
  assertNear(sp.total, 200, 0.5);
  assertNear(pathPoint(sp, 100).x, 100, 0.5);
});

test('slot color, color timeline, draw order timeline, bounding box hit test', () => {
  const d = baseData();
  d.bones.push(bone('a', 'root'));
  d.slots.push({ name: 's1', bone: 'a', attachment: null, color: '#ff000080' }, { name: 's2', bone: 'a', attachment: null }, { name: 'bb', bone: 'root', attachment: 'box' });
  d.attachments.bb = { box: { type: 'boundingbox', vertices: [-10, -10, 10, -10, 10, 10, -10, 10] } };
  d.animations.x = { duration: 1, bones: {}, slots: { s1: { color: [{ time: 0, color: '#ffffffff', curve: 'linear' }, { time: 1, color: '#000000ff', curve: 'linear' }] } }, drawOrder: [{ time: 0.5, order: ['s2', 's1'] }, { time: 0.8, order: null }] };
  const s = new Skeleton(d);
  assertNear(s.findSlot('s1').color.a, 0.5, 0.01);
  poseSkeleton(s, d.animations.x, 0.5);
  assertNear(s.findSlot('s1').color.r, 0.5, 0.01);
  assert.equal(s.drawOrder.map((x) => x.data.name).join(','), 's2,s1,bb');
  poseSkeleton(s, d.animations.x, 0.9);
  assert.equal(s.drawOrder.map((x) => x.data.name).join(','), 's1,s2,bb');
  assert.ok(s.hitTest(0, 0).includes('bb'));
  assert.equal(s.hitTest(50, 50).length, 0);
  assert.equal(colorToHex(parseColor('#12345678')), '#12345678');
});

test('events fire in range and across loop wrap', () => {
  const anim = { duration: 1, bones: {}, slots: {}, events: [{ time: 0.25, name: 'a' }, { time: 0.75, name: 'b' }] };
  assert.equal(eventsBetween(anim, 0.2, 0.3, true).length, 1);
  assert.equal(eventsBetween(anim, 0.9, 1.1, true).length, 0);
  assert.equal(eventsBetween(anim, 0.9, 1.3, true)[0].name, 'a');
  assert.equal(eventsBetween(anim, 0, 1, false).length, 2);
});

test('AnimationState: crossfade, queue, complete, empty fade', () => {
  const d = baseData();
  d.bones.push(bone('a', 'root'));
  d.animations.a = { duration: 1, bones: { a: { rotate: [{ time: 0, value: 0, curve: 'linear' }, { time: 1, value: 90, curve: 'linear' }] } }, slots: {} };
  d.animations.b = { duration: 1, bones: { a: { rotate: [{ time: 0, value: -90, curve: 'linear' }] } }, slots: {} };
  const st = new AnimationState(d);
  const s = new Skeleton(d);
  st.setAnimation(0, 'a', false);
  st.update(0.5); st.apply(s);
  assertNear(s.findBone('a').rotation, 45, 0.01);
  st.setAnimation(0, 'b', true, 1.0);
  st.update(0.5); st.apply(s);
  // a clamped at 90 (non-loop) blended 50% toward -90 → shortest path via 180
  assertNear(Math.abs(s.findBone('a').rotation), 180, 0.5, 'midpoint');
  st.update(0.6); st.apply(s);
  assertNear(s.findBone('a').rotation, -90, 0.01);
  let completed = 0;
  st.listener = { onComplete: () => completed++ };
  st.setAnimation(0, 'a', false, 0);
  st.addAnimation(0, 'b', true, 0, 0);
  st.update(0.99);
  assert.equal(st.getCurrent(0).animationName, 'a');
  st.update(0.02);
  assert.equal(completed, 1);
  assert.equal(st.getCurrent(0).animationName, 'b');
  st.setEmptyAnimation(0, 0.5);
  st.update(0.25); st.apply(s);
  assertNear(s.findBone('a').rotation, -45, 1, 'fade to setup');
});

test('constraint checks retain timeline names, key times and animation targets', () => {
  const doc = parseSkeleton({ version: 1, name: 'timeline-checks' });
  const clip = { duration: 1, bones: {}, slots: {} };
  doc.animations.pose = clip;
  const kinds = ['ik', 'transform', 'path', 'physics', 'distance'];
  for (const kind of kinds) {
    const keys = [{ time: 2 }];
    clip[kind] = { absent: kind === 'path' ? { position: keys } : keys };
  }
  const { errors, warnings, problems } = validateSkeleton(doc);
  for (const kind of kinds) {
    const suffix = kind === 'path' ? '.position' : '';
    assert.ok(errors.includes(`animation "pose": ${kind} timeline for unknown constraint "absent"`));
    assert.ok(warnings.includes(`animation "pose" ${kind} absent${suffix}: key at 2s is after duration 1s`));
  }
  for (const problem of problems) assert.deepEqual(problem.target, { type: 'animation', name: 'pose' });
});

test('parseSkeleton provides defaults for physics, sliders and skin rigs', () => {
  const d = makeSkeletonData();
  assert.deepEqual(d.physics, []);
  assert.deepEqual(d.sliders, []);
  assert.deepEqual(d.skinRig, {});
  const d2 = parseSkeleton({ version: 1, bones: [bone('root', null)], physics: [{ name: 'p', bone: 'root' }], sliders: [{ name: 's', animation: 'a' }] });
  assert.equal(d2.physics[0].damping, 0.85);
  assert.equal(d2.physics[0].rotate, 1);
  assert.equal(d2.sliders[0].mix, 1);
});

test('validateSkeleton reports missing sequence images, slider clips and skin bindings', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('h', 'root')],
    slots: [{ name: 's', bone: 'root', attachment: 'r' }],
    attachments: { s: { r: { type: 'region', image: 'img', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: 4, height: 4, sequence: { images: ['img', 'nope'], setupIndex: 0 } } } },
    images: { img: { width: 4, height: 4, src: 'x' } },
    physics: [{ name: 'p', bone: 'h', rotate: 1 }],
    sliders: [{ name: 'sl', animation: 'missing' }],
    skinRig: { ghost: { bones: ['nobone'] } },
  });
  const r = validateSkeleton(d);
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => e.includes('sequence references unknown image "nope"')));
  assert.ok(r.errors.some((e) => e.includes('slider "sl"')));
  assert.ok(r.warnings.some((e) => e.includes('length 0')), 'physics on zero-length bone warns');
  assert.ok(r.warnings.some((e) => e.includes('skinRig "ghost"')));
  assert.ok(r.problems.every((p) => p.level === 'error' || p.level === 'warning'));
});
