// Reactions: emotion presets from the machines' triggers, validation, runtime react() with physics
// agitation and speed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PIXI, textureLoader } from './helpers/pixi.mjs';
import { parseSkeleton, validateSkeleton, buildPartTree, applyMotionPreset, presetStateMachine, presetExpressions, presetReactions, applyReaction, collectTriggers, StateMachine, AnimationState, Skeleton, SkelPixi, defaultPhysics } from '../dist-runtime/skel-runtime.js';

const region = (image, x, y, w, h) => ({ type: 'region', image, x, y, rotation: 0, scaleX: 1, scaleY: 1, width: w, height: h });
const img = (w, h) => ({ width: w, height: h, src: 'data:,' });

function reactionDocument() {
  const d = parseSkeleton({ version: 1, name: 'f', bones: [
    { name: 'root', parent: null }, { name: 'hips', parent: 'root', y: 100, rotation: 90, length: 50 }, { name: 'torso', parent: 'hips', x: 50, length: 80 }, { name: 'head', parent: 'torso', x: 80, length: 60 },
    { name: 'ctl_mouth', parent: 'head', x: 10 }, { name: 'bun_l', parent: 'head', x: 60, y: 10, rotation: 20, length: 50 },
  ], slots: [
    { name: 'mouth', bone: 'ctl_mouth', attachment: 'mouth' }, { name: 'bun_l', bone: 'bun_l', attachment: 'bun_l' }, { name: 'face', bone: 'head', attachment: 'face' },
  ], attachments: {
    mouth: { mouth: region('mouth', 0, 0, 20, 10) }, bun_l: { bun_l: region('bun_l', 25, 0, 50, 20) }, face: { face: region('face', 30, 0, 60, 60) },
  }, images: { mouth: img(20, 10), bun_l: img(50, 20), face: img(60, 60) } });
  d.parts = buildPartTree([
    { id: 'mouth', tag: 'mouth', slot: 'mouth', bone: 'ctl_mouth' }, { id: 'bun_l', tag: 'bun_l', slot: 'bun_l', bone: 'bun_l' }, { id: 'face', tag: 'face', slot: 'face', bone: 'head' },
  ], { source: { width: 300, height: 300 } });
  for (const p of ['idle', 'cheer', 'slump']) applyMotionPreset(d, p);
  presetStateMachine(d);
  presetExpressions(d, { blinkEvery: 1 });
  d.physics.push({ ...defaultPhysics('phys_bun', 'bun_l'), rotate: 1, strength: 0.1, damping: 0.85, inertia: 0.5 });
  return d;
}

test('presetReactions keeps only the triggers the machines listen to and validates clean', () => {
  const d = reactionDocument();
  assert.deepEqual([...collectTriggers(d)].sort(), ['cheer', 'quiet', 'slump', 'talk']);
  const r = presetReactions(d);
  assert.deepEqual(r.added.sort(), ['calm', 'happy', 'quiet', 'sad', 'talk']);
  assert.ok(r.skipped.some((s) => s.name === 'excited' && /celebrate/.test(s.reason)));
  assert.deepEqual(d.reactions.happy.fire, ['cheer', 'talk']);
  assert.equal(d.reactions.sad.speed, 0.85);
  assert.equal(d.reactions.calm.fire, undefined);
  const v = validateSkeleton(d);
  assert.ok(v.ok, v.errors.join('; '));
  assert.ok(!v.warnings.some((w) => /reaction/.test(w)), v.warnings.join('; '));
  // second run keeps existing ones; overwrite replaces
  assert.deepEqual(presetReactions(d).added, []);
  d.reactions.happy.physics = 9;
  presetReactions(d, { overwrite: true, only: ['happy'] });
  assert.equal(d.reactions.happy.physics, 1.4);
  // the file round-trips
  const back = parseSkeleton(JSON.stringify(d));
  assert.deepEqual(back.reactions, d.reactions);
});

