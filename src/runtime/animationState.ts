import { applyAnimation, curveT, eventsBetween, pingPongTime } from '../core/animation';
import { lerpColor, parseColor, wrapAngle } from '../core/math';
import type { Skeleton } from '../core/skeleton';
import type { AnimationData, Curve, EventKey, SkeletonData } from '../core/types';
import { applySliderOverrides } from './expressionControls';

export interface TrackListener {
  onStart?: (entry: TrackEntry) => void;
  onEnd?: (entry: TrackEntry) => void;
  onComplete?: (entry: TrackEntry) => void;
  onEvent?: (entry: TrackEntry, event: EventKey) => void;
}

export class TrackEntry {
  time = 0;
  lastTime = -1;
  timeScale = 1;
  /** Layer weight for tracks above 0. */
  alpha = 1;
  /** 'replace' blends toward this animation's pose; 'add' layers its relative values on top (upper tracks). */
  mixBlend: 'replace' | 'add' = 'replace';
  mixDuration = 0;
  mixTime = 0;
  /** Curve applied to the crossfade progress (default linear). */
  mixCurve: Curve | null = null;
  /** Play forward then backward over the duration (needs loop). */
  pingPong = false;
  /** 1D blend: extra animations mixed with this entry by weight (weights incl. the base should sum to 1). */
  blend: { name: string; animation: AnimationData; weight: number }[] | null = null;
  /** Entry being mixed out (crossfade source). */
  mixingFrom: TrackEntry | null = null;
  /** Queued entry that starts after this one. */
  next: TrackEntry | null = null;
  delay = 0;
  listener: TrackListener | null = null;
  completeCount = 0;

  constructor(
    public trackIndex: number,
    public animationName: string,
    public animation: AnimationData,
    public loop: boolean,
  ) {}

  get duration() {
    return this.animation.duration;
  }

  get isComplete() {
    return !this.loop && this.time >= this.duration;
  }
}

/**
 * Multi-track animation playback with crossfading, modelled on the usual
 * "AnimationState" pattern: track 0 is the base layer, higher tracks are
 * blended on top by their alpha.
 */
export class AnimationState {
  tracks: (TrackEntry | null)[] = [];
  /** Crossfade duration used when no explicit mix is set. */
  defaultMix = 0;
  timeScale = 1;
  listener: TrackListener | null = null;
  private mixTable = new Map<string, number>();
  /** Empty animation used to fade a track out to the setup pose. */
  private static EMPTY: AnimationData = { duration: 0, bones: {}, slots: {} };

  constructor(public data: SkeletonData) {}

  setMix(from: string, to: string, duration: number) {
    this.mixTable.set(`${from}\u0000${to}`, duration);
  }

  getMix(from: string | null, to: string): number {
    if (!from) return 0;
    return this.mixTable.get(`${from}\u0000${to}`) ?? this.defaultMix;
  }

  private newEntry(track: number, name: string, loop: boolean): TrackEntry {
    const anim = name === '' ? AnimationState.EMPTY : this.data.animations[name];
    if (!anim) throw new Error(`Unknown animation "${name}"`);
    return new TrackEntry(track, name, anim, loop);
  }

  /** Start an animation on a track now, crossfading from whatever is playing. */
  setAnimation(track: number, name: string, loop = true, mixDuration?: number): TrackEntry {
    const entry = this.newEntry(track, name, loop);
    this.startEntry(track, entry, mixDuration);
    return entry;
  }

  /** Queue an animation after the current one on the track. `delay` <= 0 means right when the current one ends (minus the mix). */
  addAnimation(track: number, name: string, loop = true, delay = 0, mixDuration?: number): TrackEntry {
    const entry = this.newEntry(track, name, loop);
    let last = this.tracks[track] ?? null;
    if (!last) {
      this.startEntry(track, entry, mixDuration);
      return entry;
    }
    while (last.next) last = last.next;
    const mix = mixDuration ?? this.getMix(last.animationName, name);
    entry.mixDuration = mix;
    if (delay <= 0) {
      const remaining = last.loop ? last.duration - (last.time % (last.duration || 1)) : Math.max(0, last.duration - last.time);
      delay += remaining - mix;
    }
    entry.delay = Math.max(0, delay);
    last.next = entry;
    return entry;
  }

