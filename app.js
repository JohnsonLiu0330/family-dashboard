/**
 * 家庭數位看板核心邏輯
 * - 專為 iPad Pro 10.5 吋橫向 (1112×834 / iPadOS 17 Safari & PWA 全螢幕) 最佳化
 * - 每 10 分鐘自動同步：雙地點三天天氣 (Open-Meteo) + 家庭日曆／即時新聞／家庭相簿 (GAS 私密 API)
 */

(() => {
  'use strict';

  const REFRESH_INTERVAL_MS = 10 * 60 * 1000; // 10 分鐘
  const BUS_REFRESH_INTERVAL_MS = 60 * 1000;  // 公車動態 60 秒更新
  const STOCKS_REFRESH_INTERVAL_MS = 2 * 60 * 1000; // 市場行情 2 分鐘更新
  const NEWS_ROTATE_MS = 15 * 1000;           // 15 秒輪播新聞分類
  const STORAGE_KEY = 'family_dashboard_config_v1';

  const DEFAULT_CHANNELS = [
    { id: 'pts',  name: '公視 24H 直播',  type: 'live_channel', value: 'UCXgIO9jJVsX5_2ideiSkfvA' },
    { id: 'tvbs', name: 'TVBS 新聞 24H',  type: 'live_channel', value: 'UC5nwNW4KdC0SzrhF9BXEYOQ' },
    { id: 'sisy', name: '文茜的世界周報', type: 'playlist',     value: 'UU6ebRQXZfOLrKALxwUh84Sg' },
    { id: 'lofi', name: 'Lo-Fi 輕音樂',   type: 'live_channel', value: 'UCSJ4gkVC6NrvII8umztf0Ow' },
    { id: 'kids', name: '親子兒歌精選',   type: 'playlist',     value: 'PLGCqH7DrUAe9EiXTdHIUymkqTEVqGMHuE' }
  ];

  const MAX_YT_CHANNELS = 5;

  const DIGITAL_FACES = [
    { id: 'modern', name: '經典數位' },
    { id: 'flip',   name: '翻頁時鐘' },
    { id: 'led',    name: '復古夜光' }
  ];

  const ANALOG_FACES = [
    { id: 'classic', name: '經典紳士' },
    { id: 'minimal', name: '極簡現代' },
    { id: 'railway', name: '瑞士車站' },
    { id: 'pilot',   name: '飛行夜光' }
  ];

  const DEFAULT_LAYOUT = {
    colLeftPct: 34,
    leftClockPct: 25,
    leftWeatherPct: 22,
    rightTopPct: 70
  };

  const DEFAULT_STOCK_WATCHLIST_TEXT = [
    '^TWII|加權指數',
    '2330.TW|台積電',
    '2454.TW|聯發科',
    '2344.TW|華邦電',
    '8299.TWO|群聯',
    'MU|美光',
    '^SOX|費城半導體'
  ].join('\n');

  const DEFAULT_CONFIG = {
    gasUrl: '',
    gasToken: '',
    useGps: true,
    loc1Fallback: { name: '新北永和', lat: 25.0080, lon: 121.5150 },
    loc2: { name: '桃園龜山', lat: 25.0422, lon: 121.3755 },
    photoAlbumsText: '',        // Google 相簿共享連結（一行一個）
    stockWatchlistText: DEFAULT_STOCK_WATCHLIST_TEXT,
    lastMediaMode: 'photos',    // 'stocks' | 'photos' | 'youtube'（重整後維持上次瀏覽分頁）
    photoInterval: 20,          // seconds
    photoOrder: 'shuffle',      // 'shuffle' | 'sequential'
    favoritePhotos: [],         // 本機精選收藏（最多 300 筆）
    layoutVersion: 4,
    themeMode: 'system',        // 'system' | 'dark' | 'light'
    solidPowerSave: false,      // true = 純色省電（關閉微光暈與毛玻璃模糊）
    glassIntensity: 75,         // 0–100（毛玻璃強度，step 5）
    glassBgPreset: 'weather',   // 'weather' | 'washitsu' | 'city' | 'landscape' | 'impression' | 'coast' | ... | 'custom'
    glassBgCustomUrl: '',       // 自訂圖片 HTTPS URL 或壓縮後的 data URL
    clockMode: 'digital',       // 'digital' | 'analog'
    clockScale: 1.15,           // 0.80 - 1.50
    weatherScale: 1.15,         // 0.85 - 1.45
    infoScale: 1.15,            // 0.85 - 1.45
    digitalFace: 'modern',      // 'modern' | 'flip' | 'led'
    analogFace: 'classic',      // 'classic' | 'minimal' | 'railway' | 'pilot'
    busMode: 'nearby',          // 'nearby' | 'watch'
    busNearbyFilter: '',        // 附近模式可選過濾公車號碼（逗號或空白分隔）
    busWatches: [],             // [{ id, type:'stop'|'route', stopId, stopName, routeId, routeName, destName, routeFilter }]
    nightEnabled: true,
    nightStart: '23:00',
    nightEnd: '06:30',
    layout: { ...DEFAULT_LAYOUT },
    ytChannels: DEFAULT_CHANNELS
  };

  // ==================== STATE ====================
  let config = loadConfig();

  const state = {
    mediaMode: 'stocks',         // 'stocks' | 'youtube' | 'photos'
    mediaRotateEnabled: false,
    mediaRotateElapsed: 0,
    calWeekMode: true,           // true = 7-day strip, false = full monthly grid
    theaterMode: false,
    currentChannelIdx: 0,
    customChannel: null,
    ytMuted: true,
    ytPaused: false,
    ytPausedBySystem: false,

    // Weather
    activeLocIdx: 0,             // 0 = current/GPS, 1 = custom loc2
    loc1: { ...config.loc1Fallback, isGps: false },
    weatherData: [null, null],

    // Real-time Bus
    busItems: [],
    busNearbyStops: [],
    busActiveStopId: '',
    busActiveWatchFilter: 'all',
    busUpdatedAt: 0,
    busLoading: false,
    busError: '',
    busPickerTab: 'nearby',      // 'nearby' | 'stop' | 'route'
    busRouteDrill: null,         // { routeId, routeName, desc, goLabel, backLabel, goStops, backStops, dir }

    // Stocks
    stockItems: null,
    stocksLive: false,
    stocksUpdatedAt: 0,
    stocksLoading: false,
    stocksNote: '',

    // News & Live Info Tabs
    newsCategory: 'taiwan',      // 'schedule' | 'taiwan' | 'intl' | 'bus'
    newsPaused: false,
    newsModalOpen: false,
    newsRotateElapsed: 0,
    newsItems: { taiwan: [], intl: [] },

    // Calendar
    calViewYear: new Date().getFullYear(),
    calViewMonth: new Date().getMonth(),
    selectedDateKey: null,
    familyEvents: [],            // from GAS (only 家庭 calendar)
    gasConnected: false,
    renderedEvents: [],
    activeEventDetail: null,
    selectedEventColor: 'red',
    deleteConfirming: false,
    deleteConfirmTimer: null,
    ytSearchReqId: 0,
    busPickerReqId: 0,
    refreshingAll: false,

    // Photos
    photos: [],                  // [{ id, code, indexInAlbum, albumTotal, url, photoUrl, ... }]
    photoMeta: null,             // { batchNum, batchSize, albumIndex, albumCount, albumName, totalInAlbum, hasMore, nextCursor }
    photoBatchLoading: false,
    photoFavMode: false,
    lastAlbumsSignature: '',
    photoQueue: [],
    photoPos: 0,
    photoPaused: false,
    photoElapsed: 0,
    photoFullscreen: false,
    photoLayerToggle: false,
    fsLayerToggle: false,
    photoErrorCount: 0,
    fsControlsTimer: null,
    photoPlayToken: 0,
    photoActiveVideo: null,
    photoVideoMuted: true,
    photoVideoLoadTimer: null,
    photoVideoEndTimer: null,
    photoControlsTimer: null,
    photoPreload: null,
    photoSlideStartedAt: 0,
    photoVideoHasPlayed: false,
    photoVideoLastTime: 0,
    photoVideoStallMs: 0,
    photoVideoPlayNudged: false,
    photosFetchedAt: 0,
    lastPhotoAutoRefreshAt: 0,
    lastFrameWallMs: Date.now(),
    photoLocationUnsupported: false,

    // Night standby
    nightActive: false,
    nightManualOverride: false,
    nightTempWakeUntil: 0,

    // Sync
    nextRefreshAt: Date.now() + REFRESH_INTERVAL_MS
  };

  // ==================== DOM HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function normalizeClockScale(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return DEFAULT_CONFIG.clockScale;
    const clamped = Math.min(1.5, Math.max(0.8, n));
    return Math.round(clamped * 20) / 20;
  }

  function normalizePanelScale(val, fallback = 1.15) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.min(1.45, Math.max(0.85, n));
    return Math.round(clamped * 20) / 20;
  }

  function normalizeThemeMode(val) {
    if (val === 'light' || val === 'dark' || val === 'system') return val;
    return DEFAULT_CONFIG.themeMode;
  }

  function normalizeGlassIntensity(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return DEFAULT_CONFIG.glassIntensity;
    const clamped = Math.min(100, Math.max(0, n));
    return Math.round(clamped / 5) * 5;
  }

  function normalizeGlassBgPreset(val) {
    if (
      val === 'weather' || val === 'washitsu' || val === 'city' ||
      val === 'landscape' || val === 'impression' ||
      val === 'coast' || val === 'dawn' || val === 'forest' ||
      val === 'cloud' || val === 'linen' || val === 'sakura' || val === 'glacier' ||
      val === 'none' || val === 'custom'
    ) {
      return val;
    }
    return DEFAULT_CONFIG.glassBgPreset;
  }

  function sanitizeBgUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s) || /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(s)) {
      return s;
    }
    return '';
  }

  // 內建零外部依賴風景背景（SVG data URI），供方案 C 煙燻玻璃白天模式即時折射
  function buildLandscapeSvgDataUri(skyTop, skyMid, horizon, ridge1, ridge2, ridge3, waterTop, waterBot, sunColor) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 900" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${skyTop}"/>
          <stop offset="48%" stop-color="${skyMid}"/>
          <stop offset="72%" stop-color="${horizon}"/>
          <stop offset="100%" stop-color="${waterBot}"/>
        </linearGradient>
        <radialGradient id="sun" cx="62%" cy="54%" r="38%">
          <stop offset="0%" stop-color="${sunColor}" stop-opacity="0.55"/>
          <stop offset="55%" stop-color="${sunColor}" stop-opacity="0.14"/>
          <stop offset="100%" stop-color="${sunColor}" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${waterTop}"/>
          <stop offset="100%" stop-color="${waterBot}"/>
        </linearGradient>
      </defs>
      <rect width="1200" height="900" fill="url(#sky)"/>
      <rect width="1200" height="900" fill="url(#sun)"/>
      <path d="M0 500 Q180 410 380 468 T780 432 T1200 478 L1200 900 L0 900 Z" fill="${ridge1}" opacity="0.62"/>
      <path d="M0 545 Q240 462 490 525 T940 482 T1200 526 L1200 900 L0 900 Z" fill="${ridge2}" opacity="0.72"/>
      <path d="M0 598 Q220 538 460 582 T890 552 T1200 588 L1200 900 L0 900 Z" fill="${ridge3}" opacity="0.80"/>
      <rect x="0" y="618" width="1200" height="282" fill="url(#water)" opacity="0.86"/>
      <ellipse cx="744" cy="656" rx="220" ry="26" fill="${sunColor}" opacity="0.16"/>
    </svg>`;
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  }

  const GLASS_BG_PRESETS = {
    weather: { label: '自動天氣山水', bg: null },
    washitsu: { label: '日式居家風', img: './assets/weather/washitsu.jpg' },
    city: { label: '城市風', img: './assets/weather/city.jpg' },
    landscape: { label: '風景畫', img: './assets/weather/landscape.jpg' },
    impression: { label: '經典畫作', img: './assets/weather/impression.jpg' },
    coast: {
      label: '霧藍山海',
      bg: () => buildLandscapeSvgDataUri('#354c66', '#56728c', '#c7b8a8', '#415770', '#314459', '#223142', '#344c63', '#1a2533', '#f2d2a9')
    },
    dawn: {
      label: '暖光晨曦',
      bg: () => buildLandscapeSvgDataUri('#4f4a57', '#8b6f6a', '#dfc09f', '#6b5352', '#523e42', '#382c32', '#5e4c4a', '#262026', '#fae0b8')
    },
    forest: {
      label: '森霧松青',
      bg: () => buildLandscapeSvgDataUri('#2f4247', '#4a6468', '#a9beb5', '#395253', '#2a3e40', '#1d2d2f', '#2f4547', '#152124', '#dbe8dc')
    },
    cloud: {
      label: '晴空雲海',
      bg: () => buildLandscapeSvgDataUri('#7fb0dc', '#b8d7f0', '#eef4fa', '#9ebfd9', '#81a6c7', '#6c92b5', '#a9cbe6', '#6990b5', '#fff7e6')
    },
    linen: {
      label: '暖白晨霧',
      bg: () => buildLandscapeSvgDataUri('#cfc6b8', '#e6dfd3', '#f7f3eb', '#d2c7b8', '#bfb2a0', '#a69885', '#d9cfc1', '#9c8f7d', '#fff3d6')
    },
    sakura: {
      label: '淡粉朝霞',
      bg: () => buildLandscapeSvgDataUri('#c4a9b9', '#e2cbd6', '#f7e7e1', '#c7aebc', '#aa94a8', '#8d7b92', '#cbb3c1', '#7d6e84', '#ffe9dc')
    },
    glacier: {
      label: '冰川青嵐',
      bg: () => buildLandscapeSvgDataUri('#8cb8c4', '#bedbe0', '#e9f3f3', '#9ac0c8', '#7ba4ae', '#618994', '#9ec5cd', '#577c87', '#f0fbfa')
    },
    none: {
      label: '極簡無圖',
      bg: () => 'linear-gradient(150deg, #2b3847 0%, #1e2835 55%, #161e29 100%)'
    }
  };

  function fetchWithTimeout(url, timeoutMs = 20000) {
    if (typeof AbortController !== 'function') return fetch(url);
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      try { ctrl.abort(); } catch {}
    }, timeoutMs);
    return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
  }

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n * 10) / 10));
  }

  function normalizeLayout(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    let leftClockPct = clampNumber(src.leftClockPct, 16, 58, DEFAULT_LAYOUT.leftClockPct);
    let leftWeatherPct = clampNumber(src.leftWeatherPct, 16, 48, DEFAULT_LAYOUT.leftWeatherPct);
    if (leftClockPct + leftWeatherPct > 74) {
      leftWeatherPct = clampNumber(74 - leftClockPct, 16, 48, 16);
      if (leftClockPct + leftWeatherPct > 74) {
        leftClockPct = clampNumber(74 - leftWeatherPct, 16, 58, 58);
      }
    }
    return {
      colLeftPct: clampNumber(src.colLeftPct, 26, 52, DEFAULT_LAYOUT.colLeftPct),
      leftClockPct,
      leftWeatherPct,
      rightTopPct: clampNumber(src.rightTopPct, 42, 82, DEFAULT_LAYOUT.rightTopPct)
    };
  }

  function normalizeBusWatches(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < 8; i++) {
      const it = raw[i];
      if (!it || typeof it !== 'object' || !it.stopId) continue;
      const type = it.type === 'route' ? 'route' : 'stop';
      out.push({
        id: String(it.id || `bw_${i}_${it.stopId}`),
        type,
        stopId: String(it.stopId),
        stopName: String(it.stopName || it.stopId),
        routeId: type === 'route' ? String(it.routeId || '') : '',
        routeName: type === 'route' ? String(it.routeName || '') : '',
        destName: type === 'route' ? String(it.destName || '') : '',
        routeFilter: type === 'stop' ? String(it.routeFilter || '') : ''
      });
    }
    return out;
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredCloneSafe(DEFAULT_CONFIG);
      const parsed = JSON.parse(raw);
      const migratedAlbums =
        parsed.photoAlbumsText ||
        (parsed.photoSharedUrl ? String(parsed.photoSharedUrl).trim() : '');
      const validFavorites = Array.isArray(parsed.favoritePhotos)
        ? parsed.favoritePhotos
            .filter((it) => it && typeof it === 'object' && typeof it.url === 'string' && /^https?:\/\//.test(it.url))
            .slice(0, 300)
        : [];
      const rawLayout = parsed.layout && typeof parsed.layout === 'object' ? { ...parsed.layout } : { ...DEFAULT_LAYOUT };
      if (!parsed.layoutVersion || Number(parsed.layoutVersion) < 4) {
        // v2.12：時鐘與天氣拆分為獨立可調整區塊（左欄三列）
        rawLayout.leftClockPct = DEFAULT_LAYOUT.leftClockPct;
        rawLayout.leftWeatherPct = DEFAULT_LAYOUT.leftWeatherPct;
      }
      const validWatches = normalizeBusWatches(parsed.busWatches);
      const stockWatchlistText = String(parsed.stockWatchlistText || DEFAULT_STOCK_WATCHLIST_TEXT).trim() || DEFAULT_STOCK_WATCHLIST_TEXT;
      const lastMediaMode = (parsed.lastMediaMode === 'stocks' || parsed.lastMediaMode === 'photos' || parsed.lastMediaMode === 'youtube')
        ? parsed.lastMediaMode
        : DEFAULT_CONFIG.lastMediaMode;
      const busMode = validWatches.length > 0 && parsed.busMode === 'watch' ? 'watch' : 'nearby';
      const themeMode = normalizeThemeMode(parsed.themeMode);
      const solidPowerSave = !!parsed.solidPowerSave;
      const glassIntensity = normalizeGlassIntensity(parsed.glassIntensity);
      const glassBgPreset = normalizeGlassBgPreset(parsed.glassBgPreset);
      const glassBgCustomUrl = sanitizeBgUrl(parsed.glassBgCustomUrl);
      const clockMode = parsed.clockMode === 'analog' ? 'analog' : 'digital';
      const clockScale = normalizeClockScale(parsed.clockScale);
      const weatherScale = normalizePanelScale(parsed.weatherScale, DEFAULT_CONFIG.weatherScale);
      const infoScale = normalizePanelScale(parsed.infoScale, DEFAULT_CONFIG.infoScale);
      const digitalFace = DIGITAL_FACES.some((f) => f.id === parsed.digitalFace) ? parsed.digitalFace : 'modern';
      const analogFace = ANALOG_FACES.some((f) => f.id === parsed.analogFace) ? parsed.analogFace : 'classic';
      const ytChannels = Array.isArray(parsed.ytChannels) && parsed.ytChannels.length
        ? parsed.ytChannels.slice(0, MAX_YT_CHANNELS)
        : structuredCloneSafe(DEFAULT_CHANNELS);
      return {
        ...structuredCloneSafe(DEFAULT_CONFIG),
        ...parsed,
        photoAlbumsText: migratedAlbums,
        stockWatchlistText,
        lastMediaMode,
        favoritePhotos: validFavorites,
        layoutVersion: 4,
        themeMode,
        solidPowerSave,
        glassIntensity,
        glassBgPreset,
        glassBgCustomUrl,
        clockMode,
        clockScale,
        weatherScale,
        infoScale,
        digitalFace,
        analogFace,
        busMode,
        busNearbyFilter: String(parsed.busNearbyFilter || '').trim(),
        busWatches: validWatches,
        layout: normalizeLayout(rawLayout),
        loc1Fallback: { ...DEFAULT_CONFIG.loc1Fallback, ...(parsed.loc1Fallback || {}) },
        loc2: { ...DEFAULT_CONFIG.loc2, ...(parsed.loc2 || {}) },
        ytChannels
      };
    } catch {
      return structuredCloneSafe(DEFAULT_CONFIG);
    }
  }

  function saveConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch (e) {
      console.warn('無法儲存設定至 localStorage', e);
    }
  }

  function structuredCloneSafe(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toDateKey(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatRelativeTime(isoOrDate) {
    if (!isoOrDate) return '';
    const d = new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return '';
    const diffMin = Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
    if (diffMin < 1) return '剛剛';
    if (diffMin < 60) return `${diffMin}分鐘前`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}小時前`;
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==================== THEME ENGINE (SYSTEM / DARK / LIGHT) ====================
  function resolveEffectiveTheme(mode = config.themeMode) {
    const m = normalizeThemeMode(mode);
    if (m === 'light' || m === 'dark') return m;
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
        return 'light';
      }
    } catch {}
    return 'dark';
  }

  function isLightThemeActive() {
    const root = document.documentElement;
    if (root && root.dataset && root.dataset.theme) {
      return root.dataset.theme === 'light';
    }
    return resolveEffectiveTheme(config.themeMode) === 'light';
  }

  const UI_ICONS = {
    themeSystem: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none"/></svg>',
    themeLight: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
    themeDark: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5z"/></svg>',
    clockAnalog: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    clockDigital: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="3"/><path d="M8 10v4M12 10v4M16 10v4"/></svg>'
  };

  function syncThemeToggleButton(mode = config.themeMode) {
    const btn = $('btnToggleTheme');
    if (!btn) return;
    const m = normalizeThemeMode(mode);
    const eff = resolveEffectiveTheme(m);
    if (m === 'light') {
      btn.innerHTML = UI_ICONS.themeLight;
      btn.title = '外觀主題：淺色模式／方案 C 煙燻玻璃（點擊切換）';
    } else if (m === 'dark') {
      btn.innerHTML = UI_ICONS.themeDark;
      btn.title = '外觀主題：深色模式／方案 A 黑曜石（點擊切換）';
    } else {
      btn.innerHTML = UI_ICONS.themeSystem;
      btn.title = `外觀主題：跟隨系統（目前${eff === 'light' ? '白天方案 C' : '晚上方案 A'}，點擊切換）`;
    }
  }

  function syncThemeColorMeta() {
    if (typeof document.querySelector !== 'function') return;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (!metaTheme || typeof metaTheme.setAttribute !== 'function') return;
    if (state.nightActive) {
      metaTheme.setAttribute('content', '#000000');
      return;
    }
    const eff = isLightThemeActive() ? 'light' : 'dark';
    if (eff === 'light') {
      metaTheme.setAttribute('content', '#2b3a4a');
    } else {
      metaTheme.setAttribute('content', '#121417');
    }
  }

  function applyGlassBackground(preset = config.glassBgPreset, customUrl = config.glassBgCustomUrl) {
    const p = normalizeGlassBgPreset(preset);
    const safeUrl = sanitizeBgUrl(customUrl);
    const root = document.documentElement;
    if (!root) return p;
    const useCustom = p === 'custom' && !!safeUrl;
    const finalPreset = useCustom ? 'custom' : (p === 'custom' ? 'weather' : p);
    if (root.dataset) {
      root.dataset.bgPreset = finalPreset;
    } else if (typeof root.setAttribute === 'function') {
      root.setAttribute('data-bg-preset', finalPreset);
    }
    syncClockWeatherBanner(finalPreset, safeUrl);
    return finalPreset;
  }

  function applyGlassIntensity(val = config.glassIntensity) {
    const pct = normalizeGlassIntensity(val);
    const t = pct / 100;
    const rootStyle = document.documentElement && document.documentElement.style;
    if (rootStyle && typeof rootStyle.setProperty === 'function') {
      // A10X 效能優化：blur 上限控制在 16px，避免 Safari 離屏模糊飽和造成卡頓
      rootStyle.setProperty('--glass-blur', `${Math.round(t * 16)}px`);
      rootStyle.setProperty('--glass-sat', `${Math.round(100 + t * 55)}%`);
      rootStyle.setProperty('--glass-glow', String(Math.min(1, Number((t * 1.15).toFixed(2)))));
      rootStyle.setProperty('--glass-sheen-a', String(Number((0.02 + t * 0.16).toFixed(2))));
      rootStyle.setProperty('--glass-card-top-a', String(Number((0.92 - t * 0.68).toFixed(2))));
      rootStyle.setProperty('--glass-card-bot-a', String(Number((0.94 - t * 0.78).toFixed(2))));
      rootStyle.setProperty('--glass-card-light-top-a', String(Number((0.96 - t * 0.64).toFixed(2))));
      rootStyle.setProperty('--glass-card-light-bot-a', String(Number((0.98 - t * 0.76).toFixed(2))));
      rootStyle.setProperty('--glass-rim-outer-a', String(Number((0.12 + t * 0.22).toFixed(2))));
      rootStyle.setProperty('--glass-rim-top-a', String(Number((0.14 + t * 0.42).toFixed(2))));
      rootStyle.setProperty('--glass-rim-inner-a', String(Number((0.06 + t * 0.36).toFixed(2))));
    }
    return pct;
  }

  function applySurfaceMode(solidPowerSave = config.solidPowerSave) {
    const isSolid = !!solidPowerSave;
    const root = document.documentElement;
    if (root) {
      if (root.dataset) {
        root.dataset.surface = isSolid ? 'solid' : 'glass';
      } else if (typeof root.setAttribute === 'function') {
        root.setAttribute('data-surface', isSolid ? 'solid' : 'glass');
      }
    }
    syncThemeColorMeta();
    return isSolid;
  }

  function applyTheme(mode = config.themeMode, rebuildClock = true) {
    const normalized = normalizeThemeMode(mode);
    const effective = resolveEffectiveTheme(normalized);
    const root = document.documentElement;
    if (root) {
      if (root.dataset) {
        root.dataset.theme = effective;
        root.dataset.themeMode = normalized;
      } else if (typeof root.setAttribute === 'function') {
        root.setAttribute('data-theme', effective);
        root.setAttribute('data-theme-mode', normalized);
      }
      if (root.style) root.style.colorScheme = effective;
    }
    syncThemeColorMeta();
    syncThemeToggleButton(normalized);
    syncClockWeatherBanner();
    if (rebuildClock && initialized && config.clockMode === 'analog') {
      applyClockAppearance();
    }
    return effective;
  }

  function cycleThemeMode() {
    const order = ['system', 'light', 'dark'];
    const cur = normalizeThemeMode(config.themeMode);
    const next = order[(order.indexOf(cur) + 1) % order.length];
    config.themeMode = next;
    const eff = applyTheme(next, true);
    saveConfig();
    const label = next === 'light'
      ? '外觀主題：淺色模式'
      : next === 'dark'
        ? '外觀主題：深色模式'
        : `外觀主題：跟隨系統（目前${eff === 'light' ? '淺色' : '深色'}）`;
    showResizeToast(label, 1400);
  }

  // ==================== CLOCK, ANALOG FACES & LUNAR DATE ====================
  const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
  let lastDateKeyRendered = '';

  function buildAnalogClockSvg(faceId, isNight = false) {
    const face = ANALOG_FACES.some((f) => f.id === faceId) ? faceId : 'classic';
    // 方案 C（白天煙燻玻璃）與方案 A（晚上黑曜石）皆採用深色質感錶面以維持高對比一致美感
    const lightDial = false;
    const uid = `${face}_${isNight ? 'n' : 'd'}`;
    let ticks = '';
    let dialExtra = '';
    let hands = '';
    let dialBg = '';

    if (face === 'minimal') {
      const bgFill = lightDial ? '#ffffff' : '#10161f';
      const strokeRing = lightDial ? 'rgba(15,23,42,0.18)' : 'rgba(148,163,184,0.28)';
      const tickColor = lightDial ? 'rgba(15,23,42,0.78)' : 'rgba(241,245,249,0.82)';
      const hrColor = lightDial ? '#0f172a' : '#f1f5f9';
      const minColor = lightDial ? '#334155' : '#e2e8f0';
      const secColor = lightDial ? '#dc2626' : '#f87171';
      dialBg = `
        <circle cx="60" cy="60" r="57" fill="${bgFill}" stroke="${strokeRing}" stroke-width="1.6"/>`;
      [0, 90, 180, 270].forEach((deg) => {
        ticks += `<line x1="60" y1="10" x2="60" y2="19" stroke="${tickColor}" stroke-width="2.4" stroke-linecap="round" transform="rotate(${deg} 60 60)"/>`;
      });
      hands = `
        <g data-hand="hour"><line x1="60" y1="60" x2="60" y2="30" stroke="${hrColor}" stroke-width="4" stroke-linecap="round"/></g>
        <g data-hand="min"><line x1="60" y1="60" x2="60" y2="18" stroke="${minColor}" stroke-width="2.6" stroke-linecap="round"/></g>
        <g data-hand="sec"><line x1="60" y1="72" x2="60" y2="13" stroke="${secColor}" stroke-width="1.5" stroke-linecap="round"/></g>
        <circle cx="60" cy="60" r="3.4" fill="${secColor}"/>
        <circle cx="60" cy="60" r="1.4" fill="${bgFill}"/>`;
    } else if (face === 'railway') {
      const bgFill = lightDial ? '#ffffff' : '#0d1117';
      const bezelStroke = lightDial ? '#334155' : '#94a3b8';
      const innerRing = lightDial ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.12)';
      const majTick = lightDial ? '#0f172a' : '#f8fafc';
      const minTick = lightDial ? 'rgba(15,23,42,0.58)' : 'rgba(226,232,240,0.68)';
      const handColor = lightDial ? '#0f172a' : '#f8fafc';
      dialBg = `
        <circle cx="60" cy="60" r="57" fill="${bgFill}" stroke="${bezelStroke}" stroke-width="3.2"/>
        <circle cx="60" cy="60" r="53.5" fill="none" stroke="${innerRing}" stroke-width="0.8"/>`;
      for (let i = 0; i < 60; i++) {
        const deg = i * 6;
        if (i % 5 === 0) {
          ticks += `<rect x="57.7" y="9" width="4.6" height="12.5" rx="0.8" fill="${majTick}" transform="rotate(${deg} 60 60)"/>`;
        } else {
          ticks += `<rect x="59.2" y="9" width="1.6" height="4.8" fill="${minTick}" transform="rotate(${deg} 60 60)"/>`;
        }
      }
      hands = `
        <g data-hand="hour"><rect x="56.8" y="29" width="6.4" height="39" rx="1" fill="${handColor}"/></g>
        <g data-hand="min"><rect x="57.6" y="15" width="4.8" height="53" rx="1" fill="${handColor}"/></g>
        <g data-hand="sec">
          <line x1="60" y1="75" x2="60" y2="23" stroke="#ef4444" stroke-width="1.8"/>
          <circle cx="60" cy="24" r="4.8" fill="#ef4444"/>
        </g>
        <circle cx="60" cy="60" r="2.6" fill="#ef4444"/>`;
    } else if (face === 'pilot') {
      dialBg = `
        <circle cx="60" cy="60" r="57" fill="#0a1015" stroke="rgba(134,239,172,0.48)" stroke-width="2.2"/>
        <circle cx="60" cy="60" r="53" fill="none" stroke="rgba(134,239,172,0.16)" stroke-width="1"/>`;
      for (let i = 0; i < 60; i++) {
        const deg = i * 6;
        if (i === 0) continue;
        if (i % 15 === 0) continue;
        if (i % 5 === 0) {
          ticks += `<rect x="58.4" y="10" width="3.2" height="9" rx="1" fill="#86efac" transform="rotate(${deg} 60 60)"/>`;
        } else {
          ticks += `<line x1="60" y1="10" x2="60" y2="14" stroke="rgba(226,232,240,0.52)" stroke-width="1.1" transform="rotate(${deg} 60 60)"/>`;
        }
      }
      dialExtra = `
        <polygon points="60,8 54,19 66,19" fill="#86efac"/>
        <circle cx="50.5" cy="14" r="1.6" fill="#86efac"/>
        <circle cx="69.5" cy="14" r="1.6" fill="#86efac"/>
        <text x="97" y="64" text-anchor="middle" font-size="13" font-weight="700" fill="#e2e8f0">3</text>
        <text x="60" y="103" text-anchor="middle" font-size="13" font-weight="700" fill="#e2e8f0">6</text>
        <text x="23" y="64" text-anchor="middle" font-size="13" font-weight="700" fill="#e2e8f0">9</text>`;
      hands = `
        <g data-hand="hour"><polygon points="60,25 55.2,37 56.5,65 63.5,65 64.8,37" fill="#86efac" stroke="#0a1015" stroke-width="1"/></g>
        <g data-hand="min"><polygon points="60,13 56.2,26 57.5,65 62.5,65 63.8,26" fill="#bbf7d0" stroke="#0a1015" stroke-width="0.9"/></g>
        <g data-hand="sec">
          <line x1="60" y1="74" x2="60" y2="14" stroke="#f5b041" stroke-width="1.4"/>
          <circle cx="60" cy="21" r="2.2" fill="#86efac"/>
        </g>
        <circle cx="60" cy="60" r="3.4" fill="#0f172a" stroke="#86efac" stroke-width="1.5"/>`;
    } else {
      // classic
      const stop0 = lightDial ? '#fffef9' : '#1d2d44';
      const stop1 = lightDial ? '#eef2f6' : '#0c1420';
      const bezel = lightDial ? '#c27803' : '#d49b3b';
      const tick12 = lightDial ? '#b45309' : '#fcd34d';
      const tickNorm = lightDial ? '#334155' : '#e2e8f0';
      const dateBg = lightDial ? '#ffffff' : '#0f172a';
      const dateTxt = lightDial ? '#0f172a' : '#f8fafc';
      const hrFill = lightDial ? '#0f172a' : '#f1f5f9';
      const minFill = lightDial ? '#334155' : '#e2e8f0';
      const secStroke = lightDial ? '#d97706' : '#f5b041';
      dialBg = `
        <defs>
          <radialGradient id="cg_${uid}" cx="50%" cy="35%" r="65%">
            <stop offset="0%" stop-color="${stop0}"/>
            <stop offset="100%" stop-color="${stop1}"/>
          </radialGradient>
        </defs>
        <circle cx="60" cy="60" r="57" fill="url(#cg_${uid})" stroke="${bezel}" stroke-width="2.6"/>
        <circle cx="60" cy="60" r="52.5" fill="none" stroke="rgba(217,119,6,0.32)" stroke-width="0.9"/>`;
      for (let i = 0; i < 12; i++) {
        const deg = i * 30;
        if (i === 0) {
          ticks += `<rect x="56.8" y="10" width="2.4" height="10" rx="0.8" fill="${tick12}"/><rect x="60.8" y="10" width="2.4" height="10" rx="0.8" fill="${tick12}"/>`;
        } else if (i === 3) {
          continue; // date window
        } else {
          ticks += `<rect x="58.7" y="10.5" width="2.6" height="8.5" rx="0.8" fill="${tickNorm}" transform="rotate(${deg} 60 60)"/>`;
        }
      }
      dialExtra = `
        <rect x="86" y="53" width="16" height="14" rx="2" fill="${dateBg}" stroke="rgba(217,119,6,0.52)" stroke-width="1"/>
        <text data-date-day="1" x="94" y="63.5" text-anchor="middle" font-size="9.5" font-weight="700" fill="${dateTxt}">--</text>`;
      hands = `
        <g data-hand="hour"><polygon points="60,26 56.5,58 60,65 63.5,58" fill="${hrFill}"/></g>
        <g data-hand="min"><polygon points="60,14 57.4,58 60,66 62.6,58" fill="${minFill}"/></g>
        <g data-hand="sec">
          <line x1="60" y1="76" x2="60" y2="12" stroke="${secStroke}" stroke-width="1.5" stroke-linecap="round"/>
          <circle cx="60" cy="70" r="2.2" fill="${secStroke}"/>
        </g>
        <circle cx="60" cy="60" r="3.4" fill="${bezel}"/>
        <circle cx="60" cy="60" r="1.4" fill="${stop1}"/>`;
    }

    return `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">${dialBg}${ticks}${dialExtra}${hands}</svg>`;
  }

  function invalidateAnalogHandCache(mountEl) {
    if (!mountEl) return;
    mountEl._handCache = null;
    mountEl._lastDateDay = -1;
  }

  function updateAnalogHands(mountEl, now) {
    if (!mountEl || typeof mountEl.querySelector !== 'function') return;
    let cache = mountEl._handCache;
    if (!cache) {
      cache = {
        hEl: mountEl.querySelector('[data-hand="hour"]'),
        mEl: mountEl.querySelector('[data-hand="min"]'),
        sEl: mountEl.querySelector('[data-hand="sec"]'),
        dEl: mountEl.querySelector('[data-date-day]')
      };
      if (cache.hEl || cache.mEl || cache.sEl) {
        mountEl._handCache = cache;
      }
    }
    const ms = typeof now.getMilliseconds === 'function' ? now.getMilliseconds() : 0;
    const secFloat = now.getSeconds() + ms / 1000;
    const minFloat = now.getMinutes() + secFloat / 60;
    const hourFloat = (now.getHours() % 12) + minFloat / 60;
    const hourDeg = (hourFloat * 30).toFixed(2);
    const minDeg = (minFloat * 6).toFixed(2);
    const secDeg = (secFloat * 6).toFixed(2);

    if (cache.hEl && typeof cache.hEl.setAttribute === 'function') cache.hEl.setAttribute('transform', `rotate(${hourDeg} 60 60)`);
    if (cache.mEl && typeof cache.mEl.setAttribute === 'function') cache.mEl.setAttribute('transform', `rotate(${minDeg} 60 60)`);
    if (cache.sEl && typeof cache.sEl.setAttribute === 'function') cache.sEl.setAttribute('transform', `rotate(${secDeg} 60 60)`);
    if (cache.dEl) {
      const dayNum = now.getDate();
      if (mountEl._lastDateDay !== dayNum) {
        mountEl._lastDateDay = dayNum;
        cache.dEl.textContent = String(dayNum);
      }
    }
  }

  function tickAnalogSweep() {
    if (config.clockMode !== 'analog') return;
    const now = new Date();
    if (!state.nightActive) {
      updateAnalogHands($('clockAnalogMount'), now);
    } else {
      updateAnalogHands($('nightAnalogMount'), now);
    }
  }

  function syncClockScaleButtons(scaleVal) {
    const sc = normalizeClockScale(scaleVal);
    ['btnClockSmaller', 'btnClockSmallerAnalog'].forEach((id) => {
      const el = $(id);
      if (el) el.disabled = sc <= 0.801;
    });
    ['btnClockLarger', 'btnClockLargerAnalog'].forEach((id) => {
      const el = $(id);
      if (el) el.disabled = sc >= 1.499;
    });
  }

  function applyClockScaleVar(scaleVal) {
    const sc = normalizeClockScale(scaleVal);
    if (document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function') {
      document.documentElement.style.setProperty('--clock-scale', String(sc));
    }
    return sc;
  }

  function applyWeatherScaleVar(scaleVal = config.weatherScale) {
    const sc = normalizePanelScale(scaleVal, DEFAULT_CONFIG.weatherScale);
    if (document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function') {
      document.documentElement.style.setProperty('--weather-scale', String(sc));
    }
    if ($('btnWeatherSmaller')) $('btnWeatherSmaller').disabled = sc <= 0.851;
    if ($('btnWeatherLarger')) $('btnWeatherLarger').disabled = sc >= 1.449;
    return sc;
  }

  function applyInfoScaleVar(scaleVal = config.infoScale) {
    const sc = normalizePanelScale(scaleVal, DEFAULT_CONFIG.infoScale);
    if (document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function') {
      document.documentElement.style.setProperty('--info-scale', String(sc));
    }
    if ($('btnInfoSmaller')) $('btnInfoSmaller').disabled = sc <= 0.851;
    if ($('btnInfoLarger')) $('btnInfoLarger').disabled = sc >= 1.449;
    return sc;
  }

  function adjustWeatherScale(delta) {
    const next = normalizePanelScale((config.weatherScale || DEFAULT_CONFIG.weatherScale) + delta, DEFAULT_CONFIG.weatherScale);
    config.weatherScale = next;
    applyWeatherScaleVar(next);
    saveConfig();
    showResizeToast(`天氣字體：${Math.round(next * 100)}%`, 1300);
  }

  function adjustInfoScale(delta) {
    const next = normalizePanelScale((config.infoScale || DEFAULT_CONFIG.infoScale) + delta, DEFAULT_CONFIG.infoScale);
    config.infoScale = next;
    applyInfoScaleVar(next);
    saveConfig();
    showResizeToast(`即時資訊字體：${Math.round(next * 100)}%`, 1300);
  }

  function fitClockCardHeight() {
    const card = $('clockCard');
    if (!card || card.scrollHeight <= card.clientHeight + 2 || config.layout.leftClockPct >= 42) return;
    let tries = 0;
    while (card.scrollHeight > card.clientHeight + 2 && config.layout.leftClockPct < 42 && tries < 10) {
      config.layout.leftClockPct = Math.min(42, Math.round((config.layout.leftClockPct + 1.5) * 10) / 10);
      applyLayout();
      tries++;
    }
  }

  function adjustClockScale(delta) {
    const next = normalizeClockScale((config.clockScale || DEFAULT_CONFIG.clockScale) + delta);
    config.clockScale = next;
    applyClockAppearance();

    fitClockCardHeight();

    saveConfig();
    showResizeToast(`時鐘大小：${Math.round(next * 100)}%`, 1300);
  }

  function applyClockAppearance() {
    const isAnalog = config.clockMode === 'analog';
    const sc = applyClockScaleVar(config.clockScale);
    syncClockScaleButtons(sc);
    const digView = $('clockDigitalView');
    const anaView = $('clockAnalogView');
    if (digView) digView.classList.toggle('hidden', isAnalog);
    if (anaView) anaView.classList.toggle('hidden', !isAnalog);

    const modeBtn = $('btnToggleClockMode');
    if (modeBtn) {
      modeBtn.innerHTML = isAnalog ? UI_ICONS.clockDigital : UI_ICONS.clockAnalog;
      modeBtn.title = isAnalog ? '切換為數位時鐘' : '切換為類比時鐘';
    }

    const digitsEl = $('clockDigits');
    if (digitsEl) {
      DIGITAL_FACES.forEach((f) => digitsEl.classList.remove(`face-${f.id}`));
      digitsEl.classList.add(`face-${config.digitalFace}`);
    }
    const digMeta = DIGITAL_FACES.find((f) => f.id === config.digitalFace) || DIGITAL_FACES[0];
    if ($('btnCycleDigitalFace')) $('btnCycleDigitalFace').textContent = `${digMeta.name} ↻`;

    const anaMeta = ANALOG_FACES.find((f) => f.id === config.analogFace) || ANALOG_FACES[0];
    if ($('btnCycleAnalogFace')) $('btnCycleAnalogFace').textContent = `${anaMeta.name} ↻`;

    const mainMount = $('clockAnalogMount');
    if (mainMount) {
      invalidateAnalogHandCache(mainMount);
      mainMount.innerHTML = isAnalog ? buildAnalogClockSvg(config.analogFace, false) : '';
    }

    const nightWrap = $('nightClockWrap');
    const nightMount = $('nightAnalogMount');
    if (nightWrap) nightWrap.classList.toggle('has-analog', isAnalog);
    if (nightMount) {
      nightMount.classList.toggle('hidden', !isAnalog);
      invalidateAnalogHandCache(nightMount);
      if (isAnalog) {
        nightMount.innerHTML = buildAnalogClockSvg(config.analogFace, true);
      } else {
        nightMount.innerHTML = '';
      }
    }

    syncClockCardMetrics();
    tickClock();
  }

  function tickClock() {
    const now = new Date();
    const hm = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    const sec = `:${pad2(now.getSeconds())}`;

    $('clockHM').textContent = hm;
    $('clockSec').textContent = sec;
    if ($('clockAnalogDigital')) $('clockAnalogDigital').textContent = `${hm}${sec}`;
    $('fsClock').textContent = hm;
    if ($('nightClockHM')) $('nightClockHM').textContent = hm;
    if ($('nightClockSec')) $('nightClockSec').textContent = sec;
    if (config.clockMode === 'analog') {
      updateAnalogHands($('clockAnalogMount'), now);
      if (state.nightActive) {
        updateAnalogHands($('nightAnalogMount'), now);
      }
    }

    const key = toDateKey(now);
    if (key !== lastDateKeyRendered) {
      lastDateKeyRendered = key;
      const wd = WEEKDAYS_ZH[now.getDay()];
      const greg = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日（${wd}）`;
      const lunar = window.getLunarFull ? window.getLunarFull(now) : '';
      $('dateGregorian').textContent = greg;
      $('dateLunar').textContent = lunar;
      if ($('dateGregorianAnalog')) $('dateGregorianAnalog').textContent = greg;
      if ($('dateLunarAnalog')) $('dateLunarAnalog').textContent = lunar;
      $('nightDate').textContent = `${now.getMonth() + 1}月${now.getDate()}日（${wd}）${lunar ? ' · ' + lunar : ''}`;

      const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[key];
      const badge = $('todayHolidayBadge');
      const anaBadge = $('todayHolidayBadgeAnalog');
      if (hol) {
        badge.textContent = hol.name;
        badge.classList.remove('hidden');
        if (anaBadge) {
          anaBadge.textContent = hol.name;
          anaBadge.classList.remove('hidden');
        }
      } else {
        badge.classList.add('hidden');
        if (anaBadge) anaBadge.classList.add('hidden');
      }

      // 跨日自動重繪月曆與夜間待機資訊
      renderCalendar();
      renderUpcomingEvents();
      renderNightStandbyInfo();
    }

    updateFsMeta(now);
    updateSyncCountdownText();
    updateBusUpdatedLabel();

    // rAF 備援看門狗：若分頁未隱藏但 rAF 超過 2.5 秒未更新，改由 500ms 心跳補推並重啟迴圈
    if (initialized && !document.hidden && Date.now() - state.lastFrameWallMs > 2500) {
      const nowWall = Date.now();
      const dt = Math.min(1500, Math.max(100, nowWall - state.lastFrameWallMs));
      state.lastFrameWallMs = nowWall;
      try { tickNewsRotate(dt); } catch (e) { console.warn('news tick fallback err:', e); }
      try { tickPhotoSlideshow(dt); } catch (e) { console.warn('photo tick fallback err:', e); }
      if (frameRafId === 0 && typeof requestAnimationFrame === 'function' && frameLoopFn) {
        frameRafId = requestAnimationFrame(frameLoopFn);
      }
    }
  }

  function updateFsMeta(now) {
    const wd = WEEKDAYS_ZH[now.getDay()];
    const w0 = state.weatherData[0];
    const locStr = w0 ? `${state.loc1.name} ${Math.round(w0.currentTemp)}° ${w0.condText}` : state.loc1.name;
    $('fsDateWeather').textContent = `${now.getMonth() + 1}月${now.getDate()}日（${wd}） · ${locStr}`;
  }

  function updateSyncCountdownText() {
    const remSec = Math.max(0, Math.ceil((state.nextRefreshAt - Date.now()) / 1000));
    const m = Math.floor(remSec / 60);
    const s = remSec % 60;
    const syncEl = $('syncText');
    if (syncEl && !syncEl.dataset.busy) {
      const gasTag = config.gasUrl ? (state.gasConnected ? '已連線' : '備援中') : '未設GAS';
      syncEl.textContent = `${gasTag} · 下次更新 ${pad2(m)}:${pad2(s)}`;
    }
  }

  // ==================== WEATHER (OPEN-METEO + AQI + GPS) ====================
  const WMO_MAP = {
    0:  { icon: '☀️', text: '晴朗' },
    1:  { icon: '🌤️', text: '晴時多雲' },
    2:  { icon: '⛅', text: '多雲' },
    3:  { icon: '☁️', text: '陰天' },
    45: { icon: '🌫️', text: '有霧' },
    48: { icon: '🌫️', text: '濃霧' },
    51: { icon: '🌦️', text: '毛毛雨' },
    53: { icon: '🌦️', text: '細雨' },
    55: { icon: '🌧️', text: '綿密細雨' },
    61: { icon: '🌦️', text: '小雨' },
    63: { icon: '🌧️', text: '中雨' },
    65: { icon: '🌧️', text: '大雨' },
    80: { icon: '🌦️', text: '短暫陣雨' },
    81: { icon: '🌧️', text: '陣雨' },
    82: { icon: '⛈️', text: '強陣雨' },
    95: { icon: '⛈️', text: '雷陣雨' },
    96: { icon: '⛈️', text: '雷雨' },
    99: { icon: '⛈️', text: '強雷雨' }
  };

  function getWmo(code) {
    return WMO_MAP[code] || { icon: '⛅', text: '多雲' };
  }

  function detectGpsLocation() {
    return new Promise((resolve) => {
      if (!config.useGps || !navigator.geolocation) {
        state.loc1 = { ...config.loc1Fallback, isGps: false };
        resolve();
        return;
      }
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = pos.coords.latitude;
          const lon = pos.coords.longitude;
          let label = '目前位置';
          try {
            const r = await fetch(
              `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh-Hant`
            );
            if (r.ok) {
              const geo = await r.json();
              const city = (geo.principalSubdivision || geo.city || '').replace(/市$|縣$/, '');
              const dist = (geo.locality || '').replace(/區$|鄉$|鎮$|市$/, '');
              if (city && dist && city !== dist) label = `${city}${dist}`;
              else if (dist || city) label = dist || city;
            }
          } catch {
            // keep fallback label
          }
          state.loc1 = { name: label, lat, lon, isGps: true };
          resolve();
        },
        () => {
          state.loc1 = { ...config.loc1Fallback, isGps: false };
          resolve();
        },
        { enableHighAccuracy: false, timeout: 6000, maximumAge: 15 * 60 * 1000 }
      );
    });
  }

  async function fetchWeatherFor(loc) {
    const fcUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,precipitation_probability` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=Asia%2FTaipei&forecast_days=3`;

    const aqiUrl =
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${loc.lat}&longitude=${loc.lon}` +
      `&current=us_aqi&timezone=Asia%2FTaipei`;

    const [fcRes, aqiRes] = await Promise.all([
      fetch(fcUrl),
      fetch(aqiUrl).catch(() => null)
    ]);
    if (!fcRes.ok) throw new Error('Open-Meteo 天氣讀取失敗');
    const fc = await fcRes.json();
    let aqi = null;
    if (aqiRes && aqiRes.ok) {
      const aqiJson = await aqiRes.json();
      aqi = aqiJson.current ? aqiJson.current.us_aqi : null;
    }

    const cur = fc.current || {};
    const wmo = getWmo(cur.weather_code);
    const daily = [];
    const dates = fc.daily?.time || [];
    for (let i = 0; i < Math.min(3, dates.length); i++) {
      const d = new Date(dates[i] + 'T12:00:00+08:00');
      const label = i === 0 ? '今天' : i === 1 ? `明天(${WEEKDAYS_ZH[d.getDay()]})` : `後天(${WEEKDAYS_ZH[d.getDay()]})`;
      const dw = getWmo(fc.daily.weather_code[i]);
      daily.push({
        label,
        icon: dw.icon,
        rain: fc.daily.precipitation_probability_max[i] ?? 0,
        min: Math.round(fc.daily.temperature_2m_min[i]),
        max: Math.round(fc.daily.temperature_2m_max[i])
      });
    }

    return {
      currentTemp: cur.temperature_2m,
      feelsLike: cur.apparent_temperature,
      humidity: cur.relative_humidity_2m ?? null,
      weatherCode: cur.weather_code,
      rainNow: cur.precipitation_probability ?? (daily[0]?.rain ?? 0),
      icon: wmo.icon,
      condText: wmo.text,
      aqi,
      daily
    };
  }

  async function refreshWeather() {
    $('locName0').textContent = state.loc1.name;
    $('locName1').textContent = config.loc2.name;

    const results = await Promise.allSettled([
      fetchWeatherFor(state.loc1),
      fetchWeatherFor(config.loc2)
    ]);

    if (results[0].status === 'fulfilled') state.weatherData[0] = results[0].value;
    if (results[1].status === 'fulfilled') state.weatherData[1] = results[1].value;

    renderWeather();
  }

  function renderWeather() {
    $('locName0').textContent = state.loc1.name;
    $('locName1').textContent = config.loc2.name;
    $('locTemp0').textContent = state.weatherData[0] ? `${Math.round(state.weatherData[0].currentTemp)}°` : '--°';
    $('locTemp1').textContent = state.weatherData[1] ? `${Math.round(state.weatherData[1].currentTemp)}°` : '--°';

    $('locPill0').classList.toggle('active', state.activeLocIdx === 0);
    $('locPill1').classList.toggle('active', state.activeLocIdx === 1);

    const data = state.weatherData[state.activeLocIdx];
    if (!data) return;

    $('wIcon').textContent = data.icon;
    $('wTemp').textContent = `${Math.round(data.currentTemp)}°`;
    $('wCond').textContent = data.condText;
    $('wFeels').textContent = `體感 ${Math.round(data.feelsLike)}°`;
    $('wRainNow').textContent = `${data.rainNow}%`;
    if ($('wHumidity')) $('wHumidity').textContent = data.humidity == null ? '--%' : `${Math.round(data.humidity)}%`;
    if ($('wHiLo') && data.daily && data.daily[0]) {
      $('wHiLo').textContent = `高 ${data.daily[0].max}° 低 ${data.daily[0].min}°`;
    }
    syncClockWeatherBanner();

    const aqiEl = $('wAqi');
    aqiEl.classList.remove('mod', 'bad');
    if (data.aqi == null) {
      aqiEl.textContent = '--';
    } else if (data.aqi <= 50) {
      aqiEl.textContent = `${data.aqi} 良好`;
    } else if (data.aqi <= 100) {
      aqiEl.textContent = `${data.aqi} 普通`;
      aqiEl.classList.add('mod');
    } else {
      aqiEl.textContent = `${data.aqi} 偏高`;
      aqiEl.classList.add('bad');
    }

    const fcWrap = $('weatherForecast');
    fcWrap.innerHTML = data.daily.map((d) => `
      <div class="forecast-item">
        <div class="fc-day">${escapeHtml(d.label)}</div>
        <div class="fc-icon">${d.icon}</div>
        <div class="fc-rain">💧 ${d.rain}%</div>
        <div class="fc-temps"><span class="low">${d.min}°</span> / ${d.max}°</div>
      </div>
    `).join('');

    renderNightStandbyInfo();
  }

  // ==================== YOUTUBE PLAYER ====================
  function buildYtEmbedUrl(channel) {
    const origin = encodeURIComponent(window.location.origin);
    const common = `autoplay=1&mute=1&playsinline=1&rel=0&enablejsapi=1&origin=${origin}`;
    if (channel.type === 'live_channel') {
      return `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(channel.value)}&${common}`;
    }
    if (channel.type === 'playlist') {
      return `https://www.youtube.com/embed/videoseries?list=${encodeURIComponent(channel.value)}&${common}`;
    }
    return `https://www.youtube.com/embed/${encodeURIComponent(channel.value)}?${common}`;
  }

  function parseYoutubeInput(input) {
    const raw = (input || '').trim();
    if (!raw) return null;
    // Direct 11-char video id
    if (/^[A-Za-z0-9_-]{11}$/.test(raw)) {
      return { type: 'video', value: raw };
    }
    // Direct UC channel id
    if (/^UC[A-Za-z0-9_-]{22}$/.test(raw)) {
      return { type: 'live_channel', value: raw };
    }
    // Direct playlist id (PL / UU / FL / RD / OLAK5uy_)
    if (/^(PL|UU|FL|RD|OLAK5uy_)[A-Za-z0-9_-]{10,}$/.test(raw)) {
      return { type: 'playlist', value: raw };
    }
    try {
      const url = new URL(raw.startsWith('http') ? raw : 'https://' + raw);
      const list = url.searchParams.get('list');
      const v = url.searchParams.get('v');
      if (url.pathname.includes('/playlist') && list) {
        return { type: 'playlist', value: list };
      }
      if (v) {
        return { type: 'video', value: v };
      }
      if (url.hostname.includes('youtu.be')) {
        const seg = url.pathname.replace(/^\//, '').split('/')[0];
        if (seg) return { type: 'video', value: seg };
      }
      const shortsMatch = url.pathname.match(/\/shorts\/([A-Za-z0-9_-]{11})/);
      if (shortsMatch) return { type: 'video', value: shortsMatch[1] };
      const liveMatch = url.pathname.match(/\/live\/([A-Za-z0-9_-]{11})/);
      if (liveMatch) return { type: 'video', value: liveMatch[1] };
      const embedMatch = url.pathname.match(/\/embed\/([A-Za-z0-9_-]{11})/);
      if (embedMatch) return { type: 'video', value: embedMatch[1] };
      const chMatch = url.pathname.match(/\/channel\/(UC[A-Za-z0-9_-]{22})/);
      if (chMatch) return { type: 'live_channel', value: chMatch[1] };
      if (list) return { type: 'playlist', value: list };
    } catch {
      return null;
    }
    return null;
  }

  function renderChannelBar() {
    const bar = $('ytChannelBar');
    bar.innerHTML = config.ytChannels.map((ch, idx) => `
      <button class="ch-btn ${!state.customChannel && state.currentChannelIdx === idx ? 'active' : ''}"
              data-ch-idx="${idx}" type="button">${escapeHtml(ch.name)}</button>
    `).join('');

    // click 事件統一委派於 bindEvents() 的 #ytChannelBar
  }

  function closeYtSearchOverlay() {
    const ov = $('ytSearchOverlay');
    if (ov) ov.classList.add('hidden');
  }

  async function runYoutubeSearch(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return;
    const reqId = ++state.ytSearchReqId;

    const searchInput = $('inputYtSearch');
    if (searchInput) searchInput.blur();

    // 智慧偵測：貼上 YouTube 網址或頻道 ID 時直接播放，免經後端
    const looksLikeUrlOrChannel = /^https?:\/\/|youtu\.be|youtube\.com|^UC[A-Za-z0-9_-]{22}$/i.test(q);
    if (looksLikeUrlOrChannel) {
      const parsed = parseYoutubeInput(q);
      if (parsed) {
        state.customChannel = { id: 'custom', name: '搜尋連結', ...parsed };
        closeYtSearchOverlay();
        renderChannelBar();
        mountYoutubeIframe();
        return;
      }
    }

    const overlay = $('ytSearchOverlay');
    const statusEl = $('ytSearchStatus');
    const resultsEl = $('ytSearchResults');
    const ytExternalUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;

    overlay.classList.remove('hidden');
    statusEl.textContent = `搜尋「${q}」…`;

    if (!config.gasUrl) {
      resultsEl.innerHTML = `
        <div class="yt-search-empty">
          <div>尚未設定 GAS 連線，設定後即可在看板內直接搜尋並點播 YouTube 影片。</div>
          <div class="yt-search-empty-actions">
            <button id="btnYtSearchGoGas" class="chip-btn accent" type="button">⚙️ 前往設定 GAS</button>
            <a class="chip-btn" href="${ytExternalUrl}" target="_blank" rel="noopener noreferrer">在 YouTube 開啟搜尋 ↗</a>
          </div>
        </div>
      `;
      const goGasBtn = $('btnYtSearchGoGas');
      if (goGasBtn) {
        goGasBtn.addEventListener('click', () => {
          closeYtSearchOverlay();
          openSettingsModal('gas');
        });
      }
      return;
    }

    resultsEl.innerHTML = `<div class="yt-search-empty"><div>正在搜尋 YouTube 影片…</div></div>`;

    try {
      const params = new URLSearchParams({
        action: 'ytsearch',
        token: config.gasToken || '',
        q
      });
      const res = await fetch(`${config.gasUrl}?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (reqId !== state.ytSearchReqId) return;
      if (data.error) throw new Error(data.error);

      // 偵測到舊版 GAS（未實作 action=ytsearch 時會回傳 action=all 的日曆/新聞資料）
      if (data.ok && !Array.isArray(data.items) && (Array.isArray(data.calendar) || data.news)) {
        statusEl.textContent = `需要更新 GAS 後端版本`;
        resultsEl.innerHTML = `
          <div class="yt-search-empty">
            <div>你的 GAS 還是舊版本（尚未包含 YouTube 搜尋功能）。</div>
            <div class="muted">請貼上最新 <code>gas/Code.gs</code> 後，於 Apps Script 點「<strong>部署 → 管理部署作業 → 編輯 → 版本選擇『新版本』→ 部署</strong>」即可生效。</div>
            <div class="yt-search-empty-actions">
              <button id="btnYtSearchGoGas" class="chip-btn" type="button">⚙️ 檢查 GAS 設定</button>
              <a class="chip-btn accent" href="${ytExternalUrl}" target="_blank" rel="noopener noreferrer">在 YouTube 開啟搜尋 ↗</a>
            </div>
          </div>
        `;
        const goGasBtn = $('btnYtSearchGoGas');
        if (goGasBtn) {
          goGasBtn.addEventListener('click', () => {
            closeYtSearchOverlay();
            openSettingsModal('gas');
          });
        }
        return;
      }

      const items = Array.isArray(data.items) ? data.items : [];
      if (!items.length) {
        statusEl.textContent = `搜尋「${q}」· 無結果`;
        const debugHtml = data.debug
          ? `<div class="muted">診斷資訊：${escapeHtml(data.debug)}</div>`
          : '';
        resultsEl.innerHTML = `
          <div class="yt-search-empty">
            <div>找不到符合「${escapeHtml(q)}」的影片，可換個關鍵字或直接開啟 YouTube 搜尋。</div>
            ${debugHtml}
            <div class="muted">若所有關鍵字皆無結果，可至 Apps Script 左側「服務 +」啟用「YouTube Data API v3」並重新部署新版本。</div>
            <div class="yt-search-empty-actions">
              <a class="chip-btn accent" href="${ytExternalUrl}" target="_blank" rel="noopener noreferrer">在 YouTube 開啟搜尋 ↗</a>
            </div>
          </div>
        `;
        return;
      }

      statusEl.textContent = `搜尋「${q}」· 共 ${items.length} 部影片`;
      resultsEl.innerHTML = items.map((item, idx) => {
        const thumb = item.thumbnail || `https://i.ytimg.com/vi/${encodeURIComponent(item.videoId)}/mqdefault.jpg`;
        const badgeHtml = item.live
          ? `<span class="yt-res-badge live">LIVE</span>`
          : (item.duration ? `<span class="yt-res-badge">${escapeHtml(item.duration)}</span>` : '');
        return `
          <div class="yt-res-card" data-yt-res-idx="${idx}" role="button" tabindex="0">
            <div class="yt-res-thumb-wrap">
              <img class="yt-res-thumb" src="${escapeHtml(thumb)}" alt="" loading="lazy" />
              ${badgeHtml}
            </div>
            <div class="yt-res-info">
              <div class="yt-res-title">${escapeHtml(item.title)}</div>
              <div class="yt-res-ch">${escapeHtml(item.channel || 'YouTube')}</div>
            </div>
            <button class="mini-pill" data-yt-pin-idx="${idx}" type="button" title="加入快捷列並播放">＋釘選</button>
          </div>
        `;
      }).join('');

      resultsEl.querySelectorAll('.yt-res-card').forEach((card) => {
        card.addEventListener('click', () => {
          const item = items[parseInt(card.dataset.ytResIdx, 10)];
          if (!item || !item.videoId) return;
          const shortTitle = (item.title || '搜尋影片').slice(0, 14);
          state.customChannel = {
            id: `search_${item.videoId}`,
            name: shortTitle,
            type: 'video',
            value: item.videoId
          };
          closeYtSearchOverlay();
          renderChannelBar();
          mountYoutubeIframe();
        });
      });

      resultsEl.querySelectorAll('[data-yt-pin-idx]').forEach((pinBtn) => {
        pinBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const item = items[parseInt(pinBtn.dataset.ytPinIdx, 10)];
          if (!item || !item.videoId) return;
          if (config.ytChannels.length >= MAX_YT_CHANNELS) {
            alert('快捷頻道已達 5 個上限！請先到左上角 ⚙️ 設定 →「YouTube」修改或刪除其中一個頻道。');
            return;
          }
          const shortTitle = (item.title || '精選影片').slice(0, 12);
          config.ytChannels.push({
            id: `ch_${Date.now()}`,
            name: shortTitle,
            type: 'video',
            value: item.videoId
          });
          saveConfig();
          state.customChannel = null;
          state.currentChannelIdx = config.ytChannels.length - 1;
          closeYtSearchOverlay();
          renderChannelBar();
          mountYoutubeIframe();
        });
      });
    } catch (err) {
      if (reqId !== state.ytSearchReqId) return;
      const rawMsg = err && err.message ? String(err.message) : '網路錯誤';
      const isNetworkOrCors = /load failed|failed to fetch|networkerror/i.test(rawMsg);
      statusEl.textContent = isNetworkOrCors ? `無法連線至 GAS` : `搜尋失敗`;
      const detailHtml = isNetworkOrCors
        ? `<div>無法連線至 GAS 搜尋服務（Safari：${escapeHtml(rawMsg)}）。</div>
           <div class="muted">請確認：① GAS 網址結尾為 <code>/exec</code> ②「誰可以存取」已設為「所有人」③ 可先點「⚙️ 檢查 GAS 設定」按「測試連線」。</div>`
        : `<div>搜尋暫時無法使用：${escapeHtml(rawMsg)}</div>`;
      resultsEl.innerHTML = `
        <div class="yt-search-empty">
          ${detailHtml}
          <div class="yt-search-empty-actions">
            <button id="btnYtSearchGoGas" class="chip-btn" type="button">⚙️ 檢查 GAS 設定</button>
            <a class="chip-btn accent" href="${ytExternalUrl}" target="_blank" rel="noopener noreferrer">在 YouTube 開啟搜尋 ↗</a>
          </div>
        </div>
      `;
      const goGasBtn = $('btnYtSearchGoGas');
      if (goGasBtn) {
        goGasBtn.addEventListener('click', () => {
          closeYtSearchOverlay();
          openSettingsModal('gas');
        });
      }
    }
  }

  function getActiveChannel() {
    return state.customChannel || config.ytChannels[state.currentChannelIdx] || config.ytChannels[0];
  }

  function mountYoutubeIframe() {
    const mount = $('ytPlayerMount');
    if (state.mediaMode !== 'youtube' || state.nightActive) {
      unmountYoutubeIframe();
      return;
    }
    const prevIframe = $('ytIframe');
    if (prevIframe) {
      try { prevIframe.src = 'about:blank'; } catch {}
    }
    const ch = getActiveChannel();
    if (!ch) return;

    const src = buildYtEmbedUrl(ch);
    state.ytMuted = true;
    state.ytPaused = false;
    if ($('btnYtPlayPause')) {
      $('btnYtPlayPause').classList.remove('active');
      $('btnYtPlayPause').textContent = '⏸ 暫停';
    }
    $('ytTheaterTitle').textContent = `YouTube · ${ch.name}`;

    mount.innerHTML = `
      <iframe
        id="ytIframe"
        src="${src}"
        title="${escapeHtml(ch.name)}"
        referrerpolicy="strict-origin-when-cross-origin"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowfullscreen
      ></iframe>
    `;

    updateUnmuteUI();
  }

  function unmountYoutubeIframe() {
    const mount = $('ytPlayerMount');
    const oldIframe = $('ytIframe');
    if (oldIframe) {
      try { oldIframe.src = 'about:blank'; } catch {}
    }
    if (mount) mount.innerHTML = '';
    const unmuteBtn = $('btnUnmute');
    if (unmuteBtn) unmuteBtn.classList.add('hidden');
  }

  function sendYtCommand(func, args = []) {
    const iframe = $('ytIframe');
    if (!iframe || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage(JSON.stringify({
      event: 'command',
      func,
      args
    }), '*');
  }

  function unmuteYoutube() {
    sendYtCommand('unMute');
    sendYtCommand('setVolume', [85]);
    sendYtCommand('playVideo');
    state.ytMuted = false;
    updateUnmuteUI();
  }

  function updateUnmuteUI() {
    const show = state.mediaMode === 'youtube' && state.ytMuted && !state.nightActive;
    $('btnUnmute').classList.toggle('hidden', !show || state.theaterMode);
    $('btnTheaterUnmute').classList.toggle('hidden', !show || !state.theaterMode);
  }

  // ==================== HIYORI: WEATHER-MATCHED / STYLE HERO BANNER ====================
  function isVideoBgUrl(url) {
    return /\.(mp4|webm|m4v)(\?|#|$)/i.test(String(url || '').trim());
  }

  function syncClockWeatherBanner(overridePreset, overrideCustomUrl) {
    const card = $('clockCard');
    const root = document.documentElement;
    if (!card || !root || !root.style) return;
    const preset = normalizeGlassBgPreset(overridePreset !== undefined ? overridePreset : config.glassBgPreset);
    const customUrl = sanitizeBgUrl(overrideCustomUrl !== undefined ? overrideCustomUrl : config.glassBgCustomUrl);
    const hr = new Date().getHours();
    const isDarkTheme = !isLightThemeActive();
    const isNightWeather = isDarkTheme || hr >= 19 || hr < 6;
    const videoEl = $('hyBannerVideo');

    let cssBgValue = 'url("./assets/weather/cloudy.jpg")';
    let useDarkBannerText = isNightWeather;
    let videoUrl = '';

    if (preset === 'custom' && customUrl) {
      if (isVideoBgUrl(customUrl)) {
        videoUrl = customUrl;
        cssBgValue = 'url("./assets/weather/cloudy.jpg")';
        useDarkBannerText = isDarkTheme;
      } else {
        const escaped = customUrl.replace(/"/g, '%22');
        cssBgValue = `url("${escaped}")`;
        useDarkBannerText = isDarkTheme;
      }
    } else if (preset !== 'weather' && GLASS_BG_PRESETS[preset]) {
      const def = GLASS_BG_PRESETS[preset];
      cssBgValue = def.img ? `url("${def.img}")` : def.bg();
      useDarkBannerText = isDarkTheme && preset === 'none';
    } else {
      const w0 = state.weatherData[state.activeLocIdx] || state.weatherData[0];
      const code = w0 && w0.weatherCode != null ? Number(w0.weatherCode) : 2;
      let img = './assets/weather/cloudy.jpg';
      if (isNightWeather) {
        img = './assets/weather/night.jpg';
      } else if (code >= 51) {
        img = './assets/weather/rainy.jpg';
      } else if (code <= 1) {
        img = './assets/weather/sunny.jpg';
      }
      cssBgValue = `url("${img}")`;
      useDarkBannerText = isNightWeather;
    }

    card.classList.toggle('is-night-banner', useDarkBannerText);
    if (typeof root.style.setProperty === 'function') {
      root.style.setProperty('--hy-banner-img', cssBgValue);
      root.style.setProperty('--glass-bg-image', cssBgValue);
    }

    if (videoEl) {
      if (videoUrl && !state.nightActive && !config.solidPowerSave) {
        videoEl.muted = true;
        videoEl.defaultMuted = true;
        videoEl.playsInline = true;
        videoEl.loop = true;
        if (typeof videoEl.setAttribute === 'function') {
          videoEl.setAttribute('muted', '');
          videoEl.setAttribute('playsinline', '');
          videoEl.setAttribute('webkit-playsinline', '');
        }
        videoEl.oncanplay = () => {
          videoEl.classList.add('is-playing');
          card.classList.add('has-banner-video');
          if (videoEl.paused && videoEl.play) {
            try {
              const p2 = videoEl.play();
              if (p2 && typeof p2.catch === 'function') p2.catch(() => {});
            } catch {}
          }
        };
        videoEl.onplaying = () => {
          videoEl.classList.add('is-playing');
          card.classList.add('has-banner-video');
          if (typeof syncGlassBgSettingsUI === 'function') {
            syncGlassBgSettingsUI('✅ 動態影片背景播放中。');
          }
        };
        videoEl.onerror = () => {
          console.warn('動態背景影片載入失敗：', videoUrl);
          videoEl.classList.remove('is-playing');
          card.classList.remove('has-banner-video');
          try { videoEl.pause(); videoEl.removeAttribute('src'); } catch {}
          videoEl.classList.add('hidden');
          if (typeof syncGlassBgSettingsUI === 'function') {
            syncGlassBgSettingsUI('⚠️ 影片載入失敗（可能受限流或 iPadOS 不支援該 WebM 編碼），已自動退回靜態視差背景。');
          }
        };
        const currentSrc = videoEl.getAttribute ? videoEl.getAttribute('src') : '';
        if (currentSrc !== videoUrl) {
          videoEl.classList.remove('is-playing');
          videoEl.src = videoUrl;
          try { if (typeof videoEl.load === 'function') videoEl.load(); } catch {}
        }
        videoEl.classList.remove('hidden');
        try {
          const p = videoEl.play && videoEl.play();
          if (p && typeof p.catch === 'function') p.catch((err) => {
            console.warn('動態背景影片自動播放失敗：', err);
            videoEl.classList.remove('is-playing');
            card.classList.remove('has-banner-video');
            if (typeof syncGlassBgSettingsUI === 'function') {
              syncGlassBgSettingsUI('⚠️ 瀏覽器阻擋或無法解碼此影片，建議改用 H.264 MP4 網址或視差靜態風格。');
            }
          });
        } catch {}
      } else {
        videoEl.onerror = null;
        videoEl.oncanplay = null;
        videoEl.onplaying = null;
        videoEl.classList.remove('is-playing');
        card.classList.remove('has-banner-video');
        try {
          if (videoEl.pause) videoEl.pause();
          if (videoEl.removeAttribute && videoEl.getAttribute && videoEl.getAttribute('src')) {
            videoEl.removeAttribute('src');
          }
        } catch {}
        videoEl.classList.add('hidden');
      }
    }
  }

  // ==================== HIYORI: STOCK MARKET WATCHLIST ====================
  const DEFAULT_STOCKS = [
    { name: '加權指數', symbol: 'TAIEX', price: 38835.27, chg: -240.64, pct: -0.62, time: '收盤' },
    { name: '台積電', symbol: '2330', price: 2150, chg: -25, pct: -1.15, time: '收盤' },
    { name: '聯發科', symbol: '2454', price: 1485, chg: 15, pct: 1.02, time: '收盤' },
    { name: '華邦電', symbol: '2344', price: 98, chg: -3.5, pct: -3.45, time: '收盤' },
    { name: '群聯', symbol: '8299', price: 1845, chg: 40, pct: 2.22, time: '收盤' },
    { name: '美光', symbol: 'MU', price: 678.18, chg: -20.04, pct: -2.87, time: '美股' },
    { name: '費城半導體', symbol: 'SOX', price: 9279.30, chg: -212.05, pct: -2.23, time: '美股' }
  ];

  function renderStocksTable(items = state.stockItems || DEFAULT_STOCKS) {
    const tbody = $('stocksTableBody');
    if (!tbody) return;
    const fmtNum = (n, decimals = 2) => {
      if (!Number.isFinite(n)) return '--';
      return n.toLocaleString('en-US', {
        minimumFractionDigits: n % 1 === 0 ? 0 : decimals,
        maximumFractionDigits: decimals
      });
    };
    tbody.innerHTML = items.map((s) => {
      const up = s.chg > 0;
      const down = s.chg < 0;
      const cls = up ? 'stock-up' : (down ? 'stock-down' : '');
      const pillCls = up ? 'up' : (down ? 'down' : '');
      const sign = up ? '+' : '';
      return `
        <tr>
          <td>
            <div class="stock-name-main">${escapeHtml(s.name)}</div>
            <div class="stock-name-sym">${escapeHtml(s.symbol)}</div>
          </td>
          <td>${fmtNum(s.price, s.price > 1000 ? 2 : 2)}</td>
          <td class="${cls}">${sign}${fmtNum(s.chg, 2)}</td>
          <td><span class="stock-chg-pill ${pillCls}">${sign}${fmtNum(s.pct, 2)}%</span></td>
          <td class="stock-time-cell">${escapeHtml(s.time || '--')}</td>
        </tr>
      `;
    }).join('');
    const upd = $('stocksUpdatedAt');
    if (upd) {
      if (state.stocksLoading) {
        upd.textContent = '更新中…';
      } else {
        const now = state.stocksUpdatedAt ? new Date(state.stocksUpdatedAt) : new Date();
        upd.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())} ${state.stocksLive ? '更新' : '參考'}`;
      }
    }
    const note = $('stocksSourceNote');
    if (note) {
      if (state.stocksNote) {
        note.textContent = state.stocksNote;
      } else if (state.stocksLive) {
        note.textContent = '即時報價（台股紅漲綠跌 · Yahoo Finance 延遲報價）';
      } else if (!config.gasUrl) {
        note.textContent = '參考行情示意（台股紅漲綠跌 · 設定 GAS v2.11 後自動抓即時報價）';
      } else {
        note.textContent = '參考行情示意（台股紅漲綠跌 · 請更新部署 GAS v2.11 啟用即時報價）';
      }
    }
  }

  function getStocksSymbolsParam() {
    return String(config.stockWatchlistText || DEFAULT_STOCK_WATCHLIST_TEXT)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 15)
      .join(',');
  }

  async function refreshStocksRealtime(silent = false) {
    if (!config.gasUrl) {
      state.stocksLive = false;
      state.stocksNote = '';
      renderStocksTable();
      return;
    }
    if (state.stocksLoading) return;
    state.stocksLoading = true;
    const btnRef = $('btnStocksRefresh');
    if (btnRef) btnRef.classList.add('spinning');
    if (!silent) renderStocksTable();

    try {
      const params = new URLSearchParams({
        action: 'stocks',
        token: config.gasToken || '',
        symbols: getStocksSymbolsParam()
      });
      const res = await fetchWithTimeout(`${config.gasUrl}?${params.toString()}`, 15000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      if (Array.isArray(data.items) && data.items.length > 0) {
        state.stockItems = data.items;
        state.stocksLive = true;
        state.stocksUpdatedAt = Date.now();
        state.stocksNote = '';
      } else if (data.ok && !Array.isArray(data.items)) {
        state.stocksLive = false;
        state.stocksNote = '參考行情示意（偵測為舊版 GAS，請更新部署 v2.11 啟用即時報價）';
      }
    } catch (e) {
      console.warn('市場行情更新失敗：', e);
      if (!state.stocksLive) {
        state.stocksNote = '參考行情示意（目前無法連線報價來源）';
      }
    } finally {
      state.stocksLoading = false;
      if (btnRef) btnRef.classList.remove('spinning');
      renderStocksTable();
    }
  }

  function renderWeekStrip() {
    const strip = $('hyWeekStrip');
    if (!strip) return;
    const now = new Date();
    const todayKey = toDateKey(now);
    const viewY = state.calViewYear;
    const viewM = state.calViewMonth;

    // 週曆跟著目前切換的月份移動：
    // 1) 若已選取日期落在該月份，顯示該日期所在週
    // 2) 若今天落在該月份，顯示今天所在週
    // 3) 否則顯示該月份第 1 週
    let anchor = new Date(viewY, viewM, 1);
    if (state.selectedDateKey) {
      const sp = state.selectedDateKey.split('-');
      const sy = parseInt(sp[0], 10);
      const sm = parseInt(sp[1], 10) - 1;
      const sd = parseInt(sp[2], 10);
      if (sy === viewY && sm === viewM && !isNaN(sd)) {
        anchor = new Date(sy, sm, sd);
      }
    } else if (now.getFullYear() === viewY && now.getMonth() === viewM) {
      anchor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    }

    const startOfWeek = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay());
    const familyDays = new Set();
    for (const ev of state.familyEvents) {
      if (ev.dateKey) familyDays.add(ev.dateKey);
    }
    let html = '';
    for (let i = 0; i < 7; i++) {
      const d = new Date(startOfWeek.getFullYear(), startOfWeek.getMonth(), startOfWeek.getDate() + i);
      const key = toDateKey(d);
      const isOtherMonth = d.getMonth() !== viewM;
      const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[key];
      const classes = ['hy-week-day'];
      if (isOtherMonth) classes.push('other-month');
      if (i === 0) classes.push('sunday');
      if (hol) classes.push('is-holiday');
      if (key === todayKey) classes.push('today');
      if (key === state.selectedDateKey) classes.push('selected');
      html += `
        <button class="${classes.join(' ')}" data-date="${key}" type="button">
          <span class="hy-wd-label">${WEEKDAYS_ZH[i]}</span>
          <span class="hy-wd-num">${d.getDate()}</span>
          ${familyDays.has(key) ? '<span class="hy-week-dot"></span>' : ''}
        </button>
      `;
    }
    strip.innerHTML = html;
  }

  function setMediaMode(mode, persist = false) {
    state.mediaMode = mode;
    state.mediaRotateElapsed = 0;
    if (persist && (mode === 'stocks' || mode === 'photos' || mode === 'youtube')) {
      config.lastMediaMode = mode;
      saveConfig();
    }
    const isStocks = mode === 'stocks';
    const isYt = mode === 'youtube';
    const isPhotos = mode === 'photos';

    if ($('tabStocks')) {
      $('tabStocks').classList.toggle('active', isStocks);
      $('tabStocks').setAttribute('aria-selected', String(isStocks));
    }
    $('tabYoutube').classList.toggle('active', isYt);
    $('tabYoutube').setAttribute('aria-selected', String(isYt));
    $('tabPhotos').classList.toggle('active', isPhotos);
    $('tabPhotos').setAttribute('aria-selected', String(isPhotos));

    if ($('stocksPane')) $('stocksPane').classList.toggle('hidden', !isStocks);
    $('ytHeaderActions').classList.toggle('hidden', !isYt);
    if ($('photoHeaderHint')) $('photoHeaderHint').classList.toggle('hidden', !isPhotos);
    $('youtubePane').classList.toggle('hidden', !isYt);
    $('photoPane').classList.toggle('hidden', !isPhotos);
    setPhotoControlsVisible(false);

    if (isStocks) {
      unmountYoutubeIframe();
      stopAllAlbumVideos();
      releasePhotoPreload();
      renderStocksTable();
    } else if (isYt) {
      stopAllAlbumVideos();
      releasePhotoPreload();
      releasePhotoLayerImages(true);
      mountYoutubeIframe();
    } else {
      closeYtSearchOverlay();
      unmountYoutubeIframe();
      if (getActivePhotoList().length) {
        showCurrentPhoto(true);
      } else {
        renderPhotoEmptyState();
      }
    }
  }

  // ==================== FAMILY PHOTO ALBUM & FULLSCREEN FRAME ====================
  function formatMediaDuration(sec) {
    const total = Math.round(Number(sec) || 0);
    if (total <= 0) return '';
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${pad2(s)}`;
  }

  function syncPhotoMuteButtons() {
    const hasVideo = !!state.photoActiveVideo;
    const label = state.photoVideoMuted ? '🔇 靜音' : '🔊 有聲';
    const inlineBtn = $('btnPhotoMute');
    const fsBtn = $('btnFsMute');
    if (inlineBtn) {
      inlineBtn.classList.toggle('hidden', !hasVideo);
      inlineBtn.classList.toggle('active', hasVideo && !state.photoVideoMuted);
      inlineBtn.textContent = label;
    }
    if (fsBtn) {
      fsBtn.classList.toggle('hidden', !hasVideo);
      fsBtn.textContent = label;
    }
  }

  // 以 transform: scaleX 驅動進度條（由 requestAnimationFrame 逐幀更新，走合成層，平滑且省電）
  function setBar(el, frac) {
    if (!el) return;
    const f = Math.max(0, Math.min(1, Number(frac) || 0));
    if (el._barFrac !== undefined && f !== 0 && f !== 1 && Math.abs(el._barFrac - f) < 0.0002) return;
    el._barFrac = f;
    el.style.transform = `scaleX(${f})`;
  }

  function setPhotoProgress(frac) {
    const f = Math.max(0, Math.min(1, Number(frac) || 0));
    setBar($('photoProgressBar'), f);
    setBar($('photoEdgeProgressBar'), f);
    if (state.photoFullscreen || f === 0 || f === 1) {
      setBar($('fsProgressBar'), f);
    }
  }

  function setPhotoControlsVisible(show) {
    const stage = $('photoStage');
    if (!stage) return;
    stage.classList.toggle('controls-visible', !!show);
    clearTimeout(state.photoControlsTimer);
    state.photoControlsTimer = null;
    if (show && !state.photoPaused) {
      state.photoControlsTimer = setTimeout(() => {
        stage.classList.remove('controls-visible');
        state.photoControlsTimer = null;
      }, 5000);
    }
  }

  function getVideoSlotPair(isFullscreen = state.photoFullscreen) {
    const ids = isFullscreen ? ['fsPhotoVideo', 'fsPhotoVideoPreload'] : ['photoVideo', 'photoVideoPreload'];
    return ids.map((id) => $(id)).filter(Boolean);
  }

  function prepareVideoAttributes(v, mutedFlag) {
    if (!v) return;
    v.playsInline = true;
    v.defaultMuted = true;
    v.muted = !!mutedFlag;
    if (typeof v.setAttribute === 'function') {
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      if (mutedFlag) {
        v.setAttribute('muted', '');
      } else if (typeof v.removeAttribute === 'function') {
        v.removeAttribute('muted');
      }
    }
  }

  function setVideoVisualState(v, mode) {
    if (!v) return;
    // mode: 'hidden' | 'preloading' | 'loading' | 'playing'
    v.className = mode === 'playing' ? 'photo-video' : `photo-video ${mode === 'hidden' ? 'hidden' : 'is-' + mode}`;
    if (v.classList) {
      v.classList.toggle('hidden', mode === 'hidden');
      v.classList.toggle('is-loading', mode === 'loading');
      v.classList.toggle('is-preloading', mode === 'preloading');
    }
  }

  function isShortClipVideo(videoEl, item = null) {
    const durationMs = Math.max(5, config.photoInterval) * 1000;
    if (videoEl) {
      const dur = videoEl.duration;
      if (dur > 0 && Number.isFinite(dur)) {
        return dur * 1000 < durationMs - 250;
      }
    }
    if (item && item.mediaType === 'motion') return true;
    if (item && item.durationSec > 0) {
      return item.durationSec * 1000 < durationMs - 250;
    }
    return false;
  }

  function stopVideoElement(videoEl) {
    if (!videoEl) return;
    videoEl.onplaying = null;
    videoEl.onloadedmetadata = null;
    videoEl.onloadeddata = null;
    videoEl.oncanplay = null;
    videoEl.ontimeupdate = null;
    videoEl.onended = null;
    videoEl.onerror = null;
    try {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    } catch {}
    setVideoVisualState(videoEl, 'hidden');
    if (videoEl.dataset && videoEl.dataset.dynamic === '1' && typeof videoEl.remove === 'function') {
      videoEl.remove();
    }
  }

  function stopAllAlbumVideos(preservePreload = false) {
    clearTimeout(state.photoVideoLoadTimer);
    clearTimeout(state.photoVideoEndTimer);
    state.photoVideoLoadTimer = null;
    state.photoVideoEndTimer = null;
    const keepVideo = preservePreload && state.photoPreload ? state.photoPreload.video : null;
    const active = state.photoActiveVideo;
    state.photoActiveVideo = null;
    if (active && active !== keepVideo) stopVideoElement(active);
    ['photoVideo', 'photoVideoPreload', 'fsPhotoVideo', 'fsPhotoVideoPreload'].forEach((id) => {
      const el = $(id);
      if (el && el !== keepVideo) stopVideoElement(el);
    });
    syncPhotoMuteButtons();
  }

  function releasePhotoLayerImages(includeInline = false) {
    const layerIds = includeInline
      ? ['fsPhotoLayerA', 'fsPhotoLayerB', 'photoLayerA', 'photoLayerB']
      : ['fsPhotoLayerA', 'fsPhotoLayerB'];
    layerIds.forEach((id) => {
      const layer = $(id);
      if (!layer || typeof layer.querySelector !== 'function') return;
      ['.photo-bg', '.photo-fg'].forEach((sel) => {
        const img = layer.querySelector(sel);
        if (!img) return;
        img.onload = null;
        img.onerror = null;
        try {
          if (typeof img.removeAttribute === 'function') img.removeAttribute('src');
          else img.src = '';
        } catch {}
      });
    });
  }

  function playAlbumVideoItem(item, token) {
    const candidates = Array.isArray(item.videoUrls)
      ? item.videoUrls.filter((u) => typeof u === 'string' && u.length > 0)
      : [];
    if (!candidates.length) return false;

    const pair = getVideoSlotPair(state.photoFullscreen);
    const otherPair = getVideoSlotPair(!state.photoFullscreen);
    if (!pair.length) return false;
    otherPair.forEach((el) => stopVideoElement(el));

    const itemKey = item.id || item.url;
    let promoted = null;
    let promotedIdx = 0;
    const pre = state.photoPreload;
    const preHasSrc = !!(pre && pre.video && (pre.video.src || (typeof pre.video.getAttribute === 'function' && pre.video.getAttribute('src'))));
    if (
      pre &&
      pre.key === itemKey &&
      pre.video &&
      preHasSrc &&
      pair.includes(pre.video) &&
      !pre.failed &&
      !pre.video.error &&
      pre.video.networkState !== 3
    ) {
      promoted = pre.video;
      promotedIdx = pre.srcIdx || 0;
      pre.video = null;
      pair.forEach((el) => {
        if (el !== promoted) stopVideoElement(el);
      });
    } else {
      pair.forEach((el) => stopVideoElement(el));
    }

    const baseSlot = promoted
      ? (pair.find((el) => el !== promoted) || pair[0])
      : pair[0];

    const fallbackToStatic = () => {
      if (token !== state.photoPlayToken) return;
      stopAllAlbumVideos(true);
      state.photoElapsed = 0;
    };

    const wireVideoEvents = (videoEl, idx, isPromoted) => {
      if (token !== state.photoPlayToken) return;
      if (state.photoPreload && state.photoPreload.video === videoEl) {
        state.photoPreload.video = null;
      }
      state.photoActiveVideo = videoEl;
      state.photoVideoHasPlayed = false;
      state.photoVideoLastTime = 0;
      state.photoVideoStallMs = 0;
      state.photoVideoPlayNudged = false;
      syncPhotoMuteButtons();

      clearTimeout(state.photoVideoLoadTimer);
      videoEl.onplaying = null;
      videoEl.onloadedmetadata = null;
      videoEl.onloadeddata = null;
      videoEl.oncanplay = null;
      videoEl.ontimeupdate = null;
      videoEl.onended = null;
      videoEl.onerror = null;

      prepareVideoAttributes(videoEl, state.photoVideoMuted);
      videoEl.autoplay = true;
      videoEl.loop = isShortClipVideo(videoEl, item);
      // 關鍵修正：載入中絕不使用 display:none (.hidden)，改用 opacity:0 (.is-loading) 留在渲染樹中，避免 iPadOS Safari 拒播或卡住
      setVideoVisualState(videoEl, isPromoted && videoEl.readyState >= 2 ? 'playing' : 'loading');

      const markVideoPlaying = () => {
        if (token !== state.photoPlayToken) return;
        clearTimeout(state.photoVideoLoadTimer);
        state.photoVideoHasPlayed = true;
        state.photoVideoStallMs = 0;
        state.photoVideoLastTime = Number(videoEl.currentTime) || 0;
        state.photoVideoPlayNudged = false;
        state.photoErrorCount = 0;
        videoEl.loop = isShortClipVideo(videoEl, item);
        setVideoVisualState(videoEl, 'playing');
        if (state.photoPaused) {
          videoEl.pause();
        }
      };

      videoEl.onloadedmetadata = () => {
        if (token !== state.photoPlayToken) return;
        videoEl.loop = isShortClipVideo(videoEl, item);
      };

      videoEl.onloadeddata = () => {
        if (token !== state.photoPlayToken) return;
        if (!videoEl.paused && videoEl.readyState >= 2) markVideoPlaying();
      };

      videoEl.onplaying = markVideoPlaying;

      videoEl.ontimeupdate = () => {
        if (token !== state.photoPlayToken) return;
        if (!state.photoVideoHasPlayed && !videoEl.paused && videoEl.currentTime > 0.02) {
          markVideoPlaying();
        }
      };

      // 單一串流來源 6 秒內未真正起播即自動切換下一個候選來源（最後全部失敗才退回靜態封面）
      state.photoVideoLoadTimer = setTimeout(() => {
        if (token !== state.photoPlayToken || state.photoPaused) return;
        if (!state.photoVideoHasPlayed || videoEl.readyState < 2) {
          if (isPromoted) {
            const retrySame = videoEl.readyState < 1;
            stopVideoElement(videoEl);
            trySource(retrySame ? idx : idx + 1, baseSlot);
          } else {
            trySource(idx + 1, videoEl);
          }
        }
      }, 6000);

      videoEl.onended = () => {
        if (token !== state.photoPlayToken) return;
        clearTimeout(state.photoVideoLoadTimer);
        const durationMs = Math.max(5, config.photoInterval) * 1000;
        // 影片／原況照片短於設定秒數時，若總播放時間未足秒則強制重播到足秒
        if (isShortClipVideo(videoEl, item) && state.photoElapsed < durationMs - 200) {
          videoEl.loop = true;
          try { videoEl.currentTime = 0; } catch {}
          if (!state.photoPaused) {
            const rp = videoEl.play();
            if (rp && typeof rp.catch === 'function') rp.catch(() => {});
          }
          return;
        }
        setPhotoProgress(1);
        const settleMs = 300;
        state.photoVideoEndTimer = setTimeout(() => {
          if (token !== state.photoPlayToken || state.photoPaused || state.nightActive) return;
          const canNextBatch = !state.photoFavMode && !!(state.photoMeta && state.photoMeta.hasMore && config.gasUrl);
          if (state.photoQueue.length > 1 || canNextBatch) {
            stepPhoto(1);
          } else {
            try { videoEl.currentTime = 0; } catch {}
            const rp = videoEl.play();
            if (rp && typeof rp.catch === 'function') rp.catch(() => {});
          }
        }, settleMs);
      };

      videoEl.onerror = () => {
        if (token !== state.photoPlayToken) return;
        clearTimeout(state.photoVideoLoadTimer);
        if (isPromoted) stopVideoElement(videoEl);
        trySource(idx + 1, videoEl);
      };

      try {
        if (isPromoted) {
          if (videoEl.readyState >= 1 && videoEl.currentTime > 0.05) {
            try { videoEl.currentTime = 0; } catch {}
          }
        } else {
          videoEl.src = candidates[idx];
          videoEl.load();
        }
        const playPromise = videoEl.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.then(() => {
            if (token !== state.photoPlayToken) return;
            if (!videoEl.paused && videoEl.readyState >= 2) {
              markVideoPlaying();
            }
          }).catch((err) => {
            if (token !== state.photoPlayToken || state.photoPaused) return;
            const isNotAllowed = err && err.name === 'NotAllowedError';
            // 若瀏覽器阻擋有聲自動播放，自動降回靜音再試一次
            if (!state.photoVideoMuted) {
              state.photoVideoMuted = true;
              prepareVideoAttributes(videoEl, true);
              syncPhotoMuteButtons();
              const retry = videoEl.play();
              if (retry && typeof retry.catch === 'function') {
                retry.catch((err2) => {
                  if (token !== state.photoPlayToken || state.photoPaused) return;
                  if (isPromoted) {
                    stopVideoElement(videoEl);
                    trySource(idx, baseSlot);
                  } else if (err2 && err2.name === 'NotAllowedError') {
                    fallbackToStatic();
                  } else {
                    trySource(idx + 1, videoEl);
                  }
                });
              }
            } else if (isPromoted) {
              // 預載節點播放遭拒或異常時，改由主節點重新載入播放，不直接放棄
              stopVideoElement(videoEl);
              trySource(idx, baseSlot);
            } else if (isNotAllowed) {
              // 主節點靜音仍被省電模式／系統阻擋自動播放時，立刻退回靜態封面計時以免卡死
              fallbackToStatic();
            } else {
              trySource(idx + 1, videoEl);
            }
          });
        }
      } catch {
        if (isPromoted) {
          stopVideoElement(videoEl);
          trySource(idx, baseSlot);
        } else {
          trySource(idx + 1, videoEl);
        }
      }
    };

    const trySource = (idx, targetSlot = baseSlot) => {
      if (token !== state.photoPlayToken) return;
      if (idx >= candidates.length) {
        // 所有影片串流來源皆失敗時，保留靜態封面並退回一般輪播計時
        fallbackToStatic();
        return;
      }
      wireVideoEvents(targetSlot || baseSlot, idx, false);
    };

    if (promoted) {
      wireVideoEvents(promoted, promotedIdx, true);
    } else {
      trySource(0, baseSlot);
    }
    return true;
  }

  function getActivePhotoList() {
    return state.photoFavMode ? config.favoritePhotos : state.photos;
  }

  function getCurrentPhotoItem() {
    const list = getActivePhotoList();
    if (!list.length || !state.photoQueue.length) return null;
    const idx = state.photoQueue[state.photoPos];
    return idx >= 0 && idx < list.length ? list[idx] : null;
  }

  function findFavoriteIndex(photo) {
    if (!photo) return -1;
    return config.favoritePhotos.findIndex((it) => {
      if (photo.id && it.id && photo.id === it.id) return true;
      return !!photo.url && it.url === photo.url;
    });
  }

  function syncPhotoFavUI() {
    const count = config.favoritePhotos.length;
    const countEl = $('photoFavCount');
    if (countEl) countEl.textContent = String(count);

    const cur = getCurrentPhotoItem();
    const isFav = !!(cur && findFavoriteIndex(cur) !== -1);

    const btnFav = $('btnPhotoFav');
    if (btnFav) {
      btnFav.classList.toggle('active', isFav);
      btnFav.textContent = isFav ? '❤️ 已收藏' : '🤍 收藏';
      btnFav.disabled = !cur;
    }
    const btnFsFav = $('btnFsFav');
    if (btnFsFav) {
      btnFsFav.classList.toggle('fav-active', isFav);
      btnFsFav.textContent = isFav ? '❤️ 已收藏' : '🤍 收藏';
      btnFsFav.disabled = !cur;
    }

    const modeAll = $('btnPhotoModeAll');
    const modeFavs = $('btnPhotoModeFavs');
    if (modeAll) modeAll.classList.toggle('active', !state.photoFavMode);
    if (modeFavs) {
      modeFavs.classList.toggle('active', state.photoFavMode);
      modeFavs.textContent = `❤️ 只播精選 (${count})`;
    }
  }

  function syncPhotoVideoPauseState() {
    const v = state.photoActiveVideo;
    if (!v) return;
    if (state.photoPaused) {
      v.pause();
    } else if (v.ended) {
      stepPhoto(1);
    } else {
      v.play().catch(() => {});
    }
  }

  function setPhotoPaused(paused) {
    state.photoPaused = !!paused;
    const hasPhotos = getActivePhotoList().length > 0;

    const btn = $('btnPhotoPlayPause');
    if (btn) {
      btn.classList.toggle('paused', state.photoPaused);
      btn.textContent = state.photoPaused ? '▶ 已暫停' : '⏸ 暫停';
    }
    const fsBtn = $('btnFsPause');
    if (fsBtn) {
      fsBtn.classList.toggle('paused', state.photoPaused);
      fsBtn.textContent = state.photoPaused ? '▶ 繼續輪播' : '⏸ 暫停輪播';
    }
    const badge = $('photoPausedBadge');
    if (badge) badge.classList.toggle('hidden', !state.photoPaused || !hasPhotos);
    const fsBadge = $('fsPausedBadge');
    if (fsBadge) fsBadge.classList.toggle('hidden', !state.photoPaused || !hasPhotos);

    syncPhotoVideoPauseState();

    const stageEl = $('photoStage');
    if (stageEl) {
      if (state.photoPaused) setPhotoControlsVisible(true);
      else if (stageEl.classList.contains('controls-visible')) setPhotoControlsVisible(true);
    }

    if (state.photoFullscreen) {
      if (state.photoPaused) {
        clearTimeout(state.fsControlsTimer);
        $('fsTopControls').classList.remove('faded');
      } else {
        revealFsControlsTemporarily();
      }
    }
  }

  function formatPhotoCodeLabel(photo, fallbackIdx) {
    const tot =
      (photo && photo.albumTotal) ||
      (state.photoMeta && state.photoMeta.totalInAlbum) ||
      getActivePhotoList().length ||
      0;
    const head = photo && photo.code
      ? photo.code
      : (photo && photo.indexInAlbum ? `#${photo.indexInAlbum}` : `#${fallbackIdx + 1}`);
    return tot > 0 ? `${head} / ${tot}` : head;
  }

  function rebuildPhotoQueue() {
    const list = getActivePhotoList();
    const indices = list.map((_, i) => i);
    if (config.photoOrder === 'shuffle') {
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
    }
    state.photoQueue = indices;
    state.photoPos = 0;
  }

  function releasePhotoPreload() {
    const pre = state.photoPreload;
    if (!pre) return;
    state.photoPreload = null;
    if (pre.img) {
      pre.img.onload = null;
      pre.img.onerror = null;
      pre.img.src = '';
    }
    if (pre.video) {
      stopVideoElement(pre.video);
    }
  }

  // 背景預載「下一張」：圖片＋（若為影片／原況）使用靜態備用 <video> 槽位預先緩衝，切換時零重連直接接手播放
  function preloadNextPhoto() {
    const photoVisible = (state.mediaMode === 'photos' || state.photoFullscreen) && !state.nightActive;
    const list = getActivePhotoList();
    if (!photoVisible || state.photoQueue.length < 2) {
      releasePhotoPreload();
      return;
    }
    const nextPos = (state.photoPos + 1) % state.photoQueue.length;
    const next = list[state.photoQueue[nextPos]];
    if (!next || !next.url) {
      releasePhotoPreload();
      return;
    }
    const key = next.id || next.url;
    const pair = getVideoSlotPair(state.photoFullscreen);
    const standbySlot = state.photoActiveVideo
      ? (pair.find((el) => el !== state.photoActiveVideo) || null)
      : (pair[1] || pair[0] || null);
    if (state.photoPreload && state.photoPreload.key === key && state.photoPreload.video === standbySlot) {
      return;
    }
    releasePhotoPreload();

    const pre = { key, img: new Image(), video: null, srcIdx: 0, failed: false };
    state.photoPreload = pre;
    pre.img.decoding = 'async';
    pre.img.onload = () => { if (pre.img) { pre.img.onload = null; pre.img.onerror = null; } };
    pre.img.onerror = () => { if (pre.img) { pre.img.onload = null; pre.img.onerror = null; } };
    pre.img.src = next.url;

    const urls = Array.isArray(next.videoUrls) ? next.videoUrls.filter((u) => typeof u === 'string' && u) : [];
    if ((next.mediaType === 'video' || next.mediaType === 'motion') && urls.length && standbySlot) {
      stopVideoElement(standbySlot);
      prepareVideoAttributes(standbySlot, true);
      standbySlot.autoplay = false;
      standbySlot.loop = isShortClipVideo(null, next);
      standbySlot.preload = 'auto';
      setVideoVisualState(standbySlot, 'preloading');

      const loadCandidate = (idx) => {
        if (state.photoPreload !== pre) return;
        if (idx >= urls.length) {
          pre.failed = true;
          standbySlot.onerror = null;
          return;
        }
        pre.srcIdx = idx;
        standbySlot.src = urls[idx];
        try { standbySlot.load(); } catch {}
      };
      standbySlot.onerror = () => loadCandidate(pre.srcIdx + 1);
      pre.video = standbySlot;
      loadCandidate(0);
    }
  }

  function renderPhotoEmptyState() {
    stopAllAlbumVideos();
    releasePhotoPreload();
    setPhotoControlsVisible(false);
    const empty = $('photoEmptyState');
    const cap = $('photoCaptionBar');
    $('photoCounter').textContent = state.photoFavMode ? '❤️ 精選 0 / 0' : '0 / 0';
    empty.classList.remove('hidden');
    cap.classList.add('hidden');
    const hideIds = [
      'photoPausedBadge',
      'photoCodeBadge',
      'fsPausedBadge',
      'fsPhotoCodeBadge',
      'btnPhotoOpenGoogle',
      'btnFsOpenGoogle',
      'btnPhotoNextBatch'
    ];
    hideIds.forEach((id) => {
      const el = $(id);
      if (el) el.classList.add('hidden');
    });
    syncPhotoFavUI();
  }

  async function loadPhotoBatch(cursorObj, targetIndex = 0) {
    if (state.photoBatchLoading || !config.gasUrl) return false;
    state.photoBatchLoading = true;

    const btnBatch = $('btnPhotoNextBatch');
    if (btnBatch) {
      btnBatch.disabled = true;
      btnBatch.textContent = '載入中…';
    }

    try {
      const params = new URLSearchParams({
        action: 'photos',
        token: config.gasToken || ''
      });
      const albumUrlsParam = getConfiguredAlbumUrlsParam(config.photoAlbumsText);
      if (albumUrlsParam) params.set('albumUrls', albumUrlsParam);
      if (cursorObj) params.set('cursor', JSON.stringify(cursorObj));
      if (targetIndex > 0) params.set('targetIndex', String(targetIndex));

      const res = await fetchWithTimeout(`${config.gasUrl}?${params.toString()}`, 20000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error || !Array.isArray(data.photos)) {
        throw new Error(data.error || '批次資料格式錯誤');
      }

      if (!data.photos.length) return false;

      state.photoFavMode = false;
      state.photos = data.photos;
      state.photosFetchedAt = Date.now();
      state.photoErrorCount = 0;
      state.photoMeta = data.photoMeta || null;
      state.lastAlbumsSignature = albumUrlsParam;
      rebuildPhotoQueue();

      if (targetIndex > 0) {
        let qPos = state.photoQueue.findIndex(
          (idx) => state.photos[idx] && state.photos[idx].indexInAlbum === targetIndex
        );
        if (qPos === -1) {
          // 若目標編號超過實際總張數，定位到最接近的一張
          let bestPos = 0;
          let bestDiff = Infinity;
          state.photoQueue.forEach((idx, pos) => {
            const p = state.photos[idx];
            const diff = Math.abs((p && p.indexInAlbum ? p.indexInAlbum : 0) - targetIndex);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestPos = pos;
            }
          });
          qPos = bestPos;
        }
        state.photoPos = qPos;
      }

      state.photoElapsed = 0;
      showCurrentPhoto(true);
      return true;
    } catch (e) {
      console.warn('載入下一批相片失敗：', e);
      return false;
    } finally {
      state.photoBatchLoading = false;
      if (btnBatch) {
        btnBatch.disabled = false;
        btnBatch.textContent = '⏭ 換批';
      }
    }
  }

  const photoLocationCache = new Map();
  const PHOTO_LOCATION_CACHE_MAX = 400;

  function getPhotoLocationKey(photo) {
    if (!photo) return '';
    return String(photo.id || photo.photoUrl || photo.url || '');
  }

  function getCachedPhotoLocation(photo) {
    if (!photo) return '';
    if (typeof photo.location === 'string' && photo.location.trim()) return photo.location.trim();
    const key = getPhotoLocationKey(photo);
    if (!key || !photoLocationCache.has(key)) return '';
    return photoLocationCache.get(key) || '';
  }

  function setCachedPhotoLocation(key, loc) {
    if (!key) return;
    if (photoLocationCache.size >= PHOTO_LOCATION_CACHE_MAX && !photoLocationCache.has(key)) {
      const oldestKey = photoLocationCache.keys().next().value;
      if (oldestKey !== undefined) photoLocationCache.delete(oldestKey);
    }
    photoLocationCache.set(key, String(loc || '').trim());
  }

  function formatPhotoCaptionText(baseAlbum, dateStr, locStr) {
    const parts = [baseAlbum];
    if (dateStr) parts.push(dateStr);
    if (locStr) parts.push(`📍 ${locStr}`);
    return parts.join(' · ');
  }

  function fetchPhotoLocationAsync(photo, baseAlbum, token) {
    if (!photo || !config.gasUrl || !photo.photoUrl || state.photoLocationUnsupported) return;
    const key = getPhotoLocationKey(photo);
    if (!key || photoLocationCache.has(key)) return;

    const params = new URLSearchParams({
      action: 'photoLocation',
      token: config.gasToken || '',
      photoUrl: photo.photoUrl
    });
    const url = `${config.gasUrl}?${params.toString()}`;

    fetchWithTimeout(url, 8000)
      .then((res) => res.json())
      .then((data) => {
        if (!data || !data.ok) return;
        // 若 GAS 仍為舊版（未支援 photoLocation），本次階段停止重複查詢
        if (typeof data.location !== 'string') {
          state.photoLocationUnsupported = true;
          return;
        }
        const loc = data.location.trim();
        setCachedPhotoLocation(key, loc);
        if (loc) photo.location = loc;
        if (token === state.photoPlayToken && loc) {
          const updated = formatPhotoCaptionText(baseAlbum, photo.date, loc);
          const capEl = $('photoCaptionText');
          const fsCapEl = $('fsCaption');
          if (capEl) capEl.textContent = updated;
          if (fsCapEl) fsCapEl.textContent = updated;
        }
      })
      .catch(() => {
        // 靜默失敗，不影響輪播
      });
  }

  function showCurrentPhoto(immediate = false) {
    const token = ++state.photoPlayToken;
    stopAllAlbumVideos(true);
    setPhotoProgress(0);
    state.photoElapsed = 0;
    state.photoSlideStartedAt = Date.now();
    state.photoVideoHasPlayed = false;
    state.photoVideoLastTime = 0;
    state.photoVideoStallMs = 0;
    state.photoVideoPlayNudged = false;

    const list = getActivePhotoList();
    if (!list.length) {
      renderPhotoEmptyState();
      return;
    }
    $('photoEmptyState').classList.add('hidden');
    $('photoCaptionBar').classList.remove('hidden');

    if (!state.photoQueue.length || state.photoQueue.length !== list.length) {
      rebuildPhotoQueue();
    }
    const listIdx = state.photoQueue[state.photoPos];
    const photo = list[listIdx];

    if (state.photoFavMode) {
      $('photoCounter').textContent = `❤️ 精選 ${state.photoPos + 1} / ${state.photoQueue.length}`;
    } else if (state.photoMeta && state.photoMeta.hasMore) {
      $('photoCounter').textContent = `第${state.photoMeta.batchNum || 1}批 · ${state.photoPos + 1}/${state.photoQueue.length}`;
    } else {
      $('photoCounter').textContent = `${state.photoPos + 1} / ${state.photoQueue.length}`;
    }

    const btnBatch = $('btnPhotoNextBatch');
    if (btnBatch) {
      const showBatch = !state.photoFavMode && !!(state.photoMeta && state.photoMeta.hasMore && config.gasUrl);
      btnBatch.classList.toggle('hidden', !showBatch);
    }

    const src = photo && photo.url ? photo.url : '';
    if (!src) {
      if (state.photoQueue.length > 1 && state.photoErrorCount < Math.min(5, state.photoQueue.length)) {
        state.photoErrorCount++;
        stepPhoto(1);
      }
      return;
    }

    const baseAlbum = photo.album || photo.title || 'Google 相簿';
    const cachedLoc = getCachedPhotoLocation(photo);
    const captionStr = formatPhotoCaptionText(baseAlbum, photo.date, cachedLoc);
    $('photoCaptionText').textContent = captionStr;
    $('photoSourceTag').textContent = state.photoFavMode ? '❤️ 看板精選' : 'Google 相簿';
    $('fsCaption').textContent = captionStr;
    if (!cachedLoc) {
      fetchPhotoLocationAsync(photo, baseAlbum, token);
    }

    const codeLabel = formatPhotoCodeLabel(photo, listIdx);
    const codeBadge = $('photoCodeBadge');
    if (codeBadge) {
      codeBadge.textContent = codeLabel;
      codeBadge.classList.remove('hidden');
    }
    const fsCodeBadge = $('fsPhotoCodeBadge');
    if (fsCodeBadge) {
      fsCodeBadge.textContent = codeLabel;
      fsCodeBadge.classList.remove('hidden');
    }

    const gUrl = photo.photoUrl && /^https?:\/\//.test(photo.photoUrl) ? photo.photoUrl : '';
    const inlineGoogle = $('btnPhotoOpenGoogle');
    if (inlineGoogle) {
      inlineGoogle.classList.toggle('hidden', !gUrl);
      if (gUrl) inlineGoogle.href = gUrl;
    }
    const fsGoogle = $('btnFsOpenGoogle');
    if (fsGoogle) {
      fsGoogle.classList.toggle('hidden', !gUrl);
      if (gUrl) fsGoogle.href = gUrl;
    }

    const badge = $('photoPausedBadge');
    if (badge) badge.classList.toggle('hidden', !state.photoPaused);
    const fsBadge = $('fsPausedBadge');
    if (fsBadge) fsBadge.classList.toggle('hidden', !state.photoPaused);

    syncPhotoFavUI();

    const mediaBadge = $('photoMediaBadge');
    const isPlayableMedia =
      (photo.mediaType === 'video' || photo.mediaType === 'motion') &&
      Array.isArray(photo.videoUrls) &&
      photo.videoUrls.length > 0;

    if (mediaBadge) {
      if (photo.mediaType === 'video') {
        const dur = formatMediaDuration(photo.durationSec);
        mediaBadge.textContent = dur ? `🎬 影片 ${dur}` : '🎬 影片';
        mediaBadge.classList.remove('hidden');
      } else if (photo.mediaType === 'motion') {
        mediaBadge.textContent = '✨ 原況照片';
        mediaBadge.classList.remove('hidden');
      } else {
        mediaBadge.classList.add('hidden');
      }
    }

    applyPhotoToDualLayer(
      $('photoLayerA'),
      $('photoLayerB'),
      'photoLayerToggle',
      src,
      immediate,
      token
    );
    if (state.photoFullscreen) {
      applyPhotoToDualLayer(
        $('fsPhotoLayerA'),
        $('fsPhotoLayerB'),
        'fsLayerToggle',
        src,
        immediate,
        token
      );
    }

    if (isPlayableMedia && !state.nightActive && (state.mediaMode === 'photos' || state.photoFullscreen)) {
      playAlbumVideoItem(photo, token);
    }

    preloadNextPhoto();
  }

  function applyPhotoToDualLayer(layerA, layerB, toggleKey, src, immediate, token) {
    state[toggleKey] = !state[toggleKey];
    const incoming = state[toggleKey] ? layerA : layerB;
    const outgoing = state[toggleKey] ? layerB : layerA;

    const bg = incoming.querySelector('.photo-bg');
    const fg = incoming.querySelector('.photo-fg');
    fg.classList.remove('kenburns');
    fg.onload = null;
    fg.onerror = null;

    const activate = () => {
      if (token !== undefined && token !== state.photoPlayToken) return;
      fg.onload = null;
      fg.onerror = null;
      state.photoErrorCount = 0;
      incoming.classList.add('active');
      outgoing.classList.remove('active');
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => fg.classList.add('kenburns'));
      } else {
        fg.classList.add('kenburns');
      }
    };

    fg.onerror = () => {
      if (token !== undefined && token !== state.photoPlayToken) return;
      fg.onload = null;
      fg.onerror = null;
      console.warn('相片載入失敗，嘗試下一張：', src);
      if (state.photoActiveVideo) return;
      if (state.photoQueue.length > 1 && state.photoErrorCount < Math.min(5, state.photoQueue.length)) {
        state.photoErrorCount++;
        stepPhoto(1);
      } else if (
        config.gasUrl &&
        !state.photoBatchLoading &&
        Date.now() - state.lastPhotoAutoRefreshAt > 60000
      ) {
        state.lastPhotoAutoRefreshAt = Date.now();
        state.photoErrorCount = 0;
        loadPhotoBatch(null);
      }
    };

    bg.src = src;
    fg.onload = activate;
    fg.src = src;
    if (immediate || (fg.complete && fg.naturalWidth > 0)) activate();
  }

  function stepPhoto(delta) {
    if (!state.photoQueue.length || state.photoBatchLoading) return;
    if (
      delta > 0 &&
      state.photoPos + delta >= state.photoQueue.length &&
      !state.photoFavMode &&
      state.photoMeta &&
      state.photoMeta.hasMore &&
      state.photoMeta.nextCursor &&
      config.gasUrl
    ) {
      loadPhotoBatch(state.photoMeta.nextCursor).then((ok) => {
        if (!ok && state.photoQueue.length) {
          state.photoPos = 0;
          state.photoElapsed = 0;
          showCurrentPhoto();
        }
      });
      return;
    }
    state.photoPos = (state.photoPos + delta + state.photoQueue.length) % state.photoQueue.length;
    state.photoElapsed = 0;
    showCurrentPhoto();
  }

  function toggleCurrentPhotoFavorite() {
    const photo = getCurrentPhotoItem();
    if (!photo) return;
    const existingIdx = findFavoriteIndex(photo);
    if (existingIdx !== -1) {
      config.favoritePhotos.splice(existingIdx, 1);
      saveConfig();
      if (state.photoFavMode) {
        if (!config.favoritePhotos.length) {
          state.photoFavMode = false;
        }
        rebuildPhotoQueue();
        showCurrentPhoto(true);
      }
    } else {
      const snapshot = {
        id: photo.id || '',
        code: photo.code || '',
        indexInAlbum: photo.indexInAlbum || 0,
        albumTotal: photo.albumTotal || (state.photoMeta && state.photoMeta.totalInAlbum) || 0,
        albumSlot: photo.albumSlot || 0,
        url: photo.url,
        photoUrl: photo.photoUrl || '',
        mediaType: photo.mediaType || 'photo',
        durationSec: photo.durationSec || 0,
        videoUrls: Array.isArray(photo.videoUrls) ? photo.videoUrls : [],
        title: photo.title || photo.album || '家庭相簿',
        album: photo.album || '家庭相簿',
        date: photo.date || '',
        source: photo.source || 'gphotos'
      };
      config.favoritePhotos.unshift(snapshot);
      if (config.favoritePhotos.length > 300) config.favoritePhotos.length = 300;
      saveConfig();
    }
    syncPhotoFavUI();
    const modal = $('photoFavsModal');
    if (modal && !modal.classList.contains('hidden')) {
      renderPhotoFavsList();
    }
  }

  function setPhotoJumpStatus(msg) {
    const el = $('photoJumpStatus');
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  function renderPhotoFavsList() {
    const container = $('photoFavsList');
    if (!container) return;
    const favs = config.favoritePhotos;
    if (!favs.length) {
      container.innerHTML = '<div class="s-hint" style="padding: 18px 8px; text-align: center;">尚未收藏任何精選相片。輪播到喜歡的照片時，按「🤍 收藏」即可加入清單；或點「↗ 相簿」到 Google 相簿按原生愛心。</div>';
      return;
    }

    container.innerHTML = favs.map((it, idx) => {
      const code = formatPhotoCodeLabel(it, idx);
      const metaText = `${it.album || '家庭相簿'}${it.date ? ' · ' + it.date : ''}`;
      const gLink = it.photoUrl && /^https?:\/\//.test(it.photoUrl)
        ? `<a class="mini-pill" href="${escapeHtml(it.photoUrl)}" target="_blank" rel="noopener noreferrer" data-fav-ext="1" title="在 Google 相簿開啟">↗</a>`
        : '';
      return `
        <div class="fav-row" data-fav-idx="${idx}">
          <img class="fav-thumb" src="${escapeHtml(it.url)}" alt="${escapeHtml(code)}" loading="lazy" />
          <div class="fav-info">
            <div class="fav-code">${escapeHtml(code)}${it.mediaType === 'video' ? ' 🎬' : (it.mediaType === 'motion' ? ' ✨' : '')}</div>
            <div class="fav-meta-text">${escapeHtml(metaText)}</div>
          </div>
          <div class="fav-actions">
            <button class="mini-pill" type="button" data-fav-play="${idx}">播放</button>
            ${gLink}
            <button class="mini-pill" type="button" data-fav-del="${idx}" title="移除精選">✕</button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-fav-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.favPlay, 10);
        if (isNaN(idx) || idx < 0 || idx >= config.favoritePhotos.length) return;
        state.photoFavMode = true;
        rebuildPhotoQueue();
        const qPos = state.photoQueue.indexOf(idx);
        state.photoPos = qPos !== -1 ? qPos : 0;
        syncPhotoFavUI();
        closePhotoFavsModal();
        if (state.mediaMode !== 'photos') setMediaMode('photos');
        else showCurrentPhoto(true);
      });
    });

    container.querySelectorAll('[data-fav-ext]').forEach((link) => {
      link.addEventListener('click', () => setPhotoPaused(true));
    });

    container.querySelectorAll('[data-fav-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.favDel, 10);
        if (isNaN(idx) || idx < 0 || idx >= config.favoritePhotos.length) return;
        config.favoritePhotos.splice(idx, 1);
        saveConfig();
        if (state.photoFavMode) {
          if (!config.favoritePhotos.length) state.photoFavMode = false;
          rebuildPhotoQueue();
          showCurrentPhoto(true);
        }
        syncPhotoFavUI();
        renderPhotoFavsList();
      });
    });
  }

  function openPhotoFavsModal() {
    setPhotoJumpStatus('');
    const input = $('inputPhotoJump');
    if (input) {
      input.value = '';
      const tot = state.photoMeta && state.photoMeta.totalInAlbum ? state.photoMeta.totalInAlbum : state.photos.length;
      input.placeholder = tot > 0 ? `輸入編號（1–${tot}）` : '輸入編號如 105';
    }
    syncPhotoFavUI();
    renderPhotoFavsList();
    $('photoFavsModal').classList.remove('hidden');
  }

  function closePhotoFavsModal() {
    $('photoFavsModal').classList.add('hidden');
  }

  async function jumpToPhotoNumber(rawVal) {
    const num = parseInt(String(rawVal || '').trim(), 10);
    if (!Number.isFinite(num) || num < 1) {
      setPhotoJumpStatus('請輸入大於 0 的照片編號（例如 105）。');
      return;
    }

    const localIdx = state.photos.findIndex((p) => p && p.indexInAlbum === num);
    if (localIdx !== -1) {
      state.photoFavMode = false;
      if (!state.photoQueue.length || state.photoQueue.length !== state.photos.length) {
        rebuildPhotoQueue();
      }
      const qPos = state.photoQueue.indexOf(localIdx);
      state.photoPos = qPos !== -1 ? qPos : 0;
      syncPhotoFavUI();
      closePhotoFavsModal();
      if (state.mediaMode !== 'photos') setMediaMode('photos');
      else showCurrentPhoto(true);
      return;
    }

    if (!config.gasUrl) {
      setPhotoJumpStatus(`目前本機批次沒有 #${num}，請先設定 GAS 連線才能跨批查詢。`);
      return;
    }

    setPhotoJumpStatus(`正在跨批尋找 #${num}…`);
    const jumpCursor =
      state.photoMeta && state.photoMeta.albumIndex > 0
        ? { albumIdx: state.photoMeta.albumIndex, pageToken: '', offset: 0, pageStartSeq: 1, batchNum: 1 }
        : null;
    const ok = await loadPhotoBatch(jumpCursor, num);
    if (ok) {
      setPhotoJumpStatus('');
      closePhotoFavsModal();
      if (state.mediaMode !== 'photos') setMediaMode('photos');
    } else {
      setPhotoJumpStatus(`找不到 #${num}（或請確認 GAS 已更新部署至 v2.6）。`);
    }
  }

  function openFullscreenPhotoFrame() {
    if (!getActivePhotoList().length) {
      openSettingsModal('photos');
      return;
    }
    state.photoFullscreen = true;
    $('photoFrameOverlay').classList.remove('hidden');
    if (state.mediaMode === 'youtube') unmountYoutubeIframe();
    showCurrentPhoto(true);
    clearTimeout(state.fsControlsTimer);
    $('fsTopControls').classList.toggle('faded', !state.photoPaused);
  }

  function closeFullscreenPhotoFrame() {
    state.photoFullscreen = false;
    clearTimeout(state.fsControlsTimer);
    stopAllAlbumVideos();
    releasePhotoPreload();
    releasePhotoLayerImages(false);
    $('photoFrameOverlay').classList.add('hidden');
    if (state.mediaMode === 'youtube' && !state.nightActive) {
      mountYoutubeIframe();
    } else if (state.mediaMode === 'photos' && !state.nightActive && getActivePhotoList().length) {
      showCurrentPhoto(true);
    }
  }

  function revealFsControlsTemporarily() {
    const bar = $('fsTopControls');
    bar.classList.remove('faded');
    clearTimeout(state.fsControlsTimer);
    if (state.photoPaused) return;
    state.fsControlsTimer = setTimeout(() => {
      if (state.photoFullscreen && !state.photoPaused) bar.classList.add('faded');
    }, 4500);
  }

  function tickPhotoSlideshow(dtMs) {
    const active = (state.mediaMode === 'photos' || state.photoFullscreen) && !state.nightActive;
    if (!active) return;
    const canAdvance =
      state.photoQueue.length > 1 ||
      (!state.photoFavMode && !!(state.photoMeta && state.photoMeta.hasMore && config.gasUrl));
    const durationMs = Math.max(5, config.photoInterval) * 1000;
    const v = state.photoActiveVideo;

    if (v) {
      if (state.photoPaused) return;

      const curItem = getCurrentPhotoItem();
      const dur = v.duration;
      const hasValidDur = dur > 0 && Number.isFinite(dur);
      const curT = Number(v.currentTime) || 0;
      const shortClip = isShortClipVideo(v, curItem);

      // 若影片其實已經開始推進時間但漏發 playing 事件，補行顯示並解除載入逾時
      if (!state.photoVideoHasPlayed && !v.paused && v.readyState >= 2 && curT > 0.02) {
        clearTimeout(state.photoVideoLoadTimer);
        state.photoVideoHasPlayed = true;
        state.photoVideoStallMs = 0;
        state.photoVideoLastTime = curT;
        setVideoVisualState(v, 'playing');
      }

      if (hasValidDur) {
        if (v.loop !== shortClip) v.loop = shortClip;
        if (!shortClip) {
          setPhotoProgress(curT / dur);
          if ((v.ended || curT >= dur - 0.15) && !state.photoVideoEndTimer) {
            setPhotoProgress(1);
            state.photoElapsed = 0;
            if (canAdvance) {
              stepPhoto(1);
            } else {
              try { v.currentTime = 0; } catch {}
              const rp = v.play();
              if (rp && typeof rp.catch === 'function') rp.catch(() => {});
            }
            return;
          }
        } else {
          // 短片／原況照片：若 Safari 忽略動態 loop 在結尾停住，立刻重播到足秒
          if (state.photoElapsed < durationMs - 250 && (v.ended || (curT >= dur - 0.08 && v.paused))) {
            v.loop = true;
            try { v.currentTime = 0; } catch {}
            const rp = v.play();
            if (rp && typeof rp.catch === 'function') rp.catch(() => {});
          }
          if (!v.paused && v.readyState >= 2) {
            state.photoElapsed += dtMs;
            setPhotoProgress(state.photoElapsed / durationMs);
            if (state.photoElapsed >= durationMs) {
              state.photoElapsed = 0;
              if (canAdvance) {
                stepPhoto(1);
                return;
              }
            }
          }
        }
      }

      // 僅在「已起播之後」才累計播放中卡頓時間（載入階段由每個候選網址各自的 6 秒 photoVideoLoadTimer 負責，不誤殺慢速切換）
      if (state.photoVideoHasPlayed) {
        const isAdvancing = !v.paused && v.readyState >= 2 && Math.abs(curT - state.photoVideoLastTime) > 0.02;
        if (isAdvancing) {
          state.photoVideoLastTime = curT;
          state.photoVideoStallMs = 0;
          state.photoVideoPlayNudged = false;
        } else {
          state.photoVideoStallMs += dtMs;
        }

        if (state.photoVideoStallMs >= 3000 && v.paused && !state.photoVideoPlayNudged) {
          state.photoVideoPlayNudged = true;
          const np = v.play();
          if (np && typeof np.catch === 'function') np.catch(() => {});
        }
        if (state.photoVideoStallMs >= 8000) {
          state.photoVideoStallMs = 0;
          if (canAdvance) {
            stopAllAlbumVideos(true);
            stepPhoto(1);
          } else {
            stopAllAlbumVideos(true);
            state.photoElapsed = 0;
          }
          return;
        }
      }

      // 單張最長牆鐘保險絲，確保絕不會無限卡在同一張
      const maxWallMs = hasValidDur
        ? (shortClip
            ? durationMs + 15000
            : Math.min(10 * 60 * 1000, Math.max(durationMs * 2, dur * 1000 + 20000)))
        : Math.max(durationMs + 20000, 40000);
      if (state.photoSlideStartedAt > 0 && Date.now() - state.photoSlideStartedAt > maxWallMs && canAdvance) {
        stopAllAlbumVideos(true);
        stepPhoto(1);
      }
      return;
    }

    if (state.photoPaused || state.photoBatchLoading || !canAdvance) return;
    state.photoElapsed += dtMs;
    setPhotoProgress(state.photoElapsed / durationMs);
    if (state.photoElapsed >= durationMs) {
      state.photoElapsed = 0;
      stepPhoto(1);
    }
  }

  // ==================== LIVE NEWS (GAS PRIMARY + RSS2JSON FALLBACK) ====================
  const FALLBACK_FEEDS = {
    taiwan: [
      { url: 'https://feeds.feedburner.com/rsscna/politics', source: '中央社', cls: 'cna' },
      { url: 'https://feeds.feedburner.com/rsscna/lifehealth', source: '中央社', cls: 'cna' },
      { url: 'https://news.pts.org.tw/xml/newsfeed.xml', source: '公視', cls: 'pts' }
    ],
    intl: [
      { url: 'https://feeds.feedburner.com/rsscna/intworld', source: '中央社', cls: 'cna' },
      { url: 'https://feeds.feedburner.com/rsscna/finance', source: '中央社', cls: 'cna' },
      { url: 'https://technews.tw/tn-rss/', source: '科技新報', cls: 'tech' }
    ]
  };

  function stripHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html || '';
    return (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
  }

  async function fetchNewsFallback() {
    async function loadGroup(feeds) {
      const results = await Promise.allSettled(
        feeds.map(async (f) => {
          const r = await fetch(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(f.url)}`);
          if (!r.ok) throw new Error('rss2json fail');
          const j = await r.json();
          if (j.status !== 'ok') throw new Error('rss2json status');
          return (j.items || []).slice(0, 4).map((it) => ({
            title: stripHtml(it.title),
            summary: stripHtml(it.description || it.content).slice(0, 220),
            source: f.source,
            cls: f.cls,
            pubDate: it.pubDate,
            link: it.link
          }));
        })
      );
      const merged = [];
      const seen = new Set();
      for (const r of results) {
        if (r.status === 'fulfilled') {
          for (const item of r.value) {
            if (item.title && !seen.has(item.title)) {
              seen.add(item.title);
              merged.push(item);
            }
          }
        }
      }
      merged.sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));
      return merged.slice(0, 7);
    }

    const [tw, intl] = await Promise.all([
      loadGroup(FALLBACK_FEEDS.taiwan),
      loadGroup(FALLBACK_FEEDS.intl)
    ]);

    if (tw.length) state.newsItems.taiwan = tw;
    if (intl.length) state.newsItems.intl = intl;
    renderNewsList();
  }

  const NEWS_ROTATE_TABS = ['taiwan', 'intl'];

  function renderNewsList() {
    const list = $('newsList');
    const isSchedule = state.newsCategory === 'schedule';
    const isBus = state.newsCategory === 'bus';
    const items = state.newsItems[state.newsCategory] || [];

    if ($('newsTabSchedule')) {
      $('newsTabSchedule').classList.toggle('active', isSchedule);
      $('newsTabSchedule').setAttribute('aria-selected', String(isSchedule));
    }
    $('newsTabTaiwan').classList.toggle('active', state.newsCategory === 'taiwan');
    $('newsTabTaiwan').setAttribute('aria-selected', String(state.newsCategory === 'taiwan'));
    $('newsTabIntl').classList.toggle('active', state.newsCategory === 'intl');
    $('newsTabIntl').setAttribute('aria-selected', String(state.newsCategory === 'intl'));
    $('newsTabBus').classList.toggle('active', isBus);
    $('newsTabBus').setAttribute('aria-selected', String(isBus));
    $('newsCard').classList.toggle('schedule-active', isSchedule);
    $('newsCard').classList.toggle('bus-active', isBus);
    // 在日和版型中 #scheduleBlock 位於右側日曆卡內，永遠保持顯示
    const isHiyori = $('app') && $('app').classList && $('app').classList.contains('hiyori-mode');
    if ($('scheduleBlock') && !isHiyori) $('scheduleBlock').classList.toggle('hidden', !isSchedule);
    list.classList.toggle('hidden', isBus || isSchedule);
    $('busBlock').classList.toggle('hidden', !isBus);
    if (isBus || isSchedule) return;

    if (!items.length) {
      list.innerHTML = `<li class="news-skeleton">暫無新聞資料，點擊左上角 ↻ 重新整理或於設定連結 GAS API</li>`;
      return;
    }

    list.innerHTML = items.slice(0, 6).map((item, idx) => {
      const badgeCls = item.source === '公視' ? 'pts' : item.source === '科技新報' ? 'tech' : '';
      return `
        <li class="news-item" data-news-idx="${idx}">
          <span class="news-src-badge ${badgeCls}">${escapeHtml(item.source || '新聞')}</span>
          <span class="news-headline">${escapeHtml(item.title)}</span>
          <span class="news-time">${escapeHtml(formatRelativeTime(item.pubDate))}</span>
        </li>
      `;
    }).join('');

    // click 事件統一委派於 bindEvents() 的 #newsList
  }

  function openNewsModal(item) {
    state.newsModalOpen = true;
    const badge = $('nmSource');
    badge.textContent = item.source || '即時新聞';
    badge.className = 'news-src-badge ' + (item.source === '公視' ? 'pts' : item.source === '科技新報' ? 'tech' : '');
    $('nmTime').textContent = item.pubDate ? formatRelativeTime(item.pubDate) : '';
    $('nmTitle').textContent = item.title || '';
    $('nmSummary').textContent = item.summary || '（此則新聞未提供文字摘要，可點擊下方按鈕在 Safari 開啟原文閱讀。）';
    const linkEl = $('nmLink');
    if (item.link) {
      linkEl.href = item.link;
      linkEl.classList.remove('hidden');
    } else {
      linkEl.classList.add('hidden');
    }
    $('newsModal').classList.remove('hidden');
  }

  function closeNewsModal() {
    state.newsModalOpen = false;
    $('newsModal').classList.add('hidden');
  }

  function tickNewsRotate(dtMs) {
    if (state.newsCategory === 'bus') return; // 公車頁籤不自動輪播
    if (state.newsPaused || state.newsModalOpen || state.nightActive) return;
    state.newsRotateElapsed += dtMs;
    setBar($('newsRotateBar'), state.newsRotateElapsed / NEWS_ROTATE_MS);

    if (state.newsRotateElapsed >= NEWS_ROTATE_MS) {
      state.newsRotateElapsed = 0;
      const idx = NEWS_ROTATE_TABS.indexOf(state.newsCategory);
      state.newsCategory = NEWS_ROTATE_TABS[(idx + 1) % NEWS_ROTATE_TABS.length];
      renderNewsList();
    }
  }

  // ==================== MONTHLY CALENDAR & 7-DAY FAMILY SCHEDULE ====================
  const HIGHLIGHT_PRIORITY = { red: 6, orange: 5, yellow: 4, blue: 3, purple: 2, green: 1 };

  function pickHigherHighlightColor(a, b) {
    const ca = a || 'red';
    const cb = b || 'red';
    return (HIGHLIGHT_PRIORITY[cb] || 0) > (HIGHLIGHT_PRIORITY[ca] || 0) ? cb : ca;
  }

  function formatReminderShort(min, isAllDay) {
    const m = Number(min);
    if (!Number.isFinite(m) || m < 0) return '';
    if (isAllDay) {
      if (m === 240) return '前晚20:00';
      if (m === 900) return '前日09:00';
      if (m === 1680) return '前2晚';
      return '已設提醒';
    }
    if (m === 0) return '準時提醒';
    if (m === 1440) return '1天前';
    if (m % 1440 === 0) return `${m / 1440}天前`;
    if (m >= 60 && m % 60 === 0) return `${m / 60}時前`;
    return `${m}分前`;
  }

  function syncEventReminderOptions(isAllDay) {
    const sel = $('selectEventReminder');
    const timeRow = $('eventTimeRow');
    if (timeRow) timeRow.classList.toggle('hidden', !!isAllDay);
    if (!sel) return;
    if (isAllDay) {
      sel.innerHTML = [
        '<option value="240">前一天晚上 20:00（預設）</option>',
        '<option value="900">前一天早上 09:00</option>',
        '<option value="1680">2 天前晚上 20:00</option>',
        '<option value="none">不提醒</option>'
      ].join('');
      sel.value = '240';
    } else {
      sel.innerHTML = [
        '<option value="30">開始前 30 分鐘（預設）</option>',
        '<option value="10">開始前 10 分鐘</option>',
        '<option value="60">開始前 1 小時</option>',
        '<option value="1440">1 天前</option>',
        '<option value="1440,30">1 天前 ＋ 30 分鐘前</option>',
        '<option value="none">不提醒</option>'
      ].join('');
      sel.value = '30';
    }
  }

  function setAddEventStatus(msg, showGasBtn = false) {
    const el = $('addEventStatus');
    const btn = $('btnAddEventGoGas');
    if (el) {
      el.textContent = msg || '';
      el.classList.toggle('hidden', !msg);
    }
    if (btn) btn.classList.toggle('hidden', !showGasBtn);
  }

  function syncEventColorSwatches() {
    const hl = $('inputEventHighlight') ? $('inputEventHighlight').checked : true;
    const picker = $('eventColorPicker');
    if (picker) {
      picker.classList.toggle('hidden', !hl);
      picker.querySelectorAll('[data-ev-color]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.evColor === state.selectedEventColor);
      });
    }
  }

  function openAddEventModal() {
    const modal = $('addEventModal');
    if (!modal) return;
    const now = new Date();
    const defaultDate = state.selectedDateKey || toDateKey(now);
    const startHr = Math.min(22, now.getHours() + 1);
    const endHr = Math.min(23, startHr + 1);

    if ($('inputEventTitle')) $('inputEventTitle').value = '';
    if ($('inputEventDate')) $('inputEventDate').value = defaultDate;
    if ($('inputEventAllDay')) $('inputEventAllDay').checked = false;
    if ($('inputEventStart')) $('inputEventStart').value = `${pad2(startHr)}:00`;
    if ($('inputEventEnd')) $('inputEventEnd').value = `${pad2(endHr)}:00`;
    if ($('inputEventHighlight')) $('inputEventHighlight').checked = true;
    if ($('inputEventNotes')) $('inputEventNotes').value = '';
    state.selectedEventColor = 'red';
    syncEventReminderOptions(false);
    syncEventColorSwatches();

    if ($('btnSubmitEvent')) {
      $('btnSubmitEvent').disabled = false;
      $('btnSubmitEvent').textContent = '✓ 新增並同步提醒';
    }
    if (!config.gasUrl) {
      setAddEventStatus('尚未連結 GAS 後端，請先設定 v2.9 GAS 網址與 Token 才能新增並同步手機提醒。', true);
    } else {
      setAddEventStatus('', false);
    }
    modal.classList.remove('hidden');
  }

  function closeAddEventModal() {
    const modal = $('addEventModal');
    if (modal) modal.classList.add('hidden');
  }

  async function submitAddEvent(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (!config.gasUrl) {
      setAddEventStatus('請先至「⚙️ 設定 → GAS 連線」填入 v2.9 GAS 網址與 Token。', true);
      return;
    }

    const title = $('inputEventTitle') ? $('inputEventTitle').value.trim() : '';
    const dateStr = $('inputEventDate') ? $('inputEventDate').value.trim() : '';
    const allDay = $('inputEventAllDay') ? $('inputEventAllDay').checked : false;
    const startTime = $('inputEventStart') ? $('inputEventStart').value.trim() : '09:00';
    const endTime = $('inputEventEnd') ? $('inputEventEnd').value.trim() : '10:00';
    const reminders = $('selectEventReminder') ? $('selectEventReminder').value : (allDay ? '240' : '30');
    const highlight = $('inputEventHighlight') ? $('inputEventHighlight').checked : true;
    const notes = $('inputEventNotes') ? $('inputEventNotes').value.trim() : '';

    if (!title) {
      setAddEventStatus('請輸入行程標題。', false);
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      setAddEventStatus('請選擇正確日期。', false);
      return;
    }

    const submitBtn = $('btnSubmitEvent');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '同步中…';
    }
    setAddEventStatus('正在寫入「家庭」日曆並設定手機提醒…', false);

    try {
      const params = new URLSearchParams({
        action: 'addEvent',
        token: config.gasToken || '',
        title,
        date: dateStr,
        allDay: allDay ? '1' : '0',
        startTime,
        endTime,
        reminders,
        highlight: highlight ? '1' : '0',
        color: highlight ? (state.selectedEventColor || 'red') : '',
        notes
      });
      const res = await fetch(`${config.gasUrl}?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error);

      if (data.ok && !data.event && (Array.isArray(data.calendar) || data.news)) {
        setAddEventStatus('你的 GAS 還是舊版，請貼上最新 v2.9 Code.gs 並部署「新版本」後再新增行程。', true);
        return;
      }

      if (Array.isArray(data.calendar)) {
        state.familyEvents = data.calendar;
      } else if (data.event) {
        state.familyEvents = state.familyEvents.concat([data.event]);
      }

      // 切換月曆檢視到剛新增行程的月份
      const parts = dateStr.split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      if (!isNaN(y) && !isNaN(m)) {
        state.calViewYear = y;
        state.calViewMonth = m;
      }
      renderCalendar();
      renderUpcomingEvents();
      if (state.newsCategory !== 'schedule') {
        state.newsCategory = 'schedule';
        state.newsRotateElapsed = 0;
        setBar($('newsRotateBar'), 0);
        renderNewsList();
      }
      closeAddEventModal();
      showResizeToast('✅ 已新增行程並同步手機提醒', 2400);
    } catch (err) {
      setAddEventStatus(`新增失敗：${String(err && err.message ? err.message : err)}`, false);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '✓ 新增並同步提醒';
      }
    }
  }

  function resetDeleteConfirmBtn() {
    clearTimeout(state.deleteConfirmTimer);
    state.deleteConfirmTimer = null;
    state.deleteConfirming = false;
    const delBtn = $('btnDeleteEvent');
    if (delBtn) {
      delBtn.classList.remove('confirming');
      delBtn.textContent = '🗑 刪除行程';
      delBtn.disabled = false;
    }
  }

  function openEventDetailModal(ev) {
    if (!ev || ev.type !== 'family') return;
    state.activeEventDetail = ev;
    resetDeleteConfirmBtn();

    if ($('edTitle')) $('edTitle').textContent = (ev.highlight ? '★ ' : '') + (ev.title || '');
    const timeRange = ev.allDay ? '全天' : `${ev.timeText || ''}${ev.endTimeText ? ' – ' + ev.endTimeText : ''}`;
    if ($('edWhen')) $('edWhen').textContent = `${ev.dateKey || ''} · ${timeRange}`;

    const remEl = $('edReminders');
    if (remEl) {
      if (Array.isArray(ev.reminders) && ev.reminders.length) {
        const labels = ev.reminders.map((m) => formatReminderShort(m, ev.allDay)).filter(Boolean);
        remEl.textContent = `🔔 手機提醒：${labels.join('、')}（由 Google 日曆同步推播）`;
        remEl.classList.remove('hidden');
      } else {
        remEl.classList.add('hidden');
      }
    }

    const descEl = $('edDesc');
    if (descEl) {
      if (ev.description) {
        descEl.textContent = ev.description;
        descEl.classList.remove('hidden');
      } else {
        descEl.classList.add('hidden');
      }
    }

    const statusEl = $('edStatus');
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.classList.add('hidden');
    }

    const delBtn = $('btnDeleteEvent');
    if (delBtn) {
      delBtn.classList.toggle('hidden', !(ev.id && config.gasUrl));
    }

    const modal = $('eventDetailModal');
    if (modal) modal.classList.remove('hidden');
  }

  function closeEventDetailModal() {
    resetDeleteConfirmBtn();
    state.activeEventDetail = null;
    const modal = $('eventDetailModal');
    if (modal) modal.classList.add('hidden');
  }

  async function deleteSelectedEvent() {
    const ev = state.activeEventDetail;
    const delBtn = $('btnDeleteEvent');
    const statusEl = $('edStatus');
    if (!ev || !ev.id || !config.gasUrl) return;

    if (!state.deleteConfirming) {
      state.deleteConfirming = true;
      if (delBtn) {
        delBtn.classList.add('confirming');
        delBtn.textContent = '確定刪除？再點一次';
      }
      clearTimeout(state.deleteConfirmTimer);
      state.deleteConfirmTimer = setTimeout(resetDeleteConfirmBtn, 4000);
      return;
    }

    clearTimeout(state.deleteConfirmTimer);
    if (delBtn) {
      delBtn.disabled = true;
      delBtn.textContent = '刪除中…';
    }
    try {
      const params = new URLSearchParams({
        action: 'deleteEvent',
        token: config.gasToken || '',
        eventId: ev.id
      });
      const res = await fetch(`${config.gasUrl}?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      if (data.ok && !data.deletedId && (Array.isArray(data.calendar) || data.news)) {
        throw new Error('請先更新部署 GAS 至 v2.9');
      }
      if (Array.isArray(data.calendar)) {
        state.familyEvents = data.calendar;
      } else {
        state.familyEvents = state.familyEvents.filter((it) => it.id !== ev.id);
      }
      renderCalendar();
      renderUpcomingEvents();
      closeEventDetailModal();
      showResizeToast('已刪除家庭行程', 1800);
    } catch (err) {
      resetDeleteConfirmBtn();
      if (statusEl) {
        statusEl.textContent = `刪除失敗：${String(err && err.message ? err.message : err)}`;
        statusEl.classList.remove('hidden');
      }
    }
  }

  function renderCalendar() {
    const year = state.calViewYear;
    const month = state.calViewMonth;
    $('calMonthTitle').textContent = `${year}年 ${month + 1}月`;

    const firstDay = new Date(year, month, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthLastDate = new Date(year, month, 0).getDate();
    const todayKey = toDateKey(new Date());

    // Index family events & highlighted colors by date key
    const familyEventDays = new Set();
    const highlightedDays = new Map();
    for (const ev of state.familyEvents) {
      if (!ev.dateKey) continue;
      familyEventDays.add(ev.dateKey);
      if (ev.highlight) {
        const prev = highlightedDays.get(ev.dateKey);
        highlightedDays.set(ev.dateKey, prev ? pickHigherHighlightColor(prev, ev.color) : (ev.color || 'red'));
      }
    }

    const totalCells = startWeekday + daysInMonth <= 35 ? 35 : 42;
    let html = '';

    for (let i = 0; i < totalCells; i++) {
      let cellDate;
      let otherMonth = false;
      if (i < startWeekday) {
        cellDate = new Date(year, month - 1, prevMonthLastDate - startWeekday + i + 1);
        otherMonth = true;
      } else if (i >= startWeekday + daysInMonth) {
        cellDate = new Date(year, month + 1, i - startWeekday - daysInMonth + 1);
        otherMonth = true;
      } else {
        cellDate = new Date(year, month, i - startWeekday + 1);
      }

      const key = toDateKey(cellDate);
      const dow = cellDate.getDay();
      const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[key];
      const lunarLabel = window.getLunarCellLabel ? window.getLunarCellLabel(cellDate) : '';
      const subText = hol ? hol.short : lunarLabel;
      const hasFamily = familyEventDays.has(key);
      const hlColor = highlightedDays.get(key);

      const classes = ['cal-cell'];
      if (otherMonth) classes.push('other-month');
      if (dow === 0) classes.push('sunday', 'weekend');
      if (dow === 6) classes.push('weekend');
      if (hol) classes.push('is-holiday');
      if (key === todayKey) classes.push('today');
      if (key === state.selectedDateKey) classes.push('selected');
      if (hlColor) classes.push('has-highlight', `hl-${hlColor}`);

      html += `
        <button class="${classes.join(' ')}" data-date="${key}" type="button">
          ${hasFamily ? '<span class="cal-event-dot"></span>' : ''}
          <span class="cal-day-num">${cellDate.getDate()}</span>
          <span class="cal-day-sub">${escapeHtml(subText)}</span>
        </button>
      `;
    }

    $('calGrid').innerHTML = html;
    renderWeekStrip();
    syncCalendarCardMetrics();
    // click 事件統一委派於 bindEvents() 的 #calGrid
    if (state.nightActive) renderNightStandbyInfo();
  }

  function renderUpcomingEvents() {
    const list = $('eventsList');
    const heading = $('eventsHeading');
    const resetBtn = $('btnResetDayFilter');

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const combined = [];

    if (state.selectedDateKey) {
      const selDate = new Date(state.selectedDateKey + 'T12:00:00+08:00');
      heading.textContent = `${selDate.getMonth() + 1}月${selDate.getDate()}日（${WEEKDAYS_ZH[selDate.getDay()]}）行程`;
      resetBtn.classList.remove('hidden');

      const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[state.selectedDateKey];
      if (hol) {
        combined.push({ type: 'holiday', when: '全天', title: `${hol.name}（台灣國定假日）`, sortKey: state.selectedDateKey + 'T00:00' });
      }
      for (const ev of state.familyEvents) {
        if (ev.dateKey === state.selectedDateKey) {
          combined.push({
            type: 'family',
            id: ev.id || '',
            dateKey: ev.dateKey,
            allDay: !!ev.allDay,
            timeText: ev.timeText || '',
            endTimeText: ev.endTimeText || '',
            when: ev.allDay ? '全天' : ev.timeText || '',
            title: ev.title,
            highlight: !!ev.highlight,
            color: ev.color || (ev.highlight ? 'red' : ''),
            reminders: Array.isArray(ev.reminders) ? ev.reminders : [],
            description: ev.description || '',
            sortKey: ev.startIso || state.selectedDateKey
          });
        }
      }
    } else {
      heading.textContent = '未來 7 天家庭行程';
      resetBtn.classList.add('hidden');

      for (let offset = 0; offset < 7; offset++) {
        const d = new Date(todayStart.getTime() + offset * 86400000);
        const key = toDateKey(d);
        const dayPrefix = offset === 0 ? '今天' : offset === 1 ? '明天' : `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS_ZH[d.getDay()]})`;

        const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[key];
        if (hol) {
          combined.push({
            type: 'holiday',
            when: dayPrefix,
            title: hol.name,
            sortKey: `${key}T00:00`
          });
        }
        for (const ev of state.familyEvents) {
          if (ev.dateKey === key) {
            combined.push({
              type: 'family',
              id: ev.id || '',
              dateKey: ev.dateKey,
              allDay: !!ev.allDay,
              timeText: ev.timeText || '',
              endTimeText: ev.endTimeText || '',
              when: ev.allDay ? dayPrefix : `${dayPrefix} ${ev.timeText || ''}`.trim(),
              title: ev.title,
              highlight: !!ev.highlight,
              color: ev.color || (ev.highlight ? 'red' : ''),
              reminders: Array.isArray(ev.reminders) ? ev.reminders : [],
              description: ev.description || '',
              sortKey: ev.startIso || `${key}T09:00`
            });
          }
        }
      }
    }

    combined.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    state.renderedEvents = combined.slice(0, 8);

    if (!combined.length) {
      const hint = !config.gasUrl
        ? '未來 7 天無國定假日 · 點右上「＋ 新增行程」或 ⚙️ 連結日曆'
        : '這段期間目前沒有安排家庭行程';
      list.innerHTML = `<li class="event-empty">${hint}</li>`;
      if (state.nightActive) renderNightStandbyInfo();
      return;
    }

    const rows = state.renderedEvents.map((item, idx) => {
      if (item.type === 'holiday') {
        return `
          <li class="event-item">
            <span class="dot holiday"></span>
            <span class="event-when">${escapeHtml(item.when)}</span>
            <span class="event-title">${escapeHtml(item.title)}</span>
          </li>
        `;
      }
      const cls = ['event-item', 'is-family'];
      if (item.highlight) cls.push('is-highlighted', `hl-${item.color || 'red'}`);
      const remLabel = item.reminders && item.reminders.length
        ? formatReminderShort(item.reminders[item.reminders.length - 1], item.allDay)
        : '';
      return `
        <li class="${cls.join(' ')}" data-ev-idx="${idx}">
          <span class="dot family"></span>
          <span class="event-when">${escapeHtml(item.when)}</span>
          <span class="event-title">${item.highlight ? '★ ' : ''}${escapeHtml(item.title)}</span>
          ${remLabel ? `<span class="event-rem-badge">🔔 ${escapeHtml(remLabel)}</span>` : ''}
        </li>
      `;
    });
    if (!config.gasUrl && !state.selectedDateKey) {
      rows.push(`<li class="event-empty" style="padding:4px 6px;font-size:11px;">尚未連結「家庭」Google Calendar · 點左上角 ⚙️ 設定</li>`);
    }
    list.innerHTML = rows.join('');
    // click 事件統一委派於 bindEvents() 的 #eventsList
    if (state.nightActive) renderNightStandbyInfo();
  }

  // ==================== GAS PRIVATE BACKEND SYNC ====================
  function getConfiguredAlbumUrlsParam(rawText) {
    return String(rawText || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('http'))
      .join('\n');
  }

  async function syncFromGas() {
    if (!config.gasUrl) {
      state.gasConnected = false;
      await fetchNewsFallback();
      return;
    }

    try {
      const params = new URLSearchParams({
        action: 'all',
        token: config.gasToken || ''
      });
      const albumUrlsParam = getConfiguredAlbumUrlsParam(config.photoAlbumsText);
      if (albumUrlsParam) {
        params.set('albumUrls', albumUrlsParam);
      }

      const res = await fetchWithTimeout(`${config.gasUrl}?${params.toString()}`, 20000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error);

      state.gasConnected = true;

      // 1. Family Calendar Events
      if (Array.isArray(data.calendar)) {
        state.familyEvents = data.calendar;
        renderCalendar();
        renderUpcomingEvents();
      }

      // 2. Live News
      if (data.news && (data.news.taiwan?.length || data.news.intl?.length)) {
        state.newsItems.taiwan = data.news.taiwan || [];
        state.newsItems.intl = data.news.intl || [];
        renderNewsList();
      } else {
        await fetchNewsFallback();
      }

      // 3. Family Photo Album（除了初回／換相簿外，超過 45 分鐘也自動靜默更新簽章網址，避免 24 小時運行後網址過期卡住）
      if (Array.isArray(data.photos)) {
        const albumsChanged = albumUrlsParam !== state.lastAlbumsSignature;
        const videoPlaying = !!(
          state.photoActiveVideo &&
          !state.photoActiveVideo.paused &&
          !state.photoActiveVideo.ended
        );
        const urlsStale = state.photosFetchedAt > 0 && (Date.now() - state.photosFetchedAt > 45 * 60 * 1000);
        const shouldReplace = state.photos.length === 0 || albumsChanged;
        const shouldSilentRefresh =
          !shouldReplace &&
          urlsStale &&
          !state.photoPaused &&
          !state.photoFavMode &&
          !videoPlaying &&
          data.photos.length > 0 &&
          (!state.photoMeta || (state.photoMeta.batchNum || 1) === 1);

        if (shouldReplace) {
          const prevCount = state.photos.length;
          if (!videoPlaying || prevCount === 0 || albumsChanged) {
            state.photos = data.photos;
            state.photosFetchedAt = Date.now();
            state.photoErrorCount = 0;
            state.photoMeta = data.photoMeta || null;
            if (albumsChanged) state.photoFavMode = false;
            if (!state.photoFavMode) {
              rebuildPhotoQueue();
              if (state.mediaMode === 'photos' || state.photoFullscreen) {
                showCurrentPhoto(prevCount === 0 || albumsChanged);
              } else {
                const len = state.photos.length;
                if (!len) {
                  $('photoCounter').textContent = '0 / 0';
                } else if (state.photoMeta && state.photoMeta.hasMore) {
                  $('photoCounter').textContent = `第${state.photoMeta.batchNum || 1}批 · 1/${len}`;
                } else {
                  $('photoCounter').textContent = `1 / ${len}`;
                }
                const btnBatch = $('btnPhotoNextBatch');
                if (btnBatch) {
                  btnBatch.classList.toggle('hidden', !(state.photoMeta && state.photoMeta.hasMore && config.gasUrl));
                }
              }
            }
          }
        } else if (shouldSilentRefresh) {
          // 原地更新既有項目簽章網址，保留目前播放順序與位置不中斷
          const freshById = new Map();
          const freshByIdx = new Map();
          data.photos.forEach((it) => {
            if (it && it.id) freshById.set(it.id, it);
            if (it && it.indexInAlbum) freshByIdx.set(it.indexInAlbum, it);
          });
          let matched = 0;
          state.photos = state.photos.map((old) => {
            const fresh = (old && old.id && freshById.get(old.id)) || (old && old.indexInAlbum && freshByIdx.get(old.indexInAlbum));
            if (fresh) {
              matched++;
              return { ...old, url: fresh.url, videoUrls: fresh.videoUrls || old.videoUrls };
            }
            return old;
          });
          if (matched === 0) {
            state.photos = data.photos;
            state.photoMeta = data.photoMeta || null;
            rebuildPhotoQueue();
          }
          state.photosFetchedAt = Date.now();
          state.photoErrorCount = 0;
        }
        state.lastAlbumsSignature = albumUrlsParam;
      }
    } catch (e) {
      console.warn('GAS 同步失敗，切換至備援新聞來源：', e);
      state.gasConnected = false;
      await fetchNewsFallback();
    }
  }

  // ==================== REAL-TIME BUS (GREATER TAIPEI VIA GAS) ====================
  function getBusRouteColorClass(routeName) {
    const rn = String(routeName || '').trim();
    if (/^綠/.test(rn)) return 'bus-c-green';
    if (/^藍/.test(rn)) return 'bus-c-blue';
    if (/^橘/.test(rn)) return 'bus-c-orange';
    if (/^紅/.test(rn)) return 'bus-c-red';
    if (/^棕/.test(rn)) return 'bus-c-brown';
    if (/^F/i.test(rn)) return 'bus-c-teal';
    return '';
  }

  function updateBusUpdatedLabel() {
    const el = $('busUpdatedLabel');
    if (!el) return;
    if (state.busLoading) {
      el.textContent = '更新中';
      return;
    }
    if (!state.busUpdatedAt) {
      el.textContent = '--';
      return;
    }
    const diffSec = Math.max(0, Math.floor((Date.now() - state.busUpdatedAt) / 1000));
    if (diffSec < 10) el.textContent = '剛剛';
    else if (diffSec < 60) el.textContent = `${diffSec}秒前`;
    else el.textContent = `${Math.floor(diffSec / 60)}分前`;
  }

  function renderBusWidget() {
    const modeNearby = $('btnBusModeNearby');
    const modeWatch = $('btnBusModeWatch');
    const stopBar = $('busStopBar');
    const listEl = $('busList');
    if (!listEl) return;

    const hasWatches = config.busWatches.length > 0;
    if (modeWatch) modeWatch.classList.toggle('hidden', !hasWatches);
    if (!hasWatches && config.busMode === 'watch') config.busMode = 'nearby';
    const isWatch = config.busMode === 'watch' && hasWatches;
    if (modeNearby) modeNearby.classList.toggle('active', !isWatch);
    if (modeWatch) modeWatch.classList.toggle('active', isWatch);

    // Stop selector / watch filter bar
    if (stopBar) {
      if (isWatch && config.busWatches.length > 1) {
        stopBar.classList.remove('hidden');
        const pills = [
          `<button class="bus-stop-chip ${state.busActiveWatchFilter === 'all' ? 'active' : ''}" type="button" data-bw-filter="all">全部 (${config.busWatches.length})</button>`
        ].concat(
          config.busWatches.map((w) => {
            const label = w.type === 'route'
              ? `${w.routeName}·${w.stopName.replace(/\[.*?\]/g, '')}`
              : w.stopName.replace(/\[向(.)\]/, '($1)');
            return `<button class="bus-stop-chip ${state.busActiveWatchFilter === w.id ? 'active' : ''}" type="button" data-bw-filter="${escapeHtml(w.id)}">${escapeHtml(label)}</button>`;
          })
        );
        stopBar.innerHTML = pills.join('');
        // click 事件統一委派於 bindEvents() 的 #busStopBar
      } else if (!isWatch && !config.busNearbyFilter.trim() && state.busNearbyStops.length > 0) {
        stopBar.classList.remove('hidden');
        stopBar.innerHTML = state.busNearbyStops.slice(0, 6).map((s) => {
          const active = s.stopId === state.busActiveStopId;
          const distTxt = Number.isFinite(s.distance) ? ` ${s.distance}m` : '';
          return `<button class="bus-stop-chip ${active ? 'active' : ''}" type="button" data-bus-sid="${escapeHtml(s.stopId)}">${escapeHtml(s.stopName)}${distTxt}</button>`;
        }).join('');
        // click 事件統一委派於 bindEvents() 的 #busStopBar
      } else {
        stopBar.classList.add('hidden');
        stopBar.innerHTML = '';
      }
    }

    if (!config.gasUrl) {
      listEl.innerHTML = `
        <li class="bus-empty">
          <span>尚未連結 GAS API（免金鑰讀取雙北即時公車）</span>
          <button id="btnBusSetupGas" class="mini-pill active" type="button">前往設定連線</button>
        </li>`;
      // click 事件統一委派於 bindEvents() 的 #busList
      return;
    }

    if (state.busError) {
      listEl.innerHTML = `<li class="bus-empty"><span>${escapeHtml(state.busError)}</span></li>`;
      return;
    }

    if (!state.busUpdatedAt && state.busLoading) {
      listEl.innerHTML = `<li class="bus-empty"><span>正在查詢雙北公車即時動態…</span></li>`;
      return;
    }

    let visible = state.busItems;
    if (isWatch && state.busActiveWatchFilter !== 'all') {
      visible = state.busItems.filter((it) => it.watchId === state.busActiveWatchFilter);
    }

    if (!visible.length) {
      const hint = isWatch
        ? '目前關注清單暫無班次資料，可點 🔍 調整關注項目'
        : (config.busNearbyFilter.trim()
            ? `附近 400 公尺內找不到「${escapeHtml(config.busNearbyFilter)}」`
            : '附近站牌暫無即時班次，可點 🔍 指定站牌或公車');
      listEl.innerHTML = `<li class="bus-empty"><span>${hint}</span></li>`;
      return;
    }

    listEl.innerHTML = visible.map((it) => {
      const colorCls = getBusRouteColorClass(it.routeName);
      const etaCls =
        it.statusLevel === 'soon' ? 'eta-soon'
        : it.statusLevel === 'near' ? 'eta-near'
        : it.statusLevel === 'normal' ? 'eta-normal'
        : it.statusLevel === 'sched' ? 'eta-sched'
        : 'eta-none';
      const accIcon = it.lowFloor ? ' ♿' : '';
      const destText = `${it.dest || '行經班次'}${accIcon}`;
      const subText = (isWatch || config.busNearbyFilter.trim()) ? (it.stopName || '') : '';
      return `
        <li class="bus-row">
          <span class="bus-route-badge ${colorCls}">${escapeHtml(it.routeName)}</span>
          <div class="bus-info">
            <span class="bus-dest">${escapeHtml(destText)}</span>
            ${subText ? `<span class="bus-stop-sub">${escapeHtml(subText)}</span>` : ''}
          </div>
          <span class="bus-eta ${etaCls}">${escapeHtml(it.statusText || '尚未發車')}</span>
        </li>`;
    }).join('');
  }

  async function refreshBusRealtime(silent = false) {
    if (!config.gasUrl) {
      state.busError = '';
      renderBusWidget();
      return;
    }
    if (state.busLoading) return;
    state.busLoading = true;
    const btnRef = $('btnBusRefresh');
    if (btnRef) btnRef.classList.add('spinning');
    if (!silent) updateBusUpdatedLabel();

    try {
      const isWatch = config.busMode === 'watch' && config.busWatches.length > 0;
      const params = new URLSearchParams({
        action: 'bus',
        token: config.gasToken || '',
        mode: isWatch ? 'watch' : 'nearby',
        lat: String(state.loc1.lat || 25.0080),
        lon: String(state.loc1.lon || 121.5150),
        range: '400'
      });
      if (isWatch) {
        params.set('watches', JSON.stringify(config.busWatches));
      } else {
        if (config.busNearbyFilter.trim()) {
          params.set('routeFilter', config.busNearbyFilter.trim());
        } else if (state.busActiveStopId) {
          params.set('activeStopId', state.busActiveStopId);
        }
      }

      const res = await fetch(`${config.gasUrl}?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      if (!Array.isArray(data.items)) {
        state.busError = '請先更新部署 GAS 至 v2.7 即可啟用雙北公車即時動態';
        return;
      }

      state.busItems = data.items;
      if (Array.isArray(data.nearbyStops) && !isWatch) {
        state.busNearbyStops = data.nearbyStops;
      }
      if (!isWatch && data.activeStopId) {
        state.busActiveStopId = data.activeStopId;
      }
      state.busUpdatedAt = Date.now();
      state.busError = '';
    } catch (e) {
      console.warn('公車動態更新失敗：', e);
      if (!state.busItems.length) {
        state.busError = `公車資料暫時無法讀取（${String(e.message || e).slice(0, 36)}）`;
      }
    } finally {
      state.busLoading = false;
      if (btnRef) btnRef.classList.remove('spinning');
      renderBusWidget();
      updateBusUpdatedLabel();
    }
  }

  async function refreshAllData() {
    if (state.refreshingAll) return;
    state.refreshingAll = true;
    const dot = $('syncDot');
    const txt = $('syncText');
    dot.className = 'sync-dot syncing';
    txt.dataset.busy = '1';
    txt.textContent = '更新資料中…';

    try {
      await detectGpsLocation();
      await Promise.allSettled([refreshWeather(), syncFromGas(), refreshBusRealtime(true), refreshStocksRealtime(true)]);
    } finally {
      state.refreshingAll = false;
      state.nextRefreshAt = Date.now() + REFRESH_INTERVAL_MS;
      delete txt.dataset.busy;
      dot.className = state.gasConnected || !config.gasUrl ? 'sync-dot' : 'sync-dot warn';
      updateSyncCountdownText();
    }
  }

  // ==================== NIGHT STANDBY MODE ====================
  function parseHHMM(str) {
    const [h, m] = (str || '00:00').split(':').map((v) => parseInt(v, 10) || 0);
    return h * 60 + m;
  }

  function isWithinNightWindow(now) {
    const cur = now.getHours() * 60 + now.getMinutes();
    const start = parseHHMM(config.nightStart);
    const end = parseHHMM(config.nightEnd);
    if (start === end) return false;
    if (start > end) {
      return cur >= start || cur < end;
    }
    return cur >= start && cur < end;
  }

  function renderNightStandbyInfo() {
    if (!state.nightActive) return;
    const overlay = $('nightOverlay');
    if (!overlay) return;

    const now = new Date();
    const todayKey = toDateKey(now);

    // 1. Holiday pill under night clock
    const nightHolBadge = $('nightHolidayBadge');
    const todayHol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[todayKey];
    if (nightHolBadge) {
      if (todayHol) {
        nightHolBadge.textContent = todayHol.name;
        nightHolBadge.classList.remove('hidden');
      } else {
        nightHolBadge.classList.add('hidden');
      }
    }

    // 2. Dual-location weather & 3-day forecast
    const w0 = state.weatherData[0];
    const w1 = state.weatherData[1];
    $('nwLoc0').textContent = `📍 ${state.loc1.name}`;
    $('nwLoc1Pill').textContent = `📌 ${config.loc2.name} ${w1 ? Math.round(w1.currentTemp) + '°' : '--°'}`;

    if (w0) {
      $('nwIcon').textContent = w0.icon;
      $('nwTemp').textContent = `${Math.round(w0.currentTemp)}°`;
      $('nwCond').textContent = w0.condText;
      $('nwFeels').textContent = `體感 ${Math.round(w0.feelsLike)}°`;
      $('nwRain').textContent = `${w0.rainNow}%`;
      $('nwAqi').textContent = w0.aqi == null ? '--' : `${w0.aqi}`;
      $('nightForecast').innerHTML = w0.daily.map((d) => `
        <div class="night-fc-item">
          <div class="night-fc-day">${escapeHtml(d.label)}</div>
          <div class="night-fc-icon">${d.icon}</div>
          <div class="night-fc-rain">💧 ${d.rain}%</div>
          <div class="night-fc-temps"><span class="low">${d.min}°</span> / ${d.max}°</div>
        </div>
      `).join('');
    } else {
      $('nwIcon').textContent = '⛅';
      $('nwTemp').textContent = '--°';
      $('nwCond').textContent = '等待天氣更新';
      $('nwFeels').textContent = '體感 --°';
      $('nwRain').textContent = '--%';
      $('nwAqi').textContent = '--';
      $('nightForecast').innerHTML = ['今天', '明天', '後天'].map((label) => `
        <div class="night-fc-item">
          <div class="night-fc-day">${label}</div>
          <div class="night-fc-icon">⛅</div>
          <div class="night-fc-rain">--%</div>
          <div class="night-fc-temps">--° / --°</div>
        </div>
      `).join('');
    }

    // 3. Mini monthly calendar (always current month)
    const year = now.getFullYear();
    const month = now.getMonth();
    $('ncMonthTitle').textContent = `${year}年 ${month + 1}月`;

    const firstDay = new Date(year, month, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthLastDate = new Date(year, month, 0).getDate();
    const familyEventDays = new Set();
    const highlightedDays = new Set();
    for (const ev of state.familyEvents) {
      if (ev.dateKey) {
        familyEventDays.add(ev.dateKey);
        if (ev.highlight) highlightedDays.add(ev.dateKey);
      }
    }

    const totalCells = startWeekday + daysInMonth <= 35 ? 35 : 42;
    let calHtml = '';
    for (let i = 0; i < totalCells; i++) {
      let cellDate;
      let otherMonth = false;
      if (i < startWeekday) {
        cellDate = new Date(year, month - 1, prevMonthLastDate - startWeekday + i + 1);
        otherMonth = true;
      } else if (i >= startWeekday + daysInMonth) {
        cellDate = new Date(year, month + 1, i - startWeekday - daysInMonth + 1);
        otherMonth = true;
      } else {
        cellDate = new Date(year, month, i - startWeekday + 1);
      }
      const key = toDateKey(cellDate);
      const dow = cellDate.getDay();
      const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[key];
      const hasFamily = familyEventDays.has(key);
      const classes = ['night-cal-cell'];
      if (otherMonth) classes.push('other-month');
      if (dow === 0) classes.push('sunday');
      if (hol) classes.push('is-holiday');
      if (key === todayKey) classes.push('today');
      if (highlightedDays.has(key)) classes.push('has-highlight');
      calHtml += `<div class="${classes.join(' ')}">${cellDate.getDate()}${hasFamily ? '<span class="night-cal-dot"></span>' : ''}</div>`;
    }
    $('nightCalGrid').innerHTML = calHtml;

    // 4. Upcoming 7-day family schedule (up to 5 items)
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const upcoming = [];
    for (let offset = 0; offset < 7; offset++) {
      const d = new Date(todayStart.getTime() + offset * 86400000);
      const key = toDateKey(d);
      const dayPrefix = offset === 0 ? '今天' : offset === 1 ? '明天' : `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS_ZH[d.getDay()]})`;
      const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[key];
      if (hol) {
        upcoming.push({ type: 'holiday', when: dayPrefix, title: hol.name, sortKey: `${key}T00:00` });
      }
      for (const ev of state.familyEvents) {
        if (ev.dateKey === key) {
          upcoming.push({
            type: 'family',
            when: ev.allDay ? dayPrefix : `${dayPrefix} ${ev.timeText || ''}`.trim(),
            title: ev.title,
            highlight: !!ev.highlight,
            hasReminder: Array.isArray(ev.reminders) && ev.reminders.length > 0,
            sortKey: ev.startIso || `${key}T09:00`
          });
        }
      }
    }
    upcoming.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

    const evList = $('nightEventsList');
    if (!upcoming.length) {
      evList.innerHTML = `<li class="night-event-empty">未來 7 天暫無家庭行程或假日</li>`;
    } else {
      evList.innerHTML = upcoming.slice(0, 5).map((item) => `
        <li class="night-event-item ${item.highlight ? 'is-highlighted' : ''}">
          <span class="night-dot ${item.type === 'holiday' ? 'holiday' : 'family'}"></span>
          <span class="night-event-when">${escapeHtml(item.when)}</span>
          <span class="night-event-title">${item.highlight ? '★ ' : ''}${escapeHtml(item.title)}${item.hasReminder ? ' 🔔' : ''}</span>
        </li>
      `).join('');
    }
  }

  function enterNightStandby() {
    if (state.nightActive) return;
    state.nightActive = true;
    const root = document.documentElement;
    if (root) {
      if (root.dataset) root.dataset.night = '1';
      else if (typeof root.setAttribute === 'function') root.setAttribute('data-night', '1');
    }
    syncThemeColorMeta();
    syncClockWeatherBanner();
    unmountYoutubeIframe();
    stopAllAlbumVideos();
    releasePhotoPreload();
    releasePhotoLayerImages(true);
    renderNightStandbyInfo();
    $('nightHint').textContent = `夜間護眼待機中 · 將於 ${config.nightEnd} 自動恢復 · 點擊螢幕暫時喚醒`;
    $('nightOverlay').classList.remove('hidden');
  }

  function exitNightStandby() {
    if (!state.nightActive) return;
    state.nightActive = false;
    const root = document.documentElement;
    if (root) {
      if (root.dataset) delete root.dataset.night;
      else if (typeof root.removeAttribute === 'function') root.removeAttribute('data-night');
    }
    syncThemeColorMeta();
    syncClockWeatherBanner();
    $('nightOverlay').classList.add('hidden');
    if (state.mediaMode === 'youtube' && !state.photoFullscreen) {
      mountYoutubeIframe();
    } else if ((state.mediaMode === 'photos' || state.photoFullscreen) && getActivePhotoList().length) {
      showCurrentPhoto(true);
    }
    if (state.newsCategory === 'bus') refreshBusRealtime(true);
  }

  function checkNightStandbySchedule() {
    if (state.nightManualOverride) return;
    if (!config.nightEnabled) {
      if (state.nightActive) exitNightStandby();
      return;
    }
    const now = new Date();
    const inNight = isWithinNightWindow(now);
    if (inNight && Date.now() >= state.nightTempWakeUntil) {
      enterNightStandby();
    } else if (!inNight && state.nightActive) {
      state.nightTempWakeUntil = 0;
      exitNightStandby();
    }
  }

  function driftNightClock() {
    if (!state.nightActive) return;
    const dx = Math.round((Math.random() - 0.5) * 40);
    const dy = Math.round((Math.random() - 0.5) * 32);
    $('nightClockBox').style.transform = `translate(${dx}px, ${dy}px)`;
  }

  // ==================== SETTINGS & CITY SEARCH ====================
  let pendingLoc2 = { ...config.loc2 };
  let pendingChannels = [];
  let pendingBusWatches = [];
  let editingYtIdx = -1;
  let pendingThemeMode = normalizeThemeMode(config.themeMode);
  let pendingSolidPowerSave = !!config.solidPowerSave;
  let pendingGlassIntensity = normalizeGlassIntensity(config.glassIntensity);
  let pendingGlassBgPreset = normalizeGlassBgPreset(config.glassBgPreset);
  let pendingGlassBgCustomUrl = sanitizeBgUrl(config.glassBgCustomUrl);
  let pendingClockMode = config.clockMode;
  let pendingDigitalFace = config.digitalFace;
  let pendingAnalogFace = config.analogFace;
  let pendingClockScale = normalizeClockScale(config.clockScale);
  let pendingWeatherScale = normalizePanelScale(config.weatherScale, DEFAULT_CONFIG.weatherScale);
  let pendingInfoScale = normalizePanelScale(config.infoScale, DEFAULT_CONFIG.infoScale);

  function setBusPickerStatus(msg) {
    const el = $('busPickerStatus');
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  function renderBusWatchSettingsList() {
    const ul = $('busWatchSettingsList');
    if (!ul) return;
    if (!pendingBusWatches.length) {
      ul.innerHTML = `<li class="s-hint" style="padding: 8px 6px;">尚未指定站牌或公車（目前預設自動顯示「附近站牌」）。可從下方挑選最多 8 筆常搭站牌或公車號碼。</li>`;
      return;
    }
    ul.innerHTML = pendingBusWatches.map((w, idx) => {
      const title = w.type === 'route'
        ? `🚌 ${w.routeName} · ${w.stopName}`
        : `🚏 ${w.stopName}`;
      const sub = w.type === 'route'
        ? (w.destName || '指定公車路線')
        : '整站牌監控（右側可選填只看哪幾路公車）';
      const filterInput = w.type === 'stop'
        ? `<input class="bus-watch-filter" type="text" data-bw-fidx="${idx}" value="${escapeHtml(w.routeFilter || '')}" placeholder="只看公車如 214, 綠2" />`
        : '';
      return `
        <li class="bus-watch-row">
          <div class="bus-watch-main">
            <span class="bus-watch-title">${escapeHtml(title)}</span>
            <span class="bus-watch-sub">${escapeHtml(sub)}</span>
          </div>
          ${filterInput}
          <button class="mini-pill" type="button" data-bw-del="${idx}" title="移除">✕</button>
        </li>`;
    }).join('');

    ul.querySelectorAll('[data-bw-fidx]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const i = parseInt(inp.dataset.bwFidx, 10);
        if (pendingBusWatches[i]) pendingBusWatches[i].routeFilter = inp.value;
      });
    });
    ul.querySelectorAll('[data-bw-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = parseInt(btn.dataset.bwDel, 10);
        if (i >= 0 && i < pendingBusWatches.length) {
          pendingBusWatches.splice(i, 1);
          renderBusWatchSettingsList();
        }
      });
    });
  }

  function addPendingBusWatch(entry) {
    if (pendingBusWatches.length >= 8) {
      setBusPickerStatus('最多可關注 8 筆站牌／公車，請先移除不需要的項目。');
      return false;
    }
    const dup = pendingBusWatches.some((w) =>
      w.type === entry.type &&
      w.stopId === entry.stopId &&
      (entry.type === 'route' ? w.routeId === entry.routeId : true)
    );
    if (dup) {
      setBusPickerStatus('此項目已在關注清單中。');
      return false;
    }
    pendingBusWatches.push({
      id: `bw_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      type: entry.type,
      stopId: String(entry.stopId),
      stopName: String(entry.stopName || entry.stopId),
      routeId: entry.type === 'route' ? String(entry.routeId || '') : '',
      routeName: entry.type === 'route' ? String(entry.routeName || '') : '',
      destName: entry.type === 'route' ? String(entry.destName || '') : '',
      routeFilter: ''
    });
    renderBusWatchSettingsList();
    setBusPickerStatus(`已加入關注：「${entry.type === 'route' ? `${entry.routeName} · ` : ''}${entry.stopName}」，按下方「儲存設定並更新」即生效。`);
    return true;
  }

  function renderBusStopPickerRows(items) {
    const ul = $('busPickerResults');
    if (!ul) return;
    if (!items.length) {
      ul.innerHTML = `<li class="event-empty">找不到符合條件的站牌</li>`;
      return;
    }
    ul.innerHTML = items.map((s, idx) => {
      const distStr = Number.isFinite(s.distance) ? ` · ${s.distance}m` : '';
      const routesStr = Array.isArray(s.routes) && s.routes.length ? `行經：${s.routes.join('、')}` : '雙北公車站牌';
      return `
        <li class="bus-pick-row">
          <div class="bus-pick-main">
            <span class="bus-pick-title">${escapeHtml(s.stopName)}${escapeHtml(distStr)}</span>
            <span class="bus-pick-sub">${escapeHtml(routesStr)}</span>
          </div>
          <button class="mini-pill active" type="button" data-bp-addstop="${idx}">+ 關注</button>
        </li>`;
    }).join('');
    ul.querySelectorAll('[data-bp-addstop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = items[parseInt(btn.dataset.bpAddstop, 10)];
        if (s) addPendingBusWatch({ type: 'stop', stopId: s.stopId, stopName: s.stopName });
      });
    });
  }

  function renderBusRouteStopsDrill() {
    const drill = state.busRouteDrill;
    const dirBar = $('busRouteDirBar');
    const ul = $('busPickerResults');
    if (!drill || !dirBar || !ul) return;

    const hasBack = Array.isArray(drill.backStops) && drill.backStops.length > 0;
    dirBar.classList.remove('hidden');
    dirBar.innerHTML = `
      <button id="btnBusDrillBack" class="mini-pill" type="button">← 返回路線</button>
      <button id="btnBusDrillGo" class="mini-pill ${drill.dir === 0 ? 'active' : ''}" type="button">${escapeHtml(drill.goLabel || '去程')}</button>
      ${hasBack ? `<button id="btnBusDrillRet" class="mini-pill ${drill.dir === 1 ? 'active' : ''}" type="button">${escapeHtml(drill.backLabel || '返程')}</button>` : ''}
    `;
    $('btnBusDrillBack').addEventListener('click', () => {
      state.busRouteDrill = null;
      dirBar.classList.add('hidden');
      runBusPickerSearch();
    });
    $('btnBusDrillGo').addEventListener('click', () => {
      drill.dir = 0;
      renderBusRouteStopsDrill();
    });
    if (hasBack) {
      $('btnBusDrillRet').addEventListener('click', () => {
        drill.dir = 1;
        renderBusRouteStopsDrill();
      });
    }

    const rawStops = drill.dir === 1 && hasBack ? drill.backStops : (drill.goStops || []);
    const sortedByDist = rawStops
      .slice()
      .filter((s) => Number.isFinite(s.distanceM) && s.distanceM < 99999)
      .sort((a, b) => a.distanceM - b.distanceM);
    const nearestIds = new Set(sortedByDist.slice(0, 3).map((s) => s.stopId));
    const ordered = sortedByDist.slice(0, 3).concat(rawStops.filter((s) => !nearestIds.has(s.stopId)));

    ul.innerHTML = ordered.map((s, idx) => {
      const isNear = nearestIds.has(s.stopId);
      const distTxt = Number.isFinite(s.distanceM) && s.distanceM < 99999 ? `${s.distanceM}m` : '';
      return `
        <li class="bus-pick-row">
          <div class="bus-pick-main">
            <span class="bus-pick-title">
              ${isNear ? '<span class="bus-nearest-badge">★ 離家最近</span>' : ''}
              ${escapeHtml(s.stopName)}
            </span>
            <span class="bus-pick-sub">第 ${s.seq} 站 · ${escapeHtml(s.dest || '')}${distTxt ? ` · ${distTxt}` : ''}</span>
          </div>
          <button class="mini-pill active" type="button" data-bp-addroute="${idx}">+ 關注</button>
        </li>`;
    }).join('');

    ul.querySelectorAll('[data-bp-addroute]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = ordered[parseInt(btn.dataset.bpAddroute, 10)];
        if (s) {
          addPendingBusWatch({
            type: 'route',
            stopId: s.stopId,
            stopName: s.stopName,
            routeId: drill.routeId,
            routeName: drill.routeName,
            destName: s.dest || drill.desc || ''
          });
        }
      });
    });
  }

  async function openBusRouteStopsPicker(routeId, routeName, desc) {
    const gasUrl = ($('setGasUrl') && $('setGasUrl').value.trim()) || config.gasUrl;
    const gasToken = ($('setGasToken') && $('setGasToken').value.trim()) || config.gasToken;
    if (!gasUrl) {
      setBusPickerStatus('請先至「☁️ GAS 連線」填入網址與 Token。');
      return;
    }
    setBusPickerStatus(`正在載入 ${routeName} 沿線站牌…`);
    try {
      const params = new URLSearchParams({
        action: 'busRouteStops',
        token: gasToken || '',
        routeId,
        lat: String(state.loc1.lat || 25.0080),
        lon: String(state.loc1.lon || 121.5150)
      });
      const res = await fetch(`${gasUrl}?${params.toString()}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '讀取失敗');
      state.busRouteDrill = {
        routeId: data.routeId || routeId,
        routeName: data.routeName || routeName,
        desc: desc || '',
        goLabel: data.goLabel || '去程',
        backLabel: data.backLabel || '返程',
        goStops: data.goStops || [],
        backStops: data.backStops || [],
        dir: 0
      };
      setBusPickerStatus(`選擇「${routeName}」要關注的站牌（已自動將離目前位置最近的站牌排在最上方）。`);
      renderBusRouteStopsDrill();
    } catch (e) {
      setBusPickerStatus(`無法載入路線站序：${String(e.message || e)}`);
    }
  }

  async function runBusPickerSearch() {
    const reqId = ++state.busPickerReqId;
    const tab = state.busPickerTab;
    const ul = $('busPickerResults');
    const dirBar = $('busRouteDirBar');
    if (dirBar) dirBar.classList.add('hidden');
    state.busRouteDrill = null;
    if (!ul) return;

    const gasUrl = ($('setGasUrl') && $('setGasUrl').value.trim()) || config.gasUrl;
    const gasToken = ($('setGasToken') && $('setGasToken').value.trim()) || config.gasToken;
    if (!gasUrl) {
      setBusPickerStatus('請先至「☁️ GAS 連線」填入你的 v2.7 GAS 網址與 Token。');
      ul.innerHTML = '';
      return;
    }

    const q = $('inputBusPicker') ? $('inputBusPicker').value.trim() : '';
    if (tab !== 'nearby' && !q) {
      setBusPickerStatus(tab === 'route' ? '請輸入公車號碼（例如：214、綠2、F523）。' : '請輸入站牌關鍵字（例如：樂華夜市、永平國小）。');
      ul.innerHTML = '';
      return;
    }

    setBusPickerStatus(tab === 'nearby' ? '正在搜尋附近站牌…' : `搜尋「${q}」中…`);
    ul.innerHTML = `<li class="event-empty">查詢中…</li>`;

    try {
      const params = new URLSearchParams({
        action: 'busSearch',
        token: gasToken || '',
        type: tab,
        lat: String(state.loc1.lat || 25.0080),
        lon: String(state.loc1.lon || 121.5150)
      });
      if (tab !== 'nearby') params.set('q', q);

      const res = await fetch(`${gasUrl}?${params.toString()}`);
      const data = await res.json();
      if (reqId !== state.busPickerReqId) return;
      if (data.error) throw new Error(data.error);
      if (!Array.isArray(data.items)) {
        setBusPickerStatus('請先更新部署 GAS 至 v2.7 即可使用公車搜尋。');
        ul.innerHTML = '';
        return;
      }

      if (tab === 'route') {
        setBusPickerStatus(data.items.length ? `找到 ${data.items.length} 條路線，請點「選站牌 ›」挑選要盯的站牌。` : '找不到符合的公車路線。');
        if (!data.items.length) {
          ul.innerHTML = `<li class="event-empty">找不到「${escapeHtml(q)}」相關公車路線</li>`;
          return;
        }
        ul.innerHTML = data.items.map((r, idx) => `
          <li class="bus-pick-row">
            <div class="bus-pick-main">
              <span class="bus-pick-title"><span class="bus-route-badge ${getBusRouteColorClass(r.routeName)}">${escapeHtml(r.routeName)}</span></span>
              <span class="bus-pick-sub">${escapeHtml(r.desc || '雙北公車路線')}</span>
            </div>
            <button class="mini-pill active" type="button" data-bp-route="${idx}">選站牌 ›</button>
          </li>`).join('');
        ul.querySelectorAll('[data-bp-route]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const r = data.items[parseInt(btn.dataset.bpRoute, 10)];
            if (r) openBusRouteStopsPicker(r.routeId, r.routeName, r.desc);
          });
        });
      } else {
        setBusPickerStatus(data.items.length ? `找到 ${data.items.length} 個站牌，點「+ 關注」加入上方清單。` : '找不到符合的站牌。');
        renderBusStopPickerRows(data.items);
      }
    } catch (e) {
      if (reqId !== state.busPickerReqId) return;
      setBusPickerStatus(`查詢失敗：${String(e.message || e)}`);
      ul.innerHTML = '';
    }
  }

  function switchBusPickerTab(tab) {
    state.busPickerTab = tab;
    state.busRouteDrill = null;
    if ($('btnBusPickNearby')) $('btnBusPickNearby').classList.toggle('active', tab === 'nearby');
    if ($('btnBusPickStop')) $('btnBusPickStop').classList.toggle('active', tab === 'stop');
    if ($('btnBusPickRoute')) $('btnBusPickRoute').classList.toggle('active', tab === 'route');
    if ($('busRouteDirBar')) $('busRouteDirBar').classList.add('hidden');

    const row = $('busPickerSearchRow');
    const inp = $('inputBusPicker');
    if (row) row.classList.toggle('hidden', tab === 'nearby');
    if (inp) {
      inp.value = '';
      inp.placeholder = tab === 'route'
        ? '輸入公車號碼（如：214、綠2、藍41、F523）'
        : '輸入站牌關鍵字（如：樂華夜市、永平國小）';
    }
    if (tab === 'nearby') {
      runBusPickerSearch();
    } else {
      setBusPickerStatus('');
      if ($('busPickerResults')) $('busPickerResults').innerHTML = '';
    }
  }

  function openSettingsModal(initialTab = 'gas') {
    $('setGasUrl').value = config.gasUrl || '';
    $('setGasToken').value = config.gasToken || '';
    $('gasTestResult').textContent = '';

    $('setPhotoAlbums').value = config.photoAlbumsText || '';
    $('setPhotoInterval').value = String(config.photoInterval || 20);
    $('setPhotoOrder').value = config.photoOrder || 'shuffle';

    $('setUseGps').checked = !!config.useGps;
    pendingLoc2 = { ...config.loc2 };
    updateLoc2Preview();
    $('inputSearchCity').value = '';
    $('citySearchResults').innerHTML = '';

    pendingBusWatches = structuredCloneSafe(config.busWatches || []);
    if ($('setBusNearbyFilter')) $('setBusNearbyFilter').value = config.busNearbyFilter || '';
    if ($('setStockWatchlist')) $('setStockWatchlist').value = config.stockWatchlistText || DEFAULT_STOCK_WATCHLIST_TEXT;
    renderBusWatchSettingsList();
    state.busRouteDrill = null;
    if ($('busRouteDirBar')) $('busRouteDirBar').classList.add('hidden');

    pendingChannels = structuredCloneSafe(config.ytChannels).slice(0, MAX_YT_CHANNELS);
    editingYtIdx = -1;
    setYtEditorFeedback('');
    if ($('inputYtChName')) $('inputYtChName').value = '';
    if ($('inputYtChSource')) $('inputYtChSource').value = '';
    renderYtSettingsList();

    pendingThemeMode = normalizeThemeMode(config.themeMode);
    pendingSolidPowerSave = !!config.solidPowerSave;
    pendingGlassIntensity = normalizeGlassIntensity(config.glassIntensity);
    pendingGlassBgPreset = normalizeGlassBgPreset(config.glassBgPreset);
    pendingGlassBgCustomUrl = sanitizeBgUrl(config.glassBgCustomUrl);
    if ($('setSolidPowerSave')) $('setSolidPowerSave').checked = pendingSolidPowerSave;
    if ($('inputGlassBgUrl')) {
      $('inputGlassBgUrl').value = /^https?:\/\//i.test(pendingGlassBgCustomUrl) ? pendingGlassBgCustomUrl : '';
    }
    syncGlassIntensitySettingsUI();
    syncGlassBgSettingsUI();
    pendingClockMode = config.clockMode;
    if (document.body && document.body.classList) document.body.classList.add('has-modal-open');
    const bgVideoEl = $('hyBannerVideo');
    if (bgVideoEl && !bgVideoEl.paused && typeof bgVideoEl.pause === 'function') {
      try { bgVideoEl.pause(); } catch {}
    }
    pendingDigitalFace = config.digitalFace;
    pendingAnalogFace = config.analogFace;
    pendingClockScale = normalizeClockScale(config.clockScale);
    pendingWeatherScale = normalizePanelScale(config.weatherScale, DEFAULT_CONFIG.weatherScale);
    pendingInfoScale = normalizePanelScale(config.infoScale, DEFAULT_CONFIG.infoScale);
    syncThemeSettingsUI();
    renderClockFacePicker();
    syncClockScaleSettingsUI();
    syncWeatherScaleSettingsUI();
    syncInfoScaleSettingsUI();

    $('setNightEnabled').checked = !!config.nightEnabled;
    $('setNightStart').value = config.nightStart || '23:00';
    $('setNightEnd').value = config.nightEnd || '06:30';

    switchSettingsTab(initialTab);
    $('settingsModal').classList.remove('hidden');
  }

  function syncThemeSettingsUI() {
    const mode = normalizeThemeMode(pendingThemeMode);
    const group = $('themeModeGroup');
    if (group && typeof group.querySelectorAll === 'function') {
      group.querySelectorAll('[data-theme-mode]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.themeMode === mode);
      });
    }
    const hint = $('themeModeHint');
    if (hint) {
      if (mode === 'light') {
        hint.textContent = '固定為清爽淺色白天主題（夜間微光待機仍維持深色護眼）。';
      } else if (mode === 'dark') {
        hint.textContent = '固定為低對比深色護眼主題。';
      } else {
        const eff = resolveEffectiveTheme('system');
        hint.textContent = `跟隨 iPadOS 系統深淺色設定自動切換（目前偵測為${eff === 'light' ? '淺色' : '深色'}；夜間待機固定深色）。`;
      }
    }
  }

  function syncRangeFill(sliderEl) {
    if (!sliderEl || !sliderEl.style || typeof sliderEl.style.setProperty !== 'function') return;
    const min = Number(sliderEl.min);
    const max = Number(sliderEl.max);
    const val = Number(sliderEl.value);
    const lo = Number.isFinite(min) ? min : 0;
    const hi = Number.isFinite(max) && max > lo ? max : 100;
    const cur = Number.isFinite(val) ? Math.min(hi, Math.max(lo, val)) : lo;
    const pct = Math.round(((cur - lo) / (hi - lo)) * 100);
    sliderEl.style.setProperty('--range-pct', `${pct}%`);
  }

  function syncClockScaleSettingsUI() {
    const sc = normalizeClockScale(pendingClockScale);
    const pct = Math.round(sc * 100);
    const slider = $('setClockScale');
    const badge = $('clockScaleBadge');
    if (slider) {
      slider.value = String(pct);
      syncRangeFill(slider);
    }
    if (badge) badge.textContent = `${pct}%`;
    const presets = $('clockScalePresets');
    if (presets && typeof presets.querySelectorAll === 'function') {
      presets.querySelectorAll('[data-cscale]').forEach((btn) => {
        const val = parseFloat(btn.dataset.cscale);
        btn.classList.toggle('active', Math.abs(val - sc) < 0.01);
      });
    }
  }

  function syncWeatherScaleSettingsUI() {
    const sc = normalizePanelScale(pendingWeatherScale, DEFAULT_CONFIG.weatherScale);
    const pct = Math.round(sc * 100);
    const slider = $('setWeatherScale');
    const badge = $('weatherScaleBadge');
    if (slider) {
      slider.value = String(pct);
      syncRangeFill(slider);
    }
    if (badge) badge.textContent = `${pct}%`;
    const presets = $('weatherScalePresets');
    if (presets && typeof presets.querySelectorAll === 'function') {
      presets.querySelectorAll('[data-wscale]').forEach((btn) => {
        const val = parseFloat(btn.dataset.wscale);
        btn.classList.toggle('active', Math.abs(val - sc) < 0.01);
      });
    }
  }

  function syncInfoScaleSettingsUI() {
    const sc = normalizePanelScale(pendingInfoScale, DEFAULT_CONFIG.infoScale);
    const pct = Math.round(sc * 100);
    const slider = $('setInfoScale');
    const badge = $('infoScaleBadge');
    if (slider) {
      slider.value = String(pct);
      syncRangeFill(slider);
    }
    if (badge) badge.textContent = `${pct}%`;
    const presets = $('infoScalePresets');
    if (presets && typeof presets.querySelectorAll === 'function') {
      presets.querySelectorAll('[data-iscale]').forEach((btn) => {
        const val = parseFloat(btn.dataset.iscale);
        btn.classList.toggle('active', Math.abs(val - sc) < 0.01);
      });
    }
  }

  function syncGlassIntensitySettingsUI() {
    const pct = normalizeGlassIntensity(pendingGlassIntensity);
    const slider = $('setGlassIntensity');
    const badge = $('glassIntensityBadge');
    const hint = $('glassIntensityHint');
    const box = slider && slider.closest ? slider.closest('.glass-intensity-box') : null;
    if (slider) {
      slider.value = String(pct);
      syncRangeFill(slider);
    }
    if (badge) badge.textContent = pendingSolidPowerSave ? '純色省電中' : `${pct}%`;
    if (box && box.classList) box.classList.toggle('is-disabled', !!pendingSolidPowerSave);
    if (hint) {
      hint.textContent = pendingSolidPowerSave
        ? '目前為純色省電模式；拖曳調整桿或點選預設即可自動切回毛玻璃並預覽。'
        : '即時調整背景光暈、卡片透光率、模糊度與亮邊反光（拖曳時自動淡化背景遮罩方便預覽）。';
    }
    const presets = $('glassIntensityPresets');
    if (presets && typeof presets.querySelectorAll === 'function') {
      presets.querySelectorAll('[data-gint]').forEach((btn) => {
        const v = parseInt(btn.dataset.gint, 10);
        btn.classList.toggle('active', !pendingSolidPowerSave && v === pct);
      });
    }
  }

  function syncGlassBgSettingsUI(statusMsg = '') {
    const presetsEl = $('glassBgPresets');
    if (presetsEl && typeof presetsEl.querySelectorAll === 'function') {
      presetsEl.querySelectorAll('[data-bg-preset]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.bgPreset === pendingGlassBgPreset);
      });
    }
    const videoPresetsEl = $('glassVideoPresets');
    if (videoPresetsEl && typeof videoPresetsEl.querySelectorAll === 'function') {
      videoPresetsEl.querySelectorAll('[data-bg-video]').forEach((btn) => {
        btn.classList.toggle('active', pendingGlassBgPreset === 'custom' && pendingGlassBgCustomUrl === btn.dataset.bgVideo);
      });
    }
    const statusEl = $('glassBgStatus');
    if (statusEl) {
      if (statusMsg) {
        statusEl.textContent = statusMsg;
      } else if (pendingGlassBgPreset === 'custom' && pendingGlassBgCustomUrl) {
        const isData = pendingGlassBgCustomUrl.startsWith('data:image/');
        statusEl.textContent = isData
          ? '目前使用：本機上傳圖片（已壓縮儲存於本機）。'
          : '目前使用：自訂圖片網址。';
      } else {
        const def = GLASS_BG_PRESETS[pendingGlassBgPreset] || GLASS_BG_PRESETS.weather;
        statusEl.textContent = `目前使用：「${def.label}」（同步延伸為全站毛玻璃背景）。`;
      }
    }
  }

  async function checkAndForceUpdate() {
    const btn = $('btnCheckUpdate');
    const curBadge = document.querySelector('.version-badge');
    const curVer = curBadge ? curBadge.textContent.trim() : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '檢查中…';
    }
    let remoteVer = '';
    try {
      const res = await fetchWithTimeout(`./index.html?ts=${Date.now()}`, 10000);
      if (res && res.ok) {
        const html = await res.text();
        const m = html.match(/class="version-badge">([^<]+)</);
        if (m && m[1]) remoteVer = m[1].trim();
      }
    } catch {}

    try {
      if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === 'function') {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
      }
    } catch {}
    try {
      if (window.caches && typeof window.caches.keys === 'function') {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => {})));
      }
    } catch {}

    if (remoteVer && remoteVer !== curVer) {
      showResizeToast(`發現新版 ${remoteVer}，正在更新…`, 2000);
    } else if (remoteVer) {
      showResizeToast(`目前已是最新 ${remoteVer}，正在強制重載…`, 1800);
    } else {
      showResizeToast('正在清除快取並重新載入…', 1800);
    }

    setTimeout(() => {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('_v', String(Date.now()));
        window.location.replace(url.toString());
      } catch {
        window.location.reload();
      }
    }, 350);
  }

  function closeSettingsModal() {
    $('settingsModal').classList.add('hidden');
    if (document.body && document.body.classList) {
      document.body.classList.remove('is-tuning-glass');
      document.body.classList.remove('has-modal-open');
    }
    // 取消設定時還原實際已儲存的字體大小、外觀主題、純色省電、毛玻璃強度與背景圖片預覽
    applyClockScaleVar(config.clockScale);
    syncClockScaleButtons(config.clockScale);
    applyWeatherScaleVar(config.weatherScale);
    applyInfoScaleVar(config.infoScale);
    applyTheme(config.themeMode, true);
    applyGlassIntensity(config.glassIntensity);
    applyGlassBackground(config.glassBgPreset, config.glassBgCustomUrl);
    applySurfaceMode(config.solidPowerSave);
  }

  function switchSettingsTab(tabName) {
    document.querySelectorAll('.s-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.stab === tabName);
    });
    document.querySelectorAll('.s-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `stab-${tabName}`);
    });
    if (tabName === 'bus') {
      switchBusPickerTab(state.busPickerTab || 'nearby');
    } else if (tabName === 'night') {
      renderClockFacePicker();
    }
  }

  function updateLoc2Preview() {
    $('curLoc2Label').textContent = pendingLoc2.name;
    $('curLoc2Coords').textContent = `（${pendingLoc2.lat.toFixed(4)}, ${pendingLoc2.lon.toFixed(4)}）`;
  }

  async function searchCityForLoc2() {
    const q = $('inputSearchCity').value.trim();
    const list = $('citySearchResults');
    if (!q) return;
    list.innerHTML = `<li class="event-empty">搜尋中…</li>`;

    try {
      const res = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=zh&format=json`
      );
      const data = await res.json();
      const results = data.results || [];
      if (!results.length) {
        list.innerHTML = `<li class="event-empty">找不到「${escapeHtml(q)}」，請試試英文或較大行政區名稱（如 Taoyuan、Yilan）</li>`;
        return;
      }
      list.innerHTML = results.map((r, i) => {
        const cleanRegion = (val) => String(val || '')
          .replace(/臺灣省\s*or\s*台灣省/gi, '台灣')
          .replace(/台湾/g, '台灣')
          .replace(/\s+or\s+.*$/i, '')
          .trim();
        const a1 = cleanRegion(r.admin1);
        const co = cleanRegion(r.country);
        const sub = [a1 && a1 !== co ? a1 : '', co].filter(Boolean).join(' · ');
        return `
          <li>
            <button class="city-result-btn" data-city-idx="${i}" type="button">
              <span>${escapeHtml(r.name)}</span>
              <span class="muted">${escapeHtml(sub)}</span>
            </button>
          </li>
        `;
      }).join('');

      list.querySelectorAll('.city-result-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const r = results[parseInt(btn.dataset.cityIdx, 10)];
          pendingLoc2 = { name: r.name, lat: r.latitude, lon: r.longitude };
          updateLoc2Preview();
          list.innerHTML = `<li class="event-empty">已選擇「${escapeHtml(r.name)}」，請按右下角「儲存設定並更新」</li>`;
        });
      });
    } catch {
      list.innerHTML = `<li class="event-empty">搜尋失敗，請檢查網路連線</li>`;
    }
  }

  function setYtEditorFeedback(msg) {
    const el = $('ytEditorFeedback');
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  function formatYtTypeLabel(type) {
    if (type === 'live_channel') return '直播頻道';
    if (type === 'playlist') return '播放清單';
    return '影片';
  }

  function syncYtEditorUI() {
    const badge = $('ytCountBadge');
    if (badge) badge.textContent = `${pendingChannels.length} / ${MAX_YT_CHANNELS}`;

    const heading = $('ytEditorHeading');
    const submitBtn = $('btnYtEditorSubmit');
    const cancelBtn = $('btnYtEditorCancel');
    const atCap = pendingChannels.length >= MAX_YT_CHANNELS;

    if (editingYtIdx >= 0 && editingYtIdx < pendingChannels.length) {
      if (heading) heading.textContent = `修改第 ${editingYtIdx + 1} 個頻道`;
      if (submitBtn) {
        submitBtn.textContent = '✓ 儲存修改';
        submitBtn.disabled = false;
      }
      if (cancelBtn) cancelBtn.classList.remove('hidden');
    } else {
      if (heading) heading.textContent = '新增快捷頻道';
      if (submitBtn) {
        submitBtn.textContent = atCap ? '已達 5 個上限' : '+ 新增頻道';
        submitBtn.disabled = atCap;
      }
      if (cancelBtn) cancelBtn.classList.add('hidden');
      if (atCap && $('ytEditorFeedback') && $('ytEditorFeedback').classList.contains('hidden')) {
        setYtEditorFeedback('已達 5 個頻道上限；請點上方「修改」取代現有頻道，或先刪除一筆。');
      }
    }
  }

  function renderYtSettingsList() {
    const ul = $('ytSettingsList');
    ul.innerHTML = pendingChannels.map((ch, idx) => `
      <li class="yt-setting-row">
        <div>
          <strong>${escapeHtml(ch.name)}</strong>
          <div class="yt-setting-meta">${escapeHtml(formatYtTypeLabel(ch.type))} · ${escapeHtml(ch.value)}</div>
        </div>
        <div class="yt-setting-actions">
          <button class="mini-pill" data-move-yt-up="${idx}" type="button" title="往上移" aria-label="上移" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button class="mini-pill" data-move-yt-down="${idx}" type="button" title="往下移" aria-label="下移" ${idx >= pendingChannels.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="mini-pill" data-edit-yt="${idx}" type="button">修改</button>
          <button class="mini-pill" data-del-yt="${idx}" type="button" ${pendingChannels.length <= 1 ? 'disabled' : ''}>刪除</button>
        </div>
      </li>
    `).join('');

    const swapChannels = (fromIdx, toIdx) => {
      if (toIdx < 0 || toIdx >= pendingChannels.length) return;
      const tmp = pendingChannels[fromIdx];
      pendingChannels[fromIdx] = pendingChannels[toIdx];
      pendingChannels[toIdx] = tmp;
      if (editingYtIdx === fromIdx) editingYtIdx = toIdx;
      else if (editingYtIdx === toIdx) editingYtIdx = fromIdx;
      setYtEditorFeedback('已調整頻道順序，按右下角「儲存設定並更新」即套用。');
      renderYtSettingsList();
    };

    ul.querySelectorAll('[data-move-yt-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.moveYtUp, 10);
        swapChannels(idx, idx - 1);
      });
    });

    ul.querySelectorAll('[data-move-yt-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.moveYtDown, 10);
        swapChannels(idx, idx + 1);
      });
    });

    ul.querySelectorAll('[data-edit-yt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.editYt, 10);
        const ch = pendingChannels[idx];
        if (!ch) return;
        editingYtIdx = idx;
        if ($('inputYtChName')) $('inputYtChName').value = ch.name || '';
        if ($('inputYtChSource')) $('inputYtChSource').value = ch.value || '';
        setYtEditorFeedback(`正在修改「${ch.name}」，可改名稱或貼上新 YouTube 網址／ID。`);
        syncYtEditorUI();
      });
    });

    ul.querySelectorAll('[data-del-yt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.delYt, 10);
        if (pendingChannels.length > 1) {
          pendingChannels.splice(idx, 1);
          if (editingYtIdx === idx) editingYtIdx = -1;
          else if (editingYtIdx > idx) editingYtIdx--;
          setYtEditorFeedback('');
          renderYtSettingsList();
        }
      });
    });

    syncYtEditorUI();
  }

  function submitYtChannelEditor() {
    const nameInput = $('inputYtChName');
    const srcInput = $('inputYtChSource');
    const name = nameInput ? nameInput.value.trim() : '';
    const src = srcInput ? srcInput.value.trim() : '';
    const parsed = parseYoutubeInput(src);

    if (!parsed) {
      setYtEditorFeedback('無法辨識這組 YouTube 網址或 ID，請貼上影片、播放清單或頻道連結。');
      return false;
    }

    const finalName = name || (editingYtIdx >= 0 && pendingChannels[editingYtIdx] ? pendingChannels[editingYtIdx].name : '自訂頻道');
    if (editingYtIdx >= 0 && editingYtIdx < pendingChannels.length) {
      pendingChannels[editingYtIdx] = {
        ...pendingChannels[editingYtIdx],
        name: finalName,
        ...parsed
      };
      editingYtIdx = -1;
      if (nameInput) nameInput.value = '';
      if (srcInput) srcInput.value = '';
      setYtEditorFeedback(`已更新「${finalName}」，按右下角「儲存設定並更新」即套用。`);
      renderYtSettingsList();
      return true;
    }

    if (pendingChannels.length >= MAX_YT_CHANNELS) {
      setYtEditorFeedback('已達 5 個頻道上限，請點上方「修改」取代現有頻道，或先刪除一筆。');
      return false;
    }

    pendingChannels.push({
      id: `ch_${Date.now()}`,
      name: finalName,
      ...parsed
    });
    if (nameInput) nameInput.value = '';
    if (srcInput) srcInput.value = '';
    setYtEditorFeedback(`已新增「${finalName}」，按右下角「儲存設定並更新」即套用。`);
    renderYtSettingsList();
    return true;
  }

  function renderClockFacePicker() {
    const btnDig = $('btnSetClockDigital');
    const btnAna = $('btnSetClockAnalog');
    const grid = $('clockFaceGrid');
    if (!grid) return;

    const isAnalog = pendingClockMode === 'analog';
    if (btnDig) btnDig.classList.toggle('active', !isAnalog);
    if (btnAna) btnAna.classList.toggle('active', isAnalog);
    grid.classList.toggle('is-digital', !isAnalog);

    if (isAnalog) {
      grid.innerHTML = ANALOG_FACES.map((f) => `
        <button class="clock-face-card ${pendingAnalogFace === f.id ? 'active' : ''}" type="button" data-pick-aface="${f.id}">
          <span class="clock-face-preview-svg">${buildAnalogClockSvg(f.id, false)}</span>
          <span class="clock-face-name">${escapeHtml(f.name)}</span>
        </button>
      `).join('');
      const sampleNow = new Date(2026, 11, 25, 10, 10, 32);
      grid.querySelectorAll('.clock-face-preview-svg').forEach((wrap) => {
        updateAnalogHands(wrap, sampleNow);
      });
      grid.querySelectorAll('[data-pick-aface]').forEach((btn) => {
        btn.addEventListener('click', () => {
          pendingAnalogFace = btn.dataset.pickAface;
          renderClockFacePicker();
        });
      });
    } else {
      grid.innerHTML = DIGITAL_FACES.map((f) => `
        <button class="clock-face-card ${pendingDigitalFace === f.id ? 'active' : ''}" type="button" data-pick-dface="${f.id}">
          <span class="clock-face-preview-dig prev-${f.id}">10:10</span>
          <span class="clock-face-name">${escapeHtml(f.name)}</span>
        </button>
      `).join('');
      grid.querySelectorAll('[data-pick-dface]').forEach((btn) => {
        btn.addEventListener('click', () => {
          pendingDigitalFace = btn.dataset.pickDface;
          renderClockFacePicker();
        });
      });
    }
  }

  async function testGasConnection() {
    const url = $('setGasUrl').value.trim();
    const token = $('setGasToken').value.trim();
    const albumUrlsParam = getConfiguredAlbumUrlsParam($('setPhotoAlbums').value);
    const out = $('gasTestResult');
    if (!url) {
      out.textContent = '請先輸入 GAS 網址';
      return;
    }
    out.textContent = '連線測試中…';
    try {
      const params = new URLSearchParams({ action: 'ping', token });
      if (albumUrlsParam) params.set('albumUrls', albumUrlsParam);
      const res = await fetch(`${url}?${params.toString()}`);
      const json = await res.json();
      if (json.ok) {
        if (json.supportsStocks) {
          const vNote = json.videoCount > 0 ? `，含 ${json.videoCount} 部影片／原況` : '';
          out.textContent = `✅ 連線成功（GAS v${json.gasVersion || '2.11'} · 即時報價 · 行事曆寫入提醒 · 公車即時 · YT 搜尋 · 日曆：${json.calendarName || '家庭'} · Google 相簿：${json.albumCount ?? 0} 本共 ${json.photoCount ?? 0} 張（每批 ${json.batchSize || 100} 張${vNote}））`;
        } else if (json.supportsCalendarWrite) {
          const vNote = json.videoCount > 0 ? `，含 ${json.videoCount} 部影片／原況` : '';
          out.textContent = `✅ 連線成功（GAS v${json.gasVersion || '2.9'} · 行事曆寫入提醒 · 公車即時 · YT 搜尋 · 日曆：${json.calendarName || '家庭'} · Google 相簿：${json.albumCount ?? 0} 本共 ${json.photoCount ?? 0} 張（每批 ${json.batchSize || 100} 張${vNote}））`;
        } else if (json.supportsBus) {
          const vNote = json.videoCount > 0 ? `，含 ${json.videoCount} 部影片／原況` : '';
          out.textContent = `⚠️ 連線成功（GAS v${json.gasVersion || '2.7'} · 公車即時 · 日曆：${json.calendarName || '家庭'} · 相簿 ${json.photoCount ?? 0} 張${vNote}）；若要啟用看板直接新增行程與手機提醒，請部署最新 v2.9 Code.gs`;
        } else if (json.supportsPhotoBatch) {
          const vNote = json.videoCount > 0 ? `，含 ${json.videoCount} 部影片／原況` : '';
          out.textContent = `⚠️ 連線成功（GAS v${json.gasVersion || '2.6'} · 支援 YT 搜尋 · Google 相簿：${json.albumCount ?? 0} 本共 ${json.photoCount ?? 0} 張（每批 ${json.batchSize || 100} 張${vNote}））；請部署最新 v2.9 Code.gs`;
        } else if (json.supportsYtSearch) {
          const vNote = json.videoCount > 0 ? `（含 ${json.videoCount} 部影片／原況）` : '';
          out.textContent = `⚠️ 連線成功（GAS v${json.gasVersion || '2.5'} · 支援 YT 搜尋 · Google 相簿：${json.albumCount ?? 0} 本共 ${json.photoCount ?? 0} 張${vNote}）；請部署最新 v2.9 Code.gs`;
        } else {
          out.textContent = `⚠️ 連線成功，但為舊版 GAS（尚未支援 YT 搜尋與新增行程；日曆：${json.calendarName || '家庭'}），請貼上最新 v2.9 Code.gs 並部署「新版本」`;
        }
      } else {
        out.textContent = `❌ 驗證失敗：${json.error || 'Token 不符'}`;
      }
    } catch (e) {
      out.textContent = `❌ 無法連線（請確認已部署為「所有人」存取且網址結尾為 /exec）`;
    }
  }

  function saveSettingsAndApply() {
    const prevAlbumsSig = getConfiguredAlbumUrlsParam(config.photoAlbumsText);
    const prevWatchCount = (config.busWatches || []).length;
    config.gasUrl = $('setGasUrl').value.trim();
    config.gasToken = $('setGasToken').value.trim();
    config.photoAlbumsText = $('setPhotoAlbums').value.trim();
    if ($('setStockWatchlist')) {
      config.stockWatchlistText = $('setStockWatchlist').value.trim() || DEFAULT_STOCK_WATCHLIST_TEXT;
    }
    const nextAlbumsSig = getConfiguredAlbumUrlsParam(config.photoAlbumsText);
    config.photoInterval = parseInt($('setPhotoInterval').value, 10) || 20;
    config.photoOrder = $('setPhotoOrder').value;
    config.useGps = $('setUseGps').checked;
    config.loc2 = { ...pendingLoc2 };
    config.busNearbyFilter = $('setBusNearbyFilter') ? $('setBusNearbyFilter').value.trim() : '';
    config.busWatches = normalizeBusWatches(pendingBusWatches);
    if (prevWatchCount === 0 && config.busWatches.length > 0) {
      config.busMode = 'watch';
    } else if (config.busWatches.length === 0) {
      config.busMode = 'nearby';
    }
    state.busActiveWatchFilter = 'all';
    state.busActiveStopId = '';
    config.themeMode = normalizeThemeMode(pendingThemeMode);
    config.solidPowerSave = $('setSolidPowerSave') ? !!$('setSolidPowerSave').checked : !!pendingSolidPowerSave;
    config.glassIntensity = normalizeGlassIntensity(pendingGlassIntensity);
    config.glassBgPreset = normalizeGlassBgPreset(pendingGlassBgPreset);
    config.glassBgCustomUrl = sanitizeBgUrl(pendingGlassBgCustomUrl);
    config.clockMode = pendingClockMode === 'analog' ? 'analog' : 'digital';
    config.digitalFace = DIGITAL_FACES.some((f) => f.id === pendingDigitalFace) ? pendingDigitalFace : 'modern';
    config.analogFace = ANALOG_FACES.some((f) => f.id === pendingAnalogFace) ? pendingAnalogFace : 'classic';
    config.clockScale = normalizeClockScale(pendingClockScale);
    config.weatherScale = normalizePanelScale(pendingWeatherScale, DEFAULT_CONFIG.weatherScale);
    config.infoScale = normalizePanelScale(pendingInfoScale, DEFAULT_CONFIG.infoScale);
    const prevActiveCh = !state.customChannel ? config.ytChannels[state.currentChannelIdx] : null;
    config.ytChannels = (pendingChannels.length ? pendingChannels : structuredCloneSafe(DEFAULT_CHANNELS)).slice(0, MAX_YT_CHANNELS);
    if (prevActiveCh) {
      const matchedIdx = config.ytChannels.findIndex((c) => c.id === prevActiveCh.id || (c.value && c.value === prevActiveCh.value));
      state.currentChannelIdx = matchedIdx >= 0 ? matchedIdx : 0;
    }
    config.nightEnabled = $('setNightEnabled').checked;
    config.nightStart = $('setNightStart').value || '23:00';
    config.nightEnd = $('setNightEnd').value || '06:30';

    if (prevAlbumsSig !== nextAlbumsSig) {
      releasePhotoPreload();
      state.photos = [];
      state.photoQueue = [];
      state.photoPos = 0;
      state.photoMeta = null;
      state.photoFavMode = false;
      state.lastAlbumsSignature = '';
    }

    saveConfig();
    closeSettingsModal();

    // Update UI controls
    $('photoIntervalLabel').textContent = `${config.photoInterval}秒`;
    $('btnPhotoShuffle').classList.toggle('active', config.photoOrder === 'shuffle');
    $('btnPhotoShuffle').textContent = config.photoOrder === 'shuffle' ? '🔀 隨機' : '➡️ 依序';

    if (state.currentChannelIdx >= config.ytChannels.length) state.currentChannelIdx = 0;
    applyTheme(config.themeMode, false);
    applyGlassIntensity(config.glassIntensity);
    applyGlassBackground(config.glassBgPreset, config.glassBgCustomUrl);
    applySurfaceMode(config.solidPowerSave);
    applyWeatherScaleVar(config.weatherScale);
    applyInfoScaleVar(config.infoScale);
    applyClockAppearance();
    fitClockCardHeight();
    renderChannelBar();
    if (state.mediaMode === 'youtube' && !state.nightActive) {
      mountYoutubeIframe();
    }
    rebuildPhotoQueue();
    renderBusWidget();
    checkNightStandbySchedule();
    refreshAllData();
  }

  // ==================== DYNAMIC RESIZABLE LAYOUT ====================
  let resizeToastTimer = null;

  function showResizeToast(text, autoHideMs = 0) {
    const toast = $('resizeToast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.remove('hidden');
    clearTimeout(resizeToastTimer);
    if (autoHideMs > 0) {
      resizeToastTimer = setTimeout(() => {
        toast.classList.add('hidden');
      }, autoHideMs);
    }
  }

  function syncClockCardMetrics() {
    const clockCard = $('clockCard');
    if (clockCard && typeof clockCard.getBoundingClientRect === 'function') {
      const rect = clockCard.getBoundingClientRect();
      if (rect && rect.height > 0 && rect.width > 0) {
        const isTall = rect.height >= 235;
        const isShort = rect.height < 162;
        clockCard.classList.toggle('is-tall', isTall);
        clockCard.classList.toggle('is-short', isShort);

        const availH = Math.max(72, rect.height - 48);
        const availW = Math.max(200, rect.width - 26);
        const sc = normalizeClockScale(config.clockScale);

        if (clockCard.style && typeof clockCard.style.setProperty === 'function') {
          if (isTall) {
            const dialPx = Math.round(Math.min(availH - 96, availW - 36, Math.max(146, availH * 0.60) * Math.min(1.2, sc)));
            const boost = clampNumber(Math.min(availH / 185, availW / 310), 1.0, 1.35, 1.0);
            clockCard.style.setProperty('--clock-dial-px', `${Math.max(120, dialPx)}px`);
            clockCard.style.setProperty('--clock-box-boost', String(boost));
          } else if (isShort) {
            const dialPx = Math.round(Math.min(availH - 6, availW * 0.36));
            const hmFit = Math.round(Math.max(34, Math.min(64, availH * 0.56)));
            clockCard.style.setProperty('--clock-dial-px', `${Math.max(68, dialPx)}px`);
            clockCard.style.setProperty('--clock-hm-fit-px', `${hmFit}px`);
            clockCard.style.setProperty('--clock-box-boost', '1');
          } else {
            clockCard.style.setProperty('--clock-box-boost', '1');
          }
        }
      }
    }

    const weatherCard = $('weatherCard');
    if (weatherCard && typeof weatherCard.getBoundingClientRect === 'function') {
      const wRect = weatherCard.getBoundingClientRect();
      if (wRect && wRect.height > 0) {
        weatherCard.classList.toggle('is-compact-h', wRect.height < 158);
      }
    }
  }

  function syncCalendarCardMetrics() {
    const calGrid = $('calGrid');
    const calCard = $('calendarCard');
    if (!calGrid || !calCard || typeof calGrid.getBoundingClientRect !== 'function') return;
    const rect = calGrid.getBoundingClientRect();
    if (!rect || rect.height <= 0 || rect.width <= 0) return;
    const cellCount = calGrid.children ? calGrid.children.length : 42;
    const rows = cellCount > 0 && cellCount <= 35 ? 5 : 6;
    const gap = 4;
    const cellH = Math.max(24, (rect.height - (rows - 1) * gap) / rows);
    const cellW = Math.max(28, (rect.width - 6 * gap) / 7);
    const dayPx = Math.round(Math.max(13, Math.min(28, cellH * 0.44, cellW * 0.48)));
    const subPx = Math.round(Math.max(9, Math.min(13.5, dayPx * 0.50)));
    const wdPx = Math.round(Math.max(11, Math.min(15.5, dayPx * 0.62)));
    const titlePx = Math.round(Math.max(15, Math.min(21, dayPx * 0.85)));
    if (calCard.style && typeof calCard.style.setProperty === 'function') {
      calCard.style.setProperty('--cal-day-px', `${dayPx}px`);
      calCard.style.setProperty('--cal-sub-px', `${subPx}px`);
      calCard.style.setProperty('--cal-wd-px', `${wdPx}px`);
      calCard.style.setProperty('--cal-title-px', `${titlePx}px`);
    }
  }

  function applyLayout() {
    config.layout = normalizeLayout(config.layout);
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--col-left-pct', String(config.layout.colLeftPct));
    rootStyle.setProperty('--left-clock-pct', String(config.layout.leftClockPct));
    rootStyle.setProperty('--left-weather-pct', String(config.layout.leftWeatherPct));
    rootStyle.setProperty('--right-top-pct', String(config.layout.rightTopPct));

    const colInfo = $('colInfo');
    const colMedia = $('colMedia');
    if (colInfo) {
      colInfo.classList.toggle('is-compact', colInfo.getBoundingClientRect().width < 325);
    }
    if (colMedia) {
      colMedia.classList.toggle('is-compact', colMedia.getBoundingClientRect().width < 540);
    }
    syncClockCardMetrics();
    syncCalendarCardMetrics();
  }

  function bindSplitter(id, configKey, axis, containerEl, labelFn) {
    const handle = $(id);
    if (!handle || !containerEl) return;

    let dragging = false;
    let activePointerId = null;
    let lastTapTime = 0;

    const resetAxis = () => {
      config.layout[configKey] = DEFAULT_LAYOUT[configKey];
      applyLayout();
      saveConfig();
      showResizeToast('已恢復預設比例', 1100);
    };

    const getPctFromEvent = (e) => {
      const rect = containerEl.getBoundingClientRect();
      const splitterSize = 12;
      if (axis === 'v') {
        const usable = Math.max(100, rect.width - splitterSize);
        return ((e.clientX - rect.left - splitterSize / 2) / usable) * 100;
      }
      const usable = Math.max(100, rect.height - splitterSize);
      return ((e.clientY - rect.top - splitterSize / 2) / usable) * 100;
    };

    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      resetAxis();
    });

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

      // 觸控雙擊恢復預設比例（320ms 內）
      if (e.pointerType === 'touch') {
        const now = Date.now();
        if (now - lastTapTime < 320) {
          lastTapTime = 0;
          e.preventDefault();
          resetAxis();
          return;
        }
        lastTapTime = now;
      }

      e.preventDefault();
      dragging = true;
      activePointerId = e.pointerId;
      handle.classList.add('dragging');
      document.body.classList.add('is-resizing', axis === 'v' ? 'is-resizing-v' : 'is-resizing-h');
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {}
      showResizeToast(labelFn(config.layout[configKey]));
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== activePointerId) return;
      e.preventDefault();
      const rawPct = getPctFromEvent(e);
      config.layout[configKey] = rawPct;
      applyLayout();
      showResizeToast(labelFn(config.layout[configKey]));
    });

    const finishDrag = (e) => {
      if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
      dragging = false;
      activePointerId = null;
      handle.classList.remove('dragging');
      document.body.classList.remove('is-resizing', 'is-resizing-v', 'is-resizing-h');
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {}
      saveConfig();
      showResizeToast(labelFn(config.layout[configKey]), 550);
    };

    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
  }

  function bindLeftRowSplitter(id, whichBoundary) {
    const handle = $(id);
    const containerEl = $('colInfo');
    if (!handle || !containerEl) return;

    let dragging = false;
    let activePointerId = null;
    let lastTapTime = 0;

    const formatLeftLabel = () => {
      const c = Math.round(config.layout.leftClockPct);
      const w = Math.round(config.layout.leftWeatherPct);
      const cal = Math.max(0, 100 - c - w);
      return `時鐘 ${c}% ｜ 天氣 ${w}% ｜ 日曆 ${cal}%`;
    };

    const resetLeftRows = () => {
      config.layout.leftClockPct = DEFAULT_LAYOUT.leftClockPct;
      config.layout.leftWeatherPct = DEFAULT_LAYOUT.leftWeatherPct;
      applyLayout();
      saveConfig();
      showResizeToast('已恢復左欄預設比例', 1100);
    };

    const applyBoundaryFromClientY = (clientY) => {
      const rect = containerEl.getBoundingClientRect();
      const splitterSize = 12;
      const usable = Math.max(120, rect.height - splitterSize * 2);
      if (whichBoundary === 'clock') {
        const rawClock = ((clientY - rect.top - splitterSize / 2) / usable) * 100;
        const nextClock = clampNumber(rawClock, 16, 58, config.layout.leftClockPct);
        let nextWeather = config.layout.leftWeatherPct;
        if (nextClock + nextWeather > 74) {
          nextWeather = clampNumber(74 - nextClock, 16, 48, 16);
        }
        config.layout.leftClockPct = nextClock;
        config.layout.leftWeatherPct = nextWeather;
      } else {
        const rawY2 = ((clientY - rect.top - splitterSize * 1.5) / usable) * 100;
        const clampedY2 = clampNumber(rawY2, 32, 74, config.layout.leftClockPct + config.layout.leftWeatherPct);
        let nextClock = config.layout.leftClockPct;
        let nextWeather = clampedY2 - nextClock;
        if (nextWeather < 16) {
          nextWeather = 16;
          nextClock = clampNumber(clampedY2 - nextWeather, 16, 58, nextClock);
        } else if (nextWeather > 48) {
          nextWeather = 48;
        }
        config.layout.leftClockPct = nextClock;
        config.layout.leftWeatherPct = nextWeather;
      }
      applyLayout();
    };

    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      resetLeftRows();
    });

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.pointerType === 'touch') {
        const now = Date.now();
        if (now - lastTapTime < 320) {
          lastTapTime = 0;
          e.preventDefault();
          resetLeftRows();
          return;
        }
        lastTapTime = now;
      }
      e.preventDefault();
      dragging = true;
      activePointerId = e.pointerId;
      handle.classList.add('dragging');
      document.body.classList.add('is-resizing', 'is-resizing-h');
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {}
      showResizeToast(formatLeftLabel());
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== activePointerId) return;
      e.preventDefault();
      applyBoundaryFromClientY(e.clientY);
      showResizeToast(formatLeftLabel());
    });

    const finishDrag = (e) => {
      if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
      dragging = false;
      activePointerId = null;
      handle.classList.remove('dragging');
      document.body.classList.remove('is-resizing', 'is-resizing-h');
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {}
      saveConfig();
      showResizeToast(formatLeftLabel(), 550);
    };

    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
  }

  function initResizers() {
    bindSplitter(
      'splitCols',
      'colLeftPct',
      'v',
      $('app'),
      (pct) => {
        const l = Math.round(pct);
        return `左欄 ${l}% ｜ 右欄 ${100 - l}%`;
      }
    );
    bindLeftRowSplitter('splitLeftClock', 'clock');
    bindLeftRowSplitter('splitLeftWeather', 'weather');
    bindSplitter(
      'splitRightRows',
      'rightTopPct',
      'h',
      $('colMedia'),
      (pct) => {
        const t = Math.round(pct);
        return `影音相簿 ${t}% ｜ 即時資訊 ${100 - t}%`;
      }
    );
  }

  // ==================== WAKE LOCK (PREVENT SLEEP IF SUPPORTED) ====================
  let wakeLockSentinel = null;
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    if (wakeLockSentinel && !wakeLockSentinel.released) return;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel = sentinel;
      if (sentinel && typeof sentinel.addEventListener === 'function') {
        sentinel.addEventListener('release', () => {
          if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
        }, { once: true });
      }
    } catch {
      // iPadOS Safari may restrict in some modes; gracefully ignore
    }
  }

  // ==================== EVENT LISTENERS & INIT ====================
  function bindEvents() {
    // Mode switch (Stocks / YouTube / Photos)
    if ($('tabStocks')) $('tabStocks').addEventListener('click', () => setMediaMode('stocks', true));
    $('tabYoutube').addEventListener('click', () => setMediaMode('youtube', true));
    $('tabPhotos').addEventListener('click', () => setMediaMode('photos', true));
    if ($('btnMediaRotate')) {
      $('btnMediaRotate').addEventListener('click', () => {
        state.mediaRotateEnabled = !state.mediaRotateEnabled;
        state.mediaRotateElapsed = 0;
        $('btnMediaRotate').classList.toggle('active', state.mediaRotateEnabled);
        $('btnMediaRotate').textContent = state.mediaRotateEnabled ? '⇄ 切頁：開' : '⇄ 切頁：關';
        showResizeToast(state.mediaRotateEnabled ? '已開啟「市場行情 ⇄ 家庭相簿」自動切頁' : '已關閉自動切頁，停留在目前分頁', 1600);
      });
    }
    if ($('btnToggleCalView')) {
      $('btnToggleCalView').addEventListener('click', () => {
        state.calWeekMode = !state.calWeekMode;
        if ($('calendarCard')) $('calendarCard').classList.toggle('is-week-mode', state.calWeekMode);
        $('btnToggleCalView').textContent = state.calWeekMode ? '月曆' : '週曆';
        if (!state.calWeekMode) syncCalendarCardMetrics();
      });
    }
    if ($('hyWeekStrip')) {
      $('hyWeekStrip').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-date]');
        if (!btn) return;
        const dk = btn.dataset.date;
        state.selectedDateKey = state.selectedDateKey === dk ? null : dk;
        renderCalendar();
        renderUpcomingEvents();
      });
    }

    // YouTube controls
    $('btnUnmute').addEventListener('click', unmuteYoutube);
    $('btnTheaterUnmute').addEventListener('click', unmuteYoutube);
    if ($('btnYtPlayPause')) {
      $('btnYtPlayPause').addEventListener('click', () => {
        state.ytPaused = !state.ytPaused;
        sendYtCommand(state.ytPaused ? 'pauseVideo' : 'playVideo');
        $('btnYtPlayPause').classList.toggle('active', state.ytPaused);
        $('btnYtPlayPause').textContent = state.ytPaused ? '▶ 繼續' : '⏸ 暫停';
        showResizeToast(state.ytPaused ? '⏸ 已暫停 YouTube 播放' : '▶ 繼續播放 YouTube', 1200);
      });
    }
    $('btnTheater').addEventListener('click', () => {
      state.theaterMode = true;
      closeYtSearchOverlay();
      $('mediaCard').classList.add('theater-mode');
      $('ytTheaterCloseBar').classList.remove('hidden');
      updateUnmuteUI();
    });
    $('btnExitTheater').addEventListener('click', () => {
      state.theaterMode = false;
      $('mediaCard').classList.remove('theater-mode');
      $('ytTheaterCloseBar').classList.add('hidden');
      updateUnmuteUI();
    });

    // YouTube search bar
    $('ytSearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      runYoutubeSearch($('inputYtSearch').value);
    });
    $('inputYtSearch').addEventListener('input', () => {
      $('btnYtSearchClear').classList.toggle('hidden', !$('inputYtSearch').value);
    });
    $('btnYtSearchClear').addEventListener('click', () => {
      $('inputYtSearch').value = '';
      $('btnYtSearchClear').classList.add('hidden');
      closeYtSearchOverlay();
    });
    $('btnCloseYtSearch').addEventListener('click', closeYtSearchOverlay);

    // Custom YouTube URL modal
    $('btnCustomUrl').addEventListener('click', () => {
      $('inputCustomYt').value = '';
      $('inputCustomYtLabel').value = '';
      $('customUrlModal').classList.remove('hidden');
    });
    $('btnCloseUrlModal').addEventListener('click', () => $('customUrlModal').classList.add('hidden'));
    $('btnPlayOnceYt').addEventListener('click', () => {
      const parsed = parseYoutubeInput($('inputCustomYt').value);
      if (!parsed) return alert('無法辨識這組 YouTube 網址，請確認連結格式。');
      const name = $('inputCustomYtLabel').value.trim() || '自訂影片';
      state.customChannel = { id: 'custom', name, ...parsed };
      $('customUrlModal').classList.add('hidden');
      renderChannelBar();
      mountYoutubeIframe();
    });
    $('btnAddAndPlayYt').addEventListener('click', () => {
      const parsed = parseYoutubeInput($('inputCustomYt').value);
      if (!parsed) return alert('無法辨識這組 YouTube 網址，請確認連結格式。');
      if (config.ytChannels.length >= MAX_YT_CHANNELS) {
        return alert('快捷頻道已達 5 個上限！請改用「立即播放」，或到左上角 ⚙️ 設定 →「YouTube」修改／刪除其中一個頻道。');
      }
      const name = $('inputCustomYtLabel').value.trim() || '自訂頻道';
      config.ytChannels.push({ id: `ch_${Date.now()}`, name, ...parsed });
      saveConfig();
      state.customChannel = null;
      state.currentChannelIdx = config.ytChannels.length - 1;
      $('customUrlModal').classList.add('hidden');
      renderChannelBar();
      mountYoutubeIframe();
    });

    // YouTube Premium login modal
    const openYtLoginModal = () => {
      const isStandalone =
        window.navigator.standalone === true ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      $('ytStandaloneWarn').classList.toggle('hidden', !isStandalone);
      $('ytLoginModal').classList.remove('hidden');
    };
    const closeYtLoginModal = () => {
      $('ytLoginModal').classList.add('hidden');
    };
    $('btnYtLogin').addEventListener('click', openYtLoginModal);
    $('btnOpenYtLoginFromSettings').addEventListener('click', () => {
      closeSettingsModal();
      openYtLoginModal();
    });
    $('btnCloseYtLoginModal').addEventListener('click', closeYtLoginModal);
    $('ytLoginModal').addEventListener('click', (e) => {
      if (e.target === $('ytLoginModal')) closeYtLoginModal();
    });
    $('btnReloadYtPlayer').addEventListener('click', () => {
      closeYtLoginModal();
      if (state.mediaMode !== 'youtube') {
        setMediaMode('youtube');
      } else {
        mountYoutubeIframe();
      }
    });

    // Photo controls
    $('btnPhotoOpenSettings').addEventListener('click', () => {
      openSettingsModal(config.gasUrl ? 'photos' : 'gas');
    });
    $('btnPhotoPrev').addEventListener('click', () => { state.photoErrorCount = 0; stepPhoto(-1); });
    $('btnPhotoNext').addEventListener('click', () => { state.photoErrorCount = 0; stepPhoto(1); });

    const togglePhotoMute = () => {
      state.photoVideoMuted = !state.photoVideoMuted;
      if (state.photoActiveVideo) {
        state.photoActiveVideo.muted = state.photoVideoMuted;
        if (!state.photoVideoMuted && !state.photoPaused && state.photoActiveVideo.paused) {
          state.photoActiveVideo.play().catch(() => {});
        }
      }
      syncPhotoMuteButtons();
    };

    $('photoStage').addEventListener('click', (e) => {
      if (e.target.closest('button, a, .photo-empty, .photo-overlay-bar, .photo-overlay-top')) return;
      if (!getActivePhotoList().length) return;
      // 點畫面直接切換暫停／繼續播放，並顯示控制列方便操作
      const nextPaused = !state.photoPaused;
      setPhotoPaused(nextPaused);
      setPhotoControlsVisible(true);
      showResizeToast(nextPaused ? '⏸ 已暫停相簿輪播' : '▶ 繼續相簿輪播', 1200);
    });
    $('photoOverlay').addEventListener('click', (e) => {
      if (e.target.closest('button, a')) setPhotoControlsVisible(true);
    });
    $('btnPhotoPlayPause').addEventListener('click', () => {
      setPhotoPaused(!state.photoPaused);
    });
    $('btnPhotoFav').addEventListener('click', toggleCurrentPhotoFavorite);
    $('btnPhotoOpenGoogle').addEventListener('click', () => setPhotoPaused(true));
    $('btnPhotoNextBatch').addEventListener('click', () => {
      if (state.photoMeta && state.photoMeta.hasMore && state.photoMeta.nextCursor) {
        loadPhotoBatch(state.photoMeta.nextCursor);
      }
    });
    $('btnPhotoFavsModal').addEventListener('click', openPhotoFavsModal);
    $('photoCodeBadge').addEventListener('click', openPhotoFavsModal);
    $('btnClosePhotoFavs').addEventListener('click', closePhotoFavsModal);
    $('btnClosePhotoFavs2').addEventListener('click', closePhotoFavsModal);
    $('photoFavsModal').addEventListener('click', (e) => {
      if (e.target === $('photoFavsModal')) closePhotoFavsModal();
    });
    $('btnPhotoModeAll').addEventListener('click', () => {
      state.photoFavMode = false;
      rebuildPhotoQueue();
      showCurrentPhoto(true);
      syncPhotoFavUI();
      setPhotoJumpStatus('');
    });
    $('btnPhotoModeFavs').addEventListener('click', () => {
      if (!config.favoritePhotos.length) {
        setPhotoJumpStatus('尚未收藏任何精選相片，請先在輪播時按「🤍 收藏」。');
        return;
      }
      state.photoFavMode = true;
      rebuildPhotoQueue();
      showCurrentPhoto(true);
      syncPhotoFavUI();
      closePhotoFavsModal();
      if (state.mediaMode !== 'photos') setMediaMode('photos');
    });
    $('photoJumpForm').addEventListener('submit', (e) => {
      e.preventDefault();
      jumpToPhotoNumber($('inputPhotoJump').value);
    });
    $('btnPhotoMute').addEventListener('click', togglePhotoMute);
    $('btnPhotoShuffle').addEventListener('click', () => {
      config.photoOrder = config.photoOrder === 'shuffle' ? 'sequential' : 'shuffle';
      saveConfig();
      $('btnPhotoShuffle').classList.toggle('active', config.photoOrder === 'shuffle');
      $('btnPhotoShuffle').textContent = config.photoOrder === 'shuffle' ? '🔀 隨機' : '➡️ 依序';
      rebuildPhotoQueue();
      showCurrentPhoto();
    });
    $('btnPhotoFullscreen').addEventListener('click', openFullscreenPhotoFrame);

    // Fullscreen photo overlay controls
    $('photoFrameOverlay').addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      const bar = $('fsTopControls');
      if (!bar) return;
      if (bar.classList.contains('faded')) {
        revealFsControlsTemporarily();
      } else if (!state.photoPaused) {
        clearTimeout(state.fsControlsTimer);
        bar.classList.add('faded');
      }
    });
    $('btnFsPrev').addEventListener('click', () => { stepPhoto(-1); revealFsControlsTemporarily(); });
    $('btnFsNext').addEventListener('click', () => { stepPhoto(1); revealFsControlsTemporarily(); });
    $('btnFsPause').addEventListener('click', () => {
      setPhotoPaused(!state.photoPaused);
      if (!state.photoPaused) revealFsControlsTemporarily();
    });
    $('btnFsFav').addEventListener('click', () => {
      toggleCurrentPhotoFavorite();
      revealFsControlsTemporarily();
    });
    $('btnFsOpenGoogle').addEventListener('click', () => setPhotoPaused(true));
    $('btnFsMute').addEventListener('click', () => {
      togglePhotoMute();
      revealFsControlsTemporarily();
    });
    $('btnFsExit').addEventListener('click', closeFullscreenPhotoFrame);

    // News & Live Info tab controls
    if ($('newsTabSchedule')) {
      $('newsTabSchedule').addEventListener('click', () => {
        state.newsCategory = 'schedule';
        state.newsRotateElapsed = 0;
        setBar($('newsRotateBar'), 0);
        renderNewsList();
      });
    }
    $('newsTabTaiwan').addEventListener('click', () => {
      state.newsCategory = 'taiwan';
      state.newsRotateElapsed = 0;
      setBar($('newsRotateBar'), 0);
      renderNewsList();
    });
    $('newsTabIntl').addEventListener('click', () => {
      state.newsCategory = 'intl';
      state.newsRotateElapsed = 0;
      setBar($('newsRotateBar'), 0);
      renderNewsList();
    });
    $('newsTabBus').addEventListener('click', () => {
      state.newsCategory = 'bus';
      state.newsRotateElapsed = 0;
      setBar($('newsRotateBar'), 0);
      renderNewsList();
      renderBusWidget();
      if (config.gasUrl && (!state.busUpdatedAt || Date.now() - state.busUpdatedAt > 20000)) {
        refreshBusRealtime(true);
      }
    });
    $('btnNewsPause').addEventListener('click', () => {
      state.newsPaused = !state.newsPaused;
      $('btnNewsPause').textContent = state.newsPaused ? '已暫停' : '輪播中';
      $('btnNewsPause').classList.toggle('active', state.newsPaused);
    });
    $('btnCloseNewsModal').addEventListener('click', closeNewsModal);
    $('btnCloseNewsModal2').addEventListener('click', closeNewsModal);
    $('newsModal').addEventListener('click', (e) => {
      if (e.target === $('newsModal')) closeNewsModal();
    });

    // Weather location pills
    $('locPill0').addEventListener('click', () => { state.activeLocIdx = 0; renderWeather(); });
    $('locPill1').addEventListener('click', () => { state.activeLocIdx = 1; renderWeather(); });

    // Calendar nav
    $('btnPrevMonth').addEventListener('click', () => {
      state.calViewMonth--;
      if (state.calViewMonth < 0) { state.calViewMonth = 11; state.calViewYear--; }
      renderCalendar();
    });
    $('btnNextMonth').addEventListener('click', () => {
      state.calViewMonth++;
      if (state.calViewMonth > 11) { state.calViewMonth = 0; state.calViewYear++; }
      renderCalendar();
    });
    $('btnTodayMonth').addEventListener('click', () => {
      const now = new Date();
      state.calViewYear = now.getFullYear();
      state.calViewMonth = now.getMonth();
      state.selectedDateKey = null;
      renderCalendar();
      renderUpcomingEvents();
    });
    $('btnResetDayFilter').addEventListener('click', () => {
      state.selectedDateKey = null;
      renderCalendar();
      renderUpcomingEvents();
    });

    // Top right utilities
    $('btnRefreshNow').addEventListener('click', refreshAllData);
    $('btnNightNow').addEventListener('click', () => {
      state.nightManualOverride = true;
      enterNightStandby();
    });
    $('nightOverlay').addEventListener('click', () => {
      state.nightManualOverride = false;
      state.nightTempWakeUntil = Date.now() + 5 * 60 * 1000;
      exitNightStandby();
    });
    $('btnSettings').addEventListener('click', () => openSettingsModal('gas'));

    // Settings modal events
    $('btnCloseSettings').addEventListener('click', closeSettingsModal);
    $('btnCancelSettings').addEventListener('click', closeSettingsModal);
    $('btnSaveSettings').addEventListener('click', saveSettingsAndApply);
    if ($('btnCheckUpdate')) {
      $('btnCheckUpdate').addEventListener('click', checkAndForceUpdate);
    }
    $('btnResetLayout').addEventListener('click', () => {
      config.layout = { ...DEFAULT_LAYOUT };
      applyLayout();
      saveConfig();
      showResizeToast('已恢復預設比例', 1200);
    });
    $('btnTestGas').addEventListener('click', testGasConnection);
    $('btnSearchCity').addEventListener('click', searchCityForLoc2);
    $('inputSearchCity').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') searchCityForLoc2();
    });

    // Real-time bus widget & picker controls
    if ($('btnBusModeNearby')) {
      $('btnBusModeNearby').addEventListener('click', () => {
        config.busMode = 'nearby';
        state.busActiveWatchFilter = 'all';
        saveConfig();
        renderBusWidget();
        refreshBusRealtime(false);
      });
    }
    if ($('btnBusModeWatch')) {
      $('btnBusModeWatch').addEventListener('click', () => {
        if (!config.busWatches.length) return;
        config.busMode = 'watch';
        state.busActiveWatchFilter = 'all';
        saveConfig();
        renderBusWidget();
        refreshBusRealtime(false);
      });
    }
    if ($('btnBusRefresh')) {
      $('btnBusRefresh').addEventListener('click', () => refreshBusRealtime(false));
    }
    if ($('btnStocksRefresh')) {
      $('btnStocksRefresh').addEventListener('click', () => refreshStocksRealtime(false));
    }
    if ($('btnResetStocks')) {
      $('btnResetStocks').addEventListener('click', () => {
        if ($('setStockWatchlist')) $('setStockWatchlist').value = DEFAULT_STOCK_WATCHLIST_TEXT;
      });
    }
    if ($('btnBusConfig')) {
      $('btnBusConfig').addEventListener('click', () => openSettingsModal('bus'));
    }
    if ($('btnBusPickNearby')) $('btnBusPickNearby').addEventListener('click', () => switchBusPickerTab('nearby'));
    if ($('btnBusPickStop')) $('btnBusPickStop').addEventListener('click', () => switchBusPickerTab('stop'));
    if ($('btnBusPickRoute')) $('btnBusPickRoute').addEventListener('click', () => switchBusPickerTab('route'));
    if ($('btnBusPickerSearch')) $('btnBusPickerSearch').addEventListener('click', runBusPickerSearch);
    if ($('inputBusPicker')) {
      $('inputBusPicker').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runBusPickerSearch();
        }
      });
    }

    // Quick clock mode & watch face toggles
    const toggleClockMode = () => {
      config.clockMode = config.clockMode === 'analog' ? 'digital' : 'analog';
      applyClockAppearance();
      fitClockCardHeight();
      saveConfig();
      showResizeToast(config.clockMode === 'analog' ? '已切換：類比時鐘' : '已切換：數位時鐘', 1300);
    };
    const cycleDigitalFace = () => {
      const idx = DIGITAL_FACES.findIndex((f) => f.id === config.digitalFace);
      const next = DIGITAL_FACES[(idx + 1) % DIGITAL_FACES.length];
      config.digitalFace = next.id;
      saveConfig();
      applyClockAppearance();
      showResizeToast(`數位錶面：${next.name}`, 1300);
    };
    const cycleAnalogFace = () => {
      const idx = ANALOG_FACES.findIndex((f) => f.id === config.analogFace);
      const next = ANALOG_FACES[(idx + 1) % ANALOG_FACES.length];
      config.analogFace = next.id;
      saveConfig();
      applyClockAppearance();
      showResizeToast(`類比錶面：${next.name}`, 1300);
    };
    if ($('btnToggleTheme')) $('btnToggleTheme').addEventListener('click', cycleThemeMode);
    if ($('btnToggleClockMode')) $('btnToggleClockMode').addEventListener('click', toggleClockMode);
    if ($('btnCycleDigitalFace')) $('btnCycleDigitalFace').addEventListener('click', cycleDigitalFace);
    if ($('clockDigits')) $('clockDigits').addEventListener('click', cycleDigitalFace);
    if ($('btnCycleAnalogFace')) $('btnCycleAnalogFace').addEventListener('click', cycleAnalogFace);
    if ($('clockAnalogMount')) $('clockAnalogMount').addEventListener('click', cycleAnalogFace);
    if ($('btnClockSmaller')) $('btnClockSmaller').addEventListener('click', () => adjustClockScale(-0.1));
    if ($('btnClockLarger')) $('btnClockLarger').addEventListener('click', () => adjustClockScale(0.1));
    if ($('btnClockSmallerAnalog')) $('btnClockSmallerAnalog').addEventListener('click', () => adjustClockScale(-0.1));
    if ($('btnClockLargerAnalog')) $('btnClockLargerAnalog').addEventListener('click', () => adjustClockScale(0.1));
    if ($('btnWeatherSmaller')) $('btnWeatherSmaller').addEventListener('click', () => adjustWeatherScale(-0.1));
    if ($('btnWeatherLarger')) $('btnWeatherLarger').addEventListener('click', () => adjustWeatherScale(0.1));
    if ($('btnInfoSmaller')) $('btnInfoSmaller').addEventListener('click', () => adjustInfoScale(-0.1));
    if ($('btnInfoLarger')) $('btnInfoLarger').addEventListener('click', () => adjustInfoScale(0.1));

    // Settings theme mode & solid power-save live preview selector
    if ($('themeModeGroup')) {
      $('themeModeGroup').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-theme-mode]');
        if (!btn) return;
        pendingThemeMode = normalizeThemeMode(btn.dataset.themeMode);
        syncThemeSettingsUI();
        applyTheme(pendingThemeMode, true);
      });
    }
    if ($('setSolidPowerSave')) {
      $('setSolidPowerSave').addEventListener('change', (e) => {
        pendingSolidPowerSave = !!e.target.checked;
        applySurfaceMode(pendingSolidPowerSave);
        syncGlassIntensitySettingsUI();
      });
    }
    if ($('setGlassIntensity')) {
      let tuningTimer = null;
      const enterGlassTunePreview = () => {
        clearTimeout(tuningTimer);
        if (document.body && document.body.classList) document.body.classList.add('is-tuning-glass');
      };
      const exitGlassTunePreviewSoon = () => {
        clearTimeout(tuningTimer);
        tuningTimer = setTimeout(() => {
          if (document.body && document.body.classList) document.body.classList.remove('is-tuning-glass');
        }, 450);
      };
      $('setGlassIntensity').addEventListener('pointerdown', enterGlassTunePreview);
      $('setGlassIntensity').addEventListener('pointerup', exitGlassTunePreviewSoon);
      $('setGlassIntensity').addEventListener('pointercancel', exitGlassTunePreviewSoon);
      $('setGlassIntensity').addEventListener('change', exitGlassTunePreviewSoon);
      $('setGlassIntensity').addEventListener('input', (e) => {
        enterGlassTunePreview();
        pendingGlassIntensity = normalizeGlassIntensity(parseInt(e.target.value, 10));
        if (pendingSolidPowerSave && pendingGlassIntensity > 0) {
          pendingSolidPowerSave = false;
          if ($('setSolidPowerSave')) $('setSolidPowerSave').checked = false;
          applySurfaceMode(false);
        }
        applyGlassIntensity(pendingGlassIntensity);
        syncGlassIntensitySettingsUI();
      });
    }
    if ($('glassIntensityPresets')) {
      $('glassIntensityPresets').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-gint]');
        if (!btn) return;
        const pct = normalizeGlassIntensity(parseInt(btn.dataset.gint, 10));
        pendingGlassIntensity = pct;
        if (pendingSolidPowerSave && pct > 0) {
          pendingSolidPowerSave = false;
          if ($('setSolidPowerSave')) $('setSolidPowerSave').checked = false;
          applySurfaceMode(false);
        }
        applyGlassIntensity(pct);
        syncGlassIntensitySettingsUI();
      });
    }
    if ($('glassBgPresets')) {
      $('glassBgPresets').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-bg-preset]');
        if (!btn) return;
        pendingGlassBgPreset = normalizeGlassBgPreset(btn.dataset.bgPreset);
        applyGlassBackground(pendingGlassBgPreset, pendingGlassBgCustomUrl);
        syncGlassBgSettingsUI();
      });
    }
    if ($('glassVideoPresets')) {
      $('glassVideoPresets').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-bg-video]');
        if (!btn) return;
        const url = btn.dataset.bgVideo || '';
        const label = btn.dataset.bgLabel || '動態影片';
        pendingGlassBgCustomUrl = url;
        pendingGlassBgPreset = 'custom';
        if ($('inputGlassBgUrl')) $('inputGlassBgUrl').value = url;
        applyGlassBackground(pendingGlassBgPreset, pendingGlassBgCustomUrl);
        syncGlassBgSettingsUI(`已選用「${label}（動態影片背景）」，按右下角「儲存設定並更新」即保存。`);
      });
    }
    if ($('btnApplyGlassBgUrl')) {
      $('btnApplyGlassBgUrl').addEventListener('click', () => {
        const raw = $('inputGlassBgUrl') ? $('inputGlassBgUrl').value.trim() : '';
        if (!/^https?:\/\//i.test(raw)) {
          syncGlassBgSettingsUI('請輸入正確的 https:// 或 http:// 圖片網址。');
          return;
        }
        pendingGlassBgCustomUrl = raw;
        pendingGlassBgPreset = 'custom';
        applyGlassBackground(pendingGlassBgPreset, pendingGlassBgCustomUrl);
        syncGlassBgSettingsUI('已套用自訂圖片網址，按右下角「儲存設定並更新」即保存。');
      });
    }
    if ($('inputGlassBgFile')) {
      $('inputGlassBgFile').addEventListener('change', (e) => {
        const file = e.target && e.target.files && e.target.files[0];
        if (!file) return;
        if (!file.type || !file.type.startsWith('image/')) {
          syncGlassBgSettingsUI('請選擇圖片檔案（JPG / PNG / WebP）。');
          return;
        }
        syncGlassBgSettingsUI('正在壓縮圖片以節省儲存空間…');
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            try {
              const maxW = 1280;
              const scale = img.width > maxW ? (maxW / img.width) : 1;
              const w = Math.max(1, Math.round(img.width * scale));
              const h = Math.max(1, Math.round(img.height * scale));
              const canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0, w, h);
              const compressed = canvas.toDataURL('image/jpeg', 0.78);
              pendingGlassBgCustomUrl = compressed;
              pendingGlassBgPreset = 'custom';
              applyGlassBackground(pendingGlassBgPreset, pendingGlassBgCustomUrl);
              syncGlassBgSettingsUI(`已載入圖片（${w}×${h}），按右下角「儲存設定並更新」即保存。`);
            } catch {
              syncGlassBgSettingsUI('圖片處理失敗，請改用較小檔案或貼上圖片網址。');
            }
          };
          img.onerror = () => syncGlassBgSettingsUI('無法讀取這張圖片，請換一張試試。');
          img.src = String(reader.result || '');
        };
        reader.onerror = () => syncGlassBgSettingsUI('檔案讀取失敗。');
        reader.readAsDataURL(file);
        e.target.value = '';
      });
    }
    if ($('btnClearGlassBg')) {
      $('btnClearGlassBg').addEventListener('click', () => {
        pendingGlassBgCustomUrl = '';
        pendingGlassBgPreset = 'weather';
        if ($('inputGlassBgUrl')) $('inputGlassBgUrl').value = '';
        applyGlassBackground(pendingGlassBgPreset, '');
        syncGlassBgSettingsUI('已恢復「自動天氣山水」背景，按右下角「儲存設定並更新」即保存。');
      });
    }

    // Settings clock mode picker buttons
    if ($('btnSetClockDigital')) {
      $('btnSetClockDigital').addEventListener('click', () => {
        pendingClockMode = 'digital';
        renderClockFacePicker();
      });
    }
    if ($('btnSetClockAnalog')) {
      $('btnSetClockAnalog').addEventListener('click', () => {
        pendingClockMode = 'analog';
        renderClockFacePicker();
      });
    }
    if ($('setClockScale')) {
      $('setClockScale').addEventListener('input', (e) => {
        const pct = parseInt(e.target.value, 10);
        pendingClockScale = normalizeClockScale((Number.isFinite(pct) ? pct : 115) / 100);
        syncClockScaleSettingsUI();
        applyClockScaleVar(pendingClockScale);
      });
    }
    if ($('clockScalePresets')) {
      $('clockScalePresets').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-cscale]');
        if (!btn) return;
        pendingClockScale = normalizeClockScale(parseFloat(btn.dataset.cscale));
        syncClockScaleSettingsUI();
        applyClockScaleVar(pendingClockScale);
      });
    }
    if ($('setWeatherScale')) {
      $('setWeatherScale').addEventListener('input', (e) => {
        const pct = parseInt(e.target.value, 10);
        pendingWeatherScale = normalizePanelScale((Number.isFinite(pct) ? pct : 115) / 100, DEFAULT_CONFIG.weatherScale);
        syncWeatherScaleSettingsUI();
        applyWeatherScaleVar(pendingWeatherScale);
      });
    }
    if ($('weatherScalePresets')) {
      $('weatherScalePresets').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-wscale]');
        if (!btn) return;
        pendingWeatherScale = normalizePanelScale(parseFloat(btn.dataset.wscale), DEFAULT_CONFIG.weatherScale);
        syncWeatherScaleSettingsUI();
        applyWeatherScaleVar(pendingWeatherScale);
      });
    }
    if ($('setInfoScale')) {
      $('setInfoScale').addEventListener('input', (e) => {
        const pct = parseInt(e.target.value, 10);
        pendingInfoScale = normalizePanelScale((Number.isFinite(pct) ? pct : 115) / 100, DEFAULT_CONFIG.infoScale);
        syncInfoScaleSettingsUI();
        applyInfoScaleVar(pendingInfoScale);
      });
    }
    if ($('infoScalePresets')) {
      $('infoScalePresets').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-iscale]');
        if (!btn) return;
        pendingInfoScale = normalizePanelScale(parseFloat(btn.dataset.iscale), DEFAULT_CONFIG.infoScale);
        syncInfoScaleSettingsUI();
        applyInfoScaleVar(pendingInfoScale);
      });
    }

    // Settings YouTube channel editor buttons (max 5)
    if ($('btnYtEditorSubmit')) $('btnYtEditorSubmit').addEventListener('click', submitYtChannelEditor);
    if ($('btnYtEditorCancel')) {
      $('btnYtEditorCancel').addEventListener('click', () => {
        editingYtIdx = -1;
        if ($('inputYtChName')) $('inputYtChName').value = '';
        if ($('inputYtChSource')) $('inputYtChSource').value = '';
        setYtEditorFeedback('');
        syncYtEditorUI();
      });
    }
    if ($('inputYtChSource')) {
      $('inputYtChSource').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitYtChannelEditor();
        }
      });
    }

    $('btnResetYtChannels').addEventListener('click', () => {
      pendingChannels = structuredCloneSafe(DEFAULT_CHANNELS).slice(0, MAX_YT_CHANNELS);
      editingYtIdx = -1;
      if ($('inputYtChName')) $('inputYtChName').value = '';
      if ($('inputYtChSource')) $('inputYtChSource').value = '';
      setYtEditorFeedback('已恢復預設 5 個頻道，按右下角「儲存設定並更新」即套用。');
      renderYtSettingsList();
    });
    document.querySelectorAll('.s-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchSettingsTab(btn.dataset.stab));
    });

    // Keep compact adaptation accurate on viewport resize
    window.addEventListener('resize', applyLayout);

    // Event delegation（避免每次重繪重複註冊 listener，消除閉包與記憶體累積）
    if ($('ytChannelBar')) {
      $('ytChannelBar').addEventListener('click', (e) => {
        const btn = e.target.closest('.ch-btn[data-ch-idx]');
        if (!btn) return;
        const idx = parseInt(btn.dataset.chIdx, 10);
        state.customChannel = null;
        state.currentChannelIdx = idx;
        closeYtSearchOverlay();
        renderChannelBar();
        mountYoutubeIframe();
      });
    }
    if ($('newsList')) {
      $('newsList').addEventListener('click', (e) => {
        const el = e.target.closest('.news-item[data-news-idx]');
        if (!el) return;
        const idx = parseInt(el.dataset.newsIdx, 10);
        const items = state.newsItems[state.newsCategory] || [];
        if (items[idx]) openNewsModal(items[idx]);
      });
    }
    if ($('calGrid')) {
      $('calGrid').addEventListener('click', (e) => {
        const btn = e.target.closest('.cal-cell[data-date]');
        if (!btn) return;
        const dk = btn.dataset.date;
        state.selectedDateKey = state.selectedDateKey === dk ? null : dk;
        renderCalendar();
        renderUpcomingEvents();
        if (state.selectedDateKey && state.newsCategory !== 'schedule') {
          state.newsCategory = 'schedule';
          state.newsRotateElapsed = 0;
          setBar($('newsRotateBar'), 0);
          renderNewsList();
        }
      });
    }
    if ($('eventsList')) {
      $('eventsList').addEventListener('click', (e) => {
        const el = e.target.closest('.event-item[data-ev-idx]');
        if (!el) return;
        const idx = parseInt(el.dataset.evIdx, 10);
        const ev = state.renderedEvents[idx];
        if (ev && ev.type === 'family') openEventDetailModal(ev);
      });
    }
    if ($('busStopBar')) {
      $('busStopBar').addEventListener('click', (e) => {
        const filterBtn = e.target.closest('[data-bw-filter]');
        if (filterBtn) {
          state.busActiveWatchFilter = filterBtn.dataset.bwFilter;
          renderBusWidget();
          return;
        }
        const stopBtn = e.target.closest('[data-bus-sid]');
        if (stopBtn) {
          state.busActiveStopId = stopBtn.dataset.busSid;
          renderBusWidget();
          refreshBusRealtime(false);
        }
      });
    }
    if ($('busList')) {
      $('busList').addEventListener('click', (e) => {
        if (e.target.closest('#btnBusSetupGas')) openSettingsModal('gas');
      });
    }

    // Calendar Add Event & Detail modals
    if ($('btnAddEvent')) $('btnAddEvent').addEventListener('click', openAddEventModal);
    if ($('btnCloseAddEvent')) $('btnCloseAddEvent').addEventListener('click', closeAddEventModal);
    if ($('btnCancelAddEvent')) $('btnCancelAddEvent').addEventListener('click', closeAddEventModal);
    if ($('addEventModal')) {
      $('addEventModal').addEventListener('click', (e) => {
        if (e.target === $('addEventModal')) closeAddEventModal();
      });
    }
    if ($('btnAddEventGoGas')) {
      $('btnAddEventGoGas').addEventListener('click', () => {
        closeAddEventModal();
        openSettingsModal('gas');
      });
    }
    if ($('inputEventAllDay')) {
      $('inputEventAllDay').addEventListener('change', (e) => {
        syncEventReminderOptions(!!e.target.checked);
      });
    }
    if ($('inputEventHighlight')) {
      $('inputEventHighlight').addEventListener('change', syncEventColorSwatches);
    }
    if ($('eventColorPicker')) {
      $('eventColorPicker').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ev-color]');
        if (!btn) return;
        state.selectedEventColor = btn.dataset.evColor;
        syncEventColorSwatches();
      });
    }
    if ($('addEventForm')) {
      $('addEventForm').addEventListener('submit', submitAddEvent);
    }
    if ($('btnCloseEventDetail')) $('btnCloseEventDetail').addEventListener('click', closeEventDetailModal);
    if ($('btnCloseEventDetail2')) $('btnCloseEventDetail2').addEventListener('click', closeEventDetailModal);
    if ($('eventDetailModal')) {
      $('eventDetailModal').addEventListener('click', (e) => {
        if (e.target === $('eventDetailModal')) closeEventDetailModal();
      });
    }
    if ($('btnDeleteEvent')) $('btnDeleteEvent').addEventListener('click', deleteSelectedEvent);

    // Re-request wake lock when returning to tab
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock();
      }
    });
  }

  let initialized = false;
  const activeIntervals = [];
  let frameRafId = 0;
  let frameLoopFn = null;
  let systemThemeMq = null;
  let systemThemeHandler = null;

  function cleanupResources() {
    initialized = false;
    stopAllAlbumVideos();
    releasePhotoPreload();
    releasePhotoLayerImages(true);
    clearTimeout(state.photoControlsTimer);
    clearTimeout(state.fsControlsTimer);
    clearTimeout(state.deleteConfirmTimer);
    if (frameRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frameRafId);
      frameRafId = 0;
    }
    while (activeIntervals.length) {
      clearInterval(activeIntervals.pop());
    }
    if (systemThemeMq && systemThemeHandler) {
      try {
        if (typeof systemThemeMq.removeEventListener === 'function') {
          systemThemeMq.removeEventListener('change', systemThemeHandler);
        } else if (typeof systemThemeMq.removeListener === 'function') {
          systemThemeMq.removeListener(systemThemeHandler);
        }
      } catch {}
      systemThemeMq = null;
      systemThemeHandler = null;
    }
    if (wakeLockSentinel && typeof wakeLockSentinel.release === 'function') {
      try { wakeLockSentinel.release(); } catch {}
      wakeLockSentinel = null;
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    // Sync initial theme, surface mode, glass intensity, background & photo control labels
    applyTheme(config.themeMode, false);
    applyGlassIntensity(config.glassIntensity);
    applyGlassBackground(config.glassBgPreset, config.glassBgCustomUrl);
    applySurfaceMode(config.solidPowerSave);
    applyWeatherScaleVar(config.weatherScale);
    applyInfoScaleVar(config.infoScale);
    if (window.matchMedia) {
      try {
        systemThemeMq = window.matchMedia('(prefers-color-scheme: light)');
        systemThemeHandler = () => {
          if (normalizeThemeMode(config.themeMode) === 'system') {
            applyTheme('system', true);
            syncThemeSettingsUI();
          }
        };
        if (systemThemeMq && typeof systemThemeMq.addEventListener === 'function') {
          systemThemeMq.addEventListener('change', systemThemeHandler);
        } else if (systemThemeMq && typeof systemThemeMq.addListener === 'function') {
          systemThemeMq.addListener(systemThemeHandler);
        }
      } catch {}
    }
    $('photoIntervalLabel').textContent = `${config.photoInterval}秒`;
    $('btnPhotoShuffle').classList.toggle('active', config.photoOrder === 'shuffle');
    $('btnPhotoShuffle').textContent = config.photoOrder === 'shuffle' ? '🔀 隨機' : '➡️ 依序';
    syncPhotoFavUI();
    setPhotoPaused(false);

    applyLayout();
    initResizers();
    bindEvents();
    renderChannelBar();
    renderStocksTable();
    renderCalendar();
    renderUpcomingEvents();
    renderNewsList();
    renderBusWidget();
    syncClockWeatherBanner();
    applyClockAppearance();
    checkNightStandbySchedule();
    setMediaMode(config.lastMediaMode || 'photos', false);
    refreshAllData();
    requestWakeLock();

    // 1-second clock heartbeat
    activeIntervals.push(setInterval(tickClock, 500));

    // 進度條與類比時鐘連續平滑指針共用單一 requestAnimationFrame 迴圈（含例外隔離，單次錯誤絕不會終止輪播）
    const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    let lastFrame = nowMs();
    state.lastFrameWallMs = Date.now();
    const frameLoop = (ts) => {
      const curTs = typeof ts === 'number' ? ts : nowMs();
      const dt = Math.min(2000, Math.max(0, curTs - lastFrame));
      lastFrame = curTs;
      state.lastFrameWallMs = Date.now();
      try {
        if (!document.hidden) {
          try { tickAnalogSweep(); } catch (err) { console.warn('analog sweep error:', err); }
          try { tickNewsRotate(dt); } catch (err) { console.warn('news tick error:', err); }
          try { tickPhotoSlideshow(dt); } catch (err) { console.warn('photo tick error:', err); }
        }
      } finally {
        if (initialized && typeof requestAnimationFrame === 'function') {
          frameRafId = requestAnimationFrame(frameLoop);
        } else {
          frameRafId = 0;
        }
      }
    };
    frameLoopFn = frameLoop;
    if (typeof requestAnimationFrame === 'function') {
      frameRafId = requestAnimationFrame(frameLoop);
    } else {
      activeIntervals.push(setInterval(() => frameLoop(nowMs()), 100));
    }

    // 15-second night standby check
    activeIntervals.push(setInterval(checkNightStandbySchedule, 15 * 1000));

    // 2-minute gentle burn-in drift in night standby
    activeIntervals.push(setInterval(driftNightClock, 2 * 60 * 1000));

    // 60-second real-time bus sync（僅於公車頁籤啟用且非夜間／隱藏分頁時輪詢，節省配額與記憶體）
    activeIntervals.push(setInterval(() => {
      if (state.newsCategory === 'bus' && !state.nightActive && !document.hidden && config.gasUrl) {
        refreshBusRealtime(true);
      }
    }, BUS_REFRESH_INTERVAL_MS));

    // 25-second optional tab switcher (only switches Stocks <-> Photos when explicitly enabled; never interrupts playing video)
    activeIntervals.push(setInterval(() => {
      if (!state.mediaRotateEnabled || state.nightActive || document.hidden) return;
      if (state.mediaMode === 'youtube' || state.photoFullscreen || state.photoPaused) return;
      if (state.mediaMode === 'photos' && state.photoActiveVideo && !state.photoActiveVideo.paused) return;
      state.mediaRotateElapsed += 5000;
      if (state.mediaRotateElapsed >= 25000) {
        state.mediaRotateElapsed = 0;
        setMediaMode(state.mediaMode === 'stocks' ? 'photos' : 'stocks', false);
      }
    }, 5000));

    // 2-minute live stocks sync (when stocks pane visible & awake)
    activeIntervals.push(setInterval(() => {
      if (state.mediaMode === 'stocks' && !state.nightActive && !document.hidden && config.gasUrl) {
        refreshStocksRealtime(true);
      }
    }, STOCKS_REFRESH_INTERVAL_MS));

    // 10-minute full cloud data sync
    activeIntervals.push(setInterval(refreshAllData, REFRESH_INTERVAL_MS));

    // 離開頁面時釋放影片、預載物件、計時器與 Wake Lock
    window.addEventListener('pagehide', cleanupResources);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
