// ---------------------------------------------------------------------------
// Lip-sync: an audio loudness envelope → mouth animation. Pure TS: the caller decodes the audio
// (a WAV reader in Node, WebAudio in a browser) and hands over mono samples. The mouth is either a
// slot with *_open / *_half / *_closed attachment variants (stepped swaps) or a part on its own control bone (squash).
// ---------------------------------------------------------------------------
import type { AnimationData, SkeletonData } from '../types';
import { partLeaves } from './parts';
import { simplifyCurve } from '../physics';
import { Skeleton } from '../skeleton';
import { localizeScaleKeys } from './axes';

export interface EnvelopeOptions {
  /** Envelope frames per second (default 15). */
  fps?: number;
  /** Below this fraction of the peak the mouth is closed (noise gate, default 0.08). */
  gate?: number;
  /** Release smoothing 0..1 — how slowly the envelope falls (default 0.5; rises are immediate). */
  release?: number;
}

/** RMS loudness per frame, normalised so the loudest frame is 1 (silence → all zeros). */
export function envelope(samples: ArrayLike<number>, sampleRate: number, o: EnvelopeOptions = {}): number[] {
  const fps = o.fps ?? 15;
  const samplesPerFrame = Math.max(1, Math.round(sampleRate / fps));
  const frames = Math.ceil(samples.length / samplesPerFrame);
  const rms: number[] = new Array(frames).fill(0);
  for (let f = 0; f < frames; f++) {
    let acc = 0, n = 0;
    for (let i = f * samplesPerFrame; i < Math.min(samples.length, (f + 1) * samplesPerFrame); i++) { acc += samples[i] * samples[i]; n++; }
    rms[f] = n ? Math.sqrt(acc / n) : 0;
  }
  const peak = Math.max(...rms, 0);
  if (peak <= 0) return rms;
  const gate = o.gate ?? 0.08, release = Math.min(0.95, Math.max(0, o.release ?? 0.5));
  let prev = 0;
  return rms.map((v) => {
    let e = v / peak;
    if (e < gate) e = 0;
    e = e > prev ? e : prev * release + e * (1 - release); // immediate rise, gradual fall
    prev = e;
    return Math.round(Math.min(1, e) * 1000) / 1000;
  });
}

export interface LipSyncOptions {
  /** Animation name (default "talk_audio"). */
  name?: string;
  /** Mouth slot (default: the part with role "mouth", else a slot whose name contains "mouth"). */
  mouth?: string;
  /** Audio file (relative to the JSON) fired as a "voice" event at time 0 so the Player plays it with the clip. */
  audio?: string;
  overwrite?: boolean;
  /** Envelope above this → open (default 0.5); above `half` → half-open variant when one exists (default 0.2). */
  open?: number;
  half?: number;
  /** Envelope above this → *_wide variant when one exists (default 0.8). */
  wide?: number;
  /** Bone method: max squash of the mouth control bone, 0..1 (default 0.6). */
  squash?: number;
  /** Bone method: curve simplification tolerance (scale units, default 0.03). */
  tolerance?: number;
}

export interface LipSyncResult { animation: string; method: 'attachment' | 'bone'; mouth: string; duration: number; keys: number; event: boolean }

const variantOf = (names: string[], re: RegExp) => names.find((n) => re.test(n));

