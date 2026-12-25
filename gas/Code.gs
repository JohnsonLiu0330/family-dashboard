/**
 * ============================================================================
 * 家庭數位看板 — Google Apps Script 私密資料後端
 * ============================================================================
 * 功能：
 *   1. 僅讀取你的 Google Calendar「家庭」日曆（不讀取個人主日曆）
 *   2. 抓取台灣即時新聞官方 RSS（中央社 CNA、公視 PTS、科技新報 TechNews）
 *   3. 直接讀取多本 Google 相簿共享連結（支援自動翻頁整本讀取、每批傳送、影片／原況照片識別與精準編號；無需檔案空間存取權限）
 *   4. YouTube 關鍵字搜尋（官方 YouTube Data API v3 → Innertube JSON → 網頁解析三層自動備援）
 *   5. 所有端點均須驗證 SECRET_TOKEN，確保個資絕不外洩至公開網頁
 *
 * 部署後請將 Web App 網址 (/exec) 與下方的 SECRET_TOKEN 填入 iPad 看板左上角 ⚙️ 設定。
 * ============================================================================
 */

const GAS_VERSION = '2.6';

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
function resolveFamilyCalendar() {
  if (CONFIG.CALENDAR_ID) {
    return CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  }
  const matches = CalendarApp.getCalendarsByName(CONFIG.CALENDAR_NAME);
  return matches && matches.length ? matches[0] : null;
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
    const ev = events[i];
    const isAllDay = ev.isAllDayEvent();
    const sDate = isAllDay ? ev.getAllDayStartDate() : ev.getStartTime();
    const dateKey = Utilities.formatDate(sDate, tz, 'yyyy-MM-dd');
    const timeText = isAllDay ? '全天' : Utilities.formatDate(sDate, tz, 'HH:mm');

    results.push({
      id: ev.getId(),
      title: ev.getTitle() || '(無標題)',
      dateKey: dateKey,
      allDay: isAllDay,
      timeText: timeText,
      startIso: sDate.toISOString()
    });
  }

  return results;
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

