/**
 * ============================================================================
 * 家庭數位看板 — Google Apps Script 私密資料後端
 * ============================================================================
 * 功能：
 *   1. 讀取與新增／刪除你的 Google Calendar「家庭」日曆行程（支援醒目顏色與手機提醒；絕不存取個人主日曆）
 *   2. 抓取台灣即時新聞官方 RSS（中央社 CNA、公視 PTS、科技新報 TechNews）
 *   3. 直接讀取多本 Google 相簿共享連結（支援自動翻頁整本讀取、每批傳送、影片／原況照片識別與精準編號；無需檔案空間存取權限）
 *   4. YouTube 關鍵字搜尋（官方 YouTube Data API v3 → Innertube JSON → 網頁解析三層自動備援）
 *   5. 雙北公車即時動態（家裡附近站牌／指定站牌／指定公車號碼，整合大臺北公車官方即時資訊）
 *   6. 所有端點均須驗證 SECRET_TOKEN，確保個資絕不外洩至公開網頁
 *
 * 部署後請將 Web App 網址 (/exec) 與下方的 SECRET_TOKEN 填入 iPad 看板左上角 ⚙️ 設定。
 * ============================================================================
 */

const GAS_VERSION = '2.11';

// ★★★ 請修改以下設定 ★★★
const CONFIG = {
  // 1. 自訂一組私密存取密鑰（建議至少 12 碼英數亂數，與 iPad 設定頁填入相同值）
  SECRET_TOKEN: 'CHANGE_ME_TO_YOUR_RANDOM_TOKEN',

  // 2. 要顯示的 Google Calendar 名稱（預設僅讀取「家庭」日曆）
  CALENDAR_NAME: '家庭',
  // 若改用特定日曆 ID 可填在這裡；留空則自動依 CALENDAR_NAME 尋找
  CALENDAR_ID: '',

  // 3. Google 相簿共享連結清單（可填多本，預設也可直接從 iPad 設定頁輸入覆寫）
  //    範例：['https://photos.app.goo.gl/xxxxx', 'https://photos.app.goo.gl/yyyyy']
  GOOGLE_PHOTOS_ALBUMS: [],

  // 日曆查詢天數（預設抓取今天起往後 35 天，同時供給月曆標點與 7 天清單）
  CALENDAR_DAYS_AHEAD: 35,

  // 後端快取秒數（預設 5 分鐘，降低 RSS 與相簿重複讀取延遲）
  CACHE_SECONDS: 300,

  // 相簿批次讀取上限（iPad 每次只收 BATCH_SIZE 張，播完自動換下一批）
  MAX_ALBUMS: 8,
  BATCH_SIZE: 100,
  MAX_RPC_PAGES: 30
};

// 官方 RSS 來源清單
const RSS_FEEDS = {
  taiwan: [
    { url: 'https://feeds.feedburner.com/rsscna/politics', source: '中央社' },
    { url: 'https://feeds.feedburner.com/rsscna/lifehealth', source: '中央社' },
    { url: 'https://news.pts.org.tw/xml/newsfeed.xml', source: '公視' }
  ],
  intl: [
    { url: 'https://feeds.feedburner.com/rsscna/intworld', source: '中央社' },
    { url: 'https://feeds.feedburner.com/rsscna/finance', source: '中央社' },
    { url: 'https://technews.tw/tn-rss/', source: '科技新報' }
  ]
};

/**
 * Web App GET 進入點
 */
function doGet(e) {
  const params = (e && e.parameter) || {};
  const token = String(params.token || '');

  if (!CONFIG.SECRET_TOKEN || CONFIG.SECRET_TOKEN === 'CHANGE_ME_TO_YOUR_RANDOM_TOKEN') {
    return jsonResponse({ error: '尚未修改 Code.gs 中的 SECRET_TOKEN，請先設定私密密鑰後重新部署。' });
  }
  if (token !== CONFIG.SECRET_TOKEN) {
    return jsonResponse({ error: 'Token 驗證失敗' });
  }

  const action = params.action || 'all';

  try {
    const albumUrls = parseAlbumUrls(params);
    const reqBatchSize = parseInt(params.batchSize, 10) || CONFIG.BATCH_SIZE;

    if (action === 'ping') {
      const cal = resolveFamilyCalendar();
      const batch = getGooglePhotosBatch(albumUrls, null, reqBatchSize, 0);
      let totalCount = 0;
      for (let i = 0; i < albumUrls.length; i++) {
        const firstPage = fetchAlbumPageWithFallback(albumUrls[i], '');
        totalCount += firstPage.totalCount || (firstPage.items ? firstPage.items.length : 0);
      }
      let videoCount = 0;
      for (let i = 0; i < batch.items.length; i++) {
        if (batch.items[i].mediaType === 'video' || batch.items[i].mediaType === 'motion') {
          videoCount++;
        }
      }
      return jsonResponse({
        ok: true,
        gasVersion: GAS_VERSION,
        supportsYtSearch: true,
        supportsPhotoBatch: true,
        supportsPhotoLocation: true,
        supportsBus: true,
        supportsCalendarWrite: true,
        supportsStocks: true,
        calendarFound: !!cal,
        calendarName: cal ? cal.getName() : '未找到「' + CONFIG.CALENDAR_NAME + '」',
        albumCount: albumUrls.length,
        photoCount: totalCount || batch.items.length,
        batchSize: batch.items.length,
        videoCount: videoCount,
        serverTime: new Date().toISOString()
      });
    }

    if (action === 'photos') {
      let cursorObj = null;
      if (params.cursor) {
        try { cursorObj = JSON.parse(String(params.cursor)); } catch (ce) { cursorObj = null; }
      }
      const albumIdxParam = parseInt(params.albumIdx, 10);
      if (!cursorObj && !isNaN(albumIdxParam) && albumIdxParam >= 0) {
        cursorObj = { albumIdx: albumIdxParam, pageToken: '', offset: 0, pageStartSeq: 1, batchNum: 1 };
      }
      const targetIndex = parseInt(params.targetIndex, 10) || 0;
      const batch = getGooglePhotosBatch(albumUrls, cursorObj, reqBatchSize, targetIndex);
      return jsonResponse({
        ok: true,
        gasVersion: GAS_VERSION,
        photos: batch.items,
        photoMeta: batch.meta
      });
    }

    if (action === 'ytsearch') {
      const q = String(params.q || '').trim();
      if (!q) return jsonResponse({ ok: true, gasVersion: GAS_VERSION, query: '', source: 'none', items: [] });
      return jsonResponse(searchYoutubeVideos(q));
    }

    if (action === 'bus') {
      return jsonResponse(handleBusAction(params));
    }

    if (action === 'busSearch') {
      return jsonResponse(handleBusSearch(params));
    }

    if (action === 'busRouteStops') {
      return jsonResponse(handleBusRouteStops(params));
    }

    if (action === 'addEvent') {
      return jsonResponse(handleAddCalendarEvent(params));
    }

    if (action === 'deleteEvent') {
      return jsonResponse(handleDeleteCalendarEvent(params));
    }

    if (action === 'photoLocation') {
      return jsonResponse(handlePhotoLocationAction(params));
    }

    if (action === 'stocks') {
      return jsonResponse(handleStocksAction(params));
    }

    // 預設 action === 'all'
    const batch = getGooglePhotosBatch(albumUrls, null, reqBatchSize, 0);
    const payload = {
      ok: true,
      gasVersion: GAS_VERSION,
      updatedAt: new Date().toISOString(),
      calendar: getFamilyCalendarEvents(),
      news: getCachedNews(),
      photos: batch.items,
      photoMeta: batch.meta
    };

    return jsonResponse(payload);
  } catch (err) {
    return jsonResponse({ error: String(err && err.message ? err.message : err) });
  }
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ==================== 1. 家庭 GOOGLE CALENDAR ====================
const CALENDAR_EVENT_COLOR_MAP = {
  red: '11',
  orange: '6',
  yellow: '5',
  blue: '9',
  green: '10',
  purple: '3'
};

const CALENDAR_EVENT_COLOR_REVERSE = {
  '11': 'red',
  '4': 'red',
  '6': 'orange',
  '5': 'yellow',
  '9': 'blue',
  '7': 'blue',
  '10': 'green',
  '2': 'green',
  '3': 'purple'
};

const HIGHLIGHT_DESC_MARKER = '[看板醒目]';

function resolveFamilyCalendar() {
  if (CONFIG.CALENDAR_ID) {
    return CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  }
  const matches = CalendarApp.getCalendarsByName(CONFIG.CALENDAR_NAME);
  return matches && matches.length ? matches[0] : null;
}

function serializeCalendarEvent(ev, tz) {
  const isAllDay = ev.isAllDayEvent();
  const sDate = isAllDay ? ev.getAllDayStartDate() : ev.getStartTime();
  const dateKey = Utilities.formatDate(sDate, tz, 'yyyy-MM-dd');
  const timeText = isAllDay ? '全天' : Utilities.formatDate(sDate, tz, 'HH:mm');

  let endTimeText = '';
  let colorName = '';
  let rawDesc = '';
  let reminders = [];

  if (!isAllDay) {
    try {
      const eDate = ev.getEndTime();
      if (eDate) endTimeText = Utilities.formatDate(eDate, tz, 'HH:mm');
    } catch (e) {}
  }
  try {
    const cCode = String((typeof ev.getColor === 'function' ? ev.getColor() : '') || '');
    if (cCode && CALENDAR_EVENT_COLOR_REVERSE[cCode]) {
      colorName = CALENDAR_EVENT_COLOR_REVERSE[cCode];
    }
  } catch (e) {}
  try {
    rawDesc = String((typeof ev.getDescription === 'function' ? ev.getDescription() : '') || '');
  } catch (e) {}
  try {
    if (typeof ev.getPopupReminders === 'function') {
      const list = ev.getPopupReminders() || [];
      reminders = list
        .map(function (m) { return parseInt(m, 10); })
        .filter(function (m) { return isFinite(m) && m >= 0; })
        .sort(function (a, b) { return b - a; });
    }
  } catch (e) {}

  const highlight = Boolean(colorName) || rawDesc.indexOf(HIGHLIGHT_DESC_MARKER) !== -1;
  const description = rawDesc.replace(/\[看板醒目\]\s*/g, '').trim().slice(0, 200);

  return {
    id: ev.getId(),
    title: ev.getTitle() || '(無標題)',
    dateKey: dateKey,
    allDay: isAllDay,
    timeText: timeText,
    endTimeText: endTimeText,
    startIso: sDate.toISOString(),
    color: colorName,
    highlight: highlight,
    reminders: reminders,
    description: description
  };
}

function getFamilyCalendarEvents() {
  const cal = resolveFamilyCalendar();
  if (!cal) return [];

  const tz = 'Asia/Taipei';
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2);
  const end = new Date(now.getTime() + CONFIG.CALENDAR_DAYS_AHEAD * 86400000);

  const events = cal.getEvents(start, end);
  const results = [];

  for (let i = 0; i < events.length; i++) {
    results.push(serializeCalendarEvent(events[i], tz));
  }

  return results;
}

