/**
 * Radial 3D Building Wave Engine for MapLibre GL JS + OpenFreeMap Liberty.
 *
 * Drives per-building height, opacity, and wavefront crest tint via MapLibre's
 * batched `setFeatureState` pipeline, updating only buildings inside the active
 * expanding ring each frame (two-pointer sweep over a distance-sorted index).
 */

const SOURCE_ID = 'openmaptiles';
const SOURCE_LAYER = 'building';
const BUILDING_LAYER_ID = 'building-3d';

const RING_SOURCE_ID = 'wave-ring-source';
const RING_FILL_LAYER_ID = 'wave-ring-fill';
const RING_OUTER_LAYER_ID = 'wave-ring-outer';
const RING_INNER_LAYER_ID = 'wave-ring-inner';

const METERS_PER_DEG_LAT = 111320;
const RING_SEGMENTS = 96;

export const WAVE_MODES = {
  ripple: {
    label: 'Pond Ripple',
    speed: 620,       // m/s
    bandWidth: 260,   // meters from wave front to settled state
    overshoot: 0.22,  // harmonic crest above 1.0
    crestColor: '#38bdf8',
    ringColor: '#0ea5e9',
    frontCurve: 'ripple',
  },
  shockwave: {
    label: 'Shockwave',
    speed: 980,
    bandWidth: 190,
    overshoot: 0.42,
    crestColor: '#f97316',
    ringColor: '#ea580c',
    frontCurve: 'blast',
  },
  calm: {
    label: 'Calm Rise',
    speed: 480,
    bandWidth: 320,
    overshoot: 0,
    crestColor: '#94a3b8',
    ringColor: '#64748b',
    frontCurve: 'linear',
  },
};

const EMPTY_FC = { type: 'FeatureCollection', features: [] };

/**
 * Computes a fast approximate centroid for a GeoJSON Polygon or MultiPolygon.
 */
function getFeatureCentroid(geometry) {
  if (!geometry || !geometry.coordinates) return null;

  let ring = null;
  if (geometry.type === 'Polygon') {
    ring = geometry.coordinates[0];
  } else if (geometry.type === 'MultiPolygon') {
    ring = geometry.coordinates[0]?.[0];
  } else if (geometry.type === 'Point') {
    return geometry.coordinates;
  }

  if (!ring || ring.length === 0) return null;

  let sumLng = 0;
  let sumLat = 0;
  // Exclude closing vertex when ring repeats start point
  const count =
    ring.length > 1 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
      ? ring.length - 1
      : ring.length;

  for (let i = 0; i < count; i++) {
    sumLng += ring[i][0];
    sumLat += ring[i][1];
  }
  return [sumLng / count, sumLat / count];
}

/**
 * Generates a circular polygon ring around `[lng, lat]` with radius in meters.
 */
function buildCircleRing(centerLng, centerLat, radiusMeters) {
  const latScale = 1 / METERS_PER_DEG_LAT;
  const lngScale = 1 / (METERS_PER_DEG_LAT * Math.cos((centerLat * Math.PI) / 180));
  const coords = new Array(RING_SEGMENTS + 1);

  for (let i = 0; i <= RING_SEGMENTS; i++) {
    const angle = (i / RING_SEGMENTS) * Math.PI * 2;
    coords[i] = [
      centerLng + Math.cos(angle) * radiusMeters * lngScale,
      centerLat + Math.sin(angle) * radiusMeters * latScale,
    ];
  }
  return coords;
}

/**
 * Evaluates building scale, opacity, and wavefront crest intensity for a
 * normalized local progress `u` in [0, 1].
 */
