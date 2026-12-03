# MapLibre 3D Splash Wave

An interactive recreation of the radial 3D building loading wave—where buildings emerge from the center outward like a pond ripple or shockwave—built with **MapLibre GL JS** and **OpenFreeMap (Liberty)**.

## Quick Start

```bash
./run.sh
```

Or run directly with npm:

```bash
npm install
npm run dev
```

To build for production (outputs to `docs/` for GitHub Pages) and preview:

```bash
npm run build
npm run preview
```

## Deploying to GitHub Pages

Vite is configured in `vite.config.js` with `base: './'` and `build.outDir: 'docs'` (including `.nojekyll` via `public/.nojekyll`), so the built app works at any GitHub Pages subpath (for example, `https://<user>.github.io/maplibre-3d-splash/`):

1. Run `npm run build` after any source changes to refresh `docs/`.
2. Push the repository (including `docs/`) to GitHub.
3. In your repository on GitHub, go to **Settings → Pages**.
4. Under **Build and deployment**, set **Source** to **Deploy from a branch**, select your branch (e.g. `main`) and folder **`/docs`**, then click **Save**.

## Features

- **Automatic loading wave:** 3D buildings start hidden and sweep outward from the center as soon as OpenFreeMap Liberty's initial building tiles arrive.
- **Click-anywhere epicenter:** Click any location on the map to launch a fresh radial wave from that coordinate.
- **Three wave profiles:**
  - **Ripple:** Damped harmonic overshoot crest that rises slightly past full height and settles back smoothly.
  - **Shockwave:** Decelerating blast front with a sharp vertical surge and warm crest glow.
  - **Calm Rise:** Strictly monotonic cubic ease-out reveal with no bounce.
- **Live wave tuning:** Adjust wave speed (m/s), wavefront band width (m), crest bounce (%), ground shockwave ring, and wavefront crest glow in real time, plus Pause/Resume and Replay controls.
- **City skyline presets:** Jump between **Bristol** (default), **London**, **New York**, **Tokyo**, and **Paris**, triggering a fresh arrival wave on each fly-to.
- **Reduced motion & accessibility:** Respects `prefers-reduced-motion: reduce` on initial load (revealing buildings immediately in their final state while still allowing explicit replay), with keyboard-accessible controls and live radius/building/FPS telemetry.

## How It Works

OpenFreeMap's `openmaptiles` vector tiles include native numeric OSM IDs on every `building` feature, and MapLibre GL JS v6 supports `feature-state` across all four `fill-extrusion` paint properties:

- `fill-extrusion-height` and `fill-extrusion-base` multiply `render_height` / `render_min_height` by `['feature-state', 'scale']` (default `0`).
- `fill-extrusion-opacity` scales by `['feature-state', 'opacity']` (default `0`, so unreached buildings are culled directly in the vertex shader).
- `fill-extrusion-color` blends Liberty's warm stone palette with the active wavefront tint via `['feature-state', 'crest']`.

When a wave launches, `BuildingWaveEngine` clears prior states in O(1) via `removeFeatureState`, indexes loaded building centroids sorted by distance from the epicenter, and sweeps two pointers across only the buildings inside the moving wavefront band each animation frame—avoiding worker tile reloads and keeping frame rates smooth. Newly streamed tiles splice cleanly into an active wave or auto-reveal once settled.

## Project Structure

```text
.
├── index.html          # Map container and collapsible control dock
├── vite.config.js      # Relative base ('./') and build output into docs/
├── run.sh              # One-command launcher (installs deps if needed & opens browser)
├── package.json        # Vite + MapLibre GL JS dependencies
├── public/
│   └── .nojekyll       # Copied into docs/ so GitHub Pages skips Jekyll processing
├── docs/               # Production static site ready for GitHub Pages (/docs)
└── src/
    ├── main.js         # Map initialization, Liberty style setup, and UI bindings
    ├── wave-engine.js  # Radial 3D wave engine, physics profiles, and ground ring layer
    ├── cities.js       # Curated 3D skyline camera presets
    └── style.css       # Floating glassmorphic UI and accessible form styling
```