function parseReminderMinutesParam(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase();
  if (!s || s === 'none') return [];
  const parts = s.split(',');
  const out = [];
  const seen = {};
  for (let i = 0; i < parts.length && out.length < 3; i++) {
    const m = parseInt(parts[i].trim(), 10);
    if (!isFinite(m)) continue;
    const clamped = Math.max(0, Math.min(40320, m));
    if (seen[clamped]) continue;
    seen[clamped] = true;
    out.push(clamped);
  }
  return out;
}

function handleAddCalendarEvent(params) {
  const cal = resolveFamilyCalendar();
  if (!cal) {
    return { error: '找不到「' + CONFIG.CALENDAR_NAME + '」日曆，請先確認 Google 日曆名稱。' };
  }

  const title = String(params.title || '').trim().slice(0, 120);
  if (!title) {
    return { error: '請輸入行程標題。' };
  }

  const dateStr = String(params.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { error: '日期格式錯誤（需為 YYYY-MM-DD）。' };
  }

  const allDay = params.allDay === '1' || params.allDay === 'true';
  const notes = String(params.notes || '').trim().slice(0, 300);
  const highlight = params.highlight === '1' || params.highlight === 'true';
  let colorKey = String(params.color || '').trim().toLowerCase();
  if (highlight && !colorKey) colorKey = 'red';
  const colorCode = CALENDAR_EVENT_COLOR_MAP[colorKey] || '';

  const canSetColor = Boolean(colorCode);
  const finalDesc = (highlight && !canSetColor)
    ? (notes ? HIGHLIGHT_DESC_MARKER + ' ' + notes : HIGHLIGHT_DESC_MARKER)
    : notes;
  const options = finalDesc ? { description: finalDesc } : {};

  const calTz = (typeof cal.getTimeZone === 'function' && cal.getTimeZone()) || 'Asia/Taipei';
  let ev;

  if (allDay) {
    let dayDate;
    if (typeof Utilities.parseDate === 'function') {
      dayDate = Utilities.parseDate(dateStr + ' 12:00:00', calTz, 'yyyy-MM-dd HH:mm:ss');
    } else {
      dayDate = new Date(dateStr + 'T12:00:00+08:00');
    }
    ev = cal.createAllDayEvent(title, dayDate, options);
  } else {
    const startTime = /^\d{2}:\d{2}$/.test(String(params.startTime || '').trim())
      ? String(params.startTime).trim()
      : '09:00';
    const startDate = new Date(dateStr + 'T' + startTime + ':00+08:00');
    if (isNaN(startDate.getTime())) {
      return { error: '開始時間格式錯誤。' };
    }
    const rawEnd = String(params.endTime || '').trim();
    let endDate = null;
    if (/^\d{2}:\d{2}$/.test(rawEnd)) {
      const candidate = new Date(dateStr + 'T' + rawEnd + ':00+08:00');
      if (!isNaN(candidate.getTime()) && candidate.getTime() > startDate.getTime()) {
        endDate = candidate;
      }
    }
    if (!endDate) {
      endDate = new Date(startDate.getTime() + 60 * 60 * 1000);
    }
    ev = cal.createEvent(title, startDate, endDate, options);
  }

  if (colorCode && typeof ev.setColor === 'function') {
    try { ev.setColor(colorCode); } catch (e) {}
  }

  const reminderMins = parseReminderMinutesParam(params.reminders);
  if (typeof ev.removeAllReminders === 'function') {
    try { ev.removeAllReminders(); } catch (e) {}
  }
  if (typeof ev.addPopupReminder === 'function') {
    for (let i = 0; i < reminderMins.length; i++) {
      try { ev.addPopupReminder(reminderMins[i]); } catch (e) {}
    }
  }

  return {
    ok: true,
    gasVersion: GAS_VERSION,
    event: serializeCalendarEvent(ev, 'Asia/Taipei'),
    calendar: getFamilyCalendarEvents()
  };
}

function handleDeleteCalendarEvent(params) {
  const cal = resolveFamilyCalendar();
  if (!cal) {
    return { error: '找不到「' + CONFIG.CALENDAR_NAME + '」日曆，請先確認 Google 日曆名稱。' };
  }
  const eventId = String(params.eventId || '').trim();
  if (!eventId) {
    return { error: '缺少行程 ID。' };
  }
  const ev = cal.getEventById(eventId);
  if (!ev) {
    return { error: '找不到該筆行程（可能已被刪除）。' };
  }
  ev.deleteEvent();
  return {
    ok: true,
    gasVersion: GAS_VERSION,
    deletedId: eventId,
    calendar: getFamilyCalendarEvents()
  };
}

// ==================== 2. 即時新聞 RSS ====================
function getCachedNews() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('dashboard_news_v1');
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  const news = {
    taiwan: fetchFeedGroup(RSS_FEEDS.taiwan, 8),
    intl: fetchFeedGroup(RSS_FEEDS.intl, 8)
  };

  try {
    cache.put('dashboard_news_v1', JSON.stringify(news), CONFIG.CACHE_SECONDS);
  } catch (e) {}

  return news;
}

function fetchFeedGroup(feeds, limit) {
  const items = [];
  const seen = {};

  for (let i = 0; i < feeds.length; i++) {
    const feed = feeds[i];
    try {
      const resp = UrlFetchApp.fetch(feed.url, {
        muteHttpExceptions: true,
        followRedirects: true,
        headers: { 'User-Agent': 'FamilyDashboardRSS/1.0' }
      });
      if (resp.getResponseCode() !== 200) continue;

      const xml = XmlService.parse(resp.getContentText('UTF-8'));
      const root = xml.getRootElement();
      const channel = root.getChild('channel');
      if (!channel) continue;

      const entries = channel.getChildren('item');
      for (let j = 0; j < Math.min(entries.length, 6); j++) {
        const entry = entries[j];
        const title = cleanText(entry.getChildText('title'));
        if (!title || seen[title]) continue;
        seen[title] = true;

        const desc = cleanText(entry.getChildText('description')).slice(0, 260);
        const link = (entry.getChildText('link') || '').trim();
        const pubRaw = entry.getChildText('pubDate') || '';
        const pubDate = pubRaw ? new Date(pubRaw).toISOString() : new Date().toISOString();

        items.push({
          title: title,
          summary: desc,
          source: feed.source,
          pubDate: pubDate,
          link: link
        });
      }
    } catch (err) {
      // 單一來源失敗不影響其他來源
    }
  }

  items.sort(function (a, b) {
    return new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime();
  });

  return items.slice(0, limit);
}

function cleanText(raw) {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// ==================== 3. 多本 GOOGLE 相簿共享連結 ====================
function isValidGooglePhotosUrl(url) {
  return (
    url.indexOf('https://photos.app.goo.gl/') === 0 ||
    url.indexOf('https://photos.google.com/share/') === 0
  );
}

function normalizeAlbumList(rawList) {
  const seen = {};
  const out = [];
  for (let i = 0; i < rawList.length && out.length < CONFIG.MAX_ALBUMS; i++) {
    const u = String(rawList[i] || '').trim();
    if (!u || seen[u] || !isValidGooglePhotosUrl(u)) continue;
    seen[u] = true;
    out.push(u);
  }
  return out;
}

function parseAlbumUrls(params) {
  const fromClient = [];
  if (params && params.albumUrls) {
    const parts = String(params.albumUrls).split(/[\r\n|]+/);
    for (let i = 0; i < parts.length; i++) {
      fromClient.push(parts[i]);
    }
  }
  // 相容舊版單一連結參數
  if (params && params.sharedAlbumUrl) {
    fromClient.push(String(params.sharedAlbumUrl));
  }

  const validClientUrls = normalizeAlbumList(fromClient);
  if (validClientUrls.length) return validClientUrls;

  const fallback = Array.isArray(CONFIG.GOOGLE_PHOTOS_ALBUMS) ? CONFIG.GOOGLE_PHOTOS_ALBUMS : [];
  return normalizeAlbumList(fallback);
}

function makeCacheKey(prefix, text) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text, Utilities.Charset.UTF_8);
  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    const byteVal = (digest[i] + 256) % 256;
    const h = byteVal.toString(16);
    hex += h.length === 1 ? '0' + h : h;
  }
  return prefix + hex;
}

function extractAlbumTitle(html) {
  let rawTitle = '';

  const ogMatch1 = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i);
  const ogMatch2 = html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:title["'][^>]*>/i);
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

  if (ogMatch1 && ogMatch1[1]) rawTitle = ogMatch1[1];
  else if (ogMatch2 && ogMatch2[1]) rawTitle = ogMatch2[1];
  else if (titleMatch && titleMatch[1]) rawTitle = titleMatch[1];

  const cleaned = cleanText(rawTitle)
    .replace(/\s*-\s*Google\s*(Photos|相簿|相片)\s*$/i, '')
    .trim();

  if (!cleaned || /^Google\s*(Photos|相簿|相片)$/i.test(cleaned)) {
    return '家庭相簿';
  }
  return cleaned;
}

function extractBalancedArray(str, startIdx) {
  const first = str.indexOf('[', startIdx);
  if (first === -1) return '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = first; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        return str.slice(first, i + 1);
      }
    }
  }
  return '';
}

function findGoogleUrlInArray(arr) {
  if (!Array.isArray(arr)) return '';
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (typeof v === 'string' && v.indexOf('https://lh3.googleusercontent.com/') === 0) {
      return v;
    }
    if (Array.isArray(v)) {
      const nested = findGoogleUrlInArray(v);
      if (nested) return nested;
    }
  }
  return '';
}

function cachePutChunked(cache, key, text, ttlSeconds) {
  const chunkSize = 85000;
  try {
    if (text.length <= chunkSize) {
      cache.put(key, text, ttlSeconds);
      return;
    }
    const count = Math.ceil(text.length / chunkSize);
    if (count > 12) return;
    const map = {};
    for (let i = 0; i < count; i++) {
      map[key + '_c' + i] = text.slice(i * chunkSize, (i + 1) * chunkSize);
    }
    map[key + '_n'] = String(count);
    cache.putAll(map, ttlSeconds);
  } catch (e) {}
}

function cacheGetChunked(cache, key) {
  try {
    const direct = cache.get(key);
    if (direct) return direct;
    const countStr = cache.get(key + '_n');
    if (!countStr) return null;
    const count = parseInt(countStr, 10) || 0;
    if (count <= 0 || count > 12) return null;
    const keys = [];
    for (let i = 0; i < count; i++) keys.push(key + '_c' + i);
    const map = cache.getAll(keys);
    const parts = [];
    for (let i = 0; i < count; i++) {
      const part = map[key + '_c' + i];
      if (!part) return null;
      parts.push(part);
    }
    return parts.join('');
  } catch (e) {
    return null;
  }
}

