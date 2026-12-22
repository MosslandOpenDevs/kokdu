// Face expression presets: blink and talk clips and the face layer of the state machine
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeleton, validateSkeleton, buildPartTree, presetExpressions, applyMotionPreset, presetStateMachine, StateMachine, AnimationState, Skeleton } from '../dist-runtime/skel-runtime.js';

const region = (image, x, y, w, h) => ({ type: 'region', image, x, y, rotation: 0, scaleX: 1, scaleY: 1, width: w, height: h });
const img = (w, h) => ({ width: w, height: h, src: 'data:,' });

function faceDoc() {
  const d = parseSkeleton({ version: 1, name: 'f', bones: [
    { name: 'root', parent: null }, { name: 'hips', parent: 'root', y: 100, rotation: 90, length: 50 }, { name: 'torso', parent: 'hips', x: 50, length: 80 }, { name: 'head', parent: 'torso', x: 80, length: 60 },
    { name: 'ctl_eye_l', parent: 'head', x: 30, y: 10 }, { name: 'ctl_mouth', parent: 'head', x: 10 }, { name: 'bun_l', parent: 'head', x: 60, y: 10, rotation: 20, length: 50 }, { name: 'braid', parent: 'hips', x: 0, y: -20, rotation: 180, length: 40 }, { name: 'arm_upper_l', parent: 'torso', x: 70, y: 30, rotation: 150, length: 50 },
  ], slots: [
    { name: 'eye_l', bone: 'ctl_eye_l', attachment: 'eye_l' }, { name: 'eye_r', bone: 'head', attachment: 'eye_r_open' }, { name: 'mouth', bone: 'ctl_mouth', attachment: 'mouth' },
    { name: 'bun_l', bone: 'bun_l', attachment: 'bun_l' }, { name: 'braid', bone: 'braid', attachment: 'braid' }, { name: 'collar', bone: 'torso', attachment: 'collar' }, { name: 'face', bone: 'head', attachment: 'face' },
  ], attachments: {
    eye_l: { eye_l: region('eye_l', 0, 0, 12, 10) }, eye_r: { eye_r_open: region('eye_r_open', 0, 0, 12, 10), eye_r_closed: region('eye_r_closed', 0, 0, 12, 4) }, mouth: { mouth: region('mouth', 0, 0, 20, 10) },
    bun_l: { bun_l: region('bun_l', 25, 0, 50, 20) }, braid: { braid: region('braid', 20, 0, 40, 30) }, collar: { collar: region('collar', 60, 0, 60, 30) }, face: { face: region('face', 30, 0, 60, 60) },
  }, images: { eye_l: img(12, 10), eye_r_open: img(12, 10), eye_r_closed: img(12, 4), mouth: img(20, 10), bun_l: img(50, 20), braid: img(40, 30), collar: img(60, 30), face: img(60, 60) } });
  d.parts = buildPartTree([
    { id: 'eye_l', tag: 'eye_l', slot: 'eye_l', bone: 'ctl_eye_l' }, { id: 'eye_r', tag: 'eye_r', slot: 'eye_r', bone: 'head' }, { id: 'mouth', tag: 'mouth', slot: 'mouth', bone: 'ctl_mouth' },
    { id: 'bun_l', tag: 'bun_l', slot: 'bun_l', bone: 'bun_l' }, { id: 'braid', tag: 'braid', slot: 'braid', bone: 'braid' }, { id: 'collar', tag: 'collar', slot: 'collar', bone: 'torso' }, { id: 'face', tag: 'face', slot: 'face', bone: 'head' },
  ], { source: { width: 300, height: 300 } });
  return d;
}

