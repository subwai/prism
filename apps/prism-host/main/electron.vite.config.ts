import { defineConfig } from 'electron-vite';
import path from 'node:path';

export default defineConfig({
  main: {
    build: {
      emptyOutDir: true,
      externalizeDeps: false,
      lib: {
        entry: {
          index: path.join(import.meta.dirname, 'src/index.ts'),
        },
        fileName: (_format, entryName) => `${entryName}.js`,
        formats: ['es'],
      },
      outDir: path.resolve(import.meta.dirname, '../../../out/host-desktop/main'),
    },
    root: import.meta.dirname,
  },
});
