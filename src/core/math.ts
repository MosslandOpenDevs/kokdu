/** 2D affine matrix in canvas convention: x2 = a*x + c*y + tx ; y2 = b*x + d*y + ty */
export interface Mat {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export const identity = (): Mat => ({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });

/** Build T(x,y) * R(rotDeg) * Shear(shx, shy) * S(sx,sy). Shear angles are in degrees. */
export function compose(x: number, y: number, rotDeg: number, sx: number, sy: number, shearX = 0, shearY = 0): Mat {
  const rx = (rotDeg + shearX) * DEG2RAD;
  const ry = (rotDeg + shearY) * DEG2RAD;
  return { a: Math.cos(rx) * sx, b: Math.sin(rx) * sx, c: -Math.sin(ry) * sy, d: Math.cos(ry) * sy, tx: x, ty: y };
}

/** p * l  (apply l first, then p) */
export function mul(p: Mat, l: Mat): Mat {
  return {
    a: p.a * l.a + p.c * l.b,
    b: p.b * l.a + p.d * l.b,
    c: p.a * l.c + p.c * l.d,
    d: p.b * l.c + p.d * l.d,
    tx: p.a * l.tx + p.c * l.ty + p.tx,
    ty: p.b * l.tx + p.d * l.ty + p.ty,
  };
}

export function invert(m: Mat): Mat {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return identity();
  const id = 1 / det;
  const a = m.d * id;
  const b = -m.b * id;
  const c = -m.c * id;
  const d = m.a * id;
  return { a, b, c, d, tx: -(a * m.tx + c * m.ty), ty: -(b * m.tx + d * m.ty) };
}

export function apply(m: Mat, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty };
}

/** Rotation of the matrix local X axis, in degrees. */
export function matRotation(m: Mat): number {
  return Math.atan2(m.b, m.a) * RAD2DEG;
}

export function matScale(m: Mat): { x: number; y: number } {
  return { x: Math.hypot(m.a, m.b), y: Math.hypot(m.c, m.d) };
}

/** Normalize an angle to (-180, 180]. */
export function wrapAngle(deg: number): number {
  deg = ((((deg + 180) % 360) + 360) % 360) - 180;
  return deg === -180 ? 180 : deg;
}

/**
 * Y of a cubic bezier (0,0)-(cx1,cy1)-(cx2,cy2)-(1,1) at horizontal position x in 0..1.
 * Solves for the curve parameter with a few Newton steps, then evaluates y.
 */
export function bezierY(x: number, cx1: number, cy1: number, cx2: number, cy2: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // polynomial coefficients for x(t) = ((ax*t + bx)*t + cx)*t
  const cxx = 3 * cx1;
  const bxx = 3 * (cx2 - cx1) - cxx;
  const axx = 1 - cxx - bxx;
  const cyy = 3 * cy1;
  const byy = 3 * (cy2 - cy1) - cyy;
  const ayy = 1 - cyy - byy;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const xt = ((axx * t + bxx) * t + cxx) * t - x;
    if (Math.abs(xt) < 1e-6) break;
    const dx = (3 * axx * t + 2 * bxx) * t + cxx;
    if (Math.abs(dx) < 1e-9) break;
    t -= xt / dx;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  return ((ayy * t + byy) * t + cyy) * t;
}

/** Shortest signed difference from angle a to angle b, in degrees. */
export function angleDelta(a: number, b: number): number {
  return wrapAngle(b - a);
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const round = (v: number, decimals = 2) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

// ---------------------------------------------------------------------------
// colors
// ---------------------------------------------------------------------------

export interface Color {
  r: number;
  g: number;
  b: number;
  a: number;
}

export const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

/** Parse #rgb, #rrggbb or #rrggbbaa into 0..1 components. Invalid input yields white. */
export function parseColor(s: string | undefined | null): Color {
  if (!s) return { ...WHITE };
  let h = s.trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return { ...WHITE };
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return { ...WHITE };
  if (h.length === 6) return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255, a: 1 };
  return { r: ((n >>> 24) & 255) / 255, g: ((n >> 16) & 255) / 255, b: ((n >> 8) & 255) / 255, a: (n & 255) / 255 };
}

export function colorToHex(c: Color, withAlpha = true): string {
  const h = (v: number) =>
    Math.round(clamp(v, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}${withAlpha ? h(c.a) : ''}`;
}

export function lerpColor(a: Color, b: Color, t: number): Color {
  return { r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t), a: lerp(a.a, b.a, t) };
}

export function isWhite(c: Color): boolean {
  return c.r >= 0.999 && c.g >= 0.999 && c.b >= 0.999;
}

/** Rebuild a matrix from world-space position, rotation and scale (drops skew). */
export function fromPosRotScale(x: number, y: number, rotDeg: number, sx: number, sy: number): Mat {
  return compose(x, y, rotDeg, sx, sy);
}
