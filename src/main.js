import { Map as MapLibreMap, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';

import { CITY_PRESETS } from './cities.js';
import { BuildingWaveEngine, WAVE_MODES } from './wave-engine.js';

setWorkerUrl(workerUrl);

const OPENFREEMAP_LIBERTY_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const INITIAL_CITY = CITY_PRESETS[0];

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Initialize MapLibre GL JS with OpenFreeMap Liberty
const map = new MapLibreMap({
  container: 'map',
  style: OPENFREEMAP_LIBERTY_STYLE,
  center: INITIAL_CITY.center,
  zoom: INITIAL_CITY.zoom,
  pitch: INITIAL_CITY.pitch,
  bearing: INITIAL_CITY.bearing,
  maxPitch: 75,
  canvasContextAttributes: { antialias: true },
});

map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');

// UI Elements
const dock = document.querySelector('.control-dock');
const dockBody = document.getElementById('dock-body');
const toggleDockBtn = document.getElementById('toggle-dock-btn');
const modeButtons = Array.from(document.querySelectorAll('.seg-btn[data-mode]'));
const replayBtn = document.getElementById('replay-btn');
const pauseBtn = document.getElementById('pause-btn');
const cityList = document.getElementById('city-list');

const speedSlider = document.getElementById('speed-slider');
const speedValue = document.getElementById('speed-value');
const bandSlider = document.getElementById('band-slider');
const bandValue = document.getElementById('band-value');
const overshootSlider = document.getElementById('overshoot-slider');
const overshootValue = document.getElementById('overshoot-value');

const ringToggle = document.getElementById('ring-toggle');
const crestToggle = document.getElementById('crest-toggle');

const metricRadius = document.getElementById('metric-radius');
const metricBuildings = document.getElementById('metric-buildings');
const metricFps = document.getElementById('metric-fps');

let activeCityId = INITIAL_CITY.id;
let initialWaveTriggered = false;
let pendingCityArrival = false;

const engine = new BuildingWaveEngine(map, {
  mode: 'ripple',
  showRing: ringToggle.checked,
  crestHighlight: crestToggle.checked,
  onTelemetry: ({ radiusMeters, totalCount, fps, state }) => {
    metricRadius.textContent = `${radiusMeters.toLocaleString()} m`;
    metricBuildings.textContent = totalCount.toLocaleString();
    metricFps.textContent = state === 'running' && fps > 0 ? `${fps}` : '--';
  },
  onStateChange: (state) => {
    if (state === 'running') {
      pauseBtn.disabled = false;
      pauseBtn.textContent = 'Pause';
    } else if (state === 'paused') {
      pauseBtn.disabled = false;
      pauseBtn.textContent = 'Resume';
    } else {
      pauseBtn.disabled = true;
      pauseBtn.textContent = 'Pause';
    }
  },
});

/**
 * Syncs custom properties for cross-browser slider active track fill
 * (fallback for browsers without typed CSS `attr()`).
 */
function syncSliderCSS(slider) {
  slider.style.setProperty('--attr-min', slider.min || '0');
  slider.style.setProperty('--attr-max', slider.max || '100');
  slider.style.setProperty('--control-value', slider.value);
}

function syncSlidersFromEngine() {
  speedSlider.value = String(engine.speed);
  speedValue.textContent = `${engine.speed} m/s`;
  speedSlider.setAttribute('aria-valuetext', `${engine.speed} meters per second`);
  syncSliderCSS(speedSlider);

  bandSlider.value = String(engine.bandWidth);
  bandValue.textContent = `${engine.bandWidth} m`;
  bandSlider.setAttribute('aria-valuetext', `${engine.bandWidth} meters`);
  syncSliderCSS(bandSlider);

  const overshootPct = Math.round(engine.overshoot * 100);
  overshootSlider.value = String(overshootPct);
  overshootValue.textContent = `${overshootPct}%`;
  overshootSlider.setAttribute('aria-valuetext', `${overshootPct} percent overshoot`);
  syncSliderCSS(overshootSlider);
}

// Build city preset buttons
const cityButtons = new Map();
for (const city of CITY_PRESETS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'city-chip';
  btn.textContent = city.name;
  btn.setAttribute('aria-pressed', String(city.id === activeCityId));
  btn.addEventListener('click', () => selectCity(city));
  cityList.appendChild(btn);
  cityButtons.set(city.id, btn);
}

function setActiveCityChip(cityId) {
  activeCityId = cityId;
  for (const [id, btn] of cityButtons) {
    btn.setAttribute('aria-pressed', String(id === cityId));
  }
}

function selectCity(city) {
  setActiveCityChip(city.id);
  pendingCityArrival = true;
  engine.hideAll();

  const duration = prefersReducedMotion.matches ? 0 : 1400;
  map.flyTo({
    center: city.center,
    zoom: city.zoom,
    pitch: city.pitch,
    bearing: city.bearing,
    duration,
    essential: true,
  });

  map.once('moveend', () => {
    if (!pendingCityArrival) return;
    pendingCityArrival = false;
    waitForBuildingTilesThenLaunch(city.center);
  });
}

/**
 * Waits until OpenFreeMap has streamed building tiles near the target view,
 * then launches the expanding radial wave (or reveals immediately if reduced motion).
 */
function waitForBuildingTilesThenLaunch(origin = null, allowReducedMotionSkip = false) {
  let launched = false;
  const startedAt = performance.now();

  const trigger = () => {
    if (launched) return;
    launched = true;
    map.off('sourcedata', checkTiles);
    map.off('idle', trigger);

    if (allowReducedMotionSkip && prefersReducedMotion.matches) {
      engine.revealAllImmediately();
    } else {
      engine.launch(origin);
    }
  };

  const checkTiles = (e) => {
    if (e.sourceId !== 'openmaptiles') return;
    const features = map.querySourceFeatures('openmaptiles', {
      sourceLayer: 'building',
      filter: ['!', ['has', 'hide_3d']],
    });
    // Launch as soon as a healthy batch of building tiles is ready (or after idle)
    if (features.length >= 25 || (e.isSourceLoaded && features.length > 0)) {
      // Wait one paint frame so newly loaded tiles are bound to buckets
      requestAnimationFrame(trigger);
    }
  };

  // Immediate check in case tiles are already cached in memory
  const existing = map.querySourceFeatures('openmaptiles', {
    sourceLayer: 'building',
    filter: ['!', ['has', 'hide_3d']],
  });
  if (existing.length >= 25) {
    requestAnimationFrame(trigger);
    return;
  }

  map.on('sourcedata', checkTiles);
  map.once('idle', trigger);

  // Safety fallback in case a sparse area has few buildings
  setTimeout(() => {
    if (!launched && performance.now() - startedAt >= 2400) {
      trigger();
    }
  }, 2500);
}

// Configure Liberty style as soon as it parses (before initial buildings render)
map.on('style.load', () => {
  // Add subtle atmospheric horizon haze matching Liberty's bright cartography
  if (typeof map.setSky === 'function') {
    map.setSky({
      'sky-color': '#cfe4f7',
      'horizon-color': '#f5f2eb',
      'fog-color': '#ece8df',
      'sky-horizon-blend': 0.5,
      'horizon-fog-blend': 0.7,
      'fog-ground-blend': 0.82,
    });
  }

  if (typeof map.setLight === 'function') {
    map.setLight({
      anchor: 'viewport',
      color: '#fff9f0',
      intensity: 0.42,
      position: [1.25, 210, 38],
    });
  }

  engine.configureStyle();

  if (!initialWaveTriggered) {
    initialWaveTriggered = true;
    waitForBuildingTilesThenLaunch(INITIAL_CITY.center, true);
  }
});

// Click anywhere on the map to launch a wave from that spot
map.on('click', (e) => {
  pendingCityArrival = false;
  engine.launch([e.lngLat.lng, e.lngLat.lat]);
});

// Mode selector
for (const btn of modeButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    if (!WAVE_MODES[mode]) return;

    for (const b of modeButtons) {
      b.setAttribute('aria-pressed', String(b === btn));
    }
    dock.dataset.mode = mode;

    engine.setMode(mode);
    syncSlidersFromEngine();
    engine.launch();
  });
}