  /** Fade the track out to the setup pose over `mixDuration`. */
  setEmptyAnimation(track: number, mixDuration = this.defaultMix): TrackEntry {
    return this.setAnimation(track, '', false, mixDuration);
  }

  clearTrack(track: number) {
    const cur = this.tracks[track];
    if (cur) this.listener?.onEnd?.(cur);
    this.tracks[track] = null;
  }

  clearTracks() {
    for (let i = 0; i < this.tracks.length; i++) this.clearTrack(i);
    this.tracks.length = 0;
  }

  getCurrent(track: number): TrackEntry | null {
    return this.tracks[track] ?? null;
  }

  private startEntry(track: number, entry: TrackEntry, mixDuration?: number) {
    const from = this.tracks[track] ?? null;
    while (this.tracks.length <= track) this.tracks.push(null);
    const mix = mixDuration ?? this.getMix(from?.animationName ?? null, entry.animationName);
    if (from && mix > 0) {
      entry.mixingFrom = from;
      entry.mixDuration = mix;
      entry.mixTime = 0;
      from.next = null;
    } else if (from) {
      this.listener?.onEnd?.(from);
      from.listener?.onEnd?.(from);
    }
    this.tracks[track] = entry;
    this.listener?.onStart?.(entry);
    entry.listener?.onStart?.(entry);
  }

  /** Advance all tracks by dt seconds (fires events/complete callbacks). */
  update(dt: number) {
    dt *= this.timeScale;
    for (let i = 0; i < this.tracks.length; i++) {
      const entry = this.tracks[i];
      if (!entry) continue;
      const step = dt * entry.timeScale;
      entry.lastTime = entry.time;
      entry.time += step;

      if (entry.mixingFrom) {
        entry.mixTime += step;
        entry.mixingFrom.time += step;
        if (entry.mixTime >= entry.mixDuration) {
          const from = entry.mixingFrom;
          entry.mixingFrom = null;
          this.listener?.onEnd?.(from);
          from.listener?.onEnd?.(from);
        }
      }

      // events (only for the primary entry of the track; ping-pong fires them on forward passes only)
      if (entry.animation.events?.length && entry.lastTime >= 0) {
        const d0 = entry.duration;
        const evs = entry.pingPong && d0 > 0
          ? (() => {
              const a = pingPongTime(entry.lastTime, d0);
              const b = pingPongTime(entry.time, d0);
              return b >= a ? eventsBetween(entry.animation, a, b, false) : [];
            })()
          : eventsBetween(entry.animation, entry.lastTime, entry.time, entry.loop);
        for (const e of evs) {
          this.listener?.onEvent?.(entry, e);
          entry.listener?.onEvent?.(entry, e);
        }
      }

      // complete
      const d = entry.duration;
      if (d > 0) {
        const loopsBefore = Math.floor(entry.lastTime / d);
        const loopsAfter = Math.floor(entry.time / d);
        if (entry.loop ? loopsAfter > loopsBefore : entry.lastTime < d && entry.time >= d) {
          entry.completeCount++;
          this.listener?.onComplete?.(entry);
          entry.listener?.onComplete?.(entry);
        }
      }

      // queued entry
      if (entry.next) {
        entry.next.delay -= step;
        if (entry.next.delay <= 0) {
          const next = entry.next;
          entry.next = null;
          this.startEntry(i, next, next.mixDuration);
        }
      }
    }
  }

