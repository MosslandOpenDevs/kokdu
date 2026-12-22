// Draws the rig over a character: the mesh triangles, how much of each triangle follows one bone, and the bones.
// The same code runs in the preview page and in Node, so the picture in checks/ is what the page shows.
//
// `context` must already map world coordinates (y up) to the canvas. `unit` is the size of one screen pixel in
// world units, so lines keep their thickness at any zoom.
export function drawRig(context, runtime, skeleton, { mesh = true, bones = true, follow = null, unit = 1 } = {}) {
  if (mesh || follow) for (const slot of skeleton.drawOrder) {
    const picture = skeleton.getAttachment(slot);
    if (picture?.type !== 'mesh') continue;
    const at = runtime.computeWorldVertices(skeleton, slot, picture), corners = picture.triangles;
    const trace = (i) => {
      context.moveTo(at[corners[i] * 2], at[corners[i] * 2 + 1]);
      context.lineTo(at[corners[i + 1] * 2], at[corners[i + 1] * 2 + 1]);
      context.lineTo(at[corners[i + 2] * 2], at[corners[i + 2] * 2 + 1]);
      context.closePath();
    };
    if (follow) {
      // A mesh without weights moves wholly with the bone its picture hangs on.
      const share = (vertex) => (picture.weights ? picture.weights[vertex]?.find((w) => w.bone === follow)?.weight ?? 0 : slot.bone.data.name === follow ? 1 : 0);
      for (let i = 0; i < corners.length; i += 3) {
        const amount = (share(corners[i]) + share(corners[i + 1]) + share(corners[i + 2])) / 3;
        if (amount < 0.01) continue;
        context.beginPath(); trace(i);
        context.fillStyle = `rgba(226, 54, 54, ${(0.12 + 0.68 * amount).toFixed(3)})`;
        context.fill();
      }
    }
    if (mesh) {
      context.beginPath();
      for (let i = 0; i < corners.length; i += 3) trace(i);
      context.lineWidth = unit; context.strokeStyle = 'rgba(24, 112, 224, 0.6)';
      context.stroke();
    }
  }
  if (bones) for (const bone of skeleton.bones) {
    const from = runtime.applyMat(bone.world, 0, 0), to = runtime.applyMat(bone.world, bone.data.length || 0, 0);
    const chosen = bone.data.name === follow;
    for (const [width, colour] of [[5, 'rgba(255, 255, 255, 0.9)'], [2.5, chosen ? '#e23636' : '#f08c00']]) {
      context.lineWidth = width * unit; context.lineCap = 'round'; context.strokeStyle = colour; context.fillStyle = colour;
      context.beginPath(); context.moveTo(from.x, from.y); context.lineTo(to.x, to.y); context.stroke();
      context.beginPath(); context.arc(from.x, from.y, (width / 2 + 2) * unit, 0, Math.PI * 2); context.fill();
    }
  }
}
