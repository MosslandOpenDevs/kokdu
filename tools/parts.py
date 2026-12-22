"""Original-resolution parts from one illustration and its Ming-Image Design-Layer layers.

usage   parts.py <sample dir> <out dir>
reads   <sample dir>/sample.json, the source illustration and the Ming layers (front to back)
writes  <out dir>/parts/<part>.png, <out dir>/parts.json, <out dir>/checks/*.png

The Ming layers are smaller than the illustration and their colours drift, so they are used for two
things only: where each part lies, and what the covered surfaces look like. Every texel that is
visible in the illustration is taken from the illustration.

  outline   the silhouette comes from the illustration itself (its alpha, or its contrast against a
            plain background), not from the enlarged Ming alpha
  visible   a part owns a texel when the parts in front of it let more than half of it through;
            those texels are the illustration's
  covered   the rest of the part is the Ming layer, enlarged and pulled to the colour the
            illustration has around the covered area
  check     the parts are put back together and compared with the illustration
"""
import json
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd


@dataclass
class Part:
    """One named part at source resolution, before trimming transparent borders."""
    name: str
    file: str
    layer: np.ndarray
    alpha: np.ndarray


def load(path, size=None):
    with Image.open(path) as image:
        rgba = image.convert('RGBA')
    if size and rgba.size != size:
        rgba = rgba.resize(size, Image.LANCZOS)
    return np.asarray(rgba, np.float32)


def smooth(low, high, values):
    fraction = np.clip((values - low) / (high - low), 0, 1)
    return fraction * fraction * (3 - 2 * fraction)


def masked_average(values, weights, sigma):
    """Spread measured colours over nearby pixels and return the local weight of the samples."""
    def blur(array):
        return nd.gaussian_filter(array, (sigma, sigma) + (0,) * (array.ndim - 2))

    reach = blur(weights)
    average = blur(values * weights[..., None]) / np.maximum(reach, 1e-5)[..., None]
    return average, reach


def remove_background(rgb, background, alpha):
    """Recover the foreground colour at the edge, borrowing a nearby pixel for faint edges."""
    known = alpha >= .4
    foreground = (rgb - (1 - alpha[..., None]) * background) / np.maximum(alpha, .4)[..., None]
    clean = np.where(known[..., None], np.clip(foreground, 0, 255), rgb)
    rows, cols = nd.distance_transform_edt(~known, return_distances=False, return_indices=True)
    return np.where(known[..., None], clean, clean[rows, cols])


def silhouette(source, union):
    """Measure the outline at source resolution and recover colours without the background."""
    rgb = source[..., :3]
    if source[..., 3].min() < 250:
        return source[..., 3] / 255, rgb, None

    inside = union > .5
    background_mask = ~nd.binary_dilation(union > .02, iterations=8)
    if not background_mask.any():
        background_mask = union <= .02
    if not background_mask.any():
        raise ValueError('The opaque source needs a visible plain background around the figure')
    background, reach = masked_average(rgb, background_mask.astype(np.float32), 40)
    background = np.where(reach[..., None] > 1e-3, background, np.median(rgb[background_mask], axis=0))
    contrast = np.linalg.norm(rgb - background, axis=2)
    near = inside | (nd.distance_transform_edt(~inside) <= 4)
    deep = nd.distance_transform_edt(inside) > 4

    # Fall back to Ming's alpha where the original outline has too little contrast.
    peak = nd.maximum_filter(contrast, size=9)
    coverage = np.clip(contrast / np.maximum(.9 * peak, 1), 0, 1)
    coverage = np.where(peak < 40, union, coverage)
    solid = deep | (near & (coverage > .5))
    solid |= nd.binary_fill_holes(solid) & inside
    labels, _ = nd.label(solid)
    keep = np.unique(labels[deep])
    solid = np.isin(labels, keep[keep > 0])

    depth = nd.distance_transform_edt(solid)
    border = nd.binary_dilation(solid, iterations=2) & near
    alpha = np.where(border, coverage, 0).astype(np.float32)
    alpha = np.where(solid & (depth <= 1.5), np.maximum(coverage, .5), alpha)
    inner_edge = solid & (depth > 1.5) & (depth <= 2.5)
    alpha = np.where(inner_edge, np.maximum(coverage, nd.maximum_filter(coverage, size=3)), alpha)
    alpha = np.where(solid & (depth > 2.5), 1, alpha).astype(np.float32)
    return alpha, remove_background(rgb, background, alpha), background


