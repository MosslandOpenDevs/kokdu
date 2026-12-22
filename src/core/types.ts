// ---------------------------------------------------------------------------
// Skel data format (version 1)
// Coordinate system: Y up, rotation in degrees, counter-clockwise positive.
// Animation timelines store values RELATIVE to the setup pose
// (rotate: added, translate: added, scale: multiplied, deform: added).
// ---------------------------------------------------------------------------

export interface BoneData {
  name: string;
  parent: string | null;
  length: number;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  /** Shear in degrees (optional, default 0). */
  shearX?: number;
  shearY?: number;
  color?: string;
  /** Inherit the parent's world rotation (default true). */
  inheritRotation?: boolean;
  /** Inherit the parent's world scale (default true). */
  inheritScale?: boolean;
}

export type BlendMode = 'normal' | 'additive' | 'multiply' | 'screen';

export interface SlotData {
  name: string;
  bone: string;
  /** Attachment name visible in the setup pose, or null for none. */
  attachment: string | null;
  /** Tint as #rrggbb or #rrggbbaa. Default white, opaque. */
  color?: string;
  /** Additive "dark" tint (#rrggbb): out = tex.rgb * color + tex.a * dark. Default none (black). */
  darkColor?: string;
  blend?: BlendMode;
}

/** Frame-by-frame image sequence on a region/mesh attachment; all images should share the attachment size. */
export interface SequenceData {
  /** Image keys (into SkeletonData.images), in frame order. */
  images: string[];
  /** Frame shown in the setup pose. */
  setupIndex: number;
}

export interface RegionAttachment {
  type: 'region';
  /** Key into SkeletonData.images */
  image: string;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  sequence?: SequenceData;
}

/** One bone influence on a mesh vertex. x,y are in that bone's local space. */
export interface VertexWeight {
  bone: string;
  x: number;
  y: number;
  weight: number;
}

export interface MeshAttachment {
  type: 'mesh';
  image: string;
  width: number;
  height: number;
  /** Where the image rectangle sits in the slot bone's space; used to derive UVs for new vertices. */
  frame: { x: number; y: number; rotation: number; scaleX: number; scaleY: number };
  /** Vertex positions in the slot bone's local space: [x0, y0, x1, y1, ...] */
  vertices: number[];
  /** Texture coordinates, 0..1, same order as vertices (v = 0 is the image top). */
  uvs: number[];
  /** Triangle vertex indices. */
  triangles: number[];
  /** Number of hull vertices; the first `hull` vertices form the outline polygon in order. */
  hull: number;
  /** Forced edges as vertex index pairs [a0, b0, a1, b1, ...]; retriangulation keeps them as triangle edges (fold lines, joints). */
  edges?: number[];
  /** Per-vertex bone influences. When present, `vertices` is ignored for posing (kept for editing). */
  weights?: VertexWeight[][];
  /** Name of the mesh (same slot, default skin) whose geometry this mesh mirrors. */
  linkedTo?: string;
  sequence?: SequenceData;
}

/** Polygon used to clip everything drawn between this slot and `endSlot` (inclusive). */
export interface ClippingAttachment {
  type: 'clipping';
  /** Polygon vertices in the slot bone's local space. */
  vertices: number[];
  endSlot: string | null;
  /** Hide what is INSIDE the polygon instead of outside. */
  inverse?: boolean;
}

/** Polygon for hit testing / physics; never drawn by the runtime. */
export interface BoundingBoxAttachment {
  type: 'boundingbox';
  vertices: number[];
}

/** Smooth spline through anchor points (Catmull-Rom), used by path constraints. */
export interface PathAttachment {
  type: 'path';
  /** Anchor points in the slot bone's local space: [x0, y0, x1, y1, ...] */
  vertices: number[];
  closed: boolean;
}

/** A named position + rotation in the slot bone's space (markers, effect anchors); never drawn. */
export interface PointAttachment {
  type: 'point';
  x: number;
  y: number;
  rotation: number;
}

export type Attachment = RegionAttachment | MeshAttachment | ClippingAttachment | BoundingBoxAttachment | PathAttachment | PointAttachment;
export type VertexAttachment = MeshAttachment | ClippingAttachment | BoundingBoxAttachment | PathAttachment;

export function isVertexAttachment(a: Attachment | undefined | null): a is VertexAttachment {
  return !!a && a.type !== 'region' && a.type !== 'point';
}

