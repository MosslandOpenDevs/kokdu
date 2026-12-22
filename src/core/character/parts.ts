// ---------------------------------------------------------------------------
// Part model: the semantic layer above slots/bones. A Part says what a drawn piece IS (role, side, group),
// where it came from (provenance) and how much of it was covered in the illustration (hidden pixels).
// Rendering and animation keep using slots and bones; parts only reference them. Pure TS, no DOM.
// ---------------------------------------------------------------------------
import type { PartItem, PartProvenance, PartRole, PartTree, SkeletonData } from '../types';

/** Normalize a layer tag / part name (layer tags, part names, humanoid bone names) to a role + side. */
export function roleOf(rawName: string): { role: PartRole; side?: 'l' | 'r'; base: string } {
  const n = String(rawName).toLowerCase().replace(/\s+/g, '_');
  let side: 'l' | 'r' | undefined;
  let base = n;
  const m = n.match(/^(.*?)[-_](left|right|l|r)(?:[-_](open|closed|base))?$/);
  if (m) {
    base = m[1] + (m[3] ? `_${m[3]}` : '');
    side = m[2].startsWith('l') ? 'l' : 'r';
  }
  const b = base.replace(/^face_/, '');
  const table: Array<[RegExp, PartRole]> = [
    [/^(head_base|head|face|skin_head)$/, 'head'],
    [/^(eye|eyes|eyel|eyer|eyewhite|irides|iris|eyelash|eye_open|eye_closed)$/, 'eye'],
    [/^(eyebrow|brow)$/, 'eyebrow'],
    [/^(mouth|mouth_open|mouth_closed|teeth|tongue)$/, 'mouth'],
    [/^nose$/, 'nose'],
    [/^(ear|ears)$/, 'ear'],
    [/^(front_hair|hairf|hair_front|bangs)$/, 'hair_front'],
    [/^(back_hair|hairb|hair_back)$/, 'hair_back'],
    [/^(hair|hair_side|ponytail|tuft)$/, 'hair'],
    [/^(headwear|hat|helmet|eyewear|earwear)$/, 'headwear'],
    [/^(neck|neckwear|scarf|collar)$/, 'neck'],
    [/^(torso|topwear|body|chest|torso_clothing|shirt|jacket|skin)$/, 'torso'],
    [/^(arm_upper|upper_arm|shoulder|sleeve)$/, 'arm_upper'],
    [/^(arm_lower|lower_arm|forearm|bracer)$/, 'arm_lower'],
    [/^(hand|handwear|glove|paw|fist)$/, 'hand'],
    [/^(arm|whole_arm)$/, 'arm'],
    [/^(hips|bottomwear|pelvis|shorts|skirt|pants)$/, 'hips'],
    [/^(leg_upper|upper_leg|thigh)$/, 'leg_upper'],
    [/^(leg_lower|lower_leg|shin|calf)$/, 'leg_lower'],
    [/^(foot|feet|footwear|boot|shoe)$/, 'foot'],
    [/^(leg|legwear|whole_leg)$/, 'leg'],
    [/^tail$/, 'tail'],
    [/^(wings?|feather)$/, 'wing'],
    [/^(fin|flipper)$/, 'fin'],
    [/^(objects?|props?|handheld|held_object|book|umbrella|cup)$/, 'prop'],
    [/^(accessory|pouch|bag|backpack|belt|ribbon|bow)$/, 'accessory'],
    [/^residual(_\d+)?$/, 'residual'],
  ];
  for (const [re, role] of table) if (re.test(b)) return { role, side, base: b };
  return { role: 'unknown', side, base: b };
}

