# MapLibre GL 3D Splash Wave

An interactive recreation of the radial 3D building loading wave—where buildings emerge from the center outward like a pond ripple or shockwave—built with [**MapLibre GL JS**](https://maplibre.org/maplibre-gl-js/docs/) and [**OpenFreeMap**](https://openfreemap.org/) (Liberty).

## Quick Start

```bash
./run.sh
```

Or run directly with npm:

```bash
npm install
npm run dev
```

To build for production (outputs to `docs/`) and preview:

```bash
npm run build
npm run preview
```

## Simple Usage

Include MapLibre GL JS and `maplibre-gl-3d-splash.js` via standard `<script>` tags—no build step or ES module loader required:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>MapLibre GL 3D Splash Wave</title>
    <link
      rel="stylesheet"
      href="https://cdn.jsdelivr.net/npm/maplibre-gl@^5/dist/maplibre-gl.css"
    />
    <script src="https://cdn.jsdelivr.net/npm/maplibre-gl@^5/dist/maplibre-gl.js"></script>
    <script src="https://markmclaren.github.io/maplibre-gl-3d-splash/maplibre-gl-3d-splash.js"></script>
    <style>
      html, body, #map { margin: 0; width: 100%; height: 100%; }
    </style>
  </head>
  <body>
    <div id="map"></div>
    <script>
      const map = new maplibregl.Map({
        container: 'map',
        style: 'https://tiles.openfreemap.org/styles/liberty',
        center: [-2.5945, 51.4525],
        zoom: 15.6,
        pitch: 56,
        bearing: -24,
      });

      const wave = new BuildingWaveEngine(map, { mode: 'ripple' });

      map.on('style.load', function () {
        wave.configureStyle();
        map.once('idle', function () {
          wave.launch();
        });
      });

      // Click anywhere on the map to launch a wave from that spot
      map.on('click', function (e) {
        wave.launch(e.lngLat);
      });
    </script>
  </body>
</html>
```

> You can also download `docs/maplibre-gl-3d-splash.js` and load it locally with `<script src="maplibre-gl-3d-splash.js"></script>`.

## `BuildingWaveEngine` API

```js
const wave = new BuildingWaveEngine(map, {
  mode: 'ripple',
  speed: 620,
  bandWidth: 260,
  overshoot: 0.22,
  showRing: true,
  crestHighlight: true,
  onTelemetry: ({ radiusMeters, activeCount, totalCount, fps, state }) => {},
  onStateChange: (state) => {},
});
```

### Constructor Options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `mode` | `'ripple' \| 'shockwave' \| 'calm'` | `'ripple'` | Wave physics profile controlling the front propagation curve, crest curve, and ring/crest accent colors. |
| `speed` | `number` | Mode preset | Radial expansion speed in meters per second (`m/s`). |
| `bandWidth` | `number` | Mode preset | Width of the active transition band in meters—from where a building begins rising to where it settles at full height. |
| `overshoot` | `number` | Mode preset | Fractional height overshoot above `1.0` at the wave crest (e.g. `0.22` peaks around `1.22×` building height; `0` disables bounce). |
| `showRing` | `boolean` | `true` | Draws a synchronized circular ground shockwave ring underneath the `building-3d` layer during the wave. |
| `crestHighlight` | `boolean` | `true` | Tints buildings with the active mode's crest color as the wavefront sweeps across them. |
| `onTelemetry` | `function \| null` | `null` | Callback receiving `{ state, radiusMeters, activeCount, totalCount, fps }` during playback and state transitions. |
| `onStateChange` | `function \| null` | `null` | Callback invoked whenever `engine.state` changes (`'idle'`, `'running'`, `'paused'`, `'settled'`). |

### Mode Presets (`WAVE_MODES`)

| Mode | `speed` | `bandWidth` | `overshoot` | Front Curve |
| :--- | :--- | :--- | :--- | :--- |
| `ripple` | `620 m/s` | `260 m` | `0.22` | Gentle acceleration out of center, steady radial propagation, harmonic crest |
| `shockwave` | `980 m/s` | `190 m` | `0.42` | Fast initial blast burst that decelerates outward with a sharper vertical surge |
| `calm` | `480 m/s` | `320 m` | `0` | Linear front with strictly monotonic cubic ease-out rise |

### Methods

- **`configureStyle()`** — Patches Liberty's `building-3d` paint properties to read `feature-state` and adds the ground ring layers. Call once inside `map.on('style.load', ...)`. Returns `true` if `building-3d` was found.
- **`launch(originLngLat?)`** — Resets building states and starts a new radial wave from `[lng, lat]` or a MapLibre `LngLat` object (defaults to `map.getCenter()`).
- **`setMode(mode)`** — Switches to `'ripple'`, `'shockwave'`, or `'calm'`, applying that preset's default `speed`, `bandWidth`, `overshoot`, and crest/ring colors.
- **`setConfig(partial)`** — Updates any subset of `{ speed, bandWidth, overshoot, showRing, crestHighlight }` live (even mid-wave).
- **`pause()` / `resume()` / `togglePause()`** — Pauses or resumes an active wave.
- **`hideAll()`** — Stops any active wave and resets all buildings back to hidden (`scale: 0`, `opacity: 0`).
- **`revealAllImmediately()`** — Stops any active wave and reveals all loaded buildings at full height (useful for `prefers-reduced-motion`).
- **`destroy()`** — Cancels the animation frame loop and unregisters MapLibre `sourcedata`/`moveend` listeners.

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
├── vite.config.js      # Vite app config (relative asset base, builds to docs/)
├── vite.lib.config.js  # Builds standalone classic <script> bundle (docs/maplibre-gl-3d-splash.js)
├── run.sh              # One-command launcher (installs deps if needed & opens browser)
├── package.json        # Vite + MapLibre GL JS dependencies
├── docs/               # Built static site + standalone maplibre-gl-3d-splash.js bundle
└── src/
    ├── main.js         # Map initialization, Liberty style setup, and UI bindings
    ├── wave-engine.js  # Radial 3D wave engine, physics profiles, and ground ring layer
    ├── cities.js       # Curated 3D skyline camera presets
    └── style.css       # Floating glassmorphic UI and accessible form styling
```
