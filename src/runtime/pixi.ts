// PixiJS v8 adapter: renders a Skel skeleton as native Pixi meshes (one Mesh per visible slot)
// inside a Container, so it composes with the rest of a Pixi scene (z-order, filters, masks,
// interaction). PixiJS is injected, not imported, so this file works with whatever `pixi.js`
// the host app bundles (v8 API: Mesh/MeshGeometry option objects, string blend modes).
//
//   import * as PIXI from 'pixi.js';
//   import { SkelPixi } from './skel-runtime.js';
//   const character = await SkelPixi.load(PIXI, 'character.skel.json');
//   app.stage.addChild(character.container);
//   character.play('idle');
//   app.ticker.add((t) => character.update(t.deltaMS / 1000));
import { compose, mul, apply } from '../core/math';
import { computeWorldVertices } from '../core/mesh';
import type { Slot } from '../core/skeleton';
import type { Attachment, BlendMode, ImageAsset, SkeletonData } from '../core/types';
import { loadDocument, Playback, type PlaybackOptions } from './playback';

/** The parts of the PixiJS v8 namespace the adapter uses (duck-typed so pixi.js is not a dependency). */
export interface PixiLike {
  Container: new () => PixiContainer;
  Mesh: new (opts: { geometry: PixiGeometry; texture: PixiTexture }) => PixiMesh;
  MeshGeometry: new (opts: { positions: Float32Array; uvs: Float32Array; indices: Uint32Array }) => PixiGeometry;
  Texture: { from(source: unknown): PixiTexture };
  Graphics: new () => PixiGraphics;
}
export interface PixiContainer {
  addChild(...c: PixiNode[]): unknown;
  removeChildren(): unknown;
  destroy(opts?: unknown): void;
  scale: { y: number; set(x: number, y?: number): void };
  position: { set(x: number, y: number): void };
  children: PixiNode[];
  visible: boolean;
}
export interface PixiNode {
  visible: boolean;
  mask: unknown;
  setMask?: (opts: { mask: unknown; inverse?: boolean }) => void;
  destroy(opts?: unknown): void;
}
export interface PixiMesh extends PixiNode {
  geometry: PixiGeometry;
  texture: PixiTexture;
  tint: number;
  alpha: number;
  blendMode: string;
}
export interface PixiGeometry {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}
export interface PixiTexture {
  width: number;
  height: number;
}
export interface PixiGraphics extends PixiNode {
  clear(): PixiGraphics;
  poly(points: number[], close?: boolean): PixiGraphics;
  fill(style: unknown): PixiGraphics;
}

export interface SkelPixiOptions extends PlaybackOptions {
  /** Custom texture loader (tests / Node); default loads an HTMLImageElement and calls PIXI.Texture.from. */
  textureLoader?: (src: string) => Promise<PixiTexture>;
}

interface SlotNode {
  mesh: PixiMesh;
  key: string;
  vertexCount: number;
}

const DEG2RAD = Math.PI / 180;

export class SkelPixi extends Playback {
  /** Add this to your stage. Children live in Skel's Y-up space; the container flips Y. */
  readonly container: PixiContainer;
  /** Resolves when all textures are loaded (meshes appear as textures arrive either way). */
  readonly ready: Promise<void>;
  private textures = new Map<string, PixiTexture>();
  private nodes = new Map<Slot, SlotNode>();
  private maskPool: PixiGraphics[] = [];
  private lastOrder: PixiNode[] = [];
  private warnedInverse = false;

  constructor(
    private PIXI: PixiLike,
    data: SkeletonData,
    private opts: SkelPixiOptions = {},
  ) {
    super(data, opts);
    this.container = new PIXI.Container();
    this.container.scale.set(1, -1); // Skel is Y-up, Pixi is Y-down
    this.ready = this.loadTextures(data.images);
    if (opts.stateMachine) this.stateMachine(opts.stateMachine);
    this.sync();
  }