/** Which group a leaf role belongs to (`arm_l`, `leg_r`, `head`, …); null = top level. */
export function groupOf(role: PartRole, side?: 'l' | 'r'): { id: string; name: string; role: PartRole } | null {
  const s = side ? `_${side}` : '';
  const label = side === 'l' ? ' L' : side === 'r' ? ' R' : '';
  if (role === 'arm_upper' || role === 'arm_lower' || role === 'hand' || role === 'arm') return { id: `grp_arm${s}`, name: `Arm${label}`, role: 'arm' };
  if (role === 'leg_upper' || role === 'leg_lower' || role === 'foot' || role === 'leg') return { id: `grp_leg${s}`, name: `Leg${label}`, role: 'leg' };
  if (role === 'head' || role === 'eye' || role === 'eyebrow' || role === 'mouth' || role === 'nose' || role === 'ear' || role === 'hair_front' || role === 'hair_back' || role === 'hair' || role === 'headwear') return { id: 'grp_head', name: 'Head', role: 'head' };
  if (role === 'torso' || role === 'neck' || role === 'hips') return { id: 'grp_body', name: 'Body', role: 'torso' };
  return null;
}

export interface PartLeafInput {
  id: string;
  name?: string;
  /** Raw tag/name to derive role + side from when `role` is not given. */
  tag?: string;
  role?: PartRole;
  side?: 'l' | 'r';
  slot?: string;
  bone?: string;
  bounds?: PartItem['bounds'];
  provenance?: PartProvenance;
  hidden?: PartItem['hidden'];
  /** Explicit parent id (overrides automatic grouping). */
  parent?: string | null;
}

export interface BuildPartTreeOptions {
  source?: PartTree['source'];
  /** Create group parts (Arm L, Head, …) when at least this many leaves share a group (default 2). */
  groupMin?: number;
}

