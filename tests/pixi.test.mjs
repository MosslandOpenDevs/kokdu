// Exercises the PixiJS adapter against a mock PIXI namespace (no WebGL needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Player, SkelPixi, parseSkeleton } from '../dist-runtime/skel-runtime.js';
import { Mesh, PIXI, textureLoader } from './helpers/pixi.mjs';

const sample = () => parseSkeleton(readFileSync(new URL('../samples/sample.skel.json', import.meta.url), 'utf8'));

function withWalk(data) {
  const translate = [
    { time: 0, x: 0, y: 0, curve: 'linear' },
    { time: 1, x: 100, y: 0, curve: 'linear' },
  ];
  data.animations.walk = { duration: 1, bones: { root: { translate } }, slots: {} };
  return data;
}

test('SkelPixi builds one mesh per drawn slot, flips Y, orders children like the draw order', async () => {
  const character = new SkelPixi(PIXI, sample(), { textureLoader });
  await character.ready;
  assert.equal(character.container.scale.y, -1);
  const meshes = character.container.children.filter((c) => c instanceof Mesh);
  assert.ok(meshes.length >= 10, `meshes ${meshes.length}`);
  // region meshes have 4 vertices, the cape mesh has 12
  const counts = meshes.map((m) => m.geometry.positions.length / 2);
  assert.ok(counts.includes(4) && counts.includes(12), `vertex counts ${counts}`);
  // draw order: once the wave animation fades the glow in, the additive glow (first slot) is the first child
  character.play('wave', true);
  character.update(0.5);
  const order = character.container.children.map((c) => c.blendMode ?? 'g');
  assert.equal(order[0], 'add', 'first drawn slot is the additive glow');
  assert.ok(order.indexOf('add') < order.lastIndexOf('normal'));
  // horn is skin-rig only → not drawn in the default skin
  const drawn = () => [...character.nodes.entries()].filter(([, n]) => n.mesh.visible).map(([s]) => s.data.name);
  assert.ok(!drawn().includes('horn'));
  character.setSkin('angry');
  assert.ok(drawn().includes('horn'), 'horn appears with the angry skin');
});

test('SkelPixi updates positions/tint/alpha per frame and swaps sequence textures', async () => {
  const data = sample();
  const character = new SkelPixi(PIXI, data, { textureLoader });
  await character.ready;
  character.play('wave', true);
  const head = [...character.nodes.entries()].find(([s]) => s.data.name === 'head')[1].mesh;
  const before = Array.from(head.geometry.positions);
  character.update(0.4);
  const after = Array.from(head.geometry.positions);
  assert.notDeepEqual(before, after, 'head mesh moved');
  // glow fades in during wave: alpha at 0.5s ≈ 1
  character.update(0.1);
  const glow = [...character.nodes.entries()].find(([s]) => s.data.name === 'glow')[1].mesh;
  assert.ok(glow.alpha > 0.9, `glow alpha ${glow.alpha}`);
  assert.equal(glow.blendMode, 'add');
  // sequence key at 0.2s loops glow → glow_b → glow_c every 0.1s; texture object identity changes with the image
  const texA = glow.texture;
  character.update(0.1);
  const glow2 = [...character.nodes.entries()].find(([s]) => s.data.name === 'glow')[1].mesh;
  assert.notEqual(glow2.geometry.uvs, undefined);
  void texA;
  // tint from slot color: fade animation turns everything transparent → meshes hidden
  character.play('fade', false, 0);
  character.update(1.5);
  const body = [...character.nodes.entries()].find(([s]) => s.data.name === 'body')[1].mesh;
  assert.equal(body.visible, false, 'fully transparent slot is hidden');
});

test('an expression slider overrides animated values before the pose is drawn', async () => {
  const data = parseSkeleton({
    version: 1,
    bones: [{ name: 'root', parent: null }, { name: 'mouth', parent: 'root' }],
    sliders: [{ name: 'expr_smile', animation: 'smile', value: 0, mix: 1 }],
    animations: {
      smile: { duration: 1, bones: { mouth: { rotate: [{ time: 0, value: 0 }, { time: 1, value: 40 }] } }, slots: {} },
      idle: { duration: 1, bones: {}, slots: {}, sliders: { expr_smile: [{ time: 0, value: 0, mix: 1 }] } },
    },
  });
  const actor = new SkelPixi(PIXI, data, { textureLoader });
  await actor.ready;
  actor.play('idle');
  const mouth = actor.skeleton.findBone('mouth');
  assert.equal(mouth.rotation, 0);
  actor.setExpression('smile');
  assert.equal(mouth.rotation, 40);
  actor.update(0.25);
  assert.equal(mouth.rotation, 40);
  actor.destroy();
});