function extractShareIdsFromUrl(url) {
  const s = String(url || '');
  const idMatch = s.match(/\/share\/([A-Za-z0-9_\-]+)(?:\/|$|\?)/);
  const keyMatch = s.match(/[?&]key=([^&#]+)/);
  if (idMatch && idMatch[1] && keyMatch && keyMatch[1]) {
    return {
      albumId: idMatch[1],
      authKey: decodeURIComponent(keyMatch[1]),
      resolvedUrl: s
    };
  }
  return null;
}

function resolveSharedAlbumMeta(sharedUrl) {
  const direct = extractShareIdsFromUrl(sharedUrl);
  if (direct) return direct;

  const cache = CacheService.getScriptCache();
  const cacheKey = makeCacheKey('gp_meta_v1_', sharedUrl);
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  let current = sharedUrl;
  const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
  for (let hop = 0; hop < 4; hop++) {
    try {
      const resp = UrlFetchApp.fetch(current, {
        muteHttpExceptions: true,
        followRedirects: false,
        headers: {
          'User-Agent': ua,
          'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
        }
      });
      const headers = resp.getHeaders() || {};
      const loc = headers.Location || headers.location || '';
      if (loc) {
        const ids = extractShareIdsFromUrl(loc);
        if (ids) {
          try { cache.put(cacheKey, JSON.stringify(ids), 21600); } catch (e) {}
          return ids;
        }
        current = loc;
        continue;
      }
      // 若已直接回傳 200 HTML，嘗試從 HTML 中抓 share 網址
      const html = resp.getContentText('UTF-8') || '';
      const shareMatch = html.match(/https:\/\/photos\.google\.com\/share\/[A-Za-z0-9_\-]+\?key=[^"'<>\s\\]+/);
      if (shareMatch && shareMatch[0]) {
        const ids = extractShareIdsFromUrl(shareMatch[0].replace(/\\u003d/g, '=').replace(/\\u0026/g, '&').replace(/&amp;/g, '&'));
        if (ids) {
          try { cache.put(cacheKey, JSON.stringify(ids), 21600); } catch (e) {}
          return ids;
        }
      }
      break;
    } catch (e) {
      break;
    }
  }
  return null;
}

function parseMediaItemsArray(rawItems, albumTitle, albumId, authKey) {
  if (!Array.isArray(rawItems)) return [];
  const seen = {};
  const items = [];
  const baseRe = /^https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_\-]{20,}$/;

  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (!Array.isArray(item) || !Array.isArray(item[1]) || typeof item[1][0] !== 'string') continue;

    const mediaKey = typeof item[0] === 'string' ? item[0] : '';
    const base = item[1][0].split('=')[0];
    if (!baseRe.test(base) || seen[base]) continue;
    seen[base] = true;

    const rawTail = item[item.length - 1];
    const tail = rawTail && typeof rawTail === 'object' && !Array.isArray(rawTail) ? rawTail : {};
    const videoMeta = tail['76647426'];
    const liveMeta = tail['146008172'];

    let mediaType = 'photo';
    let durationMs = 0;
    let videoBase = '';

    if (Array.isArray(videoMeta) && videoMeta.length > 0) {
      mediaType = 'video';
      durationMs = Number(videoMeta[0]) || 0;
      const candidate =
        Array.isArray(videoMeta[13]) &&
        typeof videoMeta[13][0] === 'string' &&
        videoMeta[13][0].indexOf('https://lh3.googleusercontent.com/') === 0
          ? videoMeta[13][0].split('=')[0]
          : '';
      videoBase = candidate || base;
    } else if (liveMeta) {
      mediaType = 'motion';
      durationMs = Array.isArray(liveMeta) && Number(liveMeta[1]) ? Number(liveMeta[1]) : 0;
      const candidate = Array.isArray(liveMeta) ? findGoogleUrlInArray(liveMeta) : '';
      videoBase = candidate ? candidate.split('=')[0] : base;
    }

    let dateStr = '';
    const ts = Number(item[2]);
    if (ts > 0) {
      try {
        dateStr = Utilities.formatDate(new Date(ts), 'Asia/Taipei', 'yyyy/MM/dd HH:mm');
      } catch (e) {}
    }

    const photoUrl =
      albumId && authKey && mediaKey
        ? 'https://photos.google.com/share/' +
          encodeURIComponent(albumId) +
          '/photo/' +
          encodeURIComponent(mediaKey) +
          '?key=' +
          encodeURIComponent(authKey)
        : '';

    items.push({
      mediaKey: mediaKey,
      base: base,
      videoBase: videoBase,
      mediaType: mediaType,
      durationMs: durationMs,
      album: albumTitle,
      date: dateStr,
      photoUrl: photoUrl
    });
  }

  return items;
}

function fetchAlbumRpcPage(albumId, authKey, pageToken) {
  const cache = CacheService.getScriptCache();
  const cacheKey = makeCacheKey('gp_rpc_v1_', albumId + '|' + (pageToken || 'FIRST'));
  const cached = cacheGetChunked(cache, cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  try {
    const fReq = JSON.stringify([
      [['snAcKc', JSON.stringify([albumId, pageToken || null, null, authKey]), null, 'generic']]
    ]);
    const resp = UrlFetchApp.fetch(
      'https://photos.google.com/_/PhotosUi/data/batchexecute?rpcids=snAcKc&hl=zh-TW',
      {
        method: 'post',
        contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
        muteHttpExceptions: true,
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
          'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
        },
        payload: 'f.req=' + encodeURIComponent(fReq)
      }
    );
    if (resp.getResponseCode() !== 200) {
      return { ok: false, items: [], nextPageToken: '', albumTitle: '家庭相簿', totalCount: 0 };
    }

    const raw = (resp.getContentText('UTF-8') || '').replace(/^\)\]\}'\s*/, '');
    let innerStr = '';
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length && !innerStr; i++) {
      const t = lines[i].trim();
      if (!t || t.charAt(0) !== '[') continue;
      try {
        const arr = JSON.parse(t);
        for (let j = 0; j < arr.length; j++) {
          const row = arr[j];
          if (Array.isArray(row) && row[0] === 'wrb.fr' && row[1] === 'snAcKc' && typeof row[2] === 'string') {
            innerStr = row[2];
            break;
          }
        }
      } catch (pe) {}
    }
    if (!innerStr) {
      return { ok: false, items: [], nextPageToken: '', albumTitle: '家庭相簿', totalCount: 0 };
    }

    const inner = JSON.parse(innerStr);
    const meta = Array.isArray(inner[3]) ? inner[3] : [];
    const albumTitle = (typeof meta[1] === 'string' && meta[1].trim()) ? meta[1].trim() : '家庭相簿';
    const items = parseMediaItemsArray(inner[1] || [], albumTitle, albumId, authKey);
    const nextPageToken = typeof inner[2] === 'string' ? inner[2] : '';
    const totalCount = Number(meta[21]) > 0 ? Number(meta[21]) : items.length;

    const result = {
      ok: true,
      items: items,
      nextPageToken: nextPageToken,
      albumTitle: albumTitle,
      totalCount: totalCount
    };

    if (items.length) {
      cachePutChunked(cache, cacheKey, JSON.stringify(result), CONFIG.CACHE_SECONDS);
    }
    return result;
  } catch (err) {
    return { ok: false, items: [], nextPageToken: '', albumTitle: '家庭相簿', totalCount: 0 };
  }
}

function parseGooglePhotosItemsFromHtml(html, albumTitle, albumId, authKey) {
  const re = /AF_initDataCallback\((\{[\s\S]*?)\);<\/script>/g;
  let best = '';
  let match;
  while ((match = re.exec(html)) !== null) {
    const block = match[1] || '';
    if (block.indexOf('lh3.googleusercontent.com/pw/') !== -1 && block.length > best.length) {
      best = block;
    }
  }
  if (!best) return { items: [], nextPageToken: '', totalCount: 0 };

  const dataIdx = best.indexOf('data:');
  if (dataIdx === -1) return { items: [], nextPageToken: '', totalCount: 0 };
  const arrText = extractBalancedArray(best, dataIdx);
  if (!arrText) return { items: [], nextPageToken: '', totalCount: 0 };

  let data;
  try {
    data = JSON.parse(arrText);
  } catch (e) {
    return { items: [], nextPageToken: '', totalCount: 0 };
  }

  const rawItems = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
  const items = parseMediaItemsArray(rawItems, albumTitle, albumId, authKey);
  const nextPageToken = Array.isArray(data) && typeof data[2] === 'string' ? data[2] : '';
  const meta = Array.isArray(data) && Array.isArray(data[3]) ? data[3] : [];
  const totalCount = Number(meta[21]) > 0 ? Number(meta[21]) : items.length;
  return { items: items, nextPageToken: nextPageToken, totalCount: totalCount };
}

function fetchAlbumPageWithFallback(sharedUrl, pageToken) {
  const ids = resolveSharedAlbumMeta(sharedUrl);
  if (ids && ids.albumId && ids.authKey) {
    const rpcRes = fetchAlbumRpcPage(ids.albumId, ids.authKey, pageToken || '');
    if (rpcRes.ok && rpcRes.items.length) {
      return rpcRes;
    }
  }

  // 若為後續翻頁且 RPC 失敗，無法改用首頁 HTML 代替
  if (pageToken) {
    return { ok: false, items: [], nextPageToken: '', albumTitle: '家庭相簿', totalCount: 0 };
  }

  // 首頁 HTML 備援解析器
  try {
    const resp = UrlFetchApp.fetch(sharedUrl, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      }
    });
    if (resp.getResponseCode() !== 200) {
      return { ok: false, items: [], nextPageToken: '', albumTitle: '家庭相簿', totalCount: 0 };
    }
    const html = resp.getContentText('UTF-8');
    const albumTitle = extractAlbumTitle(html);
    const parsed = parseGooglePhotosItemsFromHtml(
      html,
      albumTitle,
      ids ? ids.albumId : '',
      ids ? ids.authKey : ''
    );
    if (parsed.items.length) {
      return {
        ok: true,
        items: parsed.items,
        nextPageToken: parsed.nextPageToken,
        albumTitle: albumTitle,
        totalCount: parsed.totalCount
      };
    }

    // 最後備援：純網址正規式
    const regex = /https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_\-]{30,}/g;
    const matches = html.match(regex) || [];
    const seen = {};
    const items = [];
    for (let i = 0; i < matches.length && items.length < 500; i++) {
      const base = matches[i];
      if (seen[base]) continue;
      seen[base] = true;
      items.push({
        mediaKey: '',
        base: base,
        videoBase: '',
        mediaType: 'photo',
        durationMs: 0,
        album: albumTitle,
        date: '',
        photoUrl: ''
      });
    }
    return {
      ok: items.length > 0,
      items: items,
      nextPageToken: '',
      albumTitle: albumTitle,
      totalCount: items.length
    };
  } catch (err) {
    return { ok: false, items: [], nextPageToken: '', albumTitle: '家庭相簿', totalCount: 0 };
  }
}

function formatPhotoPayloadItem(entry, indexInAlbum, albumTotal, albumSlot, albumCount) {
  const mediaType = entry.mediaType === 'video' || entry.mediaType === 'motion' ? entry.mediaType : 'photo';
  const vBase = entry.videoBase || entry.base;
  const durationSec = entry.durationMs > 0 ? Math.round(entry.durationMs / 100) / 10 : 0;
  const codePrefix = albumCount > 1 ? 'A' + (albumSlot + 1) + '-' : '';
  return {
    id: entry.mediaKey || ('gp_' + albumSlot + '_' + indexInAlbum),
    code: codePrefix + '#' + indexInAlbum,
    indexInAlbum: indexInAlbum,
    albumTotal: albumTotal || indexInAlbum,
    albumSlot: albumSlot,
    url: entry.base + '=w1600-h1200-no',
    photoUrl: entry.photoUrl || '',
    mediaType: mediaType,
    durationSec: durationSec,
    videoUrls: (mediaType === 'video' || mediaType === 'motion')
      ? [vBase + '=m22', vBase + '=m18', vBase + '=dv']
      : [],
    title: entry.album || '家庭相簿',
    album: entry.album || '家庭相簿',
    date: entry.date || '',
    source: 'gphotos'
  };
}

