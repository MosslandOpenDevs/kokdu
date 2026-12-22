// Expression controls shared by Player and SkelPixi.
import type { SkeletonData } from '../core/types';
import type { Skeleton } from '../core/skeleton';
import type { StateMachine } from './stateMachine';

export interface ExpressionTarget {
  kind: 'layer' | 'slider';
  machine?: string;
  layer?: string;
  name: string;
}

const SLIDER_PREFIX = 'expr_';

/** Every expression the document can show: layer states (not the base layer) and expr_* sliders. */
export function expressionTargets(data: SkeletonData): ExpressionTarget[] {
  const targets: ExpressionTarget[] = [];
  for (const [machine, controller] of Object.entries(data.stateMachines ?? {})) {
    for (const [layer, definition] of Object.entries(controller.layers ?? {})) {
      for (const name of Object.keys(definition.states)) targets.push({ kind: 'layer', machine, layer, name });
    }
  }
  for (const { name } of data.sliders ?? []) {
    if (name.startsWith(SLIDER_PREFIX)) targets.push({ kind: 'slider', name: name.slice(SLIDER_PREFIX.length) });
  }
  return targets;
}

/**
 * Show an expression: enter the layer state directly (no transition needed) or set its slider to 1 and every other
 * expr_* slider to 0. `getMachine` starts machines on demand. Returns what was changed, or null when unknown.
 */
export function applyExpression(
  data: SkeletonData,
  name: string,
  getMachine: (machine: string) => StateMachine,
  skeleton: Skeleton,
  overrides?: Map<string, number>,
): ExpressionTarget | null {
  const targets = expressionTargets(data).filter((target) => target.name === name);
  const layerTarget = targets.find((target) => target.kind === 'layer');
  if (layerTarget?.machine && layerTarget.layer) {
    const machine = getMachine(layerTarget.machine);
    if (machine.go(name, layerTarget.layer)) return layerTarget;
  }
  const sliderTarget = targets.find((target) => target.kind === 'slider');
  if (sliderTarget) {
    for (const slider of skeleton.sliders) {
      const key = slider.data.name;
      if (!key.startsWith(SLIDER_PREFIX)) continue;
      slider.value = key === SLIDER_PREFIX + name ? 1 : 0;
      overrides?.set(key, slider.value);
    }
    return sliderTarget;
  }
  return null;
}

/** Override animated slider values before the skeleton evaluates their poses. */
export function applySliderOverrides(skeleton: Skeleton, overrides: ReadonlyMap<string, number>): void {
  if (!overrides.size) return;
  for (const slider of skeleton.sliders) {
    const value = overrides.get(slider.data.name);
    if (value !== undefined) slider.value = value;
  }
}