/** Build the mouth animation for an envelope sampled at `fps`. Throws when the rig has no usable mouth. */
export function lipSyncAnimation(d: SkeletonData, env: number[], fps: number, o: LipSyncOptions = {}): LipSyncResult {
  const name = o.name ?? 'talk_audio';
  if (d.animations[name] && !o.overwrite) throw new Error(`animation "${name}" exists (pass overwrite:true)`);
  const leaves = partLeaves(d.parts);
  const mouthSlot = o.mouth ?? leaves.find((p) => p.role === 'mouth' && p.slot)?.slot ?? d.slots.find((s) => /mouth|lips/i.test(s.name))?.name;
  if (!mouthSlot) throw new Error('no mouth: give the mouth part role "mouth" or pass mouth:<slot>');
  const sl = d.slots.find((s) => s.name === mouthSlot);
  if (!sl) throw new Error(`unknown slot "${mouthSlot}"`);
  const duration = Math.max(1 / fps, env.length / fps);
  const anim: AnimationData = { duration: Math.round(duration * 1000) / 1000, bones: {}, slots: {} };
  const atts = Object.keys(d.attachments[mouthSlot] ?? {});
  const open = variantOf(atts, /open/i), closed = variantOf(atts, /closed|shut/i) ?? sl.attachment ?? undefined, half = variantOf(atts, /half|mid|small/i), wide = variantOf(atts, /wide/i);
  const t = (i: number) => Math.round((i / fps) * 1000) / 1000;
  let method: LipSyncResult['method'];
  let keys = 0;
  if (open && closed) {
    method = 'attachment';
    const list: { time: number; name: string }[] = [];
    let last: string | null = null;
    env.forEach((e, i) => {
      const pick = wide && e >= (o.wide ?? 0.8) ? wide : e >= (o.open ?? 0.5) ? open : half && e >= (o.half ?? 0.2) ? half : closed;
      if (pick !== last) { list.push({ time: t(i), name: pick }); last = pick; }
    });
    if (last !== closed) list.push({ time: anim.duration, name: closed });
    anim.slots[mouthSlot] = { attachment: list };
    keys = list.length;
  } else {
    const bone = d.bones.find((b) => b.name === sl.bone);
    const dedicated = bone?.parent && d.slots.filter((s) => s.bone === sl.bone).length === 1;
    if (!dedicated) throw new Error(`mouth slot "${mouthSlot}" has no *_open/*_closed attachments and no control bone of its own`);
    method = 'bone';
    const squash = o.squash ?? 0.6;
    const pts: [number, number][] = env.map((e, i) => [t(i), 1 - squash * e]);
    pts.push([anim.duration, 1]);
    const simple = simplifyCurve(pts, o.tolerance ?? 0.03);
    anim.bones[sl.bone] = { scale: simple.map(([time, y]) => ({ time, x: Math.round((1 + (1 - y) * 0.15) * 1000) / 1000, y: Math.round(y * 1000) / 1000, curve: 'linear' as const })) };
    const skel = new Skeleton(d); skel.updateWorldTransform('none');
    localizeScaleKeys(skel, anim.bones); // screen-space squash → the mouth bone's real vertical axis
    keys = simple.length;
  }
  if (o.audio) {
    anim.events = [{ time: 0, name: 'voice', audio: o.audio }];
    d.events.voice ??= {};
  }
  d.animations[name] = anim;
  return { animation: name, method, mouth: mouthSlot, duration: anim.duration, keys, event: !!o.audio };
}

// ---------------------------------------------------------------------------
// Viseme cues (Rhubarb Lip Sync and compatible tools): exact mouth shapes per time span instead of a loudness envelope.
// Shapes: A closed (M B P) · B slightly open, teeth (K S T …) · C open (EH AE) · D wide open (AA) · E rounded (AO ER)
// · F puckered (UW OW W) · G F/V · H L · X rest. Attachments are matched by suffix (mouth_A … mouth_X), by phonetic
// name (mouth_mbp, mouth_ee, mouth_ah, mouth_aa, mouth_oh, mouth_oo, mouth_fv, mouth_l) and finally by openness
// (closed / half / open / wide).
// ---------------------------------------------------------------------------
export interface MouthCue { start: number; end: number; value: string }

/** Parse Rhubarb's JSON (`{ mouthCues: [...] }`) or TSV (`<start><tab><shape>` per line) output. */
export function parseMouthCues(text: string): MouthCue[] {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const json = JSON.parse(trimmed);
    const list = Array.isArray(json) ? json : json.mouthCues;
    if (!Array.isArray(list)) throw new Error('cue JSON needs a mouthCues array');
    return list.map((c: { start: number; end: number; value: string }) => ({ start: +c.start, end: +c.end, value: String(c.value).toUpperCase() }));
  }
  const rows = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [t, v] = l.split(/[\t ]+/); return { start: +t, value: (v ?? 'X').toUpperCase() }; });
  return rows.map((r, i) => ({ start: r.start, end: rows[i + 1]?.start ?? r.start + 0.1, value: r.value }));
}

