// Check triangle orientation, collapsed meshes and sudden coverage changes across frames.
import { createCanvas, loadImage } from '@napi-rs/canvas';
const bytes = url => Buffer.from(url.split(',')[1], 'base64');
const uri = buffer => `data:image/png;base64,${buffer.toString('base64')}`;

/** Signed triangle area x2 from a flat [x0,y0,x1,y1,...] vertex array. */
const triArea = (v, a, b, c) => (v[b * 2] - v[a * 2]) * (v[c * 2 + 1] - v[a * 2 + 1]) - (v[c * 2] - v[a * 2]) * (v[b * 2 + 1] - v[a * 2 + 1]);

/**
 * Mesh geometry of the current pose against the setup pose: triangles whose orientation flipped (fold-over) or whose
 * area collapsed below `collapse` of the setup area. Pure geometry; intentional squash effects must be excluded by the
 * caller. `reference` maps slot name -> setup world vertices.
 */
export function auditMeshGeometry(rt, skel, reference, { collapse = .1 } = {}) {
  const out = { flipped: 0, collapsed: 0, worst: null, slots: [] };
  for (const slot of skel.drawOrder) {
    const ref = reference.get(slot.data.name);
    if (!ref) continue;
    const att = skel.getAttachment(slot);
    // a swapped attachment has its own topology: only the setup mesh can be compared with its setup vertices
    if (att?.type !== 'mesh' || slot.attachment !== ref.attachment) continue;
    const v = rt.computeWorldVertices(skel, slot, att);
    let flipped = 0, collapsed = 0;
    for (let i = 0; i < att.triangles.length; i += 3) {
      const a = att.triangles[i], b = att.triangles[i + 1], c = att.triangles[i + 2];
      const s = triArea(ref.vertices, a, b, c);
      if (Math.abs(s) < 1) continue;
      const ratio = triArea(v, a, b, c) / s;
      if (!Number.isFinite(ratio) || ratio <= 0) flipped++; else if (ratio < collapse) collapsed++;
      if (Number.isFinite(ratio) && (out.worst === null || ratio < out.worst.ratio)) out.worst = { slot: slot.data.name, triangle: i / 3, ratio: Math.round(ratio * 1000) / 1000 };
    }
    if (flipped || collapsed) out.slots.push({ slot: slot.data.name, flipped, collapsed });
    out.flipped += flipped; out.collapsed += collapsed;
  }
  return out;
}

/**
 * Opaque coverage between adjacent frames of one clip: a limb rotating a few degrees keeps nearly the same
 * opaque area, so a drop means a part vanished, collapsed or left the canvas. Returns the worst adjacent ratio (min/max).
 */
export function coverageJump(coverages) {
  let worst = 1;
  for (let i = 1; i < coverages.length; i++) {
    const a = coverages[i - 1], b = coverages[i];
    if (!a || !b) { worst = 0; continue; }
    worst = Math.min(worst, Math.min(a, b) / Math.max(a, b));
  }
  return Math.round(worst * 1000) / 1000;
}

/** Decode the image table once. Each clip still gets a fresh skeleton and physics state. */
export async function loadPictures(images, resolveFile = null) {
  const cache = new Map();
  const missing = [];
  for (const [name, { src }] of Object.entries(images)) {
    try {
      const buffer = src.startsWith('data:image/') ? bytes(src) : resolveFile?.(src);
      if (!buffer) {
        missing.push(name);
        continue;
      }
      const image = await loadImage(buffer);
      // The canvas renderer uses the same dimensions and readiness flags as a browser.
      const fields = { naturalWidth: image.width, naturalHeight: image.height, complete: true };
      for (const [key, value] of Object.entries(fields)) {
        if (!image[key]) Object.defineProperty(image, key, { value });
      }
      cache.set(name, image);
    } catch {
      missing.push(name);
    }
  }
  return { cache, missing };
}

/** Setup-pose mesh vertices keyed by slot, remembering which attachment they belong to. */
function meshReferences(rt, skel) {
  const out = new Map();
  for (const slot of skel.drawOrder) {
    const attachment = skel.getAttachment(slot);
    if (attachment?.type !== 'mesh') continue;
    const vertices = rt.computeWorldVertices(skel, slot, attachment);
    out.set(slot.data.name, { attachment: slot.attachment, vertices });
  }
  return out;
}

function isLoopClip(document, name) {
  for (const machine of Object.values(document.stateMachines ?? {})) {
    for (const state of Object.values(machine.states)) {
      if (state.animation === name && state.loop !== undefined) return !!state.loop;
    }
  }
  return name === 'idle';
}

