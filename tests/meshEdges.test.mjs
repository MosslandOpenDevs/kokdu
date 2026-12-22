// Forced edges in the triangulation and concavity limiting in auto mesh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoMeshFromAlpha, retriangulate, toggleEdge, insertConstraintEdge, limitConcavity, addVertex, removeVertex, validateSkeleton, parseSkeleton } from '../dist-runtime/skel-runtime.js';

const hasEdge = (tris, a, b) => {
  for (let t = 0; t < tris.length; t += 3) {
    const tri = [tris[t], tris[t + 1], tris[t + 2]];
    if (tri.includes(a) && tri.includes(b)) return true;
  }
  return false;
};

const square = () => ({
  type: 'mesh', image: 'img', width: 100, height: 100,
  frame: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
  vertices: [-50, -50, 50, -50, 50, 50, -50, 50, 0, -20, 0, 20],
  uvs: [0, 1, 1, 1, 1, 0, 0, 0, 0.5, 0.7, 0.5, 0.3],
  triangles: [],
  hull: 4,
});

test('insertConstraintEdge forces a diagonal that Delaunay would not pick', () => {
  const pts = [[0, 0], [10, 0], [10, 1], [0, 1]]; // flat rectangle: Delaunay uses the short diagonal 1-3 or 0-2
  let tris = [[0, 1, 2], [0, 2, 3]];
  const flat = tris.flat();
  const want = hasEdge(flat, 0, 2) ? [1, 3] : [0, 2];
  tris = insertConstraintEdge(tris, pts, want[0], want[1]);
  assert.ok(hasEdge(tris.flat(), want[0], want[1]), 'forced diagonal present');
  assert.equal(tris.length, 2, 'still two triangles');
});

test('toggleEdge keeps the edge through retriangulation, add/remove vertex remaps it', () => {
  let m = square();
  m.triangles = retriangulate(m);
  // vertices 4 and 5 are interior; force an edge between them
  m = toggleEdge(m, 4, 5);
  assert.deepEqual(m.edges, [4, 5]);
  assert.ok(hasEdge(m.triangles, 4, 5), 'edge is a triangle edge');
  // inserting a hull vertex shifts indices
  const m2 = addVertex(m, 50, 0, 1);
  assert.deepEqual(m2.edges, [5, 6], 'indices shifted after hull insertion');
  assert.ok(hasEdge(m2.triangles, 5, 6));
  // removing an endpoint drops the edge
  const m3 = removeVertex(m2, 5);
  assert.equal(m3.edges, undefined);
  // toggling again removes it
  const m4 = toggleEdge(m, 5, 4);
  assert.equal(m4.edges, undefined);
  // validation catches bad indices
  const d = parseSkeleton({ version: 1, name: 't', fps: 30, bones: [{ name: 'root', parent: null, length: 0, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }], slots: [{ name: 's', bone: 'root', attachment: 'm' }], images: { img: { src: '', width: 100, height: 100 } }, attachments: { s: { m: { ...m, edges: [0, 99] } } } });
  assert.ok(validateSkeleton(d).errors.some((e) => e.includes('forced edges')));
});

test('limitConcavity bridges deep indentations; autoMesh concavity and edges options', () => {
  // U shape: 60x60 square with a 20-wide, 40-deep notch from the top
  const w = 60, h = 60;
  const a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!(x >= 20 && x < 40 && y < 40)) a[y * w + x] = 255;
  const region = { type: 'region', image: 'img', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: w, height: h };
  const full = autoMeshFromAlpha(region, a, w, h, { padding: 0, tolerance: 1, concavity: 1 });
  const bridged = autoMeshFromAlpha(region, a, w, h, { padding: 0, tolerance: 1, concavity: 0 });
  assert.ok(bridged.hull < full.hull, `convex hull has fewer vertices (${bridged.hull} < ${full.hull})`);
  // the notch bottom (x=30, y=35 → local 0, -5) is inside the bridged mesh but outside the traced one
  const minY = (m) => Math.min(...m.vertices.filter((_, i) => i % 2 === 1));
  assert.ok(minY(full) < -20 && minY(bridged) <= -29.5, 'both reach the bottom');
  const poly = [[0, 0], [10, 0], [10, 10], [6, 10], [5, 2], [4, 10], [0, 10]];
  assert.equal(limitConcavity(poly, 0).length, 4, 'concavity 0 → hull');
  assert.equal(limitConcavity(poly, 1).length, 7, 'concavity 1 → unchanged');
  assert.ok(limitConcavity(poly, 0.5).length < 7, 'partial concavity drops the deep vertex');
  // forced edge given in image pixels: endpoints become vertices and the edge survives
  const withEdge = autoMeshFromAlpha(region, a, w, h, { padding: 0, tolerance: 1, interiorSpacing: 15, edges: [[5, 50, 55, 50]] });
  assert.ok(withEdge.edges && withEdge.edges.length === 2, 'edge recorded');
  assert.ok(hasEdge(withEdge.triangles, withEdge.edges[0], withEdge.edges[1]), 'edge present in triangulation');
});
