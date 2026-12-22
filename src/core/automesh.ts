// ---------------------------------------------------------------------------
// Automatic mesh generation from an image's alpha channel.
// Pure functions: alpha comes in as a flat array (row-major, top-left origin, 0..255),
// so both a browser (canvas getImageData) and Node tools (PNG decoder) can use it.
// ---------------------------------------------------------------------------
import { apply, compose } from './math';
import { distToSegment, pointInPolygon, retriangulate } from './mesh';
import type { MeshAttachment, RegionAttachment } from './types';

export interface TraceOptions {
  /** Alpha (0..255) at or above which a pixel counts as opaque. Default 26 (~10%). */
  threshold?: number;
  /** Grow the silhouette by this many pixels before tracing so anti-aliased edges are covered. Default 2. */
  padding?: number;
  /** Simplification tolerance in pixels (Ramer–Douglas–Peucker). Default 1.5. */
  tolerance?: number;
  /** Upper bound on outline vertices; the tolerance is raised until the outline fits. Default 48. */
  maxVertices?: number;
}

export interface AutoMeshOptions extends TraceOptions {
  /** Spacing in image pixels of an interior vertex grid (0 = outline only). Default 0. */
  interiorSpacing?: number;
  /**
   * How deep the outline may follow indentations, 0..1 (default 1 = follow every concavity). Lower values bridge
   * indentations deeper than `concavity × deepest indentation` with the convex hull (e.g. between legs).
   */
  concavity?: number;
  /** Forced edges in image pixel coordinates [x1, y1, x2, y2]; endpoints become vertices and the edges are kept in the triangulation. */
  edges?: [number, number, number, number][];
}

/**
 * Drop outline vertices that sit deeper inside the convex hull than `concavity × max depth`.
 * 1 keeps the outline as traced, 0 reduces it to its convex hull.
 */
export function limitConcavity(poly: [number, number][], concavity: number): [number, number][] {
  if (concavity >= 1 || poly.length < 4) return poly;
  const hull = convexHull(poly);
  if (hull.length < 3) return poly;
  if (concavity <= 0) return hull;
  const depth = (p: [number, number]) => {
    let best = Infinity;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      best = Math.min(best, distToSegment(p[0], p[1], a[0], a[1], b[0], b[1]));
    }
    return best;
  };
  const depths = poly.map(depth);
  const maxDepth = Math.max(...depths);
  if (maxDepth <= 1e-6) return poly;
  const keep = poly.filter((_, i) => depths[i] <= concavity * maxDepth + 1e-6);
  return keep.length >= 3 ? keep : hull;
}

/** Binary silhouette of the alpha channel, dilated by `padding` pixels. */
export function alphaMask(alpha: ArrayLike<number>, w: number, h: number, threshold = 26, padding = 2): Uint8Array {
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = alpha[i] >= threshold ? 1 : 0;
  for (let p = 0; p < padding; p++) {
    const next = new Uint8Array(mask);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (mask[y * w + x]) continue;
        if ((x > 0 && mask[y * w + x - 1]) || (x < w - 1 && mask[y * w + x + 1]) || (y > 0 && mask[(y - 1) * w + x]) || (y < h - 1 && mask[(y + 1) * w + x])) next[y * w + x] = 1;
      }
    }
    mask = next;
  }
  return mask;
}

/** Label 8-connected components; returns labels (0 = background), the label of the largest component and all sizes. */
function largestComponent(mask: Uint8Array, w: number, h: number): { labels: Int32Array; best: number; sizes: Map<number, number> } {
  const labels = new Int32Array(w * h);
  const queue = new Int32Array(w * h);
  const sizes = new Map<number, number>();
  let next = 1;
  let best = 0;
  let bestSize = 0;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    const label = next++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = label;
    let size = 0;
    while (head < tail) {
      const i = queue[head++];
      size++;
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (mask[j] && !labels[j]) {
            labels[j] = label;
            queue[tail++] = j;
          }
        }
      }
    }
    sizes.set(label, size);
    if (size > bestSize) {
      bestSize = size;
      best = label;
    }
  }
  return { labels, best, sizes };
}

/**
 * Trace the outer contour of the largest opaque blob (Moore-neighbour tracing).
 * Returns pixel-corner coordinates (so the polygon encloses the boundary pixels), clockwise in image space.
 */
export function traceOutline(mask: Uint8Array, w: number, h: number): [number, number][] {
  const { labels, best } = largestComponent(mask, w, h);
  if (!best) return [];
  return traceComponent(labels, best, w, h);
}

/**
 * Outer contours of every opaque blob at least `minArea` pixels (largest first). A layer like
 * "legwear" holds two separate legs; meshing only the largest blob would drop the other one.
 */
export function traceOutlines(mask: Uint8Array, w: number, h: number, minArea = 64): [number, number][][] {
  const { labels, sizes } = largestComponent(mask, w, h);
  const out: [number, number][][] = [];
  for (const [label, size] of [...sizes.entries()].sort((a, b) => b[1] - a[1])) {
    if (size < minArea) continue;
    const poly = traceComponent(labels, label, w, h);
    if (poly.length >= 3) out.push(poly);
  }
  return out;
}

