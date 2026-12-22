import { apply, colorToHex, compose, isWhite, mul, type Color } from '../core/math';
import { computeWorldVertices } from '../core/mesh';
import type { Skeleton, Slot } from '../core/skeleton';
import { isVertexAttachment, type BlendMode, type ImageAsset, type MeshAttachment } from '../core/types';

/** Loads and caches HTMLImageElements for a skeleton's image table (atlas pages are shared by src). */
export class ImageCache {
  private bySrc = new Map<string, HTMLImageElement>();
  private byName = new Map<string, HTMLImageElement>();
  private loading = new Map<string, Promise<HTMLImageElement>>();
  onLoad: (() => void) | null = null;

  constructor(private base = '') {}

  get(name: string): HTMLImageElement | undefined {
    const img = this.byName.get(name);
    return img && img.complete && img.naturalWidth > 0 ? img : undefined;
  }

  resolveSrc(src: string): string {
    if (/^(data:|blob:|https?:\/\/|\/)/.test(src)) return src;
    return this.base + src;
  }

  load(name: string, asset: ImageAsset): Promise<HTMLImageElement> {
    const src = this.resolveSrc(asset.src);
    let img = this.bySrc.get(src);
    if (!img) {
      img = new Image();
      const el = img;
      const p = new Promise<HTMLImageElement>((resolve, reject) => {
        el.onload = () => {
          this.loading.delete(src);
          this.onLoad?.();
          resolve(el);
        };
        el.onerror = () => {
          this.loading.delete(src);
          reject(new Error(`Failed to load image "${name}"`));
        };
      });
      img.src = src;
      this.bySrc.set(src, img);
      this.loading.set(src, p);
    }
    this.byName.set(name, img);
    return img.complete ? Promise.resolve(img) : this.loading.get(src) ?? Promise.resolve(img);
  }

  async loadAll(images: Record<string, ImageAsset>): Promise<void> {
    await Promise.allSettled(Object.entries(images).map(([name, asset]) => this.load(name, asset)));
  }

  /** Drop cached images that are no longer in the table. */
  prune(images: Record<string, ImageAsset>) {
    for (const name of [...this.byName.keys()]) if (!(name in images)) this.byName.delete(name);
    const live = new Set(Object.values(images).map((a) => this.resolveSrc(a.src)));
    for (const src of [...this.bySrc.keys()]) if (!live.has(src)) this.bySrc.delete(src);
    tintCache.clear();
  }
}

