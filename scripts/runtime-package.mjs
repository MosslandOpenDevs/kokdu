// Emit dist-runtime/package.json so the built runtime can be consumed as the @kokdu/runtime package
// (npm install <path to this repository>/dist-runtime). Runs after build:runtime.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

// The source uses bundler resolution. NodeNext consumers need explicit extensions
// in the declarations, including inline import() types.
for (const file of ts.sys.readDirectory(resolve(root, 'dist-runtime/types'), ['.d.ts'])) {
  const source = readFileSync(file, 'utf8');
  const { importedFiles } = ts.preProcessFile(source, true, true);
  let output = source;
  // Edit from right to left so the offsets in the original source remain valid.
  for (const { fileName, end } of importedFiles.reverse()) {
    if (!fileName.startsWith('.') || !ts.sys.fileExists(resolve(dirname(file), fileName + '.d.ts'))) continue;
    const closingQuote = end + 1;
    output = output.slice(0, closingQuote) + '.js' + output.slice(closingQuote);
  }
  if (output !== source) writeFileSync(file, output);
}

const out = {
  name: '@kokdu/runtime',
  version: pkg.version,
  description: 'Skel 2D skeletal animation runtime: Player, AnimationState, StateMachine, physics, PixiJS adapter',
  license: pkg.license,
  private: false,
  type: 'module',
  main: './skel-runtime.js',
  module: './skel-runtime.js',
  browser: './skel-runtime.iife.js',
  types: './types/runtime/index.d.ts',
  exports: { '.': { types: './types/runtime/index.d.ts', import: './skel-runtime.js', default: './skel-runtime.js' }, './iife': './skel-runtime.iife.js', './package.json': './package.json' },
  files: ['skel-runtime.js', 'skel-runtime.iife.js', 'types', 'LICENSE'],
  sideEffects: false,
};
copyFileSync(resolve(root, 'LICENSE'), resolve(root, 'dist-runtime/LICENSE'));
writeFileSync(resolve(root, 'dist-runtime/package.json'), JSON.stringify(out, null, 2) + '\n');
console.log('dist-runtime/package.json →', out.name, out.version);
