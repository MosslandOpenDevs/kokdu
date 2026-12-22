import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Keep the notice with the player when a preview copies only the browser bundle.
const license = readFileSync(resolve(__dirname, 'LICENSE'), 'utf8').trim();

// Builds the standalone player into dist-runtime/ for use in any web page.
export default defineConfig({
  build: {
    outDir: 'dist-runtime',
    emptyOutDir: true,
    rollupOptions: {
      output: { banner: `/*!\n${license}\n*/` },
    },
    lib: {
      entry: resolve(__dirname, 'src/runtime/index.ts'),
      name: 'SkelRuntime',
      formats: ['es', 'iife'],
      fileName: (format) => (format === 'es' ? 'skel-runtime.js' : 'skel-runtime.iife.js'),
    },
  },
});