export interface SrcRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function sourceRect(img: HTMLImageElement, asset: ImageAsset | undefined): SrcRect {
  return asset?.region ?? { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
}

export function compositeFor(blend: BlendMode | undefined): GlobalCompositeOperation {
  switch (blend) {
    case 'additive':
      return 'lighter';
    case 'multiply':
      return 'multiply';
    case 'screen':
      return 'screen';
    default:
      return 'source-over';
  }
}

// --- tinting ----------------------------------------------------------------
const tintCache = new Map<string, HTMLCanvasElement>();
const TINT_CACHE_LIMIT = 96;

/** Scratch-canvas factory; replace with setCanvasFactory() outside a browser (e.g. @napi-rs/canvas). */
let createScratchCanvas = (w: number, h: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
export function setCanvasFactory(fn: (w: number, h: number) => HTMLCanvasElement) {
  createScratchCanvas = fn;
  tintCache.clear();
}
const imageIds = new WeakMap<object, number>();
let nextImageId = 1;
const imageId = (img: object) => {
  let id = imageIds.get(img);
  if (!id) imageIds.set(img, (id = nextImageId++));
  return id;
};

/** Image region multiplied by an RGB tint, plus an optional additive dark color (cached). */
function tinted(img: HTMLImageElement, rect: SrcRect, color: Color, dark: Color | null): HTMLCanvasElement | null {
  const key = `${imageId(img)}|${rect.x},${rect.y},${rect.w},${rect.h}|${colorToHex(color, false)}|${dark ? colorToHex(dark, false) : ''}`;
  const cachedTint = tintCache.get(key);
  if (cachedTint) return cachedTint;
  if (rect.w <= 0 || rect.h <= 0) return null;
  const c = createScratchCanvas(rect.w, rect.h);
  const g = c.getContext('2d');
  if (!g) return null;
  g.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  if (!isWhite(color)) {
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = colorToHex(color, false);
    g.fillRect(0, 0, rect.w, rect.h);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  }
  if (dark) {
    // dark * alpha, added on top: out = tex.rgb * color + tex.a * dark
    const d = createScratchCanvas(rect.w, rect.h);
    const dg = d.getContext('2d');
    if (dg) {
      dg.fillStyle = colorToHex(dark, false);
      dg.fillRect(0, 0, rect.w, rect.h);
      dg.globalCompositeOperation = 'destination-in';
      dg.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
      g.globalCompositeOperation = 'lighter';
      g.drawImage(d, 0, 0);
    }
  }
  if (tintCache.size >= TINT_CACHE_LIMIT) tintCache.delete(tintCache.keys().next().value!);
  tintCache.set(key, c);
  return c;
}

/**
 * Draw all visible attachments of the skeleton in draw order. The caller must
 * already have applied the view transform (including the Y flip for a Y-up world).
 */
export interface DrawOptions {
  /** Extra world-space translation per drawn slot (index = position in the draw order); for an exploded view. */
  offset?: (slot: Slot, index: number) => { x: number; y: number } | null;
}

export function drawSkeleton(ctx: CanvasRenderingContext2D, skeleton: Skeleton, images: ImageCache, opts?: DrawOptions) {
  const assets = skeleton.data.images;
  let index = -1;
  let clipEnd: string | null = null;
  let clipping = false;

  const endClip = () => {
    if (clipping) {
      ctx.restore();
      clipping = false;
      clipEnd = null;
    }
  };

  for (const slot of skeleton.drawOrder) {
    index++;
    const att = skeleton.isBoneActive(slot.bone.data.name) ? skeleton.getAttachment(slot) : undefined;
    if (att) {
      if (att.type === 'clipping') {
        endClip();
        const world = computeWorldVertices(skeleton, slot, att);
        if (world.length >= 6) {
          ctx.save();
          ctx.beginPath();
          if (att.inverse) {
            // even-odd with a huge enclosing rectangle keeps everything OUTSIDE the polygon
            const B = 1e6;
            ctx.moveTo(-B, -B);
            ctx.lineTo(B, -B);
            ctx.lineTo(B, B);
            ctx.lineTo(-B, B);
            ctx.closePath();
          }
          for (let i = 0; i < world.length; i += 2) (i ? ctx.lineTo : ctx.moveTo).call(ctx, world[i], world[i + 1]);
          ctx.closePath();
          ctx.clip(att.inverse ? 'evenodd' : 'nonzero');
          clipping = true;
          clipEnd = att.endSlot;
        }
      } else if (att.type === 'region' || att.type === 'mesh') {
        const imageName = skeleton.imageFor(slot, att);
        const img = images.get(imageName);
        if (img && slot.color.a > 0.001) {
          const rect = sourceRect(img, assets[imageName]);
          const color = slot.color;
          const src: CanvasImageSource = isWhite(color) && !slot.darkColor ? img : tinted(img, rect, color, slot.darkColor) ?? img;
          const useRect: SrcRect = src === img ? rect : { x: 0, y: 0, w: rect.w, h: rect.h };
          ctx.save();
          const off = opts?.offset?.(slot, index);
          if (off) ctx.translate(off.x, off.y);
          ctx.globalAlpha *= color.a;
          ctx.globalCompositeOperation = compositeFor(slot.data.blend);
          if (att.type === 'region') {
            const m = mul(slot.bone.world, compose(att.x, att.y, att.rotation, att.scaleX, att.scaleY));
            ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty);
            ctx.scale(1, -1); // image space is Y down
            ctx.drawImage(src, useRect.x, useRect.y, useRect.w, useRect.h, -att.width / 2, -att.height / 2, att.width, att.height);
          } else {
            drawMesh(ctx, src, att, computeWorldVertices(skeleton, slot, att), useRect);
          }
          ctx.restore();
        }
      }
    }
    if (clipping && clipEnd === slot.data.name) endClip();
  }
  endClip();
}

/**
 * Draw a textured mesh with Canvas2D: one clipped, affine-mapped drawImage per triangle.
 * Triangles are inflated by a fraction of a pixel to hide seams. `rect` is the source
 * rectangle of the mesh image inside `img` (for atlas pages).
 */
export function drawMesh(ctx: CanvasRenderingContext2D, img: CanvasImageSource, mesh: MeshAttachment, verts: ArrayLike<number>, rect?: SrcRect) {
  const iw = rect?.w ?? (img as HTMLImageElement).naturalWidth ?? (img as HTMLCanvasElement).width;
  const ih = rect?.h ?? (img as HTMLImageElement).naturalHeight ?? (img as HTMLCanvasElement).height;
  const ox = rect?.x ?? 0;
  const oy = rect?.y ?? 0;
  const tris = mesh.triangles;
  const uvs = mesh.uvs;
  const t = ctx.getTransform();
  const viewDet = t.a * t.d - t.b * t.c;
  if (Math.abs(viewDet) < 1e-12) return;

  for (let i = 0; i < tris.length; i += 3) {
    const i0 = tris[i];
    const i1 = tris[i + 1];
    const i2 = tris[i + 2];
    let x0 = verts[i0 * 2],
      y0 = verts[i0 * 2 + 1],
      x1 = verts[i1 * 2],
      y1 = verts[i1 * 2 + 1],
      x2 = verts[i2 * 2],
      y2 = verts[i2 * 2 + 1];
    const u0 = ox + uvs[i0 * 2] * iw,
      v0 = oy + uvs[i0 * 2 + 1] * ih,
      u1 = ox + uvs[i1 * 2] * iw,
      v1 = oy + uvs[i1 * 2 + 1] * ih,
      u2 = ox + uvs[i2 * 2] * iw,
      v2 = oy + uvs[i2 * 2 + 1] * ih;

    const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    if (Math.abs(det) < 1e-9) continue;
    const a = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / det;
    const c = ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) / det;
    const b = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / det;
    const d = ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) / det;
    const e = x0 - a * u0 - c * v0;
    const f = y0 - b * u0 - d * v0;