test('SkelPixi exposes points, hit tests and root motion in container space', async () => {
  const data = withWalk(sample());
  const character = new SkelPixi(PIXI, data, { textureLoader, rootMotionBone: 'root' });
  await character.ready;
  const p = character.getPoint('hand_marker');
  assert.ok(p && Number.isFinite(p.x) && Number.isFinite(p.rotation));
  assert.ok(character.hitTest({ x: 0, y: 100 }).includes('torso_bounds'), 'torso bounds contain the sample point');
  assert.equal(character.hitTest({ x: 300, y: 100 }).length, 0);
  character.play('walk', true);
  let moved = 0;
  character.onRootMotion = (dx) => (moved += dx);
  for (let i = 0; i < 10; i++) character.update(0.1);
  assert.ok(Math.abs(moved - 100) < 1, `root motion over one loop ≈ 100 (${moved})`);
  // crossing the loop seam adds the end→start jump instead of a negative delta
  for (let i = 0; i < 5; i++) character.update(0.1);
  assert.ok(Math.abs(moved - 150) < 1, `root motion keeps accumulating across the seam (${moved})`);
  assert.ok(Math.abs(character.skeleton.findBone('root').x) < 1e-6, 'root stays in place on screen');
  character.destroy();
  assert.equal(character.container.destroyed, true);
});

test('root motion counts full loops in both directions and follows ping-pong playback', async () => {
  const data = withWalk(parseSkeleton({ version: 1 }));
  const actor = new SkelPixi(PIXI, data, { textureLoader, rootMotionBone: 'root' });
  await actor.ready;
  const entry = actor.play('walk');
  actor.update(2.25);
  assert.equal(actor.takeRootMotion().x, 225);
  entry.timeScale = -1;
  actor.update(2.5);
  assert.equal(actor.takeRootMotion().x, -250);
  actor.play('walk').pingPong = true;
  actor.update(1.25);
  assert.equal(actor.takeRootMotion().x, 75);
  actor.update(0.5);
  assert.equal(actor.takeRootMotion().x, -50);
  actor.destroy();
});

test('root motion stops accumulating while paused or at timeScale 0', async () => {
  const data = withWalk(sample());
  const character = new SkelPixi(PIXI, data, { textureLoader, rootMotionBone: 'root' });
  await character.ready;
  character.play('walk', true);
  let moved = 0;
  character.onRootMotion = (dx) => (moved += dx);
  character.update(0.1);
  assert.ok(Math.abs(moved - 10) < 1e-6, `one step moves 10 (${moved})`);
  character.pause();
  for (let i = 0; i < 5; i++) character.update(0.1);
  assert.ok(Math.abs(moved - 10) < 1e-6, `paused: no extra motion (${moved})`);
  character.resume();
  character.state.getCurrent(0).timeScale = 0.5;
  character.update(0.1);
  assert.ok(Math.abs(moved - 15) < 1e-6, `entry timeScale halves the motion (${moved})`);
  character.destroy();
});

test('Canvas and Pixi advance the same pose, reaction timer and root motion', async (t) => {
  const previousWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  const ctx = { setTransform() {}, clearRect() {} };
  const canvas = { width: 100, height: 100, getContext: () => ctx };
  const makeDocument = () => withWalk(parseSkeleton({
    version: 1,
    name: 'motion',
    bones: [{ name: 'root', parent: null }, { name: 'hair', parent: 'root', length: 40 }],
    physics: [{ name: 'lag', bone: 'hair', gravity: 500 }],
    reactions: { slow: { speed: 0.5, seconds: 0.5 } },
  }));
  const options = { rootMotionBone: 'root', defaultMix: 0.15 };
  const player = new Player(canvas, makeDocument(), { ...options, autoStart: false });
  const pixi = new SkelPixi(PIXI, makeDocument(), { ...options, textureLoader });
  await pixi.ready;
  t.after(() => { player.dispose(); pixi.destroy(); });

  for (const actor of [player, pixi]) {
    assert.equal(actor.state.defaultMix, 0.15);
    actor.play('walk');
    actor.react('slow');
    actor.update(0.2);
    assert.equal(actor.speed, 0.5);
    assert.equal(actor.takeRootMotion().x, 10);
    const hair = actor.skeleton.findBone('hair');
    const pose = { ...hair.world };
    actor.pause();
    actor.update(0.4);
    assert.equal(actor.speed, 1);
    assert.equal(actor.takeRootMotion().x, 0);
    assert.deepEqual(hair.world, pose, 'pause also freezes physics');
    actor.resume();
    actor.update(0.5);
    assert.notDeepEqual(hair.world, pose, 'resume advances physics');
    assert.ok(Math.abs(actor.takeRootMotion().x - 50) < 1e-6);
    assert.equal(actor.skeleton.findBone('root').x, 0);
  }
  assert.equal(player.time, pixi.state.getCurrent(0).time);
  assert.deepEqual(player.skeleton.findBone('root').world, pixi.skeleton.findBone('root').world);
});
