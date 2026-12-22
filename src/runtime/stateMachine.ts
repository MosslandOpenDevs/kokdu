// Declarative state machine on top of AnimationState: the app fires triggers / sets parameters,
// the machine picks animations, crossfades, skins and speeds as authored in the document.
//
// A machine is a base layer plus optional extra layers (`data.layers`) that run simultaneously
// (body / face / effects). All layers share the parameters and receive every trigger; each plays on
// its own AnimationState track (state.track, default = layer index) so later layers are applied on
// top of earlier ones.
//
// Per layer:
// - fire(trigger): the best matching transition with `on === trigger` is taken. If it has an
//   `exitTime` that the source animation has not reached yet (or `interruptible:false` while the
//   source is still crossfading in) the transition becomes *pending* and fires from update().
// - set(param): condition-only transitions mentioning that parameter are evaluated right away;
//   all condition-only transitions are also re-evaluated every update().
// - update(): resolves pending transitions, `when:"complete"` / `exitTime` transitions, 1D blend
//   weights and deferred "end" actions of the current transition.
// - Ranking: explicit `from` beats "*", then lower `priority`, then (weighted random | authoring order).
import type { Skeleton } from '../core/skeleton';
import type { ConditionData, SkeletonData, StateAction, StateData, StateMachineData, StateMachineLayerData, TransitionData } from '../core/types';
import type { AnimationState, TrackEntry } from './animationState';

export type ParamValue = number | string | boolean;

export interface StateChange {
  machine: string;
  /** null = base layer. */
  layer: string | null;
  from: string | null;
  to: string;
  via: TransitionData | null;
}

export interface StateMachineEvent {
  machine: string;
  layer: string | null;
  name: string;
  state: string | null;
}

/** One layer of a state machine: its own current state, pending transition and track entry. */
export class StateMachineLayer {
  private _state: string | null = null;
  private entry: TrackEntry | null = null;
  private completeSeen = 0;
  private pending: TransitionData | null = null;
  private pendingEnd: StateAction[] | null = null;
  private lastProgress = 0;

  constructor(
    readonly machine: StateMachine,
    /** null for the base layer. */
    readonly name: string | null,
    readonly data: StateMachineLayerData,
    /** 0 = base; also the default AnimationState track. */
    readonly index: number,
  ) {}

  get state(): string | null {
    return this._state;
  }

  /** The transition waiting for its exit time / for the crossfade to finish, if any. */
  get pendingTransition(): TransitionData | null {
    return this.pending;
  }

  /** The TrackEntry playing the current state's animation. */
  get currentEntry(): TrackEntry | null {
    return this.entry;
  }

  start() {
    this.enter(this.data.initial, null);
  }

  reset() {
    this._state = null;
    this.entry = null;
    this.pending = null;
    this.pendingEnd = null;
  }

  fire(trigger: string): string | null {
    const t = this.pick((tr) => tr.on === trigger);
    if (!t) return null;
    if (!this.canExitNow(t)) {
      this.pending = t;
      return null;
    }
    this.enter(t.to, t);
    return t.to;
  }

  /** Enter a state of this layer directly (no transition, no exit time): expressions, debug jumps. */
  go(state: string): string | null {
    if (!this.data.states[state]) return null;
    this.pending = null;
    this.enter(state, null);
    return state;
  }

  /** Evaluate condition-only transitions that mention `param` (after the value changed). */
  paramChanged(param: string): string | null {
    const t = this.pick((tr) => isAuto(tr) && !hasExit(tr) && conditionsOf(tr).some((c) => c.param === param));
    if (!t) return null;
    if (!this.canExitNow(t)) {
      this.pending = t;
      return null;
    }
    this.enter(t.to, t);
    return t.to;
  }

  update() {
    const entry = this.entry;
    if (!entry) return;
    const st = this._state ? this.data.states[this._state] : undefined;
    if (st?.blend) this.applyBlend(st, entry);

    if (this.pendingEnd && !entry.mixingFrom) {
      const acts = this.pendingEnd;
      this.pendingEnd = null;
      this.run(acts);
    }

    const previous = this.lastProgress;
    this.lastProgress = entry.duration > 0 ? entry.time / entry.duration : 1;
    const completed = entry.completeCount > this.completeSeen;
    if (completed) this.completeSeen = entry.completeCount;

    // 1. a pending trigger/condition transition whose gate just opened
    if (this.pending) {
      const p = this.pending;
      if (this.matches(p) && this.canExitNow(p, completed, previous)) {
        this.pending = null;
        this.enter(p.to, p);
        return;
      }
      if (!this.matches(p)) this.pending = null;
    }
    // 2. automatic transitions: completion / exit-time crossing / pure conditions
    const t = this.pick((tr) => isAuto(tr) && this.canExitNow(tr, completed, previous));
    if (t) this.enter(t.to, t);
  }

  // ---------------------------------------------------------------------------

  private get params() {
    return this.machine.params;
  }

