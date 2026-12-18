import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import path from 'node:path';

const packageRoot = import.meta.dirname;
const outRoot = path.resolve(packageRoot, '../out/host-tray');

export default defineConfig({
  main: {
    build: {
      emptyOutDir: true,
      externalizeDeps: false,
      lib: {
        entry: {
          index: path.join(packageRoot, 'src/main/index.ts'),
        },
        fileName: (_format, entryName) => `${entryName}.js`,
        formats: ['es'],
      },
      outDir: path.join(outRoot, 'main'),
    },
    root: packageRoot,
  },
  preload: {
    build: {
      emptyOutDir: true,
      externalizeDeps: false,
      lib: {
        entry: path.join(packageRoot, 'src/preload/index.ts'),
        fileName: () => 'index.cjs',
        // Sandboxed preloads require a single CommonJS bundle.
        formats: ['cjs'],
      },
      outDir: path.join(outRoot, 'preload'),
    },
    root: packageRoot,
  },
  renderer: {
    base: './',
    build: {
      emptyOutDir: true,
      outDir: path.join(outRoot, 'renderer'),
      rolldownOptions: {
        input: path.join(packageRoot, 'src/renderer/index.html'),
      },
    },
    plugins: [tailwindcss(), react({ compiler: true })],
    root: path.join(packageRoot, 'src/renderer'),
  },
});
