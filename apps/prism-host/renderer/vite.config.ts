import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    emptyOutDir: true,
    outDir: path.resolve(import.meta.dirname, '../../../out/host-desktop/renderer'),
    rolldownOptions: {
      input: path.join(import.meta.dirname, 'src/index.html'),
    },
  },
  plugins: [tailwindcss(), react({ compiler: true })],
  root: path.join(import.meta.dirname, 'src'),
});
