import { apply, compose, invert, type Mat } from './math';
import type { Skeleton, Slot } from './skeleton';
import type { MeshAttachment, RegionAttachment, VertexAttachment, VertexWeight } from './types';

// ---------------------------------------------------------------------------
// Posing
// ---------------------------------------------------------------------------

/**
 * World-space vertex positions of a mesh for the slot's current pose.
 * `deform` (optional) holds per-vertex offsets added in vertex space.
 */
export function computeWorldVertices(skeleton: Skeleton, slot: Slot, mesh: VertexAttachment, deform: number[] | null = slot.deform): Float32Array {
  const n = mesh.vertices.length / 2;
  const out = new Float32Array(n * 2);
  const hasDeform = !!deform && deform.length >= n * 2;
  if (mesh.type === 'mesh' && mesh.weights && mesh.weights.length === n) {
    const cache = new Map<string, Mat | null>();
    const worldOf = (name: string) => {
      if (!cache.has(name)) cache.set(name, skeleton.findBone(name)?.world ?? null);
      return cache.get(name)!;
    };
    for (let i = 0; i < n; i++) {
      let wx = 0;
      let wy = 0;
      const dx = hasDeform ? deform![i * 2] : 0;
      const dy = hasDeform ? deform![i * 2 + 1] : 0;
      for (const inf of mesh.weights[i]) {
        const m = worldOf(inf.bone);
        if (!m) continue;
        const p = apply(m, inf.x + dx, inf.y + dy);
        wx += p.x * inf.weight;
        wy += p.y * inf.weight;
      }
      out[i * 2] = wx;
      out[i * 2 + 1] = wy;
    }
  } else {
    const m = slot.bone.world;
    for (let i = 0; i < n; i++) {
      const x = mesh.vertices[i * 2] + (hasDeform ? deform![i * 2] : 0);
      const y = mesh.vertices[i * 2 + 1] + (hasDeform ? deform![i * 2 + 1] : 0);
      const p = apply(m, x, y);
      out[i * 2] = p.x;
      out[i * 2 + 1] = p.y;
    }
  }
  return out;
}