def match_colours(part, visible, silhouette_alpha, clean):
    """Match the hidden part to the source using colour differences on shared visible pixels."""
    model = part.layer[..., :3]
    shared = visible & (part.alpha > .9) & (part.layer[..., 3] > 250) & (silhouette_alpha >= .98)
    samples = nd.binary_erosion(shared, iterations=2)
    if samples.sum() <= 50:
        return model, None
    weights = samples.astype(np.float32)
    difference = clean - model
    local, trust = masked_average(difference, weights, 8)
    wide, _ = masked_average(difference, weights, 40)
    blend = np.clip(4 * trust, 0, 1)[..., None]
    corrected = np.clip(model + wide + (local - wide) * blend, 0, 255)
    return corrected, float(np.abs(difference)[samples].mean())


def assign_outline_pixels(parts, silhouette_alpha, clean, reach=3, limit=30):
    """Restore stray outline pixels to the front part before moving the parts apart."""
    moved = {}
    blurred_source = nd.gaussian_filter(clean, (1, 1, 0))
    for index, part in enumerate(parts[1:], start=1):
        front_parts = parts[:index]
        front_alphas = [front.alpha for front in front_parts]
        through = np.prod([1 - alpha for alpha in front_alphas], axis=0)
        occluded = through < .5
        if not occluded.any():
            continue

        distance, (row, col) = nd.distance_transform_edt(~occluded, return_indices=True)
        expected, _ = match_colours(part, through > .5, silhouette_alpha, clean)
        difference = np.abs(blurred_source - nd.gaussian_filter(expected, (1, 1, 0))).max(2)
        candidates = (through >= .5) & (part.alpha > .5) & (part.layer[..., 3] > 250) & (distance <= reach)
        mismatch = candidates & (difference > limit)
        labels, count = nd.label(mismatch)
        if not count:
            continue

        # Only transfer connected regions that touch the front part.
        touching = np.unique(labels[mismatch & (distance <= 1.5)])
        outline = np.isin(labels, touching[touching > 0])
        outline = nd.binary_dilation(outline) & candidates & (difference > limit / 3)
        owner = np.argmax(np.stack(front_alphas) > .5, axis=0)[row, col]
        for front_index, front in enumerate(front_parts):
            take = outline & (owner == front_index)
            if take.any():
                front.alpha = np.maximum(front.alpha, silhouette_alpha * take)
                moved[front.name] = moved.get(front.name, 0) + int(take.sum())
    return moved


def two_sides(alpha):
    """Left and right halves of a layer that holds a pair (arms, legs, eyes)."""
    mask = alpha > .3
    labels, count = nd.label(mask)
    sizes = nd.sum(mask, labels, range(1, count + 1)) if count else []
    order = np.argsort(sizes)[::-1]
    xs = np.arange(alpha.shape[1])
    if count >= 2 and sizes[order[1]] > .05 * sizes[order[0]]:
        first = labels == order[0] + 1
        second = labels == order[1] + 1
        if np.nonzero(first)[1].mean() > np.nonzero(second)[1].mean():
            first, second = second, first
        left = nd.distance_transform_edt(~first) <= nd.distance_transform_edt(~second)
    else:
        # A touching pair splits at the thinnest column in its middle third.
        columns = mask.sum(0)
        occupied = np.flatnonzero(columns)
        x0, x1 = occupied.min(), occupied.max()
        third = (x1 - x0) // 3
        cut = x0 + third + int(np.argmin(columns[x0 + third:x1 - third + 1]))
        left = np.broadcast_to(xs <= cut, alpha.shape)
    return left, ~left


def fringe(rgba, reach=8):
    """Empty texels beside the part take the colour of the closest painted one, so a renderer that
    blends neighbouring texels does not pull black into the edge."""
    painted = rgba[..., 3] > 0
    if not painted.any():
        return rgba
    far, (row, col) = nd.distance_transform_edt(~painted, return_indices=True)
    out = rgba.copy()
    out[..., :3] = np.where((far <= reach)[..., None], rgba[row, col, :3], 0)
    return out


