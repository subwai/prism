import { defineTestConfig } from '@prism/vitest-config';
import tailwindcss from '@tailwindcss/vite';

export default defineTestConfig({ component: { plugins: [tailwindcss()] } });