function evaluateWaveProfile(u, mode, overshoot) {
  if (u <= 0) {
    return { scale: 0, opacity: 0, crest: 0 };
  }
  if (u >= 1) {
    return { scale: 1, opacity: 1, crest: 0 };
  }

  // Smooth fade-in over the leading edge so roofs never pop in abruptly
  const fadeT = Math.min(1, u / 0.32);
  const opacity = fadeT * fadeT * (3 - 2 * fadeT);

  let scale;
  let crest;

  if (mode === 'calm' || overshoot <= 0.001) {
    // Architectural cubic ease-out rise (strictly monotonic 0 -> 1)
    const inv = 1 - u;
    scale = 1 - inv * inv * inv;
    crest = Math.sin(u * Math.PI) * 0.25;
  } else if (mode === 'shockwave') {
    // Explosive blast front: rapid surge peaking cleanly at ~1 + overshoot, then crisp settle
    const rise = 1 - Math.pow(1 - Math.min(1, u / 0.34), 4);
    const pulse =
      Math.pow(Math.sin(u * Math.PI), 1.25) *
      Math.exp(-2.4 * Math.max(0, u - 0.28));
    scale = Math.max(0, rise + (overshoot / 0.82) * pulse);
    // Bright shockwave front peaking early
    crest = Math.pow(Math.sin(Math.min(1, u * 1.4) * Math.PI), 1.5);
  } else {
    // Pond ripple: fluid harmonic wave crest peaking at ~1 + overshoot with gentle secondary trough
    const rise = 1 - Math.pow(1 - Math.min(1, u / 0.45), 3);
    const env = Math.sin(u * Math.PI);
    const ripple =
      Math.sin(u * Math.PI * 1.85) *
      env *
      Math.exp(-1.35 * Math.max(0, u - 0.32));
    scale = Math.max(0, rise + (overshoot / 0.72) * ripple);
    crest = Math.pow(Math.sin(u * Math.PI), 1.7) * 0.85;
  }

  return { scale, opacity, crest };
}

/**
 * Computes wavefront radius as a function of elapsed time (seconds).
 * Shockwave decelerates outward like a blast front; ripple eases gently.
 */
function computeFrontRadius(elapsedSec, maxRadius, speed, frontCurve) {
  const totalDuration = Math.max(0.4, maxRadius / Math.max(60, speed));
  const p = Math.min(1, elapsedSec / totalDuration);

  if (frontCurve === 'blast') {
    // Fast initial burst that decelerates gracefully across the city
    const eased = 1 - Math.pow(1 - p, 2.35);
    return { radius: eased * maxRadius, progress: p, done: p >= 1 };
  }
  if (frontCurve === 'ripple') {
    // Slight smooth acceleration out of the center then steady radial propagation
    const eased = p < 0.15 ? (p / 0.15) * (p / 0.15) * 0.12 : 0.12 + ((p - 0.15) / 0.85) * 0.88;
    return { radius: eased * maxRadius, progress: p, done: p >= 1 };
  }
  return { radius: p * maxRadius, progress: p, done: p >= 1 };
}

export class BuildingWaveEngine {
  constructor(map, options = {}) {
    this.map = map;
    this.onTelemetry = options.onTelemetry ?? null;
    this.onStateChange = options.onStateChange ?? null;

    this.mode = options.mode ?? 'ripple';
    this.speed = options.speed ?? WAVE_MODES[this.mode].speed;
    this.bandWidth = options.bandWidth ?? WAVE_MODES[this.mode].bandWidth;
    this.overshoot = options.overshoot ?? WAVE_MODES[this.mode].overshoot;
    this.showRing = options.showRing ?? true;
    this.crestHighlight = options.crestHighlight ?? true;

    /** @type {'idle' | 'running' | 'paused' | 'settled'} */
    this.state = 'idle';

    // Map<buildingId, { id, lng, lat, dist, settled }>
    this.registry = new Map();
    // Sorted array of building records for the active wave
    this.sortedBuildings = [];
    this.headIdx = 0;
    this.tailIdx = 0;

    this.epicenter = [0, 0];
    this.currentRadius = 0;
    this.maxRadius = 1500;
    this.elapsedSec = 0;
    this.lastFrameTime = 0;
    this.rafId = null;

    // FPS rolling measurement
    this._fpsFrames = 0;
    this._fpsLastMark = 0;
    this._currentFps = 0;
    this._lastTelemetryPush = 0;
    this._lastRingFade = -1;
    this._styleConfigured = false;
    this._pendingTileSync = false;

    this._handleSourceData = this._handleSourceData.bind(this);
    this._handleMoveEnd = this._handleMoveEnd.bind(this);
    this._tick = this._tick.bind(this);
  }