function traceComponent(labels: Int32Array, best: number, w: number, h: number): [number, number][] {
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && labels[y * w + x] === best;
  // first pixel in scan order is on the boundary
  let sx = -1;
  let sy = -1;
  outer: for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inside(x, y)) { sx = x; sy = y; break outer; }
  // Moore neighbourhood, clockwise starting from west
  const N = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];
  const pts: [number, number][] = [];
  let cx = sx;
  let cy = sy;
  let backtrack = 0; // index in N of the direction we came from (west for the start pixel)
  const maxSteps = w * h * 4;
  for (let step = 0; step < maxSteps; step++) {
    pts.push([cx, cy]);
    let found = false;
    for (let k = 0; k < 8; k++) {
      const dir = (backtrack + k) % 8;
      const nx = cx + N[dir][0];
      const ny = cy + N[dir][1];
      if (inside(nx, ny)) {
        // Radial sweep: the next scan starts at the last background pixel we checked,
        // expressed as a direction from the new current pixel.
        const prev = N[(dir + 7) % 8];
        const ox = cx + prev[0] - nx;
        const oy = cy + prev[1] - ny;
        backtrack = Math.max(0, N.findIndex(([dx, dy]) => dx === ox && dy === oy));
        cx = nx;
        cy = ny;
        found = true;
        break;
      }
    }
    if (!found) break; // isolated pixel
    if (cx === sx && cy === sy && pts.length > 1) break;
  }
  if (pts.length < 3) {
    // single pixel or a line: fall back to the bounding box of the component
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inside(x, y)) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    return [[minX, minY], [maxX + 1, minY], [maxX + 1, maxY + 1], [minX, maxY + 1]];
  }
  // Expand pixel centres to an enclosing polygon: offset each boundary pixel by half a pixel away from the shape.
  return outsetPixels(pts, inside);
}

/** Move pixel-centre contour points outward by ~0.5px so the polygon contains the pixels fully. */
function outsetPixels(pts: [number, number][], inside: (x: number, y: number) => boolean): [number, number][] {
  const out: [number, number][] = [];
  for (const [x, y] of pts) {
    let ox = 0;
    let oy = 0;
    if (!inside(x - 1, y)) ox -= 1;
    if (!inside(x + 1, y)) ox += 1;
    if (!inside(x, y - 1)) oy -= 1;
    if (!inside(x, y + 1)) oy += 1;
    // pixel centre is (x + 0.5, y + 0.5); push half a pixel outward
    out.push([x + 0.5 + ox * 0.5, y + 0.5 + oy * 0.5]);
  }
  return out;
}

/** Ramer–Douglas–Peucker on a closed polygon. */
export function simplifyPolygon(pts: [number, number][], tolerance: number): [number, number][] {
  if (pts.length <= 3) return pts.slice();
  // split at the two mutually farthest points so RDP handles the closed loop well
  let a = 0;
  let b = 0;
  let far = -1;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    const d = Math.hypot(x - pts[0][0], y - pts[0][1]);
    if (d > far) { far = d; b = i; }
  }
  far = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[b][0], pts[i][1] - pts[b][1]);
    if (d > far) { far = d; a = i; }
  }
  if (a > b) [a, b] = [b, a];
  const rotate = pts.slice(a).concat(pts.slice(0, a));
  const split = b - a;
  const first = rdp(rotate.slice(0, split + 1), tolerance);
  const second = rdp(rotate.slice(split).concat([rotate[0]]), tolerance);
  const result = first.slice(0, -1).concat(second.slice(0, -1));
  return result.length >= 3 ? result : pts.slice();
}

function rdp(pts: [number, number][], tol: number): [number, number][] {
  if (pts.length <= 2) return pts;
  const [ax, ay] = pts[0];
  const [bx, by] = pts[pts.length - 1];
  let maxD = -1;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSegment(pts[i][0], pts[i][1], ax, ay, bx, by);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= tol) return [pts[0], pts[pts.length - 1]];
  const left = rdp(pts.slice(0, idx + 1), tol);
  const right = rdp(pts.slice(idx), tol);
  return left.slice(0, -1).concat(right);
}

/** Outline polygon (image pixel coordinates, y down) of the alpha channel. */
export function traceAlpha(alpha: ArrayLike<number>, w: number, h: number, opts: TraceOptions = {}): [number, number][] {
  const mask = alphaMask(alpha, w, h, opts.threshold ?? 26, opts.padding ?? 2);
  const raw = traceOutline(mask, w, h);
  if (raw.length === 0) return [];
  let tol = opts.tolerance ?? 1.5;
  const max = Math.max(3, opts.maxVertices ?? 48);
  let poly = simplifyPolygon(raw, tol);
  for (let i = 0; i < 20 && poly.length > max; i++) {
    tol *= 1.5;
    poly = simplifyPolygon(raw, tol);
  }
  return poly;
}

