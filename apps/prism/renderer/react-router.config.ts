import { allowInlineScripts } from './src/data/content-security-policy.ts';
import type { Config } from '@react-router/dev/config';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export default {
  appDirectory: 'src',
  buildDirectory: '../../../out/renderer',
  // Lets the built page run the inline scripts React Router wrote into it, and no others.
  async buildEnd({ reactRouterConfig }) {
    const page = path.join(reactRouterConfig.buildDirectory, 'client', 'index.html');
    await writeFile(page, await allowInlineScripts(await readFile(page, 'utf8')));
  },
  // Scans the client entry and route modules for dependencies before the first page load. Without
  // it, Vite finds them mid-load on a cold cache, re-bundles, and the stale imports fail with 504
  // before its HMR client connects, so the reload it sends never arrives.
  future: { unstable_optimizeDeps: true },
  ssr: false,
} satisfies Config;
