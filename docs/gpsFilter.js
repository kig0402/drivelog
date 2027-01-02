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
    // 2027-01-02 (v1.0.53): 기본 서버가 불통일 때 /route 만 백업 서버로 대체한다.
    // (routing.openstreetmap.de/routed-car: /route 0.5초대·CORS 허용, /match 는 10초대로 느려 사용하지 않음)
    OSRM_BACKUP_ROUTE_URL: 'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
    // 2027-01-02 (v1.0.52): 공개 OSRM 데모 서버의 /match 는 trace 좌표를 요청당 10개까지만 받는다
    // (11개 이상 → HTTP 400 TooBig "Too many trace coordinates"). 청크를 10개(겹침 1점)로 제한한다.
    OSRM_CHUNK_SIZE: 10,           // Max trace coordinates per OSRM /match request (demo server limit)
    // 2027-01-02 (v1.0.53 실서버 확인): radiuses 허용 최대는 40m (41m 이상은 HTTP 400 TooBig "Radius search size is too large")
    OSRM_MATCH_RADIUS_LADDER: Object.freeze([35, 40]), // NoMatch 시 넓혀 재시도하는 GPS 표준편차(m)
    OSRM_MATCH_THIN_M: 30.0,       // 매칭 입력 전 좌표 간 최소 간격(m)
    OSRM_GAP_SPLIT_M: 150.0,       // 이 이상 GPS 공백은 별도 트랙으로 나눠 매칭하고 /route 로 연결
    OSRM_BRIDGE_MIN_M: 25.0,       // 도로 매칭 조각 사이가 이보다 벌어지면 /route 로 도로 경로 연결
    OSRM_REQUEST_GAP_MS: 80,       // 공개 서버 예절: 연속 요청 사이 간격
    OSRM_RETRY_DELAY_MS: 250,      // NoMatch 반경 완화 재시도 전 대기
    OSRM_MAX_DETOUR_RATIO: 5.0,    // 결과가 원본보다 비정상적으로 길면(우회 오류) 폴백
    OSRM_OUTAGE_BACKOFF_MS: 20000, // 서버 전체 불통 확인 후 재시도를 쉬는 시간
    ROAD_MATCH_VERSION: 3,         // 도로 보정 파이프라인 버전 (올리면 기존 기록 자동 재보정)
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

  // ===== OSRM 요청 상태 (snapRouteToOSRM 1회 실행 동안만 유효) =====
  // 회복 불가능한 '서버 전체 불통'이 확인되면 잠시(20초) 재시도를 쉬어 공개 서버를 두드리지 않는다.
  let osrmState = null;
  let osrmOutageUntil = 0;
  let osrmOutageDetail = null;

  function newOsrmState() {
    return {
      matchDown: false,        // 기본 서버 /match 불통 (타임아웃·네트워크·429·5xx)
      routeDown: false,        // 기본 서버 /route 불통
      backupRouteDown: false,  // 백업 서버(/route) 불통
      fatal: false,            // 어떤 청크도 도로로 구할 수 없어 결과를 버려야 함
      lastError: null,         // 진단용 마지막 오류 코드
      requests: 0
    };
  }

  function routeServiceDown() {
    return !!osrmState && osrmState.routeDown && osrmState.backupRouteDown;
  }

  function osrmFullyDown() {
    if (!osrmState) return false;
    // /match 가 죽어도 /route(기본 또는 백업)가 살아 있으면 도로 형상은 얻을 수 있으므로 '전체 불통'이 아니다.
    return osrmState.matchDown && routeServiceDown();
  }

  function isServerDownResult(res) {
    return !!res && (res.status === 0 || res.status === 429 || res.status >= 500);
  }

  async function fetchOsrmJson(url, timeoutMs = CONFIG.OSRM_TIMEOUT_MS) {
    if (osrmState) osrmState.requests += 1;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      let data = null;
      try {
        data = await res.json();
      } catch (_) {}
      return {
        ok: res.ok,
        status: res.status,
        data,
        failure: res.ok ? null : `http:${res.status}`
      };
    } catch (_) {
      // 타임아웃·네트워크 끊김(CORS/오프라인 포함)
      return { ok: false, status: 0, data: null, failure: timedOut ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * /match 한 청크(≤10 좌표). NoMatch/NoSegment 면 radiuses 를 넓혀 재시도.
   * 공개 OSRM 서버는 반경 40m 까지만 허용한다(41m 이상은 HTTP 400 TooBig "Radius search size is too large").
   * 타임아웃·네트워크·429·5xx 는 반경을 바꿔도 소용없으므로 matchDown 으로 표시하고 즉시 null.
   */
  async function requestOsrmMatchChunk(chunk) {
    if (!osrmState || osrmState.matchDown) return null;
    const coords = chunk.map(coordParam).join(';');
    const ladder = CONFIG.OSRM_MATCH_RADIUS_LADDER;
    for (let i = 0; i < ladder.length; i++) {
      const radius = ladder[i];
      const radiuses = chunk.map(() => String(radius)).join(';');
      const url = `${CONFIG.OSRM_MATCH_URL}${coords}?geometries=geojson&overview=full&tidy=true&radiuses=${radiuses}`;
      const res = await fetchOsrmJson(url);
      if (isServerDownResult(res)) {
        osrmState.matchDown = true;
        osrmState.lastError = res.failure || `http:${res.status}`;
        return null;
      }
      if (res.ok && res.data && res.data.code === 'Ok' && Array.isArray(res.data.matchings) && res.data.matchings.length) {
        return res.data;
      }
      const code = res.data && res.data.code;
      if (res.status === 400 && (code === 'NoMatch' || code === 'NoSegment')) {
        if (i < ladder.length - 1) {
          await sleepMs(CONFIG.OSRM_RETRY_DELAY_MS);
          continue;
        }
        osrmState.lastError = 'nomatch';
        return null;
      }
      // TooBig(반경 초과·좌표 초과) 등 그 밖의 실패
      osrmState.lastError = res.failure || (code ? `bad_request:${code}` : 'bad_request');
      return null;
    }
    return null;
  }

  /** 한 서버에서 /route 응답을 받아 도로 형상 좌표 배열로 돌려준다. */
  async function requestOsrmRouteFrom(baseUrl, points) {
    const coords = points.map(coordParam).join(';');
    const url = `${baseUrl}${coords}?geometries=geojson&overview=full&continue_straight=false`;
    const res = await fetchOsrmJson(url);
    if (res.ok && res.data && res.data.code === 'Ok' && Array.isArray(res.data.routes) && res.data.routes.length) {
      const geom = geometryToLatLngs(res.data.routes[0] && res.data.routes[0].geometry);
      if (geom.length >= 2) return { geom, failure: null, serverDown: false };
    }
    const code = res.data && res.data.code;
    return {
      geom: null,
      failure: res.failure || (code ? `route:${code}` : 'route:no_geometry'),
      serverDown: isServerDownResult(res) || res.status === 0
    };
  }

  /**
   * /route 로 주어진 좌표들을 순서대로 통과하는 도로 경로를 받는다 (최대 100좌표).
   * 기본 서버(router.project-osrm.org)가 불통이면 백업 서버(routing.openstreetmap.de/routed-car)로 시도한다.
   * (백업 서버는 /route 가 0.5초대로 빠르지만 /match 는 10초대라 /route 대체용으로만 쓴다.)
   */
  async function requestOsrmRoute(points) {
    if (!Array.isArray(points) || points.length < 2 || !osrmState) return null;
    if (!osrmState.routeDown) {
      const r = await requestOsrmRouteFrom(CONFIG.OSRM_ROUTE_URL, points);
      if (r.geom) return r.geom;
      osrmState.lastError = r.failure;
      if (!r.serverDown) return null; // 요청 자체가 거부됨(NoRoute 등) → 다른 서버도 같은 결과
      osrmState.routeDown = true;
    }
    if (!osrmState.backupRouteDown) {
      const r = await requestOsrmRouteFrom(CONFIG.OSRM_BACKUP_ROUTE_URL, points);
      if (r.geom) return r.geom;
      osrmState.lastError = r.failure;
      if (r.serverDown) osrmState.backupRouteDown = true;
    }
    return null;
  }

  /**
   * 연속 트랙(run) 하나를 청크별로 매칭해 도로 형상 조각들의 배열로 돌려준다.
   * 각 조각은 반드시 "좌표 배열"([[lat,lng], ...]) 이다 — 점 하나짜리 트랙도 [[lat,lng]] 로 감싼다.
   * 매칭이 실패한 청크는 /route 로 대체하고, 그것도 실패하면 그 청크 좌표 직선을 쓴다.
   */
  async function matchRunToPieces(run) {
    const pieces = [];
    let totalChunks = 0;
    let roadChunks = 0;
    let straightChunks = 0;
    if (!Array.isArray(run) || !run.length) return { pieces, totalChunks, roadChunks, straightChunks };
    if (run.length < 2) {
      // ★ v1.0.53: 점 1개짜리 트랙(예: v1에서 Kalman+RDP로 뭉개져 좌표가 드문드문 남은 기록)을
      //   [lat, lng] 로 넣으면 좌표로 인식되지 않아 병합 결과가 NaN 이 됐다. 반드시 [[lat,lng]] 로.
      pieces.push([[run[0][0], run[0][1]]]);
      return { pieces, totalChunks, roadChunks, straightChunks };
    }
    const chunks = chunkTrace(run, CONFIG.OSRM_CHUNK_SIZE);
    for (let c = 0; c < chunks.length; c++) {
      if (osrmFullyDown() || osrmState.fatal) break; // 서버 불통 → 상위에서 중단(잘린 결과를 저장하지 않는다)
      const chunk = chunks[c];
      totalChunks += 1;
      let usedRoad = false;
      const data = await requestOsrmMatchChunk(chunk);
      if (data) {
        for (const m of data.matchings) {
          const g = geometryToLatLngs(m && m.geometry);
          if (g.length) {
            pieces.push(g);
            usedRoad = true;
          }
        }
      }
      if (!usedRoad) {
        const routed = await requestOsrmRoute(chunk);
        if (routed) {
          pieces.push(routed);
          usedRoad = true;
        }
      }
      if (usedRoad) {
        roadChunks += 1;
      } else if (routeServiceDown() || osrmFullyDown()) {
        // /route 서버까지 불통 → 직선으로 대충 채우지 않고 전체를 실패로 돌린다(나중에 재시도)
        osrmState.fatal = true;
        break;
      } else {
        straightChunks += 1;
        pieces.push(chunk.map((p) => [p[0], p[1]]));
      }
      if (c < chunks.length - 1 && !osrmFullyDown() && !osrmState.fatal) await sleepMs(CONFIG.OSRM_REQUEST_GAP_MS);
    }
    return { pieces, totalChunks, roadChunks, straightChunks };
  }

  function isValidLatLng(p) {
    return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  }

  /**
   * 5. OSRM 도로 보정 (Map Matching) — v3 (2027-01-02, v1.0.53)
   *
   * v2(v1.0.52)에서 모자랐던 점:
   *   - 150m 이상 공백으로 나눈 트랙 중 점이 1개뿐인 트랙을 [lat,lng] 로 넣어, v1.0.51이 Kalman+RDP로
   *     성기게 남긴 실제 기록(점 간격 100~700m)에서 병합 결과가 숫자 섞인 배열이 되고 길이가 NaN 이 되어
   *     '비정상적으로 긴 경로' 검사에 걸려 version 0 폴백 → 지도가 그대로였다.
   *   - radiuses 완화 단계 100/300m 는 공개 서버가 400 TooBig(반경 초과)으로 거부한다(최대 40m).
   *   - 서버가 도중에 불통이 되면 남은 청크/트랙을 버린 잘린 결과를 partial=true, version 2 로 저장해
   *     다시 보정되지 않았다.
   *
   * v3:
   *   - despike → 30m 간격 솎아내기 → 150m 이상 공백은 별도 트랙 → 10개 이하(겹침 1점) 청크 /match
   *     (radiuses 35→40m, 공개 서버 허용 한도) → 실패 청크는 /route(기본, 불통이면 백업 서버) →
   *     조각 사이가 25m 이상 벌어지면 /route 로 도로를 따라 연결.
   *   - 모든 조각이 도로에서 얻어지면 matched=true, 직선 폴백이 하나라도 남으면 저장하지 않고 실패(원본 유지).
   *     서버 전체 불통이면 잘린 결과를 돌려주지 않고 원본 좌표를 그대로 안고 version 0('unreachable')으로 실패.
   *   - 반환: { points, matched, partial, version, reason, detail }
   *     reason: 'ok' | 'nomatch' | 'incomplete' | 'detour' | 'unreachable' | 'exception' | 'offline' | 'too_few_points'
   */
  async function snapRouteToOSRM(rawPoints, opts = {}) {
    const coords = normalizeCoords(rawPoints);
    const fail = (reason, detail = null) => ({ points: coords, matched: false, partial: false, version: 0, reason, detail });
    if (coords.length < 2) return fail('too_few_points');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return fail('offline');
    if (!opts.ignoreBackoff && Date.now() < osrmOutageUntil) return fail('unreachable', osrmOutageDetail || 'outage_backoff');
    osrmOutageUntil = 0;
    osrmOutageDetail = null;

    const despiked = despikeRoute(coords);
    if (despiked.length < 2) return fail('too_few_points');

    osrmState = newOsrmState();
    const thinned = thinTraceForMatch(despiked, CONFIG.OSRM_MATCH_THIN_M);
    const runs = splitTraceAtGaps(thinned, CONFIG.OSRM_GAP_SPLIT_M);

    const merged = [];
    let totalChunks = 0;
    let roadChunks = 0;
    let straightChunks = 0;
    let bridgeCount = 0;
    let straightBridges = 0;
    let aborted = false;

    try {
      for (let r = 0; r < runs.length; r++) {
        if (osrmFullyDown() || osrmState.fatal) { aborted = true; break; }
        const res = await matchRunToPieces(runs[r]);
        totalChunks += res.totalChunks;
        roadChunks += res.roadChunks;
        straightChunks += res.straightChunks;
        for (const piece of res.pieces) {
          if (!Array.isArray(piece) || !piece.length) continue;
          const piecePts = piece.filter(isValidLatLng).map((p) => [p[0], p[1]]);
          if (!piecePts.length) continue;
          if (merged.length) {
            const a = merged[merged.length - 1];
            const b = piecePts[0];
            const gap = haversineMeters(a[0], a[1], b[0], b[1]);
            if (gap > CONFIG.OSRM_BRIDGE_MIN_M) {
              if (osrmFullyDown() || osrmState.fatal) { aborted = true; break; }
              const bridge = await requestOsrmRoute([a, b]);
              if (bridge && bridge.length >= 2) {
                appendUniqueCoords(merged, bridge);
                bridgeCount += 1;
              } else if (routeServiceDown() || osrmFullyDown()) {
                // /route 서버 불통 → 직선으로 잇지 않고 전체 실패(나중에 재시도)
                osrmState.fatal = true;
                aborted = true;
                break;
              } else {
                straightBridges += 1;
              }
            }
          }
          appendUniqueCoords(merged, piecePts);
        }
        if (aborted) break;
        if (r < runs.length - 1 && !osrmFullyDown() && !osrmState.fatal) await sleepMs(CONFIG.OSRM_REQUEST_GAP_MS);
      }
    } catch (err) {
      // 예외 중간 상태의 잘린 결과를 저장하지 않는다.
      console.warn('[DriveLog] OSRM 도로 보정 중 오류 → 원본 유지:', err && err.message ? err.message : err);
      osrmState.lastError = 'exception';
      aborted = true;
    }

    if (osrmFullyDown()) {
      osrmOutageUntil = Date.now() + CONFIG.OSRM_OUTAGE_BACKOFF_MS;
      osrmOutageDetail = osrmState.lastError;
      return fail('unreachable', osrmState.lastError);
    }
    if (aborted || osrmState.fatal) {
      return fail(osrmState.lastError === 'exception' ? 'exception' : 'unreachable', osrmState.lastError);
    }

    const cleanMerged = merged.filter(isValidLatLng);
    if (cleanMerged.length >= 2 && (roadChunks > 0 || bridgeCount > 0)) {
      if (straightChunks > 0 || straightBridges > 0) {
        // 일부 구간이 직선으로 남는 결과는 저장하지 않는다(예전 직선 횡단이 그대로 굳는 것 방지) → 나중에 재시도
        console.warn('[DriveLog] OSRM 일부 구간 미보정(직선 폴백) → 원본 유지, 재시도 대상');
        return fail('incomplete', osrmState.lastError);
      }
      const rawDist = polylineLengthMeters(despiked);
      const mergedDist = polylineLengthMeters(cleanMerged);
      const detourOk =
        Number.isFinite(mergedDist) &&
        mergedDist > 0 &&
        (rawDist <= 0 || mergedDist <= rawDist * CONFIG.OSRM_MAX_DETOUR_RATIO + 500);
      if (detourOk) {
        return {
          points: cleanMerged,
          matched: true,
          partial: false,
          version: CONFIG.ROAD_MATCH_VERSION,
          reason: 'ok',
          detail: osrmState.lastError
        };
      }
      console.warn(
        '[DriveLog] OSRM 도로 보정 결과가 비정상적으로 길어 폴백:',
        Math.round(rawDist),
        '→',
        Math.round(mergedDist)
      );
      return fail('detour');
    }

    console.warn('[DriveLog] OSRM 도로 보정 실패 → 원본 유지:', osrmState.lastError || 'no_road_result');
    return fail('nomatch', osrmState.lastError);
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
