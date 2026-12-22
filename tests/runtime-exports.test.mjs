// Every runtime function the pipeline scripts call must exist on the built runtime: a missing export would only fail
// in the middle of a run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as rt from '../dist-runtime/skel-runtime.js';

test('the pipeline scripts only call runtime exports that exist', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const names = new Set(Object.keys(rt));
  const missing = [];
  let seen = 0;
  for (const [file, prefix] of [['tools/puppet.mjs', 'core'], ['tools/motion-audit.mjs', 'rt']]) {
    const s = readFileSync(`${root}${file}`, 'utf8');
    for (const m of s.matchAll(new RegExp(`\\b${prefix}\\.([A-Za-z_][A-Za-z0-9_]*)`, 'g'))) {
      seen++;
      if (!names.has(m[1])) missing.push(`${file}: ${prefix}.${m[1]}`);
    }
  }
  assert.ok(seen > 20, `expected many runtime references, saw ${seen}`);
  assert.deepEqual(missing, []);
});
