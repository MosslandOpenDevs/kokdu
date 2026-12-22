import { evalXY, normalizeTime, pingPongTime } from '../core/animation';
import { applyReaction } from '../core/character/reactions';
import { parseSkeleton } from '../core/serialize';
import { Skeleton } from '../core/skeleton';
import type { EventKey, SkeletonData } from '../core/types';
import { AnimationState, type TrackEntry } from './animationState';
import { applyExpression, expressionTargets, type ExpressionTarget } from './expressionControls';
import { StateMachine } from './stateMachine';

export interface PlaybackOptions {
  /** Base URL for relative image paths. Defaults to the document folder when using load(). */
  imageBase?: string;
  skin?: string | null;
  /** Default crossfade duration in seconds. */
  defaultMix?: number;
  /** Report this bone's translation through onRootMotion and keep it stationary in the pose. */
  rootMotionBone?: string;
  /** Start a state machine on load. */
  stateMachine?: string;
}

export async function loadDocument(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`);
  const data = parseSkeleton(await response.text());
  return { data, base: url.slice(0, url.lastIndexOf('/') + 1) };
}

/** Shared animation clock and pose controls. Each renderer decides how to display a pose. */
export abstract class Playback {
  readonly skeleton: Skeleton;
  readonly state: AnimationState;
  /** Playback speed multiplier. */
  speed = 1;
  onComplete: ((name: string, entry: TrackEntry) => void) | null = null;
  onEvent: ((event: EventKey, animation: string) => void) | null = null;
  /** Called every update with the world-space displacement produced by the root-motion bone this frame. */
  onRootMotion: ((dx: number, dy: number) => void) | null = null;
  /** Accumulated root motion since the last `takeRootMotion()`. */
  rootMotion = { x: 0, y: 0 };
  rootMotionBone: string | null;
  private machines = new Map<string, StateMachine>();
  private reaction: { remaining: number | null; baseSpeed: number } | null = null;
  private exprSliders = new Map<string, number>();

  protected constructor(data: SkeletonData, options: PlaybackOptions) {
    this.skeleton = new Skeleton(data);
    this.skeleton.skin = options.skin ?? null;
    this.rootMotionBone = options.rootMotionBone ?? null;
    this.state = new AnimationState(data);
    this.state.defaultMix = options.defaultMix ?? 0;
    this.state.listener = {
      onEvent: (entry, event) => this.dispatchEvent(event, entry.animationName),
      onComplete: (entry) => this.onComplete?.(entry.animationName, entry),
    };
  }

  protected dispatchEvent(event: EventKey, animation: string) {
    this.onEvent?.(event, animation);
  }

  protected abstract redraw(): void;

  get data(): SkeletonData {
    return this.skeleton.data;
  }

  get animations(): string[] {
    return Object.keys(this.data.animations);
  }

  get skins(): string[] {
    return Object.keys(this.data.skins ?? {});
  }

  setSkin(name: string | null) {
    if (name && !this.data.skins?.[name]) throw new Error(`Unknown skin "${name}"`);
    this.skeleton.skin = name;
    this.redraw();
  }

  /** Play an animation on track 0, crossfading over `mixDuration` (or the state's default mix). */
  play(name: string, loop = true, mixDuration?: number): TrackEntry {
    const entry = this.state.setAnimation(0, name, loop, mixDuration);
    this.state.timeScale = 1;
    this.redraw();
    return entry;
  }

  pause() {
    this.state.timeScale = 0;
  }

  resume() {
    this.state.timeScale = 1;
  }

  stop() {
    this.state.clearTracks();
    this.redraw();
  }

  /**
   * Get (and start, on first use) a state machine declared in the document. Drive it with
   * `fire(trigger)` / `set(param, value)`; it picks animations, crossfades, skins and speeds.
   */
  stateMachine(name: string): StateMachine {
    let sm = this.machines.get(name);
    if (!sm) {
      sm = new StateMachine(name, this.data, this.state, this.skeleton).start();
      this.machines.set(name, sm);
    }
    return sm;
  }

  /** Fire a trigger on every running state machine (or the named one). Returns the machines that changed state. */
  fire(trigger: string, machine?: string): string[] {
    const changed: string[] = [];
    for (const [name, controller] of this.machines) {
      if ((!machine || name === machine) && controller.fire(trigger)) changed.push(name);
    }
    return changed;
  }

  /** Start a reaction and return the names of machines that changed state. Pass null to end it. */
  react(name: string | null): string[] {
    this.endReaction();
    if (name === null) return [];

    const reaction = this.data.reactions?.[name];
    if (!reaction) throw new Error(`unknown reaction "${name}"`);
    if (reaction.fire?.length || reaction.set) {
      const targets = reaction.machine ? [reaction.machine] : Object.keys(this.data.stateMachines ?? {});
      for (const target of targets) this.stateMachine(target);
    }
    const changed = applyReaction(reaction, this.machines);
    const { physics, speed, seconds } = reaction;
    if (physics !== undefined || speed !== undefined) {
      this.reaction = { remaining: seconds ?? null, baseSpeed: this.speed };
      if (physics !== undefined) {
        for (const constraint of this.skeleton.physics) constraint.intensity = physics;
      }
      if (speed !== undefined) this.speed *= speed;
    }
    return changed;
  }

  /** Reaction names declared in the document. */
  get reactions(): string[] {
    return Object.keys(this.data.reactions ?? {});
  }

  /** Expressions the document can show: face-layer states (blink, talk, eyes_open …) and expr_* sliders. */
  get expressions(): string[] {
    return [...new Set(expressionTargets(this.data).map((t) => t.name))];
  }

  /** Enter a face state or set the corresponding expression slider. */
  setExpression(name: string): ExpressionTarget {
    const target = applyExpression(this.data, name, (m) => this.stateMachine(m), this.skeleton, this.exprSliders);
    if (!target) throw new Error(`unknown expression "${name}" (known: ${this.expressions.join(', ') || 'none'})`);
    this.redraw();
    return target;
  }

  private endReaction() {
    if (!this.reaction) return;
    for (const p of this.skeleton.physics) p.intensity = 1;
    this.speed = this.reaction.baseSpeed;
    this.reaction = null;
  }

  private tickReaction(dt: number) {
    if (!this.reaction || this.reaction.remaining === null) return;
    this.reaction.remaining -= dt;
    if (this.reaction.remaining <= 0) this.endReaction();
  }

  /** Reaction timers use real time. Animation tracks and physics use scaled time. */
  update(dt: number) {
    this.tickReaction(dt);
    const step = dt * this.speed;
    const scaledStep = step * this.state.timeScale;
    if (this.rootMotionBone) this.accumulateRootMotion(scaledStep);
    this.state.update(step);
    for (const machine of this.machines.values()) machine.update();
    this.skeleton.update(scaledStep);
    this.redraw();
  }

  protected applyPose() {
    this.state.apply(this.skeleton, this.exprSliders);

    // The host already receives this displacement through onRootMotion.
    const root = this.rootMotionBone && this.skeleton.findBone(this.rootMotionBone);
    if (root) {
      root.x = root.data.x;
      root.y = root.data.y;
      root.updateWorldRecursive();
    }
  }

  /** Read and clear the accumulated root motion. */
  takeRootMotion(): { x: number; y: number } {
    const m = { ...this.rootMotion };
    this.rootMotion = { x: 0, y: 0 };
    return m;
  }

  /** Displacement of the root-motion bone's translate timeline between the current time and time+step (track 0). */
  private accumulateRootMotion(step: number) {
    const entry = this.state.getCurrent(0);
    const bone = this.rootMotionBone;
    if (!entry || !bone || step === 0) return;
    step *= entry.timeScale;
    if (step === 0) return;
    const keys = entry.animation.bones[bone]?.translate;
    if (!keys?.length) return;
    const d = entry.duration;
    const timeAt = (t: number) => entry.pingPong ? pingPongTime(t, d) : normalizeTime(entry.animation, t, entry.loop);
    const before = timeAt(entry.time);
    const after = timeAt(entry.time + step);
    const at = (t: number) => evalXY(keys, t, { x: 0, y: 0 });
    const a = at(before);
    const b = at(after);
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    // The time removed by wrapping is a signed whole number of clip durations.
    const loops = entry.loop && !entry.pingPong && d > 0 ? Math.round((step - (after - before)) / d) : 0;
    if (loops !== 0) {
      const end = at(d);
      const start = at(0);
      dx += loops * (end.x - start.x);
      dy += loops * (end.y - start.y);
    }
    this.rootMotion.x += dx;
    this.rootMotion.y += dy;
    this.onRootMotion?.(dx, dy);
  }
}