def centreline(mask, toward, step=4):
    """Points down the middle of a limb, starting at the end nearer `toward`, with half-widths and lengths."""
    ys, xs = np.nonzero(mask)
    points = np.c_[xs, ys].astype(np.float64)
    if len(points) < 2:
        raise ValueError('Too few pixels to estimate a limb axis')
    centroid = points.mean(0)
    axis = np.linalg.eigh(np.cov((points - centroid).T))[1][:, 1]
    along = (points - centroid) @ axis
    if np.hypot(*(points[np.argmin(along)] - toward)) > np.hypot(*(points[np.argmax(along)] - toward)):
        axis, along = -axis, -along
    across = (points - centroid) @ np.array([-axis[1], axis[0]])
    sections = np.digitize(along, np.arange(along.min(), along.max() + step, step))
    centres, half_widths = [], []
    for section in np.unique(sections):
        selected = sections == section
        if selected.sum() >= 3:
            centres.append(points[selected].mean(0))
            half_widths.append((across[selected].max() - across[selected].min()) / 2)
    if len(centres) < 2:
        raise ValueError('The limb is too small to locate its joints')
    centres = np.array(centres)
    half_widths = nd.gaussian_filter1d(np.array(half_widths), 2)
    return centres, half_widths, np.r_[0, np.cumsum(np.hypot(*np.diff(centres, axis=0).T))]


def limb(mask, toward, depth):
    """Joints of an arm or a leg drawn as one piece: where it starts, bends, narrows and ends."""
    centres, half_widths, arc = centreline(mask, toward)
    length = arc[-1]

    def at(distance):
        return [float(np.interp(distance, arc, axis)) for axis in centres.T]

    upper = half_widths[(arc > .05 * length) & (arc < .25 * length)]
    # A short limb may have no sampled section in its upper quarter.
    thick = float(np.median(upper if upper.size else half_widths))
    start = min(depth * thick, .2 * length)
    # The wrist or the ankle is the first place past the middle where the limb stops getting thinner.
    first, last = np.searchsorted(arc, [.6 * length, .93 * length])
    narrow = .8 * length
    for index in range(max(first, 1), min(last, len(half_widths) - 1)):
        if half_widths[index] <= half_widths[index - 1] and half_widths[index] < half_widths[index + 1]:
            narrow = arc[index]
            break
    start_point, end_point = np.array(at(start)), np.array(at(narrow))
    chord = end_point - start_point
    between = (arc > start) & (arc < narrow)
    offsets = centres[between] - start_point
    deviation = np.abs(offsets[:, 0] * chord[1] - offsets[:, 1] * chord[0]) / max(np.hypot(*chord), 1)
    bend = (start + narrow) / 2
    if deviation.size and deviation.max() > .06 * np.hypot(*chord):
        bend = arc[between][np.argmax(deviation)]
    bend = float(np.clip(bend, start + .3 * (narrow - start), start + .7 * (narrow - start)))
    return {'start': at(start), 'bend': at(bend), 'narrow': at(narrow), 'tip': at(length), 'thick': round(thick, 1)}


