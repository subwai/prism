import { defineTestConfig } from '@prism/vitest-config';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

export default defineTestConfig({
  component: { plugins: [tailwindcss(), react({ compiler: true })] },
});
