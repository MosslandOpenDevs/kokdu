import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('an external TypeScript project can import the runtime with NodeNext resolution', (t) => {
  const consumer = mkdtempSync(join(tmpdir(), 'kokdu-types-'));
  t.after(() => rmSync(consumer, { recursive: true, force: true }));
  cpSync(new URL('../dist-runtime/', import.meta.url), join(consumer, 'node_modules/@kokdu/runtime'), { recursive: true });
  writeFileSync(join(consumer, 'example.mts'), `
    import { Player, type SkeletonData } from '@kokdu/runtime';
    declare const canvas: HTMLCanvasElement;
    declare const data: SkeletonData;
    const player = new Player(canvas, data);
    player.fire('wave');
  `);
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '--module', 'NodeNext', '--strict', '--noEmit', 'example.mts'], {
    cwd: consumer, stdio: 'inherit', windowsHide: true,
  });
});
