/**
 * ============================================================================
 * 家庭數位看板 — Google Apps Script 私密資料後端
 * ============================================================================
 * 功能：
 *   1. 僅讀取你的 Google Calendar「家庭」日曆（不讀取個人主日曆）
 *   2. 抓取台灣即時新聞官方 RSS（中央社 CNA、公視 PTS、科技新報 TechNews）
 *   3. 直接讀取多本 Google 相簿共享連結（免搬移照片、無需檔案空間存取權限；支援相片、影片與動態／原況照片自動識別）
 *   4. YouTube 關鍵字搜尋（官方 YouTube Data API v3 → Innertube JSON → 網頁解析三層自動備援）
 *   5. 所有端點均須驗證 SECRET_TOKEN，確保個資絕不外洩至公開網頁
 *
 * 部署後請將 Web App 網址 (/exec) 與下方的 SECRET_TOKEN 填入 iPad 看板左上角 ⚙️ 設定。
 * ============================================================================
 */

const GAS_VERSION = '2.5';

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
      let videoCount = 0;
      for (let i = 0; i < photos.length; i++) {
        if (photos[i].mediaType === 'video' || photos[i].mediaType === 'motion') {
          videoCount++;
        }
      }
      return jsonResponse({
        ok: true,
        gasVersion: GAS_VERSION,
        supportsYtSearch: true,
        calendarFound: !!cal,
        calendarName: cal ? cal.getName() : '未找到「' + CONFIG.CALENDAR_NAME + '」',
        albumCount: albumUrls.length,
        photoCount: photos.length,
        videoCount: videoCount,
        serverTime: new Date().toISOString()
      });
    }

    if (action === 'ytsearch') {
      const q = String(params.q || '').trim();
      if (!q) return jsonResponse({ ok: true, gasVersion: GAS_VERSION, query: '', source: 'none', items: [] });
      return jsonResponse(searchYoutubeVideos(q));
    }

    // 預設 action === 'all'
    const payload = {
      ok: true,
      gasVersion: GAS_VERSION,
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

function parseGooglePhotosItemsFromHtml(html, albumTitle) {
  const re = /AF_initDataCallback\((\{[\s\S]*?)\);<\/script>/g;
  let best = '';
  let match;
  while ((match = re.exec(html)) !== null) {
    const block = match[1] || '';
    if (block.indexOf('lh3.googleusercontent.com/pw/') !== -1 && block.length > best.length) {
      best = block;
    }
  }
  if (!best) return [];

  const dataIdx = best.indexOf('data:');
  if (dataIdx === -1) return [];
  const arrText = extractBalancedArray(best, dataIdx);
  if (!arrText) return [];

  let data;
  try {
    data = JSON.parse(arrText);
  } catch (e) {
    return [];
  }

  const rawItems = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
  const seen = {};
  const items = [];
  const baseRe = /^https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_\-]{20,}$/;

  for (let i = 0; i < rawItems.length && items.length < CONFIG.MAX_PHOTOS_PER_ALBUM; i++) {
    const item = rawItems[i];
    if (!Array.isArray(item) || !Array.isArray(item[1]) || typeof item[1][0] !== 'string') continue;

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
        dateStr = Utilities.formatDate(new Date(ts), 'Asia/Taipei', 'yyyy/MM/dd');
      } catch (e) {}
    }

    items.push({
      base: base,
      videoBase: videoBase,
      mediaType: mediaType,
      durationMs: durationMs,
      album: albumTitle,
      date: dateStr
    });
  }

  return items;
}

function fetchSingleGooglePhotosAlbum(sharedUrl) {
  const cache = CacheService.getScriptCache();
  const cacheKey = makeCacheKey('gp_album_v3_', sharedUrl);
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  try {
    const resp = UrlFetchApp.fetch(sharedUrl, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: {
        // 使用 Chrome Linux UA，避免 photos.app.goo.gl 在 Safari UA 回傳 DurableDeepLinkUi 中繼頁
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      }
    });
    if (resp.getResponseCode() !== 200) return [];

    const html = resp.getContentText('UTF-8');
    const albumTitle = extractAlbumTitle(html);

    // 主解析器：讀取 AF_initDataCallback 結構化清單（可分辨影片與原況／動態相片）
    let items = parseGooglePhotosItemsFromHtml(html, albumTitle);

    // 備援解析器：若結構變動，退回純網址正規式抓取靜態相片
    if (!items.length) {
      const regex = /https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_\-]{30,}/g;
      const matches = html.match(regex) || [];
      const seen = {};
      for (let i = 0; i < matches.length && items.length < CONFIG.MAX_PHOTOS_PER_ALBUM; i++) {
        const base = matches[i];
        if (seen[base]) continue;
        seen[base] = true;
        items.push({
          base: base,
          videoBase: '',
          mediaType: 'photo',
          durationMs: 0,
          album: albumTitle,
          date: ''
        });
      }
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
      const mediaType = entry.mediaType === 'video' || entry.mediaType === 'motion' ? entry.mediaType : 'photo';
      const vBase = entry.videoBase || entry.base;
      const durationSec = entry.durationMs > 0 ? Math.round(entry.durationMs / 100) / 10 : 0;
      photos.push({
        id: 'gp_' + photos.length,
        url: entry.base + '=w1600-h1200-no',
        mediaType: mediaType,
        durationSec: durationSec,
        videoUrls: (mediaType === 'video' || mediaType === 'motion')
          ? [vBase + '=m22', vBase + '=m18', vBase + '=dv']
          : [],
        title: entry.album || '家庭相簿',
        album: entry.album || '家庭相簿',
        date: entry.date || '',
        source: 'gphotos'
      });
    }
  }

  return photos;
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

