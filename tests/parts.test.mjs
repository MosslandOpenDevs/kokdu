// Part model: role normalization and validation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleOf, groupOf, parseSkeleton, validateSkeleton } from '../dist-runtime/skel-runtime.js';
const emptySkeleton = (name) => parseSkeleton({ version: 1, name, bones: [{ name: 'root', parent: null }] });

test('roleOf normalizes layer tags, part names and bone-style names', () => {
  assert.deepEqual(roleOf('handwear-l'), { role: 'hand', side: 'l', base: 'handwear' });
  assert.deepEqual(roleOf('arm_upper_r'), { role: 'arm_upper', side: 'r', base: 'arm_upper' });
  assert.equal(roleOf('leg_lower_l').role, 'leg_lower');
  assert.equal(roleOf('front hair').role, 'hair_front');
  assert.equal(roleOf('hairb').role, 'hair_back');
  assert.equal(roleOf('torso_clothing').role, 'torso');
  assert.equal(roleOf('face_eye_l_open').role, 'eye');
  assert.equal(roleOf('face_eye_l_open').side, 'l');
  assert.equal(roleOf('face_head_base').role, 'head');
  assert.equal(roleOf('ear_r').role, 'ear');
  assert.equal(roleOf('residual_2').role, 'residual');
  assert.equal(roleOf('objects').role, 'prop');
  assert.equal(roleOf('held object').role, 'prop');
  assert.equal(roleOf('umbrella_r').role, 'prop');
  assert.equal(roleOf('mystery_thing').role, 'unknown');
  assert.equal(groupOf('arm_lower', 'l').id, 'grp_arm_l');
  assert.equal(groupOf('eye', 'r').id, 'grp_head');
  assert.equal(groupOf('tail'), null);
});

test('documents without parts are untouched; bad part references are validation errors', () => {
  const plain = parseSkeleton({ version: 1, name: 'p', bones: [{ name: 'root', parent: null }] });
  assert.equal(plain.parts, undefined);
  assert.ok(validateSkeleton(plain).ok);
  const d = emptySkeleton('x');
  d.images.a = { width: 4, height: 4, src: 'data:,' };
  d.slots.push({ name: 'a', bone: 'root', attachment: 'a' });
  d.attachments.a = { a: { type: 'region', image: 'a', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: 4, height: 4 } };
  d.parts = { items: [
    { id: 'g', name: 'G', role: 'group', parent: 'g2', children: ['a', 'zz'] },
    { id: 'g2', name: 'G2', role: 'group', parent: 'g' },
    { id: 'a', name: 'A', role: 'unknown', parent: 'g', slot: 'a', bone: 'nope', hidden: { image: 'missing', pixels: 3 } },
    { id: 'a', name: 'dup', role: 'unknown', parent: null },
  ] };
  const v = validateSkeleton(parseSkeleton(d));
  assert.equal(v.ok, false);
  const text = v.errors.join('\n');
  for (const needle of ['duplicate part id "a"', 'unknown child "zz"', 'unknown bone "nope"', 'hidden image "missing"', 'parent cycle']) assert.ok(text.includes(needle), needle + '\n' + text);
  assert.ok(v.problems.some((p) => p.target?.type === 'part'));
  // round trip keeps the tree
  const again = parseSkeleton(JSON.parse(JSON.stringify(d)));
  assert.equal(again.parts.items.length, 4);
});