    // Offset EDGES in device pixels. Pushing vertices away from the centroid
    // barely moves the long edges of skinny triangles, leaving an alpha grid
    // across otherwise opaque cloth. Do not change the UV affine transform.
    const pts = [[x0, y0], [x1, y1], [x2, y2]].map(([x, y]) => [t.a * x + t.c * y, t.b * x + t.d * y]);
    const area = (pts[1][0] - pts[0][0]) * (pts[2][1] - pts[0][1]) - (pts[2][0] - pts[0][0]) * (pts[1][1] - pts[0][1]);
    if (Math.abs(area) < 1e-9) continue;
    const normals = pts.map(([x, y], j) => {
      const next = pts[(j + 1) % 3], dx = next[0] - x, dy = next[1] - y;
      const sign = Math.sign(area) / Math.hypot(dx, dy);
      return [dy * sign, -dx * sign];
    });
    const expanded = pts.map(([x, y], j) => {
      const n = normals[j], p = normals[(j + 2) % 3];
      const factor = .6 / Math.max(1e-6, 1 + n[0] * p[0] + n[1] * p[1]);
      let dx = (n[0] + p[0]) * factor, dy = (n[1] + p[1]) * factor;
      const length = Math.hypot(dx, dy);
      if (length > 4) { dx *= 4 / length; dy *= 4 / length; }
      x += dx; y += dy;
      return [(t.d * x - t.c * y) / viewDet, (t.a * y - t.b * x) / viewDet];
    });
    [x0, y0] = expanded[0]; [x1, y1] = expanded[1]; [x2, y2] = expanded[2];

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.clip();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }
}

/** World-space polygon of a slot's vertex attachment (debug helper). */
export function slotWorldPolygon(skeleton: Skeleton, slot: Slot): Float32Array | null {
  const att = skeleton.getAttachment(slot);
  if (!isVertexAttachment(att)) return null;
  return computeWorldVertices(skeleton, slot, att);
}

export { apply as _applyMat };
