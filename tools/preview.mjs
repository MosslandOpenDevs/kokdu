// Render the setup pose and selected frames, then package the standalone preview.
import fs from 'node:fs';
import path from 'node:path';

function savePng(directory, name, canvas) {
  fs.writeFileSync(path.join(directory, name), canvas.toBuffer('image/png'));
}

/** Compare premultiplied colour and alpha, ignoring nearly transparent pixels. */
export function setupDifference(drawn, expected) {
  let texels = 0;
  let error = 0;
  let changed = 0;
  for (let i = 0; i < drawn.length; i += 4) {
    const alpha = drawn[i + 3];
    const reference = expected[i + 3];
    if (alpha < 8 && reference < 8) continue;
    let worst = 0;
    for (let channel = 0; channel < 4; channel++) {
      const gap = channel === 3
        ? Math.abs(alpha - reference)
        : Math.abs(drawn[i + channel] * alpha - expected[i + channel] * reference) / 255;
      error += gap / 4;
      worst = Math.max(worst, gap);
    }
    texels++;
    if (worst > 24) changed++;
  }
  return {
    texels,
    mean_error: Number((error / texels).toFixed(3)),
    changed,
    changed_ratio: Number((changed / texels).toFixed(5)),
  };
}

function contactSheet(skel, paint, [width, height], moments, zoom, [x, y, w, h]) {
  const cellWidth = Math.round(w * zoom);
  const cellHeight = Math.round(h * zoom);
  const sheet = skel.newCanvas(cellWidth * moments.length, cellHeight);
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#e9ebef';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.fillStyle = '#233044';
  ctx.font = '14px Arial';

  moments.forEach(([clip, time], index) => {
    const left = index * cellWidth;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 0, cellWidth, cellHeight);
    ctx.clip();
    ctx.setTransform(zoom, 0, 0, -zoom, left + (width / 2 - x) * zoom, (height / 2 - y) * zoom);
    paint(ctx, clip, time);
    ctx.restore();
    ctx.fillText(`${clip} ${time.toFixed(2)}s`, left + 8, 18);
  });
  return sheet;
}

export async function renderChecks(skel, doc, { source, rig }, directory) {
  const [width, height] = source.size;
  const paint = await skel.painter(doc);
  function setupPose(showRig) {
    const canvas = skel.newCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (showRig) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.setTransform(1, 0, 0, -1, width / 2, height / 2);
    paint(ctx);
    if (showRig) skel.drawRig(ctx, doc);
    return canvas;
  }

  const rest = setupPose(false);
  savePng(directory, 'setup.png', rest);
  savePng(directory, 'rig.png', setupPose(true));
  const drawn = rest.getContext('2d').getImageData(0, 0, width, height).data;
  const expected = skel.readPng(fs.readFileSync(path.join(directory, 'reassembled.png')));

  // Body samples use fractions of each clip. Facial samples use seconds.
  const available = ([clip]) => clip in doc.animations;
  const body = [
    ['idle', 0.5], ['wave', 0.45], ['head_tilt', 0.35],
    ['cheer', 0.5], ['slump', 0.6], ['flinch', 0.3],
  ].filter(available).map(([clip, fraction]) => [clip, doc.animations[clip].duration * fraction]);
  const face = [
    ['idle', 0], ['blink', 0.09], ['talk', 0.15], ['look_left', 0], ['look_right', 0],
  ].filter(available);
  const { head, head_top: top } = rig.joints;
  const size = head[1] - top[1];
  const bodyView = [-0.1 * width, -0.16 * height, 1.2 * width, 1.32 * height];
  const faceView = [head[0] - 0.85 * size, top[1] - 0.12 * size, 1.7 * size, 1.45 * size];
  savePng(directory, 'frames_body.png', contactSheet(skel, paint, source.size, body, 0.5, bodyView));
  savePng(directory, 'frames_face.png', contactSheet(skel, paint, source.size, face, 1.1, faceView));
  return setupDifference(drawn, expected.data);
}

// Keep the display name in the document. Only the file stem needs filesystem rules.
function characterFile(name) {
  const stem = name.trim()
    .replace(/[\s<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/^\.+|\.+$/g, '');
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem);
  return `${reserved ? '_' : ''}${stem || 'character'}.skel.json`;
}

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, (char) => entities[char]);
}

export function writePreview(skel, doc, out) {
  const file = characterFile(doc.name);
  const json = skel.toJson(doc);
  const build = path.basename(skel.browserBuild);
  fs.writeFileSync(path.join(out, file), json);
  fs.copyFileSync(skel.browserBuild, path.join(out, build));

  const template = fs.readFileSync(new URL('./player.html', import.meta.url), 'utf8');
  const overlay = fs.readFileSync(new URL('./rig-view.mjs', import.meta.url), 'utf8');
  const fields = {
    NAME: escapeHtml(doc.name),
    FILE: escapeHtml(file),
    BUILD: escapeHtml(build),
    DOCUMENT: json.replace(/</g, '\\u003c'),
    RIGVIEW: overlay.replace(/^export /m, ''),
  };
  const page = template.replace(/\{\{(\w+)\}\}/g, (token, key) => fields[key] ?? token);
  fs.writeFileSync(path.join(out, 'index.html'), page);
  return file;
}
