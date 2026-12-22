// ---------------------------------------------------------------------------
// Referential-integrity checks for a SkeletonData document.
// ---------------------------------------------------------------------------
import type { Attachment, SkeletonData, SkinData, StateData, TransitionData } from './types';
import { validateParts } from './character/parts';
import { validateReactions } from './character/reactions';

export interface Problem {
  level: 'error' | 'warning';
  message: string;
  /** Where to look: kind + name, so a tool can point at it. */
  target?: { type: 'bone' | 'slot' | 'ik' | 'transform' | 'path' | 'physics' | 'distance' | 'slider' | 'animation' | 'image' | 'skin' | 'event' | 'part'; name: string };
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  problems: Problem[];
}

const COLOR_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

function validCurve(c: unknown): boolean {
  if (c === 'linear' || c === 'stepped' || c === 'elastic') return true;
  if (Array.isArray(c)) return c.length === 4 && c.every((v) => typeof v === 'number');
  return !!c && typeof c === 'object' && (c as { type?: unknown }).type === 'elastic';
}

export function validateSkeleton(d: SkeletonData): ValidationResult {
  const problems: Problem[] = [];
  const err = (message: string, target?: Problem['target']) => problems.push({ level: 'error', message, target });
  const warn = (message: string, target?: Problem['target']) => problems.push({ level: 'warning', message, target });

  // --- bones ---------------------------------------------------------------
  const boneNames = new Set<string>();
  for (const b of d.bones) {
    if (boneNames.has(b.name)) err(`duplicate bone name "${b.name}"`, { type: 'bone', name: b.name });
    boneNames.add(b.name);
  }
  const roots = d.bones.filter((b) => !b.parent);
  if (d.bones.length === 0) err('no bones');
  if (roots.length === 0 && d.bones.length) err('no root bone (parent: null)');
  if (roots.length > 1) warn(`multiple root bones: ${roots.map((b) => b.name).join(', ')}`);
  for (const b of d.bones) {
    if (b.parent && !boneNames.has(b.parent)) err(`bone "${b.name}" has unknown parent "${b.parent}"`, { type: 'bone', name: b.name });
    let cur: typeof b | undefined = b;
    let steps = 0;
    while (cur?.parent && steps++ <= d.bones.length) cur = d.bones.find((x) => x.name === cur!.parent);
    if (steps > d.bones.length) err(`bone parent cycle through "${b.name}"`, { type: 'bone', name: b.name });
    if (b.color && !COLOR_RE.test(b.color)) warn(`bone "${b.name}": bad color "${b.color}"`, { type: 'bone', name: b.name });
  }

  // --- slots ---------------------------------------------------------------
  const slotNames = new Set<string>();
  for (const s of d.slots) {
    if (slotNames.has(s.name)) err(`duplicate slot name "${s.name}"`, { type: 'slot', name: s.name });
    slotNames.add(s.name);
    if (!boneNames.has(s.bone)) err(`slot "${s.name}" references unknown bone "${s.bone}"`, { type: 'slot', name: s.name });
    if (s.color && !COLOR_RE.test(s.color)) err(`slot "${s.name}": bad color "${s.color}"`, { type: 'slot', name: s.name });
    if (s.darkColor && !COLOR_RE.test(s.darkColor)) err(`slot "${s.name}": bad darkColor "${s.darkColor}"`, { type: 'slot', name: s.name });
  }

  // --- attachments ---------------------------------------------------------
  const attachmentExists = (slot: string, name: string) => !!(d.attachments[slot]?.[name] || Object.values(d.skins).some((sk) => sk[slot]?.[name]));
  const findAtt = (slot: string, name: string): Attachment | undefined => d.attachments[slot]?.[name] ?? Object.values(d.skins).map((sk) => sk[slot]?.[name]).find(Boolean);
  const checkSkin = (skin: SkinData, label: string) => {
    for (const [slot, atts] of Object.entries(skin)) {
      if (!slotNames.has(slot)) err(`${label}: attachments for unknown slot "${slot}"`, { type: 'slot', name: slot });
      for (const [name, a] of Object.entries(atts)) {
        const id = `${label} ${slot}/${name}`;
        const t = { type: 'slot' as const, name: slot };
        if (a.type === 'region' || a.type === 'mesh') {
          if (!d.images[a.image]) err(`${id}: unknown image "${a.image}"`, t);
          if (a.sequence) {
            if (a.sequence.images.length === 0) warn(`${id}: empty sequence`, t);
            for (const img of a.sequence.images) if (!d.images[img]) err(`${id}: sequence references unknown image "${img}"`, t);
            if (a.sequence.setupIndex < 0 || a.sequence.setupIndex >= Math.max(1, a.sequence.images.length)) warn(`${id}: sequence setupIndex out of range`, t);
          }
        }
        if (a.type === 'region' && !(a.width > 0 && a.height > 0)) err(`${id}: width/height must be > 0`, t);
        if (a.type === 'mesh') {
          const n = a.vertices.length / 2;
          if (a.vertices.length % 2) err(`${id}: odd vertices length`, t);
          if (a.uvs.length !== a.vertices.length) err(`${id}: uvs length ${a.uvs.length} != vertices length ${a.vertices.length}`, t);
          if (a.triangles.length % 3) err(`${id}: triangles length not a multiple of 3`, t);
          if (a.triangles.some((i) => i < 0 || i >= n)) err(`${id}: triangle index out of range`, t);
          if (a.hull > n) err(`${id}: hull ${a.hull} > vertex count ${n}`, t);
          if (a.edges && (a.edges.length % 2 || a.edges.some((i) => i < 0 || i >= n))) err(`${id}: bad forced edges (index pairs within the vertex count)`, t);
          if (a.weights && a.weights.length !== n) err(`${id}: weights length must equal vertex count`, t);
          for (const vw of a.weights ?? []) for (const w of vw) if (!boneNames.has(w.bone)) err(`${id}: weight references unknown bone "${w.bone}"`, t);
          if (a.linkedTo && !d.attachments[slot]?.[a.linkedTo]) warn(`${id}: linkedTo "${a.linkedTo}" not found in the default skin`, t);
        }
        if (a.type === 'clipping' && a.endSlot && !slotNames.has(a.endSlot)) err(`${id}: unknown endSlot "${a.endSlot}"`, t);
        if (a.type !== 'region' && a.type !== 'point' && a.vertices.length < 6) warn(`${id}: fewer than 3 vertices`, t);
      }
    }
  };
  checkSkin(d.attachments, 'attachments');
  for (const [n, sk] of Object.entries(d.skins)) checkSkin(sk, `skin "${n}"`);
  for (const s of d.slots) if (s.attachment && !attachmentExists(s.name, s.attachment)) err(`slot "${s.name}" setup attachment "${s.attachment}" does not exist`, { type: 'slot', name: s.name });
  for (const [n, img] of Object.entries(d.images)) {
    if (!(img.width > 0 && img.height > 0)) err(`image "${n}": width/height must be > 0`, { type: 'image', name: n });
    if (!img.src) err(`image "${n}": missing src`, { type: 'image', name: n });
  }

  // --- parts (semantic layer) ---------------------------------------------
  validateParts(d, (m) => err(m, m.match(/part "([^"]+)"/) ? { type: 'part', name: m.match(/part "([^"]+)"/)![1] } : undefined), (m) => warn(m));
  validateReactions(d, (m) => err(m), (m) => warn(m));

  // --- constraints ---------------------------------------------------------
  for (const c of d.ik) {
    const t = { type: 'ik' as const, name: c.name };
    if (c.bones.length < 1 || c.bones.length > 2) err(`ik "${c.name}": needs 1 or 2 bones`, t);
    for (const b of c.bones) if (!boneNames.has(b)) err(`ik "${c.name}": unknown bone "${b}"`, t);
    if (!boneNames.has(c.target)) err(`ik "${c.name}": unknown target "${c.target}"`, t);
    if (c.bones.length === 2) {
      const child = d.bones.find((b) => b.name === c.bones[1]);
      if (child && child.parent !== c.bones[0]) err(`ik "${c.name}": "${c.bones[1]}" must be a direct child of "${c.bones[0]}"`, t);
    }
  }
  for (const c of d.transform) {
    const t = { type: 'transform' as const, name: c.name };
    for (const b of c.bones) if (!boneNames.has(b)) err(`transform "${c.name}": unknown bone "${b}"`, t);
    if (!boneNames.has(c.target)) err(`transform "${c.name}": unknown target "${c.target}"`, t);
    if (c.bones.includes(c.target)) warn(`transform "${c.name}": target is one of its own bones`, t);
    for (const [k, r] of Object.entries(c.limits ?? {})) if (r && !(r.length === 2 && r[0] <= r[1])) err(`transform "${c.name}": limits.${k} must be [min, max] with min <= max`, t);
  }
  for (const c of d.distance ?? []) {
    const t = { type: 'distance' as const, name: c.name };
    if (!boneNames.has(c.bone)) err(`distance "${c.name}": unknown bone "${c.bone}"`, t);
    if (!boneNames.has(c.target)) err(`distance "${c.name}": unknown target "${c.target}"`, t);
    if (c.bone === c.target) err(`distance "${c.name}": bone and target are the same`, t);
    if (!(c.distance >= 0)) err(`distance "${c.name}": distance must be >= 0`, t);
    if (!['closer', 'further', 'exact'].includes(c.mode)) err(`distance "${c.name}": bad mode "${c.mode}"`, t);
  }
  for (const c of d.path) {
    const t = { type: 'path' as const, name: c.name };
    for (const b of c.bones) if (!boneNames.has(b)) err(`path "${c.name}": unknown bone "${b}"`, t);
    const slot = d.slots.find((s) => s.name === c.target);
    if (!slot) err(`path "${c.name}": unknown target slot "${c.target}"`, t);
    else {
      const att = slot.attachment ? findAtt(slot.name, slot.attachment) : undefined;
      if (!att || att.type !== 'path') warn(`path "${c.name}": target slot "${c.target}" has no path attachment active in setup`, t);
    }
  }
  for (const c of d.physics ?? []) {
    const t = { type: 'physics' as const, name: c.name };
    if (!boneNames.has(c.bone)) err(`physics "${c.name}": unknown bone "${c.bone}"`, t);
    if (c.x <= 0 && c.y <= 0 && c.rotate <= 0) warn(`physics "${c.name}": all property mixes are 0 (no effect)`, t);
    if (c.rotate > 0) {
      const b = d.bones.find((x) => x.name === c.bone);
      if (b && b.length <= 0) warn(`physics "${c.name}": bone "${c.bone}" has length 0; rotation physics needs a length`, t);
    }
  }
  for (const c of d.sliders ?? []) {
    const t = { type: 'slider' as const, name: c.name };
    if (!d.animations[c.animation]) err(`slider "${c.name}": unknown animation "${c.animation}"`, t);
    if (d.animations[c.animation]?.sliders?.[c.name]) warn(`slider "${c.name}": its own animation keys it (recursion is ignored at runtime)`, t);
  }
  // The same names are referenced by skin rigs and animation timelines.
  function indexNames(list: { name: string }[], kind: string) {
    const names = new Set<string>();
    for (const { name } of list) {
      if (names.has(name)) err(`duplicate ${kind} constraint name "${name}"`);
      names.add(name);
    }
    return names;
  }
  const constraintKinds = ['ik', 'transform', 'path', 'physics', 'distance'] as const;
  const names = {
    ik: indexNames(d.ik, 'ik'),
    transform: indexNames(d.transform, 'transform'),
    path: indexNames(d.path, 'path'),
    physics: indexNames(d.physics ?? [], 'physics'),
    distance: indexNames(d.distance ?? [], 'distance'),
    sliders: indexNames(d.sliders ?? [], 'slider'),
  };

  // --- state machines --------------------------------------------------------
  for (const [mn, machine] of Object.entries(d.stateMachines ?? {})) {
    const t = { type: 'animation' as const, name: mn };
    const layersToCheck: [string, { initial: string; states: Record<string, StateData>; transitions: TransitionData[] }][] = [[`state machine "${mn}"`, machine], ...Object.entries(machine.layers ?? {}).map(([ln, l]) => [`state machine "${mn}" layer "${ln}"`, l] as [string, typeof l])];
    for (const [L, m] of layersToCheck) {
    const stateNames = Object.keys(m.states ?? {});
    if (!stateNames.length) err(`${L}: no states`, t);
    if (!m.states?.[m.initial]) err(`${L}: initial state "${m.initial}" does not exist`, t);
    const params = machine.params;
    const checkActions = (acts: { start?: unknown[]; end?: unknown[] } | undefined, where: string) => {
      for (const a of [...(acts?.start ?? []), ...(acts?.end ?? [])] as { type: string; param?: string; name?: string }[]) {
        if (a.type === 'set' && params && a.param && !(a.param in params)) warn(`${L} ${where}: action sets param "${a.param}" that has no default in params`, t);
        if (a.type !== 'set' && a.type !== 'event') err(`${L} ${where}: unknown action type "${a.type}"`, t);
      }
    };
    for (const [sn, st] of Object.entries(m.states ?? {})) {
      if (!d.animations[st.animation]) err(`${L} state "${sn}": unknown animation "${st.animation}"`, t);
      if (st.skin && !d.skins[st.skin]) err(`${L} state "${sn}": unknown skin "${st.skin}"`, t);
      if (st.blend) {
        if (st.blend.animations.length < 2) warn(`${L} state "${sn}": blend needs at least two animations`, t);
        for (const b of st.blend.animations) if (!d.animations[b.animation]) err(`${L} state "${sn}": blend uses unknown animation "${b.animation}"`, t);
        if (params && !(st.blend.param in params)) warn(`${L} state "${sn}": blend param "${st.blend.param}" has no default in params`, t);
      }
      checkActions(st.actions, `state "${sn}"`);
    }
    for (const tr of m.transitions ?? []) {
      const conds = [...(tr.condition ? [tr.condition] : []), ...(tr.conditions ?? [])];
      if (tr.from !== '*' && !m.states?.[tr.from]) err(`${L}: transition from unknown state "${tr.from}"`, t);
      if (!m.states?.[tr.to]) err(`${L}: transition to unknown state "${tr.to}"`, t);
      if (!tr.on && !tr.when && tr.exitTime === undefined && conds.length === 0) warn(`${L}: transition ${tr.from}→${tr.to} has no trigger, completion, exit time or condition (never fires)`, t);
      if (tr.exitTime !== undefined && !(tr.exitTime >= 0 && tr.exitTime <= 1)) err(`${L}: transition ${tr.from}→${tr.to} exitTime ${tr.exitTime} must be within 0..1`, t);
      if (tr.weight !== undefined && !(tr.weight >= 0)) err(`${L}: transition ${tr.from}→${tr.to} weight must be >= 0`, t);
      if (tr.mixCurve !== undefined && !validCurve(tr.mixCurve)) err(`${L}: transition ${tr.from}→${tr.to} bad mixCurve`, t);
      for (const c of conds) if (params && !(c.param in params)) warn(`${L}: condition uses param "${c.param}" that has no default in params`, t);
      checkActions(tr.actions, `transition ${tr.from}→${tr.to}`);
    }
    }
  }

  // --- skin rigs -----------------------------------------------------------
  for (const [skinName, rig] of Object.entries(d.skinRig ?? {})) {
    const t = { type: 'skin' as const, name: skinName };
    if (!d.skins[skinName]) warn(`skinRig for unknown skin "${skinName}"`, t);
    for (const b of rig.bones ?? []) if (!boneNames.has(b)) warn(`skinRig "${skinName}": unknown bone "${b}" (ignored)`, t);
    for (const kind of constraintKinds) {
      for (const name of rig[kind] ?? []) {
        if (!names[kind].has(name)) warn(`skinRig "${skinName}": unknown ${kind} constraint "${name}" (ignored)`, t);
      }
    }
  }

  // --- animations ----------------------------------------------------------
  const timeCheck = (keys: { time: number; curve?: unknown }[] | undefined, label: string, duration: number, t: Problem['target']) => {
    for (const k of keys ?? []) {
      if (!(k.time >= 0)) err(`${label}: key time ${k.time} < 0`, t);
      if (k.time > duration + 1e-6) warn(`${label}: key at ${k.time}s is after duration ${duration}s`, t);
      if ('curve' in k && k.curve !== undefined && !validCurve(k.curve)) err(`${label}: bad curve ${JSON.stringify(k.curve)}`, t);
    }
  };
  for (const [an, a] of Object.entries(d.animations)) {
    const L = `animation "${an}"`;
    const t = { type: 'animation' as const, name: an };
    if (!(a.duration > 0)) err(`${L}: duration must be > 0`, t);
    for (const [bn, tl] of Object.entries(a.bones)) {
      if (!boneNames.has(bn)) err(`${L}: timeline for unknown bone "${bn}"`, t);
      for (const [prop, keys] of Object.entries(tl)) timeCheck(keys, `${L} bone ${bn}.${prop}`, a.duration, t);
    }
    for (const [sn, tl] of Object.entries(a.slots)) {
      if (!slotNames.has(sn)) err(`${L}: timeline for unknown slot "${sn}"`, t);
      for (const prop of ['attachment', 'color', 'dark', 'sequence'] as const) {
        timeCheck(tl[prop], `${L} slot ${sn}.${prop}`, a.duration, t);
      }
      const label = `${L} slot ${sn}`;
      for (const { name } of tl.attachment ?? []) {
        if (name && !attachmentExists(sn, name)) err(`${label}: attachment key "${name}" does not exist`, t);
      }
      for (const { color } of tl.color ?? []) {
        if (!COLOR_RE.test(color)) err(`${label}: bad color "${color}"`, t);
      }
      for (const { color } of tl.dark ?? []) {
        if (!COLOR_RE.test(color)) err(`${label}: bad dark color "${color}"`, t);
      }
      for (const { delay } of tl.sequence ?? []) {
        if (delay < 0) err(`${label}: sequence key delay < 0`, t);
      }
      if (tl.sequence?.length) {
        const slot = d.slots.find((s) => s.name === sn);
        const att = slot?.attachment ? findAtt(sn, slot.attachment) : undefined;
        const hasSequence = (item?: Attachment) => (item?.type === 'region' || item?.type === 'mesh') && item.sequence;
        if (!Object.values(d.attachments[sn] ?? {}).some(hasSequence) && !hasSequence(att)) {
          warn(`${label}: sequence keys but no attachment with a sequence`, t);
        }
      }
      for (const [attName, keys] of Object.entries(tl.deform ?? {})) {
        const deformLabel = `${label} deform ${attName}`;
        timeCheck(keys, deformLabel, a.duration, t);
        const att = findAtt(sn, attName);
        if (!att) {
          err(`${label}: deform for unknown attachment "${attName}"`, t);
          continue;
        }
        if (att.type === 'region' || att.type === 'point') {
          err(`${label}: deform on ${att.type} attachment "${attName}"`, t);
          continue;
        }
        for (const { offsets } of keys) {
          if (offsets.length && offsets.length !== att.vertices.length) {
            err(`${deformLabel}: offsets length ${offsets.length} != ${att.vertices.length}`, t);
          }
        }
      }
    }
    for (const kind of constraintKinds) {
      if (kind === 'path') {
        for (const [name, timeline] of Object.entries(a.path ?? {})) {
          if (!names.path.has(name)) err(`${L}: path timeline for unknown constraint "${name}"`, t);
          for (const prop of ['position', 'spacing', 'mix'] as const) {
            timeCheck(timeline[prop], `${L} path ${name}.${prop}`, a.duration, t);
          }
        }
        continue;
      }
      for (const [name, keys] of Object.entries(a[kind] ?? {})) {
        if (!names[kind].has(name)) err(`${L}: ${kind} timeline for unknown constraint "${name}"`, t);
        timeCheck(keys, `${L} ${kind} ${name}`, a.duration, t);
      }
    }
    for (const [name, keys] of Object.entries(a.sliders ?? {})) {
      if (!names.sliders.has(name)) err(`${L}: slider timeline for unknown slider "${name}"`, t);
      timeCheck(keys, `${L} slider ${name}`, a.duration, t);
    }
    timeCheck(a.drawOrder, `${L} drawOrder`, a.duration, t);
    for (const k of a.drawOrder ?? []) {
      if (k.order && (k.order.length !== d.slots.length || k.order.some((s) => !slotNames.has(s)) || new Set(k.order).size !== k.order.length)) err(`${L} drawOrder at ${k.time}s must list every slot exactly once`, t);
    }
    timeCheck(a.events, `${L} events`, a.duration, t);
    for (const k of a.events ?? []) if (!d.events[k.name]) warn(`${L}: event "${k.name}" at ${k.time}s has no definition in events{} (still fires)`, t);
  }

  const errors = problems.filter((p) => p.level === 'error').map((p) => p.message);
  const warnings = problems.filter((p) => p.level === 'warning').map((p) => p.message);
  return { ok: errors.length === 0, errors, warnings, problems };
}
