import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the build works at any GitHub Pages subpath (e.g. /maplibre-gl-3d-splash/)
  base: './',
  build: {
    outDir: 'docs',
    emptyOutDir: true,
  },
});