  /**
   * Patches OpenFreeMap Liberty's `building-3d` layer to read animated
   * `feature-state` properties and adds the optional ground shockwave ring.
   */
  configureStyle() {
    const map = this.map;
    if (!map.getLayer(BUILDING_LAYER_ID)) {
      console.warn(`Layer "${BUILDING_LAYER_ID}" not found in style.`);
      return false;
    }

    // Remove the flat 2D building footprint fill from interfering with the reveal
    // at z>=14 (Liberty already caps `building` at maxzoom 14, so it stays clean).
    map.setPaintProperty(BUILDING_LAYER_ID, 'fill-extrusion-height', [
      '*',
      ['coalesce', ['get', 'render_height'], 0],
      ['coalesce', ['feature-state', 'scale'], 0],
    ]);

    map.setPaintProperty(BUILDING_LAYER_ID, 'fill-extrusion-base', [
      '*',
      ['coalesce', ['get', 'render_min_height'], 0],
      ['coalesce', ['feature-state', 'scale'], 0],
    ]);

    // Per-feature fill-extrusion-opacity was added in MapLibre GL JS v6;
    // gracefully fall back to a constant opacity on MapLibre GL JS v5.
    const styleLayer = map.style?.getLayer?.(BUILDING_LAYER_ID);
    const opacitySpec =
      styleLayer?._transitionablePaint?._values?.['fill-extrusion-opacity']?.property
        ?.specification;
    const supportsDataDrivenOpacity = opacitySpec
      ? opacitySpec['property-type'] === 'data-driven'
      : true;

    if (supportsDataDrivenOpacity) {
      map.setPaintProperty(BUILDING_LAYER_ID, 'fill-extrusion-opacity', [
        '*',
        0.88,
        ['coalesce', ['feature-state', 'opacity'], 0],
      ]);
    } else {
      map.setPaintProperty(BUILDING_LAYER_ID, 'fill-extrusion-opacity', 0.88);
    }

    this._applyColorExpression();

    // Add ground shockwave/ripple ring layers right underneath building-3d
    if (!map.getSource(RING_SOURCE_ID)) {
      map.addSource(RING_SOURCE_ID, {
        type: 'geojson',
        data: EMPTY_FC,
      });

      map.addLayer(
        {
          id: RING_FILL_LAYER_ID,
          type: 'fill',
          source: RING_SOURCE_ID,
          filter: ['==', ['get', 'kind'], 'band'],
          paint: {
            'fill-color': WAVE_MODES[this.mode].ringColor,
            'fill-opacity': 0.08,
          },
        },
        BUILDING_LAYER_ID,
      );

      map.addLayer(
        {
          id: RING_OUTER_LAYER_ID,
          type: 'line',
          source: RING_SOURCE_ID,
          filter: ['==', ['get', 'kind'], 'outer'],
          paint: {
            'line-color': WAVE_MODES[this.mode].ringColor,
            'line-width': 2.5,
            'line-opacity': 0.72,
            'line-blur': 1.5,
          },
        },
        BUILDING_LAYER_ID,
      );

      map.addLayer(
        {
          id: RING_INNER_LAYER_ID,
          type: 'line',
          source: RING_SOURCE_ID,
          filter: ['==', ['get', 'kind'], 'inner'],
          paint: {
            'line-color': WAVE_MODES[this.mode].ringColor,
            'line-width': 1.25,
            'line-opacity': 0.35,
            'line-blur': 2,
          },
        },
        BUILDING_LAYER_ID,
      );
    }

    map.on('sourcedata', this._handleSourceData);
    map.on('moveend', this._handleMoveEnd);
    this._styleConfigured = true;
    return true;
  }

