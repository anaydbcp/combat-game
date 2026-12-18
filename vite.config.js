import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // relative: works at a GitHub Pages sub-path (/combat-game/) as well as at the root
  build: { target: 'esnext' },
  server: { port: 5173, host: 'localhost' },
});