  /** Triggers can fire after the exit time. Automatic transitions need a crossing this frame. */
  private canExitNow(tr: TransitionData, completed = false, previous?: number): boolean {
    const entry = this.entry;
    if (!entry) return true;
    if (tr.interruptible === false && entry.mixingFrom) return false;
    const exit = tr.exitTime;
    if (tr.when === 'complete' || (exit !== undefined && exit >= 1)) return completed;
    if (exit === undefined) return !isAuto(tr) || conditionsOf(tr).length > 0;

    const progress = entry.duration > 0 ? entry.time / entry.duration : 1;
    if (tr.on && (entry.loop ? progress % 1 : progress) >= exit) return true;
    if (previous === undefined) return false;
    if (!entry.loop) return previous < exit && progress >= exit;

    // Keep the loop count so a single update may pass the exit and wrap one or more times.
    const target = Math.floor(previous) + exit;
    return progress >= (target > previous ? target : target + 1);
  }

  private matches(tr: TransitionData): boolean {
    if (tr.from !== '*' && tr.from !== this._state) return false;
    for (const c of conditionsOf(tr)) if (!this.holds(c)) return false;
    return true;
  }

  private holds({ param, op, value }: ConditionData): boolean {
    const v = this.params[param];
    if (v === undefined) return false;
    switch (op) {
      case '==': return v === value;
      case '!=': return v !== value;
      case '<': return typeof v === 'number' && typeof value === 'number' && v < value;
      case '<=': return typeof v === 'number' && typeof value === 'number' && v <= value;
      case '>': return typeof v === 'number' && typeof value === 'number' && v > value;
      case '>=': return typeof v === 'number' && typeof value === 'number' && v >= value;
    }
    return false;
  }

  private pick(filter: (tr: TransitionData) => boolean): TransitionData | null {
    const candidates = this.data.transitions.filter((tr) => filter(tr) && this.matches(tr) && this.data.states[tr.to]);
    if (!candidates.length) return null;
    // explicit source beats "*", then lower priority number, then authoring order / weighted random
    const rank = (tr: TransitionData) => (tr.from === '*' ? 1 : 0) * 1e6 + (tr.priority ?? 0);
    candidates.sort((a, b) => rank(a) - rank(b));
    const top = candidates.filter((c) => rank(c) === rank(candidates[0]));
    if (top.length > 1 && top.some((c) => c.weight !== undefined)) {
      const total = top.reduce((s, c) => s + (c.weight ?? 1), 0);
      let r = this.machine.random() * total;
      for (const c of top) {
        r -= c.weight ?? 1;
        if (r < 0) return c;
      }
      return top[top.length - 1];
    }
    return top[0];
  }

  private run(actions: StateAction[] | undefined) {
    for (const a of actions ?? []) {
      if (a.type === 'set') this.params[a.param] = a.value;
      else if (a.type === 'event') this.machine.emit({ machine: this.machine.name, layer: this.name, name: a.name, state: this._state });
    }
  }

  private applyBlend(st: StateData, entry: TrackEntry) {
    const blend = st.blend!;
    const animations = this.machine.animations;
    const list = blend.animations.map((b) => ({ name: b.animation, animation: animations[b.animation], value: b.value, weight: 0 })).filter((b) => !!b.animation);
    if (list.length === 0) return;
    list.sort((a, b) => a.value - b.value);
    const raw = this.params[blend.param];
    const v = typeof raw === 'number' ? raw : 0;
    if (v <= list[0].value) list[0].weight = 1;
    else if (v >= list[list.length - 1].value) list[list.length - 1].weight = 1;
    else {
      for (let i = 0; i < list.length - 1; i++) {
        const a = list[i];
        const b = list[i + 1];
        if (v >= a.value && v <= b.value) {
          const t = b.value > a.value ? (v - a.value) / (b.value - a.value) : 1;
          a.weight = 1 - t;
          b.weight = t;
          break;
        }
      }
    }
    entry.blend = list.map(({ name, animation, weight }) => ({ name, animation, weight }));
  }

  private enter(stateName: string, via: TransitionData | null) {
    const st = this.data.states[stateName];
    if (!st) throw new Error(`State machine "${this.machine.name}"${this.name ? ` layer "${this.name}"` : ''}: unknown state "${stateName}"`);
    const from = this._state;
    const fromState = from ? this.data.states[from] : undefined;
    if (this.pendingEnd) {
      // the previous transition's end actions still run, even if it was cut short
      const acts = this.pendingEnd;
      this.pendingEnd = null;
      this.run(acts);
    }
    this.run(fromState?.actions?.end);
    this.run(via?.actions?.start);
    this._state = stateName;
    this.pending = null;
    const track = st.track ?? this.index;
    const baseName = st.blend ? st.blend.animations[0]?.animation ?? st.animation : st.animation;
    const entry = this.machine.animationState.setAnimation(track, baseName, st.loop ?? true, via?.mix);
    entry.mixBlend = st.mixBlend ?? 'replace';
    entry.timeScale = st.speed ?? 1;
    entry.pingPong = !!st.pingPong;
    entry.mixCurve = via?.mixCurve ?? null;
    this.entry = entry;
    this.completeSeen = 0;
    this.lastProgress = 0;
    if (st.blend) this.applyBlend(st, entry);
    if (st.skin !== undefined && this.machine.skeleton) this.machine.skeleton.skin = st.skin;
    this.machine.record({ machine: this.machine.name, layer: this.name, from, to: stateName, via });
    this.run(st.actions?.start);
    if (via?.actions?.end?.length) {
      if (entry.mixingFrom) this.pendingEnd = via.actions.end;
      else this.run(via.actions.end);
    }
  }
}