function getGooglePhotosBatch(albumUrls, cursorObj, reqBatchSize, targetIndex) {
  const batchSize = Math.min(200, Math.max(1, parseInt(reqBatchSize, 10) || CONFIG.BATCH_SIZE || 100));
  if (!albumUrls || !albumUrls.length) {
    return {
      items: [],
      meta: { batchNum: 1, batchSize: batchSize, albumIndex: 0, albumCount: 0, albumName: '', totalInAlbum: 0, hasMore: false, nextCursor: null }
    };
  }

  let albumIdx = cursorObj && Number(cursorObj.albumIdx) >= 0 ? Math.floor(Number(cursorObj.albumIdx)) : 0;
  if (albumIdx >= albumUrls.length) albumIdx = 0;

  let pageToken = (cursorObj && typeof cursorObj.pageToken === 'string') ? cursorObj.pageToken : '';
  let offset = cursorObj && Number(cursorObj.offset) >= 0 ? Math.floor(Number(cursorObj.offset)) : 0;
  let pageStartSeq = cursorObj && Number(cursorObj.pageStartSeq) >= 1 ? Math.floor(Number(cursorObj.pageStartSeq)) : 1;
  let batchNum = cursorObj && Number(cursorObj.batchNum) >= 1 ? Math.floor(Number(cursorObj.batchNum)) : 1;

  let page = null;

  // 若指定跳轉編號 targetIndex（例如直接跳到 #650），自動翻頁定位到該張所屬批次
  if (targetIndex && targetIndex > 0) {
    pageToken = '';
    pageStartSeq = 1;
    offset = 0;
    batchNum = 1;
    let batchesBefore = 0;
    for (let hop = 0; hop < (CONFIG.MAX_RPC_PAGES || 30); hop++) {
      const curPage = fetchAlbumPageWithFallback(albumUrls[albumIdx], pageToken);
      if (!curPage.items.length) break;
      page = curPage;
      const pageEndSeq = pageStartSeq + curPage.items.length - 1;
      if (targetIndex <= pageEndSeq || !curPage.nextPageToken) {
        const localIdx = Math.max(0, Math.min(curPage.items.length - 1, targetIndex - pageStartSeq));
        offset = Math.floor(localIdx / batchSize) * batchSize;
        batchNum = batchesBefore + Math.floor(localIdx / batchSize) + 1;
        break;
      }
      batchesBefore += Math.ceil(curPage.items.length / batchSize);
      pageStartSeq += curPage.items.length;
      pageToken = curPage.nextPageToken;
    }
  } else {
    page = fetchAlbumPageWithFallback(albumUrls[albumIdx], pageToken);
  }

  if (!page || !page.items.length) {
    return {
      items: [],
      meta: {
        batchNum: batchNum,
        batchSize: batchSize,
        albumIndex: albumIdx,
        albumCount: albumUrls.length,
        albumName: (page && page.albumTitle) || '家庭相簿',
        totalInAlbum: 0,
        hasMore: false,
        nextCursor: null
      }
    };
  }

  if (offset >= page.items.length) offset = 0;
  const taken = page.items.slice(offset, offset + batchSize);
  const albumTotal = page.totalCount || (pageStartSeq + page.items.length - 1);
  const items = [];
  for (let i = 0; i < taken.length; i++) {
    items.push(formatPhotoPayloadItem(taken[i], pageStartSeq + offset + i, albumTotal, albumIdx, albumUrls.length));
  }

  let nextCursor;
  if (offset + taken.length < page.items.length) {
    nextCursor = {
      albumIdx: albumIdx,
      pageToken: pageToken,
      offset: offset + taken.length,
      pageStartSeq: pageStartSeq,
      batchNum: batchNum + 1
    };
  } else if (page.nextPageToken) {
    nextCursor = {
      albumIdx: albumIdx,
      pageToken: page.nextPageToken,
      offset: 0,
      pageStartSeq: pageStartSeq + page.items.length,
      batchNum: batchNum + 1
    };
  } else {
    const nextAlbumIdx = (albumIdx + 1) % albumUrls.length;
    nextCursor = {
      albumIdx: nextAlbumIdx,
      pageToken: '',
      offset: 0,
      pageStartSeq: 1,
      batchNum: nextAlbumIdx === 0 ? 1 : batchNum + 1
    };
  }

  const hasMore = !(
    albumUrls.length === 1 &&
    !page.nextPageToken &&
    offset === 0 &&
    taken.length >= page.items.length
  );

  return {
    items: items,
    meta: {
      batchNum: batchNum,
      batchSize: batchSize,
      albumIndex: albumIdx,
      albumCount: albumUrls.length,
      albumName: page.albumTitle || '家庭相簿',
      totalInAlbum: albumTotal,
      hasMore: hasMore,
      nextCursor: hasMore ? nextCursor : null
    }
  };
}

// ==================== 4. YOUTUBE 關鍵字搜尋（三層備援） ====================
function searchYoutubeVideos(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (!q) {
    return { ok: true, gasVersion: GAS_VERSION, query: '', source: 'none', items: [], debug: '' };
  }

  const cache = CacheService.getScriptCache();
  const cacheKey = makeCacheKey('yt_q_v2_', q.toLowerCase());
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  let items = [];
  let source = 'none';
  const debugParts = [];

  // 第一層：若使用者已開啟 Apps Script 內建「YouTube Data API v3」進階服務，優先走官方 API
  if (typeof YouTube !== 'undefined' && YouTube.Search && typeof YouTube.Search.list === 'function') {
    try {
      const apiRes = YouTube.Search.list('id,snippet', {
        q: q,
        type: 'video',
        maxResults: 8,
        regionCode: 'TW',
        relevanceLanguage: 'zh-Hant',
        videoEmbeddable: 'true',
        safeSearch: 'moderate'
      });
      const apiItems = (apiRes && apiRes.items) || [];
      for (let i = 0; i < apiItems.length; i++) {
        const entry = apiItems[i];
        const vid = entry && entry.id && entry.id.videoId;
        const sn = (entry && entry.snippet) || {};
        if (!vid) continue;
        items.push({
          videoId: vid,
          title: cleanText(sn.title || ''),
          channel: cleanText(sn.channelTitle || ''),
          thumbnail: 'https://i.ytimg.com/vi/' + vid + '/mqdefault.jpg',
          duration: '',
          live: sn.liveBroadcastContent === 'live'
        });
      }
      if (items.length) {
        source = 'api';
      } else {
        debugParts.push('api:0');
      }
    } catch (apiErr) {
      debugParts.push('apiErr:' + String(apiErr && apiErr.message ? apiErr.message : apiErr).slice(0, 60));
      items = [];
    }
  }

  // 第二層（免設定主力）：YouTube Innertube JSON API
  if (!items.length) {
    const itRes = fetchYoutubeSearchInnertube(q);
    if (itRes.items && itRes.items.length) {
      items = itRes.items;
      source = 'innertube';
    } else if (itRes.debug) {
      debugParts.push(itRes.debug);
    }
  }

  // 第三層（最終備援）：網頁版 ytInitialData 解析
  if (!items.length) {
    const webRes = fetchYoutubeSearchWeb(q);
    if (webRes.items && webRes.items.length) {
      items = webRes.items;
      source = 'web';
    } else if (webRes.debug) {
      debugParts.push(webRes.debug);
    }
  }

  const payload = {
    ok: true,
    gasVersion: GAS_VERSION,
    query: q,
    source: source,
    items: items,
    debug: items.length ? '' : debugParts.join(' | ')
  };

  if (items.length) {
    try {
      cache.put(cacheKey, JSON.stringify(payload), 600);
    } catch (e) {}
  }

  return payload;
}

function joinYoutubeRuns(obj) {
  if (!obj) return '';
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (Array.isArray(obj.runs)) {
    const parts = [];
    for (let i = 0; i < obj.runs.length; i++) {
      if (obj.runs[i] && typeof obj.runs[i].text === 'string') {
        parts.push(obj.runs[i].text);
      }
    }
    return parts.join('');
  }
  return '';
}

function extractYoutubeVideosFromTree(root, maxCount) {
  const limit = maxCount || 8;
  const items = [];
  const seen = {};

  function walk(node) {
    if (!node || typeof node !== 'object' || items.length >= limit) return;
    if (node.videoRenderer && node.videoRenderer.videoId) {
      const v = node.videoRenderer;
      const vid = String(v.videoId);
      if (!seen[vid]) {
        seen[vid] = true;
        const title = joinYoutubeRuns(v.title);
        const channel =
          joinYoutubeRuns(v.ownerText) ||
          joinYoutubeRuns(v.longBylineText) ||
          joinYoutubeRuns(v.shortBylineText);
        const duration = (v.lengthText && v.lengthText.simpleText) || '';
        let isLive = !duration;
        if (!isLive && Array.isArray(v.badges)) {
          for (let b = 0; b < v.badges.length; b++) {
            const label =
              (v.badges[b] && v.badges[b].metadataBadgeRenderer && v.badges[b].metadataBadgeRenderer.label) || '';
            if (/LIVE|直播/i.test(label)) {
              isLive = true;
              break;
            }
          }
        }
        if (!isLive && Array.isArray(v.thumbnailOverlays)) {
          for (let o = 0; o < v.thumbnailOverlays.length; o++) {
            const overlay = v.thumbnailOverlays[o] && v.thumbnailOverlays[o].thumbnailOverlayTimeStatusRenderer;
            if (overlay && overlay.style === 'LIVE') {
              isLive = true;
              break;
            }
          }
        }
        if (title) {
          items.push({
            videoId: vid,
            title: title,
            channel: channel,
            thumbnail: 'https://i.ytimg.com/vi/' + vid + '/mqdefault.jpg',
            duration: isLive ? '' : duration,
            live: isLive
          });
        }
      }
      return;
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length && items.length < limit; i++) {
        walk(node[i]);
      }
    } else {
      const keys = Object.keys(node);
      for (let k = 0; k < keys.length && items.length < limit; k++) {
        walk(node[keys[k]]);
      }
    }
  }

  walk(root);
  return items;
}

function fetchYoutubeSearchInnertube(q) {
  try {
    const resp = UrlFetchApp.fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        'Accept-Language': 'zh-TW,zh;q=0.9',
        'Origin': 'https://www.youtube.com',
        'Referer': 'https://www.youtube.com/'
      },
      payload: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20261201.00.00',
            hl: 'zh-TW',
            gl: 'TW'
          }
        },
        query: q
      })
    });
    const code = resp.getResponseCode();
    if (code !== 200) {
      return { items: [], debug: 'innertubeHTTP:' + code };
    }
    const data = JSON.parse(resp.getContentText('UTF-8'));
    const items = extractYoutubeVideosFromTree(data, 8);
    return { items: items, debug: items.length ? '' : 'innertube:0' };
  } catch (err) {
    return { items: [], debug: 'innertubeErr:' + String(err && err.message ? err.message : err).slice(0, 60) };
  }
}