/** attachments[slotName][attachmentName] */
export type SkinData = Record<string, Record<string, Attachment>>;

export interface ImageAsset {
  width: number;
  height: number;
  /** data: URL (embedded) or a path relative to the JSON file. May be a shared atlas page. */
  src: string;
  /** Sub-rectangle inside `src` (pixels) when the image lives in an atlas page. */
  region?: { x: number; y: number; w: number; h: number };
}

export interface IkConstraintData {
  name: string;
  /** One bone (aim) or two bones (parent, child) — the child must be a direct child of the parent. */
  bones: string[];
  /** Target bone whose origin the chain reaches for. */
  target: string;
  bendPositive: boolean;
  /** 0..1 */
  mix: number;
  /** Let the (2-bone) chain scale up to reach a far target. */
  stretch: boolean;
  /** Distance over which the chain eases to fully straight (2-bone). */
  softness: number;
}

export interface TransformConstraintData {
  name: string;
  bones: string[];
  target: string;
  rotateMix: number;
  translateMix: number;
  scaleMix: number;
  offsetRotation: number;
  offsetX: number;
  offsetY: number;
  offsetScaleX: number;
  offsetScaleY: number;
  /** Read the target's LOCAL transform instead of world (default false). */
  local?: boolean;
  /** Add the target's values (plus offsets) instead of replacing (default false). */
  relative?: boolean;
  /** Also copy the target's skew (shear), 0..1 (default 0). The bones' own shear is preserved either way. */
  shearMix?: number;
  /** Clamp the value read from the target (after offsets) before mixing: [min, max] per channel, in the constraint's space. */
  limits?: { x?: [number, number]; y?: [number, number]; rotation?: [number, number]; scaleX?: [number, number]; scaleY?: [number, number] };
}

export type DistanceMode = 'closer' | 'further' | 'exact';

/**
 * Keep a bone within / beyond / exactly at a world-space distance from a target bone by moving the
 * bone's origin along the line between them (children follow). `closer` caps the distance,
 * `further` enforces a minimum, `exact` pins it.
 */
export interface DistanceConstraintData {
  name: string;
  bone: string;
  target: string;
  /** World pixels. */
  distance: number;
  mode: DistanceMode;
  /** 0..1 (keyable via the distance:<name> track). */
  mix: number;
}

/**
 * Runtime secondary motion on one bone: the bone lags behind its animated pose like a
 * spring/pendulum. `x`, `y`, `rotate` are per-property mixes (0 = property untouched).
 */
export interface PhysicsConstraintData {
  name: string;
  bone: string;
  /** Translation mix along world X/Y. */
  x: number;
  y: number;
  /** Rotation mix (tip pendulum). */
  rotate: number;
  /** How much of the parent's movement carries over as lag, 0..1. */
  inertia: number;
  /** Pull back toward the animated pose (per-frame fraction at 60 fps, 0..1). */
  strength: number;
  /** Velocity retained per frame at 60 fps, 0..1. */
  damping: number;
  mass: number;
  /** World-space acceleration in px/s². */
  wind: number;
  gravity: number;
  /** Overall mix 0..1. */
  mix: number;
  /** Max rotation deviation (degrees). */
  limit: number;
}

/** Applies another animation at a keyable position; the value is 0..1 over that animation's duration. */
export interface SliderData {
  name: string;
  animation: string;
  value: number;
  mix: number;
}

/**
 * Declarative state machine (app-facing): states play animations on a track, transitions fire on
 * triggers, on animation completion, or when parameters satisfy a condition. Several machines can run
 * at once (e.g. "body" on track 0, "face" on track 1).
 */
export interface StateMachineData {
  /** State entered when the machine starts. */
  initial: string;
  states: Record<string, StateData>;
  transitions: TransitionData[];
  /** Parameter defaults (numbers, strings, booleans) the app can set at runtime. */
  params?: Record<string, number | string | boolean>;
  /**
   * Extra layers that run at the same time as the base layer (face, effects, breathing...). Each has its
   * own states/transitions, shares the machine's params and triggers, and plays on AnimationState track
   * = its index + 1 unless a state sets `track`. Later layers are applied on top.
   */
  layers?: Record<string, StateMachineLayerData>;
}

export interface StateMachineLayerData {
  initial: string;
  states: Record<string, StateData>;
  transitions: TransitionData[];
}