def hair_joints(masks, head_bounds, chin_x):
    """Find side buns and hanging locks that can move independently of the head."""
    joints = {}
    hx0, hy0, hx1, hy1 = head_bounds
    head_height = hy1 - hy0
    xs = np.arange(masks['head'].shape[1])[None, :]
    ys = np.arange(masks['head'].shape[0])[:, None]
    if 'hair_back' in masks:                          # hair that reaches past the sides of the head: buns, tails
        for side, beyond in (('l', xs < hx0), ('r', xs >= hx1)):
            lobe = masks['hair_back'] & beyond
            labels, count = nd.label(lobe)
            if not count:
                continue
            sizes = nd.sum(lobe, labels, range(1, count + 1))
            lobe = labels == 1 + int(np.argmax(sizes))
            if lobe.sum() < .01 * masks['hair_back'].sum():
                continue
            rows_y, cols_x = np.nonzero(lobe)
            inner = hx0 + .05 * (hx1 - hx0) if side == 'l' else hx1 - .05 * (hx1 - hx0)
            joints[f'bun_{side}'] = [float(inner), float(rows_y.mean())]
            joints[f'bun_tip_{side}'] = [float(cols_x.min() if side == 'l' else cols_x.max()), float(rows_y.mean())]
    if 'hair_front' in masks:                         # locks that hang below the middle of the head
        hang = masks['hair_front'] & (ys > (hy0 + hy1) / 2)
        labels, count = nd.label(hang)
        for component in range(1, count + 1):
            rows_y, cols_x = np.nonzero(labels == component)
            if rows_y.size < 150 or rows_y.max() - rows_y.min() < .12 * head_height:
                continue
            side = 'l' if cols_x.mean() < chin_x else 'r'
            rows = rows_y.max() - rows_y.min()
            joints[f'lock_{side}'] = [float(cols_x[rows_y < rows_y.min() + .1 * rows + 1].mean()), float(rows_y.min())]
            joints[f'lock_tip_{side}'] = [float(cols_x[rows_y > rows_y.max() - .1 * rows - 1].mean()), float(rows_y.max())]
    return joints


