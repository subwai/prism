import { defineTestConfig } from '@prism/vitest-config';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { mergeConfig } from 'vitest/config';

export default mergeConfig(
  defineTestConfig({
    component: { plugins: [tailwindcss(), react({ compiler: true })] },
  }),
  {
    // Matches `host/vitest.config.ts` so loopback host tests resolve `PRISM_VERSION`.
    define: { PRISM_VERSION: JSON.stringify('0.0.0-test') },
  },
);
