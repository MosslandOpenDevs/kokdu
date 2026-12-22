import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { setupDifference, writePreview } from '../tools/preview.mjs';

function preview(t, name) {
  const folder = mkdtempSync(path.join(tmpdir(), 'kokdu-preview-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const runtime = {
    browserBuild: fileURLToPath(new URL('../dist-runtime/skel-runtime.iife.js', import.meta.url)),
    toJson: JSON.stringify,
  };
  const file = writePreview(runtime, { name }, folder);
  const html = readFileSync(path.join(folder, 'index.html'), 'utf8');
  const embedded = html.match(/<script type="application\/json" id="document">([\s\S]*?)<\/script>/)[1];
  assert.equal(JSON.parse(embedded).name, name);
  assert.equal(JSON.parse(readFileSync(path.join(folder, file), 'utf8')).name, name);
  return { file, html, script: html.match(/<script>([\s\S]*?)<\/script>/)[1] };
}

test('the preview script stays valid for names with apostrophes and non-ASCII letters', (t) => {
  const { file, html, script } = preview(t, "O'Neil 민지");
  assert.equal(file, "O'Neil_민지.skel.json");
  assert.ok(html.includes('download="O&#39;Neil_민지.skel.json"'));
  assert.ok(!script.includes("O'Neil"));
  assert.doesNotThrow(() => new Script(script));
});

test('the preview preserves display text and uses a single portable filename', (t) => {
  const { file, html } = preview(t, '하늘 & "Moon" <별> / 봄');
  assert.equal(file, '하늘_&_Moon_별_봄.skel.json');
  assert.ok(html.includes('<h1>하늘 &amp; &quot;Moon&quot; &lt;별&gt; / 봄</h1>'));
  assert.ok(html.includes('download="하늘_&amp;_Moon_별_봄.skel.json"'));
  assert.equal(preview(t, 'Hoodie Girl').file, 'Hoodie_Girl.skel.json');
  assert.equal(preview(t, 'CON').file, '_CON.skel.json');
  assert.equal(preview(t, '...').file, 'character.skel.json');
});

test('setup comparisons ignore hidden colour and count visible alpha changes', () => {
  const expected = [255, 255, 255, 0, 0, 0, 0, 255, 0, 0, 0, 255];
  const drawn = [0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 155];
  assert.deepEqual(setupDifference(drawn, expected), {
    texels: 2, mean_error: 12.5, changed: 1, changed_ratio: 0.5,
  });
});
