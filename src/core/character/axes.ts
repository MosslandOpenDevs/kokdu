// Screen-space helpers for face presets. Control bones under a head bone that stands upright (rotation 90°) have their
// local Y pointing sideways on screen, so a "squash" keyed on local Y would narrow the eye instead of closing it.
import type { Skeleton } from '../skeleton';

/** Which local axis of `bone` is closest to the screen's vertical. */
export function verticalAxis(skel: Skeleton, boneName: string): 'x' | 'y' {
  const b = skel.findBone(boneName);
  if (!b) return 'y';
  const m = b.world; // local X axis in world = (a, b); local Y axis = (c, d)
  return Math.abs(m.b) > Math.abs(m.a) ? 'x' : 'y';
}

/** Map a screen-space scale (sx = horizontal, sy = vertical) onto the bone's local axes. */
export function toLocalScale(skel: Skeleton, boneName: string, sx: number, sy: number): { x: number; y: number } {
  return verticalAxis(skel, boneName) === 'x' ? { x: sy, y: sx } : { x: sx, y: sy };
}

/** Rewrite every scale key of `bones` timelines from screen space to local space. */
export function localizeScaleKeys(skel: Skeleton, bones: Record<string, { scale?: Array<{ x: number; y: number }> }>): void {
  for (const [name, tl] of Object.entries(bones)) {
    if (!tl.scale || verticalAxis(skel, name) !== 'x') continue;
    for (const k of tl.scale) { const t = k.x; k.x = k.y; k.y = t; }
  }
}
