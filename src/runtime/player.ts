import type { EventKey, SkeletonData } from '../core/types';
import { loadDocument, Playback, type PlaybackOptions } from './playback';
import { drawSkeleton, ImageCache } from './renderer';
import { WebGLRenderer } from './webgl';

export interface PlayerOptions extends PlaybackOptions {
  /** World units -> pixels. Default 1. */
  scale?: number;
  /** World origin position in canvas CSS pixels. Default: bottom-center. */
  origin?: { x: number; y: number };
  /** Clear the canvas before each frame. Default true. */
  clear?: boolean;
  /** Drive the player with its own requestAnimationFrame loop. Default true. */
  autoStart?: boolean;
  /** Rendering backend. Default 'canvas'. */
  renderer?: 'canvas' | 'webgl';
  /** Base URL for event audio files; when set, events with `audio` play through HTMLAudioElement. */
  audioBase?: string;
}

/**
 * Standalone player for Skel JSON files. No framework dependencies.
 *
 *   const player = await Player.load(canvas, 'character.skel.json', { defaultMix: 0.2 });
 *   player.play('idle');
 *   player.onEvent = (e) => console.log(e.name);
 *   player.state.addAnimation(0, 'wave', false);   // queue with crossfade
 */
export class Player extends Playback {
  readonly images: ImageCache;
  private ctx: CanvasRenderingContext2D | null = null;
  private gl: WebGLRenderer | null = null;
  scale: number;
  origin: { x: number; y: number } | null;
  private clear: boolean;
  private raf: number | null = null;
  private disposed = false;
  private lastTs = 0;
  /** Base URL for event audio; null disables audio playback. */
  audioBase: string | null;
  /** Master volume for event audio, 0..1. */
  audioVolume = 1;
  private audioCache = new Map<string, HTMLAudioElement>();

  constructor(public canvas: HTMLCanvasElement, data: SkeletonData, opts: PlayerOptions = {}) {
    super(data, opts);
    if (opts.renderer === 'webgl') this.gl = new WebGLRenderer(canvas);
    else {
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D canvas context unavailable');
      this.ctx = ctx;
    }
    this.images = new ImageCache(opts.imageBase ?? '');
    this.images.onLoad = () => {
      this.gl?.invalidateTextures();
      this.render();
    };
    this.audioBase = opts.audioBase ?? null;
    if (opts.stateMachine) this.stateMachine(opts.stateMachine);
    this.scale = opts.scale ?? 1;
    this.origin = opts.origin ?? null;
    this.clear = opts.clear ?? true;
    void this.images.loadAll(data.images);
    if (opts.autoStart ?? true) this.start();
  }

  static async load(canvas: HTMLCanvasElement, url: string, opts: PlayerOptions = {}): Promise<Player> {
    const { data, base } = await loadDocument(url);
    return new Player(canvas, data, { ...opts, imageBase: opts.imageBase ?? base, audioBase: opts.audioBase ?? base });
  }

  get currentAnimation(): string | null {
    return this.state.getCurrent(0)?.animationName ?? null;
  }

  get skin(): string | null {
    return this.skeleton.skin;
  }

  /** Time of the track-0 entry. */
  get time(): number {
    return this.state.getCurrent(0)?.time ?? 0;
  }
  set time(t: number) {
    const e = this.state.getCurrent(0);
    if (e) e.time = t;
  }

  get playing(): boolean {
    return this.state.timeScale > 0 && !!this.state.getCurrent(0);
  }

  protected redraw() {
    this.render();
  }

  protected override dispatchEvent(event: EventKey, animation: string) {
    this.playEventAudio(event);
    super.dispatchEvent(event, animation);
  }

  private playEventAudio(e: EventKey) {
    const file = e.audio ?? this.data.events[e.name]?.audio;
    if (!file || this.audioBase === null || typeof Audio === 'undefined') return;
    const src = /^(data:|blob:|https?:\/\/|\/)/.test(file) ? file : this.audioBase + file;
    let base = this.audioCache.get(src);
    if (!base) {
      base = new Audio(src);
      base.preload = 'auto';
      this.audioCache.set(src, base);
    }
    const a = base.cloneNode(true) as HTMLAudioElement;
    a.volume = Math.min(1, Math.max(0, (e.volume ?? this.data.events[e.name]?.volume ?? 1) * this.audioVolume));
    void a.play().catch(() => {});
  }

  private viewport() {
    const w = this.canvas.clientWidth || this.canvas.width;
    const h = this.canvas.clientHeight || this.canvas.height;
    return { w, h, ox: this.origin?.x ?? w / 2, oy: this.origin?.y ?? h * 0.85 };
  }

  /** Names of slots whose bounding boxes contain the canvas point (CSS px). */
  hitTest(canvasX: number, canvasY: number): string[] {
    const { ox, oy } = this.viewport();
    return this.skeleton.hitTest((canvasX - ox) / this.scale, -(canvasY - oy) / this.scale);
  }

  render() {
    if (this.disposed) return;
    const { canvas } = this;
    const { w, h, ox, oy } = this.viewport();
    this.applyPose();

    if (this.gl) {
      this.gl.resize();
      if (this.clear) this.gl.clear();
      this.gl.draw(this.skeleton, this.images, { x: ox, y: oy }, this.scale);
      return;
    }
    const ctx = this.ctx!;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.clear) ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr * this.scale, 0, 0, -dpr * this.scale, ox * dpr, oy * dpr);
    drawSkeleton(ctx, this.skeleton, this.images);
  }

  start() {
    if (this.disposed || this.raf !== null) return;
    this.lastTs = performance.now();
    const tick = (ts: number) => {
      const dt = Math.min(0.1, (ts - this.lastTs) / 1000);
      this.lastTs = ts;
      this.update(dt);
      // An event or completion callback may dispose the player during update().
      if (!this.disposed) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.images.onLoad = null;
    this.gl?.dispose();
  }
}
