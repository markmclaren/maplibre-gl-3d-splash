import { defineConfig } from 'vite';

/**
 * Builds a standalone, zero-dependency classic <script> bundle
 * (`docs/maplibre-gl-3d-splash.js`) that exposes `BuildingWaveEngine`
 * and `WAVE_MODES` on `globalThis` / `window`.
 */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'docs',
    emptyOutDir: false,
    lib: {
      entry: 'src/wave-engine.js',
      name: 'MapLibre3DSplash',
      formats: ['iife'],
      fileName: () => 'maplibre-gl-3d-splash.js',
    },
    rolldownOptions: {
      output: {
        footer:
          'globalThis.BuildingWaveEngine=MapLibre3DSplash.BuildingWaveEngine;globalThis.WAVE_MODES=MapLibre3DSplash.WAVE_MODES;',
      },
    },
  },
});