export interface StateData {
  /** Animation to play (the base animation of a blend state, see `blend`). */
  animation: string;
  loop?: boolean;
  /** Play forward then backward (with loop). Completion fires at the end of each pass. */
  pingPong?: boolean;
  /** AnimationState track (default 0). */
  track?: number;
  mixBlend?: 'replace' | 'add';
  /** Playback speed multiplier (default 1). */
  speed?: number;
  /** Switch the skeleton's skin when entering (null = default skin). */
  skin?: string | null;
  /**
   * 1D blend state: a numeric parameter picks a position on a line of animations; the two
   * neighbouring animations are mixed linearly (outside the range the end animation plays).
   * Re-evaluated every frame, so the app can drive e.g. gaze direction or breathing depth smoothly.
   */
  blend?: { param: string; animations: { animation: string; value: number }[] };
  /** Side effects when the state is entered / left. */
  actions?: { start?: StateAction[]; end?: StateAction[] };
}

/** `set` writes a parameter (conditions see it next frame); `event` notifies the app (StateMachine.onEvent). */
export type StateAction = { type: 'set'; param: string; value: number | string | boolean } | { type: 'event'; name: string };

export type ConditionOp = '==' | '!=' | '<' | '<=' | '>' | '>=';
export interface ConditionData {
  param: string;
  op: ConditionOp;
  value: number | string | boolean;
}

export interface TransitionData {
  /** Source state or "*" for any state. */
  from: string;
  to: string;
  /** Trigger name that fires this transition (fire(trigger)). */
  on?: string;
  /** Fire when the source state's animation completes (non-looping, or each loop end). Same as exitTime 1. */
  when?: 'complete';
  /**
   * Fraction (0..1) of the source animation that must have played before this transition may fire.
   * A trigger that arrives earlier waits (the transition is pending) and fires when the fraction is
   * reached; without `on` the transition fires by itself when the fraction is crossed. 1 = on completion.
   */
  exitTime?: number;
  /** false: the transition cannot fire while the source state is still crossfading in (default true). */
  interruptible?: boolean;
  /** Optional guard on a parameter; also evaluated whenever that parameter changes if neither `on` nor `when` is set. */
  condition?: ConditionData;
  /** Additional guards; all conditions (incl. `condition`) must hold (AND). */
  conditions?: ConditionData[];
  /** Crossfade seconds (default: the animation state's default mix). */
  mix?: number;
  /** Curve applied to the crossfade progress (default linear). */
  mixCurve?: Curve;
  /** Smaller values have higher priority when several transitions match (default 0). */
  priority?: number;
  /** When several equally ranked transitions match, pick one at random with this relative weight (default 1 when any sibling sets a weight). */
  weight?: number;
  /** Side effects when the transition starts / when its crossfade ends. */
  actions?: { start?: StateAction[]; end?: StateAction[] };
}

/** Bones / constraints that only exist while a given skin is active. */
export interface SkinRig {
  bones?: string[];
  ik?: string[];
  transform?: string[];
  path?: string[];
  physics?: string[];
  distance?: string[];
}

export type PositionMode = 'fixed' | 'percent';
export type SpacingMode = 'length' | 'fixed' | 'percent';
export type RotateMode = 'tangent' | 'chain' | 'chainScale';

export interface PathConstraintData {
  name: string;
  bones: string[];
  /** Slot whose current attachment is a path. */
  target: string;
  positionMode: PositionMode;
  spacingMode: SpacingMode;
  rotateMode: RotateMode;
  offsetRotation: number;
  position: number;
  spacing: number;
  rotateMix: number;
  translateMix: number;
}

export interface EventData {
  int?: number;
  float?: number;
  string?: string;
  /** Audio file path relative to the JSON (played by the Player when `audioBase` is set). */
  audio?: string;
  volume?: number;
  /** -1 (left) .. 1 (right) */
  balance?: number;
}

/** Bezier control points normalized to the segment: cx1, cy1, cx2, cy2 in 0..1. */
export type BezierCurve = [number, number, number, number];
/** Elastic ease-out: overshoots and settles. amplitude >= 1 (default 1), period in 0..1 of the segment (default 0.3). */
export interface ElasticCurve {
  type: 'elastic';
  amplitude?: number;
  period?: number;
}
export type Curve = 'linear' | 'stepped' | 'elastic' | BezierCurve | ElasticCurve;

export interface RotateKey {
  time: number;
  value: number;
  curve: Curve;
}

export interface XYKey {
  time: number;
  x: number;
  y: number;
  curve: Curve;
}

export interface ValueKey {
  time: number;
  value: number;
  curve: Curve;
}

