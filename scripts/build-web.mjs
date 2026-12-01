import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as esbuild from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'dist/web');

mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [join(root, 'web/app.ts')],
  bundle: true,
  outfile: join(outDir, 'app.js'),
  format: 'esm',
  target: 'es2020',
  sourcemap: true,
});

copyFileSync(join(root, 'web/index.html'), join(outDir, 'index.html'));
copyFileSync(join(root, 'web/styles.css'), join(outDir, 'styles.css'));

console.log('built dist/web/');