function extractBalancedJson(str, startIdx) {
  const first = str.indexOf('{', startIdx);
  if (first === -1) return '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = first; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return str.slice(first, i + 1);
      }
    }
  }
  return '';
}

function fetchYoutubeSearchWeb(q) {
  try {
    const searchUrl =
      'https://www.youtube.com/results?search_query=' +
      encodeURIComponent(q) +
      '&hl=zh-TW&gl=TW';

    const resp = UrlFetchApp.fetch(searchUrl, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        'Accept-Language': 'zh-TW,zh;q=0.9',
        'Cookie': 'CONSENT=YES+cb.20210328-17-p0.en+FX+667; SOCS=CAI'
      }
    });
    const code = resp.getResponseCode();
    if (code !== 200) return { items: [], debug: 'webHTTP:' + code };

    const html = resp.getContentText('UTF-8');
    const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
    let markerIdx = -1;
    let markerLen = 0;
    for (let m = 0; m < markers.length; m++) {
      const idx = html.indexOf(markers[m]);
      if (idx !== -1) {
        markerIdx = idx;
        markerLen = markers[m].length;
        break;
      }
    }
    if (markerIdx === -1) return { items: [], debug: 'webNoMarker' };

    const jsonText = extractBalancedJson(html, markerIdx + markerLen);
    if (!jsonText) return { items: [], debug: 'webBadJson' };

    const data = JSON.parse(jsonText);
    const items = extractYoutubeVideosFromTree(data, 8);
    return { items: items, debug: items.length ? '' : 'web:0' };
  } catch (err) {
    return { items: [], debug: 'webErr:' + String(err && err.message ? err.message : err).slice(0, 60) };
  }
}

// ==================== 5. 雙北公車即時動態 (大臺北公車 ebus.gov.taipei) ====================
const EBUS_ORIGIN = 'https://ebus.gov.taipei';
const EBUS_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

function decodeHtmlEntitiesSimple(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'");
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const a1 = Number(lat1);
  const o1 = Number(lon1);
  const a2 = Number(lat2);
  const o2 = Number(lon2);
  if (!isFinite(a1) || !isFinite(o1) || !isFinite(a2) || !isFinite(o2)) return 999999;
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (a2 - a1) * toRad;
  const dLon = (o2 - o1) * toRad;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(a1 * toRad) * Math.cos(a2 * toRad) * sinLon * sinLon;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h))));
}

function formatBusEta(etaRaw, nextDepTime) {
  const eta = Number(etaRaw);
  const dep = String(nextDepTime || '').trim();
  if (isFinite(eta) && eta >= 0 && eta <= 180) {
    return { statusText: '進站中', statusLevel: 'soon', sortKey: Math.max(0, eta) };
  }
  if (isFinite(eta) && eta > 180 && eta < 65500) {
    return {
      statusText: Math.floor(eta / 60) + ' 分',
      statusLevel: eta <= 600 ? 'near' : 'normal',
      sortKey: eta
    };
  }
  if (eta === 65531) return { statusText: '客滿', statusLevel: 'none', sortKey: 91000 };
  if (eta === 65529 || eta === -5) return { statusText: '等待發車', statusLevel: 'sched', sortKey: 89000 };
  if (eta === 65534 || eta === -3) return { statusText: '末班已過', statusLevel: 'none', sortKey: 94000 };
  if (eta === 65533 || eta === -2) return { statusText: '交管不停', statusLevel: 'none', sortKey: 93000 };
  if (eta === 65532 || eta === -4) return { statusText: '今日未營運', statusLevel: 'none', sortKey: 95000 };
  if (eta === 65530) return { statusText: '查無資料', statusLevel: 'none', sortKey: 96000 };

  const depMatch = dep.match(/^(\d{1,2}):(\d{2})$/);
  if (depMatch) {
    const mins = parseInt(depMatch[1], 10) * 60 + parseInt(depMatch[2], 10);
    return { statusText: dep + ' 發車', statusLevel: 'sched', sortKey: 80000 + mins };
  }
  return { statusText: '尚未發車', statusLevel: 'none', sortKey: 90000 };
}

function getEbusSession(forceRefresh) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'ebus_sess_v1';
  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (parsed && parsed.cookie && parsed.token) return parsed;
      } catch (e) {}
    }
  }

  const resp = UrlFetchApp.fetch(EBUS_ORIGIN + '/Query/NearBus', {
    muteHttpExceptions: true,
    followRedirects: true,
    headers: {
      'User-Agent': EBUS_UA,
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
    }
  });
  const allHeaders = typeof resp.getAllHeaders === 'function' ? resp.getAllHeaders() : (resp.getHeaders() || {});
  let rawCookies = allHeaders['Set-Cookie'] || allHeaders['set-cookie'] || [];
  if (!Array.isArray(rawCookies)) rawCookies = [String(rawCookies)];

  const cookieMap = {};
  for (let i = 0; i < rawCookies.length; i++) {
    const part = String(rawCookies[i] || '').split(';')[0].trim();
    const eq = part.indexOf('=');
    if (eq > 0) {
      cookieMap[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
  }
  const cookieParts = [];
  for (const name in cookieMap) {
    cookieParts.push(name + '=' + cookieMap[name]);
  }
  const cookieHeader = cookieParts.join('; ');

  const html = resp.getContentText('UTF-8') || '';
  const tokMatch =
    html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/i) ||
    html.match(/value="([^"]+)"[^>]*name="__RequestVerificationToken"/i);
  const token = tokMatch ? tokMatch[1] : '';

  const sess = { cookie: cookieHeader, token: token };
  if (sess.cookie && sess.token) {
    try { cache.put(cacheKey, JSON.stringify(sess), 1200); } catch (e) {}
  }
  return sess;
}

function buildEbusFormBody(token, fields) {
  const parts = [
    '__RequestVerificationToken=' + encodeURIComponent(token || ''),
    'X-Requested-With=XMLHttpRequest'
  ];
  if (fields) {
    for (const k in fields) {
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(fields[k])));
    }
  }
  return parts.join('&');
}

function ebusPost(path, fields, allowRetry) {
  const sess = getEbusSession(false);
  const resp = UrlFetchApp.fetch(EBUS_ORIGIN + path, {
    method: 'post',
    muteHttpExceptions: true,
    contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
    headers: {
      'Cookie': sess.cookie,
      'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': EBUS_UA,
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
    },
    payload: buildEbusFormBody(sess.token, fields)
  });

  const code = resp.getResponseCode();
  const text = resp.getContentText('UTF-8') || '';
  const isTokenError =
    code !== 200 ||
    (text.indexOf('<!DOCTYPE') !== -1 && text.indexOf('__RequestVerificationToken') !== -1);

  if (isTokenError && allowRetry !== false) {
    const fresh = getEbusSession(true);
    return UrlFetchApp.fetch(EBUS_ORIGIN + path, {
      method: 'post',
      muteHttpExceptions: true,
      contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
      headers: {
        'Cookie': fresh.cookie,
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': EBUS_UA,
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      },
      payload: buildEbusFormBody(fresh.token, fields)
    });
  }
  return resp;
}

function fetchNearbyStopsEbus(lat, lon, range) {
  const r = Math.min(800, Math.max(100, Math.round(Number(range) || 400)));
  const cache = CacheService.getScriptCache();
  const cacheKey = makeCacheKey('ebus_near_v1_', Number(lat).toFixed(3) + ',' + Number(lon).toFixed(3) + ',' + r);
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  const resp = ebusPost('/Query/StopsByCoords', {
    lat: String(lat),
    lng: String(lon),
    range: String(r)
  }, true);

  let stops = [];
  if (resp.getResponseCode() === 200) {
    const html = resp.getContentText('UTF-8') || '';
    const m = html.match(/data-untrustedinput="([^"]+)"/i);
    if (m && m[1] && m[1] !== 'null') {
      try {
        const rawArr = JSON.parse(decodeHtmlEntitiesSimple(m[1]));
        if (Array.isArray(rawArr)) {
          stops = rawArr.map(function (s) {
            return {
              stopId: String(s.StopId || ''),
              stopName: String(s.StopName || ''),
              lat: Number(s.StopLat) || 0,
              lon: Number(s.StopLng) || 0,
              distance: Math.round(Number(s.distance) || 0)
            };
          }).filter(function (s) { return !!s.stopId; });
          stops.sort(function (a, b) { return a.distance - b.distance; });
        }
      } catch (e) {}
    }
  }

  if (!stops.length && r < 750) {
    return fetchNearbyStopsEbus(lat, lon, 800);
  }

  if (stops.length) {
    try { cache.put(cacheKey, JSON.stringify(stops), 1800); } catch (e) {}
  }
  return stops;
}

function getStopStaticMeta(stopId) {
  const sid = String(stopId || '').trim();
  if (!sid) return { stopId: '', stopName: '', routes: [] };

  const cache = CacheService.getScriptCache();
  const cacheKey = 'ebus_smeta_v1_' + sid;
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  let meta = { stopId: sid, stopName: sid, routes: [] };
  try {
    const resp = UrlFetchApp.fetch(EBUS_ORIGIN + '/Stop/RoutesOfStop?Stopid=' + encodeURIComponent(sid), {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: {
        'User-Agent': EBUS_UA,
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      }
    });
    if (resp.getResponseCode() === 200) {
      const html = resp.getContentText('UTF-8') || '';
      const marker = 'var myJsonString = JSON.stringify(';
      const mIdx = html.indexOf(marker);
      let parsedFromJson = false;
      if (mIdx !== -1) {
        const jsonText = extractBalancedJson(html, mIdx + marker.length);
        if (jsonText) {
          try {
            const obj = JSON.parse(jsonText);
            meta.stopName = String(obj.Name || sid).trim();
            const rList = Array.isArray(obj.RoutesNumber) ? obj.RoutesNumber : [];
            meta.routes = rList.map(function (r) {
              const dir = Number(r.StopDirection) || 0;
              const destRaw = dir === 1 ? r.BeginStop : r.LastStop;
              return {
                routeId: String(r.UniRouteId || '').trim(),
                routeName: String(r.Name || '').trim(),
                dir: dir,
                dest: destRaw ? '往 ' + String(destRaw).trim() : ''
              };
            }).filter(function (r) { return !!r.routeId && !!r.routeName; });
            parsedFromJson = meta.routes.length > 0;
          } catch (je) {}
        }
      }

      if (!parsedFromJson) {
        const titleM = html.match(/class="routelist-text"[^>]*>([\s\S]*?)<\/p>/i);
        if (titleM) meta.stopName = titleM[1].replace(/<[^>]+>/g, '').trim() || sid;
        const ulM = html.match(/<ul class="auto-list-pool routelist-list-pool">([\s\S]*?)<\/ul>/i);
        if (ulM) {
          const liRe = /<li>([\s\S]*?)<\/li>/gi;
          let m;
          const rows = [];
          while ((m = liRe.exec(ulM[1])) !== null) {
            const blk = m[1];
            const ridM = blk.match(/name="item\.UniRouteId"[^>]*value="([^"]+)"/i);
            const dirM = blk.match(/name="item\.StopDirection"[^>]*value="([^"]+)"/i);
            const busM = blk.match(/class="auto-list-routelist-bus"[^>]*>([\s\S]*?)<\/p>/i);
            const plcM = blk.match(/class="auto-list-routelist-place"[^>]*>([\s\S]*?)<\/p>/i);
            if (ridM && busM) {
              rows.push({
                routeId: ridM[1].trim(),
                routeName: busM[1].replace(/<[^>]+>/g, '').trim(),
                dir: dirM ? parseInt(dirM[1], 10) || 0 : 0,
                dest: plcM ? plcM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : ''
              });
            }
          }
          meta.routes = rows;
        }
      }
    }
  } catch (e) {}

  if (meta.routes.length) {
    try { cache.put(cacheKey, JSON.stringify(meta), 21600); } catch (e) {}
  }
  return meta;
}

