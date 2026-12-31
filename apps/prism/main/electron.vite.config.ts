import { defineConfig } from 'electron-vite';
import path from 'node:path';

export default defineConfig({
  main: {
    build: {
      emptyOutDir: true,
      externalizeDeps: false,
      lib: {
        entry: {
          // The catalog of a folder's photos, on a thread of the library worker.
          'catalog-thread': path.join(import.meta.dirname, 'src/catalog-thread.ts'),
          // Reads what a hand-over sends a host from this Mac's catalog, off main's event loop.
          'hand-over-thread': path.join(import.meta.dirname, 'src/hand-over-thread.ts'),
          // Dedicated utility process for a library opened from a paired Prism Host.
          'host-worker': path.join(import.meta.dirname, 'src/host-worker.ts'),
          index: path.join(import.meta.dirname, 'src/index.ts'),
          'photos-worker': path.join(import.meta.dirname, 'src/photos-worker.ts'),
        },
      },
      outDir: path.resolve(import.meta.dirname, '../../../out/main'),
      // These load native addons from their own folders, and ExifTool runs the Perl script or
      // program its package ships, so they stay where they are.
      rolldownOptions: {
        external: [
          'sharp',
          '@prism/fs-native',
          '@prism/photo-engine',
          '@prism/trash',
          '@prism/windows-imaging',
          'exiftool-vendored',
        ],
      },
    },
    root: import.meta.dirname,
  },
});
