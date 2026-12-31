import type { calibrate } from './calibrate.ts';
import path from 'node:path';
import { runnerImport } from 'vite';

// Vite loads the harness, because it uses `@prism/xmp-adjustments` as TypeScript source, whose
// short `#` imports Node can't resolve by itself.
const { module } = await runnerImport<{ calibrate: typeof calibrate }>(
  path.join(import.meta.dirname, 'calibrate.ts'),
  { configFile: false, logLevel: 'error', root: path.dirname(import.meta.dirname) },
);
await module.calibrate(process.argv.slice(2));
