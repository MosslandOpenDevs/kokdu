// ---------------------------------------------------------------------------
// Reactions: emotion / moment → state-machine triggers + params + physics agitation + speed.
// `presetReactions` derives a sensible set from what the document's state machines can already do; the runtime's
// `player.react(name)` performs them (see src/runtime/playback.ts). Pure TS, no DOM.
// ---------------------------------------------------------------------------
import type { ReactionData, SkeletonData, StateMachineData, StateMachineLayerData } from '../types';

/** Every trigger name any machine (base or layer) listens to. */
export function collectTriggers(d: SkeletonData, machine?: string): Set<string> {
  const out = new Set<string>();
  const walk = (m: StateMachineData | StateMachineLayerData) => {
    for (const t of m.transitions) if (t.on) out.add(t.on);
  };
  for (const [name, m] of Object.entries(d.stateMachines ?? {})) {
    if (machine && name !== machine) continue;
    walk(m);
    for (const l of Object.values(m.layers ?? {})) walk(l);
  }
  return out;
}

/** Emotion → what the character does. Triggers are included only when some machine listens to them. */
export const REACTION_PRESETS: Record<string, { fire: string[]; physics?: number; speed?: number; seconds?: number; note: string }> = {
  happy: { fire: ['cheer', 'talk'], physics: 1.4, seconds: 2.5, note: 'cheer clip, lively physics, mouth moves' },
  excited: { fire: ['celebrate', 'talk'], physics: 1.9, speed: 1.15, seconds: 3.5, note: 'celebrate, agitated physics, faster' },
  sad: { fire: ['slump', 'quiet'], physics: 0.55, speed: 0.85, seconds: 3, note: 'slump clip, limp physics, slower' },
  tense: { fire: ['flinch', 'quiet'], physics: 1.7, seconds: 1.2, note: 'brief flinch, mouth closed' },
  surprised: { fire: ['flinch', 'talk'], physics: 1.5, speed: 1.1, seconds: 1, note: 'quick jolt, open mouth' },
  talk: { fire: ['talk'], note: 'face layer talks until "quiet"' },
  quiet: { fire: ['quiet'], note: 'stop talking' },
  calm: { fire: [], physics: 1, speed: 1, note: 'back to normal' },
};

export interface ReactionPresetResult { added: string[]; skipped: Array<{ name: string; reason: string }>; triggers: string[] }

/** Build `d.reactions` from the presets and the triggers the machines actually have. Existing reactions are kept unless overwrite. */
export function presetReactions(d: SkeletonData, o: { overwrite?: boolean; only?: string[] } = {}): ReactionPresetResult {
  const triggers = collectTriggers(d);
  const result: ReactionPresetResult = { added: [], skipped: [], triggers: [...triggers].sort() };
  for (const [name, preset] of Object.entries(REACTION_PRESETS)) {
    if (o.only && !o.only.includes(name)) continue;
    if (d.reactions?.[name] && !o.overwrite) { result.skipped.push({ name, reason: 'exists' }); continue; }
    // the first trigger is the reaction's main clip; the rest (talk/quiet) are optional extras
    const fire = preset.fire.filter((t) => triggers.has(t));
    if (preset.fire.length && !triggers.has(preset.fire[0])) { result.skipped.push({ name, reason: `no machine listens to "${preset.fire[0]}"` }); continue; }
    const r: ReactionData = {};
    if (fire.length) r.fire = fire;
    if (preset.physics !== undefined) r.physics = preset.physics;
    if (preset.speed !== undefined) r.speed = preset.speed;
    if (preset.seconds !== undefined) r.seconds = preset.seconds;
    (d.reactions ??= {})[name] = r;
    result.added.push(name);
  }
  return result;
}

/** Minimal surface of a running state machine the reaction needs (runtime StateMachine satisfies it). */
export interface ReactionTarget { fire(trigger: string): string | null; set(param: string, value: number | string | boolean): string | null }

/** Fire the reaction's triggers / set its params on the machines. Returns which machines changed state. */
export function applyReaction(reaction: ReactionData, machines: Iterable<[string, ReactionTarget]>): string[] {
  const changed = new Set<string>();
  for (const [name, sm] of machines) {
    if (reaction.machine && reaction.machine !== name) continue;
    for (const t of reaction.fire ?? []) if (sm.fire(t)) changed.add(name);
    for (const [k, v] of Object.entries(reaction.set ?? {})) if (sm.set(k, v)) changed.add(name);
  }
  return [...changed];
}

/** Checks the named reactions against the document. */
export function validateReactions(d: SkeletonData, err: (m: string) => void, warn: (m: string) => void): void {
  if (!d.reactions) return;
  const triggers = collectTriggers(d);
  for (const [name, r] of Object.entries(d.reactions)) {
    if (!name) err('reaction with an empty name');
    if (r.machine && !d.stateMachines?.[r.machine]) err(`reaction "${name}": unknown state machine "${r.machine}"`);
    if (r.physics !== undefined && !(r.physics >= 0 && r.physics <= 10)) err(`reaction "${name}": physics must be 0..10`);
    if (r.speed !== undefined && !(r.speed > 0 && r.speed <= 10)) err(`reaction "${name}": speed must be above 0 and at most 10`);
    if (r.seconds !== undefined && !(r.seconds >= 0)) err(`reaction "${name}": seconds must be >= 0`);
    const scope = r.machine ? collectTriggers(d, r.machine) : triggers;
    for (const t of r.fire ?? []) if (!scope.has(t)) warn(`reaction "${name}": no state machine listens to trigger "${t}"`);
    if (!r.fire?.length && !r.set && r.physics === undefined && r.speed === undefined) warn(`reaction "${name}" does nothing`);
  }
}