function parseEbusStatusPayload(text) {
  let parsed = JSON.parse(text);
  if (typeof parsed === 'string') parsed = JSON.parse(parsed);
  return Array.isArray(parsed) ? parsed : [];
}

function fetchStopStatusesBatch(stopIds) {
  const uniqueIds = [];
  const seen = {};
  for (let i = 0; i < (stopIds || []).length; i++) {
    const sid = String(stopIds[i] || '').trim();
    if (!sid || seen[sid]) continue;
    seen[sid] = true;
    uniqueIds.push(sid);
  }

  const resultMap = {};
  const cache = CacheService.getScriptCache();
  const missing = [];

  for (let i = 0; i < uniqueIds.length; i++) {
    const sid = uniqueIds[i];
    const cached = cache.get('ebus_slive_v1_' + sid);
    if (cached) {
      try {
        resultMap[sid] = JSON.parse(cached);
        continue;
      } catch (e) {}
    }
    missing.push(sid);
  }

  if (!missing.length) return resultMap;

  const fetchBatch = function (ids, sess) {
    const reqs = ids.map(function (sid) {
      return {
        url: EBUS_ORIGIN + '/Stop/StopStatusOfStop?stopid=' + encodeURIComponent(sid),
        method: 'post',
        muteHttpExceptions: true,
        contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
        headers: {
          'Cookie': sess.cookie,
          'X-Requested-With': 'XMLHttpRequest',
          'User-Agent': EBUS_UA,
          'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
        },
        payload: buildEbusFormBody(sess.token, {})
      };
    });
    return UrlFetchApp.fetchAll(reqs);
  };

  let sess = getEbusSession(false);
  let resps = [];
  try {
    resps = fetchBatch(missing, sess);
  } catch (e) {
    resps = [];
  }

  const retryIds = [];
  for (let i = 0; i < missing.length; i++) {
    const sid = missing[i];
    const resp = resps[i];
    let ok = false;
    if (resp && resp.getResponseCode() === 200) {
      try {
        const arr = parseEbusStatusPayload(resp.getContentText('UTF-8') || '');
        resultMap[sid] = arr;
        try { cache.put('ebus_slive_v1_' + sid, JSON.stringify(arr), 20); } catch (ce) {}
        ok = true;
      } catch (pe) {}
    }
    if (!ok) retryIds.push(sid);
  }

  if (retryIds.length) {
    try {
      const fresh = getEbusSession(true);
      const retryResps = fetchBatch(retryIds, fresh);
      for (let i = 0; i < retryIds.length; i++) {
        const sid = retryIds[i];
        const resp = retryResps[i];
        if (resp && resp.getResponseCode() === 200) {
          try {
            const arr = parseEbusStatusPayload(resp.getContentText('UTF-8') || '');
            resultMap[sid] = arr;
            try { cache.put('ebus_slive_v1_' + sid, JSON.stringify(arr), 20); } catch (ce) {}
          } catch (pe) {
            resultMap[sid] = [];
          }
        } else {
          resultMap[sid] = [];
        }
      }
    } catch (e) {
      for (let i = 0; i < retryIds.length; i++) resultMap[retryIds[i]] = [];
    }
  }

  return resultMap;
}

function splitBusFilterTokens(raw) {
  return String(raw || '')
    .split(/[,，、\s]+/)
    .map(function (t) { return t.trim().toUpperCase(); })
    .filter(function (t) { return t.length > 0; });
}

function routeMatchesFilterTokens(routeName, tokens) {
  if (!tokens || !tokens.length) return true;
  const rn = String(routeName || '').trim().toUpperCase();
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (rn === tk || rn.indexOf(tk) === 0) return true;
  }
  return false;
}

function buildStopArrivalItems(meta, statuses, routeFilterTokens, specificRouteId, specificRouteName) {
  const routes = meta && Array.isArray(meta.routes) ? meta.routes : [];
  const live = Array.isArray(statuses) ? statuses : [];
  const out = [];

  for (let i = 0; i < routes.length; i++) {
    const r = routes[i];
    if (specificRouteId) {
      if (r.routeId !== specificRouteId) continue;
    } else if (specificRouteName) {
      if (String(r.routeName || '').trim().toUpperCase() !== String(specificRouteName).trim().toUpperCase()) continue;
    } else if (routeFilterTokens && routeFilterTokens.length) {
      if (!routeMatchesFilterTokens(r.routeName, routeFilterTokens)) continue;
    }

    let matched = null;
    for (let j = 0; j < live.length; j++) {
      const s = live[j];
      if (s.UniRouteId === r.routeId && (Number(s.RouteDirect) === -1 || Number(s.RouteDirect) === r.dir)) {
        matched = s;
        break;
      }
    }
    if (!matched) {
      for (let j = 0; j < live.length; j++) {
        if (live[j].UniRouteId === r.routeId) {
          matched = live[j];
          break;
        }
      }
    }

    const etaRaw = matched ? matched.ETA : 65535;
    const nextDep = matched ? String(matched.NextDepTime || '').trim() : '';
    const formatted = formatBusEta(etaRaw, nextDep);

    out.push({
      routeId: r.routeId,
      routeName: r.routeName,
      stopId: meta.stopId,
      stopName: meta.stopName,
      dest: r.dest || '',
      etaSec: (isFinite(Number(etaRaw)) && Number(etaRaw) >= 0 && Number(etaRaw) < 65500) ? Number(etaRaw) : -1,
      statusText: formatted.statusText,
      statusLevel: formatted.statusLevel,
      nextDepTime: nextDep,
      busLicense: matched ? String(matched.BusLicense || '') : '',
      lowFloor: !!(matched && Number(matched.BusType) === 2),
      sortKey: formatted.sortKey
    });
  }
  return out;
}

function handleBusAction(params) {
  const mode = String(params.mode || 'nearby') === 'watch' ? 'watch' : 'nearby';
  const lat = parseFloat(params.lat) || 25.0080;
  const lon = parseFloat(params.lon) || 121.5150;
  const range = parseInt(params.range, 10) || 400;
  const requestedStopId = String(params.activeStopId || '').trim();
  const filterTokens = splitBusFilterTokens(params.routeFilter);

  let watches = [];
  if (params.watches) {
    try {
      const parsed = JSON.parse(String(params.watches));
      if (Array.isArray(parsed)) watches = parsed.slice(0, 8);
    } catch (e) {
      watches = [];
    }
  }

  let items = [];
  let nearbyStops = [];
  let activeStopId = '';
  let activeStopName = '';

  if (mode === 'watch' && watches.length) {
    const stopIds = [];
    const seenSid = {};
    for (let i = 0; i < watches.length; i++) {
      const sid = String((watches[i] && watches[i].stopId) || '').trim();
      if (sid && !seenSid[sid]) {
        seenSid[sid] = true;
        stopIds.push(sid);
      }
    }

    const metaMap = {};
    for (let i = 0; i < stopIds.length; i++) {
      metaMap[stopIds[i]] = getStopStaticMeta(stopIds[i]);
    }
    const statusMap = fetchStopStatusesBatch(stopIds);

    const dedupe = {};
    for (let i = 0; i < watches.length; i++) {
      const w = watches[i] || {};
      const sid = String(w.stopId || '').trim();
      if (!sid || !metaMap[sid]) continue;
      const built = w.type === 'route'
        ? buildStopArrivalItems(
            metaMap[sid],
            statusMap[sid] || [],
            null,
            String(w.routeId || '').trim(),
            String(w.routeName || '').trim()
          )
        : buildStopArrivalItems(
            metaMap[sid],
            statusMap[sid] || [],
            splitBusFilterTokens(w.routeFilter),
            '',
            ''
          );
      for (let j = 0; j < built.length; j++) {
        const it = built[j];
        const key = it.stopId + '|' + it.routeId + '|' + it.dest;
        if (!dedupe[key]) {
          dedupe[key] = true;
          it.watchId = String(w.id || '');
          items.push(it);
        }
      }
    }
  } else {
    nearbyStops = fetchNearbyStopsEbus(lat, lon, range);
    if (filterTokens.length && !requestedStopId && nearbyStops.length) {
      const scanStops = nearbyStops.slice(0, 4);
      const scanIds = scanStops.map(function (s) { return s.stopId; });
      const statusMap = fetchStopStatusesBatch(scanIds);
      const dedupe = {};
      for (let i = 0; i < scanIds.length; i++) {
        const sid = scanIds[i];
        const meta = getStopStaticMeta(sid);
        const built = buildStopArrivalItems(meta, statusMap[sid] || [], filterTokens, '', '');
        for (let j = 0; j < built.length; j++) {
          const it = built[j];
          const key = it.stopId + '|' + it.routeId + '|' + it.dest;
          if (!dedupe[key]) {
            dedupe[key] = true;
            items.push(it);
          }
        }
      }
      activeStopName = '附近符合條件站牌';
    } else if (nearbyStops.length) {
      const matchRequested = requestedStopId && nearbyStops.some(function (s) { return s.stopId === requestedStopId; });
      const targetStop = matchRequested
        ? nearbyStops.filter(function (s) { return s.stopId === requestedStopId; })[0]
        : nearbyStops[0];
      activeStopId = targetStop.stopId;
      activeStopName = targetStop.stopName;
      const meta = getStopStaticMeta(activeStopId);
      const statusMap = fetchStopStatusesBatch([activeStopId]);
      items = buildStopArrivalItems(meta, statusMap[activeStopId] || [], filterTokens, '', '');
    }
  }

  items.sort(function (a, b) {
    if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
    return String(a.routeName || '').localeCompare(String(b.routeName || ''), 'zh-Hant');
  });

  return {
    ok: true,
    gasVersion: GAS_VERSION,
    updatedAt: new Date().toISOString(),
    mode: mode,
    nearbyStops: nearbyStops.slice(0, 8),
    activeStopId: activeStopId,
    activeStopName: activeStopName,
    items: items
  };
}

function attachStopRoutePreviews(stops, limitCount) {
  const n = Math.min(stops.length, limitCount || 6);
  for (let i = 0; i < n; i++) {
    const meta = getStopStaticMeta(stops[i].stopId);
    const seenR = {};
    const preview = [];
    for (let j = 0; j < meta.routes.length && preview.length < 6; j++) {
      const rn = meta.routes[j].routeName;
      if (rn && !seenR[rn]) {
        seenR[rn] = true;
        preview.push(rn);
      }
    }
    stops[i].routes = preview;
  }
  return stops;
}