export interface AttachmentKey {
  time: number;
  name: string | null;
}

export interface ColorKey {
  time: number;
  /** #rrggbbaa */
  color: string;
  curve: Curve;
}

export interface DeformKey {
  time: number;
  /** Per-vertex offsets [dx0, dy0, dx1, dy1, ...] in the attachment's vertex space. Empty array = no offset. */
  offsets: number[];
  curve: Curve;
}

export interface DrawOrderKey {
  time: number;
  /** Full slot order (back to front), or null for the setup order. */
  order: string[] | null;
}

export interface IkKey {
  time: number;
  mix: number;
  bendPositive: boolean;
  curve: Curve;
}

export interface TransformKey {
  time: number;
  rotateMix: number;
  translateMix: number;
  scaleMix: number;
  curve: Curve;
}

export interface PathMixKey {
  time: number;
  rotateMix: number;
  translateMix: number;
  curve: Curve;
}

export type SequenceMode = 'hold' | 'once' | 'loop' | 'pingpong' | 'onceReverse' | 'loopReverse' | 'pingpongReverse';

export interface SequenceKey {
  time: number;
  mode: SequenceMode;
  /** Frame index the sequence starts from at this key. */
  index: number;
  /** Seconds per frame (0 = stay on `index`). */
  delay: number;
}

export interface SliderKey {
  time: number;
  value: number;
  mix: number;
  curve: Curve;
}

export interface PhysicsKey {
  time: number;
  mix: number;
  /** Reset the simulation state when this key is reached. */
  reset?: boolean;
  curve: Curve;
}

export interface DistanceKey {
  time: number;
  mix: number;
  curve: Curve;
}

export interface EventKey {
  time: number;
  name: string;
  int?: number;
  float?: number;
  string?: string;
  audio?: string;
  volume?: number;
  balance?: number;
}

export interface BoneTimelines {
  rotate?: RotateKey[];
  translate?: XYKey[];
  scale?: XYKey[];
  shear?: XYKey[];
}

export interface SlotTimelines {
  attachment?: AttachmentKey[];
  color?: ColorKey[];
  /** Dark (additive) tint keys, #rrggbb. */
  dark?: ColorKey[];
  /** Frame sequence playback keys for the active attachment's sequence. */
  sequence?: SequenceKey[];
  /** deform[attachmentName] */
  deform?: Record<string, DeformKey[]>;
}

export interface PathTimelines {
  position?: ValueKey[];
  spacing?: ValueKey[];
  mix?: PathMixKey[];
}

export interface AnimationData {
  duration: number;
  bones: Record<string, BoneTimelines>;
  slots: Record<string, SlotTimelines>;
  ik?: Record<string, IkKey[]>;
  transform?: Record<string, TransformKey[]>;
  path?: Record<string, PathTimelines>;
  sliders?: Record<string, SliderKey[]>;
  physics?: Record<string, PhysicsKey[]>;
  distance?: Record<string, DistanceKey[]>;
  drawOrder?: DrawOrderKey[];
  events?: EventKey[];
}

export interface SkeletonData {
  version: 1;
  name: string;
  fps: number;
  bones: BoneData[];
  /** Order of this array is the setup draw order (first = back). */
  slots: SlotData[];
  /** Default skin: attachments[slotName][attachmentName] */
  attachments: SkinData;
  /** Additional skins; an attachment in the active skin overrides the default skin's attachment of the same name. */
  skins: Record<string, SkinData>;
  images: Record<string, ImageAsset>;
  ik: IkConstraintData[];
  transform: TransformConstraintData[];
  path: PathConstraintData[];
  physics: PhysicsConstraintData[];
  distance: DistanceConstraintData[];
  sliders: SliderData[];
  /** skinRig[skinName]: bones/constraints active only with that skin. */
  skinRig: Record<string, SkinRig>;
  /** App-facing state machines by name. */
  stateMachines: Record<string, StateMachineData>;
  /** Event definitions with default payloads. */
  events: Record<string, EventData>;
  animations: Record<string, AnimationData>;
  /** Part tree: the semantic layer above slots/bones (what each piece is and where it came from). Optional. */
  parts?: PartTree;
  /** Named reactions (emotions / moments) the runtime performs on `player.react(name)`. Optional. */
  reactions?: Record<string, ReactionData>;
}

