// Distance constraint, transform limits / shear copy, skew preservation in transform & path constraints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeleton, Skeleton, poseSkeleton, validateSkeleton, decomposeFull, applyAnimation } from '../dist-runtime/skel-runtime.js';
import { bone, makeSkeletonData, near } from './helpers/skeleton.mjs';

test('distance constraint: closer / further / exact, mix, children follow', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('t', 'root', { x: 0 }), bone('b', 'root', { x: 100 }), bone('c', 'b', { x: 10 })],
    distance: [{ name: 'd', bone: 'b', target: 't', distance: 60, mode: 'exact', mix: 1 }],
  });
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  assert.ok(near(s.findBone('b').world.tx, 60), `exact pins at 60 (got ${s.findBone('b').world.tx})`);
  assert.ok(near(s.findBone('c').world.tx, 70), 'child moved with it');
  d.distance[0].mode = 'closer';
  s.rebuild();
  poseSkeleton(s, null, 0);
  assert.ok(near(s.findBone('b').world.tx, 60), 'closer caps 100 → 60');
  d.distance[0].distance = 150;
  s.rebuild();
  poseSkeleton(s, null, 0);
  assert.ok(near(s.findBone('b').world.tx, 100), 'closer leaves 100 < 150 alone');
  d.distance[0].mode = 'further';
  s.rebuild();
  poseSkeleton(s, null, 0);
  assert.ok(near(s.findBone('b').world.tx, 150), 'further pushes out to 150');
  d.distance[0].mix = 0.5;
  s.rebuild();
  poseSkeleton(s, null, 0);
  assert.ok(near(s.findBone('b').world.tx, 125), 'mix halves the correction');
  // keyable mix via animation track
  d.distance[0].mix = 1;
  d.animations.a = { duration: 1, bones: {}, slots: {}, distance: { d: [{ time: 0, mix: 0, curve: 'linear' }, { time: 1, mix: 1, curve: 'linear' }] } };
  s.rebuild();
  poseSkeleton(s, d.animations.a, 0.5);
  assert.ok(near(s.findBone('b').world.tx, 125), `track mixes at 0.5 (got ${s.findBone('b').world.tx})`);
  assert.deepEqual(validateSkeleton(d).errors, []);
  d.distance.push({ name: 'bad', bone: 'b', target: 'b', distance: -1, mode: 'weird', mix: 1 });
  const v = validateSkeleton(d);
  assert.ok(v.errors.some((e) => e.includes('same')) && v.errors.some((e) => e.includes('>= 0')) && v.errors.some((e) => e.includes('bad mode')));
});

test('transform constraint clamps target values with limits and can copy shear', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('a', 'root', { rotation: 80, x: 300 }), bone('f', 'root')],
    transform: [{ name: 'tc', bones: ['f'], target: 'a', rotateMix: 1, translateMix: 1, scaleMix: 0, offsetRotation: 0, offsetX: 0, offsetY: 0, offsetScaleX: 0, offsetScaleY: 0, limits: { rotation: [-45, 45], x: [0, 100] } }],
  });
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  const f = decomposeFull(s.findBone('f').world);
  assert.ok(near(f.rotation, 45), `rotation clamped to 45 (got ${f.rotation})`);
  assert.ok(near(f.x, 100), `x clamped to 100 (got ${f.x})`);
  // shear copy
  d.transform[0].limits = undefined;
  d.transform[0].shearMix = 1;
  d.bones[1].shearY = 20;
  s.rebuild();
  poseSkeleton(s, null, 0);
  const f2 = decomposeFull(s.findBone('f').world);
  assert.ok(near(f2.shear, 20, 0.01), `shear copied (got ${f2.shear})`);
  assert.deepEqual(validateSkeleton(d).errors, []);
  d.transform[0].limits = { x: [10, 0] };
  assert.ok(validateSkeleton(d).errors.some((e) => e.includes('limits.x')));
});

test('transform and path constraints keep the constrained bone\'s own skew', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('a', 'root', { rotation: 30 }), bone('f', 'root', { shearY: 15 })],
    transform: [{ name: 'tc', bones: ['f'], target: 'a', rotateMix: 1, translateMix: 0, scaleMix: 0, offsetRotation: 0, offsetX: 0, offsetY: 0, offsetScaleX: 0, offsetScaleY: 0 }],
  });
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  const f = decomposeFull(s.findBone('f').world);
  assert.ok(near(f.rotation, 30, 0.01) && near(f.shear, 15, 0.01), `rotation copied, skew kept (${f.rotation}, ${f.shear})`);

  // path constraint: a straight horizontal path, bone with shear
  const d2 = parseSkeleton({
    version: 1, name: 'p', fps: 30,
    bones: [bone('root', null), bone('p', 'root'), bone('f', 'root', { shearY: 25, length: 10 })],
    slots: [{ name: 'ps', bone: 'p', attachment: 'path' }],
    attachments: { ps: { path: { type: 'path', vertices: [0, 0, 50, 0, 100, 0], closed: false } } },
    path: [{ name: 'pc', bones: ['f'], target: 'ps', positionMode: 'percent', spacingMode: 'length', rotateMode: 'tangent', offsetRotation: 0, position: 0.5, spacing: 0, rotateMix: 1, translateMix: 1 }],
  });
  const s2 = new Skeleton(d2);
  poseSkeleton(s2, null, 0);
  const f2 = decomposeFull(s2.findBone('f').world);
  assert.ok(near(f2.x, 50, 0.5), `placed mid-path (got ${f2.x})`);
  assert.ok(near(f2.shear, 25, 0.01), `skew preserved by path constraint (got ${f2.shear})`);
  // decomposeFull round-trips compose()
  assert.ok(near(decomposeFull(s2.findBone('f').world).rotation, 0, 0.01));
  void applyAnimation;
});