  _applyColorExpression() {
    if (!this.map.getLayer(BUILDING_LAYER_ID)) return;

    const crestHex = WAVE_MODES[this.mode].crestColor;
    // Preserve Liberty's warm architectural stone aesthetic with subtle height shading
    const baseColor = [
      'interpolate',
      ['linear'],
      ['coalesce', ['get', 'render_height'], 0],
      0, 'hsl(35, 11%, 90%)',
      25, 'hsl(35, 9%, 84%)',
      80, 'hsl(215, 10%, 79%)',
      200, 'hsl(215, 14%, 73%)',
    ];

    if (this.crestHighlight) {
      this.map.setPaintProperty(BUILDING_LAYER_ID, 'fill-extrusion-color', [
        'interpolate',
        ['linear'],
        ['coalesce', ['feature-state', 'crest'], 0],
        0, baseColor,
        1, crestHex,
      ]);
    } else {
      this.map.setPaintProperty(BUILDING_LAYER_ID, 'fill-extrusion-color', baseColor);
    }

    // Update ring tint too
    const ringHex = WAVE_MODES[this.mode].ringColor;
    if (this.map.getLayer(RING_FILL_LAYER_ID)) {
      this.map.setPaintProperty(RING_FILL_LAYER_ID, 'fill-color', ringHex);
      this.map.setPaintProperty(RING_OUTER_LAYER_ID, 'line-color', ringHex);
      this.map.setPaintProperty(RING_INNER_LAYER_ID, 'line-color', ringHex);
    }
  }

  setMode(mode) {
    if (!WAVE_MODES[mode]) return;
    this.mode = mode;
    const preset = WAVE_MODES[mode];
    this.speed = preset.speed;
    this.bandWidth = preset.bandWidth;
    this.overshoot = preset.overshoot;
    this._applyColorExpression();
  }

  setConfig(partial) {
    if (partial.speed !== undefined) this.speed = partial.speed;
    if (partial.bandWidth !== undefined) this.bandWidth = partial.bandWidth;
    if (partial.overshoot !== undefined) this.overshoot = partial.overshoot;
    if (partial.showRing !== undefined) {
      this.showRing = partial.showRing;
      if (!this.showRing) this._clearRing();
    }
    if (partial.crestHighlight !== undefined) {
      this.crestHighlight = partial.crestHighlight;
      this._applyColorExpression();
    }
  }

  /**
   * Computes local planar distance in meters from `this.epicenter`.
   */
  _distanceFromEpicenter(lng, lat) {
    const [eLng, eLat] = this.epicenter;
    const cosLat = Math.cos((eLat * Math.PI) / 180);
    const dx = (lng - eLng) * METERS_PER_DEG_LAT * cosLat;
    const dy = (lat - eLat) * METERS_PER_DEG_LAT;
    return Math.hypot(dx, dy);
  }

  /**
   * Scans loaded `openmaptiles` building features and returns new records
   * not yet present in `this.registry`.
   */
  _collectLoadedBuildings() {
    if (!this.map.getSource(SOURCE_ID)) return [];

    const features = this.map.querySourceFeatures(SOURCE_ID, {
      sourceLayer: SOURCE_LAYER,
      filter: ['!', ['has', 'hide_3d']],
    });

    const newlyDiscovered = [];
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      if (f.id === undefined || f.id === null) continue;
      if (this.registry.has(f.id)) continue;

      const centroid = getFeatureCentroid(f.geometry);
      if (!centroid) continue;

      const record = {
        id: f.id,
        lng: centroid[0],
        lat: centroid[1],
        dist: this._distanceFromEpicenter(centroid[0], centroid[1]),
        settled: false,
      };
      this.registry.set(f.id, record);
      newlyDiscovered.push(record);
    }

