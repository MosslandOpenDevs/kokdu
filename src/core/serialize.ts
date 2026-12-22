import { emptySkeleton, type SkeletonData, type StateData } from './types';

export function serializeSkeleton(data: SkeletonData, pretty = true): string {
  return JSON.stringify(data, null, pretty ? 2 : 0);
}

/** Parse and normalize a Skel JSON document, filling defaults for missing fields. */
function normalizeStates(states: Record<string, Partial<StateData>> | undefined, defaultTrack: number): Record<string, StateData> {
  return Object.fromEntries(
    Object.entries(states ?? {}).map(([sn, st]) => [
      sn,
      {
        animation: st.animation ?? st.blend?.animations[0]?.animation ?? '',
        loop: st.loop ?? true,
        track: st.track ?? defaultTrack,
        ...(st.mixBlend === 'add' ? { mixBlend: 'add' as const } : {}),
        ...(st.speed !== undefined && st.speed !== 1 ? { speed: st.speed } : {}),
        ...(st.skin !== undefined ? { skin: st.skin } : {}),
        ...(st.pingPong ? { pingPong: true } : {}),
        ...(st.blend ? { blend: st.blend } : {}),
        ...(st.actions ? { actions: st.actions } : {}),
      },
    ]),
  );
}

export function parseSkeleton(json: string | object): SkeletonData {
  const raw = (typeof json === 'string' ? JSON.parse(json) : json) as Partial<SkeletonData>;
  if (raw.version !== 1) throw new Error(`Unsupported skel version: ${String(raw.version)}`);
  const base = emptySkeleton(raw.name ?? 'untitled');
  const data: SkeletonData = {
    ...base,
    ...raw,
    version: 1,
    fps: raw.fps ?? 30,
    bones: (raw.bones ?? base.bones).map((b) => ({
      name: b.name,
      parent: b.parent ?? null,
      length: b.length ?? 0,
      x: b.x ?? 0,
      y: b.y ?? 0,
      rotation: b.rotation ?? 0,
      scaleX: b.scaleX ?? 1,
      scaleY: b.scaleY ?? 1,
      ...(b.shearX ? { shearX: b.shearX } : {}),
      ...(b.shearY ? { shearY: b.shearY } : {}),
      ...(b.color ? { color: b.color } : {}),
      ...(b.inheritRotation === false ? { inheritRotation: false } : {}),
      ...(b.inheritScale === false ? { inheritScale: false } : {}),
    })),
    slots: (raw.slots ?? []).map((s) => ({
      name: s.name,
      bone: s.bone,
      attachment: s.attachment ?? null,
      ...(s.color ? { color: s.color } : {}),
      ...(s.darkColor && !/^#0{6}([0-9a-fA-F]{2})?$/.test(s.darkColor) ? { darkColor: s.darkColor } : {}),
      ...(s.blend && s.blend !== 'normal' ? { blend: s.blend } : {}),
    })),
    attachments: raw.attachments ?? {},
    skins: raw.skins ?? {},
    images: raw.images ?? {},
    ...(raw.parts ? { parts: { ...(raw.parts.source ? { source: raw.parts.source } : {}), items: (raw.parts.items ?? []).map((p) => ({ ...p, parent: p.parent ?? null })) } } : {}),
    ...(raw.reactions && Object.keys(raw.reactions).length ? { reactions: raw.reactions } : {}),
    ik: (raw.ik ?? []).map((c) => ({
      name: c.name,
      bones: c.bones ?? [],
      target: c.target,
      bendPositive: c.bendPositive ?? true,
      mix: c.mix ?? 1,
      stretch: c.stretch ?? false,
      softness: c.softness ?? 0,
    })),
    transform: (raw.transform ?? []).map((c) => ({
      name: c.name,
      bones: c.bones ?? [],
      target: c.target,
      rotateMix: c.rotateMix ?? 1,
      translateMix: c.translateMix ?? 1,
      scaleMix: c.scaleMix ?? 1,
      offsetRotation: c.offsetRotation ?? 0,
      offsetX: c.offsetX ?? 0,
      offsetY: c.offsetY ?? 0,
      offsetScaleX: c.offsetScaleX ?? 0,
      offsetScaleY: c.offsetScaleY ?? 0,
      ...(c.local ? { local: true } : {}),
      ...(c.relative ? { relative: true } : {}),
      ...(c.shearMix ? { shearMix: c.shearMix } : {}),
      ...(c.limits ? { limits: c.limits } : {}),
    })),
    path: (raw.path ?? []).map((c) => ({
      name: c.name,
      bones: c.bones ?? [],
      target: c.target,
      positionMode: c.positionMode ?? 'percent',
      spacingMode: c.spacingMode ?? 'length',
      rotateMode: c.rotateMode ?? 'tangent',
      offsetRotation: c.offsetRotation ?? 0,
      position: c.position ?? 0,
      spacing: c.spacing ?? 0,
      rotateMix: c.rotateMix ?? 1,
      translateMix: c.translateMix ?? 1,
    })),
    physics: (raw.physics ?? []).map((c) => ({
      name: c.name,
      bone: c.bone,
      x: c.x ?? 0,
      y: c.y ?? 0,
      rotate: c.rotate ?? 1,
      inertia: c.inertia ?? 0.5,
      strength: c.strength ?? 0.12,
      damping: c.damping ?? 0.85,
      mass: c.mass ?? 1,
      wind: c.wind ?? 0,
      gravity: c.gravity ?? 0,
      mix: c.mix ?? 1,
      limit: c.limit ?? 60,
    })),
    distance: (raw.distance ?? []).map((c) => ({ name: c.name, bone: c.bone, target: c.target, distance: c.distance ?? 100, mode: c.mode ?? 'exact', mix: c.mix ?? 1 })),
    sliders: (raw.sliders ?? []).map((c) => ({ name: c.name, animation: c.animation, value: c.value ?? 0, mix: c.mix ?? 1 })),
    skinRig: raw.skinRig ?? {},
    stateMachines: Object.fromEntries(
      Object.entries(raw.stateMachines ?? {}).map(([n, m]) => [
        n,
        {
          initial: m.initial,
          states: normalizeStates(m.states, 0),
          transitions: (m.transitions ?? []).map((t) => ({ ...t, priority: t.priority ?? 0 })),
          ...(m.params ? { params: m.params } : {}),
          ...(m.layers
            ? {
                layers: Object.fromEntries(
                  Object.entries(m.layers).map(([ln, l], i) => [ln, { initial: l.initial, states: normalizeStates(l.states, i + 1), transitions: (l.transitions ?? []).map((t) => ({ ...t, priority: t.priority ?? 0 })) }]),
                ),
              }
            : {}),
        },
      ]),
    ),
    events: raw.events ?? {},
    animations: raw.animations ?? {},
  };
  for (const skin of [data.attachments, ...Object.values(data.skins)]) {
    for (const atts of Object.values(skin)) {
      for (const a of Object.values(atts)) {
        if (a.type === 'path') a.closed ??= false;
        if (a.type === 'clipping') {
          a.endSlot ??= null;
          if (!a.inverse) delete a.inverse;
        }
        if (a.type === 'point') {
          a.x ??= 0;
          a.y ??= 0;
          a.rotation ??= 0;
        }
        if ((a.type === 'region' || a.type === 'mesh') && a.sequence) {
          a.sequence.images ??= [];
          a.sequence.setupIndex ??= 0;
        }
      }
    }
  }
  const byTime = (a: { time: number }, b: { time: number }) => a.time - b.time;
  for (const anim of Object.values(data.animations)) {
    anim.bones ??= {};
    anim.slots ??= {};
    anim.duration ??= 1;
    for (const tl of Object.values(anim.bones)) {
      tl.rotate?.sort(byTime);
      tl.translate?.sort(byTime);
      tl.scale?.sort(byTime);
      tl.shear?.sort(byTime);
    }
    for (const tl of Object.values(anim.slots)) {
      tl.attachment?.sort(byTime);
      tl.color?.sort(byTime);
      tl.dark?.sort(byTime);
      tl.sequence?.sort(byTime);
      for (const keys of Object.values(tl.deform ?? {})) keys.sort(byTime);
    }
    for (const keys of Object.values(anim.sliders ?? {})) keys.sort(byTime);
    for (const keys of Object.values(anim.physics ?? {})) keys.sort(byTime);
    for (const keys of Object.values(anim.distance ?? {})) keys.sort(byTime);
    for (const keys of Object.values(anim.ik ?? {})) keys.sort(byTime);
    for (const keys of Object.values(anim.transform ?? {})) keys.sort(byTime);
    for (const tl of Object.values(anim.path ?? {})) {
      tl.position?.sort(byTime);
      tl.spacing?.sort(byTime);
      tl.mix?.sort(byTime);
    }
    anim.drawOrder?.sort(byTime);
    anim.events?.sort(byTime);
  }
  return data;
}
