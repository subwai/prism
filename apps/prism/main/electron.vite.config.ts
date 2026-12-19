import { defineConfig, type MainViteConfig } from 'electron-vite';
import path from 'node:path';

export function createMainConfig(root: string): MainViteConfig {
  return {
    build: {
      emptyOutDir: true,
      externalizeDeps: false,
      lib: {
        entry: {
          // The catalog of a folder's photos, on a thread of the library worker.
          'catalog-thread': path.join(root, 'src/catalog-thread.ts'),
          // Reads what a hand-over sends a host from this Mac's catalog, off main's event loop.
          'hand-over-thread': path.join(root, 'src/hand-over-thread.ts'),
          // Dedicated utility process for a library opened from a paired Prism Host.
          'host-worker': path.join(root, 'src/host-worker.ts'),
          index: path.join(root, 'src/index.ts'),
          'photos-worker': path.join(root, 'src/photos-worker.ts'),
        },
      },
      outDir: path.resolve(root, '../../../out/main'),
      // These load native addons from their own folders, and ExifTool runs the Perl script or
      // program its package ships, so they stay where they are.
      rolldownOptions: {
        external: [
          'sharp',
          '@prism/fs-native',
          '@prism/trash',
          '@prism/windows-imaging',
          'exiftool-vendored',
        ],
      },
    },
    root,
  };
}

export default defineConfig({ main: createMainConfig(import.meta.dirname) });