test('validateReactions flags unknown machines, bad numbers and unknown triggers', () => {
  const d = reactionDocument();
  d.reactions = { odd: { fire: ['dance'], machine: 'nope', physics: 12 }, lazy: {} };
  const v = validateSkeleton(d);
  assert.ok(v.errors.some((e) => /reaction "odd": unknown state machine "nope"/.test(e)));
  assert.ok(v.errors.some((e) => /reaction "odd": physics/.test(e)));
  assert.ok(v.warnings.some((w) => /reaction "lazy" does nothing/.test(w)));
  d.reactions = { odd: { fire: ['dance'] } };
  assert.ok(validateSkeleton(d).warnings.some((w) => /no state machine listens to trigger "dance"/.test(w)));
});

test('applyReaction fires on the running machine and changes its state', () => {
  const d = reactionDocument();
  presetReactions(d);
  const skel = new Skeleton(d), st = new AnimationState(d);
  const sm = new StateMachine('body', d, st, skel).start();
  assert.equal(sm.state, 'idle');
  assert.deepEqual(applyReaction(d.reactions.happy, [['body', sm]]), ['body']);
  assert.equal(sm.state, 'cheer');
  const face = sm.layers.find((l) => l !== sm.base);
  assert.equal(face.state, 'talk');
  assert.deepEqual(applyReaction(d.reactions.happy, [['body', sm]]), ['body'], '"*" → cheer re-enters (restarts the clip)');
  assert.deepEqual(applyReaction({ fire: ['quiet'], machine: 'other' }, [['body', sm]]), [], 'machine filter');
});

test('runtime react(): triggers, physics agitation and speed for the reaction duration, then back to normal', async () => {
  const d = reactionDocument();
  presetReactions(d);
  const character = new SkelPixi(PIXI, d, { textureLoader, stateMachine: 'body' });
  await character.ready;
  assert.deepEqual(character.reactions.sort(), ['calm', 'happy', 'quiet', 'sad', 'talk']);
  assert.deepEqual(character.react('sad'), ['body']);
  assert.equal(character.stateMachine('body').state, 'slump');
  assert.equal(character.speed, 0.85);
  assert.equal(character.skeleton.physics[0].intensity, 0.55);
  for (let i = 0; i < 60; i++) character.update(1 / 60); // 1 s of the 3 s reaction
  assert.equal(character.speed, 0.85);
  assert.equal(character.skeleton.physics[0].intensity, 0.55, 'intensity survives AnimationState.apply → setToSetupPose');
  for (let i = 0; i < 150; i++) character.update(1 / 60); // past 3 s
  assert.equal(character.speed, 1);
  assert.equal(character.skeleton.physics[0].intensity, 1);
  // a new reaction replaces the previous one; react(null) ends it early
  character.react('happy');
  assert.equal(character.skeleton.physics[0].intensity, 1.4);
  character.react(null);
  assert.equal(character.skeleton.physics[0].intensity, 1);
  assert.throws(() => character.react('furious'), /unknown reaction/);
});

test('physics intensity scales the swing: 0 freezes, 2 lags more than 1', () => {
  const swing = (intensity) => {
    const d = reactionDocument();
    const skel = new Skeleton(d);
    const c = skel.physics[0];
    c.intensity = intensity;
    skel.updateWorldTransform('reset');
    // jerk the whole body sideways over a few frames and measure how far the bun bone deviates from its pose
    let maxDev = 0;
    for (let i = 0; i < 20; i++) {
      skel.findBone('bun_l').rotation = 20; // what AnimationState.apply would do each frame
      skel.findBone('root').x += 6;
      skel.update(1 / 60);
      skel.updateWorldTransform('update');
      maxDev = Math.max(maxDev, Math.abs(skel.findBone('bun_l').rotation - 20));
    }
    return maxDev;
  };
  const frozen = swing(0), normal = swing(1), strong = swing(2);
  assert.ok(frozen < 1e-6, `frozen deviates ${frozen}`);
  assert.ok(normal > 0.5, `normal deviates ${normal}`);
  assert.ok(strong > normal, `strong ${strong} > normal ${normal}`);
});
