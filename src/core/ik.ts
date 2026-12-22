import { apply, invert, RAD2DEG, wrapAngle } from './math';
import type { Bone } from './skeleton';

/**
 * Aim a single bone at a world position. Modifies bone.rotation (pose value) and
 * refreshes its world transform.
 */
export function applyIk1(bone: Bone, targetX: number, targetY: number, mix: number) {
  const parentInv = bone.parent ? invert(bone.parent.world) : null;
  const t = parentInv ? apply(parentInv, targetX, targetY) : { x: targetX, y: targetY };
  let desired = Math.atan2(t.y - bone.y, t.x - bone.x) * RAD2DEG;
  if (bone.scaleX < 0) desired += 180;
  bone.rotation = bone.rotation + wrapAngle(desired - bone.rotation) * mix;
  bone.updateWorld();
}

/**
 * Two-bone IK: `parent` and its direct child `child` reach for a world position.
 * `softness` eases the chain as it approaches full extension; `stretch` lets the
 * bones scale up when the target is out of reach.
 */
export function applyIk2(
  parent: Bone,
  child: Bone,
  targetX: number,
  targetY: number,
  bendPositive: boolean,
  mix: number,
  stretch = false,
  softness = 0,
) {
  if (mix <= 0) return;
  const bend = bendPositive ? 1 : -1;
  const pp = parent.parent;
  const ppInv = pp ? invert(pp.world) : null;
  const t = ppInv ? apply(ppInv, targetX, targetY) : { x: targetX, y: targetY };
  const tx = t.x - parent.x;
  const ty = t.y - parent.y;

  const psx = parent.scaleX;
  const csx = child.scaleX;
  const ex = child.x * psx;
  const ey = child.y * parent.scaleY;
  const l1 = Math.hypot(ex, ey);
  const phi = Math.atan2(ey, ex);
  const l2 = Math.abs(child.data.length * csx * psx);
  if (l1 < 1e-6 || l2 < 1e-6) return;

  let d = Math.hypot(tx, ty);
  const reach = l1 + l2;
  let scale = 1;
  if (softness > 0) {
    const soft = Math.max(0, reach - softness);
    if (d > soft) d = soft + softness * (1 - Math.exp(-(d - soft) / softness));
  }
  if (stretch && d > reach) {
    scale = d / reach;
    d = reach;
  }
  d = Math.min(reach - 1e-4, Math.max(Math.abs(l1 - l2) + 1e-4, d));
  const cosA2 = (d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2);
  const a2 = Math.acos(Math.min(1, Math.max(-1, cosA2))) * bend;
  const gamma = Math.atan2(l2 * Math.sin(a2), l1 + l2 * Math.cos(a2));
  const alpha = Math.atan2(ty, tx) - gamma;

  let parentRot = (alpha - phi) * RAD2DEG;
  let childRot = (a2 + phi) * RAD2DEG;
  if (csx < 0) childRot += 180;
  if (psx < 0) {
    parentRot += 180;
    childRot = -childRot;
  }

  parent.rotation = parent.rotation + wrapAngle(parentRot - parent.rotation) * mix;
  child.rotation = child.rotation + wrapAngle(childRot - child.rotation) * mix;
  if (scale !== 1) {
    // Scaling the parent alone stretches both segments in world space
    // (the child inherits the parent's scale).
    parent.scaleX *= 1 + (scale - 1) * mix;
  }
  parent.updateWorld();
  child.updateWorld();
}