/**
 * One reaction: triggers to fire, parameters to set, and how agitated the physics and playback become while it
 * lasts. `react("happy")` in the runtime = fire every trigger on the state machines (+ set params) and scale
 * physics/speed for `seconds` (omitted = until the next reaction).
 */
export interface ReactionData {
  /** Triggers fired on every running state machine (the app's "cheer", the face layer's "talk", …). */
  fire?: string[];
  /** Only fire on this machine. */
  machine?: string;
  /** Parameters set on the machines (breathing depth, gaze direction, …). */
  set?: Record<string, number | string | boolean>;
  /** Physics agitation: 1 = as authored, 2 = twice the swing (less pull-back, more lag), 0.5 = calmer. */
  physics?: number;
  /** Playback speed multiplier while the reaction lasts. */
  speed?: number;
  /** How long physics/speed changes hold before returning to normal, seconds. */
  seconds?: number;
}

// ---------------------------------------------------------------------------
// Parts (the character model). Parts REFERENCE slots/bones; rendering never reads them.
// ---------------------------------------------------------------------------

/** Semantic role of a part. 'group' parts only hold children. Free strings are allowed for custom roles. */
export type PartRole =
  | 'group' | 'head' | 'eye' | 'eyebrow' | 'mouth' | 'nose' | 'ear' | 'hair_front' | 'hair_back' | 'hair' | 'headwear'
  | 'neck' | 'torso' | 'arm' | 'arm_upper' | 'arm_lower' | 'hand' | 'hips' | 'leg' | 'leg_upper' | 'leg_lower' | 'foot'
  | 'tail' | 'wing' | 'fin' | 'prop' | 'accessory' | 'residual' | 'unknown' | (string & {});

export interface PartProvenance {
  /** original = every pixel comes from the illustration; generated = a layer-separation model painted the covered areas. */
  method: 'original' | 'generated';
  /** Name of the model that separated the layers. */
  provider?: string;
}

export interface PartItem {
  /** Stable id (slot name for drawn parts, "grp_arm_l" style for groups). */
  id: string;
  /** Display name. */
  name: string;
  role: PartRole;
  side?: 'l' | 'r';
  /** Parent part id or null at the top level. */
  parent: string | null;
  /** Child part ids (groups). */
  children?: string[];
  /** Slot that draws this part (absent on groups). */
  slot?: string;
  /** Bone the part is attached to. */
  bone?: string;
  /** Placement on the original illustration canvas, in source pixels (y down). */
  bounds?: { x: number; y: number; w: number; h: number };
  provenance?: PartProvenance;
  /** How many of the part's pixels are covered by parts in front (`pixels`) and how many show in the illustration
   *  (`visiblePixels`). `image` is an optional images[] key holding a mask of the covered area. */
  hidden?: { image?: string; pixels: number; visiblePixels?: number };
}

export interface PartTree {
  /** The original illustration (images[] key) and its canvas size, so parts can always be compared with it. */
  source?: { image?: string; width: number; height: number };
  items: PartItem[];
}

export type BoneProp = 'rotate' | 'translate' | 'scale' | 'shear';
export const BONE_PROPS: BoneProp[] = ['rotate', 'translate', 'scale', 'shear'];

export function emptySkeleton(name = 'untitled'): SkeletonData {
  return {
    version: 1,
    name,
    fps: 30,
    bones: [{ name: 'root', parent: null, length: 0, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }],
    slots: [],
    attachments: {},
    skins: {},
    images: {},
    ik: [],
    transform: [],
    path: [],
    physics: [],
    distance: [],
    sliders: [],
    skinRig: {},
    stateMachines: {},
    events: {},
    animations: {},
  };
}

export function defaultPhysics(name: string, bone: string): PhysicsConstraintData {
  return { name, bone, x: 0, y: 0, rotate: 1, inertia: 0.5, strength: 0.12, damping: 0.85, mass: 1, wind: 0, gravity: 0, mix: 1, limit: 60 };
}

export function defaultDistance(name: string, bone: string, target: string, distance = 100): DistanceConstraintData {
  return { name, bone, target, distance, mode: 'exact', mix: 1 };
}

export function emptyAnimation(duration = 1): AnimationData {
  return { duration, bones: {}, slots: {} };
}

export function isBezier(c: Curve): c is BezierCurve {
  return Array.isArray(c);
}

export function isElastic(c: Curve): c is 'elastic' | ElasticCurve {
  return c === 'elastic' || (typeof c === 'object' && !Array.isArray(c) && c.type === 'elastic');
}
