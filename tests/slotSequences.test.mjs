import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Skeleton, poseSkeleton, evalSequence } from '../dist-runtime/skel-runtime.js';
import { bone, makeSkeletonData, near } from './helpers/skeleton.mjs';

test('sequence evaluation modes', () => {
  const keys = [{ time: 0, mode: 'loop', index: 0, delay: 0.1 }];
  assert.equal(evalSequence(keys, 0.05, 4), 0);
  assert.equal(evalSequence(keys, 0.35, 4), 3);
  assert.equal(evalSequence(keys, 0.45, 4), 0, 'loops');
  assert.equal(evalSequence([{ time: 0, mode: 'once', index: 1, delay: 0.1 }], 5, 4), 3, 'once clamps');
  assert.equal(evalSequence([{ time: 0, mode: 'pingpong', index: 0, delay: 0.1 }], 0.45, 4), 2, 'pingpong bounces (0 1 2 3 2 ...)');
  assert.equal(evalSequence([{ time: 0, mode: 'hold', index: 2, delay: 0.1 }], 9, 4), 2);
  assert.equal(evalSequence([{ time: 1, mode: 'loop', index: 0, delay: 0.1 }], 0.5, 4), null, 'before first key');
});

test('sequence + dark color + point attachments apply through the skeleton', () => {
  const d = makeSkeletonData({
    bones: [bone('root', null), bone('b', 'root', { x: 10, y: 20, rotation: 90 })],
    slots: [{ name: 'fx', bone: 'root', attachment: 'fx', darkColor: '#ff0000' }, { name: 'pt', bone: 'b', attachment: 'p' }],
    attachments: { fx: { fx: { type: 'region', image: 'f0', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: 10, height: 10, sequence: { images: ['f0', 'f1', 'f2'], setupIndex: 1 } } }, pt: { p: { type: 'point', x: 5, y: 0, rotation: 45 } } },
    images: { f0: { width: 10, height: 10, src: 'a' }, f1: { width: 10, height: 10, src: 'b' }, f2: { width: 10, height: 10, src: 'c' } },
    animations: { a: { duration: 1, bones: {}, slots: { fx: { sequence: [{ time: 0, mode: 'loop', index: 0, delay: 0.25 }], dark: [{ time: 0, color: '#000000', curve: 'linear' }, { time: 1, color: '#0000ff', curve: 'linear' }] } } } },
  });
  const s = new Skeleton(d);
  const fx = s.findSlot('fx');
  poseSkeleton(s, null, 0);
  assert.equal(s.imageFor(fx, s.getAttachment(fx)), 'f1', 'setup frame');
  assert.ok(fx.darkColor && near(fx.darkColor.r, 1) && near(fx.darkColor.b, 0), 'setup dark color');
  poseSkeleton(s, d.animations.a, 0.6, false);
  assert.equal(s.imageFor(fx, s.getAttachment(fx)), 'f2', 'frame 2 at 0.6s');
  assert.ok(near(fx.darkColor.b, 0.6, 0.02) && near(fx.darkColor.r, 0, 0.02), 'dark interpolates');
  const p = s.getPoint('pt');
  assert.ok(near(p.x, 10) && near(p.y, 25) && near(p.rotation, 135), `point world ${JSON.stringify(p)}`);
});
