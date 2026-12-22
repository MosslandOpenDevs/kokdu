import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player, parseSkeleton } from '../dist-runtime/skel-runtime.js';

test('disposing from onComplete stops drawing and scheduling frames', (t) => {
  const frames = new Map();
  let nextId = 0;
  const browser = {
    window: { devicePixelRatio: 1 },
    requestAnimationFrame(callback) {
      frames.set(nextId, callback);
      return nextId++;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  for (const [key, value] of Object.entries(browser)) {
    const original = globalThis[key];
    t.after(() => {
      if (original === undefined) delete globalThis[key];
      else globalThis[key] = original;
    });
    globalThis[key] = value;
  }

  let draws = 0;
  const ctx = { setTransform() {}, clearRect() { draws++; } };
  const canvas = { width: 16, height: 16, getContext: () => ctx };
  const data = parseSkeleton({ version: 1, animations: { once: { duration: 0.01, bones: {}, slots: {} } } });
  const player = new Player(canvas, data);
  player.play('once', false);
  player.onComplete = () => player.dispose();
  const [id, tick] = frames.entries().next().value;
  frames.delete(id);
  const before = draws;
  tick(performance.now() + 50);
  assert.equal(frames.size, 0);
  assert.equal(draws, before);
  assert.equal(player.images.onLoad, null);
});