// Replay & Pause controls
replayBtn.addEventListener('click', () => {
  pendingCityArrival = false;
  engine.launch();
});

pauseBtn.addEventListener('click', () => {
  engine.togglePause();
});

// Sliders
speedSlider.addEventListener('input', () => {
  const value = Number(speedSlider.value);
  engine.setConfig({ speed: value });
  speedValue.textContent = `${value} m/s`;
  speedSlider.setAttribute('aria-valuetext', `${value} meters per second`);
  syncSliderCSS(speedSlider);
});

bandSlider.addEventListener('input', () => {
  const value = Number(bandSlider.value);
  engine.setConfig({ bandWidth: value });
  bandValue.textContent = `${value} m`;
  bandSlider.setAttribute('aria-valuetext', `${value} meters`);
  syncSliderCSS(bandSlider);
});

overshootSlider.addEventListener('input', () => {
  const pct = Number(overshootSlider.value);
  engine.setConfig({ overshoot: pct / 100 });
  overshootValue.textContent = `${pct}%`;
  overshootSlider.setAttribute('aria-valuetext', `${pct} percent overshoot`);
  syncSliderCSS(overshootSlider);
});

// Checkboxes
ringToggle.addEventListener('change', () => {
  engine.setConfig({ showRing: ringToggle.checked });
});

crestToggle.addEventListener('change', () => {
  engine.setConfig({ crestHighlight: crestToggle.checked });
});

// Collapsible dock
toggleDockBtn.addEventListener('click', () => {
  const expanded = toggleDockBtn.getAttribute('aria-expanded') === 'true';
  const next = !expanded;
  toggleDockBtn.setAttribute('aria-expanded', String(next));
  toggleDockBtn.setAttribute(
    'aria-label',
    next ? 'Collapse wave controls' : 'Expand wave controls',
  );
  dockBody.hidden = !next;
  dock.classList.toggle('is-collapsed', !next);
});

// Initial slider sync
dock.dataset.mode = engine.mode;
syncSlidersFromEngine();
