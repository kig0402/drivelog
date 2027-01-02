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
    OSRM_ROUTE_URL: 'https://router.project-osrm.org/route/v1/driving/',
    // 2027-01-02 (v1.0.52): 공개 OSRM 데모 서버의 /match 는 trace 좌표를 요청당 10개까지만 받는다
    // (11개 이상 → HTTP 400 TooBig "Too many trace coordinates"). 청크를 10개(겹침 1점)로 제한한다.
    OSRM_CHUNK_SIZE: 10,           // Max trace coordinates per OSRM /match request (demo server limit)
    OSRM_MATCH_RADIUS_LADDER: Object.freeze([35, 100, 300]), // NoMatch 시 넓혀 재시도하는 GPS 표준편차(m)
    OSRM_MATCH_THIN_M: 30.0,       // 매칭 입력 전 좌표 간 최소 간격(m)
    OSRM_GAP_SPLIT_M: 150.0,       // 이 이상 GPS 공백은 별도 트랙으로 나눠 매칭하고 /route 로 연결
    OSRM_BRIDGE_MIN_M: 25.0,       // 도로 매칭 조각 사이가 이보다 벌어지면 /route 로 도로 경로 연결
    OSRM_REQUEST_GAP_MS: 80,       // 공개 서버 예절: 연속 요청 사이 간격
    OSRM_RETRY_DELAY_MS: 250,      // NoMatch 반경 완화 재시도 전 대기
    OSRM_MAX_DETOUR_RATIO: 5.0,    // 결과가 원본보다 비정상적으로 길면(우회 오류) 폴백
    ROAD_MATCH_VERSION: 2,         // 도로 보정 파이프라인 버전 (올리면 기존 기록 자동 재보정)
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

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function polylineLengthMeters(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < coords.length; i++) {
      total += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    return total;
  }

  function coordParam(p) {
    return `${p[1].toFixed(6)},${p[0].toFixed(6)}`;
  }

  function geometryToLatLngs(geometry) {
    const coords = geometry && geometry.coordinates;
    if (!Array.isArray(coords)) return [];
    const out = [];
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i];
      if (!Array.isArray(c) || c.length < 2) continue;
      const lng = Number(c[0]);
      const lat = Number(c[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      out.push([Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]);
    }
    return out;
  }

  function appendUniqueCoords(target, coords) {
    if (!Array.isArray(coords)) return;
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i];
      const last = target[target.length - 1];
      if (last && last[0] === c[0] && last[1] === c[1]) continue;
      target.push(c);
    }
  }

  /** 150m 이상 벌어진 GPS 공백을 기준으로 트랙을 나눈다 (공백은 나중에 /route 로 도로 연결). */
  function splitTraceAtGaps(coords, gapM = CONFIG.OSRM_GAP_SPLIT_M) {
    const runs = [];
    let cur = [];
    for (let i = 0; i < (coords || []).length; i++) {
      const p = coords[i];
      if (cur.length) {
        const prev = cur[cur.length - 1];
        if (haversineMeters(prev[0], prev[1], p[0], p[1]) > gapM) {
          runs.push(cur);
          cur = [];
        }
      }
      cur.push(p);
    }
    if (cur.length) runs.push(cur);
    return runs;
  }

  /** 매칭 입력 전 좌표를 minStepM 간격으로 솎아낸다 (요청 수를 줄이고 공개 서버 부담을 낮춘다). */
  function thinTraceForMatch(coords, minStepM = CONFIG.OSRM_MATCH_THIN_M) {
    if (!Array.isArray(coords) || coords.length <= 2) return (coords || []).slice();
    const out = [coords[0]];
    for (let i = 1; i < coords.length - 1; i++) {
      const last = out[out.length - 1];
      if (haversineMeters(last[0], last[1], coords[i][0], coords[i][1]) >= minStepM) out.push(coords[i]);
    }
    const tail = coords[coords.length - 1];
    const lastKept = out[out.length - 1];
    if (lastKept[0] !== tail[0] || lastKept[1] !== tail[1]) out.push(tail);
    return out;
  }

  /** 좌표 배열을 maxLen(기본 10) 이하 청크로 나눈다. 청크 경계는 1점을 겹쳐 매칭 결과가 끊기지 않게 한다. */
  function chunkTrace(points, maxLen = CONFIG.OSRM_CHUNK_SIZE) {
    if (!Array.isArray(points) || points.length < 2) return [];
    if (points.length <= maxLen) return [points.slice()];
    const chunks = [];
    let start = 0;
    while (start < points.length - 1) {
      const chunk = points.slice(start, start + maxLen);
      if (chunk.length >= 2) chunks.push(chunk);
      if (start + maxLen >= points.length) break;
      start += maxLen - 1;
    }
    return chunks;
  }

  // 한 번의 snapRouteToOSRM 실행 중 서버 다운(네트워크 오류·429·5xx)이 확인되면 남은 청크 요청을 건너뛴다.
  let osrmUnavailable = false;

  async function fetchOsrmJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONFIG.OSRM_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal });
      let data = null;
      try {
        data = await res.json();
      } catch (_) {}
      if (res.status === 0 || res.status === 429 || res.status >= 500) osrmUnavailable = true;
      return { ok: res.ok, status: res.status, data };
    } catch (_) {
      osrmUnavailable = true; // 타임아웃·네트워크 끊김
      return { ok: false, status: 0, data: null };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * /match 한 청크(≤10 좌표). NoMatch/NoSegment 면 radiuses 를 넓혀 재시도.
   * TooBig · 429 · 5xx · 네트워크 오류는 반경을 바꿔도 소용없으므로 즉시 null.
   */
  async function requestOsrmMatchChunk(chunk) {
    const coords = chunk.map(coordParam).join(';');
    const ladder = CONFIG.OSRM_MATCH_RADIUS_LADDER;
    for (let i = 0; i < ladder.length; i++) {
      const radius = ladder[i];
      const radiuses = chunk.map(() => String(radius)).join(';');
      const url = `${CONFIG.OSRM_MATCH_URL}${coords}?geometries=geojson&overview=full&tidy=true&radiuses=${radiuses}`;
      const res = await fetchOsrmJson(url);
      if (!res.data) return null;
      if (res.ok && res.data.code === 'Ok' && Array.isArray(res.data.matchings) && res.data.matchings.length) {
        return res.data;
      }
      const code = res.data.code;
      if (res.status === 400 && (code === 'NoMatch' || code === 'NoSegment')) {
        if (i < ladder.length - 1) {
          await sleepMs(CONFIG.OSRM_RETRY_DELAY_MS);
          continue;
        }
      }
      return null;
    }
    return null;
  }

  /** /route 로 주어진 좌표들을 순서대로 통과하는 도로 경로를 받는다 (최대 100좌표). */
  async function requestOsrmRoute(points) {
    if (!Array.isArray(points) || points.length < 2) return null;
    const coords = points.map(coordParam).join(';');
    const url = `${CONFIG.OSRM_ROUTE_URL}${coords}?geometries=geojson&overview=full&continue_straight=false`;
    const res = await fetchOsrmJson(url);
    if (!res.data) return null;
    if (res.ok && res.data.code === 'Ok' && Array.isArray(res.data.routes) && res.data.routes.length) {
      const geom = geometryToLatLngs(res.data.routes[0] && res.data.routes[0].geometry);
      if (geom.length >= 2) return geom;
    }
    return null;
  }

  /**
   * 연속 트랙(run) 하나를 청크별로 매칭해 도로 형상 조각들의 배열로 돌려준다.
   * 매칭이 실패한 청크는 /route 로 대체하고, 그것도 실패하면 그 청크 좌표 직선을 쓴다.
   */
  async function matchRunToPieces(run) {
    const pieces = [];
    let totalChunks = 0;
    let roadChunks = 0;
    if (!Array.isArray(run) || !run.length) return { pieces, totalChunks, roadChunks };
    if (run.length < 2) {
      pieces.push([run[0][0], run[0][1]]);
      return { pieces, totalChunks: 1, roadChunks: 0 };
    }
    const chunks = chunkTrace(run, CONFIG.OSRM_CHUNK_SIZE);
    for (let c = 0; c < chunks.length; c++) {
      if (osrmUnavailable) break;
      const chunk = chunks[c];
      totalChunks += 1;
      const data = await requestOsrmMatchChunk(chunk);
      let usedRoad = false;
      if (data) {
        for (const m of data.matchings) {
          const g = geometryToLatLngs(m && m.geometry);
          if (g.length) {
            pieces.push(g);
            usedRoad = true;
          }
        }
      }
      if (!usedRoad && !osrmUnavailable) {
        const routed = await requestOsrmRoute(chunk);
        if (routed) {
          pieces.push(routed);
          usedRoad = true;
        } else {
          pieces.push(chunk.map((p) => [p[0], p[1]]));
        }
      } else if (!usedRoad) {
        pieces.push(chunk.map((p) => [p[0], p[1]]));
      }
      if (usedRoad) roadChunks += 1;
      if (c < chunks.length - 1 && !osrmUnavailable) await sleepMs(CONFIG.OSRM_REQUEST_GAP_MS);
    }
    return { pieces, totalChunks, roadChunks };
  }

  /**
   * 5. OSRM 도로 보정 (Map Matching) — v2 (2027-01-02, v1.0.52)
   *
   * 기존(v1) 문제:
   *   - 공개 OSRM 데모 서버(router.project-osrm.org)의 /match 는 요청당 trace 좌표를 10개까지만 받는다.
   *     11개 이상이면 HTTP 400 TooBig("Too many trace coordinates"). 기존 코드는 한 번에 최대 85개를 보내
   *     점이 11개 이상인 사실상 모든 주행이 매칭에 실패했고, Kalman+RDP 로컬 폴백으로 떨어져 GPS 공백
   *     구간이 도로 없는 건물 위 직선(대각선 횡단)으로 그려졌다.
   *   - 실패한 주행은 osrmMatched=false 로 남아 다시 시도되지 않았다.
   *
   * v2: despike → 30m 간격 솎아내기 → 150m 이상 공백은 별도 트랙으로 분리 → 10개 이하(겹침 1점) 청크
   *     /match(radiuses 35→100→300m 완화) → 실패 청크는 /route → 조각 사이 25m 이상 벌어지면 /route 로
   *     도로를 따라 연결. 모든 청크를 도로에서 얻으면 matched=true, 일부만 얻으면 partial=true.
   */
  async function snapRouteToOSRM(rawPoints) {
    const coords = normalizeCoords(rawPoints);
    if (coords.length < 2) {
      return { points: coords, matched: false, partial: false, version: 0 };
    }
    const despiked = despikeRoute(coords);
    const localSmoothed = simplifyRDP(kalmanSmoothRoute(despiked), CONFIG.RDP_EPSILON_METERS);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { points: localSmoothed, matched: false, partial: false, version: 0 };
    }
    if (despiked.length < 2) {
      return { points: localSmoothed, matched: false, partial: false, version: 0 };
    }

    osrmUnavailable = false;
    const thinned = thinTraceForMatch(despiked, CONFIG.OSRM_MATCH_THIN_M);
    const runs = splitTraceAtGaps(thinned, CONFIG.OSRM_GAP_SPLIT_M);

    const merged = [];
    let totalChunks = 0;
    let roadChunks = 0;
    try {
      for (let r = 0; r < runs.length; r++) {
        if (osrmUnavailable) break;
        const res = await matchRunToPieces(runs[r]);
        totalChunks += res.totalChunks;
        roadChunks += res.roadChunks;
        for (const piece of res.pieces) {
          if (!piece || !piece.length) continue;
          if (merged.length) {
            const a = merged[merged.length - 1];
            const b = piece[0];
            const gap = haversineMeters(a[0], a[1], b[0], b[1]);
            if (gap > CONFIG.OSRM_BRIDGE_MIN_M && !osrmUnavailable) {
              const bridge = await requestOsrmRoute([a, b]);
              if (bridge && bridge.length >= 2) appendUniqueCoords(merged, bridge);
            }
          }
          appendUniqueCoords(merged, piece);
        }
        if (r < runs.length - 1 && !osrmUnavailable) await sleepMs(CONFIG.OSRM_REQUEST_GAP_MS);
      }
    } catch (err) {
      console.warn('[DriveLog] OSRM 도로 보정 중 오류 → 로컬 스무딩 폴백:', err && err.message ? err.message : err);
    }

    if (merged.length >= 2 && roadChunks > 0) {
      const rawDist = polylineLengthMeters(despiked);
      const mergedDist = polylineLengthMeters(merged);
      const detourOk = rawDist <= 0 || mergedDist <= rawDist * CONFIG.OSRM_MAX_DETOUR_RATIO + 500;
      if (detourOk) {
        const allRoad = totalChunks > 0 && roadChunks === totalChunks;
        return {
          points: merged,
          matched: allRoad,
          partial: !allRoad,
          version: CONFIG.ROAD_MATCH_VERSION
        };
      }
      console.warn(
        '[DriveLog] OSRM 도로 보정 결과가 비정상적으로 길어 폴백:',
        Math.round(rawDist),
        '→',
        Math.round(mergedDist)
      );
    }

    console.warn('[DriveLog] OSRM 도로 보정 실패 → 로컬 Kalman+RDP 폴백');
    return { points: localSmoothed, matched: false, partial: false, version: 0 };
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
    polylineLengthMeters,
    splitTraceAtGaps,
    thinTraceForMatch,
    chunkTrace,
    geometryToLatLngs,
    snapRouteToOSRM,
    parseGpxText
  };
})(window);