/** Openness 0..1 per Rhubarb shape (drives the bone method and the openness fallback). */
export const VISEME_OPENNESS: Record<string, number> = { A: 0, B: 0.3, C: 0.7, D: 1, E: 0.5, F: 0.4, G: 0.25, H: 0.4, X: 0 };
// exact names first (letter or phonetic), the openness words (closed/half/open/wide) only as the fallback below
const VISEME_NAMES: Record<string, RegExp> = { A: /(^|_)(a|mbp)$/i, B: /(^|_)(b|ee|teeth)$/i, C: /(^|_)(c|ah|eh)$/i, D: /(^|_)(d|aa)$/i, E: /(^|_)(e|oh|ao)$/i, F: /(^|_)(f|oo|uw|w)$/i, G: /(^|_)(g|fv)$/i, H: /(^|_)(h|l)$/i, X: /(^|_)(x|rest)$/i };

/** The attachment that best shows a viseme; null when the slot has nothing usable. */
export function visemeAttachment(atts: string[], shape: string, setup?: string | null): string | null {
  const exact = VISEME_NAMES[shape] && atts.find((n) => VISEME_NAMES[shape].test(n));
  if (exact) return exact;
  const closed = variantOf(atts, /closed|shut/i) ?? setup ?? null, half = variantOf(atts, /half|mid|small/i), open = variantOf(atts, /open/i), wide = variantOf(atts, /wide/i);
  const level = VISEME_OPENNESS[shape] ?? 0.5;
  if (level >= 0.9) return wide ?? open ?? closed;
  if (level >= 0.6) return open ?? wide ?? closed;
  if (level > 0) return half ?? (level >= 0.45 ? open : closed) ?? closed;
  return closed;
}

/** Mouth animation from viseme cues: attachment swaps when the slot has variants, otherwise an openness curve on the control bone. */
export function lipSyncFromCues(d: SkeletonData, cues: MouthCue[], o: LipSyncOptions & { fps?: number } = {}): LipSyncResult & { shapes: Record<string, string | null> } {
  if (!cues.length) throw new Error('no cues');
  const name = o.name ?? 'talk_audio';
  if (d.animations[name] && !o.overwrite) throw new Error(`animation "${name}" exists (pass overwrite:true)`);
  const leaves = partLeaves(d.parts);
  const mouthSlot = o.mouth ?? leaves.find((p) => p.role === 'mouth' && p.slot)?.slot ?? d.slots.find((s) => /mouth|lips/i.test(s.name))?.name;
  if (!mouthSlot) throw new Error('no mouth: give the mouth part role "mouth" or pass mouth:<slot>');
  const sl = d.slots.find((s) => s.name === mouthSlot);
  if (!sl) throw new Error(`unknown slot "${mouthSlot}"`);
  const atts = Object.keys(d.attachments[mouthSlot] ?? {});
  const end = Math.max(...cues.map((c) => c.end));
  const shapes: Record<string, string | null> = {};
  for (const c of cues) shapes[c.value] ??= visemeAttachment(atts, c.value, sl.attachment);
  const distinct = new Set(Object.values(shapes).filter(Boolean));
  if (distinct.size >= 2) {
    const anim: AnimationData = { duration: Math.round(end * 1000) / 1000, bones: {}, slots: {} };
    const list: { time: number; name: string }[] = [];
    let last: string | null = null;
    for (const c of [...cues].sort((a, b) => a.start - b.start)) {
      const pick = shapes[c.value] ?? shapes.X ?? sl.attachment ?? null;
      if (pick && pick !== last) { list.push({ time: Math.round(c.start * 1000) / 1000, name: pick }); last = pick; }
    }
    const rest = visemeAttachment(atts, 'X', sl.attachment);
    if (rest && last !== rest) list.push({ time: anim.duration, name: rest });
    anim.slots[mouthSlot] = { attachment: list };
    if (o.audio) { anim.events = [{ time: 0, name: 'voice', audio: o.audio }]; d.events.voice ??= {}; }
    d.animations[name] = anim;
    return { animation: name, method: 'attachment', mouth: mouthSlot, duration: anim.duration, keys: list.length, event: !!o.audio, shapes };
  }
  // no variants: sample the cues into an openness envelope and squash the control bone
  const fps = o.fps ?? 30;
  const env: number[] = [];
  for (let i = 0; i * (1 / fps) < end; i++) {
    const t = i / fps;
    const c = cues.find((q) => t >= q.start && t < q.end);
    env.push(c ? VISEME_OPENNESS[c.value] ?? 0.5 : 0);
  }
  return { ...lipSyncAnimation(d, env, fps, { ...o, mouth: mouthSlot }), shapes };
}
