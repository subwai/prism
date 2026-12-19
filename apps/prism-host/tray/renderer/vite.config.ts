import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig, type UserConfig } from 'vite';

export function createRendererConfig(packageRoot: string): UserConfig {
  return {
    base: './',
    build: {
      emptyOutDir: true,
      outDir: path.resolve(packageRoot, '../../../../out/host-tray/renderer'),
      rolldownOptions: {
        input: path.join(packageRoot, 'src/index.html'),
      },
    },
    plugins: [tailwindcss(), react({ compiler: true })],
    root: path.join(packageRoot, 'src'),
  };
}

export default defineConfig(createRendererConfig(import.meta.dirname));
