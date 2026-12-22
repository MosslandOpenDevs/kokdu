import { RAD2DEG } from './math';

/** A spline sampled into a polyline with an arc-length table. */
export interface SampledPath {
  /** [x0, y0, x1, y1, ...] */
  points: Float32Array;
  /** Cumulative length at each point (lengths[0] = 0). */
  lengths: Float32Array;
  total: number;
  closed: boolean;
}

/**
 * Sample a Catmull-Rom spline through `anchors` ([x0,y0,x1,y1,...]).
 * Open paths clamp the end tangents; closed paths wrap around.
 */
export function samplePath(anchors: ArrayLike<number>, closed: boolean, segments = 12): SampledPath {
  const n = anchors.length / 2;
  if (n === 0) return { points: new Float32Array(0), lengths: new Float32Array(0), total: 0, closed };
  if (n === 1) return { points: Float32Array.from([anchors[0], anchors[1]]), lengths: new Float32Array(1), total: 0, closed };
  const P = (i: number): [number, number] => {
    if (closed) i = ((i % n) + n) % n;
    else i = Math.max(0, Math.min(n - 1, i));
    return [anchors[i * 2], anchors[i * 2 + 1]];
  };
  const segCount = closed ? n : n - 1;
  const pts: number[] = [];
  for (let s = 0; s < segCount; s++) {
    const p0 = P(s - 1);
    const p1 = P(s);
    const p2 = P(s + 1);
    const p3 = P(s + 2);
    const steps = s === segCount - 1 && !closed ? segments + 1 : segments;
    for (let k = 0; k < steps; k++) {
      const t = k / segments;
      const t2 = t * t;
      const t3 = t2 * t;
      // Catmull-Rom basis (tension 0.5)
      const x = 0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y = 0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      pts.push(x, y);
    }
  }
  if (closed) pts.push(pts[0], pts[1]);
  const points = Float32Array.from(pts);
  const m = points.length / 2;
  const lengths = new Float32Array(m);
  let total = 0;
  for (let i = 1; i < m; i++) {
    total += Math.hypot(points[i * 2] - points[(i - 1) * 2], points[i * 2 + 1] - points[(i - 1) * 2 + 1]);
    lengths[i] = total;
  }
  return { points, lengths, total, closed };
}

/** Position and tangent angle (degrees) at an arc-length distance along the path. */
export function pathPoint(path: SampledPath, distance: number): { x: number; y: number; angle: number } {
  const m = path.points.length / 2;
  if (m === 0) return { x: 0, y: 0, angle: 0 };
  if (m === 1 || path.total <= 0) return { x: path.points[0], y: path.points[1], angle: 0 };
  let d = distance;
  if (path.closed) {
    d = d % path.total;
    if (d < 0) d += path.total;
  } else d = Math.min(path.total, Math.max(0, d));
  // binary search for the segment
  let lo = 0;
  let hi = m - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (path.lengths[mid] <= d) lo = mid;
    else hi = mid;
  }
  const l0 = path.lengths[lo];
  const l1 = path.lengths[hi];
  const t = l1 > l0 ? (d - l0) / (l1 - l0) : 0;
  const x0 = path.points[lo * 2];
  const y0 = path.points[lo * 2 + 1];
  const x1 = path.points[hi * 2];
  const y1 = path.points[hi * 2 + 1];
  return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, angle: Math.atan2(y1 - y0, x1 - x0) * RAD2DEG };
}

/** Distance from a point to the sampled polyline (for hit testing). */
export function distanceToPath(path: SampledPath, x: number, y: number): number {
  const m = path.points.length / 2;
  if (m === 0) return Infinity;
  if (m === 1) return Math.hypot(path.points[0] - x, path.points[1] - y);
  let best = Infinity;
  for (let i = 1; i < m; i++) {
    const ax = path.points[(i - 1) * 2];
    const ay = path.points[(i - 1) * 2 + 1];
    const bx = path.points[i * 2];
    const by = path.points[i * 2 + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((x - ax) * dx + (y - ay) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}
