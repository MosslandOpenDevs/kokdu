// node tools/rig.mjs [--strict] <output directory>
// Read the parts produced by parts.py, build the rig, then write the document and preview.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openSkel } from './puppet.mjs';
import { renderChecks, writePreview } from './preview.mjs';

const SIDES = ['l', 'r'];
const isFace = (name) => /^(?:eye|brow)(?:_[lr])?$|^mouth$/.test(name);

// The illustration uses top-left coordinates. The skeleton is centred with Y pointing up.
function toWorld([width, height], [x, y]) {
  return [x - width / 2, height / 2 - y];
}

function placeBones(skel, doc, { source, rig, parts }) {
  const joints = rig.joints;
  const world = (point) => toWorld(source.size, point);
  function link(name, parent, from, to) {
    if (!joints[from] || (to && !joints[to])) return;
    skel.addBone(doc, name, parent, world(joints[from]), to ? world(joints[to]) : null);
  }

  const [x, y] = joints.hips;
  skel.addBone(doc, 'hips', 'root', world(joints.hips), world([x, y - 1]));
  link('torso', 'hips', 'hips', 'neck');
  link('neck', 'torso', 'neck', 'head');
  link('head', 'neck', 'head', 'head_top');

  for (const side of SIDES) {
    const paired = (name) => `${name}_${side}`;
    link(paired('arm_upper'), 'torso', paired('shoulder'), paired('elbow'));
    link(paired('arm_lower'), paired('arm_upper'), paired('elbow'), paired('wrist'));
    link(paired('hand'), paired('arm_lower'), paired('wrist'), paired('hand'));
    link(paired('leg_upper'), 'hips', paired('hip'), paired('knee'));
    link(paired('leg_lower'), paired('leg_upper'), paired('knee'), paired('ankle'));
    link(paired('foot'), paired('leg_lower'), paired('ankle'), paired('toe'));
    for (const part of ['skirt', 'bun', 'lock']) {
      link(paired(part), part === 'skirt' ? 'hips' : 'head', paired(part), paired(`${part}_tip`));
    }
  }

  // Independent face controls allow blinking, speech and gaze.
  for (const name of Object.keys(parts).filter(isFace)) link(`ctl_${name}`, 'head', name);
}

function carrier(name) {
  if (isFace(name)) return `ctl_${name}`;
  if (/^arm_[lr]$/.test(name)) return `arm_upper_${name.at(-1)}`;
  if (/^leg_[lr]$/.test(name)) return `leg_upper_${name.at(-1)}`;
  if (name === 'skirt') return 'hips';
  if (name === 'torso') return 'torso';
  if (['head', 'hair_front', 'hair_back'].includes(name)) return 'head';
  throw new Error(`Unsupported part "${name}" in parts.json`);
}

function partRole(name) {
  const side = /_[lr]$/.test(name) ? name.at(-1) : undefined;
  const stem = side ? name.slice(0, -2) : name;
  const role = { skirt: 'hips', brow: 'eyebrow' }[stem] ?? stem;
  return side ? { role, side } : { role };
}

function attachPictures(skel, doc, { order, parts, source }, out) {
  // Adding slots in the report's back-to-front order preserves the original overlaps.
  const descriptions = order.map((name) => {
    const { rect, visible, covered } = parts[name];
    const [x, y, w, h] = rect;
    const bone = carrier(name);
    const image = fs.readFileSync(path.join(out, 'parts', `${name}.png`));
    const centre = toWorld(source.size, [x + w / 2, y + h / 2]);
    skel.addPicture(doc, name, bone, image, centre, [w, h]);
    return {
      id: name,
      slot: name,
      bone,
      ...partRole(name),
      bounds: { x, y, w, h },
      provenance: { method: 'generated', provider: 'Ming-Image-0.2-Design-Layer' },
      hidden: { pixels: covered, visiblePixels: visible },
    };
  });
  skel.describe(doc, descriptions, source.size);
}

function smoothStep(value) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

// Hair follows the head near its roots. Each strand takes over gradually along its own axis.
function hairWeights(lines, onset, width) {
  return (x, y) => {
    const strands = lines.map((line) => {
      const dx = x - line.x;
      const dy = y - line.y;
      const along = dx * line.ux + dy * line.uy;
      const across = Math.abs(dy * line.ux - dx * line.uy);
      const radius = width * line.length;
      const growth = smoothStep(along / (onset * line.length));
      const fade = smoothStep((across - 0.8 * radius) / (0.6 * radius));
      return growth * (1 - fade);
    });
    const total = strands.reduce((sum, weight) => sum + weight, 0);
    return [Math.max(0, 1 - total), ...strands];
  };
}

