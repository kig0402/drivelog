/* =========================================================
   DriveLog GPS Filter, Kalman/RDP Smoothing, OSRM Map Matching & GPX Parser
   ========================================================= */
(function (global) {
  'use strict';

  const CONFIG = Object.freeze({
    MAX_ACCURACY_METERS: 25,       // Reject points with accuracy > 25m
    MIN_SPEED_KMH: 3.0,            // Filter stationary / crawl jitter < 3 km/h
    MAX_SPEED_KMH: 200.0,          // Reject impossible GPS teleport spikes > 200 km/h
    MIN_DISTANCE_METERS: 6.0,      // Minimum displacement for live points
    STATIONARY_OVERRIDE_M: 18.0,   // Accept if moved >= 18m even when speed=0
    SPIKE_JUMP_METERS: 90.0,       // Retroactive single-point spike threshold
    SPIKE_BYPASS_RATIO: 2.3,       // (d(prev,cur)+d(cur,next))/d(prev,next) >= ratio -> spike
    KALMAN_Q_MPS: 3.5,             // Process noise tuned for vehicle motion
    KALMAN_MEAS_ACC_M: 10.0,       // Measurement noise assumption (m)
    RDP_EPSILON_METERS: 6.0,       // Douglas-Peucker simplification tolerance (m)
    OSRM_MATCH_URL: 'https://router.project-osrm.org/match/v1/driving/',
    OSRM_CHUNK_SIZE: 85,           // Safe URL length chunk size for OSRM Match API
    OSRM_TIMEOUT_MS: 8000
  });

  const EARTH_R = 6371000;

  function toRad(deg) {
    return (deg * Math.PI) / 180;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function toLatLng(pt) {
    if (Array.isArray(pt) && pt.length >= 2) {
      const lat = Number(pt[0]);
      const lng = Number(pt[1]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return [lat, lng];
    } else if (pt && typeof pt === 'object') {
      const lat = Number(pt.lat);
      const lng = Number(pt.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return [lat, lng];
    }
    return null;
  }

  function normalizeCoords(rawPoints) {
    if (!Array.isArray(rawPoints)) return [];
    const out = [];
    for (let i = 0; i < rawPoints.length; i++) {
      const pair = toLatLng(rawPoints[i]);
      if (pair) out.push(pair);
    }
    return out;
  }

  /**
   * 1. Real-time collection-stage filter for web/fallback geolocation.
   */
  function isValidDrivePoint(prevPt, nextPt) {
    if (!nextPt || !Number.isFinite(nextPt.lat) || !Number.isFinite(nextPt.lng)) {
      return { valid: false, reason: 'invalid', distM: 0, speedKmh: 0 };
    }
    if (
      typeof nextPt.accuracy === 'number' &&
      Number.isFinite(nextPt.accuracy) &&
      nextPt.accuracy > CONFIG.MAX_ACCURACY_METERS
    ) {
      return { valid: false, reason: 'accuracy', distM: 0, speedKmh: 0 };
    }
    if (!prevPt) {
      const s = typeof nextPt.speed === 'number' && nextPt.speed >= 0 ? nextPt.speed * 3.6 : 0;
      return { valid: true, distM: 0, speedKmh: s };
    }

    const distM = haversineMeters(prevPt.lat, prevPt.lng, nextPt.lat, nextPt.lng);
    const dtSec = Math.max(0.5, ((nextPt.ts || Date.now()) - (prevPt.ts || 0)) / 1000);
    const calcKmh = (distM / dtSec) * 3.6;
    const reportedKmh =
      typeof nextPt.speed === 'number' && Number.isFinite(nextPt.speed) && nextPt.speed >= 0
        ? nextPt.speed * 3.6
        : calcKmh;

    if (calcKmh > CONFIG.MAX_SPEED_KMH) {
      return { valid: false, reason: 'spike', distM, speedKmh: calcKmh };
    }
    if (reportedKmh < CONFIG.MIN_SPEED_KMH && distM < CONFIG.STATIONARY_OVERRIDE_M) {
      return { valid: false, reason: 'stationary', distM, speedKmh: 0 };
    }
    if (distM < CONFIG.MIN_DISTANCE_METERS) {
      return { valid: false, reason: 'min_dist', distM, speedKmh: reportedKmh };
    }

    const speedKmh = Math.min(CONFIG.MAX_SPEED_KMH, reportedKmh > 1 ? reportedKmh : calcKmh);
    return { valid: true, distM, speedKmh };
  }

  /**
   * 2. Retroactive single-point spike removal.
   */
  function despikeRoute(coords) {
    if (coords.length < 3) return coords.slice();
    const out = [coords[0]];
    for (let i = 1; i < coords.length - 1; i++) {
      const prev = out[out.length - 1];
      const cur = coords[i];
      const next = coords[i + 1];
      const d1 = haversineMeters(prev[0], prev[1], cur[0], cur[1]);
      const d2 = haversineMeters(cur[0], cur[1], next[0], next[1]);
      const direct = Math.max(1, haversineMeters(prev[0], prev[1], next[0], next[1]));
      if (d1 > CONFIG.SPIKE_JUMP_METERS && (d1 + d2) / direct >= CONFIG.SPIKE_BYPASS_RATIO) {
        continue;
      }
      out.push(cur);
    }
    out.push(coords[coords.length - 1]);
    return out;
  }

  /**
   * 3. Lightweight 2D Kalman Filter for smooth driving curves.
   */
  function kalmanSmoothRoute(coords) {
    if (coords.length < 3) return coords.slice();
    const q = CONFIG.KALMAN_Q_MPS;
    const acc = CONFIG.KALMAN_MEAS_ACC_M;
    let lat = coords[0][0];
    let lng = coords[0][1];
    let variance = acc * acc;
    const out = [[lat, lng]];

    for (let i = 1; i < coords.length; i++) {
      const mLat = coords[i][0];
      const mLng = coords[i][1];
      variance += 2.0 * q * q; // ~2s nominal interval
      const k = variance / (variance + acc * acc);
      lat += k * (mLat - lat);
      lng += k * (mLng - lng);
      variance = (1 - k) * variance;
      out.push([lat, lng]);
    }
    // Preserve exact endpoint for destination accuracy
    out[out.length - 1] = coords[coords.length - 1];
    return out;
  }

  function pointLineDistMeters(p, a, b) {
    const cosLat = Math.cos(toRad(a[0]));
    const px = (p[1] - a[1]) * 111320 * cosLat;
    const py = (p[0] - a[0]) * 110540;
    const bx = (b[1] - a[1]) * 111320 * cosLat;
    const by = (b[0] - a[0]) * 110540;
    const lenSq = bx * bx + by * by;
    if (lenSq < 1e-6) return Math.hypot(px, py);
    const t = Math.max(0, Math.min(1, (px * bx + py * by) / lenSq));
    return Math.hypot(px - t * bx, py - t * by);
  }

  /**
   * 4. Ramer-Douglas-Peucker simplification.
   */
  function simplifyRDP(coords, epsilonM = CONFIG.RDP_EPSILON_METERS) {
    if (coords.length <= 2) return coords.slice();
    const stack = [[0, coords.length - 1]];
    const keep = new Uint8Array(coords.length);
    keep[0] = 1;
    keep[coords.length - 1] = 1;

    while (stack.length > 0) {
      const [start, end] = stack.pop();
      let maxDist = 0;
      let maxIdx = -1;
      for (let i = start + 1; i < end; i++) {
        const d = pointLineDistMeters(coords[i], coords[start], coords[end]);
        if (d > maxDist) {
          maxDist = d;
          maxIdx = i;
        }
      }
      if (maxDist > epsilonM && maxIdx !== -1) {
        keep[maxIdx] = 1;
        stack.push([start, maxIdx], [maxIdx, end]);
      }
    }

    const out = [];
    for (let i = 0; i < coords.length; i++) {
      if (keep[i]) {
        out.push([
          Math.round(coords[i][0] * 1e6) / 1e6,
          Math.round(coords[i][1] * 1e6) / 1e6
        ]);
      }
    }
    return out;
  }

  /**
   * Full local smoothing pipeline: normalize -> despike -> Kalman -> RDP.
   */
  function smoothDriveRoute(rawPoints) {
    const coords = normalizeCoords(rawPoints);
    if (coords.length < 3) return coords;
    const despiked = despikeRoute(coords);
    const kalman = kalmanSmoothRoute(despiked);
    return simplifyRDP(kalman, CONFIG.RDP_EPSILON_METERS);
  }

  function routeDistanceKm(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return 0;
    let totalM = 0;
    for (let i = 1; i < coords.length; i++) {
      totalM += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    return Math.round((totalM / 1000) * 100) / 100;
  }

  /**
   * 5. Optional OSRM Match API (Map Matching / Road Snapping).
   * Falls back cleanly to local Kalman + RDP route on network error or non-Ok response.
   */
  async function snapRouteToOSRM(rawPoints) {
    const localSmoothed = smoothDriveRoute(rawPoints);
    if (localSmoothed.length < 2 || !navigator.onLine) {
      return { points: localSmoothed, matched: false };
    }

    // Downsample before OSRM if very dense (keeping ~15m+ spacing)
    const sampled = simplifyRDP(localSmoothed, 10.0);
    if (sampled.length < 2) {
      return { points: localSmoothed, matched: false };
    }

    const chunkSize = CONFIG.OSRM_CHUNK_SIZE;
    const merged = [];

    try {
      for (let start = 0; start < sampled.length; start += chunkSize - 1) {
        const chunk = sampled.slice(start, start + chunkSize);
        if (chunk.length < 2) break;

        const coordStr = chunk.map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
        const radiuses = chunk.map(() => '25').join(';');
        const url = `${CONFIG.OSRM_MATCH_URL}${coordStr}?geometries=geojson&overview=full&tidy=true&radiuses=${radiuses}`;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), CONFIG.OSRM_TIMEOUT_MS);
        let res;
        try {
          res = await fetch(url, { signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }

        if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
        const data = await res.json();
        if (data.code !== 'Ok' || !Array.isArray(data.matchings) || !data.matchings.length) {
          throw new Error(`OSRM match failed: ${data.code}`);
        }

        for (const m of data.matchings) {
          const geom = m?.geometry?.coordinates;
          if (!Array.isArray(geom)) continue;
          for (const c of geom) {
            const lat = Math.round(c[1] * 1e6) / 1e6;
            const lng = Math.round(c[0] * 1e6) / 1e6;
            if (
              !merged.length ||
              merged[merged.length - 1][0] !== lat ||
              merged[merged.length - 1][1] !== lng
            ) {
              merged.push([lat, lng]);
            }
          }
        }
      }

      if (merged.length >= 2) {
        return { points: merged, matched: true };
      }
    } catch (err) {
      console.warn('[DriveLog] OSRM Match fallback to local Kalman+RDP:', err?.message || err);
    }

    return { points: localSmoothed, matched: false };
  }

  /**
   * 6. Parse GPX XML file into a DriveLog trip object.
   */
  function parseGpxText(xmlText, fileName = '') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    if (doc.querySelector('parsererror')) {
      throw new Error('올바른 GPX XML 형식이 아닙니다.');
    }

    const trkpts = Array.from(doc.querySelectorAll('trkpt, rtept'));
    if (trkpts.length < 2) {
      throw new Error('GPX 파일에 충분한 GPS 좌표(2개 이상)가 없습니다.');
    }

    const rawPoints = [];
    let totalDistM = 0;
    let maxSpeedKmh = 0;
    let prev = null;

    for (const el of trkpts) {
      const lat = parseFloat(el.getAttribute('lat'));
      const lng = parseFloat(el.getAttribute('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const timeEl = el.querySelector('time');
      const ts = timeEl && timeEl.textContent ? Date.parse(timeEl.textContent.trim()) : NaN;
      const validTs = Number.isFinite(ts) ? ts : null;

      let speedKmh = 0;
      if (prev) {
        const d = haversineMeters(prev.lat, prev.lng, lat, lng);
        const dtSec = validTs && prev.ts ? Math.max(0.5, (validTs - prev.ts) / 1000) : 2.0;
        const spd = (d / dtSec) * 3.6;
        if (spd > CONFIG.MAX_SPEED_KMH) continue; // drop obvious spike
        if (d < 3.0 && spd < CONFIG.MIN_SPEED_KMH) continue; // drop stationary drift
        totalDistM += d;
        speedKmh = spd;
        if (speedKmh > maxSpeedKmh) maxSpeedKmh = speedKmh;
      }

      const pt = { lat, lng, ts: validTs, speedKmh };
      rawPoints.push([
        Math.round(lat * 1e6) / 1e6,
        Math.round(lng * 1e6) / 1e6,
        validTs || 0,
        Math.round(speedKmh * 10) / 10
      ]);
      prev = pt;
    }

    if (rawPoints.length < 2) {
      throw new Error('유효한 주행 좌표를 추출하지 못했습니다.');
    }

    const firstTs = rawPoints[0][2] || Date.now() - 1800 * 1000;
    const lastTs = rawPoints[rawPoints.length - 1][2] || Date.now();
    const durationSec = Math.max(60, Math.round((lastTs - firstTs) / 1000));
    const smoothed = smoothDriveRoute(rawPoints);
    const distKm = Math.round((totalDistM / 1000) * 100) / 100 || routeDistanceKm(smoothed);
    const avgSpeedKmh = Math.round((distKm / (durationSec / 3600)) * 10) / 10;

    const toDateKey = (ms) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const toLocalIso = (ms) => {
      const d = new Date(ms);
      return `${toDateKey(ms)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    };

    return {
      id: `gpx-${firstTs}-${Math.random().toString(36).slice(2, 7)}`,
      date: toDateKey(firstTs),
      startTime: toLocalIso(firstTs),
      endTime: toLocalIso(lastTs),
      durationSec,
      distanceKm: distKm,
      avgSpeedKmh: Math.min(200, avgSpeedKmh),
      maxSpeedKmh: Math.round(Math.min(200, maxSpeedKmh || avgSpeedKmh * 1.3) * 10) / 10,
      source: 'gpx',
      btDeviceName: fileName ? `GPX: ${fileName}` : 'GPX 가져오기',
      originAddress: '',
      destinationAddress: '',
      originName: '',
      destinationName: '',
      points: smoothed,
      rawPointCount: rawPoints.length,
      osrmMatched: false
    };
  }

  global.DriveGpsFilter = {
    CONFIG,
    haversineMeters,
    normalizeCoords,
    isValidDrivePoint,
    despikeRoute,
    kalmanSmoothRoute,
    simplifyRDP,
    smoothDriveRoute,
    routeDistanceKm,
    snapRouteToOSRM,
    parseGpxText
  };
})(window);
