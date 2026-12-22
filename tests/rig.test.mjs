import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';

const script = fileURLToPath(new URL('../tools/rig.mjs', import.meta.url));

function output(t, input) {
  const folder = mkdtempSync(path.join(tmpdir(), 'kokdu-rig-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(path.join(folder, 'parts.json'), JSON.stringify(input));
  return folder;
}

function build(folder, ...args) {
  const result = spawnSync(process.execPath, [script, folder, ...args], { encoding: 'utf8' });
  const report = JSON.parse(readFileSync(path.join(folder, 'rig.json'), 'utf8'));
  assert.deepEqual(report, JSON.parse(result.stdout));
  return { status: result.status, stderr: result.stderr, report };
}

test('duplicate parts stop the build with a report and no preview', (t) => {
  const out = output(t, { order: ['head', 'torso', 'head'], parts: { head: {}, torso: {} } });
  const { status, stderr, report } = build(out);
  assert.equal(status, 1);
  assert.match(stderr, /Duplicate part/);
  assert.equal(report.validation.ok, false);
  assert.equal(report.file, null);
  assert.equal(existsSync(path.join(out, 'index.html')), false);
});

function figure(t) {
  // The straight rectangular arm folds over at the elbow during the wave.
  const parts = {
    arm_r: { rect: [98, 64, 22, 58] },
    torso: { rect: [43, 58, 58, 67] },
    head: { rect: [43, 10, 58, 59] },
  };
  const joints = {
    hips: [71.5, 116.7], neck: [71.5, 68.7], head: [71.5, 61.5], head_top: [71.5, 12],
    shoulder_r: [108.5, 76], elbow_r: [108.5, 92.2], wrist_r: [108.5, 108.3], hand_r: [108.5, 118.5],
  };
  const out = output(t, {
    name: 'Figure', source: { size: [144, 192] }, rig: { joints }, parts, order: Object.keys(parts),
  });
  mkdirSync(path.join(out, 'parts'));
  mkdirSync(path.join(out, 'checks'));
  const assembled = createCanvas(144, 192);
  for (const [name, { rect: [x, y, w, h] }] of Object.entries(parts)) {
    const image = createCanvas(w, h);
    image.getContext('2d').fillRect(2, 2, w - 4, h - 4);
    assembled.getContext('2d').drawImage(image, x, y);
    writeFileSync(path.join(out, 'parts', `${name}.png`), image.toBuffer('image/png'));
  }
  writeFileSync(path.join(out, 'checks', 'reassembled.png'), assembled.toBuffer('image/png'));
  return out;
}

test('a failed skeleton validation retains its diagnostics and skips the preview', (t) => {
  const out = figure(t);
  const manifest = path.join(out, 'parts.json');
  const input = JSON.parse(readFileSync(manifest, 'utf8'));
  input.parts.head.rect[2] = 0;
  writeFileSync(manifest, JSON.stringify(input));
  const { status, report } = build(out);
  assert.equal(status, 1);
  assert.match(report.validation.errors.join(' '), /bounds width/);
  assert.equal(report.setup, null);
  assert.equal(report.file, null);
  assert.equal(existsSync(path.join(out, 'index.html')), false);
});

test('motion warnings preserve the preview and fail only in strict mode', (t) => {
  const out = figure(t);
  for (const strict of [false, true]) {
    const { status, stderr, report } = build(out, ...(strict ? ['--strict'] : []));
    assert.equal(report.validation.ok, true, stderr);
    assert.equal(report.motion.wave.passed, false);
    assert.match(stderr, /Motion warning \(wave\)/);
    assert.equal(status, strict ? 1 : 0);
    assert.ok(existsSync(path.join(out, 'index.html')));
  }
});