function handleBusSearch(params) {
  const type = String(params.type || 'stop').trim();
  const q = String(params.q || '').trim();
  const lat = parseFloat(params.lat) || 25.0080;
  const lon = parseFloat(params.lon) || 121.5150;

  if (type === 'nearby') {
    const stops = fetchNearbyStopsEbus(lat, lon, 500).slice(0, 10);
    attachStopRoutePreviews(stops, 6);
    return { ok: true, gasVersion: GAS_VERSION, type: 'nearby', items: stops };
  }

  if (!q) {
    return { ok: true, gasVersion: GAS_VERSION, type: type, items: [] };
  }

  if (type === 'route') {
    const resp = ebusPost('/Query/QBusRoute', { 'QueryModel.QueryString': q }, true);
    const items = [];
    if (resp.getResponseCode() === 200) {
      const html = resp.getContentText('UTF-8') || '';
      const liRe = /<li>([\s\S]*?)<\/li>/gi;
      let m;
      while ((m = liRe.exec(html)) !== null && items.length < 15) {
        const blk = m[1];
        const idM = blk.match(/routeid=([A-Za-z0-9]+)/i);
        const nameM = blk.match(/class="auto-list-findroute-bus"[^>]*>([\s\S]*?)<\/p>/i);
        const placeM = blk.match(/class="auto-list-findroute-place"[^>]*>([\s\S]*?)<\/p>/i);
        if (idM && nameM) {
          items.push({
            routeId: idM[1].trim(),
            routeName: nameM[1].replace(/<[^>]+>/g, '').trim(),
            desc: placeM ? placeM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : ''
          });
        }
      }
    }
    return { ok: true, gasVersion: GAS_VERSION, type: 'route', items: items };
  }

  // type === 'stop'
  const resp = ebusPost('/Query/QBusStopBykeyword2?keyword=' + encodeURIComponent(q), {}, true);
  let baseStops = [];
  if (resp.getResponseCode() === 200) {
    try {
      const raw = JSON.parse(resp.getContentText('UTF-8') || '[]');
      if (Array.isArray(raw)) baseStops = raw.slice(0, 5);
    } catch (e) {}
  }

  const expanded = [];
  const seen = {};
  for (let i = 0; i < baseStops.length; i++) {
    const b = baseStops[i];
    const bName = String(b.StopName || '').trim();
    const bLat = Number(b.StopLat) || 0;
    const bLon = Number(b.StopLng) || 0;
    let foundDir = false;
    if (bLat && bLon) {
      const near = fetchNearbyStopsEbus(bLat, bLon, 160);
      for (let j = 0; j < near.length; j++) {
        const ns = near[j];
        if (bName && ns.stopName.indexOf(bName) === 0 && !seen[ns.stopId]) {
          seen[ns.stopId] = true;
          expanded.push({
            stopId: ns.stopId,
            stopName: ns.stopName,
            lat: ns.lat,
            lon: ns.lon,
            distance: haversineMeters(lat, lon, ns.lat, ns.lon)
          });
          foundDir = true;
        }
      }
    }
    if (!foundDir && b.StopId && !seen[String(b.StopId)]) {
      const sid = String(b.StopId);
      seen[sid] = true;
      expanded.push({
        stopId: sid,
        stopName: bName || sid,
        lat: bLat,
        lon: bLon,
        distance: (bLat && bLon) ? haversineMeters(lat, lon, bLat, bLon) : null
      });
    }
  }

  const finalStops = expanded.slice(0, 10);
  attachStopRoutePreviews(finalStops, 6);
  return { ok: true, gasVersion: GAS_VERSION, type: 'stop', items: finalStops };
}

function handleBusRouteStops(params) {
  const routeId = String(params.routeId || '').trim();
  const lat = parseFloat(params.lat) || 25.0080;
  const lon = parseFloat(params.lon) || 121.5150;
  if (!routeId) return { ok: false, error: '缺少 routeId' };

  const cache = CacheService.getScriptCache();
  const cacheKey = 'ebus_rjson_v1_' + routeId;
  let routeObj = null;
  const cached = cache.get(cacheKey);
  if (cached) {
    try { routeObj = JSON.parse(cached); } catch (e) {}
  }

  if (!routeObj) {
    const resp = UrlFetchApp.fetch(EBUS_ORIGIN + '/Route/StopsOfRoute?routeid=' + encodeURIComponent(routeId), {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: {
        'User-Agent': EBUS_UA,
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      }
    });
    if (resp.getResponseCode() !== 200) {
      return { ok: false, error: '無法讀取公車路線站序' };
    }
    const html = resp.getContentText('UTF-8') || '';
    const marker = 'var routeJsonString = JSON.stringify(';
    const mIdx = html.indexOf(marker);
    if (mIdx === -1) return { ok: false, error: '無法解析路線資料' };
    const jsonText = extractBalancedJson(html, mIdx + marker.length);
    if (!jsonText) return { ok: false, error: '無法解析路線 JSON' };
    const full = JSON.parse(jsonText);
    routeObj = {
      routeId: String(full.UniRouteId || routeId),
      routeName: String(full.Name || '').trim(),
      beginStop: String(full.BeginStop || '').trim(),
      lastStop: String(full.LastStop || '').trim(),
      goRaw: Array.isArray(full.GoDirStops) ? full.GoDirStops.map(function (s) {
        return { stopId: String(s.UniStopId || ''), stopName: String(s.Name || '').trim(), lat: Number(s.Latitude) || 0, lon: Number(s.Longitude) || 0 };
      }).filter(function (s) { return !!s.stopId; }) : [],
      backRaw: Array.isArray(full.BackDirStops) ? full.BackDirStops.map(function (s) {
        return { stopId: String(s.UniStopId || ''), stopName: String(s.Name || '').trim(), lat: Number(s.Latitude) || 0, lon: Number(s.Longitude) || 0 };
      }).filter(function (s) { return !!s.stopId; }) : []
    };
    cachePutChunked(cache, cacheKey, JSON.stringify(routeObj), 21600);
  }

  const goLabel = routeObj.lastStop ? '去程 往 ' + routeObj.lastStop : '去程';
  const backLabel = routeObj.beginStop ? '返程 往 ' + routeObj.beginStop : '返程';
  const decorate = function (arr, dir, dest) {
    return (arr || []).map(function (s, idx) {
      return {
        stopId: s.stopId,
        stopName: s.stopName,
        seq: idx + 1,
        dir: dir,
        dest: dest,
        lat: s.lat,
        lon: s.lon,
        distanceM: (s.lat && s.lon) ? haversineMeters(lat, lon, s.lat, s.lon) : 999999
      };
    });
  };

  return {
    ok: true,
    gasVersion: GAS_VERSION,
    routeId: routeObj.routeId,
    routeName: routeObj.routeName,
    goLabel: goLabel,
    backLabel: backLabel,
    goStops: decorate(routeObj.goRaw, 0, routeObj.lastStop ? '往 ' + routeObj.lastStop : '去程'),
    backStops: decorate(routeObj.backRaw, 1, routeObj.beginStop ? '往 ' + routeObj.beginStop : '返程')
  };
}