export class StateMachine {
  readonly data: StateMachineData;
  readonly params: Record<string, ParamValue>;
  readonly animations: SkeletonData['animations'];
  /** Base layer first, then `data.layers` in authoring order. */
  readonly layers: StateMachineLayer[];
  readonly base: StateMachineLayer;
  onStateChange: ((change: StateChange) => void) | null = null;
  /** Called for `{type:"event"}` actions (state/transition start/end). */
  onEvent: ((event: StateMachineEvent) => void) | null = null;
  /** Random source for weighted transitions (replace for deterministic tests). */
  random: () => number = Math.random;
  /** Transition log across all layers (most recent last); handy for debugging and tests. */
  readonly history: StateChange[] = [];
  /** Names of events fired by actions (most recent last, capped). */
  readonly events: string[] = [];

  constructor(
    readonly name: string,
    skeletonData: SkeletonData,
    readonly animationState: AnimationState,
    readonly skeleton: Skeleton | null = null,
  ) {
    const data = skeletonData.stateMachines?.[name];
    if (!data) throw new Error(`Unknown state machine "${name}"`);
    this.data = data;
    this.params = { ...(data.params ?? {}) };
    this.animations = skeletonData.animations;
    this.base = new StateMachineLayer(this, null, data, 0);
    this.layers = [this.base, ...Object.entries(data.layers ?? {}).map(([ln, l], i) => new StateMachineLayer(this, ln, l, i + 1))];
  }

  /** Current state of the base layer. */
  get state(): string | null {
    return this.base.state;
  }

  /** Current state of every layer (key "" = base). */
  get states(): Record<string, string | null> {
    return Object.fromEntries(this.layers.map((l) => [l.name ?? '', l.state]));
  }

  /** A layer by name (null / "" = base). */
  layer(name: string | null): StateMachineLayer | undefined {
    return this.layers.find((l) => (l.name ?? '') === (name ?? ''));
  }

  /** The base layer's pending transition, if any. */
  get pendingTransition(): TransitionData | null {
    return this.base.pendingTransition;
  }

  /** The TrackEntry playing the base layer's animation. */
  get currentEntry(): TrackEntry | null {
    return this.base.currentEntry;
  }

  /** Enter every layer's initial state (call once; `restart()` to do it again). */
  start(): this {
    for (const l of this.layers) l.start();
    return this;
  }

  restart() {
    for (const l of this.layers) l.reset();
    this.start();
  }

  /**
   * Fire a named trigger on every layer. Returns the base layer's new state, else the first other
   * layer's new state, or null when nothing changed (or the transition is pending).
   */
  fire(trigger: string): string | null {
    let result: string | null = null;
    for (const l of this.layers) {
      const r = l.fire(trigger);
      if (r && (result === null || l === this.base)) result = l === this.base ? r : result ?? r;
    }
    return result;
  }

  /** Set a parameter; condition-only transitions on that parameter are evaluated right away on every layer. */
  /** Jump straight to a state (base layer, or the named layer / the first layer that has it). */
  go(state: string, layer?: string): string | null {
    const target = layer ? this.layers.find((l) => l.name === layer) : this.base.data.states[state] ? this.base : this.layers.find((l) => l.data.states[state]);
    return target ? target.go(state) : null;
  }

  set(param: string, value: ParamValue): string | null {
    this.params[param] = value;
    let result: string | null = null;
    for (const l of this.layers) {
      const r = l.paramChanged(param);
      if (r && (result === null || l === this.base)) result = l === this.base ? r : result ?? r;
    }
    return result;
  }

  /** Call every frame after animationState.update(). */
  update() {
    for (const l of this.layers) l.update();
  }

  /** @internal */
  record(change: StateChange) {
    this.history.push(change);
    if (this.history.length > 200) this.history.shift();
    this.onStateChange?.(change);
  }

  /** @internal */
  emit(event: StateMachineEvent) {
    this.events.push(event.name);
    if (this.events.length > 200) this.events.shift();
    this.onEvent?.(event);
  }
}

function conditionsOf(tr: TransitionData): ConditionData[] {
  return [...(tr.condition ? [tr.condition] : []), ...(tr.conditions ?? [])];
}

/** Transitions without a trigger fire on their own (completion, exit time or conditions). */
function isAuto(tr: TransitionData): boolean {
  return !tr.on;
}

function hasExit(tr: TransitionData): boolean {
  return tr.when === 'complete' || tr.exitTime !== undefined;
}