/** Build a PartTree from leaves, adding group parts for limbs/head/body when several leaves share one. */
export function buildPartTree(leaves: PartLeafInput[], o: BuildPartTreeOptions = {}): PartTree {
  const groupMin = o.groupMin ?? 2;
  const items: PartItem[] = [];
  const groups = new Map<string, { item: PartItem; members: string[] }>();
  const resolved = leaves.map((l) => {
    const r = l.tag ? roleOf(l.tag) : { role: l.role ?? 'unknown', side: l.side, base: l.id };
    const role = l.role ?? r.role;
    const side = l.side ?? r.side;
    return { l, role, side };
  });
  const counts = new Map<string, number>();
  for (const { l, role, side } of resolved) {
    if (l.parent !== undefined) continue;
    const g = groupOf(role, side);
    if (g) counts.set(g.id, (counts.get(g.id) ?? 0) + 1);
  }
  for (const { l, role, side } of resolved) {
    let parent: string | null = l.parent ?? null;
    if (l.parent === undefined) {
      const g = groupOf(role, side);
      if (g && (counts.get(g.id) ?? 0) >= groupMin) {
        if (!groups.has(g.id)) {
          const item: PartItem = { id: g.id, name: g.name, role: 'group', parent: null, children: [] };
          if (side && g.id.endsWith(`_${side}`)) item.side = side;
          groups.set(g.id, { item, members: [] });
          items.push(item);
        }
        parent = g.id;
      }
    }
    const item: PartItem = { id: l.id, name: l.name ?? prettyName(l.id), role, parent };
    if (side) item.side = side;
    if (l.slot) item.slot = l.slot;
    if (l.bone) item.bone = l.bone;
    if (l.bounds) item.bounds = l.bounds;
    if (l.provenance) item.provenance = l.provenance;
    if (l.hidden) item.hidden = l.hidden;
    items.push(item);
    if (parent && groups.has(parent)) groups.get(parent)!.item.children!.push(l.id);
  }
  // explicit parents that are leaves: record children too
  for (const it of items) if (it.parent && !groups.has(it.parent)) {
    const p = items.find((x) => x.id === it.parent);
    if (p) (p.children ??= []).push(it.id);
  }
  // group bounds = union of children bounds
  for (const { item } of groups.values()) {
    const kids = item.children!.map((id) => items.find((x) => x.id === id)!).filter((k) => k.bounds);
    if (kids.length) {
      const x0 = Math.min(...kids.map((k) => k.bounds!.x)), y0 = Math.min(...kids.map((k) => k.bounds!.y));
      const x1 = Math.max(...kids.map((k) => k.bounds!.x + k.bounds!.w)), y1 = Math.max(...kids.map((k) => k.bounds!.y + k.bounds!.h));
      item.bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
  }
  const tree: PartTree = { items };
  if (o.source) tree.source = o.source;
  return tree;
}

function prettyName(id: string): string {
  return id.replace(/[_-]+/g, ' ').replace(/\b(l|r)$/i, (m) => m.toUpperCase()).replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Leaves (parts that draw something) in tree order. */
export const partLeaves = (tree: PartTree | undefined): PartItem[] => (tree?.items ?? []).filter((p) => p.role !== 'group');

export const partOfSlot = (d: SkeletonData, slot: string): PartItem | undefined => d.parts?.items.find((p) => p.slot === slot);

export const partChildren = (tree: PartTree, id: string): PartItem[] => tree.items.filter((p) => p.parent === id);

/** Depth-first order: groups before their children, in insertion order. */
export function partOrder(tree: PartTree): PartItem[] {
  const out: PartItem[] = [];
  const visit = (parent: string | null) => {
    for (const p of tree.items) if (p.parent === parent) { out.push(p); visit(p.id); }
  };
  visit(null);
  // orphans (bad parent references) still show up at the end so validation can point at them
  for (const p of tree.items) if (!out.includes(p)) out.push(p);
  return out;
}

/** Referential integrity of a part tree (called by validateSkeleton). */
export function validateParts(d: SkeletonData, err: (m: string) => void, warn: (m: string) => void): void {
  const tree = d.parts;
  if (!tree) return;
  if (!Array.isArray(tree.items)) { err('parts.items must be an array'); return; }
  const ids = new Set<string>();
  const slotNames = new Set(d.slots.map((s) => s.name));
  const boneNames = new Set(d.bones.map((b) => b.name));
  for (const p of tree.items) {
    if (!p.id || typeof p.id !== 'string') { err('part without id'); continue; }
    if (ids.has(p.id)) err(`duplicate part id "${p.id}"`);
    ids.add(p.id);
  }
  for (const p of tree.items) {
    if (p.parent && !ids.has(p.parent)) err(`part "${p.id}" has unknown parent "${p.parent}"`);
    if (p.slot && !slotNames.has(p.slot)) err(`part "${p.id}" references unknown slot "${p.slot}"`);
    if (p.bone && !boneNames.has(p.bone)) err(`part "${p.id}" references unknown bone "${p.bone}"`);
    if (p.hidden?.image && !d.images[p.hidden.image]) err(`part "${p.id}": hidden image "${p.hidden.image}" not found`);
    for (const c of p.children ?? []) {
      if (!ids.has(c)) err(`part "${p.id}" lists unknown child "${c}"`);
      else if (tree.items.find((x) => x.id === c)!.parent !== p.id) warn(`part "${p.id}" lists "${c}" as child but its parent is different`);
    }
    if (p.role === 'group' && p.slot) warn(`group part "${p.id}" should not reference a slot`);
    if (p.bounds && !(p.bounds.w > 0 && p.bounds.h > 0)) err(`part "${p.id}": bounds width/height must be > 0`);
    // cycle check
    let cur: PartItem | undefined = p;
    let steps = 0;
    while (cur?.parent && steps++ <= tree.items.length) cur = tree.items.find((x) => x.id === cur!.parent);
    if (steps > tree.items.length) err(`part parent cycle through "${p.id}"`);
  }
  if (tree.source) {
    if (tree.source.image && !d.images[tree.source.image]) err(`parts.source.image "${tree.source.image}" not found`);
    if (!(tree.source.width > 0 && tree.source.height > 0)) err('parts.source width/height must be > 0');
  }
  const slotsWithParts = new Set(tree.items.map((p) => p.slot).filter(Boolean));
  const orphans = d.slots.filter((s) => s.attachment && !slotsWithParts.has(s.name));
  if (tree.items.length && orphans.length) warn(`${orphans.length} slot(s) have no part: ${orphans.slice(0, 5).map((s) => s.name).join(', ')}${orphans.length > 5 ? '…' : ''}`);
}
