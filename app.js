/**
 * 家庭數位看板核心邏輯
 * - 專為 iPad Pro 10.5 吋橫向 (1112×834 / iPadOS 17 Safari & PWA 全螢幕) 最佳化
 * - 每 10 分鐘自動同步：雙地點三天天氣 (Open-Meteo) + 家庭日曆／即時新聞／家庭相簿 (GAS 私密 API)
 */

(() => {
  'use strict';

  const REFRESH_INTERVAL_MS = 10 * 60 * 1000; // 10 分鐘
  const NEWS_ROTATE_MS = 15 * 1000;           // 15 秒輪播新聞分類
  const STORAGE_KEY = 'family_dashboard_config_v1';

  const DEFAULT_CHANNELS = [
    { id: 'pts',  name: '公視 24H 直播',  type: 'live_channel', value: 'UCXgIO9jJVsX5_2ideiSkfvA' },
    { id: 'tvbs', name: 'TVBS 新聞 24H',  type: 'live_channel', value: 'UC5nwNW4KdC0SzrhF9BXEYOQ' },
    { id: 'sisy', name: '文茜的世界周報', type: 'playlist',     value: 'UU6ebRQXZfOLrKALxwUh84Sg' },
    { id: 'lofi', name: 'Lo-Fi 輕音樂',   type: 'live_channel', value: 'UCSJ4gkVC6NrvII8umztf0Ow' },
    { id: 'kids', name: '親子兒歌精選',   type: 'playlist',     value: 'PLGCqH7DrUAe9EiXTdHIUymkqTEVqGMHuE' }
  ];

  const DEFAULT_LAYOUT = {
    colLeftPct: 34,
    leftTopPct: 39,
    rightTopPct: 70
  };

  const DEFAULT_CONFIG = {
    gasUrl: '',
    gasToken: '',
    useGps: true,
    loc1Fallback: { name: '新北永和', lat: 25.0080, lon: 121.5150 },
    loc2: { name: '桃園龜山', lat: 25.0422, lon: 121.3755 },
    photoAlbumsText: '',        // Google 相簿共享連結（一行一個）
    photoInterval: 20,          // seconds
    photoOrder: 'shuffle',      // 'shuffle' | 'sequential'
    nightEnabled: true,
    nightStart: '23:00',
    nightEnd: '06:30',
    layout: { ...DEFAULT_LAYOUT },
    ytChannels: DEFAULT_CHANNELS
  };

  // ==================== STATE ====================
  let config = loadConfig();

  const state = {
    mediaMode: 'youtube',        // 'youtube' | 'photos'
    theaterMode: false,
    currentChannelIdx: 0,
    customChannel: null,
    ytMuted: true,
    ytPausedBySystem: false,

    // Weather
    activeLocIdx: 0,             // 0 = current/GPS, 1 = custom loc2
    loc1: { ...config.loc1Fallback, isGps: false },
    weatherData: [null, null],

    // News
    newsCategory: 'taiwan',      // 'taiwan' | 'intl'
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

    // Photos
    photos: [],                  // [{ id, url, title, album, date, source }]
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

    // Night standby
    nightActive: false,
    nightManualOverride: false,
    nightTempWakeUntil: 0,

    // Sync
    nextRefreshAt: Date.now() + REFRESH_INTERVAL_MS
  };

  // ==================== DOM HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n * 10) / 10));
  }

  function normalizeLayout(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      colLeftPct: clampNumber(src.colLeftPct, 26, 52, DEFAULT_LAYOUT.colLeftPct),
      leftTopPct: clampNumber(src.leftTopPct, 28, 56, DEFAULT_LAYOUT.leftTopPct),
      rightTopPct: clampNumber(src.rightTopPct, 42, 82, DEFAULT_LAYOUT.rightTopPct)
    };
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredCloneSafe(DEFAULT_CONFIG);
      const parsed = JSON.parse(raw);
      const migratedAlbums =
        parsed.photoAlbumsText ||
        (parsed.photoSharedUrl ? String(parsed.photoSharedUrl).trim() : '');
      return {
        ...structuredCloneSafe(DEFAULT_CONFIG),
        ...parsed,
        photoAlbumsText: migratedAlbums,
        layout: normalizeLayout(parsed.layout),
        loc1Fallback: { ...DEFAULT_CONFIG.loc1Fallback, ...(parsed.loc1Fallback || {}) },
        loc2: { ...DEFAULT_CONFIG.loc2, ...(parsed.loc2 || {}) },
        ytChannels: Array.isArray(parsed.ytChannels) && parsed.ytChannels.length
          ? parsed.ytChannels
          : structuredCloneSafe(DEFAULT_CHANNELS)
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

  // ==================== CLOCK & LUNAR DATE ====================
  const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
  let lastDateKeyRendered = '';

  function tickClock() {
    const now = new Date();
    const hm = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    const sec = `:${pad2(now.getSeconds())}`;

    $('clockHM').textContent = hm;
    $('clockSec').textContent = sec;
    $('fsClock').textContent = hm;
    $('nightClock').textContent = hm;

    const key = toDateKey(now);
    if (key !== lastDateKeyRendered) {
      lastDateKeyRendered = key;
      const wd = WEEKDAYS_ZH[now.getDay()];
      const greg = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日（${wd}）`;
      const lunar = window.getLunarFull ? window.getLunarFull(now) : '';
      $('dateGregorian').textContent = greg;
      $('dateLunar').textContent = lunar;
      $('nightDate').textContent = `${now.getMonth() + 1}月${now.getDate()}日（${wd}）${lunar ? ' · ' + lunar : ''}`;

      const hol = window.TW_HOLIDAYS && window.TW_HOLIDAYS[key];
      const badge = $('todayHolidayBadge');
      if (hol) {
        badge.textContent = hol.name;
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }

      // 跨日自動重繪月曆與夜間待機資訊
      renderCalendar();
      renderUpcomingEvents();
      renderNightStandbyInfo();
    }

    updateFsMeta(now);
    updateSyncCountdownText();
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
      `&current=temperature_2m,apparent_temperature,weather_code,precipitation_probability` +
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

    bar.querySelectorAll('.ch-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.chIdx, 10);
        state.customChannel = null;
        state.currentChannelIdx = idx;
        closeYtSearchOverlay();
        renderChannelBar();
        mountYoutubeIframe();
      });
    });
  }

  function closeYtSearchOverlay() {
    const ov = $('ytSearchOverlay');
    if (ov) ov.classList.add('hidden');
  }

  async function runYoutubeSearch(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return;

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
      mount.innerHTML = '';
      return;
    }
    const ch = getActiveChannel();
    if (!ch) return;

    const src = buildYtEmbedUrl(ch);
    state.ytMuted = true;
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
    $('ytPlayerMount').innerHTML = '';
    $('btnUnmute').classList.add('hidden');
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

  function setMediaMode(mode) {
    state.mediaMode = mode;
    const isYt = mode === 'youtube';

    $('tabYoutube').classList.toggle('active', isYt);
    $('tabYoutube').setAttribute('aria-selected', String(isYt));
    $('tabPhotos').classList.toggle('active', !isYt);
    $('tabPhotos').setAttribute('aria-selected', String(!isYt));

    $('ytHeaderActions').classList.toggle('hidden', !isYt);
    $('photoHeaderActions').classList.toggle('hidden', isYt);
    $('youtubePane').classList.toggle('hidden', !isYt);
    $('photoPane').classList.toggle('hidden', isYt);

    if (isYt) {
      stopAllAlbumVideos();
      mountYoutubeIframe();
    } else {
      closeYtSearchOverlay();
      unmountYoutubeIframe();
      if (state.photos.length) {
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

  function stopVideoElement(videoEl) {
    if (!videoEl) return;
    videoEl.onplaying = null;
    videoEl.ontimeupdate = null;
    videoEl.onended = null;
    videoEl.onerror = null;
    try {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    } catch {}
    videoEl.classList.add('hidden');
  }

  function stopAllAlbumVideos() {
    clearTimeout(state.photoVideoLoadTimer);
    clearTimeout(state.photoVideoEndTimer);
    state.photoVideoLoadTimer = null;
    state.photoVideoEndTimer = null;
    stopVideoElement($('photoVideo'));
    stopVideoElement($('fsPhotoVideo'));
    state.photoActiveVideo = null;
    syncPhotoMuteButtons();
  }

  function playAlbumVideoItem(item, token) {
    const candidates = Array.isArray(item.videoUrls)
      ? item.videoUrls.filter((u) => typeof u === 'string' && u.length > 0)
      : [];
    if (!candidates.length) return false;

    const targetVideo = state.photoFullscreen ? $('fsPhotoVideo') : $('photoVideo');
    const otherVideo = state.photoFullscreen ? $('photoVideo') : $('fsPhotoVideo');
    if (!targetVideo) return false;
    stopVideoElement(otherVideo);

    state.photoActiveVideo = targetVideo;
    syncPhotoMuteButtons();

    const trySource = (idx) => {
      if (token !== state.photoPlayToken) return;
      if (idx >= candidates.length) {
        // 所有影片串流來源皆失敗時，保留靜態封面並退回一般輪播計時
        stopAllAlbumVideos();
        state.photoElapsed = 0;
        return;
      }

      clearTimeout(state.photoVideoLoadTimer);
      targetVideo.onplaying = null;
      targetVideo.ontimeupdate = null;
      targetVideo.onended = null;
      targetVideo.onerror = null;

      targetVideo.playsInline = true;
      targetVideo.setAttribute('playsinline', '');
      targetVideo.setAttribute('webkit-playsinline', '');
      targetVideo.muted = state.photoVideoMuted;
      targetVideo.loop = false;
      targetVideo.src = candidates[idx];

      state.photoVideoLoadTimer = setTimeout(() => {
        if (token !== state.photoPlayToken) return;
        if (targetVideo.readyState < 3 && !targetVideo.paused) return;
        if (targetVideo.readyState < 3) {
          trySource(idx + 1);
        }
      }, 7000);

      targetVideo.onplaying = () => {
        if (token !== state.photoPlayToken) return;
        clearTimeout(state.photoVideoLoadTimer);
        state.photoErrorCount = 0;
        targetVideo.classList.remove('hidden');
        if (state.photoPaused) {
          targetVideo.pause();
        }
      };

      targetVideo.ontimeupdate = () => {
        if (token !== state.photoPlayToken) return;
        if (targetVideo.duration > 0 && Number.isFinite(targetVideo.duration)) {
          const pct = Math.min(100, (targetVideo.currentTime / targetVideo.duration) * 100);
          $('photoProgressBar').style.width = `${pct}%`;
        }
      };

      targetVideo.onended = () => {
        if (token !== state.photoPlayToken) return;
        clearTimeout(state.photoVideoLoadTimer);
        $('photoProgressBar').style.width = '100%';
        const settleMs = item.mediaType === 'motion' ? 600 : 300;
        state.photoVideoEndTimer = setTimeout(() => {
          if (token !== state.photoPlayToken || state.photoPaused || state.nightActive) return;
          if (state.photoQueue.length > 1) {
            stepPhoto(1);
          } else {
            targetVideo.currentTime = 0;
            targetVideo.play().catch(() => {});
          }
        }, settleMs);
      };

      targetVideo.onerror = () => {
        if (token !== state.photoPlayToken) return;
        clearTimeout(state.photoVideoLoadTimer);
        trySource(idx + 1);
      };

      try {
        targetVideo.load();
        const playPromise = targetVideo.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            if (token !== state.photoPlayToken) return;
            // 若瀏覽器阻擋有聲自動播放，自動降回靜音再試一次
            if (!state.photoVideoMuted) {
              state.photoVideoMuted = true;
              targetVideo.muted = true;
              syncPhotoMuteButtons();
              targetVideo.play().catch(() => trySource(idx + 1));
            }
          });
        }
      } catch {
        trySource(idx + 1);
      }
    };

    trySource(0);
    return true;
  }

  function rebuildPhotoQueue() {
    const indices = state.photos.map((_, i) => i);
    if (config.photoOrder === 'shuffle') {
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
    }
    state.photoQueue = indices;
    state.photoPos = 0;
  }

  function preloadNextPhoto() {
    if (state.photoQueue.length < 2) return;
    const nextPos = (state.photoPos + 1) % state.photoQueue.length;
    const nextPhoto = state.photos[state.photoQueue[nextPos]];
    if (nextPhoto && nextPhoto.url) {
      const img = new Image();
      img.src = nextPhoto.url;
    }
  }

  function renderPhotoEmptyState() {
    stopAllAlbumVideos();
    const empty = $('photoEmptyState');
    const cap = $('photoCaptionBar');
    $('photoCounter').textContent = '0 / 0';
    empty.classList.remove('hidden');
    cap.classList.add('hidden');
  }

  function showCurrentPhoto(immediate = false) {
    const token = ++state.photoPlayToken;
    stopAllAlbumVideos();
    $('photoProgressBar').style.width = '0%';
    state.photoElapsed = 0;

    if (!state.photos.length) {
      renderPhotoEmptyState();
      return;
    }
    $('photoEmptyState').classList.add('hidden');
    $('photoCaptionBar').classList.remove('hidden');

    if (!state.photoQueue.length) rebuildPhotoQueue();
    const photo = state.photos[state.photoQueue[state.photoPos]];
    $('photoCounter').textContent = `${state.photoPos + 1} / ${state.photoQueue.length}`;

    const src = photo && photo.url ? photo.url : '';
    if (!src) {
      if (state.photoQueue.length > 1 && state.photoErrorCount < Math.min(5, state.photoQueue.length)) {
        state.photoErrorCount++;
        stepPhoto(1);
      }
      return;
    }

    const baseAlbum = photo.album || photo.title || 'Google 相簿';
    const captionStr = photo.date ? `${baseAlbum} · ${photo.date}` : baseAlbum;
    $('photoCaptionText').textContent = captionStr;
    $('photoSourceTag').textContent = 'Google 相簿';
    $('fsCaption').textContent = captionStr;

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
      immediate
    );
    if (state.photoFullscreen) {
      applyPhotoToDualLayer(
        $('fsPhotoLayerA'),
        $('fsPhotoLayerB'),
        'fsLayerToggle',
        src,
        immediate
      );
    }

    if (isPlayableMedia && !state.nightActive && (state.mediaMode === 'photos' || state.photoFullscreen)) {
      playAlbumVideoItem(photo, token);
    }

    preloadNextPhoto();
  }

  function applyPhotoToDualLayer(layerA, layerB, toggleKey, src, immediate) {
    state[toggleKey] = !state[toggleKey];
    const incoming = state[toggleKey] ? layerA : layerB;
    const outgoing = state[toggleKey] ? layerB : layerA;

    const bg = incoming.querySelector('.photo-bg');
    const fg = incoming.querySelector('.photo-fg');
    fg.classList.remove('kenburns');

    const activate = () => {
      state.photoErrorCount = 0;
      incoming.classList.add('active');
      outgoing.classList.remove('active');
      requestAnimationFrame(() => fg.classList.add('kenburns'));
    };

    fg.onerror = () => {
      console.warn('相片載入失敗，嘗試下一張：', src);
      if (state.photoActiveVideo) return;
      if (state.photoQueue.length > 1 && state.photoErrorCount < Math.min(5, state.photoQueue.length)) {
        state.photoErrorCount++;
        stepPhoto(1);
      }
    };

    bg.src = src;
    fg.onload = activate;
    fg.src = src;
    if (immediate || (fg.complete && fg.naturalWidth > 0)) activate();
  }

  function stepPhoto(delta) {
    if (!state.photoQueue.length) return;
    state.photoPos = (state.photoPos + delta + state.photoQueue.length) % state.photoQueue.length;
    state.photoElapsed = 0;
    showCurrentPhoto();
  }

  function openFullscreenPhotoFrame() {
    if (!state.photos.length) {
      openSettingsModal('photos');
      return;
    }
    state.photoFullscreen = true;
    $('photoFrameOverlay').classList.remove('hidden');
    if (state.mediaMode === 'youtube') unmountYoutubeIframe();
    showCurrentPhoto(true);
    revealFsControlsTemporarily();
  }

  function closeFullscreenPhotoFrame() {
    state.photoFullscreen = false;
    stopVideoElement($('fsPhotoVideo'));
    $('photoFrameOverlay').classList.add('hidden');
    if (state.mediaMode === 'youtube' && !state.nightActive) {
      stopAllAlbumVideos();
      mountYoutubeIframe();
    } else if (state.mediaMode === 'photos' && !state.nightActive && state.photos.length) {
      showCurrentPhoto(true);
    }
  }

  function revealFsControlsTemporarily() {
    const bar = $('fsTopControls');
    bar.classList.remove('faded');
    clearTimeout(state.fsControlsTimer);
    state.fsControlsTimer = setTimeout(() => {
      if (state.photoFullscreen) bar.classList.add('faded');
    }, 4500);
  }

  function tickPhotoSlideshow(dtMs) {
    const active = (state.mediaMode === 'photos' || state.photoFullscreen) && !state.nightActive;
    if (!active || state.photoPaused || state.photoQueue.length < 2) return;
    // 影片或原況照片播放中由 video ended 事件決定切換時機
    if (state.photoActiveVideo) return;

    const durationMs = Math.max(5, config.photoInterval) * 1000;
    state.photoElapsed += dtMs;
    const pct = Math.min(100, (state.photoElapsed / durationMs) * 100);
    $('photoProgressBar').style.width = `${pct}%`;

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

  function renderNewsList() {
    const list = $('newsList');
    const items = state.newsItems[state.newsCategory] || [];

    $('newsTabTaiwan').classList.toggle('active', state.newsCategory === 'taiwan');
    $('newsTabIntl').classList.toggle('active', state.newsCategory === 'intl');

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

    list.querySelectorAll('.news-item').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = parseInt(el.dataset.newsIdx, 10);
        const item = items[idx];
        if (item) openNewsModal(item);
      });
    });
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
    if (state.newsPaused || state.newsModalOpen || state.nightActive) return;
    state.newsRotateElapsed += dtMs;
    const pct = Math.min(100, (state.newsRotateElapsed / NEWS_ROTATE_MS) * 100);
    $('newsRotateBar').style.width = `${pct}%`;

    if (state.newsRotateElapsed >= NEWS_ROTATE_MS) {
      state.newsRotateElapsed = 0;
      state.newsCategory = state.newsCategory === 'taiwan' ? 'intl' : 'taiwan';
      renderNewsList();
    }
  }

  // ==================== MONTHLY CALENDAR & 7-DAY FAMILY SCHEDULE ====================
  function renderCalendar() {
    const year = state.calViewYear;
    const month = state.calViewMonth;
    $('calMonthTitle').textContent = `${year}年 ${month + 1}月`;

    const firstDay = new Date(year, month, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthLastDate = new Date(year, month, 0).getDate();
    const todayKey = toDateKey(new Date());

    // Index family events by date key
    const familyEventDays = new Set();
    for (const ev of state.familyEvents) {
      if (ev.dateKey) familyEventDays.add(ev.dateKey);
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

      const classes = ['cal-cell'];
      if (otherMonth) classes.push('other-month');
      if (dow === 0) classes.push('sunday', 'weekend');
      if (dow === 6) classes.push('weekend');
      if (hol) classes.push('is-holiday');
      if (key === todayKey) classes.push('today');
      if (key === state.selectedDateKey) classes.push('selected');

      html += `
        <button class="${classes.join(' ')}" data-date="${key}" type="button">
          ${hasFamily ? '<span class="cal-event-dot"></span>' : ''}
          <span class="cal-day-num">${cellDate.getDate()}</span>
          <span class="cal-day-sub">${escapeHtml(subText)}</span>
        </button>
      `;
    }

    const grid = $('calGrid');
    grid.innerHTML = html;
    grid.querySelectorAll('.cal-cell').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dk = btn.dataset.date;
        state.selectedDateKey = state.selectedDateKey === dk ? null : dk;
        renderCalendar();
        renderUpcomingEvents();
      });
    });

    renderNightStandbyInfo();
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
            when: ev.allDay ? '全天' : ev.timeText || '',
            title: ev.title,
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
              when: ev.allDay ? dayPrefix : `${dayPrefix} ${ev.timeText || ''}`.trim(),
              title: ev.title,
              sortKey: ev.startIso || `${key}T09:00`
            });
          }
        }
      }
    }

    combined.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

    if (!combined.length) {
      const hint = !config.gasUrl
        ? '未來 7 天無國定假日 · 點左上角 ⚙️ 連結「家庭」Google Calendar'
        : '這段期間目前沒有安排家庭行程';
      list.innerHTML = `<li class="event-empty">${hint}</li>`;
      renderNightStandbyInfo();
      return;
    }

    const rows = combined.slice(0, 8).map((item) => `
      <li class="event-item">
        <span class="dot ${item.type === 'holiday' ? 'holiday' : 'family'}"></span>
        <span class="event-when">${escapeHtml(item.when)}</span>
        <span class="event-title">${escapeHtml(item.title)}</span>
      </li>
    `);
    if (!config.gasUrl && !state.selectedDateKey) {
      rows.push(`<li class="event-empty" style="padding:4px 6px;font-size:11px;">尚未連結「家庭」Google Calendar · 點左上角 ⚙️ 設定</li>`);
    }
    list.innerHTML = rows.join('');
    renderNightStandbyInfo();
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

      const res = await fetch(`${config.gasUrl}?${params.toString()}`);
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

      // 3. Family Photo Album（影片播放中不打斷，待下次自然輪換生效）
      if (Array.isArray(data.photos)) {
        const prevCount = state.photos.length;
        const videoPlaying = !!(
          state.photoActiveVideo &&
          !state.photoActiveVideo.paused &&
          !state.photoActiveVideo.ended
        );
        state.photos = data.photos;
        if (!state.photoQueue.length || (prevCount !== data.photos.length && !videoPlaying)) {
          rebuildPhotoQueue();
        }
        if (state.mediaMode === 'photos' || state.photoFullscreen) {
          if (prevCount === 0 || (prevCount !== data.photos.length && !videoPlaying)) {
            showCurrentPhoto(prevCount === 0);
          }
        } else {
          $('photoCounter').textContent = state.photos.length ? `1 / ${state.photos.length}` : '0 / 0';
        }
      }
    } catch (e) {
      console.warn('GAS 同步失敗，切換至備援新聞來源：', e);
      state.gasConnected = false;
      await fetchNewsFallback();
    }
  }

  async function refreshAllData() {
    const dot = $('syncDot');
    const txt = $('syncText');
    dot.className = 'sync-dot syncing';
    txt.dataset.busy = '1';
    txt.textContent = '更新資料中…';

    try {
      await detectGpsLocation();
      await Promise.allSettled([refreshWeather(), syncFromGas()]);
    } finally {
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
    for (const ev of state.familyEvents) {
      if (ev.dateKey) familyEventDays.add(ev.dateKey);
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
        <li class="night-event-item">
          <span class="night-dot ${item.type === 'holiday' ? 'holiday' : 'family'}"></span>
          <span class="night-event-when">${escapeHtml(item.when)}</span>
          <span class="night-event-title">${escapeHtml(item.title)}</span>
        </li>
      `).join('');
    }
  }

  function enterNightStandby() {
    if (state.nightActive) return;
    state.nightActive = true;
    unmountYoutubeIframe();
    stopAllAlbumVideos();
    renderNightStandbyInfo();
    $('nightHint').textContent = `夜間護眼待機中 · 將於 ${config.nightEnd} 自動恢復 · 點擊螢幕暫時喚醒`;
    $('nightOverlay').classList.remove('hidden');
  }

  function exitNightStandby() {
    if (!state.nightActive) return;
    state.nightActive = false;
    $('nightOverlay').classList.add('hidden');
    if (state.mediaMode === 'youtube' && !state.photoFullscreen) {
      mountYoutubeIframe();
    } else if ((state.mediaMode === 'photos' || state.photoFullscreen) && state.photos.length) {
      showCurrentPhoto(true);
    }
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

    pendingChannels = structuredCloneSafe(config.ytChannels);
    renderYtSettingsList();

    $('setNightEnabled').checked = !!config.nightEnabled;
    $('setNightStart').value = config.nightStart || '23:00';
    $('setNightEnd').value = config.nightEnd || '06:30';

    switchSettingsTab(initialTab);
    $('settingsModal').classList.remove('hidden');
  }

  function closeSettingsModal() {
    $('settingsModal').classList.add('hidden');
  }

  function switchSettingsTab(tabName) {
    document.querySelectorAll('.s-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.stab === tabName);
    });
    document.querySelectorAll('.s-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `stab-${tabName}`);
    });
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

  function renderYtSettingsList() {
    const ul = $('ytSettingsList');
    ul.innerHTML = pendingChannels.map((ch, idx) => `
      <li class="yt-setting-row">
        <div>
          <strong>${escapeHtml(ch.name)}</strong>
          <div class="yt-setting-meta">${escapeHtml(ch.type)}: ${escapeHtml(ch.value)}</div>
        </div>
        <button class="mini-pill" data-del-yt="${idx}" type="button">刪除</button>
      </li>
    `).join('');

    ul.querySelectorAll('[data-del-yt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.delYt, 10);
        if (pendingChannels.length > 1) {
          pendingChannels.splice(idx, 1);
          renderYtSettingsList();
        }
      });
    });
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
        if (json.supportsYtSearch) {
          const vNote = json.videoCount > 0 ? `（含 ${json.videoCount} 部影片／原況）` : '';
          out.textContent = `✅ 連線成功（GAS v${json.gasVersion || '2.5'} · 支援 YT 搜尋 · 日曆：${json.calendarName || '家庭'} · Google 相簿：${json.albumCount ?? 0} 本共 ${json.photoCount ?? 0} 張${vNote}）`;
        } else {
          out.textContent = `⚠️ 連線成功，但為舊版 GAS（尚未支援 YT 搜尋；日曆：${json.calendarName || '家庭'}），請貼上最新 Code.gs 並部署「新版本」`;
        }
      } else {
        out.textContent = `❌ 驗證失敗：${json.error || 'Token 不符'}`;
      }
    } catch (e) {
      out.textContent = `❌ 無法連線（請確認已部署為「所有人」存取且網址結尾為 /exec）`;
    }
  }

  function saveSettingsAndApply() {
    config.gasUrl = $('setGasUrl').value.trim();
    config.gasToken = $('setGasToken').value.trim();
    config.photoAlbumsText = $('setPhotoAlbums').value.trim();
    config.photoInterval = parseInt($('setPhotoInterval').value, 10) || 20;
    config.photoOrder = $('setPhotoOrder').value;
    config.useGps = $('setUseGps').checked;
    config.loc2 = { ...pendingLoc2 };
    config.ytChannels = pendingChannels.length ? pendingChannels : structuredCloneSafe(DEFAULT_CHANNELS);
    config.nightEnabled = $('setNightEnabled').checked;
    config.nightStart = $('setNightStart').value || '23:00';
    config.nightEnd = $('setNightEnd').value || '06:30';

    saveConfig();
    closeSettingsModal();

    // Update UI controls
    $('photoIntervalLabel').textContent = `${config.photoInterval}秒`;
    $('btnPhotoShuffle').classList.toggle('active', config.photoOrder === 'shuffle');
    $('btnPhotoShuffle').textContent = config.photoOrder === 'shuffle' ? '🔀 隨機' : '➡️ 依序';

    if (state.currentChannelIdx >= config.ytChannels.length) state.currentChannelIdx = 0;
    renderChannelBar();
    rebuildPhotoQueue();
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

  function applyLayout() {
    config.layout = normalizeLayout(config.layout);
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--col-left-pct', String(config.layout.colLeftPct));
    rootStyle.setProperty('--left-top-pct', String(config.layout.leftTopPct));
    rootStyle.setProperty('--right-top-pct', String(config.layout.rightTopPct));

    const colInfo = $('colInfo');
    const colMedia = $('colMedia');
    if (colInfo) {
      colInfo.classList.toggle('is-compact', colInfo.getBoundingClientRect().width < 325);
    }
    if (colMedia) {
      colMedia.classList.toggle('is-compact', colMedia.getBoundingClientRect().width < 540);
    }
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
    bindSplitter(
      'splitLeftRows',
      'leftTopPct',
      'h',
      $('colInfo'),
      (pct) => {
        const t = Math.round(pct);
        return `時鐘天氣 ${t}% ｜ 日曆 ${100 - t}%`;
      }
    );
    bindSplitter(
      'splitRightRows',
      'rightTopPct',
      'h',
      $('colMedia'),
      (pct) => {
        const t = Math.round(pct);
        return `影音相簿 ${t}% ｜ 新聞 ${100 - t}%`;
      }
    );
  }

  // ==================== WAKE LOCK (PREVENT SLEEP IF SUPPORTED) ====================
  let wakeLockSentinel = null;
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
    } catch {
      // iPadOS Safari may restrict in some modes; gracefully ignore
    }
  }

  // ==================== EVENT LISTENERS & INIT ====================
  function bindEvents() {
    // Mode switch
    $('tabYoutube').addEventListener('click', () => setMediaMode('youtube'));
    $('tabPhotos').addEventListener('click', () => setMediaMode('photos'));

    // YouTube controls
    $('btnUnmute').addEventListener('click', unmuteYoutube);
    $('btnTheaterUnmute').addEventListener('click', unmuteYoutube);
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
    $('btnPhotoPrev').addEventListener('click', () => stepPhoto(-1));
    $('btnPhotoNext').addEventListener('click', () => stepPhoto(1));
    const SVG_PLAY = '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M5 3l8 5-8 5V3z"/></svg>';
    const SVG_PAUSE = '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><rect x="3.5" y="3" width="3" height="10" rx="1"/><rect x="9.5" y="3" width="3" height="10" rx="1"/></svg>';
    const syncPhotoPauseButtons = () => {
      $('btnPhotoPlayPause').innerHTML = state.photoPaused ? SVG_PLAY : SVG_PAUSE;
      $('btnFsPause').textContent = state.photoPaused ? '▶ 繼續' : '⏸ 暫停';
    };

    const syncPhotoVideoPauseState = () => {
      const v = state.photoActiveVideo;
      if (!v) return;
      if (state.photoPaused) {
        v.pause();
      } else if (v.ended) {
        stepPhoto(1);
      } else {
        v.play().catch(() => {});
      }
    };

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

    $('btnPhotoPlayPause').addEventListener('click', () => {
      state.photoPaused = !state.photoPaused;
      syncPhotoPauseButtons();
      syncPhotoVideoPauseState();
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
      if (e.target.closest('button')) return;
      revealFsControlsTemporarily();
    });
    $('btnFsPrev').addEventListener('click', () => { stepPhoto(-1); revealFsControlsTemporarily(); });
    $('btnFsNext').addEventListener('click', () => { stepPhoto(1); revealFsControlsTemporarily(); });
    $('btnFsPause').addEventListener('click', () => {
      state.photoPaused = !state.photoPaused;
      syncPhotoPauseButtons();
      syncPhotoVideoPauseState();
      revealFsControlsTemporarily();
    });
    $('btnFsMute').addEventListener('click', () => {
      togglePhotoMute();
      revealFsControlsTemporarily();
    });
    $('btnFsExit').addEventListener('click', closeFullscreenPhotoFrame);

    // News controls
    $('newsTabTaiwan').addEventListener('click', () => {
      state.newsCategory = 'taiwan';
      state.newsRotateElapsed = 0;
      renderNewsList();
    });
    $('newsTabIntl').addEventListener('click', () => {
      state.newsCategory = 'intl';
      state.newsRotateElapsed = 0;
      renderNewsList();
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
    $('btnResetYtChannels').addEventListener('click', () => {
      pendingChannels = structuredCloneSafe(DEFAULT_CHANNELS);
      renderYtSettingsList();
    });
    document.querySelectorAll('.s-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchSettingsTab(btn.dataset.stab));
    });

    // Keep compact adaptation accurate on viewport resize
    window.addEventListener('resize', applyLayout);

    // Re-request wake lock when returning to tab
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock();
      }
    });
  }

  function init() {
    // Sync initial photo control labels
    $('photoIntervalLabel').textContent = `${config.photoInterval}秒`;
    $('btnPhotoShuffle').classList.toggle('active', config.photoOrder === 'shuffle');
    $('btnPhotoShuffle').textContent = config.photoOrder === 'shuffle' ? '🔀 隨機' : '➡️ 依序';

    applyLayout();
    initResizers();
    bindEvents();
    renderChannelBar();
    renderCalendar();
    renderUpcomingEvents();
    tickClock();
    checkNightStandbySchedule();
    if (!state.nightActive) {
      mountYoutubeIframe();
    }
    refreshAllData();
    requestWakeLock();

    // 1-second clock & progress heartbeat
    let lastTick = Date.now();
    setInterval(() => {
      const now = Date.now();
      const dt = Math.min(2000, now - lastTick);
      lastTick = now;
      tickClock();
      tickNewsRotate(dt);
      tickPhotoSlideshow(dt);
    }, 500);

    // 15-second night standby check
    setInterval(checkNightStandbySchedule, 15 * 1000);

    // 2-minute gentle burn-in drift in night standby
    setInterval(driftNightClock, 2 * 60 * 1000);

    // 10-minute full cloud data sync
    setInterval(refreshAllData, REFRESH_INTERVAL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