/** Vertex positions in the slot bone's local space, honouring weights (setup pose of the weights). */
export function meshLocalVertices(skeleton: Skeleton, slot: Slot, mesh: VertexAttachment): number[] {
  if (mesh.type !== 'mesh' || !mesh.weights) return mesh.vertices.slice();
  const world = computeWorldVertices(skeleton, slot, mesh, null);
  const inv = invert(slot.bone.world);
  const out: number[] = [];
  for (let i = 0; i < world.length; i += 2) {
    const p = apply(inv, world[i], world[i + 1]);
    out.push(p.x, p.y);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Construction / editing helpers (all in the slot bone's local space)
// ---------------------------------------------------------------------------

export function frameMatrix(mesh: Pick<MeshAttachment, 'frame'>): Mat {
  const f = mesh.frame;
  return compose(f.x, f.y, f.rotation, f.scaleX, f.scaleY);
}

/** UV for a local-space point, derived from the mesh's image frame. */
export function uvForPoint(mesh: MeshAttachment, x: number, y: number): [number, number] {
  const p = apply(invert(frameMatrix(mesh)), x, y);
  return [0.5 + p.x / mesh.width, 0.5 - p.y / mesh.height];
}

/** Convert a region attachment into a 4-vertex mesh covering the same rectangle. */
export function regionToMesh(region: RegionAttachment): MeshAttachment {
  const hw = region.width / 2;
  const hh = region.height / 2;
  const m = compose(region.x, region.y, region.rotation, region.scaleX, region.scaleY);
  const corners = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ];
  const vertices: number[] = [];
  for (const [x, y] of corners) {
    const p = apply(m, x, y);
    vertices.push(round3(p.x), round3(p.y));
  }
  return {
    type: 'mesh',
    image: region.image,
    width: region.width,
    height: region.height,
    frame: { x: region.x, y: region.y, rotation: region.rotation, scaleX: region.scaleX, scaleY: region.scaleY },
    vertices,
    uvs: [0, 1, 1, 1, 1, 0, 0, 0],
    triangles: [0, 1, 2, 0, 2, 3],
    hull: 4,
  };
}

/** Recompute triangles from the vertex set: Delaunay, forced edges (`mesh.edges`), then cull triangles outside the hull polygon. */
export function retriangulate(mesh: MeshAttachment): number[] {
  const pts: [number, number][] = [];
  for (let i = 0; i < mesh.vertices.length; i += 2) pts.push([mesh.vertices[i], mesh.vertices[i + 1]]);
  let tris = delaunay(pts);
  const n = pts.length;
  for (let i = 0; i + 1 < (mesh.edges?.length ?? 0); i += 2) {
    const a = mesh.edges![i];
    const b = mesh.edges![i + 1];
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) continue;
    tris = insertConstraintEdge(tris, pts, a, b);
  }
  const hull = pts.slice(0, mesh.hull);
  if (hull.length >= 3) {
    tris = tris.filter((t) => {
      const cx = (pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3;
      const cy = (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3;
      return pointInPolygon(cx, cy, hull);
    });
  }
  // consistent winding (counter-clockwise in Y-up space)
  const out: number[] = [];
  for (const [a, b, c] of tris) {
    const area = (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[c][0] - pts[a][0]) * (pts[b][1] - pts[a][1]);
    if (area >= 0) out.push(a, b, c);
    else out.push(a, c, b);
  }
  return out;
}

/** Does the triangle list already contain edge a-b? */
function hasEdge(tris: [number, number, number][], a: number, b: number): boolean {
  return tris.some((t) => (t.includes(a) && t.includes(b)));
}

/** Proper intersection of segments p1-p2 and p3-p4 (shared endpoints do not count). */
function segmentsCross(p1: [number, number], p2: [number, number], p3: [number, number], p4: [number, number]): boolean {
  const d = (a: [number, number], b: [number, number], c: [number, number]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Ear-clipping triangulation of a simple polygon given as vertex indices (any winding). */
function earClip(poly: number[], pts: [number, number][]): [number, number, number][] {
  const out: [number, number, number][] = [];
  const ring = poly.slice();
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = pts[ring[i]];
    const q = pts[ring[(i + 1) % ring.length]];
    area += p[0] * q[1] - q[0] * p[1];
  }
  if (area < 0) ring.reverse();
  let guard = 0;
  while (ring.length > 3 && guard++ < 1000) {
    let clipped = false;
    for (let i = 0; i < ring.length; i++) {
      const ia = ring[(i + ring.length - 1) % ring.length];
      const ib = ring[i];
      const ic = ring[(i + 1) % ring.length];
      const a = pts[ia], b = pts[ib], c = pts[ic];
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-9) continue; // reflex or degenerate
      let inside = false;
      for (const other of ring) {
        if (other === ia || other === ib || other === ic) continue;
        const o = pts[other];
        if (pointInTriangle(o[0], o[1], a[0], a[1], b[0], b[1], c[0], c[1])) { inside = true; break; }
      }
      if (inside) continue;
      out.push([ia, ib, ic]);
      ring.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (ring.length === 3) out.push([ring[0], ring[1], ring[2]]);
  return out;
}

/**
 * Force edge a-b into a triangulation (Sloan's method): remove the triangles the segment crosses,
 * then re-triangulate the two polygons on either side of the segment.
 */
export function insertConstraintEdge(tris: [number, number, number][], pts: [number, number][], a: number, b: number): [number, number, number][] {
  if (hasEdge(tris, a, b)) return tris;
  const pa = pts[a], pb = pts[b];
  const crossing = tris.filter((t) => {
    for (let k = 0; k < 3; k++) {
      const p = t[k], q = t[(k + 1) % 3];
      if (p === a || p === b || q === a || q === b) continue;
      if (segmentsCross(pa, pb, pts[p], pts[q])) return true;
    }
    return false;
  });
  if (crossing.length === 0) return tris; // segment passes through a vertex; cannot enforce
  const rest = tris.filter((t) => !crossing.includes(t));
  // boundary of the crossing region = edges used once
  const count = new Map<string, [number, number]>();
  const key = (p: number, q: number) => (p < q ? `${p}:${q}` : `${q}:${p}`);
  const seen = new Map<string, number>();
  for (const t of crossing) {
    for (let k = 0; k < 3; k++) {
      const p = t[k], q = t[(k + 1) % 3];
      const kk = key(p, q);
      seen.set(kk, (seen.get(kk) ?? 0) + 1);
      count.set(kk, [p, q]);
    }
  }
  const adj = new Map<number, number[]>();
  for (const [kk, n] of seen) {
    if (n !== 1) continue;
    const [p, q] = count.get(kk)!;
    (adj.get(p) ?? adj.set(p, []).get(p)!).push(q);
    (adj.get(q) ?? adj.set(q, []).get(q)!).push(p);
  }
  if (!adj.has(a) || !adj.has(b)) return tris;
  // walk the boundary loop from a
  const loop: number[] = [a];
  let prev = -1, cur = a;
  for (let guard = 0; guard < adj.size + 2; guard++) {
    const nexts = (adj.get(cur) ?? []).filter((x) => x !== prev);
    if (!nexts.length) break;
    const nx = nexts[0];
    if (nx === a) break;
    loop.push(nx);
    prev = cur;
    cur = nx;
  }
  const bi = loop.indexOf(b);
  if (bi < 0) return tris;
  const upper = loop.slice(0, bi + 1); // a ... b
  const lower = [...loop.slice(bi), a]; // b ... a
  const out = [...rest];
  if (upper.length >= 3) out.push(...earClip(upper, pts));
  if (lower.length >= 3) out.push(...earClip(lower, pts));
  return out;
}

/** Shift forced-edge indices after inserting a vertex at `insertAt` (or drop/shift after removing `removed`). */
function remapEdges(edges: number[] | undefined, insertAt: number | null, removed: number | null): number[] | undefined {
  if (!edges?.length) return edges;
  const out: number[] = [];
  for (let i = 0; i + 1 < edges.length; i += 2) {
    let a = edges[i], b = edges[i + 1];
    if (removed !== null) {
      if (a === removed || b === removed) continue;
      if (a > removed) a--;
      if (b > removed) b--;
    }
    if (insertAt !== null) {
      if (a >= insertAt) a++;
      if (b >= insertAt) b++;
    }
    out.push(a, b);
  }
  return out.length ? out : undefined;
}

/** Add or remove a forced edge between two vertices and retriangulate. */
export function toggleEdge(mesh: MeshAttachment, a: number, b: number): MeshAttachment {
  if (a === b) return mesh;
  const edges = mesh.edges ? mesh.edges.slice() : [];
  let found = -1;
  for (let i = 0; i + 1 < edges.length; i += 2) if ((edges[i] === a && edges[i + 1] === b) || (edges[i] === b && edges[i + 1] === a)) found = i;
  if (found >= 0) edges.splice(found, 2);
  else edges.push(a, b);
  const next: MeshAttachment = { ...mesh, edges: edges.length ? edges : undefined };
  if (!next.edges) delete next.edges;
  next.triangles = retriangulate(next);
  return next;
}

/** Add a vertex (local space). Inserts into the hull if `hullEdge` is given, otherwise as an interior vertex. */
export function addVertex(mesh: MeshAttachment, x: number, y: number, hullEdge: number | null): MeshAttachment {
  const [u, v] = uvForPoint(mesh, x, y);
  const next: MeshAttachment = { ...mesh, vertices: mesh.vertices.slice(), uvs: mesh.uvs.slice(), weights: mesh.weights?.map((w) => w.slice()) };
  const newWeights = mesh.weights ? interpolateWeights(mesh, x, y) : undefined;
  if (hullEdge !== null) {
    const insertAt = hullEdge + 1; // after hull vertex `hullEdge`
    next.vertices.splice(insertAt * 2, 0, round3(x), round3(y));
    next.uvs.splice(insertAt * 2, 0, u, v);
    if (next.weights && newWeights) next.weights.splice(insertAt, 0, newWeights);
    next.hull = mesh.hull + 1;
    next.edges = remapEdges(mesh.edges, insertAt, null);
  } else {
    next.vertices.push(round3(x), round3(y));
    next.uvs.push(u, v);
    if (next.weights && newWeights) next.weights.push(newWeights);
  }
  next.triangles = retriangulate(next);
  return next;
}

export function removeVertex(mesh: MeshAttachment, index: number): MeshAttachment {
  if (mesh.vertices.length / 2 <= 3) return mesh;
  const next: MeshAttachment = { ...mesh, vertices: mesh.vertices.slice(), uvs: mesh.uvs.slice(), weights: mesh.weights?.map((w) => w.slice()) };
  next.vertices.splice(index * 2, 2);
  next.uvs.splice(index * 2, 2);
  next.weights?.splice(index, 1);
  next.edges = remapEdges(mesh.edges, null, index);
  if (index < mesh.hull) next.hull = mesh.hull - 1;
  if (next.hull < 3) return mesh;
  next.triangles = retriangulate(next);
  return next;
}

/** Move a vertex in local space (and, for weighted meshes, update each influence's local coords). */
export function moveVertex(skeleton: Skeleton, slot: Slot, mesh: MeshAttachment, index: number, x: number, y: number): MeshAttachment {
  const next: MeshAttachment = { ...mesh, vertices: mesh.vertices.slice() };
  next.vertices[index * 2] = round3(x);
  next.vertices[index * 2 + 1] = round3(y);
  if (mesh.weights) {
    const world = apply(slot.bone.world, x, y);
    next.weights = mesh.weights.map((w, i) =>
      i === index
        ? w.map((inf) => {
            const bone = skeleton.findBone(inf.bone);
            if (!bone) return inf;
            const p = apply(invert(bone.world), world.x, world.y);
            return { ...inf, x: round3(p.x), y: round3(p.y) };
          })
        : w,
    );
  }
  return next;
}

/** Weights for a new point: inverse-distance blend of the nearest existing vertices' weights. */
function interpolateWeights(mesh: MeshAttachment, x: number, y: number): VertexWeight[] {
  const acc = new Map<string, number>();
  let total = 0;
  const n = mesh.vertices.length / 2;
  const dists: { i: number; d: number }[] = [];
  for (let i = 0; i < n; i++) dists.push({ i, d: Math.hypot(mesh.vertices[i * 2] - x, mesh.vertices[i * 2 + 1] - y) + 1e-3 });
  dists.sort((a, b) => a.d - b.d);
  for (const { i, d } of dists.slice(0, 3)) {
    const w = 1 / d;
    total += w;
    for (const inf of mesh.weights![i]) acc.set(inf.bone, (acc.get(inf.bone) ?? 0) + inf.weight * w);
  }
  const out: VertexWeight[] = [];
  for (const [bone, w] of acc) out.push({ bone, x: 0, y: 0, weight: w / total });
  return out; // x,y filled by rebindWeights
}

/**
 * Bind the mesh to `bones` with automatic weights: each vertex is weighted by inverse
 * squared distance to each bone segment (origin→tip), keeping at most `maxInfluences`.
 */
export function autoWeights(skeleton: Skeleton, slot: Slot, mesh: MeshAttachment, bones: string[], maxInfluences = 3, falloff = 2): MeshAttachment {
  const local = meshLocalVertices(skeleton, slot, mesh);
  const boneInfo = bones
    .map((name) => skeleton.findBone(name))
    .filter((b): b is NonNullable<typeof b> => !!b)
    .map((b) => {
      const o = { x: b.world.tx, y: b.world.ty };
      const t = apply(b.world, Math.max(b.data.length, 1e-3), 0);
      return { bone: b, o, t, inv: invert(b.world) };
    });
  if (boneInfo.length === 0) return { ...mesh, weights: undefined };
  const weights: VertexWeight[][] = [];
  for (let i = 0; i < local.length; i += 2) {
    const w = apply(slot.bone.world, local[i], local[i + 1]);
    const cands = boneInfo
      .map((bi) => {
        const d = distToSegment(w.x, w.y, bi.o.x, bi.o.y, bi.t.x, bi.t.y) + 1;
        return { bi, influence: 1 / Math.pow(d, falloff) };
      })
      .sort((a, b) => b.influence - a.influence)
      .slice(0, maxInfluences);
    const total = cands.reduce((s, c) => s + c.influence, 0);
    const infs: VertexWeight[] = cands
      .map((c) => {
        const p = apply(c.bi.inv, w.x, w.y);
        return { bone: c.bi.bone.data.name, x: round3(p.x), y: round3(p.y), weight: round3(c.influence / total) };
      })
      .filter((inf) => inf.weight > 0.005);
    normalize(infs);
    weights.push(infs);
  }
  return { ...mesh, vertices: local.map(round3), weights };
}

/**
 * Smooth weights across mesh edges: each vertex's influences move toward the average of its
 * neighbours' (blend 0..1), which softens hard seams at joints. Keeps at most `maxInfluences`.
 */
export function smoothWeights(skeleton: Skeleton, slot: Slot, mesh: MeshAttachment, iterations = 1, blend = 0.5, maxInfluences = 4): MeshAttachment {
  if (!mesh.weights) return mesh;
  const n = mesh.vertices.length / 2;
  const adj: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const [a, b, c] = [mesh.triangles[i], mesh.triangles[i + 1], mesh.triangles[i + 2]];
    adj[a].add(b).add(c);
    adj[b].add(a).add(c);
    adj[c].add(a).add(b);
  }
  let weights = mesh.weights.map((w) => w.map((inf) => ({ ...inf })));
  for (let it = 0; it < iterations; it++) {
    const next: VertexWeight[][] = [];
    for (let v = 0; v < n; v++) {
      const acc = new Map<string, number>();
      for (const inf of weights[v]) acc.set(inf.bone, (acc.get(inf.bone) ?? 0) + inf.weight * (1 - blend));
      const nb = [...adj[v]];
      if (nb.length) {
        for (const u of nb) for (const inf of weights[u]) acc.set(inf.bone, (acc.get(inf.bone) ?? 0) + (inf.weight * blend) / nb.length);
      } else for (const inf of weights[v]) acc.set(inf.bone, (acc.get(inf.bone) ?? 0) + inf.weight * blend);
      const infs = [...acc.entries()]
        .map(([bone, weight]) => ({ bone, x: 0, y: 0, weight }))
        .sort((p, q) => q.weight - p.weight)
        .slice(0, maxInfluences)
        .filter((inf) => inf.weight > 0.005);
      normalize(infs);
      next.push(infs);
    }
    weights = next;
  }
  return rebindWeights(skeleton, slot, { ...mesh, weights });
}

/** Recompute each influence's local coords from the mesh's current local vertex positions (after binding changes). */
export function rebindWeights(skeleton: Skeleton, slot: Slot, mesh: MeshAttachment): MeshAttachment {
  if (!mesh.weights) return mesh;
  const weights = mesh.weights.map((infs, i) => {
    const w = apply(slot.bone.world, mesh.vertices[i * 2], mesh.vertices[i * 2 + 1]);
    return infs.map((inf) => {
      const bone = skeleton.findBone(inf.bone);
      if (!bone) return inf;
      const p = apply(invert(bone.world), w.x, w.y);
      return { ...inf, x: round3(p.x), y: round3(p.y) };
    });
  });
  return { ...mesh, weights };
}

/** Set the weight of `bone` on the given vertices, renormalizing the others. */
export function setVertexWeight(skeleton: Skeleton, slot: Slot, mesh: MeshAttachment, indices: number[], bone: string, weight: number, locked: string[] = []): MeshAttachment {
  const weights = (mesh.weights ?? mesh.vertices.filter((_, i) => i % 2 === 0).map(() => [] as VertexWeight[])).map((w) => w.map((inf) => ({ ...inf })));
  const lockSet = new Set(locked.filter((b) => b !== bone));
  for (const i of indices) {
    const infs = weights[i];
    // locked bones keep their share; the edited bone and the remaining free bones split what is left
    const lockedTotal = infs.filter((inf) => lockSet.has(inf.bone)).reduce((s, inf) => s + inf.weight, 0);
    const available = Math.max(0, 1 - lockedTotal);
    const w = Math.min(available, Math.max(0, weight));
    const others = infs.filter((inf) => inf.bone !== bone && !lockSet.has(inf.bone));
    const otherTotal = others.reduce((s, inf) => s + inf.weight, 0);
    const scale = otherTotal > 0 ? (available - w) / otherTotal : 0;
    for (const inf of others) inf.weight = round3(inf.weight * scale);
    const mine = infs.find((inf) => inf.bone === bone);
    if (mine) mine.weight = w;
    else if (w > 0) infs.push({ bone, x: 0, y: 0, weight: w });
    if (others.length === 0 && lockedTotal === 0 && mine) mine.weight = 1;
    weights[i] = infs.filter((inf) => inf.weight > 0.0005);
    if (weights[i].length === 0) weights[i] = [{ bone: slot.bone.data.name, x: 0, y: 0, weight: 1 }];
    normalize(weights[i]);
  }
  return rebindWeights(skeleton, slot, { ...mesh, weights });
}

/** Remove a bone from all influences. */
export function unbindBone(skeleton: Skeleton, slot: Slot, mesh: MeshAttachment, bone: string): MeshAttachment {
  if (!mesh.weights) return mesh;
  const weights = mesh.weights.map((infs) => {
    const rest = infs.filter((inf) => inf.bone !== bone).map((inf) => ({ ...inf }));
    if (rest.length === 0) rest.push({ bone: slot.bone.data.name, x: 0, y: 0, weight: 1 });
    normalize(rest);
    return rest;
  });
  return rebindWeights(skeleton, slot, { ...mesh, weights });
}

export function boundBones(mesh: MeshAttachment): string[] {
  const set = new Set<string>();
  for (const infs of mesh.weights ?? []) for (const inf of infs) set.add(inf.bone);
  return [...set];
}

function normalize(infs: VertexWeight[]) {
  const total = infs.reduce((s, inf) => s + inf.weight, 0);
  if (total <= 0) return;
  for (const inf of infs) inf.weight = inf.weight / total;
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInTriangle(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Bowyer–Watson Delaunay triangulation. Returns index triples. */
export function delaunay(points: [number, number][]): [number, number, number][] {
  const n = points.length;
  if (n < 3) return [];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const dmax = Math.max(maxX - minX, maxY - minY) || 1;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const pts: [number, number][] = [...points, [midX - 20 * dmax, midY - dmax], [midX, midY + 20 * dmax], [midX + 20 * dmax, midY - dmax]];

  interface Tri {
    a: number;
    b: number;
    c: number;
    cx: number;
    cy: number;
    r2: number;
  }
  const mk = (a: number, b: number, c: number): Tri => {
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const [cx, cy] = pts[c];
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-12) return { a, b, c, cx: 0, cy: 0, r2: Infinity };
    const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
    const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
    return { a, b, c, cx: ux, cy: uy, r2: (ax - ux) ** 2 + (ay - uy) ** 2 };
  };

  let tris: Tri[] = [mk(n, n + 1, n + 2)];
  for (let i = 0; i < n; i++) {
    const [px, py] = pts[i];
    const bad: Tri[] = [];
    const good: Tri[] = [];
    for (const t of tris) ((px - t.cx) ** 2 + (py - t.cy) ** 2 < t.r2 ? bad : good).push(t);
    // boundary edges of the cavity = edges not shared by two bad triangles
    const edgeCount = new Map<string, [number, number]>();
    for (const t of bad) {
      for (const [u, v] of [
        [t.a, t.b],
        [t.b, t.c],
        [t.c, t.a],
      ] as [number, number][]) {
        const key = u < v ? `${u}-${v}` : `${v}-${u}`;
        if (edgeCount.has(key)) edgeCount.delete(key);
        else edgeCount.set(key, [u, v]);
      }
    }
    tris = good;
    for (const [u, v] of edgeCount.values()) tris.push(mk(u, v, i));
  }
  return tris.filter((t) => t.a < n && t.b < n && t.c < n).map((t) => [t.a, t.b, t.c] as [number, number, number]);
}

function round3(v: number) {
  return Math.round(v * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Plain polygon / path attachments (no triangles, no weights)
// ---------------------------------------------------------------------------

/** Insert a vertex after index `after` (or append when null) into a clipping, bounding box or path attachment. */
export function addPolygonVertex<T extends { vertices: number[] }>(att: T, x: number, y: number, after: number | null): T {
  const vertices = att.vertices.slice();
  const idx = after === null ? vertices.length / 2 : after + 1;
  vertices.splice(idx * 2, 0, round3(x), round3(y));
  return { ...att, vertices };
}

export function removePolygonVertex<T extends { vertices: number[] }>(att: T, index: number, minVertices = 3): T {
  if (att.vertices.length / 2 <= minVertices) return att;
  const vertices = att.vertices.slice();
  vertices.splice(index * 2, 2);
  return { ...att, vertices };
}

export function movePolygonVertex<T extends { vertices: number[] }>(att: T, index: number, x: number, y: number): T {
  const vertices = att.vertices.slice();
  vertices[index * 2] = round3(x);
  vertices[index * 2 + 1] = round3(y);
  return { ...att, vertices };
}

/** A rectangle polygon around a bone (used as the default for new clipping / bounding box attachments). */
export function defaultPolygon(length: number): number[] {
  const l = Math.max(length, 40);
  const h = Math.max(l * 0.4, 20);
  return [-h / 2, -h / 2, l + h / 2, -h / 2, l + h / 2, h / 2, -h / 2, h / 2].map(round3);
}
