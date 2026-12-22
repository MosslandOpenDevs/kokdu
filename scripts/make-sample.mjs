// Generates samples/sample.skel.json — a small character that exercises every feature:
// bones (incl. inherit flags), region + mesh (with deform) attachments, clipping, bounding box, point marker,
// image sequence, path + path constraint, 2-bone IK with stretch, transform constraint, runtime physics,
// slider, skins + skin rig, attachment swap, color + dark-color + draw-order keys, bezier curves, shear, events.
// Images are inline SVG data URLs so the file is self-contained.
//
//   node scripts/make-sample.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../samples/sample.skel.json');

const svg = (w, h, body) => ({ width: w, height: h, src: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`)}` });
const lin = (deg) => ({ curve: 'linear', ...(deg ? {} : {}) });
const bez = [0.42, 0, 0.58, 1];

const images = {
  body: svg(96, 140, `<ellipse cx="48" cy="70" rx="46" ry="68" fill="#6fbf9a" stroke="#2f6b52" stroke-width="4"/><ellipse cx="48" cy="86" rx="28" ry="36" fill="#9fe0c0"/>`),
  head: svg(80, 80, `<circle cx="40" cy="40" r="37" fill="#f6d365" stroke="#a8781e" stroke-width="4"/><path d="M24 52 Q40 66 56 52" stroke="#a8781e" stroke-width="4" fill="none" stroke-linecap="round"/>`),
  eye_open: svg(26, 18, `<ellipse cx="13" cy="9" rx="12" ry="8" fill="#fff" stroke="#333" stroke-width="2"/><circle cx="14" cy="9" r="4" fill="#222"/>`),
  eye_closed: svg(26, 18, `<path d="M2 10 Q13 16 24 10" stroke="#333" stroke-width="3" fill="none" stroke-linecap="round"/>`),
  eye_angry: svg(26, 18, `<path d="M1 3 L25 8 L25 16 L1 16 Z" fill="#fff" stroke="#333" stroke-width="2"/><circle cx="15" cy="11" r="4" fill="#a00"/>`),
  arm_upper: svg(70, 24, `<rect x="2" y="2" width="66" height="20" rx="10" fill="#6fbf9a" stroke="#2f6b52" stroke-width="3"/>`),
  arm_lower: svg(64, 22, `<rect x="2" y="2" width="60" height="18" rx="9" fill="#82cfa9" stroke="#2f6b52" stroke-width="3"/>`),
  hand: svg(28, 28, `<circle cx="14" cy="14" r="12" fill="#f6d365" stroke="#a8781e" stroke-width="3"/>`),
  tail: svg(34, 16, `<rect x="1" y="1" width="32" height="14" rx="7" fill="#5aa88a" stroke="#2f6b52" stroke-width="2"/>`),
  cape: svg(110, 130, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e05a5a"/><stop offset="1" stop-color="#7a1f2e"/></linearGradient></defs><path d="M10 0 H100 L110 130 H0 Z" fill="url(#g)"/>`),
  cape_blue: svg(110, 130, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a8fe0"/><stop offset="1" stop-color="#1f2f7a"/></linearGradient></defs><path d="M10 0 H100 L110 130 H0 Z" fill="url(#g)"/>`),
  glow: svg(120, 120, `<defs><radialGradient id="r"><stop offset="0" stop-color="#fff2a8" stop-opacity="0.9"/><stop offset="1" stop-color="#fff2a8" stop-opacity="0"/></radialGradient></defs><circle cx="60" cy="60" r="58" fill="url(#r)"/>`),
  glow_b: svg(120, 120, `<defs><radialGradient id="r"><stop offset="0" stop-color="#a8e0ff" stop-opacity="0.9"/><stop offset="1" stop-color="#a8e0ff" stop-opacity="0"/></radialGradient></defs><circle cx="60" cy="60" r="44" fill="url(#r)"/>`),
  glow_c: svg(120, 120, `<defs><radialGradient id="r"><stop offset="0" stop-color="#ffb8f0" stop-opacity="0.9"/><stop offset="1" stop-color="#ffb8f0" stop-opacity="0"/></radialGradient></defs><circle cx="60" cy="60" r="52" fill="url(#r)"/>`),
  antenna: svg(14, 70, `<rect x="5" y="8" width="4" height="62" rx="2" fill="#2f6b52"/><circle cx="7" cy="7" r="6" fill="#f6d365" stroke="#a8781e" stroke-width="2"/>`),
  horn: svg(30, 40, `<path d="M4 40 Q15 -4 26 40 Z" fill="#e05a5a" stroke="#7a1f2e" stroke-width="2"/>`),
};

const bone = (name, parent, o = {}) => ({ name, parent, length: 0, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...o });

const bones = [
  bone('root', null),
  bone('hips', 'root', { length: 0, y: 40 }),
  bone('body', 'hips', { length: 120, rotation: 90 }),
  bone('head', 'body', { length: 60, x: 120 }),
  bone('arm_upper', 'body', { length: 66, x: 95, y: -10, rotation: -150 }),
  bone('arm_lower', 'arm_upper', { length: 60, x: 66, rotation: 30 }),
  bone('hand', 'arm_lower', { length: 0, x: 60 }),
  bone('hand_target', 'root', { x: 95, y: 30, color: '#f472b6' }),
  bone('arm2_upper', 'body', { length: 66, x: 95, y: 10, rotation: 150 }),
  bone('arm2_lower', 'arm2_upper', { length: 60, x: 66, rotation: -30 }),
  bone('tail1', 'hips', { length: 26, color: '#fb923c' }),
  bone('tail2', 'hips', { length: 26, color: '#fb923c' }),
  bone('tail3', 'hips', { length: 26, color: '#fb923c' }),
  bone('tail4', 'hips', { length: 26, color: '#fb923c' }),
  bone('cape_anchor', 'body', { length: 0, x: 110, y: 0 }),
  bone('glow_bone', 'head', { length: 0, x: 30 }),
  bone('eye_follow', 'head', { length: 0, x: 40, y: -14, color: '#22d3ee' }),
  // antenna: does not inherit the head's rotation (stays upright), swings with runtime physics
  bone('antenna', 'head', { length: 62, x: 55, y: 6, rotation: 90, inheritRotation: false, color: '#34d399' }),
  // horn: only exists in the "angry" skin (skin rig)
  bone('horn', 'head', { length: 30, x: 48, y: 18, rotation: 70, color: '#e05a5a' }),
];

const region = (image, o = {}) => ({ type: 'region', image, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: images[image].width, height: images[image].height, ...o });

// cape mesh: 3x3 grid in body-bone space (x along the body = up); hangs behind the body.
const capeVerts = [];
const capeUvs = [];
const cols = 3, rows = 4;
for (let r = 0; r < rows; r++) {
  for (let c = 0; c < cols; c++) {
    const u = c / (cols - 1), v = r / (rows - 1);
    // image top (v=0) near the shoulders (x=110), bottom (v=1) down to x=-20
    const x = 110 - v * 130;
    const y = (u - 0.5) * (110 + v * 20);
    capeVerts.push(+x.toFixed(2), +y.toFixed(2));
    capeUvs.push(u, v);
  }
}
// hull: perimeter order (top row L→R, right col, bottom row R→L, left col)
const idx = (r, c) => r * cols + c;
const hullOrder = [idx(0, 0), idx(0, 1), idx(0, 2), idx(1, 2), idx(2, 2), idx(3, 2), idx(3, 1), idx(3, 0), idx(2, 0), idx(1, 0)];
const interior = [idx(1, 1), idx(2, 1)];
const order = [...hullOrder, ...interior];
const remap = new Map(order.map((old, i) => [old, i]));
const verts2 = [], uvs2 = [];
for (const old of order) { verts2.push(capeVerts[old * 2], capeVerts[old * 2 + 1]); uvs2.push(capeUvs[old * 2], capeUvs[old * 2 + 1]); }
const tris = [];
for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
  const a = remap.get(idx(r, c)), b = remap.get(idx(r, c + 1)), d = remap.get(idx(r + 1, c)), e = remap.get(idx(r + 1, c + 1));
  tris.push(a, d, e, a, e, b);
}
const capeMesh = (image) => ({
  type: 'mesh', image, width: 110, height: 130,
  frame: { x: 45, y: 0, rotation: -90, scaleX: 1, scaleY: 1 },
  vertices: verts2, uvs: uvs2, triangles: tris, hull: hullOrder.length,
});

const slots = [
  { name: 'glow', bone: 'glow_bone', attachment: 'glow', blend: 'additive', color: '#ffffff00' },   // hidden by alpha 0 until the wave animation fades it in
  { name: 'cape', bone: 'cape_anchor', attachment: 'cape' },
  { name: 'tail1', bone: 'tail1', attachment: 'tail' },
  { name: 'tail2', bone: 'tail2', attachment: 'tail' },
  { name: 'tail3', bone: 'tail3', attachment: 'tail' },
  { name: 'tail4', bone: 'tail4', attachment: 'tail' },
  { name: 'arm2_upper', bone: 'arm2_upper', attachment: 'arm_upper' },
  { name: 'arm2_lower', bone: 'arm2_lower', attachment: 'arm_lower' },
  { name: 'body', bone: 'body', attachment: 'body' },
  { name: 'torso_bounds', bone: 'body', attachment: 'box' },
  { name: 'head', bone: 'head', attachment: 'head' },
  { name: 'eye', bone: 'head', attachment: 'open' },
  { name: 'arm_upper', bone: 'arm_upper', attachment: 'arm_upper' },
  { name: 'arm_lower', bone: 'arm_lower', attachment: 'arm_lower' },
  { name: 'hand', bone: 'hand', attachment: 'hand' },
  { name: 'hand_marker', bone: 'hand', attachment: 'point' },
  { name: 'antenna', bone: 'antenna', attachment: 'antenna' },
  { name: 'horn', bone: 'horn', attachment: 'horn' },
  { name: 'tailpath', bone: 'hips', attachment: 'path' },
];

const attachments = {
  glow: { glow: region('glow', { sequence: { images: ['glow', 'glow_b', 'glow_c'], setupIndex: 0 } }) },
  hand_marker: { point: { type: 'point', x: 14, y: 0, rotation: 0 } },
  antenna: { antenna: region('antenna', { x: 31, rotation: -90 }) },
  cape: { cape: capeMesh('cape') },
  tail1: { tail: region('tail', { x: 13 }) }, tail2: { tail: region('tail', { x: 13 }) }, tail3: { tail: region('tail', { x: 13 }) }, tail4: { tail: region('tail', { x: 13 }) },
  arm2_upper: { arm_upper: region('arm_upper', { x: 33 }) },
  arm2_lower: { arm_lower: region('arm_lower', { x: 30 }) },
  body: { body: region('body', { x: 60, rotation: -90 }) },
  torso_bounds: { box: { type: 'boundingbox', vertices: [0, -46, 120, -46, 120, 46, 0, 46] } },
  head: { head: region('head', { x: 30, rotation: -90 }) },
  eye: { open: region('eye_open', { x: 40, y: -14, rotation: -90 }), closed: region('eye_closed', { x: 40, y: -14, rotation: -90 }) },
  arm_upper: { arm_upper: region('arm_upper', { x: 33 }) },
  arm_lower: { arm_lower: region('arm_lower', { x: 30 }) },
  hand: { hand: region('hand') },
  tailpath: { path: { type: 'path', vertices: [-10, -10, -45, 5, -80, -10, -110, 20], closed: false } },
};

const skins = {
  angry: {
    eye: { open: region('eye_angry', { x: 40, y: -14, rotation: -90 }) },
    cape: { cape: { ...capeMesh('cape_blue'), linkedTo: 'cape' } },
    horn: { horn: region('horn', { x: 15, rotation: -90 }) },
  },
};
// the horn bone (and its slot) only exists while the "angry" skin is active
const skinRig = { angry: { bones: ['horn'] } };

const ik = [{ name: 'arm-ik', bones: ['arm_upper', 'arm_lower'], target: 'hand_target', bendPositive: false, mix: 1, stretch: true, softness: 10 }];
const transform = [{ name: 'eye-follow', bones: ['glow_bone'], target: 'eye_follow', rotateMix: 0, translateMix: 1, scaleMix: 0, offsetRotation: 0, offsetX: 0, offsetY: 0, offsetScaleX: 0, offsetScaleY: 0 }];
const path = [{ name: 'tail', bones: ['tail1', 'tail2', 'tail3', 'tail4'], target: 'tailpath', positionMode: 'percent', spacingMode: 'length', rotateMode: 'chain', offsetRotation: 0, position: 0, spacing: 0, rotateMix: 1, translateMix: 1 }];
// runtime physics: the antenna tip swings behind the head's motion (visible while playing)
const physics = [{ name: 'antenna-phys', bone: 'antenna', x: 0, y: 0, rotate: 1, inertia: 0.5, strength: 0.08, damping: 0.88, mass: 1, wind: 0, gravity: 0, mix: 1, limit: 45 }];
// slider: the "look" pose animation (eye_follow left↔right) driven by one value
const sliders = [{ name: 'look', animation: 'look', value: 0.5, mix: 1 }];

const events = { blink: {}, step: { int: 1 }, wave_end: { string: 'done' } };

const k = (time, value, curve = 'linear') => ({ time, value, curve });
const kxy = (time, x, y, curve = 'linear') => ({ time, x, y, curve });
const zeroOffsets = [];
const capeSway = (amount) => {
  // push the bottom row (hull indices 4..7 → bottom right→left: 4=(2,2)? we use rows>=2) sideways
  const off = new Array(verts2.length).fill(0);
  for (let i = 0; i < order.length; i++) {
    const old = order[i];
    const r = Math.floor(old / cols);
    const f = r / (rows - 1);
    off[i * 2 + 1] = +(amount * f * f).toFixed(2); // y in bone space = sideways
  }
  return off;
};

const animations = {
  idle: {
    duration: 2,
    bones: {
      body: { scale: [kxy(0, 1, 1, bez), kxy(1, 1.04, 0.97, bez), kxy(2, 1, 1, bez)] },
      head: { rotate: [k(0, 0, bez), k(1, 6, bez), k(2, 0, bez)] },
      hips: { translate: [kxy(0, 0, 0, bez), kxy(1, 0, -6, bez), kxy(2, 0, 0, bez)] },
      hand_target: { translate: [kxy(0, 0, 0, bez), kxy(1, 5, 10, bez), kxy(2, 0, 0, bez)] },
      arm2_upper: { rotate: [k(0, 0, bez), k(1, -8, bez), k(2, 0, bez)] },
    },
    slots: {
      eye: { attachment: [{ time: 0, name: 'open' }, { time: 1.4, name: 'closed' }, { time: 1.55, name: 'open' }] },
      cape: { deform: { cape: [{ time: 0, offsets: zeroOffsets, curve: bez }, { time: 1, offsets: capeSway(18), curve: bez }, { time: 2, offsets: zeroOffsets, curve: bez }] } },
    },
    path: { tail: { position: [k(0, 0, bez), k(1, 0.08, bez), k(2, 0, bez)] } },
    sliders: { look: [{ time: 0, value: 0.5, mix: 1, curve: bez }, { time: 0.7, value: 1, mix: 1, curve: bez }, { time: 1.4, value: 0, mix: 1, curve: bez }, { time: 2, value: 0.5, mix: 1, curve: bez }] },
    events: [{ time: 1.4, name: 'blink' }],
  },
  // pose library for the slider: value 0 = look left, 1 = look right
  look: {
    duration: 1,
    bones: { eye_follow: { translate: [kxy(0, 0, 6), kxy(1, 0, -6)] } },
    slots: {},
  },
  // Brief head and torso tilt with a warm tint on an additive track.
  flinch: {
    duration: 0.4,
    bones: {
      body: { rotate: [k(0, 0, bez), k(0.08, -6, bez), k(0.4, 0, bez)] },
      head: { rotate: [k(0, 0, bez), k(0.1, -12, bez), k(0.4, 0, bez)] },
    },
    slots: Object.fromEntries(['body', 'head', 'arm_upper', 'arm_lower', 'hand', 'arm2_upper', 'arm2_lower'].map((s) => [s, { dark: [{ time: 0, color: '#000000', curve: 'linear' }, { time: 0.05, color: '#ff5050', curve: 'linear' }, { time: 0.25, color: '#000000', curve: 'linear' }] }])),
    physics: { 'antenna-phys': [{ time: 0, mix: 1, reset: true, curve: 'linear' }] },
  },
  wave: {
    duration: 1.2,
    bones: {
      hand_target: { translate: [kxy(0, 0, 0, bez), kxy(0.3, 20, 130, bez), kxy(0.55, 60, 150, bez), kxy(0.8, 20, 130, bez), kxy(1.2, 0, 0, bez)] },
      head: { rotate: [k(0, 0, bez), k(0.4, -10, bez), k(1.2, 0, bez)], shear: [kxy(0, 0, 0), kxy(0.4, 8, 0, bez), kxy(1.2, 0, 0, bez)] },
    },
    slots: {
      glow: {
        color: [{ time: 0, color: '#ffffff00', curve: bez }, { time: 0.5, color: '#ffffffff', curve: bez }, { time: 1.2, color: '#ffffff00', curve: bez }],
        sequence: [{ time: 0.2, mode: 'loop', index: 0, delay: 0.1 }, { time: 1.0, mode: 'hold', index: 0, delay: 0 }],
      },
    },
    drawOrder: [{ time: 0.3, order: ['glow', 'cape', 'tail1', 'tail2', 'tail3', 'tail4', 'arm2_upper', 'arm2_lower', 'body', 'torso_bounds', 'eye', 'head', 'arm_upper', 'arm_lower', 'hand', 'hand_marker', 'antenna', 'horn', 'tailpath'] }, { time: 0.9, order: null }],
    ik: { 'arm-ik': [{ time: 0, mix: 1, bendPositive: false, curve: 'linear' }, { time: 0.3, mix: 1, bendPositive: true, curve: 'linear' }] },
    events: [{ time: 0.55, name: 'step', int: 1 }, { time: 1.2, name: 'wave_end', string: 'done' }],
  },
  fade: {
    duration: 1,
    bones: {},
    slots: Object.fromEntries(['body', 'head', 'eye', 'arm_upper', 'arm_lower', 'hand', 'arm2_upper', 'arm2_lower', 'cape', 'tail1', 'tail2', 'tail3', 'tail4'].map((s) => [s, { color: [{ time: 0, color: '#ffffffff', curve: bez }, { time: 1, color: '#ffffff00', curve: bez }] }])),
  },
};

const data = { version: 1, name: 'sample', fps: 30, bones, slots, attachments, skins, skinRig, images, ik, transform, path, physics, sliders, events, animations };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(data, null, 1));
console.log('wrote', out, `${(JSON.stringify(data).length / 1024).toFixed(1)} KB`);
void lin;