test('inheritRotation / inheritScale strip the parent components', () => {
  const d = makeSkeletonData({ bones: [bone('root', null), bone('p', 'root', { rotation: 90, scaleX: 2, scaleY: 2 }), bone('a', 'p', { x: 10 }), bone('b', 'p', { x: 10, inheritRotation: false }), bone('c', 'p', { x: 10, inheritScale: false })] });
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  const rot = (n) => (Math.atan2(s.findBone(n).world.b, s.findBone(n).world.a) * 180) / Math.PI;
  const sc = (n) => Math.hypot(s.findBone(n).world.a, s.findBone(n).world.b);
  assert.ok(near(rot('a'), 90) && near(sc('a'), 2), 'normal child inherits both');
  assert.ok(near(rot('b'), 0) && near(sc('b'), 2), 'no rotation: keeps scale');
  assert.ok(near(rot('c'), 90) && near(sc('c'), 1), 'no scale: keeps rotation');
  // translation is still inherited: origin of b/c sits at the parent's scaled/rotated x=10
  assert.ok(near(s.findBone('b').world.tx, 0, 1e-6) && near(s.findBone('b').world.ty, 20), 'origin inherits parent transform');
});

test('transform constraint: local + relative modes', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('t', 'root', { rotation: 30, x: 5, y: 7 }), bone('b1', 'root', { rotation: 10 }), bone('b2', 'root', { rotation: 10 })],
    transform: [
      { name: 'loc', bones: ['b1'], target: 't', local: true, rotateMix: 1, translateMix: 1, scaleMix: 0 },
      { name: 'rel', bones: ['b2'], target: 't', local: true, relative: true, rotateMix: 1, translateMix: 0, scaleMix: 0 },
    ],
  });
  const s = new Skeleton(d);
  poseSkeleton(s, null, 0);
  assert.ok(near(s.findBone('b1').rotation, 30) && near(s.findBone('b1').x, 5) && near(s.findBone('b1').y, 7), 'local copies target local values');
  assert.ok(near(s.findBone('b2').rotation, 40), 'relative adds target rotation');
});

test('physics constraint swings behind the animated bone and settles', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('head', 'root', { length: 40, rotation: 90 }), bone('hair', 'head', { x: 40, length: 50, rotation: 180 })],
    physics: [{ name: 'ph', bone: 'hair', rotate: 1, x: 0, y: 0, inertia: 0.5, strength: 0.1, damping: 0.8, mass: 1, wind: 0, gravity: 0, mix: 1, limit: 60 }],
    animations: { swing: { duration: 1, bones: { head: { rotate: [{ time: 0, value: -40, curve: 'linear' }, { time: 0.5, value: 40, curve: 'linear' }, { time: 1, value: -40, curve: 'linear' }] } }, slots: {} } },
  });
  const s = new Skeleton(d);
  poseSkeleton(s, d.animations.swing, 0.25, true, 'none');
  const rest = s.findBone('hair').rotation;
  assert.ok(near(rest, 180));
  let maxDev = 0;
  for (let i = 0; i < 60; i++) {
    s.update(1 / 60);
    poseSkeleton(s, d.animations.swing, i / 60, true, 'update');
    maxDev = Math.max(maxDev, Math.abs(s.findBone('hair').rotation - 180));
  }
  assert.ok(maxDev > 2 && maxDev <= 60 + 1e-6, `hair deviates (${maxDev.toFixed(2)}°) within the limit`);
  // no motion → settles back near rest
  for (let i = 0; i < 240; i++) {
    s.update(1 / 60);
    poseSkeleton(s, null, 0, false, 'update');
  }
  assert.ok(near(s.findBone('hair').rotation, 180, 0.5), `settled to ${s.findBone('hair').rotation}`);
  // reset clears the state instantly
  poseSkeleton(s, d.animations.swing, 0.5, true, 'reset');
  assert.ok(near(s.findBone('hair').rotation, 180, 1e-6));
});