    return newlyDiscovered;
  }

  /**
   * Computes a generous max radius covering the visible viewport corners from the epicenter.
   */
  _computeTargetMaxRadius() {
    const bounds = this.map.getBounds();
    const corners = [
      [bounds.getWest(), bounds.getNorth()],
      [bounds.getEast(), bounds.getNorth()],
      [bounds.getEast(), bounds.getSouth()],
      [bounds.getWest(), bounds.getSouth()],
    ];

    let maxCornerDist = 0;
    for (const [lng, lat] of corners) {
      const d = this._distanceFromEpicenter(lng, lat);
      if (d > maxCornerDist) maxCornerDist = d;
    }

    // Also inspect farthest known building within 1.5x viewport corner distance
    let maxBuildingDist = 0;
    const cap = Math.max(maxCornerDist * 1.25, 600);
    for (const rec of this.registry.values()) {
      if (rec.dist <= cap && rec.dist > maxBuildingDist) {
        maxBuildingDist = rec.dist;
      }
    }

    const spatialExtent = Math.max(maxCornerDist, maxBuildingDist, 450);
    return spatialExtent + this.bandWidth * 1.15;
  }

  /**
   * Reveals all buildings immediately at full height (used for reduced motion).
   */
  revealAllImmediately() {
    this._stopLoop();
    this._clearRing();
    this._collectLoadedBuildings();

    for (const rec of this.registry.values()) {
      this._setBuildingState(rec.id, 1, 1, 0);
      rec.settled = true;
    }

    this._setState('settled');
    this._emitTelemetry(true);
  }

  /**
   * Resets all known buildings to ground level (invisible) in preparation for a wave.
   */
  hideAll() {
    this._stopLoop();
    this._clearRing();
    this.registry.clear();
    this.sortedBuildings = [];
    if (this.map.getSource(SOURCE_ID)) {
      this.map.removeFeatureState({ source: SOURCE_ID, sourceLayer: SOURCE_LAYER });
    }
    this.currentRadius = 0;
    this._setState('idle');
  }

  /**
   * Starts a fresh expanding radial 3D building wave from `[lng, lat]`
   * (defaults to the current map center).
   */
  launch(originLngLat = null) {
    if (!this._styleConfigured) return;

    this._stopLoop();

    if (originLngLat) {
      this.epicenter = Array.isArray(originLngLat)
        ? originLngLat
        : [originLngLat.lng, originLngLat.lat];
    } else {
      const center = this.map.getCenter();
      this.epicenter = [center.lng, center.lat];
    }

    // Reset all feature states in O(1) and index only the currently loaded tiles
    if (this.map.getSource(SOURCE_ID)) {
      this.map.removeFeatureState({ source: SOURCE_ID, sourceLayer: SOURCE_LAYER });
    }
    this.registry.clear();
    this._collectLoadedBuildings();

    // Sort ascending by distance for O(active-band) per-frame updates
    this.sortedBuildings = Array.from(this.registry.values());
    this.sortedBuildings.sort((a, b) => a.dist - b.dist);

    this.headIdx = 0;
    this.tailIdx = 0;
    this.currentRadius = 0;
    this.elapsedSec = 0;
    this.maxRadius = this._computeTargetMaxRadius();

    this._fpsFrames = 0;
    this._fpsLastMark = performance.now();
    this.lastFrameTime = performance.now();

    this._setState('running');
    this._emitTelemetry(true);
    this.rafId = requestAnimationFrame(this._tick);
  }

  pause() {
    if (this.state !== 'running') return;
    this._stopLoop();
    this._setState('paused');
    this._emitTelemetry(true);
  }

  resume() {
    if (this.state !== 'paused') return;
    this.lastFrameTime = performance.now();
    this._fpsFrames = 0;
    this._fpsLastMark = this.lastFrameTime;
    this._setState('running');
    this._emitTelemetry(true);
    this.rafId = requestAnimationFrame(this._tick);
  }

  togglePause() {
    if (this.state === 'running') {
      this.pause();
    } else if (this.state === 'paused') {
      this.resume();
    }
  }

  _stopLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _setState(nextState) {
    if (this.state === nextState) return;
    this.state = nextState;
    if (this.onStateChange) {
      this.onStateChange(nextState);
    }
  }

  _setBuildingState(id, scale, opacity, crest) {
    this.map.setFeatureState(
      { source: SOURCE_ID, sourceLayer: SOURCE_LAYER, id },
      { scale, opacity, crest },
    );
  }

  /**
   * Handles newly streamed vector tiles:
   * - While running: splices newly loaded buildings into the radial sweep seamlessly.
   * - Once settled: reveals newly panned buildings immediately so none stay hidden.
   */
  _handleSourceData(e) {
    if (e.sourceId !== SOURCE_ID || !e.isSourceLoaded) return;
    if (this._pendingTileSync) return;

    this._pendingTileSync = true;
    queueMicrotask(() => {
      this._pendingTileSync = false;
      this._syncNewTiles();
    });
  }

  _handleMoveEnd() {
    if (this.state === 'settled') {
      this._syncNewTiles();
    }
  }

  _syncNewTiles() {
    const added = this._collectLoadedBuildings();
    if (added.length === 0) return;

    if (this.state === 'settled') {
      for (const rec of added) {
        this._setBuildingState(rec.id, 1, 1, 0);
        rec.settled = true;
      }
      this._emitTelemetry(true);
      return;
    }

    if (this.state === 'running' || this.state === 'paused') {
      const tailRadius = this.currentRadius - this.bandWidth;
      let needsResort = false;

      for (const rec of added) {
        if (rec.dist <= tailRadius) {
          this._setBuildingState(rec.id, 1, 1, 0);
          rec.settled = true;
        } else {
          this._setBuildingState(rec.id, 0, 0, 0);
          this.sortedBuildings.push(rec);
          needsResort = true;
        }
      }

      if (needsResort) {
        // Re-sort unsettled portion cleanly and reset pointers to first unsettled item
        this.sortedBuildings = this.sortedBuildings.filter((r) => !r.settled);
        this.sortedBuildings.sort((a, b) => a.dist - b.dist);
        this.tailIdx = 0;
        this.headIdx = 0;
        while (
          this.headIdx < this.sortedBuildings.length &&
          this.sortedBuildings[this.headIdx].dist <= this.currentRadius
        ) {
          this.headIdx++;
        }
      }

      // Extend max radius if newly arrived viewport buildings are farther out
      const refreshedMax = this._computeTargetMaxRadius();
      if (refreshedMax > this.maxRadius) {
        this.maxRadius = refreshedMax;
      }
    }
  }

  _updateRing(radius, progress) {
    const src = this.map.getSource(RING_SOURCE_ID);
    if (!src) return;

    if (!this.showRing || radius <= 2 || progress >= 1) {
      this._clearRing();
      return;
    }

    const [lng, lat] = this.epicenter;
    const outerRing = buildCircleRing(lng, lat, radius);
    const innerRadius = Math.max(0, radius - this.bandWidth * 0.65);

    const features = [
      {
        type: 'Feature',
        properties: { kind: 'outer' },
        geometry: { type: 'LineString', coordinates: outerRing },
      },
    ];

    if (innerRadius > 4) {
      const innerRing = buildCircleRing(lng, lat, innerRadius);
      // GeoJSON donut polygon: outer ring CCW, inner ring CW
      features.push({
        type: 'Feature',
        properties: { kind: 'band' },
        geometry: {
          type: 'Polygon',
          coordinates: [outerRing, [...innerRing].reverse()],
        },
      });
      features.push({
        type: 'Feature',
        properties: { kind: 'inner' },
        geometry: { type: 'LineString', coordinates: innerRing },
      });
    } else {
      features.push({
        type: 'Feature',
        properties: { kind: 'band' },
        geometry: {
          type: 'Polygon',
          coordinates: [outerRing],
        },
      });
    }

    // Fade ring smoothly near the end of its sweep (only push paint update when changed)
    const fadeOut = progress > 0.78 ? Math.max(0, (1 - progress) / 0.22) : 1;
    if (Math.abs(fadeOut - this._lastRingFade) > 0.005) {
      this._lastRingFade = fadeOut;
      this.map.setPaintProperty(RING_OUTER_LAYER_ID, 'line-opacity', 0.75 * fadeOut);
      this.map.setPaintProperty(RING_INNER_LAYER_ID, 'line-opacity', 0.34 * fadeOut);
      this.map.setPaintProperty(RING_FILL_LAYER_ID, 'fill-opacity', 0.08 * fadeOut);
    }

    src.setData({ type: 'FeatureCollection', features });
  }

  _clearRing() {
    this._lastRingFade = -1;
    const src = this.map.getSource(RING_SOURCE_ID);
    if (src) {
      src.setData(EMPTY_FC);
    }
  }

  _tick(now) {
    if (this.state !== 'running') return;

    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;
    this.elapsedSec += dt;

    // Update rolling FPS
    this._fpsFrames++;
    if (now - this._fpsLastMark >= 350) {
      this._currentFps = Math.round((this._fpsFrames * 1000) / (now - this._fpsLastMark));
      this._fpsFrames = 0;
      this._fpsLastMark = now;
    }

    const frontCurve = WAVE_MODES[this.mode].frontCurve;
    const { radius, progress, done } = computeFrontRadius(
      this.elapsedSec,
      this.maxRadius,
      this.speed,
      frontCurve,
    );
    this.currentRadius = radius;

    const list = this.sortedBuildings;
    const len = list.length;
    const band = Math.max(20, this.bandWidth);
    const tailRadius = radius - band;

    // 1. Advance leading edge pointer
    while (this.headIdx < len && list[this.headIdx].dist <= radius) {
      this.headIdx++;
    }

    // 2. Finalize buildings that the trailing edge has completely passed
    while (this.tailIdx < this.headIdx && list[this.tailIdx].dist <= tailRadius) {
      const rec = list[this.tailIdx];
      if (!rec.settled) {
        this._setBuildingState(rec.id, 1, 1, 0);
        rec.settled = true;
      }
      this.tailIdx++;
    }

    // 3. Animate ONLY buildings currently inside the active wave band
    for (let i = this.tailIdx; i < this.headIdx; i++) {
      const rec = list[i];
      const u = (radius - rec.dist) / band;
      const { scale, opacity, crest } = evaluateWaveProfile(u, this.mode, this.overshoot);
      this._setBuildingState(rec.id, scale, opacity, crest);
    }

    // 4. Sync ground shockwave ring
    this._updateRing(radius, progress);

    if (done) {
      // Ensure every remaining building settles cleanly at full height
      for (const rec of this.registry.values()) {
        if (!rec.settled) {
          this._setBuildingState(rec.id, 1, 1, 0);
          rec.settled = true;
        }
      }
      this._clearRing();
      this.rafId = null;
      this._setState('settled');
      this._emitTelemetry(true);
      return;
    }

    if (now - this._lastTelemetryPush >= 80) {
      this._emitTelemetry(false);
      this._lastTelemetryPush = now;
    }

    this.rafId = requestAnimationFrame(this._tick);
  }

  _emitTelemetry(force) {
    if (!this.onTelemetry) return;
    if (!force && this.state !== 'running') return;

    this.onTelemetry({
      state: this.state,
      radiusMeters: Math.round(this.currentRadius),
      activeCount: Math.max(0, this.headIdx - this.tailIdx),
      totalCount: this.registry.size,
      fps: this._currentFps,
    });
  }

  destroy() {
    this._stopLoop();
    this.map.off('sourcedata', this._handleSourceData);
    this.map.off('moveend', this._handleMoveEnd);
  }
}