  /** Fetch a .skel.json and build the adapter. Relative image paths resolve next to the JSON. */
  static async load(PIXI: PixiLike, url: string, opts: SkelPixiOptions = {}): Promise<SkelPixi> {
    const { data, base } = await loadDocument(url);
    const inst = new SkelPixi(PIXI, data, { ...opts, imageBase: opts.imageBase ?? base });
    await inst.ready;
    return inst;
  }

  protected redraw() {
    this.sync();
  }

  /** Apply the current pose and refresh Pixi meshes without advancing the clock. */
  sync() {
    this.applyPose();
    this.render();
  }

  /** Slots whose bounding boxes contain a point given in the container's local space (Y up), e.g. `skel.hitTest(skel.container.toLocal(e.global))`. */
  hitTest(p: { x: number; y: number }): string[] {
    return this.skeleton.hitTest(p.x, p.y);
  }

  /** Point attachment in container-local space (Y up) with rotation in radians, ready for `child.position.set(p.x, p.y); child.rotation = p.rotation`. */
  getPoint(slot: string, attachment?: string): { x: number; y: number; rotation: number } | null {
    const p = this.skeleton.getPoint(slot, attachment);
    return p ? { x: p.x, y: p.y, rotation: p.rotation * DEG2RAD } : null;
  }

  destroy() {
    for (const n of this.nodes.values()) n.mesh.destroy();
    for (const g of this.maskPool) g.destroy();
    this.nodes.clear();
    this.maskPool = [];
    this.container.destroy();
  }

  // --- internals ------------------------------------------------------------

