/**
 * ============================================================================
 * 家庭數位看板 — Google Apps Script 私密資料後端 (存放在你的 Google Drive)
 * ============================================================================
 * 功能：
 *   1. 僅讀取你的 Google Calendar「家庭」日曆（不讀取個人主日曆）
 *   2. 抓取台灣即時新聞官方 RSS（中央社 CNA、公視 PTS、科技新報 TechNews）
 *   3. 讀取家庭相簿（支援 Google Drive 指定資料夾，及選配 Google 相簿共享連結）
 *   4. 所有端點均須驗證 SECRET_TOKEN，確保個資絕不外洩至公開網頁
 *
 * 部署後請將 Web App 網址 (/exec) 與下方的 SECRET_TOKEN 填入 iPad 看板右上角 ⚙️ 設定。
 * ============================================================================
 */

// ★★★ 請修改以下 3 項設定 ★★★
const CONFIG = {
  // 1. 自訂一組私密存取密鑰（建議至少 12 碼英數亂數，與 iPad 設定頁填入相同值）
  SECRET_TOKEN: 'CHANGE_ME_TO_YOUR_RANDOM_TOKEN',

  // 2. 要顯示的 Google Calendar 名稱（預設僅讀取「家庭」日曆）
  CALENDAR_NAME: '家庭',
  // 若改用特定日曆 ID 可填在這裡；留空則自動依 CALENDAR_NAME 尋找
  CALENDAR_ID: '',

  // 3. Google Drive 家庭相簿資料夾 ID（開啟該資料夾網址 .../folders/【這一段就是ID】）
  //    留空則相簿清單回傳空陣列，可日後隨時補上並重新部署
  DRIVE_FOLDER_ID: '',

  // （選配）Google 相簿共享連結（例如 https://photos.app.goo.gl/xxxxx）
  GOOGLE_PHOTOS_SHARED_URL: '',

  // 日曆查詢天數（預設抓取今天起往後 35 天，同時供給月曆標點與 7 天清單）
  CALENDAR_DAYS_AHEAD: 35,

  // 後端快取秒數（預設 5 分鐘，降低 RSS 與 Drive 重複讀取延遲）
  CACHE_SECONDS: 300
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
    if (action === 'ping') {
      const cal = resolveFamilyCalendar();
      const photos = getDrivePhotos();
      return jsonResponse({
        ok: true,
        calendarFound: !!cal,
        calendarName: cal ? cal.getName() : '未找到「' + CONFIG.CALENDAR_NAME + '」',
        photoCount: photos.length,
        serverTime: new Date().toISOString()
      });
    }

    if (action === 'photo') {
      const fileId = String(params.id || '');
      return jsonResponse(getPrivateDrivePhotoBase64(fileId));
    }

    // 預設 action === 'all'
    const photoSource = params.photoSource || 'drive';
    const sharedUrl = params.sharedAlbumUrl || CONFIG.GOOGLE_PHOTOS_SHARED_URL;

    const payload = {
      ok: true,
      updatedAt: new Date().toISOString(),
      calendar: getFamilyCalendarEvents(),
      news: getCachedNews(),
      photos: photoSource === 'gphotos' && sharedUrl
        ? getGooglePhotosSharedAlbum(sharedUrl)
        : getDrivePhotos()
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

// ==================== 3A. GOOGLE DRIVE 家庭相簿資料夾 ====================
function getDrivePhotos() {
  if (!CONFIG.DRIVE_FOLDER_ID) return [];

  const cache = CacheService.getScriptCache();
  const cacheKey = 'drive_photos_' + CONFIG.DRIVE_FOLDER_ID;
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  const folder = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
  const files = folder.getFiles();
  const photos = [];
  const allowedMimes = {
    'image/jpeg': true,
    'image/jpg': true,
    'image/png': true,
    'image/webp': true,
    'image/gif': true,
    'image/heic': true
  };

  while (files.hasNext() && photos.length < 200) {
    const file = files.next();
    const mime = (file.getMimeType() || '').toLowerCase();
    if (!allowedMimes[mime]) continue;

    const id = file.getId();
    const access = file.getSharingAccess();
    const isLinkShared =
      access === DriveApp.Access.ANYONE_WITH_LINK ||
      access === DriveApp.Access.ANYONE;

    // 非公開資料夾下略過 HEIC（瀏覽器 base64 無法直接解碼）
    if (!isLinkShared && mime === 'image/heic') continue;

    const rawName = file.getName().replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    const dateStr = Utilities.formatDate(file.getLastUpdated(), 'Asia/Taipei', 'yyyy/MM/dd');

    photos.push({
      fileId: id,
      url: isLinkShared ? ('https://lh3.googleusercontent.com/d/' + id + '=w1400') : '',
      needsProxy: !isLinkShared,
      title: rawName,
      date: dateStr,
      source: 'drive'
    });
  }

  try {
    cache.put(cacheKey, JSON.stringify(photos), CONFIG.CACHE_SECONDS);
  } catch (e) {}

  return photos;
}

/**
 * 私密資料夾代理：驗證該檔案確實屬於指定家庭相簿資料夾，才回傳 Base64
 */
function getPrivateDrivePhotoBase64(fileId) {
  if (!CONFIG.DRIVE_FOLDER_ID || !fileId) {
    return { error: '未設定相簿資料夾或缺少檔案 ID' };
  }
  const file = DriveApp.getFileById(fileId);
  const parents = file.getParents();
  let inAllowedFolder = false;
  while (parents.hasNext()) {
    if (parents.next().getId() === CONFIG.DRIVE_FOLDER_ID) {
      inAllowedFolder = true;
      break;
    }
  }
  if (!inAllowedFolder) {
    return { error: '拒絕存取非指定相簿資料夾之檔案' };
  }
  if (file.getSize() > 8 * 1024 * 1024) {
    return { error: '單張照片超過 8MB，建議縮圖或將資料夾設為知道連結者可檢視以使用快速縮圖' };
  }
  const blob = file.getBlob();
  const mime = blob.getContentType() || 'image/jpeg';
  const b64 = Utilities.base64Encode(blob.getBytes());
  return { dataUrl: 'data:' + mime + ';base64,' + b64 };
}

// ==================== 3B. GOOGLE 相簿共享連結（選配） ====================
function getGooglePhotosSharedAlbum(sharedUrl) {
  if (!sharedUrl) return [];
  const cache = CacheService.getScriptCache();
  const cacheKey = 'gphotos_' + Utilities.base64Encode(sharedUrl).slice(0, 40);
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  const resp = UrlFetchApp.fetch(sharedUrl, {
    muteHttpExceptions: true,
    followRedirects: true
  });
  if (resp.getResponseCode() !== 200) return [];

  const html = resp.getContentText('UTF-8');
  const regex = /https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_\-]+/g;
  const matches = html.match(regex) || [];
  const seen = {};
  const photos = [];

  for (let i = 0; i < matches.length && photos.length < 150; i++) {
    const base = matches[i];
    if (seen[base]) continue;
    seen[base] = true;
    photos.push({
      fileId: 'gp_' + i,
      url: base + '=w1600-h1200',
      needsProxy: false,
      title: '家庭共享相簿',
      date: '',
      source: 'gphotos'
    });
  }

  try {
    cache.put(cacheKey, JSON.stringify(photos), CONFIG.CACHE_SECONDS);
  } catch (e) {}

  return photos;
}