  /** Apply all tracks, then resolve slider overrides before computing world transforms. */
  apply(skeleton: Skeleton, sliderOverrides?: ReadonlyMap<string, number>) {
    skeleton.setToSetupPose();
    for (const entry of this.tracks) {
      if (!entry) continue;
      const rawMix = entry.mixingFrom && entry.mixDuration > 0 ? Math.min(1, entry.mixTime / entry.mixDuration) : 1;
      const mix = entry.mixCurve ? Math.min(1, Math.max(0, curveT(entry.mixCurve, rawMix))) : rawMix;
      const layer = entry.trackIndex === 0 ? 1 : entry.alpha;
      const isEmpty = entry.animationName === '';
      if (entry.mixingFrom) {
        const from = entry.mixingFrom;
        // On the base track the outgoing animation is applied fully and the incoming one
        // blends over it; when fading to the empty animation (or on upper tracks) it fades out.
        const fromAlpha = entry.trackIndex === 0 && !isEmpty ? 1 : 1 - mix;
        applyEntry(skeleton, from, layer * fromAlpha, mix < 0.5);
      }
      if (!isEmpty) {
        applyEntry(skeleton, entry, layer * mix, mix >= 0.5 || !entry.mixingFrom);
        // channels the outgoing animation keyed but the incoming one does not would otherwise hold their
        // last value until the crossfade ends and then snap: ease them back to the setup pose instead
        if (entry.mixingFrom && entry.trackIndex === 0 && mix < 1) fadeUnkeyedToSetup(skeleton, entry.mixingFrom, entry, mix);
      }
    }
    if (sliderOverrides) applySliderOverrides(skeleton, sliderOverrides);
    skeleton.updateWorldTransform(this.physics);
  }

  /** Physics mode passed to updateWorldTransform by apply(). */
  physics: 'none' | 'pose' | 'update' | 'reset' = 'update';
}

/**
 * Apply one track entry (honouring ping-pong time and 1D blends). With a blend list the animations
 * are applied in sequence with alphas chosen so the result is exactly `alpha * Σ w_i·A_i` blended
 * over the current pose.
 */
function applyEntry(skeleton: Skeleton, entry: TrackEntry, alpha: number, discrete: boolean) {
  if (alpha <= 0) return;
  const d = entry.duration;
  const time = entry.pingPong && d > 0 ? pingPongTime(entry.time, d) : entry.time;
  if (!entry.blend || entry.blend.length === 0) {
    applyAnimation(skeleton, entry.animation, time, entry.loop, { alpha, discrete, blend: entry.mixBlend });
    return;
  }
  const list = entry.blend.filter((b) => b.weight > 1e-4);
  const total = list.reduce((s, b) => s + b.weight, 0) || 1;
  let dominant = list[0];
  for (const b of list) if (b.weight > dominant.weight) dominant = b;
  const add = entry.mixBlend === 'add';
  const weights = list.map((b) => b.weight / total);
  const keyed = list.map((b) => channelsOf(b.animation));
  // Per channel: interpolating channels get alpha_i = alpha·w_i / (1 - alpha·Σ_{j>i, j keys ch} w_j) so the clips that
  // key the channel share it by weight and the rest of the weight stays with the underlying pose; a clip that does not
  // key a channel contributes nothing to it. Relative channels of additive blends simply add at alpha·w_i.
  list.forEach((b, i) => {
    const alphaFor = (id: string, base: number) => {
      const w = weights[i];
      if (add && (id.startsWith('bone:') || id.startsWith('deform:'))) return base * w;
      let later = 0;
      for (let j = i + 1; j < list.length; j++) if (keyed[j].has(id)) later += weights[j];
      const denom = 1 - base * later;
      return denom <= 1e-6 ? 1 : Math.min(1, (base * w) / denom);
    };
    applyAnimation(skeleton, b.animation, time, entry.loop, { alpha, discrete: discrete && b === dominant, blend: entry.mixBlend, alphaFor });
  });
}

// ---------------------------------------------------------------------------
// Crossfade helpers

const channelCache = new WeakMap<AnimationData, Set<string>>();

