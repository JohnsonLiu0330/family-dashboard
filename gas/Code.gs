/**
 * ============================================================================
 * 家庭數位看板 — Google Apps Script 私密資料後端
 * ============================================================================
 * 功能：
 *   1. 僅讀取你的 Google Calendar「家庭」日曆（不讀取個人主日曆）
 *   2. 抓取台灣即時新聞官方 RSS（中央社 CNA、公視 PTS、科技新報 TechNews）
 *   3. 直接讀取多本 Google 相簿共享連結（免搬移照片、無需檔案空間存取權限）
 *   4. 所有端點均須驗證 SECRET_TOKEN，確保個資絕不外洩至公開網頁
 *
 * 部署後請將 Web App 網址 (/exec) 與下方的 SECRET_TOKEN 填入 iPad 看板右上角 ⚙️ 設定。
 * ============================================================================
 */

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

  // 單次最多讀取相簿數與相片上限
  MAX_ALBUMS: 8,
  MAX_PHOTOS_PER_ALBUM: 150,
  MAX_TOTAL_PHOTOS: 400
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

    if (action === 'ping') {
      const cal = resolveFamilyCalendar();
      const photos = getGooglePhotosFromAlbums(albumUrls);
      return jsonResponse({
        ok: true,
        calendarFound: !!cal,
        calendarName: cal ? cal.getName() : '未找到「' + CONFIG.CALENDAR_NAME + '」',
        albumCount: albumUrls.length,
        photoCount: photos.length,
        serverTime: new Date().toISOString()
      });
    }

    // 預設 action === 'all'
    const payload = {
      ok: true,
      updatedAt: new Date().toISOString(),
      calendar: getFamilyCalendarEvents(),
      news: getCachedNews(),
      photos: getGooglePhotosFromAlbums(albumUrls)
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

function fetchSingleGooglePhotosAlbum(sharedUrl) {
  const cache = CacheService.getScriptCache();
  const cacheKey = makeCacheKey('gp_album_v2_', sharedUrl);
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  try {
    const resp = UrlFetchApp.fetch(sharedUrl, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
      }
    });
    if (resp.getResponseCode() !== 200) return [];

    const html = resp.getContentText('UTF-8');
    const albumTitle = extractAlbumTitle(html);
    const regex = /https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_\-]{30,}/g;
    const matches = html.match(regex) || [];
    const seen = {};
    const items = [];

    for (let i = 0; i < matches.length && items.length < CONFIG.MAX_PHOTOS_PER_ALBUM; i++) {
      const base = matches[i];
      if (seen[base]) continue;
      seen[base] = true;
      items.push({
        base: base,
        album: albumTitle
      });
    }

    try {
      cache.put(cacheKey, JSON.stringify(items), CONFIG.CACHE_SECONDS);
    } catch (e) {}

    return items;
  } catch (err) {
    return [];
  }
}

function getGooglePhotosFromAlbums(albumUrls) {
  if (!albumUrls || !albumUrls.length) return [];

  const seenBase = {};
  const photos = [];

  for (let i = 0; i < albumUrls.length && photos.length < CONFIG.MAX_TOTAL_PHOTOS; i++) {
    const albumItems = fetchSingleGooglePhotosAlbum(albumUrls[i]);
    for (let j = 0; j < albumItems.length && photos.length < CONFIG.MAX_TOTAL_PHOTOS; j++) {
      const entry = albumItems[j];
      if (!entry || !entry.base || seenBase[entry.base]) continue;
      seenBase[entry.base] = true;
      photos.push({
        id: 'gp_' + photos.length,
        url: entry.base + '=w1600-h1200',
        title: entry.album || '家庭相簿',
        album: entry.album || '家庭相簿',
        date: '',
        source: 'gphotos'
      });
    }
  }

  return photos;
}