// ==================== 6. Google 相簿單張拍攝地點查詢 (v2.10) ====================
function parsePhotoShareUrl(photoUrl) {
  const url = String(photoUrl || '').trim();
  const m = url.match(/\/share\/([^/?#]+)\/photo\/([^/?#]+)/);
  if (!m) return { albumId: '', mediaKey: '', authKey: '' };
  const keyMatch = url.match(/[?&]key=([^&#]+)/);
  return {
    albumId: decodeURIComponent(m[1] || ''),
    mediaKey: decodeURIComponent(m[2] || ''),
    authKey: keyMatch ? decodeURIComponent(keyMatch[1] || '') : ''
  };
}

function isPlausibleLatLon(lat, lon) {
  if (typeof lat !== 'number' || typeof lon !== 'number') return false;
  if (!isFinite(lat) || !isFinite(lon)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  if (Math.abs(lat) < 0.001 && Math.abs(lon) < 0.001) return false;
  // 排除純整數像素尺寸（例如 [1920, 1080] 或 [40, 30]）
  if (Math.floor(lat) === lat && Math.floor(lon) === lon) return false;
  return true;
}

function findLatLonInNode(node, depth) {
  if (depth > 6 || node === null || node === undefined) return null;
  if (!Array.isArray(node)) return null;
  if (node.length >= 2 && isPlausibleLatLon(node[0], node[1])) {
    return { lat: node[0], lon: node[1] };
  }
  for (let i = 0; i < node.length; i++) {
    const child = node[i];
    if (Array.isArray(child)) {
      const hit = findLatLonInNode(child, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function extractPlaceStringFromNode(node, depth) {
  if (depth > 5 || node === null || node === undefined) return '';
  if (typeof node === 'string') {
    const s = node.trim();
    if (!s || s.length > 48) return '';
    if (/^https?:\/\//i.test(s) || /^AF1Qip/i.test(s)) return '';
    if (/\.(jpe?g|png|heic|webp|mp4|mov|gif)$/i.test(s)) return '';
    if (/^[0-9a-zA-Z_\-\/\.: ]+$/.test(s) && s.length < 4) return '';
    return s;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const hit = extractPlaceStringFromNode(node[i], depth + 1);
      if (hit) return hit;
    }
  }
  return '';
}

function extractLocationFromItemInfo(inner) {
  const root = Array.isArray(inner) && Array.isArray(inner[0]) ? inner[0] : (Array.isArray(inner) ? inner : null);
  if (!root) return { locationName: '', lat: null, lon: null };

  // 優先檢查 Google 相簿常見的地點欄位（索引 9、13、14）
  const candidateSlots = [root[9], root[13], root[14]];
  let coords = null;
  let placeName = '';

  for (let i = 0; i < candidateSlots.length; i++) {
    const slot = candidateSlots[i];
    if (!Array.isArray(slot)) continue;
    if (!coords) coords = findLatLonInNode(slot, 0);
    if (!placeName) placeName = extractPlaceStringFromNode(slot, 0);
    if (coords && placeName) break;
  }

  // 若常見索引未命中，做有限深度搜尋座標（僅接受含小數的合法經緯度配對）
  if (!coords) {
    for (let i = 6; i < root.length; i++) {
      const hit = findLatLonInNode(root[i], 0);
      if (hit) {
        coords = hit;
        break;
      }
    }
  }

  return {
    locationName: placeName || '',
    lat: coords ? coords.lat : null,
    lon: coords ? coords.lon : null
  };
}

function formatReverseGeoLabel(data) {
  if (!data || typeof data !== 'object') return '';
  const countryCode = String(data.countryCode || '').toUpperCase();
  const rawAdmin = String(data.principalSubdivision || '').trim();
  const rawCity = String(data.city || '').trim();
  const rawLoc = String(data.locality || '').trim();
  const cleanAdmin = rawAdmin.replace(/台灣省|臺灣省/, '').replace(/市$|縣$/, '');
  const cleanCity = rawCity.replace(/市$|縣$/, '');

  if (countryCode === 'TW') {
    const dist = (rawLoc && rawLoc !== rawAdmin)
      ? rawLoc
      : (rawCity && rawCity !== rawAdmin ? rawCity : '');
    const cityPart = cleanAdmin || cleanCity;
    if (cityPart && dist && dist.indexOf(cityPart) === -1) {
      return cityPart + dist;
    }
    return dist || rawCity || rawAdmin || '';
  }

  const parts = [];
  if (rawCity || rawAdmin) parts.push(rawCity || rawAdmin);
  if (rawLoc && rawLoc !== rawCity && rawLoc !== rawAdmin && parts.length < 2) {
    parts.push(rawLoc);
  }
  if (!parts.length && data.countryName) parts.push(String(data.countryName).trim());
  return parts.join(' ');
}

function reverseGeocodeToZh(lat, lon) {
  const cache = CacheService.getScriptCache();
  const gridKey = 'geo_zh_v1_' + Number(lat).toFixed(2) + ',' + Number(lon).toFixed(2);
  const cached = cache.get(gridKey);
  if (cached !== null) return cached;

  try {
    const url =
      'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' +
      encodeURIComponent(String(lat)) +
      '&longitude=' +
      encodeURIComponent(String(lon)) +
      '&localityLanguage=zh-Hant';
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) return '';
    const data = JSON.parse(resp.getContentText('UTF-8') || '{}');
    const label = formatReverseGeoLabel(data);
    cache.put(gridKey, label || '', label ? 21600 : 1800);
    return label || '';
  } catch (e) {
    return '';
  }
}

function fetchPhotoItemInfoRpc(mediaKey, authKey) {
  const payloads = [
    [mediaKey, 1, authKey || null, null, 1],
    [mediaKey, 1, authKey || null]
  ];
  for (let p = 0; p < payloads.length; p++) {
    try {
      const fReq = JSON.stringify([
        [['fDcn4b', JSON.stringify(payloads[p]), null, 'generic']]
      ]);
      const resp = UrlFetchApp.fetch(
        'https://photos.google.com/_/PhotosUi/data/batchexecute?rpcids=fDcn4b&hl=zh-TW',
        {
          method: 'post',
          contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
          muteHttpExceptions: true,
          headers: {
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
          },
          payload: 'f.req=' + encodeURIComponent(fReq)
        }
      );
      if (resp.getResponseCode() !== 200) continue;
      const raw = (resp.getContentText('UTF-8') || '').replace(/^\)\]\}'\s*/, '');
      const lines = raw.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        if (!t || t.charAt(0) !== '[') continue;
        try {
          const arr = JSON.parse(t);
          for (let j = 0; j < arr.length; j++) {
            const row = arr[j];
            if (Array.isArray(row) && row[0] === 'wrb.fr' && row[1] === 'fDcn4b' && typeof row[2] === 'string') {
              return JSON.parse(row[2]);
            }
          }
        } catch (pe) {}
      }
    } catch (e) {}
  }
  return null;
}

function fetchPhotoLocationByShareInfo(albumId, mediaKey, authKey) {
  if (!mediaKey) return { location: '', hasCoords: false };
  const cache = CacheService.getScriptCache();
  const cacheKey = makeCacheKey('gp_loc_v1_', mediaKey + '|' + (authKey || ''));
  const cached = cache.get(cacheKey);
  if (cached !== null) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  const inner = fetchPhotoItemInfoRpc(mediaKey, authKey);
  if (!inner) {
    return { location: '', hasCoords: false };
  }

  const info = extractLocationFromItemInfo(inner);
  let label = info.locationName || '';
  if (!label && info.lat !== null && info.lon !== null) {
    label = reverseGeocodeToZh(info.lat, info.lon);
  }

  const result = {
    location: label || '',
    hasCoords: info.lat !== null && info.lon !== null
  };
  try {
    cache.put(cacheKey, JSON.stringify(result), result.location ? 21600 : 1800);
  } catch (e) {}
  return result;
}

function handlePhotoLocationAction(params) {
  const photoUrl = String(params.photoUrl || '').trim();
  const parsed = photoUrl ? parsePhotoShareUrl(photoUrl) : { albumId: '', mediaKey: '', authKey: '' };
  const albumId = String(params.albumId || parsed.albumId || '').trim();
  const mediaKey = String(params.mediaKey || parsed.mediaKey || '').trim();
  const authKey = String(params.authKey || parsed.authKey || '').trim();

  if (!mediaKey) {
    return { ok: true, gasVersion: GAS_VERSION, location: '', hasCoords: false };
  }
  const info = fetchPhotoLocationByShareInfo(albumId, mediaKey, authKey);
  return {
    ok: true,
    gasVersion: GAS_VERSION,
    location: info.location || '',
    hasCoords: !!info.hasCoords
  };
}

/**
 * 手動診斷函式：在 Apps Script 編輯器選取 testPhotoLocation 後按「執行」，
 * 可立即確認你的共享相簿匿名查詢是否真的有回傳 GPS 座標或地名。
 */
function testPhotoLocation() {
  const albums = CONFIG.GOOGLE_PHOTOS_ALBUMS || [];
  if (!albums.length) {
    Logger.log('請先在 CONFIG.GOOGLE_PHOTOS_ALBUMS 填入一筆相簿分享連結再測試。');
    return;
  }
  const batch = getGooglePhotosBatch(albums, null, 5, 0);
  Logger.log('取得樣本張數：' + batch.items.length);
  for (let i = 0; i < batch.items.length; i++) {
    const it = batch.items[i];
    const parsed = parsePhotoShareUrl(it.photoUrl || '');
    const res = fetchPhotoLocationByShareInfo(parsed.albumId, parsed.mediaKey, parsed.authKey);
    Logger.log('[' + (i + 1) + '] ' + (it.date || '') + ' -> location="' + res.location + '", hasCoords=' + res.hasCoords);
  }
}

// ==================== 8. 市場行情即時報價（Yahoo Finance v8 Chart 免金鑰平行查詢） ====================
const DEFAULT_STOCK_WATCHLIST = [
  { symbol: '^TWII', name: '加權指數', display: 'TAIEX' },
  { symbol: '2330.TW', name: '台積電', display: '2330' },
  { symbol: '2454.TW', name: '聯發科', display: '2454' },
  { symbol: '2344.TW', name: '華邦電', display: '2344' },
  { symbol: '8299.TWO', name: '群聯', display: '8299' },
  { symbol: 'MU', name: '美光', display: 'MU' },
  { symbol: '^SOX', name: '費城半導體', display: 'SOX' }
];

const STOCK_NAME_MAP = {
  '^TWII': { name: '加權指數', display: 'TAIEX' },
  '2330.TW': { name: '台積電', display: '2330' },
  '2454.TW': { name: '聯發科', display: '2454' },
  '2317.TW': { name: '鴻海', display: '2317' },
  '2344.TW': { name: '華邦電', display: '2344' },
  '8299.TWO': { name: '群聯', display: '8299' },
  '0050.TW': { name: '元大台灣50', display: '0050' },
  '0056.TW': { name: '元大高股息', display: '0056' },
  '00878.TW': { name: '國泰永續高股息', display: '00878' },
  'MU': { name: '美光', display: 'MU' },
  'NVDA': { name: '輝達', display: 'NVDA' },
  'AAPL': { name: '蘋果', display: 'AAPL' },
  'TSM': { name: '台積電 ADR', display: 'TSM' },
  '^SOX': { name: '費城半導體', display: 'SOX' },
  '^GSPC': { name: 'S&P 500', display: 'SPX' },
  '^IXIC': { name: '那斯達克', display: 'IXIC' }
};

function parseStockWatchlistParam(raw) {
  const s = String(raw || '').trim();
  if (!s) return DEFAULT_STOCK_WATCHLIST.slice();
  const entries = s.split(/[,;\n]+/).map(function (line) { return line.trim(); }).filter(Boolean);
  const out = [];
  const seen = {};
  for (let i = 0; i < entries.length && out.length < 15; i++) {
    const parts = entries[i].split('|');
    const sym = String(parts[0] || '').trim().toUpperCase();
    if (!sym || !/^[A-Z0-9.\-^=]+$/.test(sym) || seen[sym]) continue;
    seen[sym] = true;
    const known = STOCK_NAME_MAP[sym] || null;
    const customName = parts.length > 1 ? String(parts[1] || '').trim() : '';
    const display = sym.replace(/\.(TW|TWO)$/i, '').replace(/^\^/, '');
    out.push({
      symbol: sym,
      name: customName || (known ? known.name : display),
      display: known ? known.display : display
    });
  }
  return out.length ? out : DEFAULT_STOCK_WATCHLIST.slice();
}

function handleStocksAction(params) {
  const list = parseStockWatchlistParam(params.symbols);
  const cacheKey = 'stocks_v1_' + list.map(function (x) { return x.symbol; }).join('_').slice(0, 120);
  const cache = CacheService.getScriptCache();
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (parsed && Array.isArray(parsed.items)) return parsed;
    } catch (ce) {}
  }

  const reqs = list.map(function (it) {
    return {
      url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(it.symbol) + '?interval=1d&range=2d',
      method: 'get',
      muteHttpExceptions: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FamilyDashboard/2.11)',
        'Accept': 'application/json'
      }
    };
  });

  let responses = [];
  try {
    responses = UrlFetchApp.fetchAll(reqs);
  } catch (e) {
    return { ok: false, gasVersion: GAS_VERSION, error: '無法連線報價來源：' + String(e) };
  }

  const items = [];
  for (let i = 0; i < list.length; i++) {
    const def = list[i];
    const resp = responses[i];
    if (!resp || resp.getResponseCode() !== 200) continue;
    try {
      const json = JSON.parse(resp.getContentText());
      const res = json && json.chart && json.chart.result && json.chart.result[0];
      if (!res || !res.meta) continue;
      const meta = res.meta;
      const price = Number(meta.regularMarketPrice);
      const prevClose = Number(meta.chartPreviousClose || meta.previousClose);
      if (!isFinite(price)) continue;
      const hasPrev = isFinite(prevClose) && prevClose > 0;
      const chg = hasPrev ? (price - prevClose) : 0;
      const pct = hasPrev ? ((chg / prevClose) * 100) : 0;
      const mktTime = meta.regularMarketTime ? new Date(Number(meta.regularMarketTime) * 1000) : new Date();
      const timeStr = Utilities.formatDate(mktTime, 'Asia/Taipei', 'MM/dd HH:mm');
      items.push({
        symbol: def.display,
        rawSymbol: def.symbol,
        name: def.name || meta.shortName || def.display,
        price: Number(price.toFixed(2)),
        chg: Number(chg.toFixed(2)),
        pct: Number(pct.toFixed(2)),
        time: timeStr
      });
    } catch (pe) {}
  }

  const payload = {
    ok: true,
    gasVersion: GAS_VERSION,
    live: items.length > 0,
    updatedAt: new Date().toISOString(),
    items: items
  };
  if (items.length > 0) {
    try {
      cache.put(cacheKey, JSON.stringify(payload), 90);
    } catch (ce) {}
  }
  return payload;
}