function bindMeshes(skel, doc, parts) {
  function bind(name, bones, cells, options = {}) {
    if (!parts[name]) return;
    const [, , width, height] = parts[name].rect;
    const spacing = Math.max(14, Math.min(width, height) / cells);
    skel.bend(doc, name, bones, { spacing, ...options });
  }

  const limb = { falloff: 4, reach: 2 };
  for (const side of SIDES) {
    const arm = [`arm_upper_${side}`, `arm_lower_${side}`, `hand_${side}`];
    const leg = [`leg_upper_${side}`, `leg_lower_${side}`, `foot_${side}`];
    bind(`arm_${side}`, arm, 8, limb);
    bind(`leg_${side}`, leg, 5, limb);
  }

  const pair = (stem) => SIDES.map((s) => `${stem}_${s}`).filter((name) => skel.hasBone(doc, name));
  const skirt = pair('skirt');
  const buns = pair('bun');
  const locks = pair('lock');
  if (skirt.length) bind('skirt', ['hips', ...skirt], 6);

  function bindHair(name, bones, onset, width) {
    if (!parts[name] || !bones.length) return;
    const lines = bones.map((bone) => skel.boneLine(doc, bone));
    bind(name, ['head', ...bones], 10, { share: hairWeights(lines, onset, width) });
  }
  bindHair('hair_back', buns, 0.5, 1);
  bindHair('hair_front', locks, 0.45, 0.3);

  for (const bone of buns) skel.addSpring(doc, bone, { limit: 16, strength: 0.15, damping: 0.86, inertia: 0.55 });
  for (const bone of locks) skel.addSpring(doc, bone, { limit: 9, strength: 0.16, damping: 0.85, inertia: 0.5 });
  for (const bone of skirt) skel.addSpring(doc, bone, { limit: 7, strength: 0.18, damping: 0.84, inertia: 0.45 });
}

function writeMotionChecks(checks, directory) {
  const motion = {};
  for (const { numbers, sheet } of checks) {
    motion[numbers.animation] = numbers;
    if (sheet) fs.writeFileSync(path.join(directory, `motion_${numbers.animation}.png`), sheet);
  }
  return motion;
}

async function buildRig(out) {
  const report = JSON.parse(fs.readFileSync(path.join(out, 'parts.json'), 'utf8'));
  const ordered = new Set(report.order);
  if (ordered.size !== report.order.length) throw new Error('Duplicate part in parts.json order');
  for (const name of ['head', 'torso', ...Object.keys(report.parts)]) {
    if (!ordered.has(name)) throw new Error(`Missing part "${name}" in parts.json order`);
  }
  for (const name of ordered) {
    if (!Object.hasOwn(report.parts, name)) throw new Error(`Missing part "${name}" in parts.json`);
  }
  const skel = await openSkel();
  const doc = skel.newDocument(report.name);
  placeBones(skel, doc, report);
  attachPictures(skel, doc, report, out);
  bindMeshes(skel, doc, report.parts);

  const checks = path.join(out, 'checks');
  fs.mkdirSync(checks, { recursive: true });
  const life = await skel.bringToLife(doc);
  const motion = writeMotionChecks(life.checks, checks);
  const setup = life.validation.ok ? await renderChecks(skel, doc, report, checks) : null;
  const file = life.validation.ok ? writePreview(skel, doc, out) : null;
  const meshes = Object.values(doc.attachments).filter((slot) => Object.values(slot)[0].type === 'mesh');
  return {
    file,
    bones: doc.bones.length,
    pictures: doc.slots.length,
    meshes: meshes.length,
    springs: doc.physics.map((spring) => spring.bone),
    animations: life.animations,
    machine: life.machine,
    face: life.face,
    look: life.look,
    reactions: life.reactions,
    validation: life.validation,
    setup,
    motion,
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { strict: { type: 'boolean' } },
    allowPositionals: true,
  });
  if (positionals.length > 1) throw new Error('usage: node tools/rig.mjs [--strict] <output directory>');
  const out = path.resolve(positionals[0] ?? '.');
  let summary;
  try {
    summary = await buildRig(out);
  } catch (error) {
    if (!fs.existsSync(path.join(out, 'parts.json'))) throw error;
    summary = {
      file: null, setup: null, motion: {},
      validation: {
        ok: false, errors: [error.message], warnings: [],
        problems: [{ level: 'error', message: error.message }],
      },
    };
  }
  const json = JSON.stringify(summary, null, 1);
  fs.writeFileSync(path.join(out, 'rig.json'), json);
  console.log(json);
  if (!summary.validation.ok) {
    console.error('Rig failed:', summary.validation.errors.join('; '));
    process.exitCode = 1;
    return;
  }
  for (const check of Object.values(summary.motion)) {
    if (check.passed) continue;
    console.warn(`Motion warning (${check.animation}): ${check.reason}`);
    if (values.strict) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
