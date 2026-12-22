// Runs against the built runtime: `pnpm build:runtime` first (pnpm test does both).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traceAlpha, autoMeshFromAlpha, interiorPoints, bakeSpring, simplifyCurve } from '../dist-runtime/skel-runtime.js';
import { bone, near } from './helpers/skeleton.mjs';

/** Alpha image with an opaque disc of radius r at the centre. */
function disc(w, h, r) {
  const a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2) <= r) a[y * w + x] = 255;
  return a;
}

test('traceAlpha follows a disc and honours maxVertices', () => {
  const w = 64, h = 64;
  const poly = traceAlpha(disc(w, h, 24), w, h, { padding: 1, tolerance: 1, maxVertices: 24 });
  assert.ok(poly.length >= 8 && poly.length <= 24, `vertex count ${poly.length}`);
  for (const [x, y] of poly) {
    const d = Math.hypot(x - w / 2, y - h / 2);
    assert.ok(d > 23 && d < 28, `outline vertex at radius ${d.toFixed(2)}`);
  }
});

test('traceAlpha picks the largest blob and ignores stray pixels', () => {
  const w = 40, h = 40;
  const a = disc(w, h, 10);
  a[2 * w + 2] = 255; // stray pixel top-left
  const poly = traceAlpha(a, w, h, { padding: 0, tolerance: 0.5 });
  for (const [x, y] of poly) assert.ok(Math.hypot(x - 20, y - 20) < 13, 'stray pixel not part of outline');
});

test('autoMeshFromAlpha maps outline to the region frame with valid uvs and triangles', () => {
  const w = 40, h = 20;
  const alpha = new Uint8Array(w * h).fill(255); // fully opaque → rectangle
  const region = { type: 'region', image: 'img', x: 100, y: 50, rotation: 90, scaleX: 1, scaleY: 1, width: 80, height: 40 };
  const mesh = autoMeshFromAlpha(region, alpha, w, h, { padding: 0, tolerance: 1, interiorSpacing: 8 });
  assert.equal(mesh.type, 'mesh');
  assert.ok(mesh.hull >= 4 && mesh.hull <= 8, `hull ${mesh.hull}`);
  assert.ok(mesh.vertices.length / 2 > mesh.hull, 'has interior vertices');
  assert.equal(mesh.uvs.length, mesh.vertices.length);
  assert.ok(mesh.triangles.length >= 6 && mesh.triangles.length % 3 === 0);
  const n = mesh.vertices.length / 2;
  for (const i of mesh.triangles) assert.ok(i >= 0 && i < n);
  for (const uv of mesh.uvs) assert.ok(uv >= -0.01 && uv <= 1.01);
  // rotated 90°: the 80x40 image occupies a 40-wide, 80-tall box centred at (100,50)
  const xs = [], ys = [];
  for (let i = 0; i < mesh.vertices.length; i += 2) { xs.push(mesh.vertices[i]); ys.push(mesh.vertices[i + 1]); }
  assert.ok(near(Math.min(...xs), 80, 1) && near(Math.max(...xs), 120, 1), `x range ${Math.min(...xs)}..${Math.max(...xs)}`);
  assert.ok(near(Math.min(...ys), 10, 1) && near(Math.max(...ys), 90, 1), `y range ${Math.min(...ys)}..${Math.max(...ys)}`);
});

test('interiorPoints stay away from the outline', () => {
  const poly = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const pts = interiorPoints(poly, 20, 100, 100);
  assert.ok(pts.length > 0);
  for (const [x, y] of pts) assert.ok(x > 8 && x < 92 && y > 8 && y < 92);
});

test('simplifyCurve keeps endpoints and extremes', () => {
  const pts = [];
  for (let i = 0; i <= 20; i++) pts.push([i / 20, Math.sin((i / 20) * Math.PI * 2) * 10]);
  const s = simplifyCurve(pts, 0.5);
  assert.ok(s.length < pts.length && s.length >= 5);
  assert.deepEqual(s[0], pts[0]);
  assert.deepEqual(s.at(-1), pts.at(-1));
});

