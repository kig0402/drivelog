(() => {
  'use strict';

  // ==================== Storage & Constants ====================
  const STORAGE_KEY = 'drivelog_data_v1';
  const SETTINGS_KEY = 'drivelog_settings_v1';
  const FB_PENDING_KEY = 'drivelog_fb_pending_v1';
  const FB_DELETED_KEY = 'drivelog_fb_deleted_v1';

  // Same Firebase project as HaruTodo / LifeStamp / WalkLog / HaruSayu
  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyC2NldXqWXiAXWoekIJBFnNuxy6LJVm_xo',
    authDomain: 'harutodo-bf5c7.firebaseapp.com',
    projectId: 'harutodo-bf5c7',
    storageBucket: 'harutodo-bf5c7.firebasestorage.app',
    messagingSenderId: '638228683055',
    appId: '1:638228683055:web:67a7b6f007a54d86d7e9da'
  };

  const FIXED_APK_DOWNLOAD_URL = 'https://github.com/kig0402/drivelog/releases/download/latest-apk/drivelog-debug.apk';

  const defaultSettings = {
    themeMode: 'system', // 'system' | 'light' | 'dark'
    fontScale: 1,        // 0.9 | 1 | 1.12 | 1.24
    autoBtTracking: true,
    targetBtAddress: '',
    targetBtName: '',
    osrmEnabled: true,
    placeAliases: [] // [{ name, lat, lng }]
  };

  let settings = loadJSON(SETTINGS_KEY, defaultSettings);
  let store = loadJSON(STORAGE_KEY, { trips: [] });

  // UI state
  let activeTab = 'today';
  let todayDateKey = toDateKey(new Date());
  let selectedTodayTripId = null;

  let calYear = new Date().getFullYear();
  let calMonth = new Date().getMonth();
  let calSelectedDate = toDateKey(new Date());
  let calViewMode = 'calendar'; // 'calendar' | 'list'
  let selectedCalTripId = null;

  let statPeriod = 'daily'; // 'daily' | 'weekly' | 'monthly'
  let statOffset = 0; // 0 = current day/week/month

  // Live tracking state (native or browser fallback)
  let liveState = {
    active: false,
    source: 'manual',
    startTimeMs: 0,
    elapsedSec: 0,
    distanceKm: 0,
    currentSpeedKmh: 0,
    maxSpeedKmh: 0,
    points: [],
    browserWatchId: null,
    browserTimerId: null,
    lastBrowserPt: null
  };

  // Native Capacitor Plugin reference
  const nativePlugin = () => window.Capacitor?.Plugins?.DriveLogNative || null;

  // ==================== Utilities ====================
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return structuredClone(fallback);
      return Object.assign(structuredClone(fallback), JSON.parse(raw));
    } catch {
      return structuredClone(fallback);
    }
  }

  function saveStore(skipCloud = false) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {}
    if (!skipCloud) scheduleFirebaseSync();
  }

  function saveSettings(skipCloud = false) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {}
    if (!skipCloud) scheduleFirebaseSync();
  }

  function toDateKey(d) {
    const dt = d instanceof Date ? d : new Date(d);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function formatKoreanDate(key) {
    const dt = parseDateKey(key);
    const days = ['일', '월', '화', '수', '목', '금', '토'];
    return `${dt.getFullYear()}년 ${dt.getMonth() + 1}월 ${dt.getDate()}일 (${days[dt.getDay()]})`;
  }

  function formatTimeHHMM(iso) {
    if (!iso) return '--:--';
    const m = String(iso).match(/T(\d{2}:\d{2})/);
    if (m) return m[1];
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '--:--';
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  }

  function formatDurationKo(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}시간 ${m}분`;
    if (m > 0) return `${m}분`;
    return `${s}초`;
  }

  function formatClockMMSS(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg, ms = 2600) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function sortTripsDesc(trips) {
    return trips.slice().sort((a, b) => String(b.startTime || '').localeCompare(String(a.startTime || '')));
  }

  // ==================== Theme (prefers-color-scheme + Manual) ====================
  const darkMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

  function resolveEffectiveTheme() {
    if (settings.themeMode === 'dark') return 'dark';
    if (settings.themeMode === 'light') return 'light';
    return darkMediaQuery.matches ? 'dark' : 'light';
  }

  function applyTheme() {
    const eff = resolveEffectiveTheme();
    document.documentElement.setAttribute('data-theme', eff);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', eff === 'dark' ? '#0f141c' : '#ffffff');

    const np = nativePlugin();
    if (np && typeof np.setSystemBarTheme === 'function') {
      try { np.setSystemBarTheme({ isDark: eff === 'dark' }); } catch {}
    }

    const icon = document.getElementById('themeIcon');
    if (icon) {
      icon.innerHTML = eff === 'dark'
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
        : '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>';
    }

    document.querySelectorAll('.theme-opt-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeOpt === settings.themeMode);
    });
  }

  darkMediaQuery.addEventListener('change', () => {
    if (settings.themeMode === 'system') applyTheme();
  });

  function applyFontScale() {
    const scale = Number(settings.fontScale) || 1;
    document.documentElement.style.fontSize = `${(15 * scale).toFixed(2)}px`;
    document.querySelectorAll('.font-opt-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.fontScale) === scale);
    });
  }

  // ==================== Map Manager (KakaoMap Primary + Leaflet Fallback) ====================
  let kakaoReady = false;
  let kakaoFailed = false;
  let kakaoGeocoder = null;
  let kakaoPlaces = null;
  let kakaoInitPromise = null;
  const mapInstances = {}; // { today, calendar, stats }

  function initKakaoSdk() {
    if (kakaoReady) return Promise.resolve(true);
    if (kakaoFailed) return Promise.resolve(false);
    if (kakaoInitPromise) return kakaoInitPromise;

    kakaoInitPromise = new Promise((resolve) => {
      if (window.kakao && window.kakao.maps) {
        try {
          window.kakao.maps.load(() => {
            kakaoReady = true;
            if (window.kakao.maps.services) {
              kakaoGeocoder = new window.kakao.maps.services.Geocoder();
              kakaoPlaces = new window.kakao.maps.services.Places();
            }
            resolve(true);
          });
          setTimeout(() => {
            if (!kakaoReady) {
              kakaoFailed = true;
              resolve(false);
            }
          }, 4500);
          return;
        } catch {
          kakaoFailed = true;
          return resolve(false);
        }
      }
      kakaoFailed = true;
      resolve(false);
    });
    return kakaoInitPromise;
  }

  async function ensureMap(slot, containerId) {
    if (mapInstances[slot]) return mapInstances[slot];
    const el = document.getElementById(containerId);
    if (!el) return null;

    const useKakao = await initKakaoSdk();
    const tag = document.getElementById('todayMapProviderTag');

    if (useKakao && window.kakao?.maps) {
      const kMap = new window.kakao.maps.Map(el, {
        center: new window.kakao.maps.LatLng(37.5665, 126.9780),
        level: 6
      });
      mapInstances[slot] = { provider: 'kakao', map: kMap, overlays: [], lastBounds: null };
      if (tag) tag.textContent = 'KakaoMap';
      return mapInstances[slot];
    }

    // Leaflet fallback
    if (window.L) {
      const lMap = window.L.map(el, { zoomControl: true, attributionControl: false }).setView([37.5665, 126.9780], 13);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(lMap);
      const layerGroup = window.L.layerGroup().addTo(lMap);
      mapInstances[slot] = { provider: 'leaflet', map: lMap, layerGroup, lastBounds: null };
      if (tag) tag.textContent = 'OSM (카카오 도메인 등록 필요)';
      return mapInstances[slot];
    }
    return null;
  }

  function clearMapSlot(inst) {
    if (!inst) return;
    if (inst.provider === 'kakao') {
      inst.overlays.forEach((ov) => { try { ov.setMap(null); } catch {} });
      inst.overlays = [];
    } else if (inst.provider === 'leaflet') {
      inst.layerGroup.clearLayers();
    }
    inst.lastBounds = null;
  }

  function relayoutMapSlot(slot) {
    const inst = mapInstances[slot];
    if (!inst) return;
    setTimeout(() => {
      if (inst.provider === 'kakao') {
        inst.map.relayout();
        if (inst.lastBounds) inst.map.setBounds(inst.lastBounds, 36, 36, 36, 36);
      } else if (inst.provider === 'leaflet') {
        inst.map.invalidateSize();
        if (inst.lastBounds) inst.map.fitBounds(inst.lastBounds, { padding: [28, 28] });
      }
    }, 60);
  }

  function fitMapSlot(slot) {
    const inst = mapInstances[slot];
    if (!inst || !inst.lastBounds) return;
    if (inst.provider === 'kakao') {
      inst.map.setBounds(inst.lastBounds, 36, 36, 36, 36);
    } else if (inst.provider === 'leaflet') {
      inst.map.fitBounds(inst.lastBounds, { padding: [28, 28] });
    }
  }

  /**
   * Render a SINGLE driving trip with origin/destination markers and smooth polyline.
   */
  async function renderSingleTripOnMap(slot, containerId, trip) {
    const inst = await ensureMap(slot, containerId);
    if (!inst) return;
    clearMapSlot(inst);

    const coords = window.DriveGpsFilter.normalizeCoords(trip?.points || []);
    if (coords.length < 2) return;

    const startPt = coords[0];
    const endPt = coords[coords.length - 1];
    const startLabel = trip.originName || shortAddr(trip.originAddress) || '출발';
    const endLabel = trip.destinationName || shortAddr(trip.destinationAddress) || '도착';

    if (inst.provider === 'kakao') {
      const km = window.kakao.maps;
      const path = coords.map((p) => new km.LatLng(p[0], p[1]));

      // Outer subtle halo
      const halo = new km.Polyline({
        path,
        strokeWeight: 8,
        strokeColor: '#2d7ff9',
        strokeOpacity: 0.22,
        strokeStyle: 'solid'
      });
      halo.setMap(inst.map);
      inst.overlays.push(halo);

      // Primary crisp route line
      const line = new km.Polyline({
        path,
        strokeWeight: 4.5,
        strokeColor: '#2d7ff9',
        strokeOpacity: 0.92,
        strokeStyle: 'solid'
      });
      line.setMap(inst.map);
      inst.overlays.push(line);

      // Origin & Destination markers
      const startOv = new km.CustomOverlay({
        position: new km.LatLng(startPt[0], startPt[1]),
        content: `<div class="dl-marker start">출발 · ${escapeHtml(startLabel)}</div>`,
        yAnchor: 1.25
      });
      const endOv = new km.CustomOverlay({
        position: new km.LatLng(endPt[0], endPt[1]),
        content: `<div class="dl-marker end">도착 · ${escapeHtml(endLabel)}</div>`,
        yAnchor: 1.25
      });
      startOv.setMap(inst.map);
      endOv.setMap(inst.map);
      inst.overlays.push(startOv, endOv);

      const bounds = new km.LatLngBounds();
      path.forEach((ll) => bounds.extend(ll));
      inst.lastBounds = bounds;
      inst.map.relayout();
      inst.map.setBounds(bounds, 40, 40, 40, 40);
    } else {
      const L = window.L;
      L.polyline(coords, { color: '#2d7ff9', weight: 8, opacity: 0.22 }).addTo(inst.layerGroup);
      const poly = L.polyline(coords, { color: '#2d7ff9', weight: 4.5, opacity: 0.92 }).addTo(inst.layerGroup);

      L.marker(startPt, {
        icon: L.divIcon({
          className: '',
          html: `<div class="dl-marker start">출발 · ${escapeHtml(startLabel)}</div>`,
          iconAnchor: [36, 26]
        })
      }).addTo(inst.layerGroup);

      L.marker(endPt, {
        icon: L.divIcon({
          className: '',
          html: `<div class="dl-marker end">도착 · ${escapeHtml(endLabel)}</div>`,
          iconAnchor: [36, 26]
        })
      }).addTo(inst.layerGroup);

      const bounds = poly.getBounds();
      inst.lastBounds = bounds;
      inst.map.invalidateSize();
      inst.map.fitBounds(bounds, { padding: [36, 36] });
    }
  }

  /**
   * Resample a polyline so consecutive points are at most `stepM` meters apart.
   * Ensures straight highways (whose simplified vertices can be 500m+ apart)
   * are sampled densely and uniformly for accurate overlap heatmapping.
   */
  function resampleRouteForHeatmap(coords, stepM = 35) {
    if (!Array.isArray(coords) || coords.length < 2) return coords || [];
    const out = [coords[0]];
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i];
      const b = coords[i + 1];
      const dist = window.DriveGpsFilter.haversineMeters(a[0], a[1], b[0], b[1]);
      if (dist > stepM) {
        const steps = Math.min(200, Math.ceil(dist / stepM));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      out.push(b);
    }
    return out;
  }

  /**
   * ★ CORE FEATURE: Render ALL trips in selected period overlapped on ONE map
   * with 5-stage proportional thermal colors (연두 -> 하늘 -> 파랑 -> 오렌지 -> 빨강)
   * using dense resampling + 3x3 neighbor cell matching so round-trip highways
   * (상행/하행 분리 차로 포함) are solidly & uniformly colored without patchy gaps!
   */
  async function renderCumulativeRoutesOnMap(trips) {
    const inst = await ensureMap('stats', 'statMapCanvas');
    if (!inst) return;
    clearMapSlot(inst);

    const validTrips = trips.filter((t) => Array.isArray(t.points) && t.points.length >= 2);
    const infoEl = document.getElementById('statMapInfo');
    if (!validTrips.length) {
      if (infoEl) infoEl.textContent = '선택 기간에 표시할 주행 경로가 없습니다.';
      return;
    }

    // ~65m grid cells + 35m dense resampling
    const LAT_SCALE = 1700;
    const LNG_SCALE = 1350;
    const cellTripSets = new Map();
    const normalizedRoutes = [];
    const denseRoutes = [];

    validTrips.forEach((trip, tripIdx) => {
      const coords = window.DriveGpsFilter.normalizeCoords(trip.points);
      if (coords.length < 2) return;
      normalizedRoutes.push(coords);
      const dense = resampleRouteForHeatmap(coords, 35);
      denseRoutes.push(dense);

      for (let i = 0; i < dense.length; i++) {
        const r = Math.round(dense[i][0] * LAT_SCALE);
        const c = Math.round(dense[i][1] * LNG_SCALE);
        const key = `${r}_${c}`;
        let set = cellTripSets.get(key);
        if (!set) {
          set = new Set();
          cellTripSets.set(key, set);
        }
        set.add(tripIdx);
      }
    });

    // Query distinct trip count in 3x3 cell neighborhood (~65m radius -> handles expressway median & grid edges!)
    const freqCache = new Map();
    const getCellFreq = (r, c) => {
      const centerKey = `${r}_${c}`;
      if (freqCache.has(centerKey)) return freqCache.get(centerKey);
      const union = new Set();
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const s = cellTripSets.get(`${r + dr}_${c + dc}`);
          if (s) s.forEach((id) => union.add(id));
        }
      }
      const count = Math.max(1, union.size);
      freqCache.set(centerKey, count);
      return count;
    };

    // Compute frequencies per dense segment and find global maxFreq for this period
    let maxFreq = 1;
    const routeSegFreqs = denseRoutes.map((dense) => {
      const freqs = new Array(dense.length - 1);
      for (let i = 0; i < dense.length - 1; i++) {
        const midLat = (dense[i][0] + dense[i + 1][0]) * 0.5;
        const midLng = (dense[i][1] + dense[i + 1][1]) * 0.5;
        const f = getCellFreq(Math.round(midLat * LAT_SCALE), Math.round(midLng * LNG_SCALE));
        freqs[i] = f;
        if (f > maxFreq) maxFreq = f;
      }
      // 3-segment median smoothing to eliminate isolated 1-step flickers
      if (freqs.length >= 3) {
        const smoothed = freqs.slice();
        for (let i = 1; i < freqs.length - 1; i++) {
          const a = freqs[i - 1], b = freqs[i], c = freqs[i + 1];
          smoothed[i] = a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
        }
        return smoothed;
      }
      return freqs;
    });

    // 5-stage vivid spectrum: 연두 -> 하늘 -> 파랑 -> 오렌지 -> 빨강 (drawn lowest -> highest on top)
    const TIERS = [
      { color: '#84cc16', weight: 4.5, opacity: 0.80 }, // Tier 0: 연두색 (적음)
      { color: '#38bdf8', weight: 5.2, opacity: 0.84 }, // Tier 1: 하늘색
      { color: '#2563eb', weight: 6.0, opacity: 0.88 }, // Tier 2: 파란색 (보통)
      { color: '#f97316', weight: 6.8, opacity: 0.92 }, // Tier 3: 오렌지색 (자주)
      { color: '#dc2626', weight: 7.6, opacity: 0.96 }  // Tier 4: 빨간색 (최다)
    ];

    const getTier = (count) => {
      if (maxFreq <= 1) return 0;
      const ratio = (count - 1) / (maxFreq - 1);
      if (ratio >= 0.85) return 4;
      if (ratio >= 0.65) return 3;
      if (ratio >= 0.40) return 2;
      if (ratio >= 0.18) return 1;
      return 0;
    };

    // Group contiguous segments by tier for crisp rendering & high performance
    const tierPolylines = [[], [], [], [], []];
    denseRoutes.forEach((dense, rIdx) => {
      const freqs = routeSegFreqs[rIdx];
      let curTier = -1;
      let curRun = [];
      for (let i = 0; i < dense.length - 1; i++) {
        const tier = getTier(freqs[i]);
        if (tier !== curTier) {
          if (curRun.length >= 2) tierPolylines[curTier].push(curRun);
          curTier = tier;
          curRun = [dense[i], dense[i + 1]];
        } else {
          curRun.push(dense[i + 1]);
        }
      }
      if (curRun.length >= 2 && curTier >= 0) tierPolylines[curTier].push(curRun);
    });

    if (infoEl) {
      infoEl.textContent = `총 ${normalizedRoutes.length}개 경로 · 최대 ${maxFreq}회 중첩 (비율별 5단계)`;
    }

    const isDark = resolveEffectiveTheme() === 'dark';
    const casingColor = isDark ? '#0f141c' : '#ffffff';

    if (inst.provider === 'kakao') {
      const km = window.kakao.maps;
      const bounds = new km.LatLngBounds();

      // 1. Subtle outline casing underneath all routes for crisp legibility
      normalizedRoutes.forEach((coords) => {
        const path = coords.map((p) => {
          const ll = new km.LatLng(p[0], p[1]);
          bounds.extend(ll);
          return ll;
        });
        const casing = new km.Polyline({
          path,
          strokeWeight: 9,
          strokeColor: casingColor,
          strokeOpacity: 0.55,
          strokeStyle: 'solid'
        });
        casing.setMap(inst.map);
        inst.overlays.push(casing);
      });

      // 2. Frequency-colored tiers (cool -> hot on top)
      TIERS.forEach((style, tIdx) => {
        tierPolylines[tIdx].forEach((run) => {
          const path = run.map((p) => new km.LatLng(p[0], p[1]));
          const line = new km.Polyline({
            path,
            strokeWeight: style.weight,
            strokeColor: style.color,
            strokeOpacity: style.opacity,
            strokeStyle: 'solid'
          });
          line.setMap(inst.map);
          inst.overlays.push(line);
        });
      });

      inst.lastBounds = bounds;
      inst.map.relayout();
      inst.map.setBounds(bounds, 36, 36, 36, 36);
    } else {
      const L = window.L;
      const allCoords = [];
      normalizedRoutes.forEach((coords) => {
        coords.forEach((c) => allCoords.push(c));
        L.polyline(coords, { color: casingColor, weight: 9, opacity: 0.55 }).addTo(inst.layerGroup);
      });
      TIERS.forEach((style, tIdx) => {
        tierPolylines[tIdx].forEach((run) => {
          L.polyline(run, { color: style.color, weight: style.weight, opacity: style.opacity }).addTo(inst.layerGroup);
        });
      });
      if (allCoords.length) {
        const bounds = L.latLngBounds(allCoords);
        inst.lastBounds = bounds;
        inst.map.invalidateSize();
        inst.map.fitBounds(bounds, { padding: [30, 30] });
      }
    }
  }

  // ==================== Kakao Reverse Geocoding & Place Aliases ====================
  function shortAddr(addr) {
    if (!addr) return '';
    return String(addr).replace(/^(서울특별시|경기도|인천광역시|부산광역시|대구광역시|대전광역시|광주광역시|울산광역시)\s+/, '');
  }

  function findSavedAliasNear(lat, lng) {
    if (!Array.isArray(settings.placeAliases)) return '';
    for (const item of settings.placeAliases) {
      const d = window.DriveGpsFilter.haversineMeters(lat, lng, item.lat, item.lng);
      if (d <= 150) return item.name;
    }
    return '';
  }

  /**
   * Look up the nearest representative business/landmark name (대표 상호) within 75m
   * using Kakao Places categorySearch (sorted by distance).
   */
  function findNearestPlaceNameKakao(lat, lng) {
    return new Promise((resolve) => {
      if (!kakaoPlaces || !window.kakao?.maps?.services) return resolve('');

      const categories = ['MT1', 'CE7', 'FD6', 'OL7', 'AT4', 'CT1', 'HP8', 'PO3', 'SC4', 'AD5', 'CS2', 'PK6'];
      const loc = new window.kakao.maps.LatLng(lat, lng);
      const opts = {
        location: loc,
        radius: 75,
        size: 3,
        sort: window.kakao.maps.services.SortBy.DISTANCE
      };

      let bestName = '';
      let bestDist = Infinity;
      let pending = categories.length;
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        resolve(bestName);
      };

      const timer = setTimeout(finish, 3000);

      categories.forEach((code) => {
        try {
          kakaoPlaces.categorySearch(code, (data, status) => {
            if (!finished && status === window.kakao.maps.services.Status.OK && Array.isArray(data) && data.length) {
              const top = data[0];
              const d = Number(top.distance || 999);
              // Give major landmarks/marts/cafes/restaurants a slight preference over generic parking lots
              const weight = code === 'PK6' ? d + 18 : code === 'CS2' ? d + 8 : d;
              if (top.place_name && weight < bestDist) {
                bestDist = weight;
                bestName = top.place_name.trim();
              }
            }
            pending--;
            if (pending <= 0) {
              clearTimeout(timer);
              finish();
            }
          }, opts);
        } catch {
          pending--;
          if (pending <= 0) {
            clearTimeout(timer);
            finish();
          }
        }
      });
    });
  }

  function extractBuildingName(addr) {
    const m = String(addr || '').match(/\(([^()]{2,30})\)\s*$/);
    return m ? m[1].trim() : '';
  }

  function reverseGeocodeKakao(lat, lng) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };

      const fallbackFreeApis = async () => {
        // Fallback 2: BigDataCloud client reverse geocode (fast, CORS-open, Korean supported, no strict rate limit)
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 4500);
          const res = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=ko`,
            { signal: ctrl.signal }
          );
          clearTimeout(t);
          if (res.ok) {
            const d = await res.json();
            const parts = [d.principalSubdivision, d.city, d.locality].filter((v, i, arr) => v && arr.indexOf(v) === i);
            if (parts.length) return done(shortAddr(parts.join(' ')));
          }
        } catch {}

        // Fallback 3: Nominatim OSM Korean reverse geocode
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 4500);
          const res = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=ko`,
            { signal: ctrl.signal }
          );
          clearTimeout(t);
          if (res.ok) {
            const data = await res.json();
            const a = data?.address || {};
            const parts = [a.city || a.county || a.province, a.borough || a.suburb || a.town || a.village, a.road || a.neighbourhood]
              .filter(Boolean);
            if (parts.length) return done(shortAddr(parts.join(' ')));
          }
        } catch {}

        done(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
      };

      if (!kakaoGeocoder || !window.kakao?.maps?.services) {
        fallbackFreeApis();
        return;
      }

      const safetyTimer = setTimeout(() => fallbackFreeApis(), 4500);

      try {
        kakaoGeocoder.coord2Address(lng, lat, (result, status) => {
          if (status === window.kakao.maps.services.Status.OK && result?.[0]) {
            clearTimeout(safetyTimer);
            const r = result[0];
            const road = r.road_address?.address_name;
            const bld = r.road_address?.building_name;
            const jibun = r.address?.address_name;
            const formatted = bld ? `${shortAddr(road || jibun)} (${bld})` : (road || jibun);
            return done(formatted || `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
          }
          // Fallback 1: Kakao coord2RegionCode (works on highways, bridges, rural roads)
          if (typeof kakaoGeocoder.coord2RegionCode === 'function') {
            kakaoGeocoder.coord2RegionCode(lng, lat, (regRes, regStatus) => {
              clearTimeout(safetyTimer);
              if (regStatus === window.kakao.maps.services.Status.OK && regRes?.[0]) {
                const region = regRes.find((x) => x.region_type === 'H') || regRes[0];
                if (region?.address_name) return done(shortAddr(region.address_name));
              }
              fallbackFreeApis();
            });
          } else {
            clearTimeout(safetyTimer);
            fallbackFreeApis();
          }
        });
      } catch {
        clearTimeout(safetyTimer);
        fallbackFreeApis();
      }
    });
  }

  function mergeTripObjects(existing, incoming) {
    if (!existing) return incoming;
    if (!incoming) return existing;
    const merged = Object.assign({}, existing, incoming);
    // Never let empty strings from background native/remote payloads wipe already-resolved fields
    ['originAddress', 'destinationAddress', 'originName', 'destinationName', 'memo', 'btDeviceName'].forEach((k) => {
      if (!merged[k] && existing[k]) merged[k] = existing[k];
    });
    if (existing.osrmMatched && !incoming.osrmMatched && Array.isArray(existing.points) && existing.points.length >= 2) {
      merged.points = existing.points;
      merged.osrmMatched = true;
    }
    if ((!Array.isArray(merged.waypoints) || !merged.waypoints.length) && Array.isArray(existing.waypoints) && existing.waypoints.length) {
      merged.waypoints = existing.waypoints;
    }
    return merged;
  }

  let enrichingInProgress = false;
  let enrichQueued = false;

  async function enrichMissingTripAddresses() {
    if (!navigator.onLine) return;
    if (enrichingInProgress) {
      enrichQueued = true;
      return;
    }

    const isCoordOnly = (s) => /^\s*-?\d+\.\d+\s*,\s*-?\d+\.\d+\s*$/.test(String(s || ''));
    const targetIds = store.trips
      .filter(
        (t) =>
          Array.isArray(t.points) &&
          t.points.length >= 2 &&
          (
            !t.originAddress ||
            !t.destinationAddress ||
            isCoordOnly(t.originAddress) ||
            isCoordOnly(t.destinationAddress) ||
            (!t.poiChecked && (!t.originName || !t.destinationName))
          )
      )
      .map((t) => t.id);

    if (!targetIds.length) return;

    enrichingInProgress = true;
    enrichQueued = false;
    try {
      // Phase 1: Resolve ALL missing addresses first (never wait on OSRM!)
      for (const tripId of targetIds) {
        const liveTrip = store.trips.find((t) => t.id === tripId);
        if (!liveTrip) continue;
        await enrichTripAddressesOnly(liveTrip);
      }
      // Phase 2: Background OSRM road-snapping afterwards
      if (settings.osrmEnabled) {
        for (const tripId of targetIds) {
          const liveTrip = store.trips.find((t) => t.id === tripId);
          if (!liveTrip || liveTrip.osrmMatched) continue;
          const res = await window.DriveGpsFilter.snapRouteToOSRM(liveTrip.points);
          if (res.points.length >= 2) {
            const target = store.trips.find((t) => t.id === tripId);
            if (target) {
              target.points = res.points;
              target.osrmMatched = res.matched;
              saveStore();
            }
          }
        }
      }
    } finally {
      enrichingInProgress = false;
      if (enrichQueued) {
        enrichQueued = false;
        setTimeout(enrichMissingTripAddresses, 150);
      }
    }
  }

  async function enrichTripAddressesOnly(trip) {
    if (!trip || !trip.id || !Array.isArray(trip.points) || trip.points.length < 2) return trip;
    const tripId = trip.id;
    const isCoordOnly = (s) => /^\s*-?\d+\.\d+\s*,\s*-?\d+\.\d+\s*$/.test(String(s || ''));
    const getLive = () => store.trips.find((t) => t.id === tripId) || trip;

    await initKakaoSdk();
    const tNow = getLive();
    const startPt = window.DriveGpsFilter.normalizeCoords([tNow.points[0]])[0];
    const endPt = window.DriveGpsFilter.normalizeCoords([tNow.points[tNow.points.length - 1]])[0];

    let addrChanged = false;
    if (startPt) {
      if (!tNow.originAddress || isCoordOnly(tNow.originAddress)) {
        const resolved = await reverseGeocodeKakao(startPt[0], startPt[1]);
        const target = getLive();
        if (resolved && (!target.originAddress || (isCoordOnly(target.originAddress) && !isCoordOnly(resolved)))) {
          target.originAddress = resolved;
          addrChanged = true;
        }
      }
      const targetAfterO = getLive();
      if (!targetAfterO.originName) {
        // 1. Saved user alias (150m) -> 2. Building name from road address -> 3. Nearest Kakao POI (대표 상호)
        const alias = findSavedAliasNear(startPt[0], startPt[1]);
        const bldName = extractBuildingName(targetAfterO.originAddress);
        const poiName = alias || bldName || await findNearestPlaceNameKakao(startPt[0], startPt[1]);
        const targetFinalO = getLive();
        if (poiName && !targetFinalO.originName) {
          targetFinalO.originName = poiName;
          addrChanged = true;
        }
      }
    }

    if (endPt) {
      const targetBeforeD = getLive();
      if (!targetBeforeD.destinationAddress || isCoordOnly(targetBeforeD.destinationAddress)) {
        const resolved = await reverseGeocodeKakao(endPt[0], endPt[1]);
        const target = getLive();
        if (resolved && (!target.destinationAddress || (isCoordOnly(target.destinationAddress) && !isCoordOnly(resolved)))) {
          target.destinationAddress = resolved;
          addrChanged = true;
        }
      }
      const targetAfterD = getLive();
      if (!targetAfterD.destinationName) {
        // 1. Saved user alias (150m) -> 2. Building name from road address -> 3. Nearest Kakao POI (대표 상호)
        const alias = findSavedAliasNear(endPt[0], endPt[1]);
        const bldName = extractBuildingName(targetAfterD.destinationAddress);
        const poiName = alias || bldName || await findNearestPlaceNameKakao(endPt[0], endPt[1]);
        const targetFinalD = getLive();
        if (poiName && !targetFinalD.destinationName) {
          targetFinalD.destinationName = poiName;
          addrChanged = true;
        }
      }
    }

    const tMark = getLive();
    if (!tMark.poiChecked) {
      tMark.poiChecked = true;
      addrChanged = true;
    }

    if (addrChanged) {
      saveStore();
      renderAll();
    }
    return getLive();
  }

  async function enrichTripMetadata(trip, runOsrm = settings.osrmEnabled) {
    const updated = await enrichTripAddressesOnly(trip);
    if (!updated || !updated.id || !Array.isArray(updated.points) || updated.points.length < 2) return updated;
    const tripId = updated.id;
    const tOsrm = store.trips.find((t) => t.id === tripId) || updated;

    if (runOsrm && !tOsrm.osrmMatched) {
      const res = await window.DriveGpsFilter.snapRouteToOSRM(tOsrm.points);
      if (res.points.length >= 2) {
        const target = store.trips.find((t) => t.id === tripId) || tOsrm;
        target.points = res.points;
        target.osrmMatched = res.matched;
        saveStore();
      }
    } else if (!tOsrm.osrmMatched) {
      tOsrm.points = window.DriveGpsFilter.smoothDriveRoute(tOsrm.points);
      saveStore();
    }

    return store.trips.find((t) => t.id === tripId) || updated;
  }

  // ==================== Trip Card Rendering ====================
  function buildTripCardHtml(trip, isSelected, context) {
    const startClock = formatTimeHHMM(trip.startTime);
    const endClock = formatTimeHHMM(trip.endTime);
    const durStr = formatDurationKo(trip.durationSec);
    const srcLabel = trip.source === 'bluetooth'
      ? `🔵 ${trip.btDeviceName || '차량 BT 자동'}`
      : trip.source === 'gpx'
        ? '🗺️ GPX'
        : '✋ 수동 기록';

    const originMain = trip.originName || shortAddr(trip.originAddress) || '출발지 주소 확인 중...';
    const originSub = trip.originName && trip.originAddress ? shortAddr(trip.originAddress) : '';
    const destMain = trip.destinationName || shortAddr(trip.destinationAddress) || '도착지 주소 확인 중...';
    const destSub = trip.destinationName && trip.destinationAddress ? shortAddr(trip.destinationAddress) : '';

    const waypoints = Array.isArray(trip.waypoints) ? trip.waypoints.filter(Boolean) : [];
    const waypointsHtml = waypoints.map((wp, idx) => `
      <div class="place-row waypoint-row">
        <span class="place-dot waypoint"></span>
        <span class="place-text">${escapeHtml(wp)}<span class="place-sub">경유 ${idx + 1}</span></span>
        <button type="button" class="place-edit-btn" data-edit-waypoints="${escapeHtml(trip.id)}">관리</button>
      </div>
    `).join('');

    const memoText = String(trip.memo || '').trim();
    const memoPreviewHtml = memoText
      ? `<div class="trip-memo-preview">📝 ${escapeHtml(memoText)}</div>`
      : '';

    return `
      <article class="trip-card ${isSelected ? 'selected' : ''}" data-trip-id="${escapeHtml(trip.id)}" data-ctx="${context}">
        <div class="trip-card-top">
          <div class="trip-time-range">
            <span>${context === 'search' ? `${escapeHtml(trip.date)} · ` : ''}${startClock} → ${endClock}</span>
            <span class="trip-duration-badge">${durStr}</span>
          </div>
          <span class="trip-source-badge ${trip.source === 'bluetooth' ? 'bt' : ''}">${escapeHtml(srcLabel)}</span>
        </div>

        <div class="trip-metrics">
          <div class="metric-cell">
            <span class="metric-label">주행거리</span>
            <span class="metric-val">${Number(trip.distanceKm || 0).toFixed(2)}<span class="metric-unit">km</span></span>
          </div>
          <div class="metric-cell">
            <span class="metric-label">평균속도</span>
            <span class="metric-val">${Number(trip.avgSpeedKmh || 0).toFixed(1)}<span class="metric-unit">km/h</span></span>
          </div>
          <div class="metric-cell">
            <span class="metric-label">최고속도</span>
            <span class="metric-val" style="color:var(--red);">${Number(trip.maxSpeedKmh || 0).toFixed(1)}<span class="metric-unit">km/h</span></span>
          </div>
        </div>

        <div class="trip-places">
          <div class="place-row">
            <span class="place-dot start"></span>
            <span class="place-text">${escapeHtml(originMain)}${originSub ? `<span class="place-sub">${escapeHtml(originSub)}</span>` : ''}</span>
            <button type="button" class="place-edit-btn" data-edit-place="origin" data-trip-id="${escapeHtml(trip.id)}">수정</button>
          </div>
          ${waypointsHtml}
          <div class="place-row">
            <span class="place-dot end"></span>
            <span class="place-text">${escapeHtml(destMain)}${destSub ? `<span class="place-sub">${escapeHtml(destSub)}</span>` : ''}</span>
            <button type="button" class="place-edit-btn" data-edit-place="destination" data-trip-id="${escapeHtml(trip.id)}">수정</button>
          </div>
        </div>

        ${memoPreviewHtml}

        <div class="trip-card-footer">
          <div class="trip-card-left-actions">
            <button type="button" class="trip-map-btn" data-open-map="${escapeHtml(trip.id)}">🗺️ 주행지도</button>
            <button type="button" class="trip-memo-btn ${memoText ? 'has-memo' : ''}" data-edit-memo="${escapeHtml(trip.id)}">📝 ${memoText ? '메모' : '메모'}</button>
            <button type="button" class="trip-wp-btn ${waypoints.length ? 'has-wp' : ''}" data-edit-waypoints="${escapeHtml(trip.id)}">📍 경유지${waypoints.length ? `(${waypoints.length})` : ''}</button>
          </div>
          <div class="trip-card-actions">
            <button type="button" class="text-action-btn danger" data-delete-trip="${escapeHtml(trip.id)}">삭제</button>
          </div>
        </div>
      </article>
    `;
  }

  function bindTripListEvents(container, onSelectTrip) {
    container.querySelectorAll('.trip-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (
          e.target.closest('[data-edit-place]') ||
          e.target.closest('[data-delete-trip]') ||
          e.target.closest('[data-open-map]') ||
          e.target.closest('[data-edit-memo]') ||
          e.target.closest('[data-edit-waypoints]')
        ) return;
        if (onSelectTrip) onSelectTrip(card.dataset.tripId);
      });
    });

    container.querySelectorAll('[data-open-map]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTripMapPopup(btn.dataset.openMap);
      });
    });

    container.querySelectorAll('[data-edit-memo]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openMemoEditModal(btn.dataset.editMemo);
      });
    });

    container.querySelectorAll('[data-edit-waypoints]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openWaypointModal(btn.dataset.editWaypoints);
      });
    });

    container.querySelectorAll('[data-edit-place]').forEach((row) => {
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        openPlaceEditModal(row.dataset.tripId, row.dataset.editPlace);
      });
    });

    container.querySelectorAll('[data-delete-trip]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.deleteTrip;
        if (!confirm('이 주행기록을 삭제할까요?')) return;
        deleteTripById(id);
      });
    });
  }

  async function openTripMapPopup(tripId) {
    const trip = store.trips.find((t) => t.id === tripId);
    if (!trip) return;
    const modal = document.getElementById('tripMapModal');
    if (!modal) return;

    const originText = trip.originName || shortAddr(trip.originAddress) || '출발지';
    const destText = trip.destinationName || shortAddr(trip.destinationAddress) || '도착지';
    const wpList = Array.isArray(trip.waypoints) ? trip.waypoints.filter(Boolean) : [];
    const routeSummary = [originText, ...wpList, destText].join(' → ');
    document.getElementById('popupMapTitle').textContent = `${trip.date} · ${formatTimeHHMM(trip.startTime)} → ${formatTimeHHMM(trip.endTime)}`;
    document.getElementById('popupMapSub').textContent = routeSummary;
    document.getElementById('popupMapDist').textContent = `${Number(trip.distanceKm || 0).toFixed(2)} km`;
    document.getElementById('popupMapDur').textContent = formatDurationKo(trip.durationSec);
    document.getElementById('popupMapSpeed').textContent = `${Number(trip.avgSpeedKmh || 0).toFixed(1)} / ${Number(trip.maxSpeedKmh || 0).toFixed(0)} km/h`;

    modal.classList.remove('hidden');

    // Auto-apply OSRM silently if enabled and not yet matched
    if (settings.osrmEnabled && !trip.osrmMatched && navigator.onLine && Array.isArray(trip.points) && trip.points.length >= 2) {
      const res = await window.DriveGpsFilter.snapRouteToOSRM(trip.points);
      if (res.matched) {
        trip.points = res.points;
        trip.osrmMatched = true;
        saveStore();
      }
    }

    await renderSingleTripOnMap('popup', 'popupMapCanvas', trip);
    setTimeout(() => {
      relayoutMapSlot('popup');
      fitMapSlot('popup');
    }, 120);
  }

  function closeTripMapPopup() {
    document.getElementById('tripMapModal')?.classList.add('hidden');
  }

  // ==================== Trip Memo Editor Modal ====================
  let editingMemoTripId = null;

  function openMemoEditModal(tripId) {
    const trip = store.trips.find((t) => t.id === tripId);
    if (!trip) return;
    // Close detail popup if open so edit modal appears cleanly on top
    document.getElementById('tripDetailModal')?.classList.add('hidden');
    activeDetailTripId = null;

    editingMemoTripId = tripId;
    const o = trip.originName || shortAddr(trip.originAddress) || '출발';
    const d = trip.destinationName || shortAddr(trip.destinationAddress) || '도착';
    document.getElementById('memoEditTripSummary').textContent =
      `${trip.date} · ${formatTimeHHMM(trip.startTime)}~${formatTimeHHMM(trip.endTime)} (${o} → ${d})`;
    document.getElementById('memoTextInput').value = trip.memo || '';
    document.getElementById('memoEditModal').classList.remove('hidden');
    setTimeout(() => document.getElementById('memoTextInput').focus(), 80);
  }

  function saveMemoEdit(clearMemo = false) {
    if (!editingMemoTripId) return;
    const trip = store.trips.find((t) => t.id === editingMemoTripId);
    if (!trip) return;
    trip.memo = clearMemo ? '' : document.getElementById('memoTextInput').value.trim();
    saveStore();
    document.getElementById('memoEditModal').classList.add('hidden');
    editingMemoTripId = null;
    renderAll();
    if (!document.getElementById('searchModal').classList.contains('hidden')) {
      renderSearchResults();
    }
    showToast(clearMemo ? '메모를 삭제했습니다.' : '주행 메모를 저장했습니다.');
  }

  // ==================== Waypoint (경유지) Editor Modal ====================
  let editingWaypointTripId = null;

  function openWaypointModal(tripId) {
    const trip = store.trips.find((t) => t.id === tripId);
    if (!trip) return;
    document.getElementById('tripDetailModal')?.classList.add('hidden');
    activeDetailTripId = null;

    editingWaypointTripId = tripId;
    const o = trip.originName || shortAddr(trip.originAddress) || '출발';
    const d = trip.destinationName || shortAddr(trip.destinationAddress) || '도착';
    document.getElementById('waypointTripSummary').textContent =
      `${trip.date} · ${formatTimeHHMM(trip.startTime)}~${formatTimeHHMM(trip.endTime)} (${o} → ${d})`;
    document.getElementById('waypointInput').value = '';
    renderWaypointModalList();
    document.getElementById('waypointModal').classList.remove('hidden');
    setTimeout(() => document.getElementById('waypointInput').focus(), 80);
  }

  function renderWaypointModalList() {
    const listEl = document.getElementById('waypointList');
    const trip = store.trips.find((t) => t.id === editingWaypointTripId);
    if (!listEl || !trip) return;
    const wps = Array.isArray(trip.waypoints) ? trip.waypoints.filter(Boolean) : [];
    if (!wps.length) {
      listEl.innerHTML = '<div class="hint-text" style="margin:0 0 6px;">등록된 경유지가 없습니다. 아래에서 경유지를 추가해 주세요.</div>';
      return;
    }
    listEl.innerHTML = wps.map((wp, idx) => `
      <div class="wp-item">
        <div class="wp-item-left">
          <span class="wp-num">${idx + 1}</span>
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(wp)}</span>
        </div>
        <button type="button" class="wp-del-btn" data-del-wp="${idx}">삭제</button>
      </div>
    `).join('');
    listEl.querySelectorAll('[data-del-wp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.delWp);
        trip.waypoints = wps.filter((_, i) => i !== idx);
        saveStore();
        renderWaypointModalList();
        renderAll();
        showToast('경유지를 삭제했습니다.');
      });
    });
  }

  function addWaypointFromInput() {
    const trip = store.trips.find((t) => t.id === editingWaypointTripId);
    const input = document.getElementById('waypointInput');
    if (!trip || !input) return;
    const val = input.value.trim();
    if (!val) return;
    if (!Array.isArray(trip.waypoints)) trip.waypoints = [];
    trip.waypoints.push(val);
    input.value = '';
    saveStore();
    renderWaypointModalList();
    renderAll();
    if (!document.getElementById('searchModal').classList.contains('hidden')) {
      renderSearchResults();
    }
    showToast(`경유지 '${val}'을(를) 추가했습니다.`);
  }

  // ==================== Search Modal (Date / Place / Memo) ====================
  function openSearchModal() {
    document.getElementById('searchModal').classList.remove('hidden');
    renderSearchResults();
    setTimeout(() => document.getElementById('searchKeywordInput').focus(), 60);
  }

  function renderSearchResults() {
    const kw = (document.getElementById('searchKeywordInput')?.value || '').trim().toLowerCase();
    const dateFilter = (document.getElementById('searchDateInput')?.value || '').trim();
    const countEl = document.getElementById('searchResultCount');
    const listEl = document.getElementById('searchResultsList');
    if (!listEl) return;

    const allTrips = sortTripsDesc(store.trips);
    const filtered = allTrips.filter((t) => {
      if (dateFilter && t.date !== dateFilter) return false;
      if (!kw) return true;
      const haystack = [
        t.date,
        t.originName,
        t.destinationName,
        t.originAddress,
        t.destinationAddress,
        ...(Array.isArray(t.waypoints) ? t.waypoints : []),
        t.memo,
        t.btDeviceName
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(kw);
    });

    if (!kw && !dateFilter) {
      countEl.textContent = `전체 주행기록 ${allTrips.length}건 (최근 순)`;
    } else {
      countEl.textContent = `검색 결과 ${filtered.length}건`;
    }

    if (!filtered.length) {
      listEl.innerHTML = `
        <div class="empty-state" style="padding:20px 10px;">
          <div class="empty-state-title">일치하는 주행기록이 없습니다</div>
          <div class="empty-state-desc">다른 장소명, 날짜(예: 2026-12-18) 또는 메모 키워드로 검색해 보세요.</div>
        </div>
      `;
      return;
    }

    listEl.innerHTML = filtered.slice(0, 50).map((t) => buildTripCardHtml(t, false, 'search')).join('');
    bindTripListEvents(listEl, (id) => {
      const trip = store.trips.find((t) => t.id === id);
      if (!trip) return;
      document.getElementById('searchModal').classList.add('hidden');
      todayDateKey = trip.date;
      selectedTodayTripId = trip.id;
      activeTab = 'today';
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'today'));
      document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === 'tab-today'));
      renderTodayTab();
      showToast(`${trip.date} 기록으로 이동했습니다.`);
    });
  }

  function deleteTripById(id) {
    store.trips = store.trips.filter((t) => t.id !== id);
    fbPendingDeleted.add(id);
    saveFbPendingDeleted();
    saveStore();
    if (selectedTodayTripId === id) selectedTodayTripId = null;
    if (selectedCalTripId === id) selectedCalTripId = null;
    renderAll();
    showToast('주행기록을 삭제했습니다.');
  }

  function formatCalKm(km) {
    const val = Number(km || 0);
    if (val >= 1) return `${Math.floor(val)}k`;
    return val > 0 ? '<1k' : '';
  }

  function canGoNextToday() {
    return todayDateKey < toDateKey(new Date());
  }

  function canGoNextCalMonth() {
    const now = new Date();
    return calYear < now.getFullYear() || (calYear === now.getFullYear() && calMonth < now.getMonth());
  }

  function canGoNextStat() {
    return statOffset < 0;
  }

  // ==================== TAB 1: TODAY ====================
  function renderTodayTab() {
    const nowKey = toDateKey(new Date());
    if (todayDateKey > nowKey) todayDateKey = nowKey;
    const isNow = todayDateKey === nowKey;
    const diffDays = Math.round((parseDateKey(todayDateKey) - parseDateKey(nowKey)) / 86400000);
    const relativeNames = { '-2': '그저께', '-1': '어제', '0': '오늘' };
    const relName = relativeNames[String(diffDays)];

    const titleEl = document.getElementById('todayTitle');
    const subEl = document.getElementById('todayDateLabel');
    if (relName) {
      titleEl.textContent = relName;
      titleEl.classList.remove('is-date-only');
      subEl.textContent = formatKoreanDate(todayDateKey);
      subEl.classList.remove('hidden');
    } else {
      const dt = parseDateKey(todayDateKey);
      const days = ['일', '월', '화', '수', '목', '금', '토'];
      titleEl.textContent = `${dt.getFullYear()}.${String(dt.getMonth() + 1).padStart(2, '0')}.${String(dt.getDate()).padStart(2, '0')} (${days[dt.getDay()]})`;
      titleEl.classList.add('is-date-only');
      subEl.textContent = '';
      subEl.classList.add('hidden');
    }
    document.getElementById('btnTodayBackToNow').classList.toggle('hidden', isNow);
    const nextBtn = document.getElementById('btnTodayNext');
    if (nextBtn) nextBtn.disabled = !canGoNextToday();

    // Bluetooth pill status
    const btPill = document.getElementById('btnBtStatusPill');
    const btLbl = document.getElementById('btStatusLabel');
    if (settings.targetBtAddress) {
      btPill.classList.add('configured');
      btLbl.textContent = settings.autoBtTracking
        ? `${settings.targetBtName || settings.targetBtAddress} (자동 대기)`
        : `${settings.targetBtName || settings.targetBtAddress} (자동 꺼짐)`;
    } else {
      btPill.classList.remove('configured');
      btLbl.textContent = '차량 블루투스 미지정 (설정)';
    }

    // Manual drive button state
    const manualBtn = document.getElementById('btnManualDrive');
    if (liveState.active) {
      manualBtn.textContent = '■ 주행 종료';
      manualBtn.className = 'btn-danger btn-sm';
    } else {
      manualBtn.textContent = '▶ 수동 주행 시작';
      manualBtn.className = 'btn-primary btn-sm';
    }

    const dayTrips = sortTripsDesc(store.trips.filter((t) => t.date === todayDateKey));
    const listEl = document.getElementById('todayTripList');

    if (!dayTrips.length) {
      selectedTodayTripId = null;
      listEl.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">🚗</div>
          <div class="empty-state-title">이 날짜의 주행기록이 없습니다</div>
          <div class="empty-state-desc">차량 블루투스를 연결하거나 상단의 [수동 주행 시작]으로 기록을 남겨보세요.<br/>설정에서 테스트 샘플 데이터도 불러올 수 있습니다.</div>
        </div>
      `;
      return;
    }

    if (!selectedTodayTripId || !dayTrips.some((t) => t.id === selectedTodayTripId)) {
      selectedTodayTripId = dayTrips[0].id;
    }

    listEl.innerHTML = dayTrips.map((t) => buildTripCardHtml(t, t.id === selectedTodayTripId, 'today')).join('');
    bindTripListEvents(listEl, (id) => {
      selectedTodayTripId = id;
      renderTodayTab();
    });
  }

  // ==================== TAB 2: CALENDAR (Calendar View + Vertical Agenda View) ====================
  function renderCalendarTab() {
    const now = new Date();
    if (calYear > now.getFullYear() || (calYear === now.getFullYear() && calMonth > now.getMonth())) {
      calYear = now.getFullYear();
      calMonth = now.getMonth();
    }
    document.getElementById('btnCalModeCalendar').classList.toggle('active', calViewMode === 'calendar');
    document.getElementById('btnCalModeList').classList.toggle('active', calViewMode === 'list');
    document.getElementById('calMonthSection').classList.toggle('hidden', calViewMode !== 'calendar');
    document.getElementById('calAgendaSection').classList.toggle('hidden', calViewMode !== 'list');
    document.getElementById('calMonthStrip')?.classList.toggle('hidden', calViewMode !== 'calendar');

    const calNextBtn = document.getElementById('btnCalNextMonth');
    if (calNextBtn) calNextBtn.disabled = !canGoNextCalMonth();

    if (calViewMode === 'calendar') {
      renderCalendarMonthGrid();
      renderCalendarSelectedDayList();
    } else {
      renderCalendarAgendaView();
    }
  }

  // Korean Public Holidays (fixed + 2025~2028 lunar & substitute holidays)
  const KR_FIXED_HOLIDAYS = new Set([
    '01-01', // 신정
    '03-01', // 삼일절
    '05-05', // 어린이날
    '06-06', // 현충일
    '08-15', // 광복절
    '10-03', // 개천절
    '10-09', // 한글날
    '12-25'  // 성탄절
  ]);
  const KR_EXTRA_HOLIDAYS = new Set([
    // 2025
    '2025-01-28', '2025-01-29', '2025-01-30', '2025-03-03', '2025-05-06',
    '2025-10-05', '2025-10-06', '2025-10-07', '2025-10-08',
    // 2026
    '2026-02-16', '2026-02-17', '2026-02-18', '2026-03-02', '2026-05-24', '2026-05-25',
    '2026-06-03', '2026-08-17', '2026-09-24', '2026-09-25', '2026-09-26', '2026-10-05',
    // 2027
    '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-05-13',
    '2027-08-16', '2027-09-14', '2027-09-15', '2027-09-16', '2027-10-04', '2027-10-11',
    // 2028
    '2028-01-26', '2028-01-27', '2028-01-28', '2028-05-02', '2028-10-02', '2028-10-04'
  ]);

  function isKoreanHoliday(dateKey) {
    if (!dateKey || dateKey.length < 10) return false;
    return KR_FIXED_HOLIDAYS.has(dateKey.slice(5)) || KR_EXTRA_HOLIDAYS.has(dateKey);
  }

  function getCalDayColorClass(dateKey) {
    const dow = parseDateKey(dateKey).getDay();
    if (dow === 0 || isKoreanHoliday(dateKey)) return 'sun-holiday';
    if (dow === 6) return 'sat';
    return '';
  }

  function renderCalendarMonthGrid() {
    document.getElementById('calMonthLabel').textContent = `${calYear}년 ${calMonth + 1}월`;

    // Aggregate trips by date
    const byDate = {};
    store.trips.forEach((t) => {
      if (!byDate[t.date]) byDate[t.date] = { count: 0, km: 0 };
      byDate[t.date].count++;
      byDate[t.date].km += Number(t.distanceKm || 0);
    });

    const firstDay = new Date(calYear, calMonth, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const prevMonthDays = new Date(calYear, calMonth, 0).getDate();
    const todayStr = toDateKey(new Date());

    const cells = [];
    for (let i = startWeekday - 1; i >= 0; i--) {
      const d = prevMonthDays - i;
      const dt = new Date(calYear, calMonth - 1, d);
      cells.push({ dateKey: toDateKey(dt), dayNum: d, other: true });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(calYear, calMonth, d);
      cells.push({ dateKey: toDateKey(dt), dayNum: d, other: false });
    }
    const rem = (7 - (cells.length % 7)) % 7;
    for (let d = 1; d <= rem; d++) {
      const dt = new Date(calYear, calMonth + 1, d);
      cells.push({ dateKey: toDateKey(dt), dayNum: d, other: true });
    }

    const gridEl = document.getElementById('calGrid');
    gridEl.innerHTML = cells.map((c) => {
      const info = byDate[c.dateKey];
      const isFuture = c.dateKey > todayStr;
      const cls = [
        'cal-cell',
        c.other ? 'other-month' : '',
        isFuture ? 'future-day' : '',
        c.dateKey === todayStr ? 'today' : '',
        info ? 'has-drive' : '',
        c.dateKey === calSelectedDate ? 'selected' : ''
      ].filter(Boolean).join(' ');

      const kmText = info ? formatCalKm(info.km) : '';
      const dotsHtml = info
        ? `<div class="cal-dots">${'<span class="cal-dot"></span>'.repeat(Math.min(3, info.count))}</div>
           <div class="cal-km-mini">${kmText}</div>`
        : '<div class="cal-dots"></div><div class="cal-km-placeholder"></div>';

      const dayColorCls = getCalDayColorClass(c.dateKey);
      return `
        <button type="button" class="${cls}" data-cal-date="${c.dateKey}" ${isFuture ? 'disabled' : ''}>
          <span class="cal-day-num ${dayColorCls}">${c.dayNum}</span>
          ${dotsHtml}
        </button>
      `;
    }).join('');

    gridEl.querySelectorAll('[data-cal-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.calDate > toDateKey(new Date())) return;
        calSelectedDate = btn.dataset.calDate;
        const dt = parseDateKey(calSelectedDate);
        calYear = dt.getFullYear();
        calMonth = dt.getMonth();
        const dayTrips = sortTripsDesc(store.trips.filter((t) => t.date === calSelectedDate));
        selectedCalTripId = dayTrips[0]?.id || null;
        renderCalendarTab();
      });
    });
  }

  function renderCalendarSelectedDayList() {
    const dayTrips = sortTripsDesc(store.trips.filter((t) => t.date === calSelectedDate));
    document.getElementById('calSelectedDateTitle').textContent = formatKoreanDate(calSelectedDate);
    const totalKm = dayTrips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
    document.getElementById('calSelectedDateSummary').textContent = dayTrips.length
      ? `${dayTrips.length}회 · 총 ${totalKm.toFixed(1)} km`
      : '기록 없음';

    const listEl = document.getElementById('calDayTripList');
    if (!dayTrips.length) {
      listEl.innerHTML = `<div class="card empty-state" style="padding:18px;"><div class="empty-state-desc">선택한 날짜에 주행기록이 없습니다.</div></div>`;
      return;
    }

    if (!selectedCalTripId || !dayTrips.some((t) => t.id === selectedCalTripId)) {
      selectedCalTripId = dayTrips[0].id;
    }

    listEl.innerHTML = dayTrips.map((t) => buildTripCardHtml(t, t.id === selectedCalTripId, 'calendar')).join('');
    bindTripListEvents(listEl, (id) => {
      selectedCalTripId = id;
      renderCalendarTab();
    });
  }

  function buildCompactAgendaItemHtml(t) {
    const startClock = formatTimeHHMM(t.startTime);
    const endClock = formatTimeHHMM(t.endTime);
    const origin = t.originName || shortAddr(t.originAddress) || '출발지';
    const dest = t.destinationName || shortAddr(t.destinationAddress) || '도착지';
    const wps = Array.isArray(t.waypoints) ? t.waypoints.filter(Boolean) : [];
    const routeText = [origin, ...wps, dest].join(' → ');
    const hasMemo = Boolean(String(t.memo || '').trim());
    return `
      <button type="button" class="agenda-compact-item" data-agenda-detail="${escapeHtml(t.id)}">
        <div class="agenda-compact-top">
          <span class="agenda-compact-time">${startClock} → ${endClock}${hasMemo ? ' 📝' : ''}</span>
          <span class="agenda-compact-km">${Number(t.distanceKm || 0).toFixed(1)} km</span>
        </div>
        <div class="agenda-compact-route">${escapeHtml(routeText)}</div>
      </button>
    `;
  }

  let activeDetailTripId = null;

  function openTripDetailModal(tripId) {
    const trip = store.trips.find((t) => t.id === tripId);
    if (!trip) return;
    activeDetailTripId = tripId;
    document.getElementById('tripDetailTitle').textContent = `${formatKoreanDate(trip.date)}`;
    const bodyEl = document.getElementById('tripDetailBody');
    bodyEl.innerHTML = buildTripCardHtml(trip, false, 'detail');
    bindTripListEvents(bodyEl, null);
    document.getElementById('tripDetailModal').classList.remove('hidden');
  }

  function refreshTripDetailModalIfOpen() {
    const modal = document.getElementById('tripDetailModal');
    if (!modal || modal.classList.contains('hidden') || !activeDetailTripId) return;
    const trip = store.trips.find((t) => t.id === activeDetailTripId);
    if (!trip) {
      modal.classList.add('hidden');
      activeDetailTripId = null;
      return;
    }
    const bodyEl = document.getElementById('tripDetailBody');
    bodyEl.innerHTML = buildTripCardHtml(trip, false, 'detail');
    bindTripListEvents(bodyEl, null);
  }

  function renderCalendarAgendaView() {
    const agendaEl = document.getElementById('calAgendaList');
    const allSorted = sortTripsDesc(store.trips);
    if (!allSorted.length) {
      agendaEl.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">📋</div>
          <div class="empty-state-title">저장된 주행기록이 없습니다</div>
          <div class="empty-state-desc">주행기록이 쌓이면 최신 순으로 세로로 쭉 확인할 수 있습니다.</div>
        </div>
      `;
      return;
    }

    // Group vertically by Month (YYYY-MM) -> Date (YYYY-MM-DD)
    const monthGroups = new Map();
    allSorted.forEach((t) => {
      const ym = String(t.date || '').slice(0, 7);
      if (!monthGroups.has(ym)) monthGroups.set(ym, new Map());
      const dateMap = monthGroups.get(ym);
      if (!dateMap.has(t.date)) dateMap.set(t.date, []);
      dateMap.get(t.date).push(t);
    });

    let html = '';
    monthGroups.forEach((dateMap, ym) => {
      const [y, m] = ym.split('-');
      let monthKm = 0;
      let monthCount = 0;
      dateMap.forEach((list) => {
        monthCount += list.length;
        list.forEach((t) => { monthKm += Number(t.distanceKm || 0); });
      });

      html += `<section class="agenda-month-section">
        <div class="agenda-month-divider">
          <span>${y}년 ${Number(m)}월</span>
          <span class="agenda-month-total">${monthCount}회 · 총 ${monthKm.toFixed(1)} km</span>
        </div>
      `;

      dateMap.forEach((trips, dateKey) => {
        const sumKm = trips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
        html += `
          <div class="agenda-group">
            <div class="agenda-date-header">
              <span>${formatKoreanDate(dateKey)}</span>
              <span class="agenda-date-total">${trips.length}회 · ${sumKm.toFixed(1)} km</span>
            </div>
            <div class="agenda-compact-list">
              ${trips.map((t) => buildCompactAgendaItemHtml(t)).join('')}
            </div>
          </div>
        `;
      });
      html += '</section>';
    });

    agendaEl.innerHTML = html;
    agendaEl.querySelectorAll('[data-agenda-detail]').forEach((btn) => {
      btn.addEventListener('click', () => openTripDetailModal(btn.dataset.agendaDetail));
    });

    // Align sticky month header flush right below Calendar tab's sticky header
    const calTab = document.getElementById('tab-calendar');
    const calHeader = calTab?.querySelector('.tab-sticky-header');
    if (calTab && calHeader) {
      const topOffset = Math.max(36, Math.round(calHeader.offsetHeight - 14));
      calTab.style.setProperty('--cal-list-sticky-top', `${topOffset}px`);
    }
  }

  // ==================== TAB 3: STATISTICS (Daily/Weekly/Monthly + Cumulative Heatmap Map) ====================
  function getStatPeriodRange(offsetOverride = statOffset) {
    const now = new Date();
    if (statPeriod === 'daily') {
      const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetOverride);
      const key = toDateKey(target);
      return {
        startKey: key,
        endKey: key,
        label: formatKoreanDate(key),
        sub: offsetOverride === 0 ? '오늘' : offsetOverride === -1 ? '어제' : `${Math.abs(offsetOverride)}일 ${offsetOverride < 0 ? '전' : '후'}`
      };
    }

    if (statPeriod === 'weekly') {
      // Monday-start week
      const dayOfWeek = (now.getDay() + 6) % 7; // Mon=0..Sun=6
      const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOfWeek + offsetOverride * 7);
      const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
      return {
        startKey: toDateKey(monday),
        endKey: toDateKey(sunday),
        label: `${monday.getMonth() + 1}월 ${monday.getDate()}일 ~ ${sunday.getMonth() + 1}월 ${sunday.getDate()}일`,
        sub: offsetOverride === 0 ? '이번 주' : `${Math.abs(offsetOverride)}주 ${offsetOverride < 0 ? '전' : '후'}`
      };
    }

    if (statPeriod === 'monthly') {
      const first = new Date(now.getFullYear(), now.getMonth() + offsetOverride, 1);
      const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
      return {
        startKey: toDateKey(first),
        endKey: toDateKey(last),
        label: `${first.getFullYear()}년 ${first.getMonth() + 1}월`,
        sub: offsetOverride === 0 ? '이번 달' : `${Math.abs(offsetOverride)}개월 전`
      };
    }

    // Yearly
    const targetYear = now.getFullYear() + offsetOverride;
    return {
      startKey: `${targetYear}-01-01`,
      endKey: `${targetYear}-12-31`,
      label: `${targetYear}년`,
      sub: offsetOverride === 0 ? '올해' : `${Math.abs(offsetOverride)}년 전`
    };
  }

  function renderStatsTab() {
    if (statOffset > 0) statOffset = 0;
    document.querySelectorAll('.stat-period-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.period === statPeriod);
    });

    const statNextBtn = document.getElementById('btnStatNext');
    if (statNextBtn) statNextBtn.disabled = !canGoNextStat();

    const range = getStatPeriodRange();
    document.getElementById('statRangeLabel').textContent = range.label;
    document.getElementById('statRangeSub').textContent = range.sub;

    const periodTrips = store.trips.filter((t) => t.date >= range.startKey && t.date <= range.endKey);
    const totalKm = periodTrips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
    const totalSec = periodTrips.reduce((s, t) => s + Number(t.durationSec || 0), 0);
    const maxSpeed = periodTrips.reduce((m, t) => Math.max(m, Number(t.maxSpeedKmh || 0)), 0);
    const avgSpeed = totalSec > 0 ? totalKm / (totalSec / 3600) : 0;

    document.getElementById('statTotalKm').textContent = totalKm.toFixed(1);
    document.getElementById('statTripCount').textContent = String(periodTrips.length);
    document.getElementById('statTotalTime').textContent = formatDurationKo(totalSec);
    document.getElementById('statAvgSpeed').textContent = avgSpeed.toFixed(1);
    document.getElementById('statMaxSpeed').textContent = maxSpeed.toFixed(0);

    // ★ Core Feature: Cumulative overlapping routes map!
    renderCumulativeRoutesOnMap(periodTrips);
    renderStatBarChart(range, periodTrips);
  }

  function renderStatBarChart(range, periodTrips) {
    const chartEl = document.getElementById('statBarChart');
    const titleEl = document.getElementById('statChartTitle');
    const buckets = [];

    if (statPeriod === 'daily') {
      titleEl.textContent = '주행별 거리 (km)';
      const sorted = periodTrips.slice().sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
      if (!sorted.length) {
        chartEl.innerHTML = '<div style="width:100%;text-align:center;color:var(--muted);font-size:12px;align-self:center;">데이터 없음</div>';
        return;
      }
      sorted.forEach((t, idx) => {
        buckets.push({ label: formatTimeHHMM(t.startTime) || `#${idx + 1}`, val: Number(t.distanceKm || 0) });
      });
    } else if (statPeriod === 'weekly') {
      titleEl.textContent = '요일별 주행거리 (km)';
      const labels = ['월', '화', '수', '목', '금', '토', '일'];
      const startDt = parseDateKey(range.startKey);
      for (let i = 0; i < 7; i++) {
        const dt = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate() + i);
        const key = toDateKey(dt);
        const sum = periodTrips.filter((t) => t.date === key).reduce((s, t) => s + Number(t.distanceKm || 0), 0);
        buckets.push({ label: labels[i], val: sum });
      }
    } else if (statPeriod === 'monthly') {
      titleEl.textContent = '주차별 주행거리 (km)';
      const startDt = parseDateKey(range.startKey);
      const endDt = parseDateKey(range.endKey);
      const totalDays = endDt.getDate();
      for (let w = 0; w < 5; w++) {
        const d1 = w * 7 + 1;
        if (d1 > totalDays) break;
        const d2 = Math.min(totalDays, d1 + 6);
        const k1 = toDateKey(new Date(startDt.getFullYear(), startDt.getMonth(), d1));
        const k2 = toDateKey(new Date(startDt.getFullYear(), startDt.getMonth(), d2));
        const sum = periodTrips.filter((t) => t.date >= k1 && t.date <= k2).reduce((s, t) => s + Number(t.distanceKm || 0), 0);
        buckets.push({ label: `${w + 1}주`, val: sum });
      }
    } else {
      titleEl.textContent = '월별 주행거리 (km)';
      const yearStr = range.startKey.slice(0, 4);
      for (let m = 1; m <= 12; m++) {
        const ym = `${yearStr}-${String(m).padStart(2, '0')}`;
        const sum = periodTrips.filter((t) => String(t.date || '').startsWith(ym)).reduce((s, t) => s + Number(t.distanceKm || 0), 0);
        buckets.push({ label: `${m}월`, val: sum });
      }
    }

    const maxVal = Math.max(1, ...buckets.map((b) => b.val));
    chartEl.innerHTML = buckets.map((b) => {
      const pct = b.val > 0 ? Math.max(8, Math.round((b.val / maxVal) * 78)) : 3;
      return `
        <div class="bar-col">
          <span class="bar-val">${b.val > 0 ? b.val.toFixed(1) : ''}</span>
          <div class="bar-fill ${b.val <= 0 ? 'empty' : ''}" style="height:${pct}px;"></div>
          <span class="bar-lbl">${b.label}</span>
        </div>
      `;
    }).join('');
  }

  function renderAll() {
    renderTodayTab();
    renderCalendarTab();
    renderStatsTab();
    updateLiveBannerUI();
    refreshTripDetailModalIfOpen();
  }

  // ==================== Place Alias Editor Modal ====================
  let editingPlaceCtx = null; // { tripId, field: 'origin' | 'destination' }

  function openPlaceEditModal(tripId, field) {
    const trip = store.trips.find((t) => t.id === tripId);
    if (!trip) return;
    // Close detail popup if open so edit modal appears cleanly
    document.getElementById('tripDetailModal')?.classList.add('hidden');
    activeDetailTripId = null;

    editingPlaceCtx = { tripId, field };
    const isOrigin = field === 'origin';
    document.getElementById('placeEditTitle').textContent = isOrigin ? '출발지 장소명 수정' : '도착지 장소명 수정';
    document.getElementById('placeEditOrigAddr').textContent =
      `원래 주소: ${(isOrigin ? trip.originAddress : trip.destinationAddress) || '주소 정보 없음'}`;
    document.getElementById('placeNameInput').value = (isOrigin ? trip.originName : trip.destinationName) || '';
    document.getElementById('placeEditModal').classList.remove('hidden');
    setTimeout(() => document.getElementById('placeNameInput').focus(), 60);
  }

  function savePlaceEdit(clearToOriginal = false) {
    if (!editingPlaceCtx) return;
    const trip = store.trips.find((t) => t.id === editingPlaceCtx.tripId);
    if (!trip) return;
    const isOrigin = editingPlaceCtx.field === 'origin';
    const newName = clearToOriginal ? '' : document.getElementById('placeNameInput').value.trim();

    if (isOrigin) trip.originName = newName;
    else trip.destinationName = newName;

    // Optionally save coordinate alias (150m radius) for automatic future labeling
    const remember = document.getElementById('chkRememberPlaceAlias').checked;
    if (!clearToOriginal && newName && remember && Array.isArray(trip.points) && trip.points.length >= 2) {
      const pt = window.DriveGpsFilter.normalizeCoords([isOrigin ? trip.points[0] : trip.points[trip.points.length - 1]])[0];
      if (pt) {
        settings.placeAliases = (settings.placeAliases || []).filter(
          (a) => window.DriveGpsFilter.haversineMeters(a.lat, a.lng, pt[0], pt[1]) > 150
        );
        settings.placeAliases.push({ name: newName, lat: pt[0], lng: pt[1] });
        saveSettings();
      }
    }

    saveStore();
    document.getElementById('placeEditModal').classList.add('hidden');
    editingPlaceCtx = null;
    renderAll();
    showToast(clearToOriginal ? '원래 주소로 복원했습니다.' : '장소명을 저장했습니다.');
  }

  // ==================== Native & Browser Live Drive Control ====================
  function updateLiveBannerUI() {
    const banner = document.getElementById('liveBanner');
    if (!liveState.active) {
      banner.classList.add('hidden');
      return;
    }
    banner.classList.remove('hidden');
    const title = liveState.source === 'bluetooth' ? '🔵 차량 블루투스 자동 주행 기록 중' : '🚗 주행 기록 중';
    document.getElementById('liveBannerTitle').textContent = title;
    document.getElementById('liveBannerStats').textContent =
      `${Number(liveState.distanceKm || 0).toFixed(2)} km · ${formatClockMMSS(liveState.elapsedSec)} · ${Math.round(liveState.currentSpeedKmh || 0)} km/h`;
  }

  async function toggleManualDrive() {
    const np = nativePlugin();
    if (liveState.active) {
      if (np) {
        try {
          await np.stopManualDrive();
          showToast('주행을 종료하고 저장 중입니다...');
          setTimeout(pullPendingNativeTrips, 900);
        } catch (e) {
          showToast('종료 오류: ' + (e?.message || e));
        }
      } else {
        await stopBrowserFallbackDrive();
      }
      return;
    }

    // Start
    if (np) {
      try {
        await np.startManualDrive();
        liveState.active = true;
        liveState.source = 'manual';
        liveState.startTimeMs = Date.now();
        liveState.elapsedSec = 0;
        liveState.distanceKm = 0;
        updateLiveBannerUI();
        renderTodayTab();
        showToast('백그라운드 GPS 주행 기록을 시작했습니다.');
      } catch (e) {
        showToast('위치 권한이 필요합니다. 설정에서 권한을 허용해 주세요.');
        openSettingsModal();
      }
    } else {
      startBrowserFallbackDrive();
    }
  }

  function startBrowserFallbackDrive() {
    if (!navigator.geolocation) {
      showToast('이 브라우저에서는 GPS를 지원하지 않습니다.');
      return;
    }
    liveState.active = true;
    liveState.source = 'manual';
    liveState.startTimeMs = Date.now();
    liveState.elapsedSec = 0;
    liveState.distanceKm = 0;
    liveState.currentSpeedKmh = 0;
    liveState.maxSpeedKmh = 0;
    liveState.points = [];
    liveState.lastBrowserPt = null;

    liveState.browserTimerId = setInterval(() => {
      liveState.elapsedSec = Math.round((Date.now() - liveState.startTimeMs) / 1000);
      updateLiveBannerUI();
    }, 1000);

    liveState.browserWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const nextPt = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          speed: pos.coords.speed,
          ts: pos.timestamp || Date.now()
        };
        const check = window.DriveGpsFilter.isValidDrivePoint(liveState.lastBrowserPt, nextPt);
        if (!check.valid) return;
        liveState.distanceKm += check.distM / 1000;
        liveState.currentSpeedKmh = check.speedKmh;
        if (check.speedKmh > liveState.maxSpeedKmh) liveState.maxSpeedKmh = check.speedKmh;
        liveState.points.push([nextPt.lat, nextPt.lng, nextPt.ts, Math.round(check.speedKmh * 10) / 10]);
        liveState.lastBrowserPt = nextPt;
        updateLiveBannerUI();
      },
      (err) => console.warn('Geolocation error:', err.message),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 }
    );

    updateLiveBannerUI();
    renderTodayTab();
    showToast('브라우저 GPS 주행 기록을 시작했습니다.');
  }

  async function stopBrowserFallbackDrive() {
    if (liveState.browserWatchId !== null) {
      navigator.geolocation.clearWatch(liveState.browserWatchId);
      liveState.browserWatchId = null;
    }
    clearInterval(liveState.browserTimerId);
    liveState.active = false;

    const endMs = Date.now();
    const durSec = Math.max(1, Math.round((endMs - liveState.startTimeMs) / 1000));
    if (liveState.points.length >= 2) {
      const toLocalIso = (ms) => {
        const d = new Date(ms);
        return `${toDateKey(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      };
      const distKm = Math.round(liveState.distanceKm * 100) / 100;
      const trip = {
        id: `trip-${endMs}-${Math.random().toString(36).slice(2, 6)}`,
        date: toDateKey(liveState.startTimeMs),
        startTime: toLocalIso(liveState.startTimeMs),
        endTime: toLocalIso(endMs),
        durationSec: durSec,
        distanceKm: distKm,
        avgSpeedKmh: Math.round((distKm / (durSec / 3600)) * 10) / 10,
        maxSpeedKmh: Math.round(liveState.maxSpeedKmh * 10) / 10,
        source: 'manual',
        btDeviceName: '',
        originAddress: '',
        destinationAddress: '',
        originName: '',
        destinationName: '',
        points: liveState.points,
        osrmMatched: false
      };
      await ingestTrip(trip);
      showToast(`주행이 저장되었습니다 (${distKm.toFixed(2)} km)`);
    } else {
      showToast('이동 거리가 너무 짧아 저장하지 않았습니다.');
    }
    renderAll();
  }

  async function ingestTrip(trip) {
    if (!trip || !trip.id) return;
    const idx = store.trips.findIndex((t) => t.id === trip.id);
    if (idx >= 0) store.trips[idx] = mergeTripObjects(store.trips[idx], trip);
    else store.trips.unshift(trip);
    saveStore();
    await enrichTripMetadata(store.trips.find((t) => t.id === trip.id) || trip, settings.osrmEnabled);
    todayDateKey = trip.date;
    selectedTodayTripId = trip.id;
    renderAll();
  }

  // ==================== Native Plugin Sync & Listeners ====================
  async function initNativeBridge() {
    const np = nativePlugin();
    if (!np) return;

    try {
      // Sync saved BT config from native
      const bt = await np.getTargetCarBluetooth();
      if (bt?.address) {
        settings.targetBtAddress = bt.address;
        settings.targetBtName = bt.name || bt.address;
        settings.autoBtTracking = bt.autoEnabled !== false;
        saveSettings(true);
      }

      // Listen for live updates & trip finished events from DriveTrackingService
      np.addListener('liveUpdate', (snap) => {
        liveState.active = Boolean(snap.active);
        liveState.elapsedSec = snap.elapsedSec || 0;
        liveState.distanceKm = snap.distanceKm || 0;
        liveState.currentSpeedKmh = snap.currentSpeedKmh || 0;
        liveState.maxSpeedKmh = snap.maxSpeedKmh || 0;
        liveState.source = snap.source || 'manual';
        updateLiveBannerUI();
        const manualBtn = document.getElementById('btnManualDrive');
        if (manualBtn) {
          manualBtn.textContent = liveState.active ? '■ 주행 종료' : '▶ 수동 주행 시작';
          manualBtn.className = liveState.active ? 'btn-danger btn-sm' : 'btn-primary btn-sm';
        }
      });

      np.addListener('tripFinished', async (data) => {
        liveState.active = false;
        updateLiveBannerUI();
        if (data?.trip) {
          await ingestTrip(data.trip);
          await np.acknowledgePendingTrips({ ids: [data.trip.id] });
          showToast(`자동 주행 기록이 저장되었습니다 (${Number(data.trip.distanceKm || 0).toFixed(2)} km)`);
        } else {
          await pullPendingNativeTrips();
        }
      });

      // Check if tracking is currently active
      const status = await np.getTrackingStatus();
      if (status?.active) {
        liveState.active = true;
        liveState.elapsedSec = status.elapsedSec || 0;
        liveState.distanceKm = status.distanceKm || 0;
        liveState.currentSpeedKmh = status.currentSpeedKmh || 0;
        liveState.source = status.source || 'bluetooth';
        updateLiveBannerUI();
      }

      // Pull any trips recorded while the app was closed
      await pullPendingNativeTrips();
    } catch (e) {
      console.warn('[DriveLog] Native init warning:', e);
    }
  }

  async function pullPendingNativeTrips() {
    const np = nativePlugin();
    if (!np) return;
    try {
      const res = await np.getPendingTrips();
      const trips = Array.isArray(res?.trips) ? res.trips : [];
      if (!trips.length) return;
      const ackIds = [];
      for (const trip of trips) {
        await ingestTrip(trip);
        ackIds.push(trip.id);
      }
      await np.acknowledgePendingTrips({ ids: ackIds });
      showToast(`백그라운드 주행기록 ${trips.length}건을 불러왔습니다.`);
    } catch (e) {
      console.warn('[DriveLog] pullPendingNativeTrips failed:', e);
    }
  }

  // ==================== Settings Modal Logic (BT / Permissions / Backup / GPX) ====================
  async function openSettingsModal() {
    document.getElementById('chkAutoBtTracking').checked = settings.autoBtTracking;
    document.getElementById('chkOsrmEnabled').checked = settings.osrmEnabled;
    document.getElementById('settingsSelectedBt').textContent = settings.targetBtAddress
      ? `${settings.targetBtName} (${settings.targetBtAddress})`
      : '미지정';
    document.getElementById('btDeviceList').classList.add('hidden');
    document.getElementById('btnLoadPairedBt').textContent = '페어링 목록';
    applyTheme();
    applyFontScale();
    document.getElementById('settingsModal').classList.remove('hidden');
    await refreshPermissionsUI();
  }

  async function refreshPermissionsUI() {
    const np = nativePlugin();
    const setBadge = (id, ok, webText = '안드로이드 앱 전용') => {
      const el = document.getElementById(id);
      if (!el) return;
      if (!np) {
        el.textContent = webText;
        el.className = 'perm-badge need';
        return;
      }
      el.textContent = ok ? '허용됨' : '설정 필요';
      el.className = `perm-badge ${ok ? 'ok' : 'need'}`;
    };

    if (!np) {
      setBadge('permFine', false);
      setBadge('permBg', false);
      setBadge('permBt', false);
      setBadge('permNotif', false);
      setBadge('permBattery', false);
      return;
    }

    try {
      const st = await np.checkPermissionsStatus();
      setBadge('permFine', st.fineLocation);
      setBadge('permBg', st.backgroundLocation);
      setBadge('permBt', st.bluetoothConnect);
      setBadge('permNotif', st.postNotifications);
      setBadge('permBattery', st.batteryOptimizationIgnored);
    } catch {}
  }

  async function loadPairedBluetoothList(forceRefresh = false) {
    const listEl = document.getElementById('btDeviceList');
    const toggleBtn = document.getElementById('btnLoadPairedBt');

    // Toggle closed if already open
    if (!forceRefresh && !listEl.classList.contains('hidden')) {
      listEl.classList.add('hidden');
      if (toggleBtn) toggleBtn.textContent = '페어링 목록';
      return;
    }

    const np = nativePlugin();
    if (!np) {
      showToast('페어링된 블루투스 목록은 안드로이드 APK 앱에서 조회할 수 있습니다.');
      return;
    }
    try {
      const res = await np.getPairedBluetoothDevices();
      const devices = Array.isArray(res?.devices) ? res.devices : [];
      listEl.classList.remove('hidden');
      if (toggleBtn) toggleBtn.textContent = '목록 닫기';
      if (!devices.length) {
        listEl.innerHTML = '<div class="hint-text">페어링된 블루투스 기기가 없습니다. 휴대폰 설정에서 먼저 차량을 페어링해 주세요.</div>';
        return;
      }
      listEl.innerHTML = devices.map((d) => `
        <button type="button" class="bt-device-item ${d.address === settings.targetBtAddress ? 'selected' : ''}"
                data-bt-addr="${escapeHtml(d.address)}" data-bt-name="${escapeHtml(d.name)}">
          <div>
            <div class="bt-device-name">${escapeHtml(d.name)}</div>
            <div class="bt-device-mac">${escapeHtml(d.address)}</div>
          </div>
          <span style="font-size:12px;font-weight:700;color:var(--blue);white-space:nowrap;">
            ${d.address === settings.targetBtAddress ? '선택됨' : '지정'}
          </span>
        </button>
      `).join('');

      listEl.querySelectorAll('.bt-device-item').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const address = btn.dataset.btAddr;
          const name = btn.dataset.btName;
          await np.setTargetCarBluetooth({ address, name });
          settings.targetBtAddress = address;
          settings.targetBtName = name;
          saveSettings();
          document.getElementById('settingsSelectedBt').textContent = `${name} (${address})`;
          loadPairedBluetoothList(true);
          renderTodayTab();
          showToast(`'${name}'을(를) 내 차량 블루투스로 지정했습니다.`);
        });
      });
    } catch (e) {
      showToast('먼저 [1. 기본 권한]으로 근처 기기(블루투스) 권한을 허용해 주세요.');
    }
  }

  // JSON Backup Export & Import
  function exportBackupJson() {
    const payload = {
      app: 'drivelog',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      trips: store.trips
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `drivelog-backup-${toDateKey(new Date())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`주행기록 ${store.trips.length}건을 JSON으로 내보냈습니다.`);
  }

  function importBackupJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const importedTrips = Array.isArray(parsed.trips) ? parsed.trips : [];
        const existingMap = new Map(store.trips.map((t) => [t.id, t]));
        importedTrips.forEach((t) => {
          if (t && t.id) existingMap.set(t.id, t);
        });
        store.trips = sortTripsDesc(Array.from(existingMap.values()));
        if (parsed.settings && typeof parsed.settings === 'object') {
          settings = Object.assign(settings, parsed.settings);
          saveSettings();
          applyTheme();
        }
        saveStore();
        renderAll();
        showToast(`JSON 복원 완료 (${importedTrips.length}건 병합)`);
      } catch (e) {
        showToast('JSON 파일 형식이 올바르지 않습니다.');
      }
    };
    reader.readAsText(file);
  }

  function importGpxFile(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const trip = window.DriveGpsFilter.parseGpxText(String(reader.result || ''), file.name);
        await ingestTrip(trip);
        document.getElementById('settingsModal').classList.add('hidden');
        showToast(`GPX 주행기록 가져오기 완료 (${trip.distanceKm.toFixed(2)} km)`);
      } catch (e) {
        showToast('GPX 오류: ' + (e?.message || e));
      }
    };
    reader.readAsText(file);
  }

  // Demo sample data generator (Seoul Gangnam -> Pangyo / Yeouido / Olympic Park)
  async function loadDemoSampleTrips() {
    const today = new Date();
    const d0 = toDateKey(today);
    const d1 = toDateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1));
    const d2 = toDateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 2));

    const commuteRoute = [
      [37.4979, 127.0276], [37.4952, 127.0315], [37.4910, 127.0355],
      [37.4848, 127.0398], [37.4765, 127.0432], [37.4650, 127.0465],
      [37.4512, 127.0548], [37.4368, 127.0680], [37.4215, 127.0842],
      [37.4085, 127.0985], [37.3948, 127.1112]
    ];
    const cafeRoute = [
      [37.4979, 127.0276], [37.5025, 127.0250], [37.5082, 127.0218],
      [37.5145, 127.0195], [37.5210, 127.0235], [37.5262, 127.0285]
    ];

    const samples = [
      {
        id: 'demo-trip-1',
        date: d0,
        startTime: `${d0}T08:15:00`,
        endTime: `${d0}T08:48:00`,
        durationSec: 1980,
        distanceKm: 15.8,
        avgSpeedKmh: 28.7,
        maxSpeedKmh: 84.2,
        source: 'bluetooth',
        btDeviceName: '내 차량 (Genesis)',
        originAddress: '서울특별시 강남구 테헤란로 152',
        destinationAddress: '경기도 성남시 분당구 판교역로 235',
        originName: '집',
        destinationName: '회사',
        points: commuteRoute,
        osrmMatched: false
      },
      {
        id: 'demo-trip-2',
        date: d0,
        startTime: `${d0}T18:20:00`,
        endTime: `${d0}T18:59:00`,
        durationSec: 2340,
        distanceKm: 16.1,
        avgSpeedKmh: 24.8,
        maxSpeedKmh: 78.5,
        source: 'bluetooth',
        btDeviceName: '내 차량 (Genesis)',
        originAddress: '경기도 성남시 분당구 판교역로 235',
        destinationAddress: '서울특별시 강남구 테헤란로 152',
        originName: '회사',
        destinationName: '집',
        points: commuteRoute.slice().reverse(),
        osrmMatched: false
      },
      {
        id: 'demo-trip-3',
        date: d0,
        startTime: `${d0}T20:10:00`,
        endTime: `${d0}T20:26:00`,
        durationSec: 960,
        distanceKm: 4.3,
        avgSpeedKmh: 16.1,
        maxSpeedKmh: 52.0,
        source: 'bluetooth',
        btDeviceName: '내 차량 (Genesis)',
        originAddress: '서울특별시 강남구 테헤란로 152',
        destinationAddress: '서울특별시 강남구 압구정로 165',
        originName: '집',
        destinationName: '단골 카페',
        points: cafeRoute,
        osrmMatched: false
      },
      {
        id: 'demo-trip-4',
        date: d1,
        startTime: `${d1}T08:22:00`,
        endTime: `${d1}T08:53:00`,
        durationSec: 1860,
        distanceKm: 15.6,
        avgSpeedKmh: 30.2,
        maxSpeedKmh: 88.0,
        source: 'bluetooth',
        btDeviceName: '내 차량 (Genesis)',
        originAddress: '서울특별시 강남구 테헤란로 152',
        destinationAddress: '경기도 성남시 분당구 판교역로 235',
        originName: '집',
        destinationName: '회사',
        points: commuteRoute,
        osrmMatched: false
      },
      {
        id: 'demo-trip-5',
        date: d2,
        startTime: `${d2}T18:30:00`,
        endTime: `${d2}T19:05:00`,
        durationSec: 2100,
        distanceKm: 15.9,
        avgSpeedKmh: 27.3,
        maxSpeedKmh: 81.4,
        source: 'bluetooth',
        btDeviceName: '내 차량 (Genesis)',
        originAddress: '경기도 성남시 분당구 판교역로 235',
        destinationAddress: '서울특별시 강남구 테헤란로 152',
        originName: '회사',
        destinationName: '집',
        points: commuteRoute.slice().reverse(),
        osrmMatched: false
      }
    ];

    const map = new Map(store.trips.map((t) => [t.id, t]));
    samples.forEach((s) => map.set(s.id, s));
    store.trips = sortTripsDesc(Array.from(map.values()));
    todayDateKey = d0;
    selectedTodayTripId = 'demo-trip-3';
    saveStore();
    document.getElementById('settingsModal').classList.add('hidden');
    renderAll();
    showToast('샘플 주행기록 5건을 불러왔습니다. 통계 탭에서 누적 중첩 지도를 확인해보세요!');
  }

  // ==================== Firebase Real-Time Sync (harutodo-bf5c7) ====================
  let fbApp = null;
  let fbAuth = null;
  let fbDb = null;
  let fbUser = null;
  let fbReady = false;
  let fbApplyingRemote = false;
  let fbSaving = false;
  let fbSyncTimer = null;
  let fbUnsubs = [];
  let fbSyncedTrips = new Map();
  let fbSyncedMetaJson = '';
  let fbPendingDeleted = new Set(loadJSON(FB_DELETED_KEY, []));

  function saveFbPendingDeleted() {
    try { localStorage.setItem(FB_DELETED_KEY, JSON.stringify(Array.from(fbPendingDeleted))); } catch {}
  }

  function fbDocId(id) {
    return String(id || '').replace(/[\/.#$\[\]]/g, '_');
  }

  function updateFirebaseUI(statusText = '') {
    const dot = document.getElementById('fbStatusDot');
    const sub = document.getElementById('syncStatusText');
    const authForm = document.getElementById('fbAuthForm');
    const loggedIn = document.getElementById('fbLoggedInView');
    const emailEl = document.getElementById('fbUserEmailText');
    const detailEl = document.getElementById('fbSyncDetailText');

    const connected = Boolean(fbUser);
    if (dot) dot.className = `fb-dot ${connected ? 'online' : ''}`;
    if (sub) sub.textContent = statusText || (connected ? `클라우드 동기화됨 · ${fbUser.email}` : '로컬 저장 모드 (클라우드 미연결)');
    if (authForm && loggedIn) {
      authForm.classList.toggle('hidden', connected);
      loggedIn.classList.toggle('hidden', !connected);
    }
    if (emailEl && connected) emailEl.textContent = fbUser.email || fbUser.uid;
    if (detailEl && connected && statusText) detailEl.textContent = statusText;
  }

  function scheduleFirebaseSync() {
    if (fbApplyingRemote || !fbReady || !fbUser) return;
    clearTimeout(fbSyncTimer);
    fbSyncTimer = setTimeout(() => {
      fbSyncTimer = null;
      pushDiffToFirebase();
    }, 700);
  }

  async function pushDiffToFirebase() {
    if (!fbReady || !fbUser || fbSaving || !navigator.onLine) return;
    fbSaving = true;
    updateFirebaseUI('클라우드 저장 중...');
    try {
      const uRef = fbDb.collection('haru_users').doc(fbUser.uid);
      const tripsCol = uRef.collection('drivelog_trips');
      const metaRef = uRef.collection('drivelog_meta').doc('state');
      const nowIso = new Date().toISOString();
      const ops = [];

      store.trips.forEach((trip) => {
        if (String(trip.id).startsWith('demo-')) return;
        const payload = JSON.stringify(trip);
        if (fbSyncedTrips.get(trip.id) !== payload) {
          ops.push({ type: 'set', ref: tripsCol.doc(fbDocId(trip.id)), data: { payload, updatedAt: nowIso } });
          fbSyncedTrips.set(trip.id, payload);
        }
      });

      fbPendingDeleted.forEach((id) => {
        ops.push({ type: 'delete', ref: tripsCol.doc(fbDocId(id)) });
        fbSyncedTrips.delete(id);
      });

      const metaObj = {
        themeMode: settings.themeMode,
        fontScale: settings.fontScale,
        autoBtTracking: settings.autoBtTracking,
        targetBtAddress: settings.targetBtAddress,
        targetBtName: settings.targetBtName,
        osrmEnabled: settings.osrmEnabled,
        placeAliases: settings.placeAliases || []
      };
      const metaJson = JSON.stringify(metaObj);
      if (metaJson !== fbSyncedMetaJson) {
        ops.push({ type: 'set', ref: metaRef, data: { payload: metaJson, updatedAt: nowIso } });
        fbSyncedMetaJson = metaJson;
      }

      if (ops.length) {
        for (let i = 0; i < ops.length; i += 400) {
          const batch = fbDb.batch();
          ops.slice(i, i + 400).forEach((op) => {
            if (op.type === 'delete') batch.delete(op.ref);
            else batch.set(op.ref, op.data);
          });
          await batch.commit();
        }
      }
      fbPendingDeleted.clear();
      saveFbPendingDeleted();
      localStorage.removeItem(FB_PENDING_KEY);
      updateFirebaseUI(`실시간 동기화됨 · ${fbUser.email}`);
    } catch (e) {
      console.error('[DriveLog] Firebase push failed:', e);
      localStorage.setItem(FB_PENDING_KEY, '1');
      updateFirebaseUI('동기화 재시도 대기 중');
    } finally {
      fbSaving = false;
    }
  }

  function startFirebaseRealtimeListeners() {
    fbUnsubs.forEach((fn) => { try { fn(); } catch {} });
    fbUnsubs = [];
    if (!fbDb || !fbUser) return;

    const uRef = fbDb.collection('haru_users').doc(fbUser.uid);

    // 1. Dedicated drivelog_trips collection listener
    const unsubTrips = uRef.collection('drivelog_trips').onSnapshot((snap) => {
      fbApplyingRemote = true;
      try {
        let changed = false;
        const localMap = new Map(store.trips.map((t) => [t.id, t]));
        snap.docChanges().forEach((chg) => {
          const data = chg.doc.data();
          if (chg.type === 'removed') {
            for (const [id] of localMap) {
              if (fbDocId(id) === chg.doc.id) {
                localMap.delete(id);
                fbSyncedTrips.delete(id);
                changed = true;
              }
            }
          } else if (data?.payload) {
            try {
              const remoteTrip = JSON.parse(data.payload);
              if (remoteTrip?.id && !fbPendingDeleted.has(remoteTrip.id)) {
                const existing = localMap.get(remoteTrip.id);
                localMap.set(remoteTrip.id, mergeTripObjects(existing, remoteTrip));
                fbSyncedTrips.set(remoteTrip.id, data.payload);
                changed = true;
              }
            } catch {}
          }
        });
        if (changed) {
          store.trips = sortTripsDesc(Array.from(localMap.values()));
          saveStore(true);
          renderAll();
          enrichMissingTripAddresses();
        }
      } finally {
        fbApplyingRemote = false;
      }
      // Push any local-only trips up after initial snapshot
      pushDiffToFirebase();
    });

    // 2. Dedicated drivelog_meta listener
    const unsubMeta = uRef.collection('drivelog_meta').doc('state').onSnapshot((doc) => {
      if (!doc.exists) return;
      const payload = doc.data()?.payload;
      if (!payload || payload === fbSyncedMetaJson) return;
      fbApplyingRemote = true;
      try {
        const obj = JSON.parse(payload);
        settings = Object.assign(settings, obj);
        fbSyncedMetaJson = payload;
        saveSettings(true);
        applyTheme();
        applyFontScale();
      } catch {} finally {
        fbApplyingRemote = false;
      }
    });

    fbUnsubs.push(unsubTrips, unsubMeta);
  }

  async function syncFirebaseCredentialsToNative(user) {
    const np = nativePlugin();
    if (!np) return;
    try {
      if (!user) {
        await np.syncFirebaseCredentials({ uid: '', refreshToken: '', apiKey: '', projectId: '' });
        return;
      }
      await np.syncFirebaseCredentials({
        uid: user.uid,
        refreshToken: user.refreshToken || '',
        apiKey: FIREBASE_CONFIG.apiKey,
        projectId: FIREBASE_CONFIG.projectId
      });
    } catch (e) {
      console.warn('[DriveLog] Failed to sync Firebase credentials to native:', e);
    }
  }

  function initFirebase() {
    if (!window.firebase) return;
    try {
      fbApp = window.firebase.apps.length ? window.firebase.app() : window.firebase.initializeApp(FIREBASE_CONFIG);
      fbAuth = window.firebase.auth();
      fbDb = window.firebase.firestore();
      fbReady = true;

      fbAuth.onAuthStateChanged((user) => {
        fbUser = user || null;
        syncFirebaseCredentialsToNative(fbUser);
        if (fbUser) {
          updateFirebaseUI(`실시간 동기화됨 · ${fbUser.email}`);
          startFirebaseRealtimeListeners();
        } else {
          fbUnsubs.forEach((fn) => { try { fn(); } catch {} });
          fbUnsubs = [];
          updateFirebaseUI('로컬 저장 모드 (로그인하여 동기화)');
        }
      });
    } catch (e) {
      console.warn('[DriveLog] Firebase init failed:', e);
    }
  }

  // ==================== Navigation & Gesture Helpers ====================
  function stepTodayDay(delta) {
    if (delta > 0 && !canGoNextToday()) return;
    const dt = parseDateKey(todayDateKey);
    dt.setDate(dt.getDate() + delta);
    const nextKey = toDateKey(dt);
    const nowKey = toDateKey(new Date());
    todayDateKey = nextKey > nowKey ? nowKey : nextKey;
    selectedTodayTripId = null;
    renderTodayTab();
  }

  function getTargetDateForMonth(targetYear, targetMonth, refDateKey = calSelectedDate) {
    const refDay = parseDateKey(refDateKey).getDate();
    const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
    let day = Math.min(refDay, maxDay);
    const now = new Date();
    if (targetYear === now.getFullYear() && targetMonth === now.getMonth()) {
      day = Math.min(day, now.getDate());
    }
    return toDateKey(new Date(targetYear, targetMonth, day));
  }

  function stepCalendarMonth(delta) {
    if (delta > 0 && !canGoNextCalMonth()) return;
    calMonth += delta;
    if (calMonth < 0) { calMonth = 11; calYear--; }
    if (calMonth > 11) { calMonth = 0; calYear++; }
    calSelectedDate = getTargetDateForMonth(calYear, calMonth, calSelectedDate);
    const dayTrips = sortTripsDesc(store.trips.filter((t) => t.date === calSelectedDate));
    selectedCalTripId = dayTrips[0]?.id || null;
    renderCalendarTab();
  }

  function stepStatPeriod(delta) {
    if (delta > 0 && !canGoNextStat()) return;
    statOffset = Math.min(0, statOffset + delta);
    renderStatsTab();
  }

  function resetCurrentTabToToday(tab) {
    const now = new Date();
    const nowKey = toDateKey(now);
    const mainEl = document.getElementById('appMain');
    if (mainEl) mainEl.scrollTo({ top: 0, behavior: 'smooth' });

    if (tab === 'today') {
      todayDateKey = nowKey;
      selectedTodayTripId = null;
      renderTodayTab();
      showToast('오늘 날짜로 이동했습니다.');
    } else if (tab === 'calendar') {
      calYear = now.getFullYear();
      calMonth = now.getMonth();
      calSelectedDate = nowKey;
      const dayTrips = sortTripsDesc(store.trips.filter((t) => t.date === nowKey));
      selectedCalTripId = dayTrips[0]?.id || null;
      renderCalendarTab();
      showToast('오늘 날짜로 이동했습니다.');
    } else if (tab === 'stats') {
      statOffset = 0;
      renderStatsTab();
      showToast('현재 기간(오늘)으로 이동했습니다.');
    }
  }

  // ==================== Connected 3-Pane Swipe Engine & Peek Builders ====================
  function buildTodayPeekHtml(deltaDays) {
    const dt = parseDateKey(todayDateKey);
    dt.setDate(dt.getDate() + deltaDays);
    const key = toDateKey(dt);
    const dayTrips = sortTripsDesc(store.trips.filter((t) => t.date === key));
    if (!dayTrips.length) {
      return `
        <div class="card empty-state">
          <div class="empty-state-icon">🚗</div>
          <div class="empty-state-title">${formatKoreanDate(key)}</div>
          <div class="empty-state-desc">이 날짜의 주행기록이 없습니다</div>
        </div>
      `;
    }
    return `<div class="trip-list">${dayTrips.slice(0, 3).map((t, i) => buildTripCardHtml(t, i === 0, 'peek')).join('')}</div>`;
  }

  function buildCalendarPeekHtml(deltaMonths) {
    let y = calYear;
    let m = calMonth + deltaMonths;
    if (m < 0) { m = 11; y--; }
    if (m > 11) { m = 0; y++; }

    if (calViewMode === 'list') {
      const ymPrefix = `${y}-${String(m + 1).padStart(2, '0')}`;
      const monthSorted = sortTripsDesc(store.trips.filter((t) => String(t.date || '').startsWith(ymPrefix)));
      if (!monthSorted.length) {
        return `
          <div class="card empty-state">
            <div class="empty-state-icon">📋</div>
            <div class="empty-state-title">${y}년 ${m + 1}월 주행기록이 없습니다</div>
          </div>
        `;
      }
      const groups = new Map();
      monthSorted.slice(0, 5).forEach((t) => {
        if (!groups.has(t.date)) groups.set(t.date, []);
        groups.get(t.date).push(t);
      });
      let html = '';
      groups.forEach((trips, dk) => {
        const sumKm = trips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
        html += `
          <div class="agenda-group">
            <div class="agenda-date-header">
              <span>${formatKoreanDate(dk)}</span>
              <span class="agenda-date-total">${trips.length}회 · ${sumKm.toFixed(1)} km</span>
            </div>
            <div class="agenda-compact-list">${trips.map((t) => buildCompactAgendaItemHtml(t)).join('')}</div>
          </div>
        `;
      });
      return html;
    }

    // Calendar grid peek
    const byDate = {};
    store.trips.forEach((t) => {
      if (!byDate[t.date]) byDate[t.date] = { count: 0, km: 0 };
      byDate[t.date].count++;
      byDate[t.date].km += Number(t.distanceKm || 0);
    });
    const firstDay = new Date(y, m, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const prevMonthDays = new Date(y, m, 0).getDate();
    const todayStr = toDateKey(new Date());
    const cells = [];
    for (let i = startWeekday - 1; i >= 0; i--) {
      const d = prevMonthDays - i;
      cells.push({ dateKey: toDateKey(new Date(y, m - 1, d)), dayNum: d, other: true });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ dateKey: toDateKey(new Date(y, m, d)), dayNum: d, other: false });
    }
    const rem = (7 - (cells.length % 7)) % 7;
    for (let d = 1; d <= rem; d++) {
      cells.push({ dateKey: toDateKey(new Date(y, m + 1, d)), dayNum: d, other: true });
    }
    const peekSelectedDate = getTargetDateForMonth(y, m, calSelectedDate);
    const gridHtml = cells.map((c) => {
      const info = byDate[c.dateKey];
      const isFuture = c.dateKey > todayStr;
      const cls = [
        'cal-cell',
        c.other ? 'other-month' : '',
        isFuture ? 'future-day' : '',
        c.dateKey === todayStr ? 'today' : '',
        info ? 'has-drive' : '',
        c.dateKey === peekSelectedDate ? 'selected' : ''
      ].filter(Boolean).join(' ');
      const kmText = info ? formatCalKm(info.km) : '';
      const dotsHtml = info
        ? `<div class="cal-dots">${'<span class="cal-dot"></span>'.repeat(Math.min(3, info.count))}</div><div class="cal-km-mini">${kmText}</div>`
        : '<div class="cal-dots"></div><div class="cal-km-placeholder"></div>';
      const dayColorCls = getCalDayColorClass(c.dateKey);
      return `<div class="${cls}"><span class="cal-day-num ${dayColorCls}">${c.dayNum}</span>${dotsHtml}</div>`;
    }).join('');

    const peekDayTrips = sortTripsDesc(store.trips.filter((t) => t.date === peekSelectedDate));
    const peekTotalKm = peekDayTrips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
    const peekSummary = peekDayTrips.length ? `${peekDayTrips.length}회 · 총 ${peekTotalKm.toFixed(1)} km` : '기록 없음';
    const peekTripsHtml = peekDayTrips.length
      ? peekDayTrips.slice(0, 2).map((t, i) => buildTripCardHtml(t, i === 0, 'peek')).join('')
      : `<div class="card empty-state" style="padding:18px;"><div class="empty-state-desc">선택한 날짜에 주행기록이 없습니다.</div></div>`;

    return `
      <div class="card">
        <div class="cal-weekdays"><span>일</span><span>월</span><span>화</span><span>수</span><span>목</span><span>금</span><span>토</span></div>
        <div class="cal-grid">${gridHtml}</div>
      </div>
      <div class="section-heading" style="margin-top:4px;margin-bottom:8px;">
        <span style="font-size:14px;font-weight:800;">${formatKoreanDate(peekSelectedDate)}</span>
        <span style="font-size:12px;color:var(--muted);">${peekSummary}</span>
      </div>
      <div class="trip-list">${peekTripsHtml}</div>
    `;
  }

  function buildStatsPeekHtml(deltaOffset) {
    const range = getStatPeriodRange(statOffset + deltaOffset);
    const periodTrips = store.trips.filter((t) => t.date >= range.startKey && t.date <= range.endKey);
    const totalKm = periodTrips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
    const totalSec = periodTrips.reduce((s, t) => s + Number(t.durationSec || 0), 0);
    const maxSpeed = periodTrips.reduce((m, t) => Math.max(m, Number(t.maxSpeedKmh || 0)), 0);
    const avgSpeed = totalSec > 0 ? totalKm / (totalSec / 3600) : 0;
    return `
      <div class="stat-summary-grid">
        <div class="stat-card wide">
          <div>
            <div class="stat-label">총 주행거리 (${escapeHtml(range.label)})</div>
            <div class="stat-value">${totalKm.toFixed(1)}<span class="stat-sub-unit">km</span></div>
          </div>
          <div style="text-align:right;">
            <div class="stat-label">총 주행횟수</div>
            <div class="stat-value" style="color:var(--blue);">${periodTrips.length}<span class="stat-sub-unit">회</span></div>
          </div>
        </div>
        <div class="stat-card">
          <div class="stat-label">총 운행시간</div>
          <div class="stat-value">${formatDurationKo(totalSec)}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">평균 / 최고속도</div>
          <div class="stat-value" style="font-size:17px;">
            ${avgSpeed.toFixed(1)}<span class="stat-sub-unit">km/h</span>
            <span style="color:var(--muted);font-weight:400;"> / </span>
            <span style="color:var(--red);">${maxSpeed.toFixed(0)}</span>
          </div>
        </div>
      </div>
    `;
  }

  function attachConnectedSwipe(viewportId, trackId, prevId, nextId, { getPrevHtml, getNextHtml, onNext, onPrev, canPrev = () => true, canNext = () => true }) {
    const viewport = document.getElementById(viewportId);
    const track = document.getElementById(trackId);
    const prevPane = document.getElementById(prevId);
    const nextPane = document.getElementById(nextId);
    if (!viewport || !track || !prevPane || !nextPane) return null;

    let startX = 0;
    let startY = 0;
    let startTs = 0;
    let lastDx = 0;
    let lock = null; // 'h' | 'v' | null
    let animating = false;
    let populated = false;

    const resetImmediate = () => {
      track.style.transition = 'none';
      track.style.transform = '';
      prevPane.innerHTML = '';
      nextPane.innerHTML = '';
      populated = false;
      animating = false;
    };

    const animateTo = (dir) => {
      if (animating) return;
      if (dir === 'next' && !canNext()) return;
      if (dir === 'prev' && !canPrev()) return;
      animating = true;
      const w = (viewport.clientWidth || 360) + 16;
      if (!populated) {
        if (dir === 'next') nextPane.innerHTML = getNextHtml();
        else prevPane.innerHTML = getPrevHtml();
        populated = true;
      }
      const targetX = dir === 'next' ? -w : w;
      track.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      track.style.transform = `translate3d(${targetX}px, 0, 0)`;

      setTimeout(() => {
        if (dir === 'next') onNext();
        else onPrev();
        resetImmediate();
      }, 225);
    };

    viewport.addEventListener('touchstart', (e) => {
      if (animating || e.touches.length !== 1) return;
      if (e.target.closest('.map-canvas, .leaflet-container, input, textarea, select')) {
        lock = 'v';
        return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTs = Date.now();
      lastDx = 0;
      lock = null;
      populated = false;
      track.style.transition = 'none';
    }, { passive: true });

    viewport.addEventListener('touchmove', (e) => {
      if (animating || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (lock === null) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        lock = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'h' : 'v';
        if (lock === 'h' && !populated) {
          if (canPrev()) prevPane.innerHTML = getPrevHtml();
          if (canNext()) nextPane.innerHTML = getNextHtml();
          populated = true;
        }
      }
      if (lock !== 'h') return;

      const allowed = dx < 0 ? canNext() : canPrev();
      const visualDx = allowed ? dx : dx * 0.22; // gentle rubber-band at today/current boundary
      lastDx = dx;
      track.style.transform = `translate3d(${visualDx.toFixed(1)}px, 0, 0)`;
    }, { passive: true });

    const finish = () => {
      if (animating || lock !== 'h') {
        lock = null;
        return;
      }
      lock = null;
      const dx = lastDx;
      const dt = Math.max(1, Date.now() - startTs);
      const velocity = Math.abs(dx) / dt;
      const w = viewport.clientWidth || 360;
      const passed = Math.abs(dx) >= Math.min(62, w * 0.18) || (velocity > 0.38 && Math.abs(dx) >= 24);
      const goingNext = dx < 0;
      const allowed = goingNext ? canNext() : canPrev();

      if (!passed || !allowed) {
        animating = true;
        track.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
        track.style.transform = 'translate3d(0, 0, 0)';
        setTimeout(resetImmediate, 225);
        return;
      }

      animateTo(goingNext ? 'next' : 'prev');
    };

    viewport.addEventListener('touchend', finish, { passive: true });
    viewport.addEventListener('touchcancel', () => {
      lock = null;
      resetImmediate();
    }, { passive: true });

    return { animateTo };
  }

  let todaySwipeCtrl = null;
  let calSwipeCtrl = null;
  let statSwipeCtrl = null;

  const fullscreenPlaceholders = new Map();

  function toggleMapFullscreen(cardId, slot, btn) {
    const card = document.getElementById(cardId);
    if (!card) return;
    const entering = !card.classList.contains('fullscreen');

    if (entering) {
      // Portal card directly to document.body so ancestor transforms (.swipe-track) never trap position:fixed!
      const placeholder = document.createComment(`placeholder-${cardId}`);
      card.parentNode?.insertBefore(placeholder, card);
      fullscreenPlaceholders.set(cardId, placeholder);
      document.body.appendChild(card);
      card.classList.add('fullscreen');
      if (btn) btn.textContent = '✕ 축소';
    } else {
      card.classList.remove('fullscreen');
      const placeholder = fullscreenPlaceholders.get(cardId);
      if (placeholder && placeholder.parentNode) {
        placeholder.parentNode.insertBefore(card, placeholder);
        placeholder.remove();
      }
      fullscreenPlaceholders.delete(cardId);
      if (btn) btn.textContent = '⛶ 확대';
    }

    relayoutMapSlot(slot);
    setTimeout(() => {
      relayoutMapSlot(slot);
      fitMapSlot(slot);
    }, 180);
  }

  // ==================== Event Wiring ====================
  function bindEvents() {
    // Bottom 3-tab navigation (re-tapping active tab resets to Today!)
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetTab = btn.dataset.tab;
        if (targetTab === activeTab) {
          resetCurrentTabToToday(targetTab);
          return;
        }
        activeTab = targetTab;
        document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
        document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === `tab-${activeTab}`));
        if (activeTab === 'today') { renderTodayTab(); relayoutMapSlot('today'); }
        if (activeTab === 'calendar') { renderCalendarTab(); relayoutMapSlot('calendar'); }
        if (activeTab === 'stats') { renderStatsTab(); relayoutMapSlot('stats'); }
      });
    });

    // Connected 3-pane horizontal swipe navigation (date/title header stays fixed, future blocked!)
    todaySwipeCtrl = attachConnectedSwipe('todaySwipeViewport', 'todaySwipeTrack', 'todaySwipePrev', 'todaySwipeNext', {
      getPrevHtml: () => buildTodayPeekHtml(-1),
      getNextHtml: () => buildTodayPeekHtml(1),
      onPrev: () => stepTodayDay(-1),
      onNext: () => stepTodayDay(1),
      canNext: () => canGoNextToday()
    });
    calSwipeCtrl = attachConnectedSwipe('calSwipeViewport', 'calSwipeTrack', 'calSwipePrev', 'calSwipeNext', {
      getPrevHtml: () => buildCalendarPeekHtml(-1),
      getNextHtml: () => buildCalendarPeekHtml(1),
      onPrev: () => stepCalendarMonth(-1),
      onNext: () => stepCalendarMonth(1),
      canPrev: () => calViewMode === 'calendar',
      canNext: () => calViewMode === 'calendar' && canGoNextCalMonth()
    });
    statSwipeCtrl = attachConnectedSwipe('statSwipeViewport', 'statSwipeTrack', 'statSwipePrev', 'statSwipeNext', {
      getPrevHtml: () => buildStatsPeekHtml(-1),
      getNextHtml: () => buildStatsPeekHtml(1),
      onPrev: () => stepStatPeriod(-1),
      onNext: () => stepStatPeriod(1),
      canNext: () => canGoNextStat()
    });

    // Map fullscreen expand / collapse buttons
    document.querySelectorAll('.map-expand-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleMapFullscreen(btn.dataset.cardId, btn.dataset.expandMap, btn);
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.map-card.fullscreen').forEach((card) => {
          const btn = card.querySelector('.map-expand-btn');
          if (btn) toggleMapFullscreen(card.id, btn.dataset.expandMap, btn);
        });
      }
    });

    // Header actions
    document.getElementById('btnSearch').addEventListener('click', openSearchModal);
    document.getElementById('searchKeywordInput').addEventListener('input', renderSearchResults);
    document.getElementById('searchDateInput').addEventListener('change', renderSearchResults);
    document.getElementById('btnClearSearch').addEventListener('click', () => {
      document.getElementById('searchKeywordInput').value = '';
      document.getElementById('searchDateInput').value = '';
      renderSearchResults();
    });
    document.getElementById('memoEditForm').addEventListener('submit', (e) => {
      e.preventDefault();
      saveMemoEdit(false);
    });
    document.getElementById('btnClearMemo').addEventListener('click', () => saveMemoEdit(true));

    document.getElementById('waypointAddForm').addEventListener('submit', (e) => {
      e.preventDefault();
      addWaypointFromInput();
    });
    document.querySelectorAll('.wp-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.getElementById('waypointInput').value = chip.dataset.wp;
        document.getElementById('waypointInput').focus();
      });
    });

    document.getElementById('btnThemeToggle').addEventListener('click', () => {
      const order = ['system', 'light', 'dark'];
      const next = order[(order.indexOf(settings.themeMode) + 1) % order.length];
      settings.themeMode = next;
      saveSettings();
      applyTheme();
      const labels = { system: '시스템 자동 테마', light: '라이트 테마', dark: '다크 테마' };
      showToast(labels[next]);
    });
    document.getElementById('btnSettings').addEventListener('click', openSettingsModal);
    document.getElementById('btnBtStatusPill').addEventListener('click', openSettingsModal);
    document.getElementById('btnFirebaseAccount').addEventListener('click', () => {
      document.getElementById('fbAuthError').textContent = '';
      document.getElementById('fbAccountModal').classList.remove('hidden');
    });

    // Modal close buttons & backdrop click
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => document.getElementById(btn.dataset.close)?.classList.add('hidden'));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.add('hidden');
      });
    });

    // Today date navigation & manual drive
    document.getElementById('btnTodayPrev').addEventListener('click', () => {
      if (todaySwipeCtrl) todaySwipeCtrl.animateTo('prev');
      else stepTodayDay(-1);
    });
    document.getElementById('btnTodayNext').addEventListener('click', () => {
      if (todaySwipeCtrl) todaySwipeCtrl.animateTo('next');
      else stepTodayDay(1);
    });
    document.getElementById('btnTodayBackToNow').addEventListener('click', () => {
      todayDateKey = toDateKey(new Date());
      selectedTodayTripId = null;
      renderTodayTab();
    });
    document.getElementById('btnManualDrive').addEventListener('click', toggleManualDrive);
    document.getElementById('btnStopLiveBanner').addEventListener('click', toggleManualDrive);
    document.getElementById('btnCloseTripMap')?.addEventListener('click', closeTripMapPopup);
    document.getElementById('btnPopupMapFit')?.addEventListener('click', () => fitMapSlot('popup'));

    // Keep bottom-sheet modals above keyboard in web browser (native Android handles IME insets directly)
    if (!nativePlugin() && window.visualViewport) {
      const updateKbOffset = () => {
        const diff = Math.max(0, window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop);
        document.documentElement.style.setProperty('--kb-offset', `${Math.round(diff)}px`);
      };
      window.visualViewport.addEventListener('resize', updateKbOffset);
    }

    // Calendar tab controls
    document.getElementById('btnCalModeCalendar').addEventListener('click', () => {
      calViewMode = 'calendar';
      renderCalendarTab();
    });
    document.getElementById('btnCalModeList').addEventListener('click', () => {
      calViewMode = 'list';
      renderCalendarTab();
    });
    document.getElementById('btnCalPrevMonth').addEventListener('click', () => {
      if (calSwipeCtrl) calSwipeCtrl.animateTo('prev');
      else stepCalendarMonth(-1);
    });
    document.getElementById('btnCalNextMonth').addEventListener('click', () => {
      if (calSwipeCtrl) calSwipeCtrl.animateTo('next');
      else stepCalendarMonth(1);
    });

    // Statistics tab controls
    document.querySelectorAll('.stat-period-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        statPeriod = btn.dataset.period;
        statOffset = 0;
        renderStatsTab();
      });
    });
    document.getElementById('btnStatPrev').addEventListener('click', () => {
      if (statSwipeCtrl) statSwipeCtrl.animateTo('prev');
      else stepStatPeriod(-1);
    });
    document.getElementById('btnStatNext').addEventListener('click', () => {
      if (statSwipeCtrl) statSwipeCtrl.animateTo('next');
      else stepStatPeriod(1);
    });
    document.getElementById('btnStatFit').addEventListener('click', () => fitMapSlot('stats'));

    // Settings controls
    document.getElementById('chkAutoBtTracking').addEventListener('change', async (e) => {
      settings.autoBtTracking = e.target.checked;
      saveSettings();
      const np = nativePlugin();
      if (np) await np.setAutoTrackingEnabled({ enabled: settings.autoBtTracking });
      renderTodayTab();
    });
    document.getElementById('chkOsrmEnabled').addEventListener('change', (e) => {
      settings.osrmEnabled = e.target.checked;
      saveSettings();
    });
    document.getElementById('btnLoadPairedBt').addEventListener('click', () => loadPairedBluetoothList(false));
    document.getElementById('btnRefreshPerms').addEventListener('click', refreshPermissionsUI);
    document.getElementById('btnReqBasePerms').addEventListener('click', async () => {
      const np = nativePlugin();
      if (!np) return showToast('안드로이드 APK 앱에서 실행해 주세요.');
      await np.requestRequiredPermissions();
      setTimeout(refreshPermissionsUI, 1200);
    });
    document.getElementById('btnReqBgPerm').addEventListener('click', async () => {
      const np = nativePlugin();
      if (!np) return showToast('안드로이드 APK 앱에서 실행해 주세요.');
      const res = await np.requestBackgroundLocationPermission();
      if (res?.status === 'need_fine_first') {
        showToast('먼저 [1. 기본 권한 요청]으로 위치 권한을 허용해 주세요.');
      }
      setTimeout(refreshPermissionsUI, 1500);
    });
    document.getElementById('btnReqBattery').addEventListener('click', async () => {
      const np = nativePlugin();
      if (!np) return showToast('안드로이드 APK 앱에서 실행해 주세요.');
      await np.requestBatteryOptimizationExemption();
      setTimeout(refreshPermissionsUI, 1500);
    });
    document.querySelectorAll('.theme-opt-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.themeMode = btn.dataset.themeOpt;
        saveSettings();
        applyTheme();
      });
    });
    document.querySelectorAll('.font-opt-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.fontScale = Number(btn.dataset.fontScale) || 1;
        saveSettings();
        applyFontScale();
        showToast('글자 크기를 변경했습니다.');
      });
    });
    document.getElementById('btnRefreshApp').addEventListener('click', async () => {
      showToast('최신 버전을 불러오는 중입니다...');
      try {
        await pullPendingNativeTrips();
        await pushDiffToFirebase();
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
        }
      } catch {}
      setTimeout(() => {
        const base = window.location.origin + window.location.pathname;
        window.location.replace(`${base}?refresh=${Date.now()}`);
      }, 350);
    });
    document.getElementById('btnDownloadLatestApk').addEventListener('click', () => {
      window.open(FIXED_APK_DOWNLOAD_URL, '_blank', 'noopener');
      showToast('최신 APK 다운로드를 시작합니다.');
    });

    // Data management & GPX
    document.getElementById('btnExportJson').addEventListener('click', exportBackupJson);
    document.getElementById('btnImportJson').addEventListener('click', () => document.getElementById('jsonFileInput').click());
    document.getElementById('jsonFileInput').addEventListener('change', (e) => {
      if (e.target.files?.[0]) importBackupJson(e.target.files[0]);
      e.target.value = '';
    });
    document.getElementById('btnImportGpx').addEventListener('click', () => document.getElementById('gpxFileInput').click());
    document.getElementById('gpxFileInput').addEventListener('change', (e) => {
      if (e.target.files?.[0]) importGpxFile(e.target.files[0]);
      e.target.value = '';
    });
    document.getElementById('btnLoadDemo').addEventListener('click', loadDemoSampleTrips);

    // Place alias edit modal
    document.querySelectorAll('.alias-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.getElementById('placeNameInput').value = chip.dataset.alias;
      });
    });
    document.getElementById('placeEditForm').addEventListener('submit', (e) => {
      e.preventDefault();
      savePlaceEdit(false);
    });
    document.getElementById('btnClearPlaceAlias').addEventListener('click', () => savePlaceEdit(true));

    // Firebase Auth form
    document.getElementById('fbAuthForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('fbEmailInput').value.trim();
      const pw = document.getElementById('fbPasswordInput').value;
      const errEl = document.getElementById('fbAuthError');
      errEl.textContent = '';
      try {
        await fbAuth.signInWithEmailAndPassword(email, pw);
        showToast('Firebase 계정에 연결되었습니다.');
      } catch (err) {
        errEl.textContent = err?.message || '로그인에 실패했습니다.';
      }
    });
    document.getElementById('btnFbSignup').addEventListener('click', async () => {
      const email = document.getElementById('fbEmailInput').value.trim();
      const pw = document.getElementById('fbPasswordInput').value;
      const errEl = document.getElementById('fbAuthError');
      errEl.textContent = '';
      try {
        await fbAuth.createUserWithEmailAndPassword(email, pw);
        showToast('계정이 생성되어 동기화를 시작합니다.');
      } catch (err) {
        errEl.textContent = err?.message || '회원가입에 실패했습니다.';
      }
    });
    document.getElementById('btnFbSyncNow').addEventListener('click', async () => {
      await pushDiffToFirebase();
      showToast('클라우드 동기화가 완료되었습니다.');
    });
    document.getElementById('btnFbLogout').addEventListener('click', async () => {
      await fbAuth.signOut();
      showToast('로그아웃되었습니다.');
    });

    // Pull pending trips & resolve any missing addresses whenever app resumes or comes online
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        pullPendingNativeTrips();
        enrichMissingTripAddresses();
      }
    });
    window.addEventListener('online', () => {
      enrichMissingTripAddresses();
      pushDiffToFirebase();
    });
  }

  // ==================== Bootstrap ====================
  applyTheme();
  applyFontScale();
  bindEvents();
  initFirebase();
  renderAll();
  initNativeBridge();
  enrichMissingTripAddresses();

  if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js?v=1.0.8').catch(() => {});
  }
})();
