import { parseSkeleton } from '../../dist-runtime/skel-runtime.js';

export function bone(name, parent, overrides = {}) {
  return { name, parent, length: 0, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...overrides };
}

export function makeSkeletonData(overrides = {}) {
  return parseSkeleton({ version: 1, name: 'test', fps: 30, bones: [bone('root', null)], ...overrides });
}

export function near(actual, expected, tolerance = 1e-3) {
  return Math.abs(actual - expected) < tolerance;
}
