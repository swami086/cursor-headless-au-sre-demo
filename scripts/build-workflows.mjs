import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bundleWorkflowCode } from '@temporalio/worker';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'dist');
const outFile = join(outDir, 'workflow-bundle.js');

mkdirSync(outDir, { recursive: true });

const { code } = await bundleWorkflowCode({
  workflowsPath: join(root, 'src/workflows'),
});

writeFileSync(outFile, code, 'utf8');
console.log(`built ${outFile}`);