def rig_hints(textures):
    """Where the joints of a standing figure are, read off the parts. Source texels, y down."""
    masks = {part_name: texture[..., 3] > 128 for part_name, texture in textures.items()}
    bounds = {}
    for part_name, opaque in masks.items():
        ys, xs = np.nonzero(opaque)
        if not xs.size:
            raise ValueError(f'No opaque pixels for joint estimation in "{part_name}"')
        bounds[part_name] = [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]
    joints = {}
    _, hy0, _, hy1 = bounds['head']
    head_height = hy1 - hy0
    chin = masks['head'][hy1 - max(1, head_height // 4):hy1]
    chin_x = float(np.nonzero(chin)[1].mean())
    tx0, ty0, tx1, ty1 = bounds['torso']
    waist = masks['torso'][ty1 - max(1, (ty1 - ty0) // 5):ty1]
    waist_x = float(np.nonzero(waist)[1].mean())
    hips_y = (bounds['skirt'][1] + ty1) / 2 if 'skirt' in bounds else ty1 - .1 * (ty1 - ty0)
    joints['hips'] = [waist_x, float(hips_y)]
    joints['neck'] = [chin_x, hy1 + .03 * head_height]
    joints['head'] = [chin_x, hy1 - .1 * head_height]
    top = min(bounds[part_name][1] for part_name in bounds if part_name in ('head', 'hair_front', 'hair_back'))
    joints['head_top'] = [chin_x, float(top)]
    torso_centre = np.array([(tx0 + tx1) / 2, (ty0 + ty1) / 2])
    limbs = [
        ('arm', torso_centre, 1.0, ('shoulder', 'elbow', 'wrist', 'hand')),
        ('leg', np.array(joints['hips']), .5, ('hip', 'knee', 'ankle', 'toe')),
    ]
    for side in 'lr':
        for part, toward, depth, names in limbs:
            key = f'{part}_{side}'
            if key not in masks:
                continue
            try:
                points = limb(masks[key], toward, depth)
            except ValueError as error:
                raise ValueError(f'{key}: {error}') from error
            for name, point in zip(names, ('start', 'bend', 'narrow', 'tip')):
                joints[f'{name}_{side}'] = points[point]
    for part_name, (left, top, right, bottom) in bounds.items():
        if part_name.split('_')[0] in ('eye', 'brow', 'mouth'):
            joints[part_name] = [(left + right) / 2, (top + bottom) / 2]
    joints.update(hair_joints(masks, bounds['head'], chin_x))
    if 'skirt' in bounds:
        x0, y0, x1, y1 = bounds['skirt']
        width, height = x1 - x0, y1 - y0
        for side, x, sign in (('l', x0, 1), ('r', x1, -1)):
            joints[f'skirt_{side}'] = [x + sign * .3 * width, y0 + .25 * height]
            joints[f'skirt_tip_{side}'] = [x + sign * .14 * width, y0 + .95 * height]
    floor = max(rect[3] for rect in bounds.values())
    for name, point in joints.items():
        if not np.isfinite(point).all():
            raise ValueError(f'Cannot estimate finite coordinates for joint "{name}"')
    return {
        'floor': int(floor),
        'centre': round(joints['hips'][0], 1),
        'joints': {name: [round(x, 1), round(y, 1)] for name, (x, y) in joints.items()},
    }


def to_image(rgba):
    return Image.fromarray(np.rint(rgba).clip(0, 255).astype(np.uint8), 'RGBA')


def stack(layers):
    """Layers laid over one another, the first at the back. Straight-alpha RGBA in and out."""
    colour = np.zeros(layers[0].shape[:2] + (3,), np.float32)      # premultiplied while stacking
    cover = np.zeros(layers[0].shape[:2], np.float32)
    for layer in layers:
        alpha = layer[..., 3] / 255
        colour = layer[..., :3] * alpha[..., None] + colour * (1 - alpha[..., None])
        cover = alpha + cover * (1 - alpha)
    return np.dstack([colour / np.maximum(cover, 1e-4)[..., None], cover * 255])


def combined_alpha(alphas):
    return 1 - np.prod([1 - alpha for alpha in alphas], axis=0)


def align_outlines(alphas, silhouette_alpha):
    """Assign edge pixels to the nearest interior part and fill gaps between layers."""
    inside = silhouette_alpha >= .5
    depth = nd.distance_transform_edt(inside)
    edge = (inside & (depth <= 3)) | (~inside & (nd.distance_transform_edt(~inside) <= 3))
    core = inside & (depth > 3)
    distance, (row, col) = nd.distance_transform_edt(~core, return_indices=True)

    aligned = []
    for alpha in alphas:
        # For a narrow part, the nearest core pixel can belong to another layer.
        if not np.any(core & (alpha > .5)):
            aligned.append(np.minimum(alpha, silhouette_alpha))
            continue
        # A very thin tip may have no interior of its own.
        owner = np.where(distance <= 8, alpha[row, col] > .5, nd.maximum_filter(alpha, size=7) > .5)
        aligned.append(np.where(edge, silhouette_alpha * owner, alpha * (silhouette_alpha > 0)))

    lost = inside & (combined_alpha(aligned) < .5)
    if lost.any():
        reach = np.stack([nd.maximum_filter(alpha, size=25) for alpha in aligned])
        # Prefer the front layer if several layers reach the same pixel.
        priority = np.linspace(1e-3, 0, len(aligned))[:, None, None]
        nearest = np.argmax(reach + priority, axis=0)
        for i, alpha in enumerate(aligned):
            aligned[i] = np.where(lost & (nearest == i), silhouette_alpha, alpha)
    return aligned, int(lost.sum())


def active_layers(spec):
    """Check the final part names before loading or writing any images."""
    layers = [layer for layer in spec['layers'] if not layer.get('skip')]
    paired = {'arm', 'leg', 'eye', 'brow'}
    single = {'head', 'torso', 'hair_front', 'hair_back', 'skirt', 'eye', 'brow', 'mouth'}
    single.update(f'{part}_{side}' for part in paired for side in 'lr')
    seen = {}
    for layer in layers:
        name, split = layer['part'], layer.get('split')
        if split is not None:
            if split != 'lr' or name not in paired:
                raise ValueError(f'Unsupported split "{split}" for part "{name}"')
            names = [f'{name}_l', f'{name}_r']
        elif name in ('arm', 'leg'):
            raise ValueError(f'Use "split": "lr" for "{name}" or name each side "{name}_l" or "{name}_r"')
        elif name not in single:
            raise ValueError(f'Unsupported part "{name}" in sample.json')
        else:
            names = [name]
        for part in names:
            if part in seen:
                raise ValueError(f'Duplicate part "{part}" in {seen[part]} and {layer["file"]}')
            seen[part] = layer['file']
    missing = {'head', 'torso'} - seen.keys()
    if missing:
        raise ValueError(f'Missing required part(s): {", ".join(sorted(missing))}')
    return layers


def split_layers(layers, images, alphas):
    """Keep both halves of a paired layer together in the front-to-back order."""
    parts = []
    for layer, image, alpha in zip(layers, images, alphas, strict=True):
        name, file = layer['part'], layer['file']
        if not np.any(alpha > .5):
            raise ValueError(f'No opaque pixels in layer "{name}" from {file}')
        if layer.get('split') == 'lr':
            left, right = two_sides(alpha)
            parts.append(Part(f'{name}_l', file, image, alpha * left))
            parts.append(Part(f'{name}_r', file, image, alpha * right))
        else:
            parts.append(Part(name, file, image, alpha))
    return parts


def paint_part(part, visible, silhouette_alpha, clean):
    """Use source colours on exposed pixels and colour-matched Ming pixels under occluders."""
    model, drift = match_colours(part, visible, silhouette_alpha, clean)
    painted = part.layer[..., 3] > 128
    under = np.where(painted[..., None], model, clean)
    blend = np.clip(nd.gaussian_filter(visible.astype(np.float32), .5) * 2, 0, 1)[..., None]
    rgba = np.dstack([clean * blend + under * (1 - blend), part.alpha * 255])
    return rgba, painted, drift


def save_crop(path, rgba, padding=2):
    """Write a padded texture and return its rectangle in source coordinates."""
    height, width = rgba.shape[:2]
    ys, xs = np.nonzero(rgba[..., 3] > 0)
    x0, y0 = max(0, int(xs.min()) - padding), max(0, int(ys.min()) - padding)
    x1, y1 = min(width, int(xs.max()) + padding + 1), min(height, int(ys.max()) + padding + 1)
    to_image(fringe(rgba[y0:y1, x0:x1])).save(path, optimize=True)
    return [x0, y0, x1 - x0, y1 - y0]


def build_textures(parts, silhouette_alpha, clean):
    moved = assign_outline_pixels(parts, silhouette_alpha, clean)
    through = np.ones(silhouette_alpha.shape, np.float32)
    textures, details = {}, {}
    for part in parts:
        visible = through > .5
        through *= 1 - part.alpha
        rgba, painted, drift = paint_part(part, visible, silhouette_alpha, clean)
        textures[part.name] = rgba
        solid = part.alpha > .5
        if not solid.any():
            raise ValueError(f'No opaque pixels in part "{part.name}" from {part.file}')
        seen = int((solid & visible).sum())
        hidden = int((solid & ~visible).sum())
        details[part.name] = {
            'layer': part.file,
            'rect': None,
            'visible': seen,
            'covered': hidden,
            'covered_ratio': round(hidden / (seen + hidden), 4),
            'covered_without_paint': int((solid & ~visible & ~painted).sum()),
            'taken_from_behind': moved.get(part.name, 0),
            'ming_drift': None if drift is None else round(drift, 2),
        }
    return textures, details


def compare_source(source, assembled, silhouette_alpha, background, lost_count):
    if background is not None:
        alpha = assembled[..., 3:]
        flat = assembled[..., :3] * alpha / 255 + background * (1 - alpha / 255)
        diff = np.abs(flat - source[..., :3])
    else:
        weight = np.maximum(assembled[..., 3:], source[..., 3:]) / 255
        diff = np.abs(assembled - source) * weight

    area = silhouette_alpha > .02
    worst = diff.max(2)
    changed = (worst > 12)[area]
    check = {
        'texels': int((silhouette_alpha >= .5).sum()),
        'lost_before_fill': lost_count,
        'mean_error': round(float(diff[area].mean()), 3),
        'changed': int(changed.sum()),
        'changed_ratio': round(float(changed.mean()), 5),
        'alpha_error': round(float(np.abs(assembled[..., 3] / 255 - silhouette_alpha)[area].mean()), 4),
    }
    return check, worst


def on_background(rgba, colour):
    alpha = rgba[..., 3:] / 255
    rgb = rgba[..., :3] * alpha + np.array(colour) * (1 - alpha)
    return Image.fromarray(rgb.astype(np.uint8))


def draw_joints(image, joints):
    marks = image.convert('RGB')
    pen = ImageDraw.Draw(marks)
    links = [('hips', 'neck'), ('neck', 'head'), ('head', 'head_top')]
    paired = [
        ('shoulder', 'elbow'), ('elbow', 'wrist'), ('wrist', 'hand'),
        ('hip', 'knee'), ('knee', 'ankle'), ('ankle', 'toe'),
        ('bun', 'bun_tip'), ('lock', 'lock_tip'), ('skirt', 'skirt_tip'),
    ]
    for side in 'lr':
        links.extend((f'{start}_{side}', f'{end}_{side}') for start, end in paired)
    for start, end in links:
        if start in joints and end in joints:
            pen.line([tuple(joints[start]), tuple(joints[end])], fill=(0, 255, 160), width=3)
    for x, y in joints.values():
        pen.ellipse([x - 5, y - 5, x + 5, y + 5], fill=(255, 220, 0), outline=(0, 0, 0))
    return marks


def parts_sheet(textures, report):
    columns = 5
    rows = -(-len(report['parts']) // columns)
    width, height = (size // 2 for size in report['source']['size'])
    background = (38, 84, 150)
    sheet = Image.new('RGB', (columns * width, rows * height), background)
    for i, (name, details) in enumerate(report['parts'].items()):
        tile = on_background(textures[name], background).resize((width, height), Image.LANCZOS)
        label = f"{name}  covered {details['covered_ratio']:.0%}"
        ImageDraw.Draw(tile).text((6, 6), label, fill=(255, 255, 0))
        sheet.paste(tile, ((i % columns) * width, (i // columns) * height))
    return sheet


def save_checks(directory, assembled, worst, textures, report):
    to_image(assembled).save(directory / 'reassembled.png')
    dark = on_background(assembled, (30, 34, 44))
    dark.save(directory / 'reassembled_dark.png')
    error = np.clip(worst * 8, 0, 255)
    heatmap = np.dstack([error, error * .3, 255 - error]).astype(np.uint8)
    Image.fromarray(heatmap).save(directory / 'difference_x8.png')
    draw_joints(dark, report['rig']['joints']).save(directory / 'joints.png')
    parts_sheet(textures, report).save(directory / 'parts_sheet.png')


def main(sample_dir, out_dir):
    sample_dir, out_dir = Path(sample_dir), Path(out_dir)
    spec = json.loads((sample_dir / 'sample.json').read_text(encoding='utf-8'))
    layers = active_layers(spec)

    source = load(sample_dir / spec['source'])
    height, width = source.shape[:2]
    ming_dir = sample_dir / spec.get('ming', 'ming')
    with Image.open(ming_dir / layers[0]['file']) as first:
        native = first.size
    images = [load(ming_dir / layer['file'], (width, height)) for layer in layers]
    alphas = [smooth(.15, .85, image[..., 3] / 255) for image in images]

    outline, clean, background = silhouette(source, combined_alpha(alphas))
    alphas, lost_count = align_outlines(alphas, outline)
    parts = split_layers(layers, images, alphas)
    textures, details = build_textures(parts, outline, clean)
    order = [part.name for part in reversed(parts)]
    assembled = stack([textures[name] for name in order])
    check, worst = compare_source(source, assembled, outline, background, lost_count)

    report = {
        'name': spec['name'],
        'source': {'file': spec['source'], 'size': [width, height]},
        'ming': {'size': list(native), 'scale': [round(width / native[0], 4), round(height / native[1], 4)]},
        'order': order,
        'parts': details,
        'check': check,
        'rig': rig_hints(textures),
    }
    (out_dir / 'parts').mkdir(parents=True, exist_ok=True)
    (out_dir / 'checks').mkdir(exist_ok=True)
    for name, texture in textures.items():
        details[name]['rect'] = save_crop(out_dir / 'parts' / f'{name}.png', texture)
    summary = json.dumps(report, indent=1, ensure_ascii=False, allow_nan=False)
    (out_dir / 'parts.json').write_text(summary, encoding='utf-8')
    save_checks(out_dir / 'checks', assembled, worst, textures, report)
    print(summary)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    if len(sys.argv) != 3:
        raise SystemExit('usage: parts.py <sample dir> <out dir>')
    try:
        main(*sys.argv[1:])
    except (OSError, ValueError, KeyError) as error:
        raise SystemExit(f'parts.py: {error}') from None
