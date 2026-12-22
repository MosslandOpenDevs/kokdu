// Build a Skel document from part images and world-space joints measured by parts.py.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { drawRig as drawRigOverlay } from './rig-view.mjs';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));
const MIN_WEIGHT = 0.004;

const round = (value, places = 2) => Number(value.toFixed(places));
const degrees = (radians) => radians * 180 / Math.PI;
const imageBytes = (src) => Buffer.from(src.slice(src.indexOf(',') + 1), 'base64');

function runtimeFile(root, filename) {
  const file = path.resolve(root, 'dist-runtime', filename);
  if (!existsSync(file)) {
    throw new Error(`Missing ${file}. Run \`pnpm install\` and \`pnpm build:runtime\` first.`);
  }
  return file;
}

function defaultClips(bones) {
  const clips = ['idle'];
  if (bones.arm_upper_r || bones.arm_upper_l) clips.push('wave');
  if (bones.head) clips.push('head_tilt');
  return [...clips, 'cheer', 'slump', 'flinch'];
}

// Drop tiny influences, then redistribute their weight among the remaining bones.
function normalizedWeights(shares) {
  const total = shares.reduce((sum, share) => sum + share, 0) || 1;
  const kept = shares
    .map((share, index) => ({ index, weight: share / total }))
    .filter(({ weight }) => weight > MIN_WEIGHT);
  const remaining = kept.reduce((sum, { weight }) => sum + weight, 0);
  return kept.map(({ index, weight }) => ({ index, weight: weight / remaining }));
}

// The share callback works in world space. Each influence stores a bone-local point.
function bindByShare(core, skeleton, slot, mesh, bones, share) {
  const vertices = core.computeWorldVertices(skeleton, slot, mesh, null);
  const inverse = bones.map((name) => core.invertMat(skeleton.findBone(name).world));
  const weights = [];

  for (let i = 0; i < vertices.length; i += 2) {
    const x = vertices[i];
    const y = vertices[i + 1];
    const influences = normalizedWeights(share(x, y));
    weights.push(influences.map(({ index, weight }) => {
      const local = core.applyMat(inverse[index], x, y);
      return {
        bone: bones[index],
        x: round(local.x, 3),
        y: round(local.y, 3),
        weight: round(weight, 3),
      };
    }));
  }
  return { ...mesh, weights };
}