test('bakeSpring lags behind a swinging parent, stays within limit and closes the loop', () => {
  const d = {
    version: 1, name: 't', fps: 30,
    bones: [bone('root', null), bone('head', 'root', { length: 40, rotation: 90 }), bone('hair1', 'head', { x: 40, length: 30, rotation: 180 }), bone('hair2', 'hair1', { x: 30, length: 30 })],
    slots: [], attachments: {}, skins: {}, images: {}, ik: [], transform: [], path: [], events: {},
    animations: { idle: { duration: 1, bones: { head: { rotate: [{ time: 0, value: -30, curve: 'linear' }, { time: 0.5, value: 30, curve: 'linear' }, { time: 1, value: -30, curve: 'linear' }] } }, slots: {} } },
  };
  const r = bakeSpring(d, 'idle', ['hair1', 'hair2'], { stiffness: 0.1, damping: 0.8, limit: 45, tolerance: 0 });
  assert.equal(r.frames, 31);
  for (const name of ['hair1', 'hair2']) {
    const keys = r.keys[name];
    assert.equal(keys.length, 31, `${name} keys per frame`);
    assert.ok(keys.every((k, i) => i === 0 || k.time > keys[i - 1].time), 'sorted');
    assert.ok(near(keys[0].value, keys.at(-1).value), 'loop seam closed');
    assert.ok(keys.every((k) => Math.abs(k.value) <= 45 + 1e-6), 'within limit');
    assert.ok(r.maxOffset[name] > 1, `${name} actually moves (${r.maxOffset[name]})`);
  }
  // a stiff, heavily damped chain barely moves
  const stiff = bakeSpring(d, 'idle', ['hair1'], { stiffness: 1, damping: 0, tolerance: 0 });
  assert.ok(stiff.maxOffset.hair1 < r.maxOffset.hair1);
});

test('bakeSpring gravity pulls a horizontal bone downward', () => {
  const d = {
    version: 1, name: 't', fps: 30,
    bones: [bone('root', null), bone('arm', 'root', { length: 50, rotation: 0 })],
    slots: [], attachments: {}, skins: {}, images: {}, ik: [], transform: [], path: [], events: {},
    animations: { still: { duration: 1, bones: {}, slots: {} } },
  };
  const r = bakeSpring(d, 'still', ['arm'], { gravity: 2000, stiffness: 0.02, damping: 0.5, limit: 80, warmup: 4, tolerance: 0 });
  const last = r.keys.arm.at(-1).value;
  assert.ok(last < -5, `sagged to ${last}°`);
});

test('autoMeshFromAlpha keeps every blob of a multi-part layer (two legs)', async () => {
  const { autoMeshFromAlpha, traceAlphaAll } = await import('../dist-runtime/skel-runtime.js');
  const w = 120, h = 60;
  const a = new Uint8Array(w * h);
  for (let y = 10; y < 50; y++) for (let x = 10; x < 40; x++) a[y * w + x] = 255; // left blob
  for (let y = 10; y < 50; y++) for (let x = 80; x < 110; x++) a[y * w + x] = 255; // right blob
  const blobs = traceAlphaAll(a, w, h, { padding: 0, tolerance: 1 });
  assert.equal(blobs.length, 2, 'two outlines');
  const region = { type: 'region', image: 'img', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: w, height: h };
  const mesh = autoMeshFromAlpha(region, a, w, h, { padding: 0, tolerance: 1 });
  const xs = [];
  for (let i = 0; i < mesh.vertices.length; i += 2) xs.push(mesh.vertices[i]);
  // hull spans both blobs (x from -50 to +50 in local units) and some triangle covers the right blob's centre
  assert.ok(Math.min(...xs) < -45 && Math.max(...xs) > 45, `hull x range ${Math.min(...xs)}..${Math.max(...xs)}`);
  const inTri = (px, py) => {
    for (let t = 0; t < mesh.triangles.length; t += 3) {
      const [i0, i1, i2] = [mesh.triangles[t], mesh.triangles[t + 1], mesh.triangles[t + 2]];
      const ax = mesh.vertices[i0 * 2], ay = mesh.vertices[i0 * 2 + 1], bx = mesh.vertices[i1 * 2], by = mesh.vertices[i1 * 2 + 1], cx = mesh.vertices[i2 * 2], cy = mesh.vertices[i2 * 2 + 1];
      const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by), d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy), d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
      if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
    }
    return false;
  };
  assert.ok(inTri(95 - 60, 30 - 30), 'right blob centre is covered');
  assert.ok(inTri(25 - 60, 0), 'left blob centre is covered');
});
