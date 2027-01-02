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

  // v1.0.53: 도로 보정(OSRM 맵 매칭) 파이프라인 버전. gpsFilter.js 의 CONFIG.ROAD_MATCH_VERSION 과 맞춘다.
  // 주행기록의 roadMatchVersion 이 이 값보다 낮으면 열람/생성 시 자동으로 다시 보정한다.
  const ROAD_MATCH_VERSION =
    (window.DriveGpsFilter && window.DriveGpsFilter.CONFIG && window.DriveGpsFilter.CONFIG.ROAD_MATCH_VERSION) || 3;
  const ROAD_MATCH_RETRY_COOLDOWN_MS = 60 * 1000; // 네트워크 실패 후 같은 주행 재시도 최소 간격

  const DEFAULT_PLACE_TAGS = [
    { icon: '🏠', label: '집' },
    { icon: '🏢', label: '회사' },
    { icon: '☕', label: '단골 카페' },
    { icon: '🛒', label: '마트' },
    { icon: '👨‍👩‍👧', label: '부모님 댁' }
  ];

  const defaultSettings = {
    themeMode: 'system', // 'system' | 'light' | 'dark'
    fontScale: 1,        // 0.9 | 1 | 1.12 | 1.24
    autoBtTracking: true,
    targetBtAddress: '',
    targetBtName: '',
    osrmEnabled: true,
    careNotifEnabled: true,
    fuelStationAlertEnabled: true,
    opinetApiKey: '',
    placeAliases: [], // [{ name, lat, lng }]
    placeTags: DEFAULT_PLACE_TAGS.map((t) => ({ ...t })) // [{ icon, label }] 장소명 수정 모달의 자주 가는 장소 태그
  };

  function createDefaultConsumables(baseOdometer = 0, baseDate = toDateKey(new Date())) {
    return [
      { id: 'cons_engine_oil', name: '엔진오일·필터', intervalKm: 10000, intervalMonths: 12, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_ac_filter', name: '에어컨 필터', intervalKm: 10000, intervalMonths: 6, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_brake_oil', name: '브레이크 오일', intervalKm: 40000, intervalMonths: 24, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_mission_oil', name: '미션오일', intervalKm: 80000, intervalMonths: 60, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_tire_rotation', name: '타이어 위치교환', intervalKm: 10000, intervalMonths: 12, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_tire_replace', name: '타이어 교체', intervalKm: 50000, intervalMonths: 48, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_battery', name: '배터리', intervalMonths: 36, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_wiper', name: '와이퍼', intervalMonths: 6, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer },
      { id: 'cons_coolant', name: '냉각수', intervalKm: 40000, intervalMonths: 24, lastReplacedDate: baseDate, lastReplacedOdometer: baseOdometer }
    ];
  }

  // 소소한 소모품 (v1.0.48) — 주요 소모품(consumables)과 분리된 경량 관리 목록. store.car.lightCareItems 에 저장된다.
  function createDefaultLightCareItems() {
    return [
      { id: 'light_wiper', icon: '🌧️', name: '와이퍼 교체', intervalDays: 180, intervalKm: 0, memo: '좌우 한 짝씩 교체 · 줄무늬·소음 생기면 앞당기기', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_washer', icon: '💧', name: '워셔액 보충', intervalDays: 60, intervalKm: 0, memo: '겨울에는 동결 방지(-30℃) 워셔액으로', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_fuel_additive', icon: '⛽', name: '불스원샷 (연료첨가제)', intervalDays: 120, intervalKm: 5000, memo: '주유 직전에 넣기 · 5,000km마다 1회', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_deodorizer', icon: '🌿', name: '차량 탈취제 · 방향제', intervalDays: 90, intervalKm: 0, memo: '방향제·탈취제 교체 또는 리필', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_tire_pressure', icon: '🛞', name: '타이어 공기압 점검', intervalDays: 60, intervalKm: 0, memo: '적정 공기압 확인 · 계절이 바뀔 때 특히', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_key_battery', icon: '🔑', name: '스마트키 배터리 (CR2032)', intervalDays: 540, intervalKm: 0, memo: 'CR2032 1개 · 잠금 반응이 둔해지면 교체', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_glass_coating', icon: '🪟', name: '유막 제거 · 발수 코팅', intervalDays: 180, intervalKm: 0, memo: '앞유리 유막 제거 후 발수 코팅', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_blackbox_sd', icon: '📹', name: '블랙박스 SD카드 포맷 · 점검', intervalDays: 90, intervalKm: 0, memo: '포맷 후 녹화 정상 여부 확인', lastDoneDate: '', lastDoneOdometer: 0 },
      { id: 'light_ac_sterilize', icon: '💨', name: '에어컨 살균 탈취 (훈증)', intervalDays: 180, intervalKm: 0, memo: '냄새 날 때 · 여름철 에어컨 켜기 전에', lastDoneDate: '', lastDoneOdometer: 0 }
    ];
  }

  let settings = loadJSON(SETTINGS_KEY, defaultSettings);
  settings.osrmEnabled = true; // 기본값 항상 보정 사용
  let store = loadJSON(STORAGE_KEY, {
    trips: [],
    car: null,
    consumables: null,
    fuelLogs: [],
    maintenanceLogs: [],
    washLogs: [],
    otherLogs: [],
    customAlerts: []
  });

  function ensureCarStoreDefaults() {
    const today = toDateKey(new Date());
    if (!store.car || typeof store.car !== 'object') {
      store.car = {
        name: '내 자동차',
        purchaseDate: today,
        odometer: 0,
        odometerUpdatedDate: today,
        updatedAt: Date.now()
      };
    }
    if (!Array.isArray(store.consumables)) {
      store.consumables = createDefaultConsumables(store.car.odometer || 0, store.car.purchaseDate || today);
    }
    // v1.0.48: 필드가 없던 기존 drivelog_car/state 도 기본 9종으로 안전하게 초기화 (car 객체만 확장하며 updatedAt 은 건드리지 않는다)
    if (!Array.isArray(store.car.lightCareItems)) {
      store.car.lightCareItems = createDefaultLightCareItems();
    }
    if (!Array.isArray(store.fuelLogs)) store.fuelLogs = [];
    if (!Array.isArray(store.maintenanceLogs)) store.maintenanceLogs = [];
    if (!Array.isArray(store.washLogs)) store.washLogs = [];
    if (!Array.isArray(store.otherLogs)) store.otherLogs = [];
    if (!Array.isArray(store.customAlerts)) store.customAlerts = [];
  }
  ensureCarStoreDefaults();

  // UI state
  let activeTab = 'today';
  let todayDateKey = toDateKey(new Date());
  let selectedTodayTripId = null;
  let lastCareNotifPayloadJson = '';

  let carSubTab = 'consumables'; // 'consumables' | 'fuel' | 'maintenance' | 'wash'
  let editingCarProfile = false;

  let calYear = new Date().getFullYear();
  let calMonth = new Date().getMonth();
  let calSelectedDate = toDateKey(new Date());
  let calViewMode = 'calendar'; // 'calendar' | 'list'
  let selectedCalTripId = null;

  let statPeriod = 'daily'; // 'daily' | 'weekly' | 'monthly' | 'yearly'
  let statOffset = 0; // 0 = current day/week/month/year

  let carCostPeriod = 'day'; // 'day' | 'month' | 'year'
  let carCostDayYear = new Date().getFullYear();
  let carCostDayMonth = new Date().getMonth() + 1;
  let carCostMonthYear = new Date().getFullYear();
  let carCostYearEnd = Math.max(new Date().getFullYear(), 2026);

  // Live tracking state (native or browser fallback)
  let liveState = {
    active: false,
    paused: false,
    pausedAtMs: 0,
    pausedMs: 0,
    source: 'manual',
    startTimeMs: 0,
    elapsedSec: 0,
    distanceKm: 0,
    odoSyncOffsetKm: 0,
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

  function computePeriodDistanceTotals() {
    const now = new Date();
    const todayKey = toDateKey(now);
    const dayOfWeek = (now.getDay() + 6) % 7; // Mon=0..Sun=6
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOfWeek);
    const weekKey = toDateKey(monday);
    const monthKey = todayKey.slice(0, 7);

    let todayKm = 0;
    let weekKm = 0;
    let monthKm = 0;
    const trips = Array.isArray(store.trips) ? store.trips : [];
    for (const t of trips) {
      const km = Number(t?.distanceKm || 0);
      if (!Number.isFinite(km) || km <= 0) continue;
      const d = String(t?.date || '');
      if (!d) continue;
      if (d === todayKey) todayKm += km;
      if (d >= weekKey && d <= todayKey) weekKm += km;
      if (d.startsWith(monthKey)) monthKm += km;
    }
    return {
      todayKm: Math.round(todayKm * 100) / 100,
      weekKm: Math.round(weekKm * 100) / 100,
      monthKm: Math.round(monthKm * 100) / 100,
      todayKey,
      weekKey,
      monthKey
    };
  }

  function syncWidgetStatsToNative() {
    const np = nativePlugin();
    if (!np || typeof np.updateWidgetStats !== 'function') return;
    try {
      np.updateWidgetStats(computePeriodDistanceTotals());
    } catch {}
  }

  function saveStore(skipCloud = false) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {}
    syncWidgetStatsToNative();
    syncCareNotificationsToNative();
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

  // ==================== Deep link (?date=YYYY-MM-DD) ====================
  const DEEP_LINK_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function isValidDeepLinkDate(key) {
    if (typeof key !== 'string' || !DEEP_LINK_DATE_RE.test(key)) return false;
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function readDeepLinkDate() {
    let dateStr = null;
    try {
      const params = new URLSearchParams(window.location.search);
      if (!params.has('date')) return null;
      const raw = params.get('date') || '';
      dateStr = raw.trim();
      // 쿼리만 제거해 새로고침 시 같은 날짜로 반복 이동하지 않게 한다 (경로·해시는 유지)
      params.delete('date');
      const qs = params.toString();
      const cleanUrl = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash;
      history.replaceState(history.state, '', cleanUrl);
    } catch (_) {
      // replaceState가 막히는 환경(파일 URL 등)에서도 파싱 결과는 그대로 사용한다
    }
    return isValidDeepLinkDate(dateStr) ? dateStr : null;
  }

  function hasDayDriveRecord(dateKey) {
    if (store.trips.some((t) => t && t.date === dateKey)) return true;
    const { fuels, maints, washes, others, cons, alerts } = getDayExtraCounts(dateKey);
    return [fuels, maints, washes, others, cons, alerts].some((arr) => arr.length > 0);
  }

  // 날짜 딥링크는 읽기 전용 화면 이동만 한다 (Firebase 동기화·로컬 저장 로직과 무관)
  function applyDeepLinkDate(dateKey) {
    const dt = parseDateKey(dateKey);
    calSelectedDate = dateKey;
    calYear = dt.getFullYear();
    calMonth = dt.getMonth();
    selectedCalTripId = null;
    const nowKey = toDateKey(new Date());
    const diffDays = Math.round((dt - parseDateKey(nowKey)) / 86400000);
    if (diffDays <= 0) {
      todayDateKey = dateKey;
      selectedTodayTripId = null;
      activeTab = 'today';
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
      document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === `tab-${activeTab}`));
      renderTodayTab();
      relayoutMapSlot('today');
    } else {
      activeTab = 'calendar';
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
      document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === `tab-${activeTab}`));
      renderCalendarTab();
      relayoutMapSlot('calendar');
    }
    const mainEl = document.getElementById('appMain');
    if (mainEl) mainEl.scrollTop = 0;
    if (!hasDayDriveRecord(dateKey)) {
      showToast(`${dateKey} 주행 기록이 없습니다`);
    }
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

    lastStatMapInfoText = `총 ${normalizedRoutes.length}개 경로 · 최대 ${maxFreq}회 중첩 (비율별 5단계)`;
    if (infoEl) {
      if (roadMatchProgress) {
        const cur = Math.min(roadMatchProgress.done + 1, roadMatchProgress.total);
        infoEl.textContent = `🛣️ 도로 보정 중… (${cur}/${roadMatchProgress.total})`;
      } else {
        infoEl.textContent = lastStatMapInfoText;
      }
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

    // 아직 도로 보정(v3)이 안 된 경로(예: 이전 버전에서 매칭 실패해 직선·성긴 점으로 남은 기록)는 백그라운드에서 자동 재보정
    requestRoadMatchForTrips(validTrips);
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
    // 도로 보정된 로컬 경로를 구버전/원본(raw) 원격 스냅샷이 덮어쓰지 않게 보호한다 (v1.0.52: roadMatchVersion 포함).
    const existingRoadV = Number(existing.roadMatchVersion || 0);
    const incomingRoadV = Number(incoming.roadMatchVersion || 0);
    if (
      (existing.osrmMatched || existingRoadV >= ROAD_MATCH_VERSION) &&
      !incoming.osrmMatched &&
      incomingRoadV < ROAD_MATCH_VERSION &&
      Array.isArray(existing.points) &&
      existing.points.length >= 2
    ) {
      merged.points = existing.points;
      merged.osrmMatched = !!existing.osrmMatched;
      if (existing.roadMatchVersion) merged.roadMatchVersion = existing.roadMatchVersion;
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
      // Phase 2: 도로 보정(OSRM v3) — 주소 보정을 막지 않도록 백그라운드 큐로 넘긴다
      if (settings.osrmEnabled) {
        requestRoadMatchForTrips(
          targetIds.map((id) => store.trips.find((t) => t.id === id)).filter(Boolean)
        );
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

    if (runOsrm && settings.osrmEnabled) {
      await roadMatchTrip(tOsrm);
    }

    return store.trips.find((t) => t.id === tripId) || updated;
  }

  // ==================== Road Matching (OSRM v3, v1.0.53) ====================
  // 한 번에 한 주행씩 순서대로 보정한다. 실패한 주행은 60초 쿨다운 뒤 다시 시도한다.
  let roadMatchRunning = false;
  let roadMatchProgress = null; // { done, total }
  let lastStatMapInfoText = '';
  const roadMatchCooldownUntil = new Map(); // tripId -> timestamp
  const roadMatchQueue = new Set(); // 대기 중인 tripId
  const roadMatchActive = new Set(); // 지금 보정 중인 tripId (중복 재대기 방지)

  // 사용자에게 보여 줄 실패 사유 (진단용)
  const ROAD_MATCH_REASON_LABEL = {
    offline: '오프라인',
    unreachable: '서버 연결 실패',
    timeout: '응답 시간 초과',
    nomatch: '도로를 찾지 못함',
    incomplete: '일부 구간 도로 미매칭',
    detour: '경로가 비정상적으로 우회됨',
    exception: '처리 오류',
    disabled: '도로 보정 꺼짐'
  };

  function roadMatchReasonLabel(reason, detail) {
    const d = detail ? String(detail) : '';
    if (d.startsWith('http:429')) return '요청 제한(429)';
    if (/^http:5\d\d/.test(d)) return `서버 오류(${d.replace('http:', 'HTTP ')})`;
    if (d === 'timeout') return '응답 시간 초과';
    if (d === 'network') return '네트워크 오류';
    return ROAD_MATCH_REASON_LABEL[reason] || '도로 보정 실패';
  }

  function formatRoadMatchResultToast(okCount, failReasons) {
    const failCount = Object.values(failReasons).reduce((s, n) => s + n, 0);
    const parts = [];
    if (okCount > 0) parts.push(`성공 ${okCount}건`);
    if (failCount > 0) {
      const topReason = Object.entries(failReasons).sort((a, b) => b[1] - a[1])[0][0];
      parts.push(`실패 ${failCount}건 (${topReason})`);
    }
    if (okCount > 0) return `🛣️ 도로 보정 완료 · ${parts.join(' · ')}`;
    return `🛣️ 도로 보정 실패 · ${parts.join(' · ')}`;
  }

  function roadMatchSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function tripNeedsRoadMatch(t) {
    if (!t || !Array.isArray(t.points) || t.points.length < 2) return false;
    return Number(t.roadMatchVersion || 0) < ROAD_MATCH_VERSION;
  }

  function renderStatMapRoadMatchProgress() {
    const infoEl = document.getElementById('statMapInfo');
    if (!infoEl) return;
    if (roadMatchProgress) {
      const cur = Math.min(roadMatchProgress.done + 1, roadMatchProgress.total);
      infoEl.textContent = `🛣️ 도로 보정 중… (${cur}/${roadMatchProgress.total})`;
    } else if (lastStatMapInfoText) {
      infoEl.textContent = lastStatMapInfoText;
    }
  }

  async function roadMatchTrip(trip, { force = false } = {}) {
    if (!trip || !Array.isArray(trip.points) || trip.points.length < 2) return { ok: false, reason: 'nomatch' };
    if (!settings.osrmEnabled) return { ok: false, reason: 'disabled' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, reason: 'offline' };
    const now = Date.now();
    if (!force && (roadMatchCooldownUntil.get(trip.id) || 0) > now) return { ok: false, reason: 'unreachable', detail: 'outage_backoff' };

    let res = null;
    try {
      res = await window.DriveGpsFilter.snapRouteToOSRM(trip.points, { ignoreBackoff: !!force });
    } catch (_) {
      res = null;
    }

    if (res && Array.isArray(res.points) && res.points.length >= 2 && (res.matched || res.partial)) {
      const target = store.trips.find((t) => t.id === trip.id) || trip;
      target.points = res.points;
      target.osrmMatched = !!res.matched;
      target.roadMatchVersion = ROAD_MATCH_VERSION;
      target.roadMatchedAt = now;
      roadMatchCooldownUntil.delete(trip.id);
      saveStore();
      return { ok: true, matched: !!res.matched, partial: !!res.partial };
    }

    // 실패: 저장된 원본 좌표는 건드리지 않고, 잠시 후 다시 시도한다
    const reason = (res && res.reason) || 'nomatch';
    const detail = (res && res.detail) || null;
    roadMatchCooldownUntil.set(trip.id, now + ROAD_MATCH_RETRY_COOLDOWN_MS);
    return { ok: false, reason, detail };
  }

  function requestRoadMatchForTrips(trips) {
    if (!settings.osrmEnabled) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const now = Date.now();
    let added = 0;
    for (const t of trips || []) {
      if (!tripNeedsRoadMatch(t)) continue;
      if (roadMatchQueue.has(t.id) || roadMatchActive.has(t.id)) continue;
      if ((roadMatchCooldownUntil.get(t.id) || 0) > now) continue;
      roadMatchQueue.add(t.id);
      added += 1;
    }
    if (!added) return;
    renderStatMapRoadMatchProgress();
    runRoadMatchQueue();
  }

  async function runRoadMatchQueue() {
    if (roadMatchRunning) return;
    if (!settings.osrmEnabled) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    roadMatchRunning = true;
    let changed = 0;
    let processed = 0;
    let okCount = 0;
    const failReasons = {};
    try {
      // 최신 주행(오늘 기록)부터 보정한다
      const ids = Array.from(roadMatchQueue).sort((a, b) => {
        const ta = store.trips.find((t) => t.id === a);
        const tb = store.trips.find((t) => t.id === b);
        const ka = ta ? `${ta.date || ''}|${ta.startTime || ''}` : '';
        const kb = tb ? `${tb.date || ''}|${tb.startTime || ''}` : '';
        return kb.localeCompare(ka);
      });
      let idx = 0;
      for (const id of ids) {
        roadMatchQueue.delete(id);
        roadMatchActive.add(id);
        try {
          const trip = store.trips.find((t) => t.id === id);
          if (trip && tripNeedsRoadMatch(trip)) {
            roadMatchProgress = { done: idx, total: ids.length };
            renderStatMapRoadMatchProgress();
            const out = await roadMatchTrip(trip);
            processed += 1;
            if (out && out.ok) {
              changed += 1;
              okCount += 1;
            } else {
              const label = roadMatchReasonLabel((out && out.reason) || 'nomatch', out && out.detail);
              failReasons[label] = (failReasons[label] || 0) + 1;
            }
          }
        } finally {
          roadMatchActive.delete(id);
        }
        idx += 1;
        roadMatchProgress = { done: Math.min(idx, ids.length), total: ids.length };
        renderStatMapRoadMatchProgress();
        await roadMatchSleep(60);
      }
    } finally {
      roadMatchRunning = false;
      roadMatchProgress = null;
    }
    if (changed > 0) {
      // 통계 탭 인라인 지도와 전체화면(⛶ 확대) 누적 지도에 새 좌표를 즉시 반영한다
      renderStatsTab();
      refreshTripDetailModalIfOpen();
    } else {
      renderStatMapRoadMatchProgress();
    }
    if (processed > 0 && activeTab === 'stats') {
      // 사용자가 통계 탭에서 `도로 보정 중…`을 보고 있을 때만 결과(성공/실패 사유)를 토스트로 알린다 (v1.0.53)
      showToast(formatRoadMatchResultToast(okCount, failReasons), okCount > 0 ? 3200 : 4500);
    }
    if (roadMatchQueue.size > 0) runRoadMatchQueue();
  }

  // 설정 → '주행 경로 도로 보정 다시 하기': 저장된 모든 주행 경로를 새 파이프라인(v3)으로 다시 보정
  function rematchAllRoadsNow() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast('인터넷에 연결되면 도로 보정을 다시 할 수 있어요.');
      return;
    }
    const targets = store.trips.filter((t) => Array.isArray(t.points) && t.points.length >= 2);
    if (!targets.length) {
      showToast('다시 보정할 주행 경로가 없어요.');
      return;
    }
    roadMatchCooldownUntil.clear();
    for (const t of targets) t.roadMatchVersion = 0; // 강제 재보정 대상으로 되돌림
    saveStore();
    requestRoadMatchForTrips(targets);
    showToast(`주행 경로 ${targets.length}건을 도로에 다시 맞추는 중이에요…`);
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

    // 아직 도로 보정(v3)이 안 된 경로면 팝업을 열 때 바로 보정한다
    if (tripNeedsRoadMatch(trip) && navigator.onLine) {
      const out = await roadMatchTrip(trip, { force: true });
      if (out && out.ok) {
        showToast('🛣️ 도로 보정 완료', 2200);
        renderStatsTab();
        refreshTripDetailModalIfOpen();
      } else if (out && out.reason !== 'disabled') {
        showToast(`🛣️ 도로 보정 실패 (${roadMatchReasonLabel(out.reason, out.detail)})`, 3600);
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
          <div class="empty-state-desc">차량 블루투스를 연결하거나 상단의 [수동 주행 시작]으로 기록을 남겨보세요.</div>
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

  function collectCalendarIndicesByDate() {
    const map = {};
    const addTag = (dateKey, type, label) => {
      if (!dateKey) return;
      if (!map[dateKey]) map[dateKey] = new Map();
      if (!map[dateKey].has(type)) map[dateKey].set(type, label);
    };
    (store.fuelLogs || []).forEach((f) => addTag(f.date, 'fuel', '주유'));
    (store.maintenanceLogs || []).forEach((m) => addTag(m.date, 'maint', '정비'));
    (store.washLogs || []).forEach((w) => addTag(w.date, 'wash', '세차'));
    (store.otherLogs || []).forEach((o) => addTag(o.date, 'other', '기타'));
    (store.consumables || []).forEach((c) => {
      if (c.lastReplacedDate) addTag(c.lastReplacedDate, 'cons', '소모품');
    });
    (store.customAlerts || []).forEach((a) => {
      if (a.date) addTag(a.date, 'alert', '알림');
    });
    return map;
  }

  function renderCalendarIndicesHtml(tagMap) {
    if (!tagMap || tagMap.size === 0) return '';
    const entries = Array.from(tagMap.entries()).slice(0, 3);
    return `<div class="cal-indices-mini">${entries
      .map(([type, label]) => `<span class="cal-index-tag ${type}">${label}</span>`)
      .join('')}</div>`;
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
    const idxByDate = collectCalendarIndicesByDate();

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
      const tagMap = idxByDate[c.dateKey];
      const hasAny = Boolean(info || (tagMap && tagMap.size > 0));
      const isFuture = c.dateKey > todayStr;
      const cls = [
        'cal-cell',
        c.other ? 'other-month' : '',
        isFuture && !tagMap?.has('alert') ? 'future-day' : '',
        c.dateKey === todayStr ? 'today' : '',
        hasAny ? 'has-drive' : '',
        c.dateKey === calSelectedDate ? 'selected' : ''
      ].filter(Boolean).join(' ');

      const kmText = info ? formatCalKm(info.km) : '';
      const dotsHtml = info
        ? `<div class="cal-dots">${'<span class="cal-dot"></span>'.repeat(Math.min(3, info.count))}</div>
           <div class="cal-km-mini">${kmText}</div>`
        : '<div class="cal-dots"></div>';
      const indicesHtml = renderCalendarIndicesHtml(tagMap);

      const dayColorCls = getCalDayColorClass(c.dateKey);
      return `
        <button type="button" class="${cls}" data-cal-date="${c.dateKey}" ${isFuture && !tagMap?.has('alert') ? 'disabled' : ''}>
          <span class="cal-day-num ${dayColorCls}">${c.dayNum}</span>
          ${dotsHtml}
          ${indicesHtml}
        </button>
      `;
    }).join('');

    gridEl.querySelectorAll('[data-cal-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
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

  function getDayExtraCounts(dateKey) {
    const fuels = (store.fuelLogs || []).filter((f) => f.date === dateKey);
    const maints = (store.maintenanceLogs || []).filter((m) => m.date === dateKey);
    const washes = (store.washLogs || []).filter((w) => w.date === dateKey);
    const others = (store.otherLogs || []).filter((o) => o.date === dateKey);
    const cons = (store.consumables || []).filter((c) => c.lastReplacedDate === dateKey);
    const alerts = (store.customAlerts || []).filter((a) => a.date === dateKey);
    return { fuels, maints, washes, others, cons, alerts };
  }

  function buildDayExtraCardsHtml(dateKey) {
    const { fuels, maints, washes, others, cons, alerts } = getDayExtraCounts(dateKey);
    const extraItems = [];
    fuels.forEach((f) => {
      extraItems.push(`
        <div class="car-log-card" style="cursor:default;">
          <div class="car-log-top">
            <div><div class="car-log-sub">⛽ 주유 · ${escapeHtml(f.stationName || '주유소')}</div><div class="car-log-cost">${formatKRW(f.totalCost)}</div></div>
            <span class="car-log-odo">${formatNumber(f.odometer)} km</span>
          </div>
          ${f.memo ? `<div class="car-log-memo">${escapeHtml(f.memo)}</div>` : ''}
        </div>
      `);
    });
    maints.forEach((m) => {
      extraItems.push(`
        <div class="car-log-card" style="cursor:default;">
          <div class="car-log-top">
            <div><div class="car-log-sub">🔧 정비 · ${escapeHtml(m.shopName || '정비소')}</div><div class="car-log-cost">${formatKRW(m.totalCost)}</div></div>
            <span class="car-log-odo">${formatNumber(m.odometer)} km</span>
          </div>
          <div class="car-tag-list">${(m.items || []).map((it) => `<span class="car-tag">${escapeHtml(it)}</span>`).join('')}</div>
          ${m.memo ? `<div class="car-log-memo">${escapeHtml(m.memo)}</div>` : ''}
        </div>
      `);
    });
    washes.forEach((w) => {
      extraItems.push(`
        <div class="car-log-card" style="cursor:default;">
          <div class="car-log-top">
            <div><div class="car-log-sub">🫧 세차 · ${escapeHtml(w.shopName || '세차장')}</div><div class="car-log-cost">${formatKRW(w.totalCost)}</div></div>
            <span class="car-log-odo">${formatNumber(w.odometer)} km</span>
          </div>
          <div class="car-tag-list">${(w.items || []).map((it) => `<span class="car-tag wash">${escapeHtml(it)}</span>`).join('')}</div>
          ${w.memo ? `<div class="car-log-memo">${escapeHtml(w.memo)}</div>` : ''}
        </div>
      `);
    });
    others.forEach((o) => {
      extraItems.push(`
        <div class="car-log-card" style="cursor:default;">
          <div class="car-log-top">
            <div><div class="car-log-sub">🧾 기타 · ${escapeHtml(o.title || '기타 지출')}</div><div class="car-log-cost">${formatKRW(o.totalCost)}</div></div>
          </div>
          ${o.memo ? `<div class="car-log-memo">${escapeHtml(o.memo)}</div>` : ''}
        </div>
      `);
    });
    cons.forEach((c) => {
      extraItems.push(`
        <div class="car-log-card" style="cursor:default;">
          <div class="car-log-sub">🔩 소모품 교체 · <strong>${escapeHtml(c.name)}</strong> (${formatNumber(c.lastReplacedOdometer)} km)</div>
        </div>
      `);
    });
    alerts.forEach((a) => {
      extraItems.push(`
        <div class="car-log-card" style="cursor:default;">
          <div class="car-log-sub">🔔 케어 알림 · <strong>${escapeHtml(a.title)}</strong>${a.memo ? ` — ${escapeHtml(a.memo)}` : ''}</div>
        </div>
      `);
    });
    return extraItems;
  }

  function renderCalendarSelectedDayList() {
    const dayTrips = sortTripsDesc(store.trips.filter((t) => t.date === calSelectedDate));
    const { fuels, maints, washes, others, cons, alerts } = getDayExtraCounts(calSelectedDate);

    document.getElementById('calSelectedDateTitle').textContent = formatKoreanDate(calSelectedDate);
    const totalKm = dayTrips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
    const summaryParts = [];
    if (dayTrips.length) summaryParts.push(`주행 ${dayTrips.length}회 (${totalKm.toFixed(1)} km)`);
    if (fuels.length) summaryParts.push(`주유 ${fuels.length}`);
    if (maints.length) summaryParts.push(`정비 ${maints.length}`);
    if (washes.length) summaryParts.push(`세차 ${washes.length}`);
    if (others.length) summaryParts.push(`기타 ${others.length}`);
    if (cons.length) summaryParts.push(`소모품 ${cons.length}`);
    if (alerts.length) summaryParts.push(`알림 ${alerts.length}`);

    document.getElementById('calSelectedDateSummary').textContent = summaryParts.length
      ? summaryParts.join(' · ')
      : '기록 없음';

    const listEl = document.getElementById('calDayTripList');
    const extraItems = buildDayExtraCardsHtml(calSelectedDate);

    if (!dayTrips.length && !extraItems.length) {
      listEl.innerHTML = `<div class="card empty-state" style="padding:18px;"><div class="empty-state-desc">선택한 날짜에 기록이 없습니다.</div></div>`;
      return;
    }

    let html = '';
    if (dayTrips.length) {
      html += `<div class="agenda-compact-list">${dayTrips.map((t) => buildCompactAgendaItemHtml(t)).join('')}</div>`;
    }
    if (extraItems.length) {
      html += `<div class="cal-day-extra-list">${extraItems.join('')}</div>`;
    }

    listEl.innerHTML = html;
    if (dayTrips.length) {
      listEl.querySelectorAll('[data-agenda-detail]').forEach((btn) => {
        btn.addEventListener('click', () => openTripDetailModal(btn.dataset.agendaDetail));
      });
    }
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

    // Collect all unique dates across trips + car logs + consumables + custom alerts
    const dateSet = new Set();
    allSorted.forEach((t) => { if (t.date) dateSet.add(t.date); });
    (store.fuelLogs || []).forEach((f) => { if (f.date) dateSet.add(f.date); });
    (store.maintenanceLogs || []).forEach((m) => { if (m.date) dateSet.add(m.date); });
    (store.washLogs || []).forEach((w) => { if (w.date) dateSet.add(w.date); });
    (store.otherLogs || []).forEach((o) => { if (o.date) dateSet.add(o.date); });
    (store.consumables || []).forEach((c) => { if (c.lastReplacedDate) dateSet.add(c.lastReplacedDate); });
    (store.customAlerts || []).forEach((a) => { if (a.date) dateSet.add(a.date); });

    const allDates = Array.from(dateSet).sort((a, b) => b.localeCompare(a));
    if (!allDates.length) {
      agendaEl.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">📋</div>
          <div class="empty-state-title">저장된 기록이 없습니다</div>
          <div class="empty-state-desc">주행·주유·정비·세차·소모품 기록이 쌓이면 최신 순으로 세로로 쭉 확인할 수 있습니다.</div>
        </div>
      `;
      return;
    }

    const tripsByDate = new Map();
    allSorted.forEach((t) => {
      if (!tripsByDate.has(t.date)) tripsByDate.set(t.date, []);
      tripsByDate.get(t.date).push(t);
    });

    // Group vertically by Month (YYYY-MM) -> Date (YYYY-MM-DD)
    const monthGroups = new Map();
    allDates.forEach((dk) => {
      const ym = dk.slice(0, 7);
      if (!monthGroups.has(ym)) monthGroups.set(ym, []);
      monthGroups.get(ym).push(dk);
    });

    let html = '';
    monthGroups.forEach((dates, ym) => {
      const [y, m] = ym.split('-');
      let monthKm = 0;
      let monthTripCount = 0;
      let monthExtraCount = 0;

      dates.forEach((dk) => {
        const list = tripsByDate.get(dk) || [];
        monthTripCount += list.length;
        list.forEach((t) => { monthKm += Number(t.distanceKm || 0); });
        const ex = getDayExtraCounts(dk);
        monthExtraCount += ex.fuels.length + ex.maints.length + ex.washes.length + ex.others.length + ex.cons.length + ex.alerts.length;
      });

      const monthSummaryParts = [];
      if (monthTripCount) monthSummaryParts.push(`${monthTripCount}회 · 총 ${monthKm.toFixed(1)} km`);
      if (monthExtraCount) monthSummaryParts.push(`관리 ${monthExtraCount}건`);

      html += `<section class="agenda-month-section">
        <div class="agenda-month-divider">
          <span>${y}년 ${Number(m)}월</span>
          <span class="agenda-month-total">${monthSummaryParts.join(' · ')}</span>
        </div>
      `;

      dates.forEach((dateKey) => {
        const trips = tripsByDate.get(dateKey) || [];
        const ex = getDayExtraCounts(dateKey);
        const extraHtml = buildDayExtraCardsHtml(dateKey);
        const sumKm = trips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);

        const dayParts = [];
        if (trips.length) dayParts.push(`${trips.length}회 · ${sumKm.toFixed(1)} km`);
        if (ex.fuels.length) dayParts.push(`주유 ${ex.fuels.length}`);
        if (ex.maints.length) dayParts.push(`정비 ${ex.maints.length}`);
        if (ex.washes.length) dayParts.push(`세차 ${ex.washes.length}`);
        if (ex.others.length) dayParts.push(`기타 ${ex.others.length}`);
        if (ex.cons.length) dayParts.push(`소모품 ${ex.cons.length}`);
        if (ex.alerts.length) dayParts.push(`알림 ${ex.alerts.length}`);

        html += `
          <div class="agenda-group">
            <div class="agenda-date-header">
              <span>${formatKoreanDate(dateKey)}</span>
              <span class="agenda-date-total">${dayParts.join(' · ')}</span>
            </div>
            ${trips.length ? `<div class="agenda-compact-list">${trips.map((t) => buildCompactAgendaItemHtml(t)).join('')}</div>` : ''}
            ${extraHtml.length ? `<div class="cal-day-extra-list" style="${trips.length ? 'margin-top:7px;' : 'margin-top:0;'}">${extraHtml.join('')}</div>` : ''}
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
    renderCarCostStats();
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
    renderCarTab();
    renderCalendarTab();
    renderCareTab();
    renderStatsTab();
    updateLiveBannerUI();
    refreshTripDetailModalIfOpen();
  }

  // ==================== Place Tags (자주 가는 장소 태그) ====================
  const PLACE_TAG_LABEL_MAX = 20;
  let editingPlaceTagIndex = -1;

  function cloneDefaultPlaceTags() {
    return DEFAULT_PLACE_TAGS.map((t) => ({ icon: t.icon, label: t.label }));
  }

  function normalizePlaceTagIcon(raw) {
    const s = String(raw || '').trim();
    if (!s) return '📍';
    try {
      if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        const first = new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(s)[Symbol.iterator]().next();
        if (first && first.value && first.value.segment) return first.value.segment.slice(0, 20);
      }
    } catch {}
    if (s.includes('\u200d')) return s.slice(0, 20);
    return Array.from(s)[0] || '📍';
  }

  function getPlaceTags() {
    const raw = Array.isArray(settings.placeTags) ? settings.placeTags : cloneDefaultPlaceTags();
    const out = [];
    raw.forEach((t) => {
      if (!t || typeof t !== 'object') return;
      const label = String(t.label || '').trim().replace(/\s+/g, ' ').slice(0, PLACE_TAG_LABEL_MAX);
      if (!label) return;
      out.push({ icon: normalizePlaceTagIcon(t.icon), label });
    });
    return out;
  }

  function placeTagLabelKey(label) {
    return String(label || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function findPlaceTagDuplicate(label, excludeIndex = -1) {
    const key = placeTagLabelKey(label);
    return getPlaceTags().findIndex((t, i) => i !== excludeIndex && placeTagLabelKey(t.label) === key);
  }

  function renderPlaceAliasChips() {
    const row = document.getElementById('placeAliasChipRow');
    const pickBtn = document.getElementById('btnPickNearbyPlace');
    if (!row || !pickBtn) return;
    row.querySelectorAll('[data-alias]').forEach((el) => el.remove());
    const frag = document.createDocumentFragment();
    getPlaceTags().forEach((tag) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'alias-chip';
      btn.dataset.alias = tag.label;
      btn.textContent = `${tag.icon} ${tag.label}`;
      frag.appendChild(btn);
    });
    row.insertBefore(frag, pickBtn);
  }

  function setPlaceTagError(msg) {
    const el = document.getElementById('placeTagError');
    if (el) el.textContent = msg || '';
  }

  function renderSettingsPlaceTags() {
    const listEl = document.getElementById('settingsPlaceTagList');
    if (!listEl) return;
    const tags = getPlaceTags();
    if (!tags.length) {
      listEl.innerHTML = '<div class="place-tag-empty">등록된 장소 태그가 없습니다. 아래에서 추가하거나 ‘기본값 복원’을 눌러 보세요.</div>';
      return;
    }
    if (editingPlaceTagIndex >= tags.length) editingPlaceTagIndex = -1;
    listEl.innerHTML = tags.map((tag, idx) => {
      if (idx === editingPlaceTagIndex) {
        return `
          <div class="place-tag-item editing" data-tag-row="${idx}">
            <div class="place-tag-edit-row">
              <input type="text" class="place-tag-edit-icon" data-tag-edit-icon="${idx}" value="${escapeHtml(tag.icon)}" maxlength="20" placeholder="📍" aria-label="이모지" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" />
              <input type="text" class="place-tag-edit-name" data-tag-edit-name="${idx}" value="${escapeHtml(tag.label)}" maxlength="20" placeholder="태그 이름" aria-label="태그 이름" autocomplete="off" />
              <button type="button" class="btn-primary btn-sm" data-tag-save="${idx}">저장</button>
              <button type="button" class="btn-soft btn-sm" data-tag-cancel="${idx}">취소</button>
            </div>
          </div>
        `;
      }
      return `
        <div class="place-tag-item" data-tag-row="${idx}">
          <span class="place-tag-preview">${escapeHtml(tag.icon)} ${escapeHtml(tag.label)}</span>
          <button type="button" class="btn-soft btn-sm" data-tag-edit="${idx}">수정</button>
          <button type="button" class="btn-soft btn-sm place-tag-del" data-tag-del="${idx}">삭제</button>
        </div>
      `;
    }).join('');
  }

  function persistPlaceTags(tags) {
    settings.placeTags = tags.map((t) => ({ icon: t.icon, label: t.label }));
    saveSettings();
    renderSettingsPlaceTags();
    renderPlaceAliasChips();
  }

  function addPlaceTagFromSettings() {
    const iconInput = document.getElementById('placeTagIconInput');
    const nameInput = document.getElementById('placeTagNameInput');
    const label = String(nameInput?.value || '').trim().replace(/\s+/g, ' ').slice(0, PLACE_TAG_LABEL_MAX);
    if (!label) {
      setPlaceTagError('태그 이름을 입력해 주세요.');
      nameInput?.focus();
      return;
    }
    if (findPlaceTagDuplicate(label) >= 0) {
      setPlaceTagError('같은 이름의 태그가 이미 있습니다.');
      nameInput?.focus();
      return;
    }
    const tags = getPlaceTags();
    if (tags.length >= 20) {
      setPlaceTagError('태그는 최대 20개까지 등록할 수 있습니다.');
      return;
    }
    tags.push({ icon: normalizePlaceTagIcon(iconInput?.value), label });
    persistPlaceTags(tags);
    if (iconInput) iconInput.value = '';
    if (nameInput) nameInput.value = '';
    setPlaceTagError('');
    showToast(`'${label}' 태그를 추가했습니다.`);
  }

  function savePlaceTagEdit(index) {
    const iconInput = document.querySelector(`[data-tag-edit-icon="${index}"]`);
    const nameInput = document.querySelector(`[data-tag-edit-name="${index}"]`);
    const label = String(nameInput?.value || '').trim().replace(/\s+/g, ' ').slice(0, PLACE_TAG_LABEL_MAX);
    if (!label) {
      setPlaceTagError('태그 이름을 입력해 주세요.');
      nameInput?.focus();
      return;
    }
    if (findPlaceTagDuplicate(label, index) >= 0) {
      setPlaceTagError('같은 이름의 태그가 이미 있습니다.');
      nameInput?.focus();
      return;
    }
    const tags = getPlaceTags();
    if (!tags[index]) return;
    tags[index] = { icon: normalizePlaceTagIcon(iconInput?.value), label };
    editingPlaceTagIndex = -1;
    persistPlaceTags(tags);
    setPlaceTagError('');
    showToast(`'${label}' 태그를 수정했습니다.`);
  }

  function deletePlaceTag(index) {
    const tags = getPlaceTags();
    if (!tags[index]) return;
    const removed = tags.splice(index, 1)[0];
    if (editingPlaceTagIndex === index) editingPlaceTagIndex = -1;
    else if (editingPlaceTagIndex > index) editingPlaceTagIndex--;
    persistPlaceTags(tags);
    setPlaceTagError('');
    showToast(`'${removed.label}' 태그를 삭제했습니다.`);
  }

  function resetPlaceTagsToDefault() {
    editingPlaceTagIndex = -1;
    persistPlaceTags(cloneDefaultPlaceTags());
    setPlaceTagError('');
    showToast('자주 가는 장소 태그를 기본값으로 되돌렸습니다.');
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
    document.getElementById('placeNameInput').classList.remove('nearby-picked');
    renderPlaceAliasChips();
    resetNearbyPlacePicker();
    document.getElementById('placeEditModal').classList.remove('hidden');
    setTimeout(() => document.getElementById('placeNameInput').focus(), 60);
  }

  // ==================== Nearby Business Picker (📍 현재 위치) ====================
  const NEARBY_PLACE_CATEGORIES = [
    { code: 'FD6', label: '음식점' },
    { code: 'CE7', label: '카페' },
    { code: 'CS2', label: '편의점' },
    { code: 'MT1', label: '마트' },
    { code: 'OL7', label: '주유소' },
    { code: 'PK6', label: '주차장' },
    { code: 'CT1', label: '문화시설' },
    { code: 'AT4', label: '관광명소' },
    { code: 'AD5', label: '숙박' },
    { code: 'HP8', label: '병원' },
    { code: 'PM9', label: '약국' },
    { code: 'SC4', label: '학교' },
    { code: 'PO3', label: '공공기관' },
    { code: 'BK9', label: '은행' },
    { code: 'SW8', label: '지하철역' }
  ];
  const NEARBY_PLACE_RADIUS_FIRST = 150;
  const NEARBY_PLACE_RADIUS_EXPANDED = 300;
  const NEARBY_PLACE_MAX_ITEMS = 20;
  let nearbyPlaceSearchSeq = 0;
  let nearbyPlaceResults = [];

  function resetNearbyPlacePicker() {
    nearbyPlaceSearchSeq++;
    nearbyPlaceResults = [];
    const panel = document.getElementById('nearbyPlacePanel');
    const listEl = document.getElementById('nearbyPlaceList');
    const statusEl = document.getElementById('nearbyPlaceStatus');
    const btn = document.getElementById('btnPickNearbyPlace');
    if (panel) panel.classList.add('hidden');
    if (listEl) {
      listEl.innerHTML = '';
      listEl.scrollTop = 0;
    }
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.classList.remove('error');
    }
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('active');
      btn.textContent = '📍 현재 위치';
      btn.setAttribute('aria-expanded', 'false');
    }
  }

  function formatNearbyDistance(m) {
    const d = Number(m);
    if (!Number.isFinite(d) || d < 0) return '';
    if (d < 1000) return `${Math.round(d)}m`;
    return `${(d / 1000).toFixed(1)}km`;
  }

  function shortKakaoCategoryName(categoryName) {
    const parts = String(categoryName || '').split('>').map((s) => s.trim()).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function isUsefulBuildingName(name) {
    const n = String(name || '').trim();
    if (n.length < 2) return false;
    // 'A동', '101동', '3층'처럼 건물 번호만 있는 이름은 상호 후보에서 제외
    if (/^[0-9A-Za-z가-힣]{1,3}(동|호|층|관)$/.test(n)) return false;
    if (/^\d+$/.test(n)) return false;
    return true;
  }

  function getTripAnchorCoords(trip, field) {
    if (!trip || !Array.isArray(trip.points) || !trip.points.length) return null;
    const raw = field === 'origin' ? trip.points[0] : trip.points[trip.points.length - 1];
    const pair = window.DriveGpsFilter?.normalizeCoords ? window.DriveGpsFilter.normalizeCoords([raw])[0] : null;
    return pair ? { lat: pair[0], lng: pair[1] } : null;
  }

  function getCurrentGpsCoords(timeoutMs = 9000) {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      let settled = false;
      let guard = null;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (guard) clearTimeout(guard);
        resolve(val);
      };
      guard = setTimeout(() => done(null), timeoutMs + 1000);
      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const lat = Number(pos?.coords?.latitude);
            const lng = Number(pos?.coords?.longitude);
            if (Number.isFinite(lat) && Number.isFinite(lng)) done({ lat, lng, accuracy: Number(pos.coords.accuracy) || 0 });
            else done(null);
          },
          () => done(null),
          { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30000 }
        );
      } catch {
        done(null);
      }
    });
  }

  function kakaoCollectCategoryPlaces(places, code, loc, radius, size = 5) {
    return new Promise((resolve) => {
      let settled = false;
      let guard = null;
      const done = (arr) => {
        if (settled) return;
        settled = true;
        if (guard) clearTimeout(guard);
        resolve(arr);
      };
      guard = setTimeout(() => done([]), 4500);
      try {
        places.categorySearch(
          code,
          (data, status) => {
            if (status === window.kakao.maps.services.Status.OK && Array.isArray(data)) done(data);
            else done([]);
          },
          { location: loc, radius, size, sort: window.kakao.maps.services.SortBy.DISTANCE }
        );
      } catch {
        done([]);
      }
    });
  }

  function kakaoBuildingNameNear(lat, lng) {
    return new Promise((resolve) => {
      if (!kakaoGeocoder || !window.kakao?.maps?.services) return resolve(null);
      let settled = false;
      let guard = null;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (guard) clearTimeout(guard);
        resolve(val);
      };
      guard = setTimeout(() => done(null), 3500);
      try {
        kakaoGeocoder.coord2Address(lng, lat, (result, status) => {
          if (status === window.kakao.maps.services.Status.OK && result?.[0]) {
            const bld = String(result[0].road_address?.building_name || '').trim();
            done(bld ? { place_name: bld, category: '건물명', categoryName: '' } : null);
          } else {
            done(null);
          }
        });
      } catch {
        done(null);
      }
    });
  }

  async function collectNearbyPlaces(lat, lng, radius) {
    if (!window.kakao?.maps?.services) return [];
    const places = kakaoPlaces || new window.kakao.maps.services.Places();
    const loc = new window.kakao.maps.LatLng(lat, lng);
    const batches = await Promise.all(
      NEARBY_PLACE_CATEGORIES.map((cat) =>
        kakaoCollectCategoryPlaces(places, cat.code, loc, radius, 5).then((rows) =>
          rows.map((row, idx) => ({
            id: String(row.id || ''),
            place_name: String(row.place_name || '').trim(),
            category: cat.label,
            categoryName: shortKakaoCategoryName(row.category_name),
            distance: Number(row.distance) || 0,
            order: idx
          }))
        )
      )
    );
    const merged = new Map();
    batches.flat().forEach((item) => {
      if (!item.place_name) return;
      const key = item.id || item.place_name.replace(/\s+/g, ' ').toLowerCase();
      const prev = merged.get(key);
      if (!prev || item.distance < prev.distance) {
        merged.set(key, item);
      }
    });
    return Array.from(merged.values()).sort((a, b) => a.distance - b.distance || a.order - b.order);
  }

  function renderNearbyPlaceList() {
    const listEl = document.getElementById('nearbyPlaceList');
    if (!listEl) return;
    listEl.innerHTML = nearbyPlaceResults.map((item, idx) => {
      const metaParts = [item.category];
      if (item.categoryName && item.categoryName !== item.category) metaParts.push(item.categoryName);
      const distLabel = item.category === '건물명' ? '건물' : formatNearbyDistance(item.distance);
      return `
        <button type="button" class="nearby-place-item" role="option" aria-selected="false" data-nearby-idx="${idx}">
          <span class="nearby-place-main">
            <span class="nearby-place-name">${escapeHtml(item.place_name)}</span>
            <span class="nearby-place-meta">${escapeHtml(metaParts.filter(Boolean).join(' · '))}</span>
          </span>
          <span class="nearby-place-dist">${escapeHtml(distLabel)}</span>
          <span class="nearby-place-check" aria-hidden="true"></span>
        </button>
      `;
    }).join('');
    listEl.querySelectorAll('[data-nearby-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = nearbyPlaceResults[Number(el.dataset.nearbyIdx)];
        if (!item) return;
        applyNearbyPlaceSelection(item.place_name, el);
      });
    });
  }

  function applyNearbyPlaceSelection(placeName, itemEl) {
    const input = document.getElementById('placeNameInput');
    if (!input) return;
    input.value = placeName;
    input.classList.remove('nearby-picked');
    void input.offsetWidth;
    input.classList.add('nearby-picked');
    setTimeout(() => input.classList.remove('nearby-picked'), 1400);
    document.querySelectorAll('#nearbyPlaceList .nearby-place-item').forEach((el) => {
      const selected = el === itemEl;
      el.classList.toggle('selected', selected);
      el.setAttribute('aria-selected', selected ? 'true' : 'false');
      const check = el.querySelector('.nearby-place-check');
      if (check) check.textContent = selected ? '✓' : '';
    });
    showToast(`'${placeName}' 입력했습니다. 저장을 눌러 확정하세요.`);
  }

  async function pickNearbyPlacesForModal() {
    if (!editingPlaceCtx) return;
    const trip = store.trips.find((t) => t.id === editingPlaceCtx.tripId);
    if (!trip) return;
    const field = editingPlaceCtx.field;
    const fieldLabel = field === 'origin' ? '출발지' : '도착지';
    const btn = document.getElementById('btnPickNearbyPlace');
    const panel = document.getElementById('nearbyPlacePanel');
    const statusEl = document.getElementById('nearbyPlaceStatus');
    const listEl = document.getElementById('nearbyPlaceList');
    if (!btn || !panel || !statusEl || !listEl) return;

    const seq = ++nearbyPlaceSearchSeq;
    const isStale = () => seq !== nearbyPlaceSearchSeq || document.getElementById('placeEditModal')?.classList.contains('hidden');
    const setStatus = (text, isError = false) => {
      if (isStale()) return;
      statusEl.textContent = text;
      statusEl.classList.toggle('error', isError);
    };
    const finishLoading = () => {
      if (isStale()) return;
      btn.disabled = false;
      btn.classList.remove('active');
      btn.textContent = '📍 현재 위치';
    };

    nearbyPlaceResults = [];
    listEl.innerHTML = '';
    listEl.scrollTop = 0;
    panel.classList.remove('hidden');
    btn.disabled = true;
    btn.classList.add('active');
    btn.textContent = '📍 찾는 중…';
    btn.setAttribute('aria-expanded', 'true');
    statusEl.classList.remove('error');
    statusEl.textContent = '현재 위치를 확인하는 중…';

    // 1) 현재 GPS 좌표 (실패하면 이 기록의 출발지/도착지 좌표로 폴백)
    const gps = await getCurrentGpsCoords(9000);
    if (isStale()) return;
    let coords = gps;
    let usedFallback = false;
    if (!coords) {
      coords = getTripAnchorCoords(trip, field);
      usedFallback = !!coords;
    }
    if (!coords) {
      setStatus('현재 위치를 가져올 수 없어요. 위치 권한을 허용했는지 확인하거나 상호를 직접 입력해 주세요.', true);
      finishLoading();
      return;
    }

    setStatus(
      usedFallback
        ? `현재 위치를 가져오지 못해 이 기록의 ${fieldLabel} 좌표 주변에서 상호를 찾는 중…`
        : '주변 상호를 찾는 중…'
    );

    // 2) Kakao Places 주변 상호 수집
    await initKakaoSdk();
    if (isStale()) return;
    if (!window.kakao?.maps?.services) {
      setStatus('지도 서비스(Kakao)를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 앱을 새로고침해 다시 시도해 주세요.', true);
      finishLoading();
      return;
    }

    let radius = NEARBY_PLACE_RADIUS_FIRST;
    let results = await collectNearbyPlaces(coords.lat, coords.lng, radius);
    if (isStale()) return;

    // 반경 150m 결과가 너무 적으면 300m로 한 번 확장
    if (results.length < 4) {
      radius = NEARBY_PLACE_RADIUS_EXPANDED;
      const expanded = await collectNearbyPlaces(coords.lat, coords.lng, radius);
      if (isStale()) return;
      const seen = new Set(results.map((item) => item.id || item.place_name));
      expanded.forEach((item) => {
        if (!seen.has(item.id || item.place_name)) results.push(item);
      });
      results.sort((a, b) => a.distance - b.distance);
    }

    // 3) 도로명주소 건물명도 있으면 후보에 추가
    const building = await kakaoBuildingNameNear(coords.lat, coords.lng);
    if (isStale()) return;
    if (building && isUsefulBuildingName(building.place_name) && !results.some((item) => item.place_name === building.place_name)) {
      results.unshift({
        id: 'building-name',
        place_name: building.place_name,
        category: '건물명',
        categoryName: '',
        distance: 0
      });
    }

    results = results.slice(0, NEARBY_PLACE_MAX_ITEMS);
    if (!results.length) {
      setStatus(`${usedFallback ? `이 기록의 ${fieldLabel} 좌표` : '현재 위치'} 주변 ${radius}m 안에서 상호를 찾지 못했어요. 상호를 직접 입력해 주세요.`, true);
      finishLoading();
      return;
    }

    nearbyPlaceResults = results;
    statusEl.classList.remove('error');
    statusEl.textContent = usedFallback
      ? `현재 위치를 가져오지 못해 이 기록의 ${fieldLabel} 좌표 기준으로 찾았어요 (반경 ${radius}m). 누르면 입력창에 채워집니다.`
      : `현재 위치 주변 상호 ${results.length}곳 (반경 ${radius}m). 누르면 입력창에 채워집니다.`;
    renderNearbyPlaceList();
    finishLoading();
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
    resetNearbyPlacePicker();
    document.getElementById('placeEditModal').classList.add('hidden');
    editingPlaceCtx = null;
    renderAll();
    showToast(clearToOriginal ? '원래 주소로 복원했습니다.' : '장소명을 저장했습니다.');
  }

  // ==================== Native & Browser Live Drive Control ====================
  // 새 APK(v1.0.46+)의 네이티브 스냅샷에는 paused 필드가 있다. 구 APK(v1.0.45 이하) 스냅샷에는
  // 없으므로 그 경우 일시정지 버튼을 숨겨 기존 동작(항상 기록)을 그대로 유지한다.
  let nativePauseSupported = true;
  // v1.0.50: 자동 재개(autoResumed 필드)를 지원하는 네이티브인지. 구 APK(v1.0.49 이하)에는 없으므로 힌트를 숨긴다.
  let nativeAutoResumeSupported = true;

  function isPauseSupported() {
    return !nativePlugin() || nativePauseSupported;
  }

  function isAutoResumeSupported() {
    // 자동 재개는 네이티브(v1.0.50+)에서만 동작한다. 브라우저 기록·구 APK에서는 힌트를 숨긴다.
    return !!nativePlugin() && nativeAutoResumeSupported;
  }

  function updateLiveBannerUI() {
    const banner = document.getElementById('liveBanner');
    if (!liveState.active) {
      banner.classList.add('hidden');
      banner.classList.remove('paused');
      return;
    }
    banner.classList.remove('hidden');
    const paused = Boolean(liveState.paused);
    banner.classList.toggle('paused', paused);

    const titleEl = document.getElementById('liveBannerTitle');
    const badgeEl = document.getElementById('livePausedBadge');
    const hintEl = document.getElementById('livePausedHint');
    if (titleEl) {
      titleEl.textContent = liveState.source === 'bluetooth' ? '🔵 차량 블루투스 자동 주행 기록 중' : '🚗 주행 기록 중';
      titleEl.classList.toggle('hidden', paused);
    }
    if (badgeEl) badgeEl.classList.toggle('hidden', !paused);
    // v1.0.50: 일시정지 중에는 20km/h 이상 주행 시 자동 재개된다는 힌트를 함께 보여 준다
    // (자동 재개를 지원하지 않는 구 APK·브라우저 기록에서는 숨긴다)
    if (hintEl) hintEl.classList.toggle('hidden', !(paused && isAutoResumeSupported()));

    const pauseBtn = document.getElementById('btnPauseLive');
    if (pauseBtn) {
      pauseBtn.classList.toggle('hidden', !isPauseSupported());
      pauseBtn.textContent = paused ? '▶ 재개' : '⏸ 일시정지';
      pauseBtn.classList.toggle('resume', paused);
      pauseBtn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    }

    const speedKmh = paused ? 0 : Math.round(liveState.currentSpeedKmh || 0);
    document.getElementById('liveBannerStats').textContent =
      `${Number(liveState.distanceKm || 0).toFixed(2)} km · ${formatClockMMSS(liveState.elapsedSec)} · ${speedKmh} km/h`;
  }

  function computeBrowserElapsedSec() {
    if (!liveState.startTimeMs) return 0;
    const refEnd = liveState.paused && liveState.pausedAtMs ? liveState.pausedAtMs : Date.now();
    const pausedMs = Number(liveState.pausedMs || 0);
    return Math.max(0, Math.round((refEnd - liveState.startTimeMs - pausedMs) / 1000));
  }

  async function togglePauseDrive() {
    if (!liveState.active) return;
    const np = nativePlugin();
    const next = !liveState.paused;

    if (np) {
      if (!isPauseSupported()) {
        showToast('최신 앱(v1.0.46)을 설치하면 일시정지를 사용할 수 있습니다.');
        return;
      }
      try {
        const res = await np.setDrivePaused({ paused: next });
        if (res && res.applied === false) {
          liveState.active = false;
          liveState.paused = false;
          updateLiveBannerUI();
          showToast('주행 기록이 이미 종료되었습니다.');
          return;
        }
      } catch (e) {
        showToast('일시정지 전환 오류: ' + (e?.message || e));
        return;
      }
    } else if (next) {
      pauseBrowserFallbackDrive();
    } else {
      resumeBrowserFallbackDrive();
    }

    liveState.paused = next;
    if (next) liveState.currentSpeedKmh = 0;
    updateLiveBannerUI();
    showToast(next ? (isAutoResumeSupported() ? '주행을 일시정지했습니다. 20km/h 이상 주행하면 자동으로 재개돼요.' : '주행을 일시정지했습니다. 재개를 누르면 이어서 기록합니다.') : '주행을 재개했습니다.');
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
        liveState.paused = false;
        liveState.source = 'manual';
        liveState.startTimeMs = Date.now();
        liveState.elapsedSec = 0;
        liveState.distanceKm = 0;
        liveState.currentSpeedKmh = 0;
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

  function startBrowserFallbackWatch() {
    if (liveState.browserWatchId !== null) {
      try { navigator.geolocation.clearWatch(liveState.browserWatchId); } catch {}
      liveState.browserWatchId = null;
    }
    liveState.browserWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!liveState.active || liveState.paused) return;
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
        handleGasStationStopCheck(nextPt.lat, nextPt.lng, check.speedKmh, liveState.source);
      },
      (err) => console.warn('Geolocation error:', err.message),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 }
    );
  }

  function pauseBrowserFallbackDrive() {
    if (!liveState.active || liveState.paused) return;
    liveState.paused = true;
    liveState.pausedAtMs = Date.now();
    if (liveState.browserWatchId !== null) {
      try { navigator.geolocation.clearWatch(liveState.browserWatchId); } catch {}
      liveState.browserWatchId = null;
    }
    liveState.currentSpeedKmh = 0;
    liveState.elapsedSec = computeBrowserElapsedSec();
    updateLiveBannerUI();
  }

  function resumeBrowserFallbackDrive() {
    if (!liveState.active || !liveState.paused) return;
    const now = Date.now();
    liveState.pausedMs = Number(liveState.pausedMs || 0) + Math.max(0, now - (liveState.pausedAtMs || now));
    liveState.pausedAtMs = 0;
    liveState.paused = false;
    // 재개 직후 첫 좌표는 거리 계산 없이 새 기준점(origin)으로 삼는다 (일시정지 동안 위치가 달라져도 직선 점프 없음)
    liveState.lastBrowserPt = null;
    liveState.elapsedSec = computeBrowserElapsedSec();
    startBrowserFallbackWatch();
    updateLiveBannerUI();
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
    liveState.paused = false;
    liveState.pausedAtMs = 0;
    liveState.pausedMs = 0;
    liveState.distanceKm = 0;
    liveState.odoSyncOffsetKm = 0;
    liveState.currentSpeedKmh = 0;
    liveState.maxSpeedKmh = 0;
    liveState.points = [];
    liveState.lastBrowserPt = null;

    liveState.browserTimerId = setInterval(() => {
      liveState.elapsedSec = computeBrowserElapsedSec();
      updateLiveBannerUI();
    }, 1000);

    startBrowserFallbackWatch();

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
    liveState.browserTimerId = null;
    liveState.active = false;

    const endMs = Date.now();
    // 일시정지 중이면 진행 중이던 일시정지 구간까지 합산해 주행 시간에서 제외한다.
    const finalPausedMs = Number(liveState.pausedMs || 0) +
      (liveState.paused && liveState.pausedAtMs ? Math.max(0, endMs - liveState.pausedAtMs) : 0);
    const durSec = Math.max(1, Math.round((endMs - liveState.startTimeMs - finalPausedMs) / 1000));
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
        pausedMs: finalPausedMs,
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
    liveState.paused = false;
    liveState.pausedAtMs = 0;
    liveState.pausedMs = 0;
    updateLiveBannerUI();
    renderAll();
  }

  async function ingestTrip(trip) {
    if (!trip || !trip.id) return;
    const idx = store.trips.findIndex((t) => t.id === trip.id);
    if (idx >= 0) {
      store.trips[idx] = mergeTripObjects(store.trips[idx], trip);
    } else {
      store.trips.unshift(trip);
      const distKm = Number(trip.distanceKm || 0);
      const alreadySyncedKm = Number(liveState.odoSyncOffsetKm || 0);
      const addKm = Math.max(0, distKm - alreadySyncedKm);
      liveState.odoSyncOffsetKm = 0;
      if (addKm > 0 && !String(trip.id).startsWith('demo-')) {
        const baseExact = Number(store.car.odometerExact ?? store.car.odometer ?? 0);
        const nextExact = Math.round((baseExact + addKm) * 100) / 100;
        store.car.odometerExact = nextExact;
        store.car.odometer = Math.round(nextExact);
        store.car.odometerUpdatedDate = trip.date || toDateKey(new Date());
        store.car.updatedAt = Date.now();
      }
    }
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

      // Sync fuel/place stop alert switch to native background detector
      try {
        if (typeof np.setFuelStationAlertEnabled === 'function') {
          await np.setFuelStationAlertEnabled({ enabled: settings.fuelStationAlertEnabled !== false });
        }
      } catch {}

      // Listen for live updates & trip finished events from DriveTrackingService
      np.addListener('liveUpdate', (snap) => {
        if (snap && !Object.prototype.hasOwnProperty.call(snap, 'paused')) nativePauseSupported = false;
        if (snap && !Object.prototype.hasOwnProperty.call(snap, 'autoResumed')) nativeAutoResumeSupported = false;
        liveState.active = Boolean(snap.active);
        liveState.paused = Boolean(snap.paused);
        liveState.pausedMs = Number(snap.pausedMs || 0);
        liveState.elapsedSec = snap.elapsedSec || 0;
        liveState.distanceKm = snap.distanceKm || 0;
        liveState.currentSpeedKmh = snap.currentSpeedKmh || 0;
        liveState.maxSpeedKmh = snap.maxSpeedKmh || 0;
        liveState.source = snap.source || 'manual';
        if (Array.isArray(snap.points) && snap.points.length) {
          const last = snap.points[snap.points.length - 1];
          if (Array.isArray(last) && last.length >= 2) {
            liveState.lastNativePt = { lat: Number(last[0]), lng: Number(last[1]), speedKmh: Number(snap.currentSpeedKmh || 0) };
            handleGasStationStopCheck(liveState.lastNativePt.lat, liveState.lastNativePt.lng, liveState.lastNativePt.speedKmh, liveState.source);
          }
        }
        updateLiveBannerUI();
        // v1.0.50: 네이티브가 20km/h 이상을 감지해 일시정지를 자동으로 해제했을 때만 토스트로 알린다.
        // (구 APK 스냅샷에는 autoResumed 필드가 없으므로 undefined → 표시하지 않음)
        if (snap && snap.autoResumed === true) {
          liveState.paused = false;
          updateLiveBannerUI();
          showToast('20km/h 이상 감지되어 주행 기록을 자동으로 재개했어요');
        }
        const manualBtn = document.getElementById('btnManualDrive');
        if (manualBtn) {
          manualBtn.textContent = liveState.active ? '■ 주행 종료' : '▶ 수동 주행 시작';
          manualBtn.className = liveState.active ? 'btn-danger btn-sm' : 'btn-primary btn-sm';
        }
      });

      np.addListener('tripFinished', async (data) => {
        liveState.active = false;
        liveState.paused = false;
        liveState.pausedMs = 0;
        resetGasStationStopState();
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
      if (status && !Object.prototype.hasOwnProperty.call(status, 'paused')) nativePauseSupported = false;
      if (status && !Object.prototype.hasOwnProperty.call(status, 'autoResumed')) nativeAutoResumeSupported = false;
      if (status?.active) {
        liveState.active = true;
        liveState.paused = Boolean(status.paused);
        liveState.pausedMs = Number(status.pausedMs || 0);
        liveState.elapsedSec = status.elapsedSec || 0;
        liveState.distanceKm = status.distanceKm || 0;
        liveState.currentSpeedKmh = status.currentSpeedKmh || 0;
        liveState.source = status.source || 'bluetooth';
        updateLiveBannerUI();
      } else {
        updateLiveBannerUI();
      }

      // Pull any trips & hi-pass notifications recorded while the app was closed
      np.addListener('hipassDetected', async (data) => {
        if (data?.item) {
          ingestHipassOtherLog(data.item);
          if (typeof np.acknowledgePendingHipassLogs === 'function') {
            await np.acknowledgePendingHipassLogs({ ids: [data.item.id] });
          }
        }
      });
      np.addListener('placeAlertDetected', (data) => {
        handleNativePlaceAlertDetected(data);
      });
      np.addListener('placeAlertTapped', () => {
        consumePendingPlaceAlertAndOpen();
      });
      np.addListener('openActionTapped', () => {
        consumePendingOpenActionAndOpen();
      });
      await pullPendingNativeTrips();
      await pullPendingNativeHipassLogs();
      await syncNativePlaceAlertState();
      await consumePendingPlaceAlertAndOpen();
      await consumePendingOpenActionAndOpen();
      syncCareNotificationsToNative(true);
    } catch (e) {
      console.warn('[DriveLog] Native init warning:', e);
    }
  }

  function isRecentDuplicateLog(list, cost, createdMs) {
    return (list || []).some((x) => {
      const sameCost = Math.abs(Number(x.totalCost || 0) - Number(cost || 0)) < 1;
      const closeTime = Math.abs(Number(x.createdAt || 0) - Number(createdMs || Date.now())) <= 30 * 60 * 1000;
      return sameCost && closeTime;
    });
  }

  function ingestHipassOtherLog(item) {
    if (!item || !item.id || Number(item.totalCost || 0) <= 0) return false;
    const cat = item.category || 'other';
    const cost = Number(item.totalCost);
    const createdAt = Number(item.createdAt || Date.now());
    const date = item.date || toDateKey(new Date(createdAt));
    const memo = item.memo || '결제 알림 자동 인식';

    if (cat === 'fuel') {
      if ((store.fuelLogs || []).some((f) => f.id === item.id) || isRecentDuplicateLog(store.fuelLogs, cost, createdAt)) return false;
      store.fuelLogs.push({
        id: item.id,
        date,
        stationName: item.title || '주유소',
        totalCost: cost,
        pricePerLiter: 0,
        liters: 0,
        odometer: getEffectiveCarOdometer(),
        memo,
        createdAt
      });
      saveStore();
      renderAll();
      showToast(`⛽ ${item.title || '주유'} ${formatKRW(cost)}이(가) 자동 기록되었습니다.`);
      return true;
    }

    if (cat === 'maint') {
      if ((store.maintenanceLogs || []).some((m) => m.id === item.id) || isRecentDuplicateLog(store.maintenanceLogs, cost, createdAt)) return false;
      store.maintenanceLogs.push({
        id: item.id,
        date,
        shopName: item.title || '정비소',
        items: ['정비'],
        totalCost: cost,
        odometer: getEffectiveCarOdometer(),
        memo,
        createdAt
      });
      saveStore();
      renderAll();
      showToast(`🔧 ${item.title || '정비'} ${formatKRW(cost)}이(가) 자동 기록되었습니다.`);
      return true;
    }

    if (cat === 'wash') {
      if ((store.washLogs || []).some((w) => w.id === item.id) || isRecentDuplicateLog(store.washLogs, cost, createdAt)) return false;
      store.washLogs.push({
        id: item.id,
        date,
        shopName: item.title || '세차장',
        items: ['세차'],
        totalCost: cost,
        odometer: getEffectiveCarOdometer(),
        memo,
        createdAt
      });
      saveStore();
      renderAll();
      showToast(`🫧 ${item.title || '세차'} ${formatKRW(cost)}이(가) 자동 기록되었습니다.`);
      return true;
    }

    if ((store.otherLogs || []).some((o) => o.id === item.id) || isRecentDuplicateLog(store.otherLogs, cost, createdAt)) return false;
    store.otherLogs.push({
      id: item.id,
      date,
      title: item.title || '통행료·하이패스',
      totalCost: cost,
      memo,
      createdAt
    });
    saveStore();
    renderAll();
    const isParking = String(item.title || '').includes('주차');
    const icon = isParking ? '🅿️' : String(item.title || '').includes('하이패스') ? '🛣️' : '🧾';
    showToast(`${icon} ${item.title || '자동 지출'} ${formatKRW(cost)}이(가) 기타 지출에 자동 기록되었습니다.`);
    return true;
  }

  async function pullPendingNativeHipassLogs() {
    const np = nativePlugin();
    if (!np || typeof np.getPendingHipassLogs !== 'function') return;
    try {
      const res = await np.getPendingHipassLogs();
      const items = Array.isArray(res?.items) ? res.items : [];
      if (!items.length) return;
      const ackIds = [];
      items.forEach((it) => {
        if (it?.id) {
          ingestHipassOtherLog(it);
          ackIds.push(it.id);
        }
      });
      if (ackIds.length && typeof np.acknowledgePendingHipassLogs === 'function') {
        await np.acknowledgePendingHipassLogs({ ids: ackIds });
      }
    } catch {}
  }

  // ==================== Native Place Stop Alert Bridge (주유소·정비소·세차장) ====================
  // 네이티브 DriveTrackingService가 앱이 꺼져 있어도 정차를 감지해 상단 알림을 띄우고,
  // 15분 쿨다운을 DrivePrefs로 공유해 인앱 프롬프트(gasStationPromptModal)와 중복되지 않게 한다.
  const PLACE_ALERT_COOLDOWN_MS = 15 * 60 * 1000;

  async function syncNativePlaceAlertState() {
    const np = nativePlugin();
    if (!np || typeof np.getPlaceAlertState !== 'function') return;
    try {
      const st = await np.getPlaceAlertState();
      const lastTs = Number(st?.lastTs || 0);
      if (lastTs > 0) {
        const cooldownMs = Number(st?.cooldownMs || PLACE_ALERT_COOLDOWN_MS);
        gasPromptCooldownUntil = Math.max(gasPromptCooldownUntil, lastTs + cooldownMs);
      }
    } catch {}
  }

  function handleNativePlaceAlertDetected(data) {
    const ts = Number(data?.ts || Date.now());
    if (Number.isFinite(ts) && ts > 0) {
      gasPromptCooldownUntil = Math.max(gasPromptCooldownUntil, ts + PLACE_ALERT_COOLDOWN_MS);
    }
    gasStopAnchor = null;
  }

  async function consumePendingPlaceAlertAndOpen() {
    const np = nativePlugin();
    if (!np || typeof np.consumePendingPlaceAlert !== 'function') return;
    try {
      const res = await np.consumePendingPlaceAlert();
      const alert = res?.alert;
      if (!alert || !alert.type) return;
      openLogModalForPlace({
        type: alert.type,
        name: alert.name || '',
        date: alert.date || '',
        ts: Number(alert.ts || Date.now()),
        lat: Number(alert.lat || 0),
        lng: Number(alert.lng || 0)
      });
    } catch {}
  }

  // ==================== Native Open Action Bridge (신한카드 명세서 → 하이패스 등록) ====================
  // DriveNotificationListener가 띄운 '신한카드 간편 모바일 명세서' 알림을 탭하면 MainActivity가
  // open_tab=ledger / open_action=add_other_hipass 를 pending으로 보관하고, 웹이 이를 소비해
  // 차계부 → 기타 등록 모달(항목명 '통행료·하이패스' 프리필)을 바로 연다.
  // 구 APK(consumePendingOpenAction 없음)·일반 브라우저 실행에는 아무 영향이 없다.
  const NATIVE_OPEN_TAB_MAP = { ledger: 'car', car: 'car', care: 'care' };

  function handleNativeOpenAction(action) {
    if (!action || typeof action !== 'object') return;
    const rawTab = String(action.open_tab || '').trim();
    const openAction = String(action.open_action || '').trim();
    const mappedTab = NATIVE_OPEN_TAB_MAP[rawTab];
    if (mappedTab === 'car' && openAction === 'add_other_hipass') {
      openOtherModalForHipassNotice();
    } else if (mappedTab === 'care') {
      openCareTabFromNative();
    }
  }

  // v1.0.49: 소모품·케어 푸시 알림 탭 → 케어알림 탭으로 바로 이동
  function openCareTabFromNative() {
    activeTab = 'care';
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
    document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === `tab-${activeTab}`));
    renderCareTab();
    const mainEl = document.getElementById('appMain');
    if (mainEl) mainEl.scrollTop = 0;
    try { window.scrollTo(0, 0); } catch (_) {}
  }

  function openOtherModalForHipassNotice() {
    activeTab = 'car';
    carSubTab = 'other';
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
    document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === `tab-${activeTab}`));
    renderCarTab();
    const mainEl = document.getElementById('appMain');
    if (mainEl) mainEl.scrollTop = 0;
    const modal = document.getElementById('otherModal');
    if (!modal || !modal.classList.contains('hidden')) return;
    openOtherModal(null);
    const titleInput = document.getElementById('otherTitleInput');
    if (titleInput && !titleInput.value.trim()) titleInput.value = '통행료·하이패스';
    const costInput = document.getElementById('otherCostInput');
    if (costInput) { try { costInput.focus(); } catch (_) {} }
    showToast('신한카드 명세서 도착 — 하이패스 사용내역을 등록해 주세요.');
  }

  async function consumePendingOpenActionAndOpen() {
    const np = nativePlugin();
    if (!np || typeof np.consumePendingOpenAction !== 'function') return;
    try {
      const res = await np.consumePendingOpenAction();
      if (res?.action) handleNativeOpenAction(res.action);
    } catch {}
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
      scheduleAutoBackupCheck(600);
    } catch (e) {
      console.warn('[DriveLog] pullPendingNativeTrips failed:', e);
    }
  }

  // ==================== Settings Modal Logic (BT / Permissions / Backup / GPX) ====================
  async function openSettingsModal() {
    document.getElementById('chkAutoBtTracking').checked = settings.autoBtTracking;
    const careChk = document.getElementById('chkCareNotifEnabled');
    if (careChk) careChk.checked = settings.careNotifEnabled !== false;
    const fuelAlertChk = document.getElementById('chkFuelStationAlert');
    if (fuelAlertChk) fuelAlertChk.checked = settings.fuelStationAlertEnabled !== false;
    const opinetInput = document.getElementById('opinetApiKeyInput');
    if (opinetInput) opinetInput.value = settings.opinetApiKey || '';
    document.getElementById('settingsSelectedBt').textContent = settings.targetBtAddress
      ? `${settings.targetBtName} (${settings.targetBtAddress})`
      : '미지정';
    document.getElementById('btDeviceList').classList.add('hidden');
    document.getElementById('btnLoadPairedBt').textContent = '페어링 목록';
    renderSettingsCustomAlerts();
    editingPlaceTagIndex = -1;
    setPlaceTagError('');
    renderSettingsPlaceTags();
    applyTheme();
    applyFontScale();
    updateAutoBackupSettingsUI();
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
      setBadge('permHipass', false);
      return;
    }

    try {
      const st = await np.checkPermissionsStatus();
      setBadge('permFine', st.fineLocation);
      setBadge('permBg', st.backgroundLocation);
      setBadge('permBt', st.bluetoothConnect);
      setBadge('permNotif', st.postNotifications);
      setBadge('permBattery', st.batteryOptimizationIgnored);
      setBadge('permHipass', Boolean(st.notificationListener));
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
  function buildBackupPayload() {
    return {
      app: 'drivelog',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      trips: store.trips
    };
  }

  function exportBackupJson() {
    const payload = buildBackupPayload();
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
          renderPlaceAliasChips();
          renderSettingsPlaceTags();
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

  /* ---------- 매월 1일 자동 백업 (Download/DriveLog/drivelog-latest-backup.json 덮어쓰기) ----------
     · Asia/Seoul 기준 YYYY-MM 이 localStorage 의 drivelog_lastAutoBackupMonth 와 다를 때
       앱 실행 · 포그라운드 복귀 · 데이터 로드 완료 시 조용히 1회 자동 백업(월 1회)
     · 실제 주행기록이 1건 이상 있을 때만 실행 — 기본 빈 car(내 자동차·0km)와 빈 trips 는 절대 덮어쓰지 않는다
     · 성공 시에만 lastAutoBackupMonth = YYYY-MM 저장 + 은은한 완료 토스트
     · 네이티브 플러그인(DriveLogNative.saveBackupOverwrite)이 없거나 구 APK 면 수동 버튼은 일반 다운로드로 폴백 */
  const AUTO_BACKUP_FOLDER = 'DriveLog';
  const AUTO_BACKUP_FILE = 'drivelog-latest-backup.json';
  const AUTO_BACKUP_PATH = `Download/${AUTO_BACKUP_FOLDER}/${AUTO_BACKUP_FILE}`;
  const AUTO_BACKUP_MONTH_KEY = 'drivelog_lastAutoBackupMonth';
  const AUTO_BACKUP_ON_KEY = 'drivelog_autoBackupMonthly';
  const AUTO_BACKUP_INFO_KEY = 'drivelog_lastAutoBackupInfo';
  let autoBackupRunning = false;
  let autoBackupCheckTimer = null;
  let nativeBackupUnavailable = false;

  function seoulYearMonth(date = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' }).formatToParts(date);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      if (y && m) return `${y}-${m}`;
    } catch {}
    const k = new Date(date.getTime() + 9 * 3600 * 1000);
    return `${k.getUTCFullYear()}-${String(k.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  function isAutoBackupEnabled() {
    try { return localStorage.getItem(AUTO_BACKUP_ON_KEY) !== '0'; } catch { return true; }
  }
  function setAutoBackupEnabled(on) {
    try { localStorage.setItem(AUTO_BACKUP_ON_KEY, on ? '1' : '0'); } catch {}
  }
  function getLastAutoBackupMonth() {
    try { return localStorage.getItem(AUTO_BACKUP_MONTH_KEY) || ''; } catch { return ''; }
  }
  function setLastAutoBackupMonth(ym) {
    try { localStorage.setItem(AUTO_BACKUP_MONTH_KEY, ym); } catch {}
  }
  function getLastAutoBackupInfo() {
    try { return JSON.parse(localStorage.getItem(AUTO_BACKUP_INFO_KEY) || 'null'); } catch { return null; }
  }
  function saveLastAutoBackupInfo(obj) {
    try { localStorage.setItem(AUTO_BACKUP_INFO_KEY, JSON.stringify(obj)); } catch {}
  }
  function formatBackupStamp(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    try {
      return new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).format(d);
    } catch { return d.toLocaleString('ko-KR'); }
  }
  function nativeBackupPlugin() {
    if (nativeBackupUnavailable) return null;
    const np = nativePlugin();
    if (!np || typeof np.saveBackupOverwrite !== 'function') return null;
    return np;
  }
  // 실제 기록이 1건 이상 있는지 — 기본 빈 car(내 자동차·0km) + 빈 trips + 빈 로그는 백업 금지
  function hasRealDriveData() {
    const trips = Array.isArray(store.trips) ? store.trips : [];
    if (trips.some((t) => t && !String(t.id || '').startsWith('demo-'))) return true;
    try {
      if (!isDefaultEmptyCarObj(buildLocalCarPayloadObj())) return true;
    } catch {}
    if (Number(store.car?.odometer || 0) > 0) return true;
    return ['fuelLogs', 'maintenanceLogs', 'washLogs', 'otherLogs', 'customAlerts']
      .some((k) => Array.isArray(store[k]) && store[k].length > 0);
  }
  function updateAutoBackupSettingsUI() {
    const chk = document.getElementById('chkAutoBackupMonthly');
    if (chk) chk.checked = isAutoBackupEnabled();
    const infoEl = document.getElementById('autoBackupLastInfo');
    if (!infoEl) return;
    const info = getLastAutoBackupInfo();
    const lines = [];
    if (info && info.at) {
      const label = info.trigger === 'manual' ? '최근 수동 백업' : '최근 자동 백업';
      lines.push(`${label}: ${formatBackupStamp(info.at)} · ${info.path || AUTO_BACKUP_PATH}`);
    } else {
      lines.push('최근 자동 백업 기록이 아직 없어요.');
    }
    if (!nativeBackupPlugin()) {
      lines.push('이 환경에서는 [지금 JSON 덮어쓰기 백업]을 누르면 일반 다운로드로 저장돼요. (Android APK에서 Download/DriveLog 덮어쓰기 지원)');
    } else if (!isAutoBackupEnabled()) {
      lines.push('매월 1일 자동 백업이 꺼져 있어요.');
    }
    infoEl.textContent = lines.join(' ');
  }
  // 네이티브 Download/DriveLog/ 고정 파일명 덮어쓰기 저장 (플러그인 1회 호출)
  async function writeNativeBackup(trigger) {
    const np = nativeBackupPlugin();
    if (!np || autoBackupRunning || !hasRealDriveData()) return false;
    autoBackupRunning = true;
    try {
      const jsonText = JSON.stringify(buildBackupPayload(), null, 2);
      JSON.parse(jsonText); // 유효한 JSON 인지 확인
      const res = await np.saveBackupOverwrite({ folder: AUTO_BACKUP_FOLDER, fileName: AUTO_BACKUP_FILE, content: jsonText });
      const ok = !!(res && (res.ok === true || res.ok === 'true'));
      if (ok) {
        saveLastAutoBackupInfo({ at: new Date().toISOString(), path: (res && res.path) || AUTO_BACKUP_PATH, trigger, month: seoulYearMonth() });
        updateAutoBackupSettingsUI();
      }
      return ok;
    } catch (e) {
      const msg = String(e?.message || e || '');
      if (/not implemented|not found|UNIMPLEMENTED/i.test(msg)) nativeBackupUnavailable = true;
      return false;
    } finally {
      autoBackupRunning = false;
    }
  }
  async function maybeRunMonthlyAutoBackup() {
    if (!nativeBackupPlugin()) return false;
    if (!isAutoBackupEnabled()) return false;
    if (autoBackupRunning) return false;
    if (!hasRealDriveData()) return false;
    const ym = seoulYearMonth();
    if (getLastAutoBackupMonth() === ym) return false;
    const ok = await writeNativeBackup('monthly');
    if (ok) {
      setLastAutoBackupMonth(ym);
      showToast(`매월 1일 자동 백업 완료 · ${AUTO_BACKUP_PATH}`, 3800);
    }
    return ok;
  }
  function scheduleAutoBackupCheck(delay = 700) {
    if (autoBackupCheckTimer) clearTimeout(autoBackupCheckTimer);
    autoBackupCheckTimer = setTimeout(() => {
      autoBackupCheckTimer = null;
      maybeRunMonthlyAutoBackup();
    }, delay);
  }
  function triggerLatestBackupDownload(jsonText) {
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = AUTO_BACKUP_FILE;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(`브라우저 다운로드로 ${AUTO_BACKUP_FILE} 저장을 요청했습니다.`);
  }
  async function runManualBackupOverwrite() {
    if (!hasRealDriveData()) {
      showToast('백업할 주행기록이 없어요. 기록이 생긴 뒤에 백업해 주세요.');
      return false;
    }
    if (!nativeBackupPlugin()) {
      triggerLatestBackupDownload(JSON.stringify(buildBackupPayload(), null, 2));
      return true;
    }
    if (autoBackupRunning) {
      showToast('백업이 이미 진행 중이에요.');
      return false;
    }
    const ok = await writeNativeBackup('manual');
    if (ok) showToast(`지금 JSON 덮어쓰기 백업 완료 · ${AUTO_BACKUP_PATH}`, 3800);
    else if (nativeBackupUnavailable) triggerLatestBackupDownload(JSON.stringify(buildBackupPayload(), null, 2));
    else showToast('백업 파일을 저장하지 못했어요. 저장 공간을 확인해 주세요.');
    return ok;
  }

  // ==================== Firebase Real-Time Sync (harutodo-bf5c7) ====================
  let fbApp = null;
  let fbAuth = null;
  let fbDb = null;
  let fbUser = null;
  let fbReady = false;
  let fbApplyingRemote = false;
  let fbSaving = false;
  let fbPendingPushAgain = false;
  let fbLastPushStatus = '';
  let fbSyncTimer = null;
  let fbUnsubs = [];
  let fbSyncedTrips = new Map();
  let fbSyncedMetaJson = '';
  let fbSyncedCarJson = '';
  // Firestore 첫 스냅샷이 도착하기 전에는 절대 meta/car 를 덮어쓰지 않는다(레이스 컨디션 방지)
  let fbMetaLoaded = false;
  let fbCarLoaded = false;
  let fbPendingDeleted = new Set(loadJSON(FB_DELETED_KEY, []));

  function hasMeaningfulCarData(obj) {
    if (!obj || typeof obj !== 'object') return false;
    const c = obj.car || {};
    if (Number(c.odometer) > 0) return true;
    return ['fuelLogs', 'maintenanceLogs', 'washLogs', 'otherLogs', 'customAlerts']
      .some((k) => Array.isArray(obj[k]) && obj[k].length > 0);
  }

  function isDefaultEmptyCarObj(obj) {
    if (!obj || typeof obj !== 'object') return false;
    const c = obj.car || {};
    const logsEmpty = ['fuelLogs', 'maintenanceLogs', 'washLogs', 'otherLogs', 'customAlerts']
      .every((k) => !Array.isArray(obj[k]) || obj[k].length === 0);
    return c.name === '내 자동차' && Number(c.odometer || 0) === 0 && logsEmpty;
  }

  function buildLocalCarPayloadObj() {
    return {
      car: store.car,
      consumables: store.consumables || [],
      fuelLogs: store.fuelLogs || [],
      maintenanceLogs: store.maintenanceLogs || [],
      washLogs: store.washLogs || [],
      otherLogs: store.otherLogs || [],
      customAlerts: store.customAlerts || []
    };
  }

  // 원격 car 스냅샷이 로컬에서 방금 수정한 car 보다 오래된 경우 로컬 car 를 유지해야 한다
  function shouldKeepLocalCarOverRemote(remoteCar) {
    if (isDefaultEmptyCarObj(buildLocalCarPayloadObj())) return false;
    const localUpdatedAt = Number(store.car?.updatedAt || 0);
    const remoteUpdatedAt = Number(remoteCar?.updatedAt || 0);
    return localUpdatedAt > remoteUpdatedAt;
  }

  function waitForCarSnapshotLoaded(timeoutMs = 4000) {
    if (fbCarLoaded) return Promise.resolve(true);
    return new Promise((resolve) => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        if (fbCarLoaded) {
          clearInterval(timer);
          resolve(true);
        } else if (Date.now() - startedAt >= timeoutMs) {
          clearInterval(timer);
          resolve(false);
        }
      }, 100);
    });
  }

  function saveFbPendingDeleted() {
    try { localStorage.setItem(FB_DELETED_KEY, JSON.stringify(Array.from(fbPendingDeleted))); } catch {}
  }

  function fbDocId(id) {
    return String(id || '').replace(/[\/.#$\[\]]/g, '_');
  }

  function updateFirebaseUI(statusText = '') {
    const dot = document.getElementById('fbStatusDot');
    const authForm = document.getElementById('fbAuthForm');
    const loggedIn = document.getElementById('fbLoggedInView');
    const emailEl = document.getElementById('fbUserEmailText');
    const detailEl = document.getElementById('fbSyncDetailText');

    const connected = Boolean(fbUser);
    if (dot) dot.className = `fb-dot ${connected ? 'online' : ''}`;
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
    if (!fbReady || !fbUser) return 'not-ready';
    if (!navigator.onLine) return 'offline';
    if (fbSaving) {
      // 저장 도중 들어온 새 변경이나 '지금 동기화' 요청은 버리지 않고, 진행 중인 저장이 끝난 뒤 한 번 더 올린다
      fbPendingPushAgain = true;
      return 'queued';
    }
    let status = 'ok';
    do {
      fbPendingPushAgain = false;
      fbSaving = true;
      updateFirebaseUI('클라우드 저장 중...');
      status = 'ok';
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
          osrmEnabled: true,
          careNotifEnabled: settings.careNotifEnabled !== false,
          fuelStationAlertEnabled: settings.fuelStationAlertEnabled !== false,
          opinetApiKey: settings.opinetApiKey || '',
          placeAliases: settings.placeAliases || [],
          placeTags: getPlaceTags()
        };
        const metaJson = JSON.stringify(metaObj);
        if (fbMetaLoaded && metaJson !== fbSyncedMetaJson) {
          ops.push({ type: 'set', ref: metaRef, data: { payload: metaJson, updatedAt: nowIso } });
          fbSyncedMetaJson = metaJson;
        }

        const carRef = uRef.collection('drivelog_car').doc('state');
        const carObj = buildLocalCarPayloadObj();
        const carJson = JSON.stringify(carObj);
        if (fbCarLoaded && carJson !== fbSyncedCarJson) {
          let prevCarObj = null;
          try { prevCarObj = fbSyncedCarJson ? JSON.parse(fbSyncedCarJson) : null; } catch {}
          if (hasMeaningfulCarData(prevCarObj) && isDefaultEmptyCarObj(carObj)) {
            // 클라우드에 차량 데이터가 있는데 로컬이 빈 기본값이면 절대 덮어쓰지 않는다
            console.warn('[DriveLog] Blocked empty default car data from overwriting cloud data.');
          } else {
            ops.push({ type: 'set', ref: carRef, data: { payload: carJson, updatedAt: nowIso } });
            fbSyncedCarJson = carJson;
          }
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
        status = 'error';
      } finally {
        fbSaving = false;
      }
      fbLastPushStatus = status;
    } while (fbPendingPushAgain && navigator.onLine);
    return status;
  }

  function startFirebaseRealtimeListeners() {
    fbUnsubs.forEach((fn) => { try { fn(); } catch {} });
    fbUnsubs = [];
    fbMetaLoaded = false;
    fbCarLoaded = false;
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
      scheduleAutoBackupCheck(700); // 클라우드 주행기록 로드 완료 후 이번 달 자동 백업 점검
    });

    // 2. Dedicated drivelog_meta listener
    const unsubMeta = uRef.collection('drivelog_meta').doc('state').onSnapshot((doc) => {
      fbMetaLoaded = true;
      if (!doc.exists) return;
      const payload = doc.data()?.payload;
      if (!payload || payload === fbSyncedMetaJson) return;
      fbApplyingRemote = true;
      try {
        const obj = JSON.parse(payload);
        settings = Object.assign(settings, obj, { osrmEnabled: true });
        fbSyncedMetaJson = payload;
        saveSettings(true);
        applyTheme();
        applyFontScale();
        renderPlaceAliasChips();
        renderSettingsPlaceTags();
      } catch {} finally {
        fbApplyingRemote = false;
      }
    });

    // 3. Dedicated drivelog_car listener (with 1-time migration from mylog/state if empty)
    let checkedMyLogMigration = false;
    const unsubCar = uRef.collection('drivelog_car').doc('state').onSnapshot(async (doc) => {
      if (!doc.exists) {
        if (!checkedMyLogMigration) {
          checkedMyLogMigration = true;
          let migrated = false;
          try {
            const mylogSnap = await uRef.collection('mylog').doc('state').get();
            if (mylogSnap.exists) {
              const md = mylogSnap.data();
              const hasRemoteCarData = (Array.isArray(md?.fuelLogs) && md.fuelLogs.length > 0)
                || (Array.isArray(md?.maintenanceLogs) && md.maintenanceLogs.length > 0)
                || (md?.car && md.car.odometer > 0);
              const hasLocalCarData = (store.fuelLogs?.length > 0) || (store.maintenanceLogs?.length > 0) || (store.car?.odometer > 0);
              if (hasRemoteCarData && !hasLocalCarData) {
                fbApplyingRemote = true;
                if (md.car) store.car = md.car;
                if (Array.isArray(md.consumables) && md.consumables.length) store.consumables = md.consumables;
                if (Array.isArray(md.fuelLogs)) store.fuelLogs = md.fuelLogs;
                if (Array.isArray(md.maintenanceLogs)) store.maintenanceLogs = md.maintenanceLogs;
                ensureCarStoreDefaults();
                saveStore(true);
                fbApplyingRemote = false;
                renderAll();
                migrated = true;
                showToast('기존 MyLog 차계부 데이터를 드라이브로그로 가져왔습니다.');
              }
            }
          } catch {}
          // mylog 마이그레이션 확인이 끝난 뒤에만 car 푸시를 허용한다
          fbCarLoaded = true
          if (migrated) pushDiffToFirebase();
          scheduleAutoBackupCheck(700);
        } else {
          fbCarLoaded = true;
        }
        return;
      }
      const payload = doc.data()?.payload;
      fbCarLoaded = true;
      if (!payload || payload === fbSyncedCarJson) return;
      let obj = null;
      try { obj = JSON.parse(payload); } catch { return; }
      if (!obj || typeof obj !== 'object') return;
      // 원격 car 가 로컬에서 방금 수정한 car 보다 오래된 스냅샷이면 로컬 car 를 유지하고,
      // fbSyncedCarJson 만 원격 값으로 맞춘 뒤 다음 push 에서 최신 로컬 car 가 올라가게 한다.
      const keepLocalCar = shouldKeepLocalCarOverRemote(obj.car);
      let preservedLocalLightCare = false;
      fbApplyingRemote = true;
      try {
        if (obj.car && !keepLocalCar) {
          // v1.0.48: 구버전 기기/예전 스냅샷의 car 에 lightCareItems 필드가 없으면 로컬 소소한 소모품 기록을 잃지 않게 유지
          const localLightCare = Array.isArray(store.car?.lightCareItems) ? store.car.lightCareItems : null;
          store.car = obj.car;
          if (localLightCare && !Array.isArray(store.car.lightCareItems)) {
            store.car = { ...store.car, lightCareItems: localLightCare };
            preservedLocalLightCare = localLightCare !== null;
          }
        }
        if (Array.isArray(obj.consumables)) store.consumables = obj.consumables;
        if (Array.isArray(obj.fuelLogs)) store.fuelLogs = obj.fuelLogs;
        if (Array.isArray(obj.maintenanceLogs)) store.maintenanceLogs = obj.maintenanceLogs;
        if (Array.isArray(obj.washLogs)) store.washLogs = obj.washLogs;
        if (Array.isArray(obj.otherLogs)) store.otherLogs = obj.otherLogs;
        if (Array.isArray(obj.customAlerts)) store.customAlerts = obj.customAlerts;
        ensureCarStoreDefaults();
        fbSyncedCarJson = payload;
        saveStore(true);
        renderAll();
      } catch {} finally {
        fbApplyingRemote = false;
      }
      if (keepLocalCar) {
        console.info('[DriveLog] Kept newer local car profile over older remote snapshot; pushing local state.');
        scheduleFirebaseSync();
      } else if (preservedLocalLightCare) {
        console.info('[DriveLog] Kept local light care items missing from remote car snapshot; pushing local state.');
        scheduleFirebaseSync();
      }
      scheduleAutoBackupCheck(700);
    });

    fbUnsubs.push(unsubTrips, unsubMeta, unsubCar);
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
          fbMetaLoaded = false;
          fbCarLoaded = false;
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
    const idxByDate = collectCalendarIndicesByDate();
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
      const tagMap = idxByDate[c.dateKey];
      const hasAny = Boolean(info || (tagMap && tagMap.size > 0));
      const isFuture = c.dateKey > todayStr;
      const cls = [
        'cal-cell',
        c.other ? 'other-month' : '',
        isFuture && !tagMap?.has('alert') ? 'future-day' : '',
        c.dateKey === todayStr ? 'today' : '',
        hasAny ? 'has-drive' : '',
        c.dateKey === peekSelectedDate ? 'selected' : ''
      ].filter(Boolean).join(' ');
      const kmText = info ? formatCalKm(info.km) : '';
      const dotsHtml = info
        ? `<div class="cal-dots">${'<span class="cal-dot"></span>'.repeat(Math.min(3, info.count))}</div><div class="cal-km-mini">${kmText}</div>`
        : '<div class="cal-dots"></div>';
      const indicesHtml = renderCalendarIndicesHtml(tagMap);
      const dayColorCls = getCalDayColorClass(c.dateKey);
      return `<div class="${cls}"><span class="cal-day-num ${dayColorCls}">${c.dayNum}</span>${dotsHtml}${indicesHtml}</div>`;
    }).join('');

    const peekDayTrips = sortTripsDesc(store.trips.filter((t) => t.date === peekSelectedDate));
    const peekTotalKm = peekDayTrips.reduce((s, t) => s + Number(t.distanceKm || 0), 0);
    const peekSummary = peekDayTrips.length ? `${peekDayTrips.length}회 · 총 ${peekTotalKm.toFixed(1)} km` : '기록 없음';
    const peekTripsHtml = peekDayTrips.length
      ? `<div class="agenda-compact-list">${peekDayTrips.slice(0, 3).map((t) => buildCompactAgendaItemHtml(t)).join('')}</div>`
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
  let carCostSwipeCtrl = null;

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
    // Bottom 5-tab navigation (re-tapping active tab resets to Today!)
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
        if (activeTab === 'car') { renderCarTab(); }
        if (activeTab === 'calendar') { renderCalendarTab(); relayoutMapSlot('calendar'); }
        if (activeTab === 'care') { renderCareTab(); }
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
    carCostSwipeCtrl = attachConnectedSwipe('carCostSwipeViewport', 'carCostSwipeTrack', 'carCostSwipePrev', 'carCostSwipeNext', {
      getPrevHtml: () => buildCarCostSnapshot(-1).bodyHtml,
      getNextHtml: () => buildCarCostSnapshot(1).bodyHtml,
      onPrev: () => stepCarCostPeriod(-1),
      onNext: () => stepCarCostPeriod(1)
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

    document.getElementById('btnSettings').addEventListener('click', openSettingsModal);
    document.getElementById('btnBtStatusPill').addEventListener('click', openSettingsModal);
    document.getElementById('btnFirebaseAccount').addEventListener('click', () => {
      document.getElementById('fbAuthError').textContent = '';
      document.getElementById('fbAccountModal').classList.remove('hidden');
    });

    // Modal close buttons & backdrop click (auto-save valid inputs on outside tap)
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => document.getElementById(btn.dataset.close)?.classList.add('hidden'));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target !== bg) return;
        tryAutoSaveModal(bg.id);
        bg.classList.add('hidden');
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
    document.getElementById('btnPauseLive')?.addEventListener('click', togglePauseDrive);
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
    document.getElementById('chkCareNotifEnabled')?.addEventListener('change', (e) => {
      settings.careNotifEnabled = e.target.checked;
      saveSettings();
      syncCareNotificationsToNative(true);
      showToast(settings.careNotifEnabled ? '소모품·케어 알림을 켰습니다.' : '소모품·케어 알림을 껐습니다.');
    });
    document.getElementById('chkFuelStationAlert')?.addEventListener('change', (e) => {
      settings.fuelStationAlertEnabled = e.target.checked;
      saveSettings();
      const np = nativePlugin();
      if (np && typeof np.setFuelStationAlertEnabled === 'function') {
        try { np.setFuelStationAlertEnabled({ enabled: settings.fuelStationAlertEnabled }); } catch {}
      }
      showToast(settings.fuelStationAlertEnabled ? '주유소 정차 자동 알림을 켰습니다.' : '주유소 정차 자동 알림을 껐습니다.');
    });
    document.getElementById('opinetApiKeyInput')?.addEventListener('change', (e) => {
      settings.opinetApiKey = e.target.value.trim();
      saveSettings();
      showToast(settings.opinetApiKey ? '오피넷 API 인증키를 저장했습니다.' : '오피넷 API 인증키를 비웠습니다.');
    });
    document.getElementById('btnSettingsAddAlert')?.addEventListener('click', () => {
      openCustomAlertModal(null);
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
    document.getElementById('btnReqHipassPerm')?.addEventListener('click', async () => {
      const np = nativePlugin();
      if (!np || typeof np.openNotificationListenerSettings !== 'function') {
        return showToast('최신 안드로이드 APK 앱에서 실행해 주세요.');
      }
      await np.openNotificationListenerSettings();
      showToast('알림 접근 권한 화면에서 [드라이브로그]를 허용해 주세요.');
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
    const chkAutoBackupMonthly = document.getElementById('chkAutoBackupMonthly');
    if (chkAutoBackupMonthly) {
      chkAutoBackupMonthly.addEventListener('change', async () => {
        setAutoBackupEnabled(chkAutoBackupMonthly.checked);
        if (chkAutoBackupMonthly.checked) {
          const ran = await maybeRunMonthlyAutoBackup();
          if (!ran) {
            if (!nativeBackupPlugin()) showToast('매월 1일 자동 백업을 켰어요 · Android APK에서 Download/DriveLog 덮어쓰기로 저장돼요');
            else if (!hasRealDriveData()) showToast('매월 1일 자동 백업을 켰어요 · 주행기록이 생기면 이번 달 첫 실행 때 백업해요');
            else if (getLastAutoBackupMonth() === seoulYearMonth()) showToast('매월 1일 자동 백업을 켰어요 · 이번 달 자동 백업은 이미 끝났어요');
            else showToast('매월 1일 자동 백업을 켰어요');
          }
        } else {
          showToast('매월 1일 자동 백업을 껐어요');
        }
        updateAutoBackupSettingsUI();
      });
    }
    const btnBackupOverwriteNow = document.getElementById('btnBackupOverwriteNow');
    if (btnBackupOverwriteNow) {
      btnBackupOverwriteNow.addEventListener('click', () => { runManualBackupOverwrite(); });
    }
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
    const btnRematchAllRoads = document.getElementById('btnRematchAllRoads');
    if (btnRematchAllRoads) {
      btnRematchAllRoads.addEventListener('click', rematchAllRoadsNow);
    }

    // Car Log, Care Alerts & Car Cost Stats bindings
    bindCarAndCareEvents();

    // Place alias edit modal (chips are rendered dynamically from settings.placeTags)
    renderPlaceAliasChips();
    document.getElementById('placeAliasChipRow')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-alias]');
      if (!chip) return;
      document.getElementById('placeNameInput').value = chip.dataset.alias;
    });
    document.getElementById('btnPickNearbyPlace')?.addEventListener('click', pickNearbyPlacesForModal);

    // Settings: frequently visited place tag manager
    document.getElementById('btnAddPlaceTag')?.addEventListener('click', addPlaceTagFromSettings);
    document.getElementById('placeTagNameInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addPlaceTagFromSettings();
      }
    });
    document.getElementById('btnResetPlaceTags')?.addEventListener('click', resetPlaceTagsToDefault);
    document.getElementById('placeTagEmojiRow')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-emoji]');
      if (!btn) return;
      const iconInput = document.getElementById('placeTagIconInput');
      if (iconInput) iconInput.value = btn.dataset.emoji;
    });
    document.getElementById('settingsPlaceTagList')?.addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-tag-edit]');
      if (editBtn) {
        editingPlaceTagIndex = Number(editBtn.dataset.tagEdit);
        setPlaceTagError('');
        renderSettingsPlaceTags();
        document.querySelector(`[data-tag-edit-name="${editingPlaceTagIndex}"]`)?.focus();
        return;
      }
      const delBtn = e.target.closest('[data-tag-del]');
      if (delBtn) {
        deletePlaceTag(Number(delBtn.dataset.tagDel));
        return;
      }
      const saveBtn = e.target.closest('[data-tag-save]');
      if (saveBtn) {
        savePlaceTagEdit(Number(saveBtn.dataset.tagSave));
        return;
      }
      const cancelBtn = e.target.closest('[data-tag-cancel]');
      if (cancelBtn) {
        editingPlaceTagIndex = -1;
        setPlaceTagError('');
        renderSettingsPlaceTags();
      }
    });
    document.getElementById('settingsPlaceTagList')?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const nameInput = e.target.closest('[data-tag-edit-name]');
      if (!nameInput) return;
      e.preventDefault();
      savePlaceTagEdit(Number(nameInput.dataset.tagEditName));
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
      if (!fbReady || !fbUser) {
        showToast('Firebase 로그인 후 동기화할 수 있습니다.');
        return;
      }
      if (!navigator.onLine) {
        showToast('오프라인 상태여서 저장만 되었습니다.');
        return;
      }
      clearTimeout(fbSyncTimer);
      fbSyncTimer = null;
      // 첫 car 스냅샷이 아직 도착하지 않았다면 updatedAt 비교가 끝난 뒤에 올려야 원격 옛 값으로 되돌아가지 않는다
      if (!fbCarLoaded) {
        const loaded = await waitForCarSnapshotLoaded(4000);
        if (!loaded) {
          showToast('클라우드 연결이 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.');
          return;
        }
      }
      let result = await pushDiffToFirebase();
      if (result === 'queued') {
        // 진행 중인 저장이 끝나면 재시도 큐가 자동으로 한 번 더 올린다
        for (let i = 0; i < 60 && fbSaving; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
        result = fbSaving ? 'queued' : (fbLastPushStatus || 'ok');
      }
      if (result === 'ok') showToast('클라우드 동기화가 완료되었습니다.');
      else if (result === 'queued') showToast('동기화를 진행 중입니다. 잠시 후 자동으로 완료됩니다.');
      else if (result === 'offline') showToast('오프라인 상태여서 저장만 되었습니다.');
      else if (result === 'not-ready') showToast('Firebase 로그인 후 동기화할 수 있습니다.');
      else showToast('동기화에 실패했습니다. 잠시 후 다시 시도해 주세요.');
    });
    document.getElementById('btnFbLogout').addEventListener('click', async () => {
      await fbAuth.signOut();
      showToast('로그아웃되었습니다.');
    });

    // Pull pending trips & resolve any missing addresses whenever app resumes or comes online
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        pullPendingNativeTrips();
        pullPendingNativeHipassLogs();
        syncNativePlaceAlertState();
        consumePendingPlaceAlertAndOpen();
        consumePendingOpenActionAndOpen();
        enrichMissingTripAddresses();
      }
    });
    window.addEventListener('online', () => {
      enrichMissingTripAddresses();
      pushDiffToFirebase();
    });
  }

  // ==================== CAR LOG, CARE ALERTS & CAR COST STATS ====================
  function carUid(prefix = 'car') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function formatKRW(amount) {
    return `₩${Math.round(Number(amount || 0)).toLocaleString('ko-KR')}`;
  }

  function formatNumber(n) {
    return Math.round(Number(n || 0)).toLocaleString('ko-KR');
  }

  function formatDotDate(iso) {
    if (!iso) return '-';
    return String(iso).slice(0, 10).replace(/-/g, '.');
  }

  function daysBetweenISO(startISO, endISO) {
    if (!startISO || !endISO) return 0;
    const s = parseDateKey(String(startISO).slice(0, 10));
    const e = parseDateKey(String(endISO).slice(0, 10));
    return Math.floor((e.getTime() - s.getTime()) / 86400000);
  }

  function addMonthsToISO(iso, months) {
    const dt = parseDateKey(String(iso || toDateKey(new Date())).slice(0, 10));
    dt.setMonth(dt.getMonth() + Number(months || 0));
    return toDateKey(dt);
  }

  function getConsumableStatus(c, currentOdometer) {
    let distanceRatio = null;
    let remainingKm = null;
    if (c.intervalKm && c.intervalKm > 0) {
      const driven = Math.max(0, Number(currentOdometer || 0) - Number(c.lastReplacedOdometer || 0));
      distanceRatio = driven / c.intervalKm;
      remainingKm = c.intervalKm - driven;
    }

    let timeRatio = null;
    let remainingDays = null;
    if (c.intervalMonths && c.intervalMonths > 0 && c.lastReplacedDate) {
      const totalDays = Math.round(c.intervalMonths * 30.4375);
      const elapsedDays = Math.max(0, daysBetweenISO(c.lastReplacedDate, toDateKey(new Date())));
      timeRatio = elapsedDays / totalDays;
      remainingDays = totalDays - elapsedDays;
    }

    let ratio = 0;
    if (distanceRatio !== null && timeRatio !== null) {
      ratio = Math.max(distanceRatio, timeRatio);
    } else if (distanceRatio !== null) {
      ratio = distanceRatio;
    } else if (timeRatio !== null) {
      ratio = timeRatio;
    }

    const percent = Math.round(ratio * 100);
    const severity = ratio >= 1 ? 'overdue' : ratio >= 0.85 ? 'soon' : 'normal';
    return { ratio, percent, remainingKm, remainingDays, severity };
  }

  function getEffectiveCarOdometer() {
    const base = Number(store.car.odometerExact ?? store.car.odometer ?? 0);
    if (liveState.active) {
      const liveExtra = Math.max(0, Number(liveState.distanceKm || 0) - Number(liveState.odoSyncOffsetKm || 0));
      return Math.round(base + liveExtra);
    }
    return Math.round(base);
  }

  function updateCarOdometerIfHigher(odo, recordDate = '') {
    const n = Math.max(0, Number(odo || 0));
    if (n <= 0) return;
    const today = toDateKey(new Date());
    const effDate = recordDate || today;
    const baseDate = store.car.odometerUpdatedDate || '';

    // 주행 중 오늘 날짜로 입력한 경우: 수동 입력값 무조건 우선 + 이미 달린 거리 오프셋 기록
    if (liveState.active && effDate === today) {
      store.car.odometer = n;
      store.car.odometerExact = n;
      store.car.odometerUpdatedDate = today;
      store.car.updatedAt = Date.now();
      liveState.odoSyncOffsetKm = Number(liveState.distanceKm || 0);
      return;
    }

    // 기준일 이후(또는 동일 날짜)의 최신 기록에 수동 입력한 경우: 크든 작든 수동 입력값 무조건 우선
    if (!baseDate || effDate >= baseDate) {
      store.car.odometer = n;
      store.car.odometerExact = n;
      store.car.odometerUpdatedDate = effDate;
      store.car.updatedAt = Date.now();
    }
  }

  function replaceConsumableNow(consId) {
    const today = toDateKey(new Date());
    const idx = (store.consumables || []).findIndex((c) => c.id === consId);
    if (idx === -1) return;
    store.consumables[idx] = {
      ...store.consumables[idx],
      lastReplacedDate: today,
      lastReplacedOdometer: store.car.odometer || 0
    };
    saveStore();
    renderAll();
    showToast(`'${store.consumables[idx].name}' 교체 완료로 등록했습니다.`);
  }

  function renderCarProfileCard() {
    const el = document.getElementById('carProfileCard');
    if (!el) return;
    const car = store.car;
    const today = toDateKey(new Date());

    if (editingCarProfile) {
      el.innerHTML = `
        <form id="carProfileEditForm" class="modal-form" style="margin:0;">
          <div class="form-grid-2">
            <label>차량명<input type="text" id="carNameInput" value="${escapeHtml(car.name || '내 자동차')}" maxlength="30" /></label>
            <label>차량 구입일<input type="date" id="carPurchaseDateInput" value="${escapeHtml(car.purchaseDate || today)}" /></label>
          </div>
          <div class="form-grid-2">
            <label>현재 누적 주행거리 (km)<input type="number" id="carOdoInput" inputmode="numeric" min="0" value="${Number(car.odometer || 0)}" /></label>
            <label>주행거리 기준일<input type="date" id="carOdoDateInput" value="${escapeHtml(car.odometerUpdatedDate || today)}" /></label>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-weight:600;margin-bottom:10px;">
            <input type="checkbox" id="chkSyncUnreplacedCons" checked />
            <span>교체 이력 없는 소모품 기준일도 차량 구입일로 맞추기</span>
          </label>
          <div class="btn-row" style="justify-content:flex-end;">
            <button type="button" id="btnCancelCarProfile" class="btn-soft btn-sm">취소</button>
            <button type="submit" class="btn-primary btn-sm">저장</button>
          </div>
        </form>
      `;
      document.getElementById('btnCancelCarProfile').addEventListener('click', () => {
        editingCarProfile = false;
        renderCarProfileCard();
      });
      document.getElementById('carProfileEditForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const prevPurchase = store.car.purchaseDate;
        const newName = document.getElementById('carNameInput').value.trim() || '내 자동차';
        const newPurchase = document.getElementById('carPurchaseDateInput').value || today;
        const newOdo = Math.max(0, Number(document.getElementById('carOdoInput').value) || 0);
        const newOdoDate = document.getElementById('carOdoDateInput').value || today;
        const syncUnreplaced = document.getElementById('chkSyncUnreplacedCons').checked;

        store.car = {
          lightCareItems: Array.isArray(store.car?.lightCareItems) ? store.car.lightCareItems : createDefaultLightCareItems(),
          name: newName,
          purchaseDate: newPurchase,
          odometer: newOdo,
          odometerExact: newOdo,
          odometerUpdatedDate: newOdoDate,
          updatedAt: Date.now()
        };
        if (syncUnreplaced && newPurchase) {
          store.consumables = (store.consumables || []).map((c) => {
            if (!c.lastReplacedDate || c.lastReplacedDate === prevPurchase || c.lastReplacedOdometer === 0) {
              return { ...c, lastReplacedDate: newPurchase };
            }
            return c;
          });
        }
        editingCarProfile = false;
        saveStore();
        renderAll();
        showToast('차량 정보를 저장했습니다.');
      });
      return;
    }

    const dPlus = car.purchaseDate ? Math.max(1, daysBetweenISO(car.purchaseDate, today) + 1) : null;
    const odoDate = car.odometerUpdatedDate || toDateKey(new Date(car.updatedAt || Date.now()));
    el.innerHTML = `
      <div class="car-profile-top">
        <div class="car-name-line">
          <span>🚗 ${escapeHtml(car.name || '내 자동차')}</span>
          ${car.purchaseDate ? `<span class="car-purchase-meta">· 구입 ${formatDotDate(car.purchaseDate)} (D+${dPlus.toLocaleString('ko-KR')})</span>` : ''}
        </div>
      </div>
      <div class="car-odo-row">
        <div>
          <span class="car-odo-val">${formatNumber(car.odometer)}</span><span class="car-odo-unit">km</span>
          <span class="car-odo-date-badge">${formatDotDate(odoDate)} 기준</span>
        </div>
        <button type="button" id="btnEditCarProfile" class="btn-soft btn-sm">✏️ 정보 수정</button>
      </div>
    `;
    document.getElementById('btnEditCarProfile').addEventListener('click', () => {
      editingCarProfile = true;
      renderCarProfileCard();
    });
  }

  function groupCarLogsByMonth(logs) {
    const map = new Map();
    logs.forEach((log) => {
      const ym = String(log.date || '').slice(0, 7) || '미지정';
      if (!map.has(ym)) map.set(ym, []);
      map.get(ym).push(log);
    });
    return Array.from(map.entries()).map(([ym, list]) => {
      const [y, m] = ym.split('-');
      const label = y && m ? `${y}년 ${Number(m)}월` : ym;
      const total = list.reduce((s, x) => s + Number(x.totalCost || 0), 0);
      return { ym, label, total, logs: list };
    });
  }

  function renderCarTab() {
    renderCarProfileCard();
    document.querySelectorAll('.car-subtab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.carSub === carSubTab);
    });
    const addBtn = document.getElementById('btnCarAddAction');
    if (addBtn) {
      const labels = {
        consumables: '+ 소모품 추가',
        fuel: '+ 주유 기록',
        maintenance: '+ 정비 등록',
        wash: '+ 세차 등록',
        other: '+ 기타 등록'
      };
      addBtn.textContent = labels[carSubTab] || '+ 추가';
    }

    const contentEl = document.getElementById('carSubContent');
    if (!contentEl) return;

    if (carSubTab === 'consumables') {
      const sorted = [...(store.consumables || [])]
        .map((c) => ({ c, status: getConsumableStatus(c, store.car.odometer) }))
        .sort((a, b) => b.status.ratio - a.status.ratio);

      if (!sorted.length) {
        contentEl.innerHTML = `<div class="card empty-state"><div class="empty-state-title">등록된 소모품이 없습니다</div><div class="empty-state-desc">상단 [+ 소모품 추가] 버튼으로 관리할 소모품을 추가하세요.</div></div>`;
        return;
      }

      contentEl.innerHTML = `<div class="car-list">${sorted.map(({ c, status }) => {
        const barW = Math.min(100, Math.max(2, status.percent));
        const cycleStr = [
          c.intervalKm ? `${formatNumber(c.intervalKm)}km` : null,
          c.intervalMonths ? `${c.intervalMonths}개월` : null
        ].filter(Boolean).join(' / ');
        const remKmText = status.remainingKm !== null
          ? (status.remainingKm >= 0 ? `거리 잔여 ${formatNumber(status.remainingKm)}km` : `거리 ${formatNumber(Math.abs(status.remainingKm))}km 초과`)
          : '기간 기준 관리';
        const remDayText = status.remainingDays !== null
          ? (status.remainingDays >= 0 ? `기간 잔여 ${status.remainingDays}일` : `기간 ${Math.abs(status.remainingDays)}일 초과`)
          : '';
        return `
          <div class="cons-card">
            <div class="cons-card-top">
              <button type="button" class="cons-title-btn" data-edit-cons="${escapeHtml(c.id)}">
                <div class="cons-name-row">
                  <span class="cons-name">${escapeHtml(c.name)}</span>
                  <span class="cons-pct-badge ${status.severity}">${status.percent}%</span>
                </div>
                <div class="cons-meta">주기: ${cycleStr} · 최근 ${formatDotDate(c.lastReplacedDate)} (${formatNumber(c.lastReplacedOdometer)}km)</div>
              </button>
              <button type="button" class="btn-soft btn-sm" data-replace-cons="${escapeHtml(c.id)}">🔄 교체 완료</button>
            </div>
            <div class="cons-progress-track"><div class="cons-progress-bar ${status.severity}" style="width:${barW}%"></div></div>
            <div class="cons-remain-row"><span>${remKmText}</span><span>${remDayText}</span></div>
          </div>
        `;
      }).join('')}</div>`;

      contentEl.querySelectorAll('[data-edit-cons]').forEach((btn) => {
        btn.addEventListener('click', () => openConsumableModal(btn.dataset.editCons));
      });
      contentEl.querySelectorAll('[data-replace-cons]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cons = store.consumables.find((x) => x.id === btn.dataset.replaceCons);
          if (!cons) return;
          if (confirm(`'${cons.name}'을(를) 오늘 날짜(${formatDotDate(toDateKey(new Date()))})와 현재 주행거리(${formatNumber(store.car.odometer)}km)로 교체 등록하시겠습니까?`)) {
            replaceConsumableNow(cons.id);
          }
        });
      });
      return;
    }

    if (carSubTab === 'fuel') {
      const sorted = [...(store.fuelLogs || [])].sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : (b.odometer || 0) - (a.odometer || 0)));
      if (!sorted.length) {
        contentEl.innerHTML = `<div class="card empty-state"><div class="empty-state-title">주유 기록이 없습니다</div><div class="empty-state-desc">상단 [+ 주유 기록] 버튼으로 주유 내역을 기록해 보세요.</div></div>`;
        return;
      }
      const groups = groupCarLogsByMonth(sorted);
      contentEl.innerHTML = groups.map((g) => `
        <div class="car-month-group">
          <div class="car-month-header">
            <span class="car-month-title">${g.label}</span>
            <span class="car-month-total">월 합계 ${formatKRW(g.total)}</span>
          </div>
          <div class="car-list">
            ${g.logs.map((log) => `
              <button type="button" class="car-log-card" data-edit-fuel="${escapeHtml(log.id)}">
                <div class="car-log-top">
                  <div>
                    <div class="car-log-sub">${formatDotDate(log.date)} · ${escapeHtml(log.stationName || '주유소')}</div>
                    <div class="car-log-cost">${formatKRW(log.totalCost)}</div>
                  </div>
                  <span class="car-log-odo">${formatNumber(log.odometer)} km</span>
                </div>
                ${(log.pricePerLiter > 0 || log.memo) ? `
                  <div class="cons-remain-row">
                    <span>${log.pricePerLiter > 0 && log.liters > 0 ? `${Number(log.liters).toFixed(2)}L (${formatKRW(log.pricePerLiter)}/L)` : ''}</span>
                    <span>${escapeHtml(log.memo || '')}</span>
                  </div>
                ` : ''}
              </button>
            `).join('')}
          </div>
        </div>
      `).join('');

      contentEl.querySelectorAll('[data-edit-fuel]').forEach((btn) => {
        btn.addEventListener('click', () => openFuelModal(btn.dataset.editFuel));
      });
      return;
    }

    if (carSubTab === 'maintenance') {
      const sorted = [...(store.maintenanceLogs || [])].sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : (b.createdAt || 0) - (a.createdAt || 0)));
      if (!sorted.length) {
        contentEl.innerHTML = `<div class="card empty-state"><div class="empty-state-title">정비 이력이 없습니다</div><div class="empty-state-desc">상단 [+ 정비 등록] 버튼으로 정비소 방문 이력을 남겨보세요.</div></div>`;
        return;
      }
      const groups = groupCarLogsByMonth(sorted);
      contentEl.innerHTML = groups.map((g) => `
        <div class="car-month-group">
          <div class="car-month-header">
            <span class="car-month-title">${g.label}</span>
            <span class="car-month-total">월 합계 ${formatKRW(g.total)}</span>
          </div>
          <div class="car-list">
            ${g.logs.map((log) => `
              <button type="button" class="car-log-card" data-edit-maint="${escapeHtml(log.id)}">
                <div class="car-log-top">
                  <div>
                    <div class="car-log-sub">${formatDotDate(log.date)} · ${escapeHtml(log.shopName || '정비소')}</div>
                    <div class="car-log-cost">${formatKRW(log.totalCost)}</div>
                  </div>
                  <span class="car-log-odo">${formatNumber(log.odometer)} km</span>
                </div>
                <div class="car-tag-list">${(log.items || []).map((it) => `<span class="car-tag">${escapeHtml(it)}</span>`).join('')}</div>
                ${log.memo ? `<div class="car-log-memo">${escapeHtml(log.memo)}</div>` : ''}
              </button>
            `).join('')}
          </div>
        </div>
      `).join('');

      contentEl.querySelectorAll('[data-edit-maint]').forEach((btn) => {
        btn.addEventListener('click', () => openMaintModal(btn.dataset.editMaint));
      });
      return;
    }

    if (carSubTab === 'wash') {
      const sorted = [...(store.washLogs || [])].sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : (b.createdAt || 0) - (a.createdAt || 0)));
      if (!sorted.length) {
        contentEl.innerHTML = `<div class="card empty-state"><div class="empty-state-title">세차 이력이 없습니다</div><div class="empty-state-desc">상단 [+ 세차 등록] 버튼으로 세차 기록을 남겨보세요.</div></div>`;
        return;
      }
      const groups = groupCarLogsByMonth(sorted);
      contentEl.innerHTML = groups.map((g) => `
        <div class="car-month-group">
          <div class="car-month-header">
            <span class="car-month-title">${g.label}</span>
            <span class="car-month-total">월 합계 ${formatKRW(g.total)}</span>
          </div>
          <div class="car-list">
            ${g.logs.map((log) => `
              <button type="button" class="car-log-card" data-edit-wash="${escapeHtml(log.id)}">
                <div class="car-log-top">
                  <div>
                    <div class="car-log-sub">${formatDotDate(log.date)} · ${escapeHtml(log.shopName || '세차장')}</div>
                    <div class="car-log-cost">${formatKRW(log.totalCost)}</div>
                  </div>
                  <span class="car-log-odo">${formatNumber(log.odometer)} km</span>
                </div>
                <div class="car-tag-list">${(log.items || []).map((it) => `<span class="car-tag wash">${escapeHtml(it)}</span>`).join('')}</div>
                ${log.memo ? `<div class="car-log-memo">${escapeHtml(log.memo)}</div>` : ''}
              </button>
            `).join('')}
          </div>
        </div>
      `).join('');

      contentEl.querySelectorAll('[data-edit-wash]').forEach((btn) => {
        btn.addEventListener('click', () => openWashModal(btn.dataset.editWash));
      });
      return;
    }

    // Other expenses (기타: 보험료, 자동차세 등)
    const sortedOthers = [...(store.otherLogs || [])].sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : (b.createdAt || 0) - (a.createdAt || 0)));
    if (!sortedOthers.length) {
      contentEl.innerHTML = `<div class="card empty-state"><div class="empty-state-title">기타 지출 내역이 없습니다</div><div class="empty-state-desc">보험료, 자동차세, 통행료 등 차량 관련 지출을 [+ 기타 등록]으로 기록해 보세요.</div></div>`;
      return;
    }
    const otherGroups = groupCarLogsByMonth(sortedOthers);
    contentEl.innerHTML = otherGroups.map((g) => `
      <div class="car-month-group">
        <div class="car-month-header">
          <span class="car-month-title">${g.label}</span>
          <span class="car-month-total">월 합계 ${formatKRW(g.total)}</span>
        </div>
        <div class="car-list">
          ${g.logs.map((log) => `
            <button type="button" class="car-log-card" data-edit-other="${escapeHtml(log.id)}">
              <div class="car-log-top">
                <div>
                  <div class="car-log-sub">${formatDotDate(log.date)} · ${escapeHtml(log.title || '기타 지출')}</div>
                  <div class="car-log-cost">${formatKRW(log.totalCost)}</div>
                </div>
              </div>
              ${log.memo ? `<div class="car-log-memo">${escapeHtml(log.memo)}</div>` : ''}
            </button>
          `).join('')}
        </div>
      </div>
    `).join('');

    contentEl.querySelectorAll('[data-edit-other]').forEach((btn) => {
      btn.addEventListener('click', () => openOtherModal(btn.dataset.editOther));
    });
  }

  // ==================== Care Alerts Tab (케어알림) ====================
  function buildCareAlerts() {
    const alerts = [];
    const today = toDateKey(new Date());

    // 1. Consumables >= 85%
    (store.consumables || []).forEach((c) => {
      const st = getConsumableStatus(c, store.car.odometer);
      if (st.severity === 'overdue' || st.severity === 'soon') {
        const parts = [];
        if (st.remainingKm !== null) {
          parts.push(st.remainingKm >= 0 ? `잔여 ${formatNumber(st.remainingKm)}km` : `${formatNumber(Math.abs(st.remainingKm))}km 초과`);
        }
        if (st.remainingDays !== null) {
          parts.push(st.remainingDays >= 0 ? `잔여 ${st.remainingDays}일` : `${Math.abs(st.remainingDays)}일 초과`);
        }
        alerts.push({
          id: `cons_${c.id}`,
          kind: 'consumable',
          targetId: c.id,
          icon: '⚙️',
          sourceLabel: '주요 소모품',
          title: `${c.name} (${store.car.name || '내 자동차'})`,
          notifTitle: c.name,
          subtitle: parts.join(' · ') || '교체 시기가 도래했습니다.',
          badgeText: `${st.percent}%`,
          severity: st.severity,
          priority: st.severity === 'overdue' ? 100 + Math.min(50, st.percent - 100) : 75 + (st.percent - 85),
          actionLabel: '교체 완료'
        });
      }
    });

    // 2. 소소한 소모품 (v1.0.49): lastDoneDate 기록이 있고 진행률 85% 이상(임박) 또는 100% 초과(기한 초과)만
    //    미기록 항목은 스팸 방지를 위해 제외한다.
    getLightCareItems().forEach((item) => {
      if (!item || !item.id || !item.lastDoneDate) return;
      const st = getLightCareStatus(item, today);
      if (!st.hasRecord) return;
      const pct = Math.round(st.ratio * 100);
      const isOverdue = st.status === 'overdue' || st.ratio > 1;
      const isSoon = !isOverdue && st.ratio >= 0.85;
      if (!isOverdue && !isSoon) return;
      const parts = [];
      if (st.remainingDays !== null) {
        parts.push(st.remainingDays >= 0 ? `잔여 ${st.remainingDays}일` : `${Math.abs(st.remainingDays)}일 초과`);
      }
      if (st.remainingKm !== null) {
        parts.push(st.remainingKm >= 0 ? `잔여 ${formatNumber(st.remainingKm)}km` : `${formatNumber(Math.abs(st.remainingKm))}km 초과`);
      }
      const severity = isOverdue ? 'overdue' : 'soon';
      alerts.push({
        id: `lightcare_${item.id}`,
        kind: 'lightcare',
        targetId: item.id,
        icon: item.icon || '🔧',
        sourceLabel: '소소한 소모품',
        title: item.name,
        notifTitle: item.name,
        subtitle: parts.join(' · ') || (isOverdue ? '교체·점검 시기가 지났습니다.' : '교체·점검 시기가 다가옵니다.'),
        badgeText: `${pct}%`,
        severity,
        priority: isOverdue ? 96 + Math.min(40, pct - 100) : 76 + Math.min(14, pct - 85),
        actionLabel: '오늘 완료'
      });
    });

    // 3. Custom alerts (D-7 이내 또는 경과)
    (store.customAlerts || []).forEach((a) => {
      if (!a.date) return;
      const dDay = daysBetweenISO(today, a.date);
      if (dDay <= 7) {
        const badgeText = dDay < 0 ? `D+${Math.abs(dDay)}` : dDay === 0 ? 'D-Day' : `D-${dDay}`;
        alerts.push({
          id: `custom_${a.id}`,
          kind: 'custom',
          targetId: a.id,
          icon: '🗓️',
          sourceLabel: '직접 등록 알림',
          title: a.title,
          notifTitle: a.title,
          subtitle: `${formatDotDate(a.date)} 예정${a.repeatMonths > 0 ? ` · ${a.repeatMonths}개월 반복` : ''}${a.memo ? ` — ${a.memo}` : ''}`,
          badgeText,
          severity: dDay <= 0 ? 'overdue' : 'soon',
          priority: dDay <= 0 ? 95 - dDay : 70 + (7 - dDay) * 3,
          actionLabel: '완료'
        });
      }
    });

    return alerts.sort((a, b) => b.priority - a.priority);
  }

  // v1.0.49: 폰 푸시 알림 동기화 — 알림 대상 최소 필드만 네이티브로 넘긴다 (구 APK·브라우저는 무시).
  function buildCareNotificationPayload() {
    const alerts = buildCareAlerts();
    return {
      enabled: settings.careNotifEnabled !== false,
      alerts: alerts.map((al) => ({
        id: String(al.id),
        kind: String(al.kind || ''),
        title: String(al.notifTitle || al.title || ''),
        body: String(al.subtitle || ''),
        dueStatus: al.severity === 'overdue' ? 'overdue' : 'soon',
        priority: Math.round(Number(al.priority) || 0)
      }))
    };
  }

  function syncCareNotificationsToNative(force = false) {
    const np = nativePlugin();
    if (!np || typeof np.syncCareNotifications !== 'function') return;
    try {
      const payload = buildCareNotificationPayload();
      const json = JSON.stringify(payload);
      if (!force && json === lastCareNotifPayloadJson) return;
      lastCareNotifPayloadJson = json;
      np.syncCareNotifications(payload);
    } catch (e) {
      console.warn('[DriveLog] syncCareNotifications failed:', e);
    }
  }

  function completeCustomAlert(alertId) {
    const idx = (store.customAlerts || []).findIndex((a) => a.id === alertId);
    if (idx === -1) return;
    const item = store.customAlerts[idx];
    if (Number(item.repeatMonths) > 0) {
      store.customAlerts[idx] = {
        ...item,
        date: addMonthsToISO(item.date || toDateKey(new Date()), Number(item.repeatMonths)),
        lastDoneDate: toDateKey(new Date())
      };
      showToast(`'${item.title}' 완료! 다음 알림일이 갱신되었습니다.`);
    } else {
      store.customAlerts.splice(idx, 1);
      showToast(`'${item.title}' 알림을 완료 처리했습니다.`);
    }
    saveStore();
    renderAll();
  }

  function renderCareTab() {
    const boardEl = document.getElementById('careAlertsBoard');
    if (!boardEl) return;

    const alerts = buildCareAlerts();
    boardEl.innerHTML = `
      <div class="care-section-title">
        <span>🔔 지금 챙겨야 할 케어 (${alerts.length})</span>
        ${alerts.length ? '<span style="font-size:11px;color:var(--muted);font-weight:600;">우선순위순</span>' : ''}
      </div>
      ${alerts.length === 0 ? `
        <div class="card empty-state" style="padding:20px 14px;">
          <div class="empty-state-icon">✅</div>
          <div class="empty-state-title">모든 항목이 양호한 상태입니다</div>
          <div class="empty-state-desc">주요·소소한 소모품 교체 임박(85%↑) 또는 등록된 알림 D-7 이내 시 여기에 표시됩니다.</div>
        </div>
      ` : alerts.map((al) => `
        <div class="care-alert-card ${al.severity}" data-care-id="${escapeHtml(al.id)}" data-care-kind="${escapeHtml(al.kind)}">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="care-alert-badge ${al.severity}">${escapeHtml(al.badgeText)}</span>
              <strong style="font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(al.title)}</strong>
            </div>
            <div class="care-alert-sub-row">
              <span class="care-alert-kind ${escapeHtml(al.kind)}">${escapeHtml(`${al.icon ? al.icon + ' ' : ''}${al.sourceLabel || ''}`)}</span>
              <span style="font-size:11.5px;color:var(--muted);">${escapeHtml(al.subtitle)}</span>
            </div>
          </div>
          <button type="button" class="btn-primary btn-sm" data-care-action="${escapeHtml(al.id)}" data-care-kind="${escapeHtml(al.kind)}" data-care-target="${escapeHtml(al.targetId)}">${al.actionLabel}</button>
        </div>
      `).join('')}
    `;

    boardEl.querySelectorAll('[data-care-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.careKind;
        const targetId = btn.dataset.careTarget;
        if (kind === 'consumable') {
          const cons = store.consumables.find((c) => c.id === targetId);
          if (cons && confirm(`'${cons.name}'을(를) 오늘 날짜(${formatDotDate(toDateKey(new Date()))})와 현재 주행거리(${formatNumber(store.car.odometer)}km)로 교체 등록하시겠습니까?`)) {
            replaceConsumableNow(targetId);
          }
        } else if (kind === 'lightcare') {
          completeLightCareNow(targetId);
        } else if (kind === 'custom') {
          completeCustomAlert(targetId);
        }
      });
    });

    renderLightCareSection();
    syncCareNotificationsToNative();
  }

  // ==================== Light Care (소소한 소모품 · 관리, v1.0.48) ====================
  // 주요 소모품(store.consumables)과 완전히 분리: store.car.lightCareItems (선택 필드) 에만 저장한다.
  let editingLightCareId = null;

  function getLightCareItems() {
    if (!store.car || typeof store.car !== 'object') return [];
    if (!Array.isArray(store.car.lightCareItems)) {
      store.car.lightCareItems = createDefaultLightCareItems();
    }
    return store.car.lightCareItems;
  }

  function normalizeLightCareIcon(raw) {
    const s = String(raw || '').trim();
    if (!s) return '🔧';
    try {
      if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        const first = new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(s)[Symbol.iterator]().next();
        if (first && first.value && first.value.segment) return first.value.segment.slice(0, 12);
      }
    } catch {}
    if (s.includes('\u200d')) return s.slice(0, 12);
    return Array.from(s)[0] || '🔧';
  }

  function formatLightCareCycle(item) {
    const parts = [];
    const days = Math.max(0, Math.round(Number(item?.intervalDays) || 0));
    if (days > 0) {
      const months = days / 30.4375;
      const rounded = Math.round(months);
      if (rounded >= 1 && rounded <= 36 && Math.abs(months - rounded) <= 0.35) {
        parts.push(`${rounded}개월`);
      } else {
        parts.push(`${days}일`);
      }
    }
    const km = Math.max(0, Number(item?.intervalKm) || 0);
    if (km > 0) parts.push(`${formatNumber(km)}km`);
    return parts.join(' · ');
  }

  function getLightCareStatus(item, todayKey = toDateKey(new Date())) {
    const intervalDays = Math.max(0, Number(item?.intervalDays) || 0);
    const intervalKm = Math.max(0, Number(item?.intervalKm) || 0);
    const last = item?.lastDoneDate || '';
    if (!last) {
      return { hasRecord: false, elapsedDays: null, nextDate: '', remainingDays: null, remainingKm: null, status: 'none', ratio: 0 };
    }
    const elapsedDays = Math.max(0, daysBetweenISO(last, todayKey));
    let remainingDays = null;
    let dayRatio = 0;
    let nextDate = '';
    if (intervalDays > 0) {
      remainingDays = intervalDays - elapsedDays;
      dayRatio = elapsedDays / intervalDays;
      const dt = parseDateKey(String(last).slice(0, 10));
      dt.setDate(dt.getDate() + intervalDays);
      nextDate = toDateKey(dt);
    }
    let remainingKm = null;
    let kmRatio = 0;
    if (intervalKm > 0) {
      const baseOdo = Number(item.lastDoneOdometer || 0);
      const curOdo = Math.max(0, Math.round(getEffectiveCarOdometer()));
      if (curOdo >= baseOdo) {
        const driven = curOdo - baseOdo;
        remainingKm = intervalKm - driven;
        kmRatio = driven / intervalKm;
      }
    }
    const ratio = Math.max(dayRatio, kmRatio);
    let status = 'normal';
    if ((remainingDays !== null && remainingDays < 0) || (remainingKm !== null && remainingKm < 0)) status = 'overdue';
    else if (ratio >= 0.85 || (remainingDays !== null && remainingDays <= 14)) status = 'soon';
    return { hasRecord: true, elapsedDays, nextDate, remainingDays, remainingKm, status, ratio };
  }

  function buildLightCareCardHtml(item, status) {
    const id = escapeHtml(item.id);
    const st = status.status;
    const cycle = formatLightCareCycle(item);
    const parts = [];
    if (!status.hasRecord) {
      parts.push('<span class="lc-last">마지막 완료 <b>미기록</b></span>');
      parts.push('<span class="lc-due-badge none">기록 없음</span>');
    } else {
      parts.push(`<span class="lc-last">마지막 <b>${formatDotDate(item.lastDoneDate)}</b></span>`);
      parts.push(`<span class="lc-elapsed ${st}">D+${status.elapsedDays}</span>`);
      if (st === 'overdue') {
        parts.push('<span class="lc-due-badge overdue">권장 시기 도래</span>');
      } else if (st === 'soon') {
        parts.push(`<span class="lc-due-badge soon">곧 권장 시기${status.remainingDays !== null ? ` · D-${Math.max(0, status.remainingDays)}` : ''}</span>`);
      } else if (status.nextDate) {
        parts.push(`<span class="lc-next">다음 권장 ${formatDotDate(status.nextDate)}</span>`);
      }
      if (status.remainingKm !== null && status.remainingKm < 0) {
        parts.push(`<span class="lc-km overdue">거리 ${formatNumber(Math.abs(status.remainingKm))}km 초과</span>`);
      } else if (status.remainingKm !== null && status.remainingKm <= 500) {
        parts.push(`<span class="lc-km">거리 잔여 ${formatNumber(status.remainingKm)}km</span>`);
      }
    }
    return `
      <div class="lc-card ${st}" data-lc-card="${id}">
        <div class="lc-top">
          <div class="lc-ico" aria-hidden="true">${escapeHtml(item.icon || '🔧')}</div>
          <div class="lc-body">
            <div class="lc-name-row">
              <span class="lc-name">${escapeHtml(item.name)}</span>
              ${cycle ? `<span class="lc-cycle-badge">${escapeHtml(cycle)}</span>` : ''}
            </div>
            <div class="lc-status-row">${parts.join('')}</div>
            ${item.memo ? `<div class="lc-memo">${escapeHtml(item.memo)}</div>` : ''}
          </div>
        </div>
        <div class="lc-actions">
          <button type="button" class="btn-primary btn-sm lc-done-btn" data-lc-done="${id}">오늘 완료</button>
          <button type="button" class="btn-soft btn-sm" data-lc-edit="${id}">수정 / 기록</button>
          <button type="button" class="btn-soft btn-sm lc-del-btn" data-lc-del="${id}">삭제</button>
        </div>
      </div>
    `;
  }

  function renderLightCareSection() {
    const el = document.getElementById('careLightCareSection');
    if (!el) return;
    const items = getLightCareItems();
    const todayKey = toDateKey(new Date());
    const order = { overdue: 0, soon: 1, normal: 2, none: 3 };
    const rows = items
      .map((item, idx) => ({ item, idx, status: getLightCareStatus(item, todayKey) }))
      .sort((a, b) => (order[a.status.status] - order[b.status.status]) || (b.status.ratio - a.status.ratio) || (a.idx - b.idx));

    el.innerHTML = `
      <div class="care-section-title lc-head">
        <span>🧴 소소한 소모품 · 관리 <span class="lc-count">${items.length}종</span></span>
        <button type="button" id="btnLightCareAdd" class="btn-soft btn-sm">+ 항목 추가</button>
      </div>
      <div class="lc-hint">[오늘 완료] 한 번으로 오늘 날짜와 현재 주행거리가 기록됩니다.</div>
      ${rows.length === 0 ? `
        <div class="card empty-state" style="padding:18px;">
          <div class="empty-state-desc">등록된 소소한 소모품이 없습니다. 상단 [+ 항목 추가]로 만들어 보세요.</div>
        </div>
      ` : `<div class="lc-list">${rows.map(({ item, status }) => buildLightCareCardHtml(item, status)).join('')}</div>`}
    `;

    document.getElementById('btnLightCareAdd')?.addEventListener('click', () => openLightCareModal(null));
    el.querySelectorAll('[data-lc-done]').forEach((btn) => {
      btn.addEventListener('click', () => completeLightCareNow(btn.dataset.lcDone));
    });
    el.querySelectorAll('[data-lc-edit]').forEach((btn) => {
      btn.addEventListener('click', () => openLightCareModal(btn.dataset.lcEdit));
    });
    el.querySelectorAll('[data-lc-del]').forEach((btn) => {
      btn.addEventListener('click', () => deleteLightCareItem(btn.dataset.lcDel));
    });
  }

  function completeLightCareNow(itemId) {
    const items = getLightCareItems();
    const idx = items.findIndex((it) => it.id === itemId);
    if (idx === -1) return;
    const today = toDateKey(new Date());
    const odo = Math.max(0, Math.round(getEffectiveCarOdometer()));
    items[idx] = { ...items[idx], lastDoneDate: today, lastDoneOdometer: odo };
    store.car.updatedAt = Date.now();
    saveStore();
    renderAll();
    showToast(`'${items[idx].name}' 오늘 완료로 기록했습니다.`);
  }

  function deleteLightCareItem(itemId) {
    const items = getLightCareItems();
    const item = items.find((it) => it.id === itemId);
    if (!item) return false;
    if (!confirm(`'${item.name}' 항목을 삭제하시겠습니까?`)) return false;
    store.car.lightCareItems = items.filter((it) => it.id !== itemId);
    store.car.updatedAt = Date.now();
    saveStore();
    renderAll();
    showToast(`'${item.name}' 항목을 삭제했습니다.`);
    return true;
  }

  function openLightCareModal(id = null) {
    editingLightCareId = id;
    const item = id ? getLightCareItems().find((it) => it.id === id) : null;
    document.getElementById('lightCareModalTitle').textContent = item ? '소소한 소모품 수정' : '소소한 소모품 추가';
    document.getElementById('lightCareIconInput').value = item?.icon || '🔧';
    document.getElementById('lightCareNameInput').value = item?.name || '';
    document.getElementById('lightCareDaysInput').value = item?.intervalDays || '';
    document.getElementById('lightCareKmInput').value = item?.intervalKm || '';
    document.getElementById('lightCareLastDateInput').value = item?.lastDoneDate || '';
    document.getElementById('lightCareMemoInput').value = item?.memo || '';
    document.getElementById('btnDeleteLightCare').classList.toggle('hidden', !item);
    document.getElementById('lightCareModal').classList.remove('hidden');
  }

  // ==================== Car Cost Stats (나의 차량 유지비 in Stats Tab) ====================
  function stepCarCostPeriod(delta) {
    if (carCostPeriod === 'day') {
      carCostDayMonth += delta;
      while (carCostDayMonth < 1) { carCostDayMonth += 12; carCostDayYear--; }
      while (carCostDayMonth > 12) { carCostDayMonth -= 12; carCostDayYear++; }
    } else if (carCostPeriod === 'month') {
      carCostMonthYear += delta;
    } else {
      carCostYearEnd += delta * 5;
    }
    renderCarCostStats();
  }

  function buildCarCostSnapshot(delta = 0) {
    const fuelLogs = store.fuelLogs || [];
    const maintLogs = store.maintenanceLogs || [];
    const washLogs = store.washLogs || [];
    const otherLogs = store.otherLogs || [];

    let title = '';
    let fuelCost = 0;
    let maintCost = 0;
    let washCost = 0;
    let otherCost = 0;
    let bars = [];

    if (carCostPeriod === 'day') {
      let y = carCostDayYear;
      let m = carCostDayMonth + delta;
      while (m < 1) { m += 12; y--; }
      while (m > 12) { m -= 12; y++; }
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      title = `${y}년 ${m}월`;
      const dayMap = new Map();
      fuelLogs.filter((f) => (f.date || '').startsWith(ym)).forEach((f) => {
        fuelCost += Number(f.totalCost || 0);
        dayMap.set(f.date, (dayMap.get(f.date) || 0) + Number(f.totalCost || 0));
      });
      maintLogs.filter((mt) => (mt.date || '').startsWith(ym)).forEach((mt) => {
        maintCost += Number(mt.totalCost || 0);
        dayMap.set(mt.date, (dayMap.get(mt.date) || 0) + Number(mt.totalCost || 0));
      });
      washLogs.filter((w) => (w.date || '').startsWith(ym)).forEach((w) => {
        washCost += Number(w.totalCost || 0);
        dayMap.set(w.date, (dayMap.get(w.date) || 0) + Number(w.totalCost || 0));
      });
      otherLogs.filter((o) => (o.date || '').startsWith(ym)).forEach((o) => {
        otherCost += Number(o.totalCost || 0);
        dayMap.set(o.date, (dayMap.get(o.date) || 0) + Number(o.totalCost || 0));
      });
      bars = Array.from(dayMap.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([date, val]) => ({
        label: `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`,
        val
      }));
    } else if (carCostPeriod === 'month') {
      const y = carCostMonthYear + delta;
      const yStr = String(y);
      title = `${y}년`;
      const mTotals = Array.from({ length: 12 }, () => 0);
      fuelLogs.filter((f) => (f.date || '').startsWith(yStr)).forEach((f) => {
        fuelCost += Number(f.totalCost || 0);
        const m = Number((f.date || '').slice(5, 7));
        if (m >= 1 && m <= 12) mTotals[m - 1] += Number(f.totalCost || 0);
      });
      maintLogs.filter((mLog) => (mLog.date || '').startsWith(yStr)).forEach((mLog) => {
        maintCost += Number(mLog.totalCost || 0);
        const m = Number((mLog.date || '').slice(5, 7));
        if (m >= 1 && m <= 12) mTotals[m - 1] += Number(mLog.totalCost || 0);
      });
      washLogs.filter((w) => (w.date || '').startsWith(yStr)).forEach((w) => {
        washCost += Number(w.totalCost || 0);
        const m = Number((w.date || '').slice(5, 7));
        if (m >= 1 && m <= 12) mTotals[m - 1] += Number(w.totalCost || 0);
      });
      otherLogs.filter((o) => (o.date || '').startsWith(yStr)).forEach((o) => {
        otherCost += Number(o.totalCost || 0);
        const m = Number((o.date || '').slice(5, 7));
        if (m >= 1 && m <= 12) mTotals[m - 1] += Number(o.totalCost || 0);
      });
      bars = mTotals.map((val, idx) => ({ label: `${idx + 1}`, val }));
    } else {
      const endY = carCostYearEnd + delta * 5;
      const startY = endY - 4;
      title = `${startY}년 ~ ${endY}년`;
      const yMap = new Map();
      for (let y = startY; y <= endY; y++) yMap.set(y, 0);
      fuelLogs.forEach((f) => {
        const y = Number((f.date || '').slice(0, 4));
        if (y >= startY && y <= endY) {
          fuelCost += Number(f.totalCost || 0);
          yMap.set(y, (yMap.get(y) || 0) + Number(f.totalCost || 0));
        }
      });
      maintLogs.forEach((m) => {
        const y = Number((m.date || '').slice(0, 4));
        if (y >= startY && y <= endY) {
          maintCost += Number(m.totalCost || 0);
          yMap.set(y, (yMap.get(y) || 0) + Number(m.totalCost || 0));
        }
      });
      washLogs.forEach((w) => {
        const y = Number((w.date || '').slice(0, 4));
        if (y >= startY && y <= endY) {
          washCost += Number(w.totalCost || 0);
          yMap.set(y, (yMap.get(y) || 0) + Number(w.totalCost || 0));
        }
      });
      otherLogs.forEach((o) => {
        const y = Number((o.date || '').slice(0, 4));
        if (y >= startY && y <= endY) {
          otherCost += Number(o.totalCost || 0);
          yMap.set(y, (yMap.get(y) || 0) + Number(o.totalCost || 0));
        }
      });
      bars = Array.from(yMap.entries()).map(([y, val]) => ({ label: `${y}`, val }));
    }

    const totalCost = fuelCost + maintCost + washCost + otherCost;
    const maxVal = Math.max(1, ...bars.map((b) => b.val));

    const fmtCostVal = (amt) => {
      if (amt <= 0) return '';
      if (carCostPeriod === 'month') return String(Math.round((amt / 10000) * 10) / 10);
      if (carCostPeriod === 'year') return String(Math.round(amt / 10000));
      if (amt >= 10000) return `${Math.round((amt / 10000) * 10) / 10}만`;
      return formatNumber(amt);
    };

    const bodyHtml = `
      <div class="car-cost-summary-grid">
        <div class="car-cost-pill"><div class="car-cost-pill-lbl">주유비</div><div class="car-cost-pill-val">${formatKRW(fuelCost)}</div></div>
        <div class="car-cost-pill"><div class="car-cost-pill-lbl">정비비</div><div class="car-cost-pill-val">${formatKRW(maintCost)}</div></div>
        <div class="car-cost-pill"><div class="car-cost-pill-lbl">세차비</div><div class="car-cost-pill-val">${formatKRW(washCost)}</div></div>
        <div class="car-cost-pill"><div class="car-cost-pill-lbl">기타</div><div class="car-cost-pill-val">${formatKRW(otherCost)}</div></div>
        <div class="car-cost-pill full-row total"><div class="car-cost-pill-lbl">총 합계</div><div class="car-cost-pill-val">${formatKRW(totalCost)}</div></div>
      </div>
      ${bars.length === 0 || totalCost === 0 ? `
        <div style="text-align:center;color:var(--muted);font-size:12px;padding:18px 0;">이 기간의 차량 지출 내역이 없습니다.</div>
      ` : `
        <div class="bar-chart">
          ${bars.map((b) => {
            const pct = b.val > 0 ? Math.max(8, Math.round((b.val / maxVal) * 78)) : 3;
            return `
              <div class="bar-col">
                <span class="bar-val">${fmtCostVal(b.val)}</span>
                <div class="bar-fill ${b.val <= 0 ? 'empty' : ''}" style="height:${pct}px;background:${b.val > 0 ? 'linear-gradient(180deg, #10b981, #059669)' : ''};"></div>
                <span class="bar-lbl">${b.label}</span>
              </div>
            `;
          }).join('')}
        </div>
      `}
    `;
    return { title, bodyHtml };
  }

  function renderCarCostStats() {
    const titleEl = document.getElementById('carCostTitle');
    const bodyEl = document.getElementById('carCostBody');
    if (!titleEl || !bodyEl) return;

    document.querySelectorAll('.car-cost-period-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.carPeriod === carCostPeriod);
    });

    const snap = buildCarCostSnapshot(0);
    titleEl.textContent = snap.title;
    bodyEl.innerHTML = snap.bodyHtml;
  }

  // ==================== Modals: Consumable, Fuel, Maintenance, Wash, Custom Alert ====================
  let editingConsId = null;
  function openConsumableModal(id = null) {
    editingConsId = id;
    const item = id ? store.consumables.find((c) => c.id === id) : null;
    document.getElementById('consModalTitle').textContent = item ? '소모품 항목 수정' : '소모품 항목 추가';
    document.getElementById('consNameInput').value = item?.name || '';
    document.getElementById('consIntervalKmInput').value = item?.intervalKm || '';
    document.getElementById('consIntervalMonthsInput').value = item?.intervalMonths || '';
    document.getElementById('consLastDateInput').value = item?.lastReplacedDate || store.car.purchaseDate || toDateKey(new Date());
    document.getElementById('consLastOdoInput').value = item?.lastReplacedOdometer ?? getEffectiveCarOdometer();
    document.getElementById('consMemoInput').value = item?.memo || '';
    document.getElementById('btnDeleteCons').classList.toggle('hidden', !item);
    document.getElementById('consumableModal').classList.remove('hidden');
  }

  let editingFuelId = null;
  function openFuelModal(id = null) {
    editingFuelId = id;
    const item = id ? store.fuelLogs.find((f) => f.id === id) : null;
    document.getElementById('fuelModalTitle').textContent = item ? '주유 기록 수정' : '주유 기록 추가';
    document.getElementById('fuelDateInput').value = item?.date || toDateKey(new Date());
    document.getElementById('fuelOdoInput').value = item?.odometer ?? getEffectiveCarOdometer();
    document.getElementById('fuelStationInput').value = item?.stationName || '';
    document.getElementById('fuelCostInput').value = item ? item.totalCost : '';
    document.getElementById('fuelPplInput').value = item && item.pricePerLiter ? item.pricePerLiter : '';
    document.getElementById('fuelMemoInput').value = item?.memo || '';
    document.getElementById('btnDeleteFuel').classList.toggle('hidden', !item);
    updateFuelCalcPreview();
    document.getElementById('fuelModal').classList.remove('hidden');
  }

  function updateFuelCalcPreview() {
    const cost = Number(document.getElementById('fuelCostInput').value) || 0;
    const ppl = Number(document.getElementById('fuelPplInput').value) || 0;
    const box = document.getElementById('fuelCalcBox');
    if (cost > 0 && ppl > 0) {
      document.getElementById('fuelCalcLiters').textContent = `${(cost / ppl).toFixed(2)} L`;
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
  }

  let editingMaintId = null;
  let maintSelectedCons = new Set();
  function openMaintModal(id = null) {
    editingMaintId = id;
    const item = id ? store.maintenanceLogs.find((m) => m.id === id) : null;
    const consNames = (store.consumables || []).map((c) => c.name);
    maintSelectedCons = new Set((item?.items || []).filter((it) => consNames.includes(it)));
    const customText = (item?.items || []).filter((it) => !consNames.includes(it)).join(', ');

    document.getElementById('maintModalTitle').textContent = item ? '정비 이력 수정' : '정비소 방문 이력 등록';
    document.getElementById('maintDateInput').value = item?.date || toDateKey(new Date());
    document.getElementById('maintOdoInput').value = item?.odometer ?? getEffectiveCarOdometer();
    document.getElementById('maintShopInput').value = item?.shopName || '';
    document.getElementById('maintCostInput').value = item ? item.totalCost : '';
    document.getElementById('maintCustomItemsInput').value = customText;
    document.getElementById('maintMemoInput').value = item?.memo || '';
    document.getElementById('chkMaintSyncConsumables').checked = !item;
    document.getElementById('btnDeleteMaint').classList.toggle('hidden', !item);

    const chipsEl = document.getElementById('maintConsumableChips');
    chipsEl.innerHTML = consNames.map((n) => `
      <button type="button" class="alias-chip ${maintSelectedCons.has(n) ? 'active' : ''}" data-maint-chip="${escapeHtml(n)}"
        style="${maintSelectedCons.has(n) ? 'background:var(--blue);color:#fff;border-color:var(--blue);' : ''}">${escapeHtml(n)}</button>
    `).join('');
    document.getElementById('maintSyncRow').classList.toggle('hidden', maintSelectedCons.size === 0);

    chipsEl.querySelectorAll('[data-maint-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.maintChip;
        if (maintSelectedCons.has(name)) maintSelectedCons.delete(name);
        else maintSelectedCons.add(name);
        const sel = maintSelectedCons.has(name);
        btn.style.background = sel ? 'var(--blue)' : '';
        btn.style.color = sel ? '#fff' : '';
        btn.style.borderColor = sel ? 'var(--blue)' : '';
        document.getElementById('maintSyncRow').classList.toggle('hidden', maintSelectedCons.size === 0);
      });
    });

    document.getElementById('maintModal').classList.remove('hidden');
  }

  let editingWashId = null;
  let washSelectedPresets = new Set();
  const WASH_PRESETS = ['손세차', '자동세차', '셀프세차', '디테일링', '실내클리닝', '하부세차', '왁스/코팅'];
  function openWashModal(id = null) {
    editingWashId = id;
    const item = id ? store.washLogs.find((w) => w.id === id) : null;
    washSelectedPresets = new Set((item?.items || []).filter((it) => WASH_PRESETS.includes(it)));
    const customText = (item?.items || []).filter((it) => !WASH_PRESETS.includes(it)).join(', ');

    document.getElementById('washModalTitle').textContent = item ? '세차 이력 수정' : '세차 이력 등록';
    document.getElementById('washDateInput').value = item?.date || toDateKey(new Date());
    document.getElementById('washOdoInput').value = item?.odometer ?? getEffectiveCarOdometer();
    document.getElementById('washShopInput').value = item?.shopName || '';
    document.getElementById('washCostInput').value = item ? item.totalCost : '';
    document.getElementById('washCustomItemsInput').value = customText;
    document.getElementById('washMemoInput').value = item?.memo || '';
    document.getElementById('btnDeleteWash').classList.toggle('hidden', !item);

    const chipsEl = document.getElementById('washPresetChips');
    chipsEl.innerHTML = WASH_PRESETS.map((n) => `
      <button type="button" class="alias-chip" data-wash-chip="${escapeHtml(n)}"
        style="${washSelectedPresets.has(n) ? 'background:var(--blue);color:#fff;border-color:var(--blue);' : ''}">${escapeHtml(n)}</button>
    `).join('');

    chipsEl.querySelectorAll('[data-wash-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.washChip;
        if (washSelectedPresets.has(name)) washSelectedPresets.delete(name);
        else washSelectedPresets.add(name);
        const sel = washSelectedPresets.has(name);
        btn.style.background = sel ? 'var(--blue)' : '';
        btn.style.color = sel ? '#fff' : '';
        btn.style.borderColor = sel ? 'var(--blue)' : '';
      });
    });

    document.getElementById('washModal').classList.remove('hidden');
  }

  let editingOtherId = null;
  function openOtherModal(id = null) {
    editingOtherId = id;
    const item = id ? (store.otherLogs || []).find((o) => o.id === id) : null;
    document.getElementById('otherModalTitle').textContent = item ? '기타 지출 수정' : '기타 지출 등록';
    document.getElementById('otherDateInput').value = item?.date || toDateKey(new Date());
    document.getElementById('otherCostInput').value = item ? item.totalCost : '';
    document.getElementById('otherTitleInput').value = item?.title || '';
    document.getElementById('otherMemoInput').value = item?.memo || '';
    document.getElementById('btnDeleteOther').classList.toggle('hidden', !item);
    document.getElementById('otherModal').classList.remove('hidden');
  }

  let editingAlertId = null;
  function openCustomAlertModal(id = null) {
    editingAlertId = id;
    const item = id ? (store.customAlerts || []).find((a) => a.id === id) : null;
    document.getElementById('customAlertModalTitle').textContent = item ? '케어 알림 수정' : '케어 알림 추가';
    document.getElementById('alertTitleInput').value = item?.title || '';
    document.getElementById('alertDateInput').value = item?.date || toDateKey(new Date());
    document.getElementById('alertRepeatMonthsInput').value = item?.repeatMonths ?? 0;
    document.getElementById('alertMemoInput').value = item?.memo || '';
    document.getElementById('btnDeleteAlert').classList.toggle('hidden', !item);
    document.getElementById('customAlertModal').classList.remove('hidden');
  }

  function renderSettingsCustomAlerts() {
    const listEl = document.getElementById('settingsCustomAlertList');
    if (!listEl) return;
    const alerts = [...(store.customAlerts || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    if (!alerts.length) {
      listEl.innerHTML = `<div class="hint-text" style="margin:0;">등록된 맞춤 알림이 없습니다.</div>`;
      return;
    }
    listEl.innerHTML = alerts.map((a) => `
      <div class="settings-alert-item">
        <div style="min-width:0;flex:1;">
          <div style="font-size:12.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(a.title)}</div>
          <div style="font-size:11px;color:var(--muted);">${formatDotDate(a.date)}${a.repeatMonths > 0 ? ` · ${a.repeatMonths}개월 반복` : ''}</div>
        </div>
        <button type="button" class="btn-soft btn-sm" data-edit-custom-alert="${escapeHtml(a.id)}">수정</button>
      </div>
    `).join('');
    listEl.querySelectorAll('[data-edit-custom-alert]').forEach((btn) => {
      btn.addEventListener('click', () => openCustomAlertModal(btn.dataset.editCustomAlert));
    });
  }

  function tryAutoSaveModal(modalId) {
    if (modalId === 'memoEditModal') {
      const txt = document.getElementById('memoTextInput')?.value.trim();
      if (txt) saveMemoEdit(false);
      return;
    }
    if (modalId === 'placeEditModal') {
      const name = document.getElementById('placeNameInput')?.value.trim();
      if (name) savePlaceEdit(false);
      return;
    }
    if (modalId === 'consumableModal') {
      const name = document.getElementById('consNameInput')?.value.trim();
      const km = Number(document.getElementById('consIntervalKmInput')?.value) || 0;
      const months = Number(document.getElementById('consIntervalMonthsInput')?.value) || 0;
      if (name && (km > 0 || months > 0)) {
        document.getElementById('consumableForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
      return;
    }
    if (modalId === 'fuelModal') {
      const cost = Number(document.getElementById('fuelCostInput')?.value) || 0;
      if (cost > 0) {
        document.getElementById('fuelForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
      return;
    }
    if (modalId === 'maintModal') {
      const customList = (document.getElementById('maintCustomItemsInput')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (maintSelectedCons.size > 0 || customList.length > 0) {
        document.getElementById('maintForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
      return;
    }
    if (modalId === 'washModal') {
      const shop = document.getElementById('washShopInput')?.value.trim();
      const cost = Number(document.getElementById('washCostInput')?.value) || 0;
      const memo = document.getElementById('washMemoInput')?.value.trim();
      const custom = document.getElementById('washCustomItemsInput')?.value.trim();
      if (editingWashId || shop || cost > 0 || memo || custom || washSelectedPresets.size > 0) {
        document.getElementById('washForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
      return;
    }
    if (modalId === 'otherModal') {
      const title = document.getElementById('otherTitleInput')?.value.trim();
      const cost = Number(document.getElementById('otherCostInput')?.value) || 0;
      if (title && cost > 0) {
        document.getElementById('otherForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
      return;
    }
    if (modalId === 'lightCareModal') {
      const name = document.getElementById('lightCareNameInput')?.value.trim();
      const days = Number(document.getElementById('lightCareDaysInput')?.value) || 0;
      const km = Number(document.getElementById('lightCareKmInput')?.value) || 0;
      if (name && (days > 0 || km > 0)) {
        document.getElementById('lightCareForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
      return;
    }
    if (modalId === 'customAlertModal') {
      const title = document.getElementById('alertTitleInput')?.value.trim();
      const date = document.getElementById('alertDateInput')?.value;
      if (title && date) {
        document.getElementById('customAlertForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
    }
  }

  function bindCarAndCareEvents() {
    // Car subtabs & Add button
    document.querySelectorAll('.car-subtab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        carSubTab = btn.dataset.carSub;
        renderCarTab();
      });
    });
    document.getElementById('btnCarAddAction')?.addEventListener('click', () => {
      if (carSubTab === 'consumables') openConsumableModal(null);
      else if (carSubTab === 'fuel') openFuelModal(null);
      else if (carSubTab === 'maintenance') openMaintModal(null);
      else if (carSubTab === 'wash') openWashModal(null);
      else openOtherModal(null);
    });
    document.getElementById('btnCareAddAlert')?.addEventListener('click', () => openCustomAlertModal(null));

    // Car Cost Stats controls
    document.querySelectorAll('.car-cost-period-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        carCostPeriod = btn.dataset.carPeriod;
        renderCarCostStats();
      });
    });
    document.getElementById('btnCarCostPrev')?.addEventListener('click', () => {
      if (carCostSwipeCtrl) carCostSwipeCtrl.animateTo('prev');
      else stepCarCostPeriod(-1);
    });
    document.getElementById('btnCarCostNext')?.addEventListener('click', () => {
      if (carCostSwipeCtrl) carCostSwipeCtrl.animateTo('next');
      else stepCarCostPeriod(1);
    });
    document.getElementById('btnCarCostNow')?.addEventListener('click', () => {
      const now = new Date();
      carCostDayYear = now.getFullYear();
      carCostDayMonth = now.getMonth() + 1;
      carCostMonthYear = now.getFullYear();
      carCostYearEnd = Math.max(now.getFullYear(), 2026);
      renderCarCostStats();
    });

    // Consumable form
    document.getElementById('consumableForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('consNameInput').value.trim();
      const km = Number(document.getElementById('consIntervalKmInput').value) || 0;
      const months = Number(document.getElementById('consIntervalMonthsInput').value) || 0;
      if (!name) return showToast('소모품명을 입력해 주세요.');
      if (!km && !months) return showToast('교체 주기(거리 또는 기간) 중 하나 이상 입력해 주세요.');
      const entry = {
        id: editingConsId || carUid('cons'),
        name,
        intervalKm: km > 0 ? km : undefined,
        intervalMonths: months > 0 ? months : undefined,
        lastReplacedDate: document.getElementById('consLastDateInput').value || toDateKey(new Date()),
        lastReplacedOdometer: Math.max(0, Number(document.getElementById('consLastOdoInput').value) || 0),
        memo: document.getElementById('consMemoInput').value.trim() || undefined
      };
      if (editingConsId) {
        store.consumables = store.consumables.map((c) => (c.id === editingConsId ? entry : c));
      } else {
        store.consumables.push(entry);
      }
      saveStore();
      document.getElementById('consumableModal').classList.add('hidden');
      renderAll();
      showToast(editingConsId ? '소모품을 수정했습니다.' : '소모품을 추가했습니다.');
    });
    document.getElementById('btnDeleteCons')?.addEventListener('click', () => {
      if (!editingConsId || !confirm('이 소모품 항목을 삭제하시겠습니까?')) return;
      store.consumables = store.consumables.filter((c) => c.id !== editingConsId);
      saveStore();
      document.getElementById('consumableModal').classList.add('hidden');
      renderAll();
      showToast('소모품을 삭제했습니다.');
    });

    // Fuel form
    document.getElementById('fuelCostInput')?.addEventListener('input', updateFuelCalcPreview);
    document.getElementById('fuelPplInput')?.addEventListener('input', updateFuelCalcPreview);
    document.getElementById('fuelForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const totalCost = Math.max(0, Number(document.getElementById('fuelCostInput').value) || 0);
      if (totalCost <= 0) return showToast('주유 금액을 입력해 주세요.');
      const ppl = Math.max(0, Number(document.getElementById('fuelPplInput').value) || 0);
      const liters = ppl > 0 ? Number((totalCost / ppl).toFixed(2)) : 0;
      const odometer = Math.max(0, Number(document.getElementById('fuelOdoInput').value) || 0);
      const existing = editingFuelId ? store.fuelLogs.find((f) => f.id === editingFuelId) : null;
      const entry = {
        id: editingFuelId || carUid('fuel'),
        date: document.getElementById('fuelDateInput').value || toDateKey(new Date()),
        stationName: document.getElementById('fuelStationInput').value.trim() || '주유소',
        totalCost,
        pricePerLiter: ppl,
        liters,
        odometer,
        memo: document.getElementById('fuelMemoInput').value.trim(),
        createdAt: existing?.createdAt || Date.now()
      };
      if (editingFuelId) {
        store.fuelLogs = store.fuelLogs.map((f) => (f.id === editingFuelId ? entry : f));
      } else {
        store.fuelLogs.push(entry);
      }
      updateCarOdometerIfHigher(odometer, entry.date);
      saveStore();
      document.getElementById('fuelModal').classList.add('hidden');
      renderAll();
      showToast('주유 기록을 저장했습니다.');
    });
    document.getElementById('btnDeleteFuel')?.addEventListener('click', () => {
      if (!editingFuelId || !confirm('이 주유 기록을 삭제하시겠습니까?')) return;
      store.fuelLogs = store.fuelLogs.filter((f) => f.id !== editingFuelId);
      saveStore();
      document.getElementById('fuelModal').classList.add('hidden');
      renderAll();
      showToast('주유 기록을 삭제했습니다.');
    });

    // Maintenance form
    document.getElementById('maintForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const customList = document.getElementById('maintCustomItemsInput').value.split(',').map((s) => s.trim()).filter(Boolean);
      const items = [...Array.from(maintSelectedCons), ...customList];
      if (!items.length) return showToast('점검·교체 항목을 1개 이상 선택하거나 입력해 주세요.');
      const date = document.getElementById('maintDateInput').value || toDateKey(new Date());
      const odometer = Math.max(0, Number(document.getElementById('maintOdoInput').value) || 0);
      const existing = editingMaintId ? store.maintenanceLogs.find((m) => m.id === editingMaintId) : null;
      const entry = {
        id: editingMaintId || carUid('maint'),
        date,
        shopName: document.getElementById('maintShopInput').value.trim() || '정비소',
        items,
        totalCost: Math.max(0, Number(document.getElementById('maintCostInput').value) || 0),
        odometer,
        memo: document.getElementById('maintMemoInput').value.trim(),
        createdAt: existing?.createdAt || Date.now()
      };
      if (editingMaintId) {
        store.maintenanceLogs = store.maintenanceLogs.map((m) => (m.id === editingMaintId ? entry : m));
      } else {
        store.maintenanceLogs.push(entry);
      }
      if (document.getElementById('chkMaintSyncConsumables').checked && maintSelectedCons.size > 0) {
        store.consumables = store.consumables.map((c) => (
          maintSelectedCons.has(c.name)
            ? { ...c, lastReplacedDate: date, lastReplacedOdometer: odometer }
            : c
        ));
      }
      updateCarOdometerIfHigher(odometer, date);
      saveStore();
      document.getElementById('maintModal').classList.add('hidden');
      renderAll();
      showToast('정비 이력을 저장했습니다.');
    });
    document.getElementById('btnDeleteMaint')?.addEventListener('click', () => {
      if (!editingMaintId || !confirm('이 정비 이력을 삭제하시겠습니까?')) return;
      store.maintenanceLogs = store.maintenanceLogs.filter((m) => m.id !== editingMaintId);
      saveStore();
      document.getElementById('maintModal').classList.add('hidden');
      renderAll();
      showToast('정비 이력을 삭제했습니다.');
    });

    // Wash form (세차 이력)
    document.getElementById('washForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const customList = document.getElementById('washCustomItemsInput').value.split(',').map((s) => s.trim()).filter(Boolean);
      const items = [...Array.from(washSelectedPresets), ...customList];
      if (!items.length) items.push('세차');
      const date = document.getElementById('washDateInput').value || toDateKey(new Date());
      const odometer = Math.max(0, Number(document.getElementById('washOdoInput').value) || 0);
      const existing = editingWashId ? store.washLogs.find((w) => w.id === editingWashId) : null;
      const entry = {
        id: editingWashId || carUid('wash'),
        date,
        shopName: document.getElementById('washShopInput').value.trim() || '세차장',
        items,
        totalCost: Math.max(0, Number(document.getElementById('washCostInput').value) || 0),
        odometer,
        memo: document.getElementById('washMemoInput').value.trim(),
        createdAt: existing?.createdAt || Date.now()
      };
      if (editingWashId) {
        store.washLogs = store.washLogs.map((w) => (w.id === editingWashId ? entry : w));
      } else {
        store.washLogs.push(entry);
      }
      updateCarOdometerIfHigher(odometer, date);
      saveStore();
      document.getElementById('washModal').classList.add('hidden');
      renderAll();
      showToast('세차 이력을 저장했습니다.');
    });
    document.getElementById('btnDeleteWash')?.addEventListener('click', () => {
      if (!editingWashId || !confirm('이 세차 이력을 삭제하시겠습니까?')) return;
      store.washLogs = store.washLogs.filter((w) => w.id !== editingWashId);
      saveStore();
      document.getElementById('washModal').classList.add('hidden');
      renderAll();
      showToast('세차 이력을 삭제했습니다.');
    });

    // Other expense form (기타 지출)
    document.querySelectorAll('.other-preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.getElementById('otherTitleInput').value = chip.dataset.otherTitle;
      });
    });
    document.getElementById('otherForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = document.getElementById('otherTitleInput').value.trim();
      const totalCost = Math.max(0, Number(document.getElementById('otherCostInput').value) || 0);
      if (!title) return showToast('항목/내역명을 입력해 주세요.');
      const date = document.getElementById('otherDateInput').value || toDateKey(new Date());
      const existing = editingOtherId ? (store.otherLogs || []).find((o) => o.id === editingOtherId) : null;
      const entry = {
        id: editingOtherId || carUid('other'),
        date,
        title,
        totalCost,
        memo: document.getElementById('otherMemoInput').value.trim(),
        createdAt: existing?.createdAt || Date.now()
      };
      if (editingOtherId) {
        store.otherLogs = store.otherLogs.map((o) => (o.id === editingOtherId ? entry : o));
      } else {
        store.otherLogs.push(entry);
      }
      saveStore();
      document.getElementById('otherModal').classList.add('hidden');
      renderAll();
      showToast('기타 지출을 저장했습니다.');
    });
    document.getElementById('btnDeleteOther')?.addEventListener('click', () => {
      if (!editingOtherId || !confirm('이 기타 지출 내역을 삭제하시겠습니까?')) return;
      store.otherLogs = store.otherLogs.filter((o) => o.id !== editingOtherId);
      saveStore();
      document.getElementById('otherModal').classList.add('hidden');
      renderAll();
      showToast('기타 지출을 삭제했습니다.');
    });

    // Light care item form (소소한 소모품 추가/수정)
    document.querySelectorAll('.lc-cycle-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.getElementById('lightCareDaysInput').value = chip.dataset.lcDays;
      });
    });
    document.getElementById('lightCareForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('lightCareNameInput').value.trim();
      const icon = normalizeLightCareIcon(document.getElementById('lightCareIconInput').value);
      const days = Math.max(0, Math.round(Number(document.getElementById('lightCareDaysInput').value) || 0));
      const km = Math.max(0, Math.round(Number(document.getElementById('lightCareKmInput').value) || 0));
      if (!name) return showToast('소모품 이름을 입력해 주세요.');
      if (!days && !km) return showToast('권장 주기(일 또는 km)를 하나 이상 입력해 주세요.');
      const lastDate = document.getElementById('lightCareLastDateInput').value || '';
      const memo = document.getElementById('lightCareMemoInput').value.trim();
      const items = getLightCareItems();
      const existing = editingLightCareId ? items.find((it) => it.id === editingLightCareId) : null;
      const odometer = Math.max(0, Math.round(getEffectiveCarOdometer()));
      const entry = {
        id: editingLightCareId || carUid('light'),
        icon,
        name,
        intervalDays: days,
        intervalKm: km,
        memo,
        lastDoneDate: lastDate,
        lastDoneOdometer: lastDate ? (existing && existing.lastDoneDate === lastDate ? Number(existing.lastDoneOdometer || 0) : odometer) : 0
      };
      if (editingLightCareId) {
        store.car.lightCareItems = items.map((it) => (it.id === editingLightCareId ? entry : it));
      } else {
        store.car.lightCareItems = [...items, entry];
      }
      store.car.updatedAt = Date.now();
      saveStore();
      document.getElementById('lightCareModal').classList.add('hidden');
      renderAll();
      showToast(editingLightCareId ? '소소한 소모품을 수정했습니다.' : '소소한 소모품을 추가했습니다.');
    });
    document.getElementById('btnDeleteLightCare')?.addEventListener('click', () => {
      if (!editingLightCareId) return;
      if (deleteLightCareItem(editingLightCareId)) {
        document.getElementById('lightCareModal').classList.add('hidden');
      }
    });

    // Custom alert form (알림 추가/수정)
    document.querySelectorAll('.alert-preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.getElementById('alertTitleInput').value = chip.dataset.alertTitle;
      });
    });
    document.getElementById('customAlertForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = document.getElementById('alertTitleInput').value.trim();
      const date = document.getElementById('alertDateInput').value;
      if (!title || !date) return showToast('알림 제목과 예정일을 입력해 주세요.');
      const existing = editingAlertId ? store.customAlerts.find((a) => a.id === editingAlertId) : null;
      const entry = {
        id: editingAlertId || carUid('alert'),
        title,
        date,
        repeatMonths: Math.max(0, Number(document.getElementById('alertRepeatMonthsInput').value) || 0),
        memo: document.getElementById('alertMemoInput').value.trim(),
        createdAt: existing?.createdAt || Date.now()
      };
      if (editingAlertId) {
        store.customAlerts = store.customAlerts.map((a) => (a.id === editingAlertId ? entry : a));
      } else {
        store.customAlerts.push(entry);
      }
      saveStore();
      document.getElementById('customAlertModal').classList.add('hidden');
      renderSettingsCustomAlerts();
      renderAll();
      showToast('알림을 저장했습니다.');
    });
    document.getElementById('btnDeleteAlert')?.addEventListener('click', () => {
      if (!editingAlertId || !confirm('이 알림을 삭제하시겠습니까?')) return;
      store.customAlerts = store.customAlerts.filter((a) => a.id !== editingAlertId);
      saveStore();
      document.getElementById('customAlertModal').classList.add('hidden');
      renderSettingsCustomAlerts();
      renderAll();
      showToast('알림을 삭제했습니다.');
    });
  }

  // ==================== Place 1-Min Stop Detection (Gas / Maintenance / Wash) ====================
  let gasStopAnchor = null; // { lat, lng, sinceMs }
  let gasLookupCache = { lat: 0, lng: 0, ts: 0, detected: null };
  let gasPromptCooldownUntil = 0;
  let lastDetectedPlace = { type: 'fuel', name: '' };
  let lastDetectedGasPrice = 0;

  function resetGasStationStopState() {
    gasStopAnchor = null;
  }

  function getFallbackFuelPrice(stationName) {
    const logs = [...(store.fuelLogs || [])]
      .filter((f) => Number(f.pricePerLiter || 0) > 0)
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
    if (!logs.length) return 0;
    if (stationName) {
      const norm = stationName.replace(/\s+/g, '').toLowerCase();
      const same = logs.find((f) => (f.stationName || '').replace(/\s+/g, '').toLowerCase() === norm);
      if (same) return Number(same.pricePerLiter);
    }
    return Number(logs[0].pricePerLiter || 0);
  }

  async function fetchGasPriceForStation(lat, lng, stationName) {
    const np = nativePlugin();
    const apiKey = (settings.opinetApiKey || '').trim();
    if (np && apiKey && typeof np.fetchOpinetGasPrice === 'function') {
      try {
        const res = await np.fetchOpinetGasPrice({ lat, lng, apiKey, stationName });
        if (res && Number(res.price) > 0) {
          return { price: Number(res.price), isLive: true };
        }
      } catch {}
    }
    return { price: getFallbackFuelPrice(stationName), isLive: false };
  }

  function kakaoSearchCategory(places, code, loc, radius) {
    return new Promise((resolve) => {
      try {
        places.categorySearch(
          code,
          (data, status) => {
            if (status === window.kakao.maps.services.Status.OK && Array.isArray(data) && data.length) {
              const nearest = data[0];
              if (Number(nearest.distance || 999) <= radius && nearest.place_name) {
                return resolve(nearest.place_name);
              }
            }
            resolve(null);
          },
          { location: loc, radius, sort: window.kakao.maps.services.SortBy.DISTANCE }
        );
      } catch { resolve(null); }
    });
  }

  function kakaoSearchKeyword(places, keyword, loc, radius) {
    return new Promise((resolve) => {
      try {
        places.keywordSearch(
          keyword,
          (data, status) => {
            if (status === window.kakao.maps.services.Status.OK && Array.isArray(data) && data.length) {
              const nearest = data[0];
              if (Number(nearest.distance || 999) <= radius && nearest.place_name) {
                return resolve(nearest.place_name);
              }
            }
            resolve(null);
          },
          { location: loc, radius, sort: window.kakao.maps.services.SortBy.DISTANCE }
        );
      } catch { resolve(null); }
    });
  }

  async function findNearbyMaintShopKakao(lat, lng) {
    if (!window.kakao?.maps?.services) {
      initKakaoSdk();
      return null;
    }
    const places = new window.kakao.maps.services.Places();
    const loc = new window.kakao.maps.LatLng(lat, lng);
    const autoQName = await kakaoSearchKeyword(places, '오토큐', loc, 70);
    if (autoQName) return autoQName;
    return await kakaoSearchKeyword(places, '자동차정비', loc, 70);
  }

  async function findNearbyAutoPlaceKakao(lat, lng) {
    if (!window.kakao?.maps?.services) {
      initKakaoSdk();
      return null;
    }
    const places = new window.kakao.maps.services.Places();
    const loc = new window.kakao.maps.LatLng(lat, lng);

    // 1. 주유소/충전소 (OL7)
    const gasName = await kakaoSearchCategory(places, 'OL7', loc, 65);
    if (gasName) return { type: 'fuel', name: gasName };

    // 2. 세차장
    const washName = await kakaoSearchKeyword(places, '세차', loc, 70);
    if (washName) return { type: 'wash', name: washName };

    return null;
  }

  function showPlaceStopPrompt(type, placeName, gasPrice = 0, isLivePrice = false) {
    lastDetectedPlace = { type, name: placeName };
    lastDetectedGasPrice = Number(gasPrice || 0);

    // 네이티브와 15분 쿨다운 공유 (같은 정차로 상단 알림이 중복으로 뜨지 않게)
    const shownAt = Date.now();
    gasPromptCooldownUntil = Math.max(gasPromptCooldownUntil, shownAt + PLACE_ALERT_COOLDOWN_MS);
    const nPlugin = nativePlugin();
    if (nPlugin && typeof nPlugin.markPlacePromptShown === 'function') {
      try { nPlugin.markPlacePromptShown({ type, name: placeName, ts: shownAt }); } catch {}
    }

    const titleEl = document.getElementById('gasStationPromptTitle');
    const textEl = document.getElementById('gasStationPromptText');
    const actionBtn = document.getElementById('btnOpenFuelFromPrompt');

    const meta = {
      fuel: { title: '⛽ 주유소 정차 감지', btn: '⛽ 주유 기록하기', verb: '주유 기록을 남기시겠습니까?' },
      maint: { title: '🔧 정비소 정차 감지', btn: '🔧 정비 기록하기', verb: '정비 이력을 기록하시겠습니까?' },
      wash: { title: '🫧 세차장 정차 감지', btn: '🫧 세차 기록하기', verb: '세차 이력을 기록하시겠습니까?' }
    }[type] || { title: '⛽ 주유소 정차 감지', btn: '⛽ 주유 기록하기', verb: '주유 기록을 남기시겠습니까?' };

    if (titleEl) titleEl.textContent = meta.title;
    if (actionBtn) actionBtn.textContent = meta.btn;
    if (textEl) {
      const priceNote = type === 'fuel' && lastDetectedGasPrice > 0
        ? ` (${isLivePrice ? '실시간 휘발유 ' : '최근 단가 '}${formatNumber(lastDetectedGasPrice)}원/L)`
        : '';
      textEl.textContent = `'${placeName}'${priceNote}에 1분 이상 정차 중입니다. 지금 ${meta.verb}`;
    }
    document.getElementById('gasStationPromptModal')?.classList.remove('hidden');

    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(meta.title, {
          body: `${placeName}에 1분 이상 정차 중입니다. ${meta.verb}`
        });
      } catch {}
    }
  }

  let lastMaintLookupTs = 0;

  async function handleGasStationStopCheck(lat, lng, speedKmh, source) {
    if (settings.fuelStationAlertEnabled === false) return;
    if (!liveState.active) {
      gasStopAnchor = null;
      return;
    }
    // 조건: 차량 블루투스에 연결되어 있을 것
    if (source !== 'bluetooth') return;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    const now = Date.now();
    if (now < gasPromptCooldownUntil) return;

    const spd = Number(speedKmh || 0);

    // ★ 정비소(오토큐 등): 반경 70m 이내 + 시속 10km 미만이면 즉시 인식 (도착 후 바로 시동 끄는 경우 대응)
    if (spd < 10 && now - lastMaintLookupTs >= 15000) {
      lastMaintLookupTs = now;
      const maintName = await findNearbyMaintShopKakao(lat, lng);
      if (maintName) {
        gasPromptCooldownUntil = now + 15 * 60 * 1000; // 15분 쿨다운
        gasStopAnchor = null;
        showPlaceStopPrompt('maint', maintName);
        return;
      }
    }

    // 정차 중이 아니면(속도 8km/h 이상) 주유소/세차장 1분 정차 앵커 리셋
    if (spd >= 8) {
      gasStopAnchor = null;
      return;
    }

    if (!gasStopAnchor) {
      gasStopAnchor = { lat, lng, sinceMs: now };
      return;
    }

    const movedM = window.DriveGpsFilter?.haversineMeters
      ? window.DriveGpsFilter.haversineMeters(gasStopAnchor.lat, gasStopAnchor.lng, lat, lng)
      : 0;

    // 35m 이상 이동했으면 새 위치로 앵커 재설정
    if (movedM > 35) {
      gasStopAnchor = { lat, lng, sinceMs: now };
      return;
    }

    // 1분(60초) 이상 정차 확인
    if (now - gasStopAnchor.sinceMs < 60000) return;

    // 같은 위치 15초 이내 중복 API 호출 방지
    const distFromCache = window.DriveGpsFilter?.haversineMeters
      ? window.DriveGpsFilter.haversineMeters(gasLookupCache.lat, gasLookupCache.lng, lat, lng)
      : 999;

    let detected = null;
    if (distFromCache < 50 && now - gasLookupCache.ts < 15000) {
      detected = gasLookupCache.detected;
    } else {
      detected = await findNearbyAutoPlaceKakao(lat, lng);
      gasLookupCache = { lat, lng, ts: now, detected };
    }

    if (detected && detected.name) {
      gasPromptCooldownUntil = now + 15 * 60 * 1000; // 15분 쿨다운
      gasStopAnchor = null;
      if (detected.type === 'fuel') {
        const priceInfo = await fetchGasPriceForStation(lat, lng, detected.name);
        showPlaceStopPrompt('fuel', detected.name, priceInfo.price, priceInfo.isLive);
      } else {
        showPlaceStopPrompt(detected.type, detected.name);
      }
    }
  }

  function openLogModalForPlace(alert) {
    const type = alert?.type === 'maint' ? 'maint' : alert?.type === 'wash' ? 'wash' : 'fuel';
    const name = alert?.name || '';
    const alertTs = Number(alert?.ts || Date.now());
    if (Number.isFinite(alertTs) && alertTs > 0) {
      gasPromptCooldownUntil = Math.max(gasPromptCooldownUntil, alertTs + PLACE_ALERT_COOLDOWN_MS);
    }
    gasStopAnchor = null;
    document.getElementById('gasStationPromptModal')?.classList.add('hidden');
    lastDetectedPlace = { type, name };
    activeTab = 'car';
    carSubTab = type === 'maint' ? 'maintenance' : type === 'wash' ? 'wash' : 'fuel';
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'car'));
    document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === 'tab-car'));
    renderCarTab();

    if (type === 'maint') {
      openMaintModal(null);
      const shopEl = document.getElementById('maintShopInput');
      if (shopEl && name) shopEl.value = name;
    } else if (type === 'wash') {
      openWashModal(null);
      const shopEl = document.getElementById('washShopInput');
      if (shopEl && name) shopEl.value = name;
    } else {
      openFuelModal(null);
      const stInput = document.getElementById('fuelStationInput');
      if (stInput && name) stInput.value = name;
      const pplInput = document.getElementById('fuelPplInput');
      const price = Number(alert?.gasPrice || 0);
      if (pplInput && price > 0) {
        pplInput.value = String(price);
        updateFuelCalcPreview();
      }
    }

    // 알림이 발생한 날짜가 오늘이 아니면 모달 날짜를 그 날짜로 맞춘다
    const alertDate = String(alert?.date || '');
    if (isValidDeepLinkDate(alertDate)) {
      const dateEl = document.getElementById(type === 'maint' ? 'maintDateInput' : type === 'wash' ? 'washDateInput' : 'fuelDateInput');
      if (dateEl) dateEl.value = alertDate;
    }

    // 네이티브 알림 탭으로 열린 주유소는 오피넷 실시간 단가(또는 최근 단가)로 L당 가격을 채워 준다
    if (type === 'fuel' && !Number(alert?.gasPrice || 0)) {
      const lat = Number(alert?.lat || 0);
      const lng = Number(alert?.lng || 0);
      const fillPrice = (priceInfo) => {
        const pplInput = document.getElementById('fuelPplInput');
        if (pplInput && !pplInput.value && priceInfo && Number(priceInfo.price) > 0) {
          pplInput.value = String(priceInfo.price);
          updateFuelCalcPreview();
        }
      };
      if (lat && lng && Number.isFinite(lat) && Number.isFinite(lng)) {
        fetchGasPriceForStation(lat, lng, name).then(fillPrice).catch(() => {});
      } else {
        const fallbackPrice = getFallbackFuelPrice(name);
        if (fallbackPrice > 0) fillPrice({ price: fallbackPrice });
      }
    }
  }

  document.getElementById('btnOpenFuelFromPrompt')?.addEventListener('click', () => {
    openLogModalForPlace({
      type: lastDetectedPlace.type,
      name: lastDetectedPlace.name,
      gasPrice: lastDetectedGasPrice,
      ts: Date.now()
    });
  });

  // 정차 중 GPS 콜백이 뜸할 때도 1분 경과를 감지할 수 있도록 5초마다 확인
  setInterval(() => {
    if (!liveState.active || liveState.source !== 'bluetooth') return;
    const pt = liveState.lastNativePt
      ? liveState.lastNativePt
      : liveState.lastBrowserPt
        ? { lat: liveState.lastBrowserPt.lat, lng: liveState.lastBrowserPt.lng, speedKmh: liveState.currentSpeedKmh }
        : null;
    if (pt) {
      handleGasStationStopCheck(pt.lat, pt.lng, pt.speedKmh, liveState.source);
    }
  }, 5000);

  // ==================== SPA Back Navigation (Edge swipe / Android back) ====================
  /* [drivelog-nav-back] 시작 — 갤럭시 엣지 스와이프·Android 뒤로가기(popstate) 히스토리 컨트롤러
     Capacitor BridgeActivity는 WebView.canGoBack() → webView.goBack() 으로 뒤로가기를 넘기므로
     히스토리 항목이 쌓여 있으면 popstate 로 들어온다.
     1) 모달·전체화면 지도·모달 안 패널이 열려 있으면 가장 위 항목부터 그 오버레이의 '여백 터치 닫기'(자동 저장 포함) 로직으로 닫는다.
     2) 오버레이가 없으면 직전에 보던 탭/하위 보기(차계부 서브탭·캘린더 보기·통계 기간)로 되돌아간다.
     3) 최초 화면(기본 탭)에서 한 번 더 스와이프하면 WebView가 앱을 닫는다.
     UI로 닫거나 되돌아가면 브라우저 히스토리도 같은 만큼 맞춰 다음 스와이프가 한 번에 올바른 곳으로 가게 한다. */
  function initDriveLogBackNavigation() {
    if (window.__driveLogNavReady) return;
    window.__driveLogNavReady = true;

    const MARK = 'driveLogNav';
    const OVERLAY_SEL = '.modal-backdrop, .trip-map-modal, .map-card.fullscreen, #nearbyPlacePanel, #btDeviceList';

    let seq = 0;
    let viewStack = [];    // [{ id, key, snap }] — 아래(0)가 최초 화면
    let overlayStack = []; // [{ id, el }] — 열린 순서(마지막이 가장 위)
    let histIds = [0];     // 브라우저 히스토리 항목과 1:1 대응하는 논리 항목 id
    let histPos = 0;
    let goPending = false;
    let applyingPop = false;
    let reconcileQueued = false;

    function stateOf(id) { const o = {}; o[MARK] = 1; o.id = id; return o; }
    function stateId(st) {
      return (st && typeof st === 'object' && st[MARK] === 1 && typeof st.id === 'number') ? st.id : -1;
    }

    // ---- 화면(탭 · 하위 보기) 상태 ----
    function viewKey() {
      let k = activeTab;
      if (activeTab === 'car') k += '|sub:' + (carSubTab || '');
      else if (activeTab === 'calendar') k += '|cal:' + (calViewMode || '');
      else if (activeTab === 'stats') k += '|period:' + (statPeriod || '') + '|cost:' + (carCostPeriod || '');
      return k;
    }
    function viewSnap() {
      return {
        tab: activeTab,
        carSub: activeTab === 'car' ? (carSubTab || '') : '',
        calMode: activeTab === 'calendar' ? (calViewMode || '') : '',
        statPeriod: activeTab === 'stats' ? (statPeriod || '') : '',
        carCostPeriod: activeTab === 'stats' ? (carCostPeriod || '') : ''
      };
    }
    function applyViewSnap(snap) {
      if (!snap) return;
      let needCar = false, needCal = false, needStats = false, needCost = false;
      const tabChanged = activeTab !== snap.tab;
      if (tabChanged) {
        activeTab = snap.tab;
        document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
        document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('active', sec.id === `tab-${activeTab}`));
        const mainEl = document.getElementById('appMain');
        if (mainEl) mainEl.scrollTop = 0;
        try { window.scrollTo(0, 0); } catch (_) {}
      }
      if (snap.tab === 'car' && snap.carSub && carSubTab !== snap.carSub) { carSubTab = snap.carSub; needCar = true; }
      if (snap.tab === 'calendar' && snap.calMode && calViewMode !== snap.calMode) { calViewMode = snap.calMode; needCal = true; }
      if (snap.tab === 'stats' && snap.statPeriod && statPeriod !== snap.statPeriod) { statPeriod = snap.statPeriod; statOffset = 0; needStats = true; }
      if (snap.tab === 'stats' && snap.carCostPeriod && carCostPeriod !== snap.carCostPeriod) { carCostPeriod = snap.carCostPeriod; needCost = true; }
      if (tabChanged || needCar) {
        if (activeTab === 'today') { renderTodayTab(); relayoutMapSlot('today'); }
        else if (activeTab === 'car') renderCarTab();
        else if (activeTab === 'calendar') { renderCalendarTab(); relayoutMapSlot('calendar'); }
        else if (activeTab === 'care') renderCareTab();
        else if (activeTab === 'stats') { renderStatsTab(); relayoutMapSlot('stats'); }
      } else {
        if (needCal) renderCalendarTab();
        if (needStats) renderStatsTab();
      }
      if (needCost) renderCarCostStats();
    }

    // ---- 오버레이(모달 · 전체화면 지도 · 모달 안 패널) ----
    function isOverlayVisible(el) {
      if (!el || !el.isConnected || typeof el.closest !== 'function') return false;
      // 자기 자신이나 감싼 모달이 hidden 이면 화면에 보이지 않는다
      if (el.closest('.hidden')) return false;
      if (el.classList.contains('modal-backdrop')) return true;
      if (el.classList.contains('trip-map-modal')) return true;
      if (el.classList.contains('map-card') && el.classList.contains('fullscreen')) return true;
      return el.id === 'nearbyPlacePanel' || el.id === 'btDeviceList';
    }
    function scanOverlays() {
      const visible = [];
      try {
        document.querySelectorAll(OVERLAY_SEL).forEach((el) => {
          if (isOverlayVisible(el)) visible.push(el);
        });
      } catch (_) {}
      let changed = false;
      for (let i = overlayStack.length - 1; i >= 0; i--) {
        if (!visible.includes(overlayStack[i].el)) { overlayStack.splice(i, 1); changed = true; }
      }
      for (let i = 0; i < visible.length; i++) {
        const el = visible[i];
        if (!overlayStack.some((e) => e.el === el)) { overlayStack.push({ id: ++seq, el: el }); changed = true; }
      }
      return changed;
    }

    function closeOverlay(el) {
      if (!el || !el.isConnected) return;
      try {
        if (el.classList.contains('modal-backdrop')) {
          // 여백 터치 닫기와 같은 경로(입력값 자동 저장 포함)
          el.click();
          if (!el.classList.contains('hidden')) el.classList.add('hidden');
        } else if (el.classList.contains('trip-map-modal')) {
          closeTripMapPopup();
          if (!el.classList.contains('hidden')) el.classList.add('hidden');
        } else if (el.classList.contains('map-card')) {
          const btn = el.querySelector('.map-expand-btn');
          const slot = btn?.dataset?.expandMap || (el.id === 'statMapCard' ? 'stats' : '');
          toggleMapFullscreen(el.id, slot, btn);
          if (el.classList.contains('fullscreen')) el.classList.remove('fullscreen');
        } else if (el.id === 'nearbyPlacePanel') {
          resetNearbyPlacePicker();
          if (!el.classList.contains('hidden')) el.classList.add('hidden');
        } else if (el.id === 'btDeviceList') {
          el.classList.add('hidden');
          const t = document.getElementById('btnLoadPairedBt');
          if (t) t.textContent = '페어링 목록';
        }
      } catch (_) {}
    }
    function closeOverlaysAbove(keepIndex) {
      for (let i = overlayStack.length - 1; i > keepIndex; i--) closeOverlay(overlayStack[i].el);
    }

    // ---- 히스토리 동기화 ----
    function desiredIds() {
      const out = [];
      for (let i = 0; i < viewStack.length; i++) out.push(viewStack[i].id);
      for (let i = 0; i < overlayStack.length; i++) out.push(overlayStack[i].id);
      return out;
    }
    function scheduleReconcile() {
      if (reconcileQueued) return;
      reconcileQueued = true;
      Promise.resolve().then(() => { reconcileQueued = false; reconcile(); });
    }
    function reconcile() {
      if (goPending) return;
      const desired = desiredIds();
      if (!desired.length) return;
      if (histIds[0] !== desired[0]) histIds[0] = desired[0];
      const lim = Math.min(desired.length, histPos + 1);
      let p = 0;
      while (p < lim && histIds[p] === desired[p]) p++;
      if (p === histPos + 1) {
        if (p === desired.length) return;
        histIds.length = histPos + 1;
        for (let i = p; i < desired.length; i++) {
          history.pushState(stateOf(desired[i]), '');
          histIds.push(desired[i]);
          histPos = i;
        }
        return;
      }
      if (p === histPos && desired.length === histPos + 1) {
        history.replaceState(stateOf(desired[histPos]), '');
        histIds[histPos] = desired[histPos];
        return;
      }
      const target = Math.max(0, p - 1);
      if (target >= histPos) return;
      goPending = true;
      history.go(target - histPos);
    }

    function applyLogicalIndex(ti) {
      applyingPop = true;
      try {
        if (ti < viewStack.length) {
          closeOverlaysAbove(-1);
          overlayStack.length = 0;
          if (viewStack.length > ti + 1) viewStack.length = ti + 1;
          applyViewSnap(viewStack[ti].snap);
        } else {
          const oi = ti - viewStack.length;
          closeOverlaysAbove(oi);
          overlayStack.length = oi + 1;
        }
      } finally {
        applyingPop = false;
      }
    }

    function reanchorRoot() {
      // 우리가 만든 항목이 아닌 히스토리(새로고침/리다이렉트 이전 항목, state null 등)로 돌아간 경우:
      // 최초 화면(root)으로 맞추고 현재 히스토리 항목을 root 로 다시 고정한다
      applyingPop = true;
      try {
        closeOverlaysAbove(-1);
        overlayStack.length = 0;
        if (viewStack.length > 1) viewStack.length = 1;
        if (viewStack[0]) applyViewSnap(viewStack[0].snap);
      } finally {
        applyingPop = false;
      }
      const rootId = viewStack[0] ? viewStack[0].id : 0;
      histIds = [rootId];
      histPos = 0;
      try { history.replaceState(stateOf(rootId), ''); } catch (_) {}
    }

    function onPopState(ev) {
      const sid = stateId(ev && ev.state);
      const idx = histIds.indexOf(sid);
      if (goPending) {
        goPending = false;
        if (idx >= 0) {
          histPos = idx;
          histIds.length = idx + 1;
          reconcile();
        } else {
          reanchorRoot();
        }
        return;
      }
      if (idx < 0) {
        reanchorRoot();
        return;
      }
      histPos = idx;
      const desired = desiredIds();
      const ti = desired.indexOf(sid);
      if (ti < 0) {
        reconcile();
        return;
      }
      applyLogicalIndex(ti);
      reconcile();
    }

    function syncView() {
      if (applyingPop || !viewStack.length) return;
      const key = viewKey();
      const snap = viewSnap();
      const top = viewStack[viewStack.length - 1];
      if (top && top.key === key) { top.snap = snap; return; }
      viewStack.push({ id: ++seq, key: key, snap: snap });
      scheduleReconcile();
    }

    // 초기 상태: 현재 화면을 최초 항목(root, id 0)으로 고정
    viewStack = [{ id: 0, key: viewKey(), snap: viewSnap() }];
    overlayStack = [];
    histIds = [0];
    histPos = 0;
    try { history.replaceState(stateOf(0), ''); } catch (_) {}
    try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (_) {}
    if (scanOverlays()) scheduleReconcile();

    try {
      const mo = new MutationObserver(() => {
        if (scanOverlays()) scheduleReconcile();
        syncView();
      });
      mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    } catch (_) {}
    window.addEventListener('popstate', onPopState);
  }
  /* [drivelog-nav-back] 끝 */

  // ==================== Bootstrap ====================
  applyTheme();
  applyFontScale();
  bindEvents();
  initFirebase();
  renderAll();
  updateAutoBackupSettingsUI();
  scheduleAutoBackupCheck(900); // 앱 실행 시 이번 달 자동 백업 점검
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleAutoBackupCheck(900); // 포그라운드 복귀
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) scheduleAutoBackupCheck(900); });
  const deepLinkDate = readDeepLinkDate();
  if (deepLinkDate) applyDeepLinkDate(deepLinkDate);
  initDriveLogBackNavigation();
  initNativeBridge();
  syncWidgetStatsToNative();
  enrichMissingTripAddresses();

  if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js?v=1.0.8').catch(() => {});
  }
})();