/** Channel ids keyed by an animation: "bone:<n>:rotate", "slot:<n>:color", "deform:<slot>:<att>", "ik:<n>", ... */
function channelsOf(anim: AnimationData): Set<string> {
  let set = channelCache.get(anim);
  if (set) return set;
  set = new Set<string>();
  for (const [b, tl] of Object.entries(anim.bones)) for (const prop of ['rotate', 'translate', 'scale', 'shear'] as const) if (tl[prop]?.length) set.add(`bone:${b}:${prop}`);
  for (const [sn, tl] of Object.entries(anim.slots)) {
    if (tl.color?.length) set.add(`slot:${sn}:color`);
    if (tl.dark?.length) set.add(`slot:${sn}:dark`);
    for (const [att, keys] of Object.entries(tl.deform ?? {})) if (keys.length) set.add(`deform:${sn}:${att}`);
  }
  for (const [kind, rec] of [['ik', anim.ik], ['transform', anim.transform], ['path', anim.path], ['slider', anim.sliders], ['physics', anim.physics], ['distance', anim.distance]] as const) {
    for (const n of Object.keys(rec ?? {})) set.add(`${kind}:${n}`);
  }
  channelCache.set(anim, set);
  return set;
}

function entryChannels(entry: TrackEntry): Set<string> {
  const anims = entry.blend?.length ? entry.blend.map((b) => b.animation) : [entry.animation];
  if (anims.length === 1) return channelsOf(anims[0]);
  const out = new Set<string>();
  for (const a of anims) for (const c of channelsOf(a)) out.add(c);
  return out;
}

/** Ease every channel keyed by `from` but not by `to` toward the setup pose by `mix`. */
function fadeUnkeyedToSetup(skeleton: Skeleton, from: TrackEntry, to: TrackEntry, mix: number) {
  const toSet = entryChannels(to);
  const lerp = (a: number, b: number) => a + (b - a) * mix;
  for (const ch of entryChannels(from)) {
    if (toSet.has(ch)) continue;
    const [kind, name, prop] = ch.split(':');
    switch (kind) {
      case 'bone': {
        const b = skeleton.findBone(name);
        if (!b) break;
        if (prop === 'rotate') b.rotation += wrapAngle(b.data.rotation - b.rotation) * mix;
        else if (prop === 'translate') { b.x = lerp(b.x, b.data.x); b.y = lerp(b.y, b.data.y); }
        else if (prop === 'scale') { b.scaleX = lerp(b.scaleX, b.data.scaleX); b.scaleY = lerp(b.scaleY, b.data.scaleY); }
        else if (prop === 'shear') { b.shearX = lerp(b.shearX, b.data.shearX ?? 0); b.shearY = lerp(b.shearY, b.data.shearY ?? 0); }
        break;
      }
      case 'slot': {
        const sl = skeleton.findSlot(name);
        if (!sl) break;
        if (prop === 'color') sl.color = lerpColor(sl.color, parseColor(sl.data.color), mix);
        else if (prop === 'dark' && sl.darkColor) sl.darkColor = lerpColor(sl.darkColor, { ...parseColor(sl.data.darkColor ?? '#000000'), a: 1 }, mix);
        break;
      }
      case 'deform': {
        const sl = skeleton.findSlot(name);
        if (sl?.deform && sl.attachment === prop) sl.deform = sl.deform.map((v) => v * (1 - mix));
        break;
      }
      case 'ik': {
        const c = skeleton.findIk(name);
        if (c) c.mix = lerp(c.mix, c.data.mix);
        break;
      }
      case 'transform': {
        const c = skeleton.findTransform(name);
        if (c) { c.rotateMix = lerp(c.rotateMix, c.data.rotateMix); c.translateMix = lerp(c.translateMix, c.data.translateMix); c.scaleMix = lerp(c.scaleMix, c.data.scaleMix); }
        break;
      }
      case 'path': {
        const c = skeleton.findPath(name);
        if (c) { c.position = lerp(c.position, c.data.position); c.spacing = lerp(c.spacing, c.data.spacing); c.rotateMix = lerp(c.rotateMix, c.data.rotateMix); c.translateMix = lerp(c.translateMix, c.data.translateMix); }
        break;
      }
      case 'slider': {
        const c = skeleton.findSlider(name);
        if (c) { c.value = lerp(c.value, c.data.value); c.mix = lerp(c.mix, c.data.mix); }
        break;
      }
      case 'physics': {
        const c = skeleton.findPhysics(name);
        if (c) c.mix = lerp(c.mix, c.data.mix);
        break;
      }
      case 'distance': {
        const c = skeleton.findDistance(name);
        if (c) c.mix = lerp(c.mix, c.data.mix);
        break;
      }
    }
  }
}