test('presetExpressions builds blink/talk from variants or control bones and an auto-blinking face layer', () => {
  const d = faceDoc();
  applyMotionPreset(d, 'idle'); presetStateMachine(d);
  const r = presetExpressions(d, { blinkEvery: 1 });
  assert.deepEqual(r.animations.sort(), ['blink', 'face_idle', 'talk']);
  assert.deepEqual(r.eyes.sort((a, b) => a.slot.localeCompare(b.slot)), [{ slot: 'eye_l', method: 'bone' }, { slot: 'eye_r', method: 'attachment' }]);
  assert.deepEqual(r.mouth, { slot: 'mouth', method: 'bone' });
  assert.equal(d.animations.blink.slots.eye_r.attachment[1].name, 'eye_r_closed');
  assert.equal(d.animations.blink.bones.ctl_eye_l.scale[1].x, 0.1, "upright head: screen-vertical squash is local X");
  assert.equal(r.machine, 'body'); assert.equal(r.layer, 'face');
  const layer = d.stateMachines.body.layers.face;
  assert.deepEqual(Object.keys(layer.states).sort(), ['blink', 'eyes_open', 'talk']);
  assert.ok(validateSkeleton(d).ok, validateSkeleton(d).errors.join('; '));
  // runtime: the face layer blinks on its own after face_idle completes, body layer keeps idling
  const skel = new Skeleton(d), st = new AnimationState(d);
  const sm = new StateMachine('body', d, st, skel).start();
  const face = sm.layers.find((l) => l !== sm.base);
  assert.equal(face.state, 'eyes_open');
  let blinked = false;
  for (let i = 0; i < 80; i++) { st.update(1 / 60); sm.update(); if (face.state === 'blink') blinked = true; }
  assert.ok(blinked, 'the face layer entered blink by itself');
  assert.equal(sm.state, 'idle');
  assert.equal(sm.fire('talk'), 'talk');
  assert.equal(face.state, 'talk');
  assert.equal(sm.fire('quiet'), 'eyes_open');
  // a document without eyes/mouth parts yields nothing and no machine
  const plain = parseSkeleton({ version: 1, name: 'p', bones: [{ name: 'root', parent: null }] });
  assert.deepEqual(presetExpressions(plain).animations, []);
});

test('variants on a dedicated control bone blink/talk with a squash around the swap (not a two-frame flip)', () => {
  const d = parseSkeleton({ version: 1, name: 's', bones: [{ name: 'root', parent: null }, { name: 'head', parent: 'root', length: 60 }, { name: 'ctl_eye', parent: 'head', x: 20 }, { name: 'ctl_mouth', parent: 'head', x: 10 }],
    slots: [{ name: 'eye', bone: 'ctl_eye', attachment: 'eye_open' }, { name: 'mouth', bone: 'ctl_mouth', attachment: 'mouth_open' }],
    attachments: { eye: { eye_open: region('eo', 0, 0, 12, 10), eye_closed: region('ec', 0, 0, 12, 4) }, mouth: { mouth_open: region('mo', 0, 0, 20, 14), mouth_closed: region('mc', 0, 0, 20, 8) } },
    images: { eo: img(12, 10), ec: img(12, 4), mo: img(20, 14), mc: img(20, 8) } });
  d.parts = buildPartTree([{ id: 'eye', tag: 'eye', slot: 'eye', bone: 'ctl_eye' }, { id: 'mouth', tag: 'mouth', slot: 'mouth', bone: 'ctl_mouth' }], { source: { width: 100, height: 100 } });
  const r = presetExpressions(d);
  assert.deepEqual(r.eyes, [{ slot: 'eye', method: 'attachment+squash' }]); assert.equal(r.mouth.method, 'attachment+squash');
  const blink = d.animations.blink;
  assert.equal(blink.slots.eye.attachment[1].name, 'eye_closed');
  const sq = blink.bones.ctl_eye.scale;
  assert.ok(sq.some((k) => k.y < 0.4), 'eye squashes shut'); assert.equal(sq[sq.length - 1].y, 1); assert.equal(blink.duration, 0.24);
  const closedAt = blink.slots.eye.attachment[1].time;
  assert.ok(sq.some((k) => k.time === closedAt && k.y < 0.4), 'the squash bottoms out exactly when the closed drawing takes over');
  const talk = d.animations.talk;
  assert.ok(talk.bones.ctl_mouth.scale.some((k) => k.y > 1), 'open mouth overshoots'); assert.ok(talk.bones.ctl_mouth.scale.some((k) => k.y <= 0.5));
  assert.ok(validateSkeleton(d).ok, validateSkeleton(d).errors.join('; '));
});

test('pupils and outlines disappear for the same interval as the closing eye', () => {
  const doc = faceDoc();
  doc.attachments.eye_l.eye_l_closed = region('eye_l', 0, 0, 12, 4);
  for (const side of ['l', 'r']) {
    const eye = doc.slots.find((slot) => slot.name === `eye_${side}`);
    for (const suffix of ['pupil', 'line']) {
      const name = `${eye.name}_${suffix}`;
      doc.slots.push({ name, bone: eye.bone, attachment: name });
      doc.attachments[name] = { [name]: region('eye_l', 0, 0, 6, 4) };
    }
  }
  presetExpressions(doc);
  const { slots } = doc.animations.blink;
  for (const eye of ['eye_l', 'eye_r']) {
    const times = slots[eye].attachment.map((key) => key.time);
    assert.deepEqual(times, eye === 'eye_l' ? [0, 0.07, 0.15] : [0, 0.06, 0.14]);
    for (const helper of [`${eye}_pupil`, `${eye}_line`]) {
      const keys = slots[helper].attachment;
      assert.deepEqual(keys.map((key) => key.time), times);
      assert.deepEqual(keys.map((key) => key.name), [helper, null, helper]);
    }
  }
});
