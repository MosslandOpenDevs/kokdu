import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import * as runtime from '../dist-runtime/skel-runtime.js';
import { auditAnimation, loadPictures } from '../tools/motion-audit.mjs';

test('clip audits reuse decoded pictures and report missing images on every clip', async () => {
  const doc = runtime.parseSkeleton({ version: 1, name: 'image-checks' });
  const buffer = createCanvas(8, 8).toBuffer('image/png');
  doc.images = {
    present: { width: 8, height: 8, src: 'part.png' },
    missing: { width: 8, height: 8, src: 'missing.png' },
  };
  const reads = [];
  const pictures = await loadPictures(doc.images, (file) => {
    reads.push(file);
    return file === 'part.png' ? buffer : null;
  });
  assert.equal(pictures.cache.size, 1);
  for (const clip of ['idle', 'wave']) {
    doc.animations[clip] = { duration: 1, bones: {}, slots: {} };
    const result = await auditAnimation(doc, clip, { frames: 2, sheetFrames: 1, size: 64, pictures });
    assert.equal(result.passed, false);
    assert.deepEqual(result.missingImages, ['missing']);
    assert.equal(result.emptyFrames, 2);
    assert.equal(result.loop, clip === 'idle');
  }
  assert.deepEqual(reads, ['part.png', 'missing.png']);
});

test('one-shot audits start springs at rest and simulate exactly one clip duration', async () => {
  const doc = runtime.parseSkeleton({ version: 1, physics: [{ name: 'spring', bone: 'root' }] });
  doc.animations.wave = { duration: 1, bones: {}, slots: {} };
  const samples = [];
  function poseSkeleton(skeleton, clip, time, loop, mode) {
    if (clip) samples.push([time, mode, skeleton.deltaTime]);
    runtime.poseSkeleton(skeleton, clip, time, loop, mode);
  }
  await auditAnimation(doc, 'wave', {
    frames: 4, size: 64, sheetFrames: 1, runtime: { ...runtime, poseSkeleton },
  });
  assert.deepEqual(samples, [
    [0, 'reset', 0], [1 / 3, 'update', 1 / 3], [2 / 3, 'update', 1 / 3], [1, 'update', 1 / 3],
  ]);
});