/** World-space bounding box of the setup pose's drawn attachments, or null when nothing is drawn. */
function setupBounds(rt, skel) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  function take(x, y) {
    x0 = Math.min(x, x0);
    y0 = Math.min(y, y0);
    x1 = Math.max(x, x1);
    y1 = Math.max(y, y1);
  }
  for (const slot of skel.drawOrder) {
    const att = skel.getAttachment(slot);
    if (!att) continue;
    if (att.type === 'region') {
      const frame = rt.composeMat(att.x, att.y, att.rotation, att.scaleX, att.scaleY);
      const w = att.width / 2;
      const h = att.height / 2;
      for (const [cx, cy] of [[-w, -h], [w, -h], [w, h], [-w, h]]) {
        const local = rt.applyMat(frame, cx, cy);
        const point = rt.applyMat(slot.bone.world, local.x, local.y);
        take(point.x, point.y);
      }
    } else if (att.type === 'mesh') {
      const v = rt.computeWorldVertices(skel, slot, att);
      for (let i = 0; i < v.length; i += 2) take(v[i], v[i + 1]);
    }
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

// Pad the source bounds so a large movement does not look like missing pixels.
function frameView(rt, skeleton, source, size) {
  const bounds = source?.width && source?.height ? null : setupBounds(rt, skeleton);
  let width = 1024, height = 1024, cx = 0, cy = 0;
  if (source?.width && source?.height) {
    width = source.width * 1.5;
    height = source.height * 1.5;
  } else if (bounds) {
    cx = (bounds.x0 + bounds.x1) / 2;
    cy = (bounds.y0 + bounds.y1) / 2;
    width = (bounds.x1 - bounds.x0) * 1.6 + 32;
    height = (bounds.y1 - bounds.y0) * 1.6 + 32;
  }
  const scale = Math.min(1, size / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    cx, cy, scale,
  };
}

function drawFrame(rt, skeleton, cache, { width, height, cx, cy, scale }) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, -scale, width / 2 - cx * scale, height / 2 + cy * scale);
  rt.drawSkeleton(ctx, skeleton, cache);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  let coverage = 0;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] > 64) coverage++;
  }
  return { canvas, coverage };
}

function frameSheet(samples, { width, height }, name) {
  const sheet = createCanvas(samples.length * width, height + 20);
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#e8e9ed';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.fillStyle = '#233044';
  ctx.font = '12px Arial, sans-serif';
  samples.forEach(({ canvas, time }, index) => {
    ctx.drawImage(canvas, index * width, 20);
    ctx.fillText(`${name} t=${time.toFixed(2)}`, index * width + 6, 14);
  });
  return uri(sheet.toBuffer('image/png'));
}

function recordGeometry(stats, geometry, time) {
  stats.flipped = Math.max(stats.flipped, geometry.flipped);
  stats.collapsed = Math.max(stats.collapsed, geometry.collapsed);
  const { worst } = geometry;
  if (worst && (!stats.worst || worst.ratio < stats.worst.ratio)) {
    stats.worst = { ...worst, time: Math.round(time * 1000) / 1000 };
  }
  for (const { slot, flipped, collapsed } of geometry.slots) {
    const entry = stats.slots.get(slot) ?? { slot, flipped: 0, collapsed: 0, frames: 0 };
    entry.flipped = Math.max(entry.flipped, flipped);
    entry.collapsed = Math.max(entry.collapsed, collapsed);
    entry.frames++;
    stats.slots.set(slot, entry);
  }
}

/** Check geometry and coverage. A pass still needs a visual review of the motion. */
export async function auditAnimation(document, name, options = {}) {
  const { frames = 24, sheetFrames = 6, size = 512, resolveFile, pictures, runtime } = options;
  const rt = runtime ?? await import('../dist-runtime/skel-runtime.js');
  const anim = document.animations[name];
  if (!anim) throw new Error(`unknown animation "${name}"`);
  const { cache, missing } = pictures ?? await loadPictures(document.images, resolveFile);
  rt.setCanvasFactory(createCanvas);
  const skeleton = new rt.Skeleton(document);
  rt.poseSkeleton(skeleton, null, 0, false, 'none');
  const view = frameView(rt, skeleton, document.parts?.source, size);
  const reference = meshReferences(rt, skeleton);
  const loop = isLoopClip(document, name);
  const simulate = (document.physics?.length ?? 0) > 0;
  // Loops omit the repeated last pose. One-shots include both endpoints.
  const intervals = loop ? frames : Math.max(1, frames - 1);
  const step = anim.duration / intervals;

  function pose(time) {
    if (simulate) skeleton.update(step);
    rt.poseSkeleton(skeleton, anim, time, loop, simulate ? 'update' : 'none');
  }
  if (simulate) {
    // Only a loop has a previous cycle. A one-shot starts with springs at rest.
    rt.poseSkeleton(skeleton, anim, 0, loop, 'reset');
    if (loop) for (let i = 1; i < frames * 2; i++) pose((i % frames) * step);
  }

  const stats = { flipped: 0, collapsed: 0, worst: null, slots: new Map() };
  const coverages = [];
  const samples = [];
  const stride = Math.max(1, Math.floor(frames / sheetFrames));
  for (let i = 0; i < frames; i++) {
    const time = anim.duration * i / intervals;
    if (!simulate || loop || i > 0) pose(time);
    if (reference.size) recordGeometry(stats, auditMeshGeometry(rt, skeleton, reference), time);
    const { canvas, coverage } = drawFrame(rt, skeleton, cache, view);
    coverages.push(coverage);
    if (i % stride === 0 && samples.length < sheetFrames) samples.push({ canvas, time });
  }

  const { flipped, collapsed, worst, slots } = stats;
  const continuity = coverageJump(coverages);
  const emptyFrames = coverages.filter((c) => !c).length;
  const reasons = [];
  if (missing.length) reasons.push(`${missing.length} image(s) not loadable (file paths need resolveFile): ${missing.slice(0, 5).join(', ')}`);
  if (emptyFrames) reasons.push(`${emptyFrames} empty frame(s)`);
  if (flipped) reasons.push(`${flipped} flipped triangle(s)`);
  if (collapsed) reasons.push(`${collapsed} collapsed triangle(s)`);
  if (continuity < .85) reasons.push(`coverage continuity ${continuity}`);
  return {
    animation: name, frames, duration: anim.duration, loop, physicsSimulated: simulate,
    flipped, collapsed, worst, slots: [...slots.values()], coverageContinuity: continuity,
    emptyFrames, missingImages: missing, passed: reasons.length === 0,
    reason: reasons.length ? reasons.join('; ') : null,
    sheet: frameSheet(samples, view, name),
  };
}
