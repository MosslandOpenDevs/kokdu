// Minimal PixiJS objects shared by the runtime tests. No renderer or GPU required.
class Node {
  visible = true;
  mask = null;
  destroyed = false;
  destroy() {
    this.destroyed = true;
  }
}
class Container extends Node {
  children = [];
  scale = { x: 1, y: 1, set(x, y = x) { this.x = x; this.y = y; } };
  position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } };
  addChild(...c) { this.children.push(...c); }
  removeChildren() { this.children = []; }
}
class MeshGeometry {
  constructor({ positions, uvs, indices }) { this.positions = positions; this.uvs = uvs; this.indices = indices; }
}
export class Mesh extends Node {
  tint = 0xffffff; alpha = 1; blendMode = 'normal';
  constructor({ geometry, texture }) { super(); this.geometry = geometry; this.texture = texture; }
  setMask({ mask, inverse }) { this.mask = mask; this.inverse = inverse; }
}
class Graphics extends Node {
  calls = [];
  clear() { this.calls = []; return this; }
  poly(pts, close) { this.calls.push(['poly', pts.length, close]); this.points = pts; return this; }
  fill(c) { this.calls.push(['fill', c]); return this; }
}
export const PIXI = { Container, Mesh, MeshGeometry, Graphics, Texture: { from: () => ({ width: 1, height: 1 }) } };
export const textureLoader = async () => ({ width: 100, height: 100 });