/** Simplified outline polygons of every blob (largest first), each capped at maxVertices. */
export function traceAlphaAll(alpha: ArrayLike<number>, w: number, h: number, opts: TraceOptions = {}): [number, number][][] {
  const mask = alphaMask(alpha, w, h, opts.threshold ?? 26, opts.padding ?? 2);
  const minArea = Math.max(64, Math.round(w * h * 0.002));
  const max = Math.max(3, opts.maxVertices ?? 48);
  return traceOutlines(mask, w, h, minArea).map((raw) => {
    let tol = opts.tolerance ?? 1.5;
    let poly = simplifyPolygon(raw, tol);
    for (let i = 0; i < 20 && poly.length > max; i++) {
      tol *= 1.5;
      poly = simplifyPolygon(raw, tol);
    }
    return poly;
  });
}

/** Convex hull (Andrew's monotone chain) of a point set, counter-clockwise in image space. */
export function convexHull(points: [number, number][]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Interior grid points (image pixels) that lie inside the polygon and away from its edges. */
export function interiorPoints(poly: [number, number][], spacing: number, w: number, h: number): [number, number][] {
  if (spacing <= 0 || poly.length < 3) return [];
  const minD = spacing * 0.45;
  const out: [number, number][] = [];
  const x0 = (w % spacing) / 2;
  const y0 = (h % spacing) / 2;
  for (let y = y0 + spacing / 2; y < h; y += spacing) {
    for (let x = x0 + spacing / 2; x < w; x += spacing) {
      if (!pointInPolygon(x, y, poly)) continue;
      let ok = true;
      for (let i = 0; i < poly.length && ok; i++) {
        const [ax, ay] = poly[i];
        const [bx, by] = poly[(i + 1) % poly.length];
        if (distToSegment(x, y, ax, ay, bx, by) < minD) ok = false;
      }
      if (ok) out.push([x, y]);
    }
  }
  return out;
}

/**
 * Build a mesh attachment for `region` from the alpha channel of its image (w×h = the image's natural size).
 * Outline vertices come first (hull), interior grid vertices after; triangles are Delaunay inside the hull.
 */
export function autoMeshFromAlpha(region: RegionAttachment, alpha: ArrayLike<number>, w: number, h: number, opts: AutoMeshOptions = {}): MeshAttachment {
  const blobs = traceAlphaAll(alpha, w, h, opts);
  let poly: [number, number][];
  let extra: [number, number][] = [];
  if (blobs.length === 0) poly = [[0, 0], [w, 0], [w, h], [0, h]];
  else if (blobs.length === 1) poly = limitConcavity(blobs[0], opts.concavity ?? 1);
  else {
    // several separate blobs (two legs, two eyes...): the hull is the convex hull around all of them
    // (the gap in between is transparent texture), and each blob's own outline becomes interior vertices
    // so the blobs still deform along their shapes
    poly = convexHull(blobs.flat());
    extra = blobs.flat().filter(([x, y]) => !poly.some(([px, py]) => px === x && py === y));
  }
  const inner = [...extra];
  for (const b of blobs.length ? blobs : [poly]) inner.push(...interiorPoints(b, opts.interiorSpacing ?? 0, w, h));
  const m = compose(region.x, region.y, region.rotation, region.scaleX, region.scaleY);
  const vertices: number[] = [];
  const uvs: number[] = [];
  const push = ([px, py]: [number, number]) => {
    const fx = (px / w - 0.5) * region.width;
    const fy = (0.5 - py / h) * region.height;
    const p = apply(m, fx, fy);
    vertices.push(round3(p.x), round3(p.y));
    uvs.push(round4(px / w), round4(py / h));
  };
  for (const p of poly) push(p);
  for (const p of inner) push(p);
  // forced edges: reuse a vertex within 2 px of an endpoint, otherwise add the endpoint as an interior vertex
  const edgeIdx: number[] = [];
  const all = [...poly, ...inner];
  const indexOfPoint = (px: number, py: number) => {
    let best = -1;
    let bd = 2;
    for (let i = 0; i < all.length; i++) {
      const d = Math.hypot(all[i][0] - px, all[i][1] - py);
      if (d <= bd) { bd = d; best = i; }
    }
    if (best >= 0) return best;
    all.push([px, py]);
    push([px, py]);
    return all.length - 1;
  };
  for (const [x1, y1, x2, y2] of opts.edges ?? []) {
    const a = indexOfPoint(x1, y1);
    const b = indexOfPoint(x2, y2);
    if (a !== b) edgeIdx.push(a, b);
  }
  const mesh: MeshAttachment = {
    type: 'mesh',
    image: region.image,
    width: region.width,
    height: region.height,
    frame: { x: region.x, y: region.y, rotation: region.rotation, scaleX: region.scaleX, scaleY: region.scaleY },
    vertices,
    uvs,
    triangles: [],
    hull: poly.length,
    ...(edgeIdx.length ? { edges: edgeIdx } : {}),
  };
  mesh.triangles = retriangulate(mesh);
  return mesh;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const round4 = (v: number) => Math.round(v * 10000) / 10000;
