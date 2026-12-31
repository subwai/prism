import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vite';

// Native addons and external binaries stay outside the plain-Node bundle so they resolve from
// their own package folders alongside the built host.
const NATIVE_EXTERNALS = [
  '@prism/fs-native',
  '@prism/photo-engine',
  '@prism/trash',
  '@prism/windows-imaging',
  'exiftool-vendored',
  'sharp',
];

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
]);

// The root package's version, which the host reports as its own: see `src/version.ts`.
const rootPackage = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../package.json'), 'utf8'),
) as { version: string };

export default defineConfig({
  build: {
    emptyOutDir: true,
    lib: {
      entry: {
        // Standalone catalog worker thread (writer + reader, views disabled on Prism Host).
        'catalog-thread': path.join(import.meta.dirname, 'src/catalog-thread.ts'),
        index: path.join(import.meta.dirname, 'src/index.ts'),
      },
      fileName: (_format, entryName) => `${entryName}.js`,
      formats: ['es'],
    },
    outDir: path.resolve(import.meta.dirname, '../../../out/host-service'),
    rolldownOptions: {
      external: (id) =>
        id.startsWith('node:') ||
        NODE_BUILTINS.has(id) ||
        NATIVE_EXTERNALS.some((pkg) => id === pkg || id.startsWith(`${pkg}/`)),
    },
    // Built for a server, so packages resolve to their Node builds. A browser build bundled by
    // mistake can't reach the file system or `DEBUG`: it left the host's logs silent and exifr
    // unable to load `fs`.
    ssr: true,
    target: 'node24',
  },
  define: { PRISM_VERSION: JSON.stringify(rootPackage.version) },
  root: import.meta.dirname,
  // Bundles every dependency, except the externals above, so the host runs from `out/host-service`.
  ssr: { noExternal: true },
});