/** Load the built runtime and its Node drawing tools. */
export async function openSkel(root = PROJECT_ROOT) {
  const runtime = runtimeFile(root, 'skel-runtime.js');
  const browserBuild = runtimeFile(root, 'skel-runtime.iife.js');
  const core = await import(pathToFileURL(runtime).href);
  const { auditAnimation, loadPictures } = await import('./motion-audit.mjs');
  const require = createRequire(path.resolve(root, 'package.json'));
  const { PNG } = require('pngjs');
  const { createCanvas } = require('@napi-rs/canvas');
  const readPng = (buffer) => PNG.sync.read(buffer);

  function poseAt(doc, clip = null, time = 0) {
    const skeleton = new core.Skeleton(doc);
    core.poseSkeleton(skeleton, clip ? doc.animations[clip] : null, time, false, 'none');
    return skeleton;
  }

  function setupBone(doc, name) {
    const bone = poseAt(doc).findBone(name);
    if (!bone) throw new Error(`no bone "${name}"`);
    const { world, data } = bone;
    return { world, length: data.length, rotation: degrees(Math.atan2(world.b, world.a)) };
  }

  // Both bone origins and picture centres arrive in world coordinates.
  function localPlacement(doc, parent, [x, y], angle) {
    const { world, rotation } = setupBone(doc, parent);
    const local = core.applyMat(core.invertMat(world), x, y);
    return { x: round(local.x), y: round(local.y), rotation: round(angle - rotation) };
  }

  return {
    browserBuild,
    newDocument: (name) => core.parseSkeleton({ version: 1, name }),
    toJson: (doc) => core.serializeSkeleton(doc),
    readPng,
    newCanvas: (width, height) => createCanvas(width, height),

    hasBone: (doc, name) => doc.bones.some((bone) => bone.name === name),

    /** Omit the endpoint for a zero-length control bone. */
    addBone(doc, name, parent, from, to = null, facing = 0) {
      const dx = to ? to[0] - from[0] : 0;
      const dy = to ? to[1] - from[1] : 0;
      const angle = to ? degrees(Math.atan2(dy, dx)) : facing;
      doc.bones.push({
        name,
        parent,
        ...localPlacement(doc, parent, from, angle),
        length: round(Math.hypot(dx, dy)),
        scaleX: 1,
        scaleY: 1,
      });
    },

    /** World-space origin, unit direction and length for custom skin weights. */
    boneLine(doc, name) {
      const { world, rotation, length } = setupBone(doc, name);
      const angle = rotation * Math.PI / 180;
      return { x: world.tx, y: world.ty, ux: Math.cos(angle), uy: Math.sin(angle), length };
    },

    /** Append an upright part. Slot order determines drawing order, back to front. */
    addPicture(doc, name, bone, file, centre, [width, height]) {
      const src = `data:image/png;base64,${file.toString('base64')}`;
      const region = {
        type: 'region',
        image: name,
        ...localPlacement(doc, bone, centre, 0),
        scaleX: 1,
        scaleY: 1,
        width,
        height,
      };
      doc.images[name] = { width, height, src };
      doc.slots.push({ name, bone, attachment: name });
      doc.attachments[name] = { [name]: region };
    },

    describe(doc, parts, [width, height]) {
      doc.parts = core.buildPartTree(parts, { source: { width, height } });
    },

    /** Trace the part's alpha channel, then bind its mesh by custom shares or bone distance. */
    bend(doc, name, bones, { spacing, share = null, falloff = 2, reach = 3 }) {
      const { width, height, data } = readPng(imageBytes(doc.images[name].src));
      const alpha = Uint8Array.from({ length: width * height }, (_, i) => data[4 * i + 3]);
      const mesh = core.autoMeshFromAlpha(doc.attachments[name][name], alpha, width, height, {
        interiorSpacing: spacing,
        maxVertices: 96,
        padding: 2,
        tolerance: 1,
      });

      const skeleton = new core.Skeleton(doc);
      const slot = skeleton.findSlot(name);
      const bound = share
        ? bindByShare(core, skeleton, slot, mesh, bones, share)
        : core.autoWeights(skeleton, slot, mesh, bones, reach, falloff);
      doc.attachments[name][name] = core.smoothWeights(skeleton, slot, bound, 2);
    },

    addSpring(doc, bone, settings) {
      doc.physics.push({ ...core.defaultPhysics(`phys_${bone}`, bone), ...settings });
    },

    /** Apply body and face presets, then render a contact sheet for each body clip. */
    async bringToLife(doc, frames = 30, clips) {
      const motions = clips || defaultClips(core.rigBones(doc));
      for (const clip of motions) core.applyMotionPreset(doc, clip, {});

      const machine = core.presetStateMachine(doc, {});
      const face = core.presetExpressions(doc, {});
      const look = core.presetLook(doc, {});
      const reactions = core.presetReactions(doc, {});

      const pictures = await loadPictures(doc.images);
      const checks = [];
      for (const clip of motions) {
        const sheetFrames = clip === 'idle' ? 6 : 4;
        const { sheet, slots, ...numbers } = await auditAnimation(doc, clip, {
          frames, sheetFrames, pictures, runtime: core,
        });
        checks.push({ numbers, sheet: sheet ? imageBytes(sheet) : null });
      }

      return {
        animations: Object.keys(doc.animations),
        machine: machine.name,
        face: face.animations,
        look: look.animations,
        reactions: reactions.added,
        validation: core.validateSkeleton(doc),
        checks,
      };
    },

    drawRig(context, doc, options = {}) {
      drawRigOverlay(context, core, poseAt(doc), options);
    },

    /** Decode the images once and reuse them across frames. */
    async painter(doc) {
      core.setCanvasFactory(createCanvas);
      const { cache, missing } = await loadPictures(doc.images);
      if (missing.length) throw new Error(`Missing images: ${missing.join(', ')}`);
      return (context, clip = null, time = 0) => {
        core.drawSkeleton(context, poseAt(doc, clip, time), cache);
      };
    },
  };
}