  private async loadTextures(images: Record<string, ImageAsset>) {
    const bySrc = new Map<string, Promise<PixiTexture | null>>();
    const loader =
      this.opts.textureLoader ??
      ((src: string) =>
        new Promise<PixiTexture>((resolve, reject) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(this.PIXI.Texture.from(img));
          img.onerror = () => reject(new Error(`Failed to load image ${src}`));
          img.src = src;
        }));
    const resolveSrc = (src: string) => (/^(data:|blob:|https?:\/\/|\/)/.test(src) ? src : (this.opts.imageBase ?? '') + src);
    await Promise.all(
      Object.entries(images).map(async ([name, asset]) => {
        const src = resolveSrc(asset.src);
        let p = bySrc.get(src);
        if (!p) {
          p = loader(src).catch(() => null);
          bySrc.set(src, p);
        }
        const tex = await p;
        if (tex) this.textures.set(name, tex);
      }),
    );
    this.render();
  }

  private blend(b: BlendMode | undefined): string {
    switch (b) {
      case 'additive':
        return 'add';
      case 'multiply':
        return 'multiply';
      case 'screen':
        return 'screen';
      default:
        return 'normal';
    }
  }

  private render() {
    const skel = this.skeleton;
    const assets = skel.data.images;
    const order: PixiNode[] = [];
    const seen = new Set<Slot>();
    let maskIdx = 0;
    let clip: { g: PixiGraphics; end: string | null; inverse: boolean } | null = null;

    for (const slot of skel.drawOrder) {
      const att: Attachment | undefined = skel.isBoneActive(slot.bone.data.name) ? skel.getAttachment(slot) : undefined;
      if (att?.type === 'clipping') {
        const world = computeWorldVertices(skel, slot, att);
        if (world.length >= 6) {
          const g = this.maskPool[maskIdx] ?? (this.maskPool[maskIdx] = new this.PIXI.Graphics());
          maskIdx++;
          g.clear().poly(Array.from(world), true).fill(0xffffff);
          clip = { g, end: att.endSlot, inverse: !!att.inverse };
          order.push(g);
        }
      } else if (att && (att.type === 'region' || att.type === 'mesh') && slot.color.a > 0.001) {
        const imageName = skel.imageFor(slot, att);
        const tex = this.textures.get(imageName);
        if (tex) {
          const node = this.node(slot, att, imageName, tex, assets[imageName]);
          seen.add(slot);
          this.updateNode(node, slot, att);
          this.applyMask(node.mesh, clip);
          order.push(node.mesh);
        }
      }
      if (clip && clip.end === slot.data.name) clip = null;
    }

    // hide meshes for slots that are no longer drawn
    for (const [slot, node] of this.nodes) if (!seen.has(slot)) node.mesh.visible = false;
    for (let i = maskIdx; i < this.maskPool.length; i++) this.maskPool[i].visible = false;

    // re-add children only when the draw order changed
    if (order.length !== this.lastOrder.length || order.some((n, i) => n !== this.lastOrder[i])) {
      this.container.removeChildren();
      this.container.addChild(...order);
      this.lastOrder = order;
    }
  }

  private applyMask(mesh: PixiMesh, clip: { g: PixiGraphics; end: string | null; inverse: boolean } | null) {
    if (!clip) {
      if (mesh.mask) mesh.mask = null;
      return;
    }
    if (clip.inverse && mesh.setMask) mesh.setMask({ mask: clip.g, inverse: true });
    else {
      if (clip.inverse && !this.warnedInverse) {
        this.warnedInverse = true;
        console.warn('[skel-pixi] inverse clipping needs PixiJS >= 8.2 (setMask); drawing as a normal mask');
      }
      mesh.mask = clip.g;
    }
  }

  /** Get or (re)build the mesh for a slot; rebuilt when attachment type/image/vertex count changes. */
  private node(slot: Slot, att: Extract<Attachment, { type: 'region' | 'mesh' }>, imageName: string, tex: PixiTexture, asset: ImageAsset | undefined): SlotNode {
    const vertexCount = att.type === 'region' ? 4 : att.vertices.length / 2;
    const key = `${att.type}:${slot.attachment}:${imageName}:${vertexCount}`;
    let node = this.nodes.get(slot);
    if (node && node.key === key) {
      node.mesh.visible = true;
      if (node.mesh.texture !== tex) node.mesh.texture = tex;
      return node;
    }
    if (node) node.mesh.destroy();
    const rect = asset?.region ?? { x: 0, y: 0, w: tex.width, h: tex.height };
    const uvs = new Float32Array(vertexCount * 2);
    const srcUv = att.type === 'region' ? [0, 1, 1, 1, 1, 0, 0, 0] : att.uvs;
    for (let i = 0; i < vertexCount; i++) {
      uvs[i * 2] = (rect.x + srcUv[i * 2] * rect.w) / tex.width;
      uvs[i * 2 + 1] = (rect.y + srcUv[i * 2 + 1] * rect.h) / tex.height;
    }
    const indices = new Uint32Array(att.type === 'region' ? [0, 1, 2, 0, 2, 3] : att.triangles);
    const geometry = new this.PIXI.MeshGeometry({ positions: new Float32Array(vertexCount * 2), uvs, indices });
    const mesh = new this.PIXI.Mesh({ geometry, texture: tex });
    node = { mesh, key, vertexCount };
    this.nodes.set(slot, node);
    return node;
  }

  private updateNode(node: SlotNode, slot: Slot, att: Extract<Attachment, { type: 'region' | 'mesh' }>) {
    const { mesh } = node;
    let positions: Float32Array;
    if (att.type === 'region') {
      const m = mul(slot.bone.world, compose(att.x, att.y, att.rotation, att.scaleX, att.scaleY));
      const hw = att.width / 2;
      const hh = att.height / 2;
      positions = new Float32Array(8);
      const corners = [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ];
      for (let i = 0; i < 4; i++) {
        const p = apply(m, corners[i][0], corners[i][1]);
        positions[i * 2] = p.x;
        positions[i * 2 + 1] = p.y;
      }
    } else {
      positions = computeWorldVertices(this.skeleton, slot, att);
    }
    mesh.geometry.positions = positions;
    const c = slot.color;
    mesh.tint = (Math.round(c.r * 255) << 16) | (Math.round(c.g * 255) << 8) | Math.round(c.b * 255);
    mesh.alpha = c.a;
    mesh.blendMode = this.blend(slot.data.blend);
    mesh.visible = true;
  }
}
