/**
 * 小日子寫真館｜新生兒造型選擇系統 — 資料提供＋收單 (獨立 Apps Script 專案)
 * 版本 v4.4.0
 *
 * ★ 不會修改「新生兒造型資料庫」：
 *   - 獨立專案，不綁在原試算表；權限只有 spreadsheets.readonly / drive.readonly
 *   - 客戶選擇寫進另一份新試算表（drive.file：只碰得到自己建立的檔案）
 *
 * 運作（不需要任何 GitHub token）：
 *   GitHub Actions 每 15 分鐘呼叫本程式：
 *     ?action=export          → 台北店造型清單（編號、名稱、圖例一的檔案 ID）
 *     ?action=thumbs&ids=…     → 指定造型的 480px 縮圖（base64）
 *   由 GitHub 自己把 data/styles.json 與 img/ 存進 repo，GitHub Pages 對外提供
 *   客戶：?action=taken 查造型檔期、POST 送出選擇
 */

const CFG = {
  VERSION: '4.4.0',
  SOURCE_ID: '1laiG54-4HgjVztTzR8SP-s9l_ZzHRWNxTDwH2Yl4lYE', // 新生兒造型資料庫（唯讀）
  SHEET_NAME: '造型列表',
  IMAGE_FOLDER: '造型列表_Images',
  STORES: ['台北店', '楊梅店', '台中店'],   // 各店分開：造型、檔期、紀錄表都各自獨立
  DEFAULT_STORE: '台北店',
  ONLY_STATUS: '',            // 正式上線建議改 '上架'；留空 = 全部（排除「下架」）
  MAX_PICK: 3,                // 最多選幾個（至少 1 個）
  SMALL: 480,                 // 縮圖最長邊
  THUMBS_PER_CALL: 15,        // 每次最多回傳幾張縮圖
  RECORD_TITLE: '新生兒造型選擇紀錄（三店）',   // 三家店共用一份，用「門市」欄區分
  SITE: 'https://xemepark.github.io/smallday-style/',   // 縮圖網址（給紀錄表顯示造型圖）
  PLACES: ['月子中心', '家中', '台北棚'],
  // 識別碼 = 電話_拍攝日期（同一客戶同一拍攝日視為同一筆；重送時舊筆標為「已被新單取代」）
  RECORD_HEAD: ['單號', '送出時間', '門市', '識別碼', '客戶姓名', '聯絡電話', '拍攝日期', '拍攝地點',
                '月子中心名稱', '造型1', '造型2', '造型3', '處理狀態', '造型編號', '造型圖1', '造型圖2', '造型圖3'],
  SUPERSEDED: '已被新單取代'
};
const IMG_COLS = ['圖例一', '圖例二', '圖例三', '圖例四', '圖例五',
                  '圖例六', '圖例七', '圖例八', '圖例九', '圖例十'];
const P = () => PropertiesService.getScriptProperties();

/* =============== 安裝 =============== */

function setup() {
  exportAll_(true);
  Logger.log('紀錄表（三店共用）：https://docs.google.com/spreadsheets/d/' + recordId_());
  CFG.STORES.forEach(st => Logger.log(st + ' 造型：' + exportData_(false, st).styles.length + ' 個'));
}

const storeOf_ = s => (CFG.STORES.indexOf(String(s || '')) >= 0 ? String(s) : CFG.DEFAULT_STORE);
const storeNo_ = s => CFG.STORES.indexOf(storeOf_(s));

/* =============== 提供造型資料給 GitHub（唯讀） =============== */

/** 三家店全部造型清單（快取 10 分鐘） */
function exportAll_(fresh) {
  const cache = CacheService.getScriptCache();
  if (!fresh) {
    const n = Number(cache.get('ex_n') || 0);
    if (n) {
      const keys = []; for (let i = 0; i < n; i++) keys.push('ex_' + i);
      const got = cache.getAll(keys);
      if (keys.every(k => got[k])) return JSON.parse(keys.map(k => got[k]).join(''));
    }
  }
  const styles = readStyles_().map(s => ({ id: s.id, store: s.store, name: s.name, color: s.color, img: s.fids }));
  const data = { styles: styles };
  const str = JSON.stringify(data), size = 90000, put = {};
  let i = 0;
  for (; i * size < str.length; i++) put['ex_' + i] = str.substr(i * size, size);
  put.ex_n = String(i);
  try { cache.putAll(put, 600); } catch (err) {}
  return data;
}

/** 單一門市的造型清單 */
function exportData_(fresh, store) {
  const st = storeOf_(store);
  return { ok: true, v: CFG.VERSION, store: st, maxPick: CFG.MAX_PICK,
           styles: exportAll_(fresh).styles.filter(s => s.store === st) };
}

/** 回傳縮圖：只限清單裡的圖，最多 THUMBS_PER_CALL 張 */
function thumbsData_(idsParam) {
  const allowed = {};
  exportAll_().styles.forEach(s => s.img.forEach(f => allowed[f] = 1));
  const ids = String(idsParam || '').split(',').filter(f => allowed[f]).slice(0, CFG.THUMBS_PER_CALL);
  const out = {};
  ids.forEach(f => {
    try { const b = thumb_(f); if (b) out[f] = Utilities.base64Encode(b.getBytes()); } catch (err) {}
  });
  return { ok: true, images: out };
}

/** 唯讀讀取造型列表（Sheets API，只需 spreadsheets.readonly） */
function readStyles_() {
  const range = encodeURIComponent("'" + CFG.SHEET_NAME + "'!A:AZ");
  const values = (gapi_('https://sheets.googleapis.com/v4/spreadsheets/' + CFG.SOURCE_ID + '/values/' + range +
                        '?valueRenderOption=FORMATTED_VALUE').values) || [];
  if (!values.length) return [];
  const head = values.shift().map(h => String(h).trim());
  const ix = k => head.indexOf(k);
  const get = (r, k) => (ix(k) >= 0 ? String(r[ix(k)] || '').trim() : '');
  const imgIdx = IMG_COLS.map(ix);
  const map = imageMap_();
  const today = new Date(); today.setHours(0, 0, 0, 0);

  const out = [];
  values.forEach(r => {
    const id = get(r, 'UNID');
    if (!id || CFG.STORES.indexOf(get(r, '所在地')) < 0) return;
    const st = get(r, '狀態');
    if (st === '下架') return;
    if (CFG.ONLY_STATUS && st !== CFG.ONLY_STATUS) return;
    const off = get(r, '下架日期');
    if (off) { const d = new Date(off); if (!isNaN(d) && d <= today) return; }
    // 只取第一張有檔案的圖例當縮圖
    const fid = imgIdx.map(i => (i >= 0 ? String(r[i] || '').trim() : ''))
      .filter(Boolean).map(p => map[p.split('/').pop()]).filter(Boolean)[0];
    if (!fid) return;
    out.push({ id: id, store: get(r, '所在地'), name: get(r, '名稱'), color: get(r, '主色系'), fids: [fid] });
  });
  return out;
}

/** 圖片檔名 → Drive 檔案 ID（Drive API，只需 drive.readonly） */
function imageMap_() {
  const map = {};
  const D = 'https://www.googleapis.com/drive/v3/files';
  const parents = gapi_(D + '/' + CFG.SOURCE_ID + '?fields=parents&supportsAllDrives=true').parents || [];
  parents.forEach(p => {
    const q1 = encodeURIComponent("'" + p + "' in parents and name = '" + CFG.IMAGE_FOLDER +
                                  "' and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
    const folders = gapi_(D + '?q=' + q1 + '&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true').files || [];
    folders.forEach(f => {
      let token = '';
      do {
        const q2 = encodeURIComponent("'" + f.id + "' in parents and trashed = false");
        const res = gapi_(D + '?q=' + q2 + '&pageSize=1000&fields=nextPageToken,files(id,name)' +
                          '&supportsAllDrives=true&includeItemsFromAllDrives=true' + (token ? '&pageToken=' + token : ''));
        (res.files || []).forEach(x => map[x.name] = x.id);
        token = res.nextPageToken || '';
      } while (token);
    });
  });
  return map;
}

/** Google API GET（用本程式自己的唯讀權限） */
function gapi_(url) {
  const r = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (r.getResponseCode() >= 300) throw new Error('Google API ' + r.getResponseCode() + '：' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText() || '{}');
}

/** 用 Drive 縮圖服務取得 480px 縮圖（不改分享設定） */
function thumb_(fid) {
  const auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  const meta = JSON.parse(UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files/' + fid + '?fields=thumbnailLink&supportsAllDrives=true',
    { headers: auth }).getContentText());
  if (!meta.thumbnailLink) return null;
  const url = meta.thumbnailLink.replace(/=s\d+[^=\/]*$/, '') + '=s' + CFG.SMALL;
  const r = UrlFetchApp.fetch(url, { headers: auth, muteHttpExceptions: true });
  return r.getResponseCode() === 200 ? r.getBlob() : null;
}

/* =============== 收客戶選擇（寫入獨立紀錄表） =============== */

function doGet(e) {
  const q = (e && e.parameter) || {};
  if (q.page === 'admin') return adminPage_();   // 內部查詢頁（只有擁有者）
  if (q.action === 'export') return json_(exportData_(q.fresh === '1', q.store));
  if (q.action === 'thumbs') return json_(thumbsData_(q.ids));
  if (q.action === 'taken') {
    try {
      const date = String(q.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json_({ ok: false, error: 'date' });
      const phone = normPhone_(q.phone);
      const pkey = placeKey_(q.place, q.center, phone);
      return json_({ ok: true, taken: takenIds_(bookingsFor_(q.store, date), pkey, custKey_(phone, date)) });
    } catch (err) {
      return json_({ ok: false, error: String(err) });
    }
  }
  return json_({ ok: true, version: CFG.VERSION });
}

/* =============== 造型檔期（同日不同地點不可重複） =============== */

const normPhone_ = p => String(p || '').replace(/\D/g, '').replace(/^886/, '0');
const custKey_ = (phone, date) => phone + '_' + String(date).replace(/\D/g, '');
/** 月子中心名稱寬鬆比對：去空白、去常見後綴 */
function normCenter_(s) {
  return String(s || '').replace(/[\s　]/g, '').toLowerCase()
    .replace(/(產後護理之家|產後護理中心|產後護理機構|產後護理|月子中心|月子會所|護理之家)$/, '');
}
/** 地點鍵：同一間月子中心／同在台北棚 → 同地點，可共用造型；家中 → 每位客人各自一個地點 */
function placeKey_(place, center, phone) {
  if (place === '月子中心') return 'C:' + normCenter_(center);
  if (place === '台北棚') return 'S';
  return 'H:' + phone;
}
/** 某拍攝日的有效預約（排除已被取代、取消） */
function bookingsFromRows_(rows, date, store) {
  const d = String(date).replace(/\D/g, '');
  const st0 = storeOf_(store);
  const out = [];
  rows.forEach((r, i) => {
    if (!i) return;
    if (String(r[2] || '') !== st0) return;          // 只看同一家店
    const st = String(r[12] || '');
    if (st === CFG.SUPERSEDED || st.indexOf('取消') === 0) return;
    if (String(r[6] || '').replace(/\D/g, '') !== d) return;
    out.push({ k: String(r[3] || ''), p: placeKey_(r[7], r[8], normPhone_(r[5])),
               ids: String(r[13] || '').split(',').filter(Boolean) });
  });
  return out;
}
/** 讀取（有 5 分鐘快取，送出時清除） */
function bookingsFor_(store, date) {
  const cache = CacheService.getScriptCache(), ck = bkKey_(store, date);
  const hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  const rows = sheetsApi_('get', recordId_(store), '/values/A:Q').values || [];
  const list = bookingsFromRows_(rows, date, store);
  try { cache.put(ck, JSON.stringify(list), 300); } catch (err) {}
  return list;
}
const bkKey_ = (store, date) => 'bk' + storeNo_(store) + '_' + String(date).replace(/\D/g, '');

/** 對這位客人而言不能選的造型：同日、不同地點、且不是他自己先前的單 */
function takenIds_(bookings, pkey, selfKey) {
  const set = {};
  bookings.forEach(b => {
    if (b.k === selfKey || b.p === pkey) return;
    b.ids.forEach(id => set[id] = 1);
  });
  return Object.keys(set);
}

function doPost(e) {
  try {
    const b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (b.action !== 'submit') return json_({ ok: false, error: 'unknown action' });

    const no = String(b.no || '').slice(0, 20);
    const name = String(b.name || '').trim().slice(0, 30);
    const phone = normPhone_(b.phone);
    const date = String(b.date || '').trim();
    const place = String(b.place || '').trim();
    const center = place === '月子中心' ? String(b.center || '').trim().slice(0, 40) : '';
    const picks = Array.isArray(b.picks) ? b.picks : [];
    if (!/^SD\d{6}-\w{4}$/.test(no)) return json_({ ok: false, error: '單號格式錯誤' });
    if (CFG.STORES.indexOf(b.store) < 0) return json_({ ok: false, error: '門市不正確' });
    const store = b.store;
    if (!name) return json_({ ok: false, error: '請填寫客戶姓名' });
    if (!/^09\d{8}$/.test(phone) && !/^0[2-8]\d{7,8}$/.test(phone)) return json_({ ok: false, error: '聯絡電話不正確' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json_({ ok: false, error: '拍攝日期不正確' });
    if (CFG.PLACES.indexOf(place) < 0) return json_({ ok: false, error: '請選擇拍攝地點' });
    if (place === '月子中心' && !center) return json_({ ok: false, error: '請填寫月子中心名稱' });
    if (picks.length < 1 || picks.length > CFG.MAX_PICK) return json_({ ok: false, error: '請選擇 1～' + CFG.MAX_PICK + ' 個造型' });
    const label = p => String(p.name || '').slice(0, 40) + '（' + String(p.id || '').replace(/[^\w-]/g, '').slice(0, 12) + '）';

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sid = recordId_(store);
      const key = custKey_(phone, date);
      const rows = sheetsApi_('get', sid, '/values/A:Q').values || [];
      if (rows.some(r => r[0] === no)) return json_({ ok: true, no: no, dup: true }); // 網路重送，不重複記
      // 檔期檢查：同日其他地點已選走的造型
      const ids = picks.map(p => String(p.id || '').replace(/[^\w-]/g, '').slice(0, 12));
      const taken = takenIds_(bookingsFromRows_(rows, date, store), placeKey_(place, center, phone), key);
      const conflict = ids.filter(id => taken.indexOf(id) >= 0);
      if (conflict.length) {
        CacheService.getScriptCache().remove(bkKey_(store, date));
        return json_({ ok: false, conflict: conflict, taken: taken, error: '有造型剛被其他客人選走' });
      }
      // 同一識別碼的舊單 → 標記為已被取代（保留歷史）
      const stale = [];
      rows.forEach((r, i) => {
        if (i > 0 && r[2] === store && r[3] === key && r[12] !== CFG.SUPERSEDED) stale.push({ range: 'M' + (i + 1), values: [[CFG.SUPERSEDED]] });
      });
      if (stale.length) sheetsApi_('post', sid, '/values:batchUpdate', { valueInputOption: 'RAW', data: stale });
      const now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss');
      sheetsApi_('post', sid, '/values/A1:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS', {
        values: [[no, now, store, "'" + key, name, "'" + phone, "'" + date.replace(/-/g, '/'), place, center,
          picks[0] ? label(picks[0]) : '', picks[1] ? label(picks[1]) : '', picks[2] ? label(picks[2]) : '', stale.length ? '未處理（修改）' : '未處理', ids.join(','),
          imageF_(ids[0]), imageF_(ids[1]), imageF_(ids[2])]]
      });
      CacheService.getScriptCache().remove(bkKey_(store, date));
    } finally {
      lock.releaseLock();
    }
    return json_({ ok: true, no: no });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

/** 紀錄表（三家店共用一份）：用 Sheets API 建立/寫入（drive.file 只碰得到自己建立的檔案） */
function recordId_() {
  const id = P().getProperty('RECORD_ID');
  if (id) return id;
  const ss = UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({
      properties: { title: CFG.RECORD_TITLE, timeZone: 'Asia/Taipei', locale: 'zh_TW' },
      sheets: [{ properties: { title: '客戶選擇', gridProperties: { frozenRowCount: 1 } } }]
    })
  });
  const newId = JSON.parse(ss.getContentText()).spreadsheetId;
  P().setProperty('RECORD_ID', newId);
  sheetsApi_('post', newId, '/values/A1:append?valueInputOption=RAW', { values: [CFG.RECORD_HEAD] });
  formatRecord_(newId);
  return newId;
}

/** 造型編號 → 紀錄表裡顯示縮圖的公式 */
function imageF_(id) {
  if (!id) return '';
  if (!imageF_.map) {
    imageF_.map = {};
    exportAll_().styles.forEach(s => { if (s.img && s.img[0]) imageF_.map[s.id] = s.img[0]; });
  }
  const fid = imageF_.map[id];
  return fid ? '=IMAGE("' + CFG.SITE + 'img/' + fid + '_s.jpg")' : '';
}

/** 紀錄表版面：改名、表頭、凍結、篩選、圖片欄寬與列高 */
function formatRecord_(sid) {
  const meta = sheetsApi_('get', sid, '?fields=sheets.properties');
  const p = meta.sheets[0].properties, gid = p.sheetId, rows = p.gridProperties.rowCount;
  const req = [
    { updateSpreadsheetProperties: { properties: { title: CFG.RECORD_TITLE }, fields: 'title' } },
    { updateSheetProperties: { properties: { sheetId: gid, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } }
  ];
  if (p.gridProperties.columnCount < 17) req.push({ appendDimension: { sheetId: gid, dimension: 'COLUMNS', length: 17 - p.gridProperties.columnCount } });
  req.push(
    { updateDimensionProperties: { range: { sheetId: gid, dimension: 'ROWS', startIndex: 1, endIndex: rows },
                                   properties: { pixelSize: 120 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId: gid, dimension: 'COLUMNS', startIndex: 14, endIndex: 17 },
                                   properties: { pixelSize: 100 }, fields: 'pixelSize' } },
    { clearBasicFilter: { sheetId: gid } },
    { setBasicFilter: { filter: { range: { sheetId: gid, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: 17 } } } }
  );
  sheetsApi_('post', sid, ':batchUpdate', { requests: req });
}

/** 一次性：把現有紀錄表改成三店共用格式，並替舊資料補上造型圖（在編輯器手動執行一次） */
function migrate() {
  const sid = recordId_();
  formatRecord_(sid);
  sheetsApi_('put', sid, '/values/A1:Q1?valueInputOption=RAW', { values: [CFG.RECORD_HEAD] });
  const rows = sheetsApi_('get', sid, '/values/A:Q').values || [];
  const data = [];
  rows.forEach((r, i) => {
    if (!i) return;
    const ids = String(r[13] || '').split(',').filter(Boolean);
    data.push({ range: 'O' + (i + 1) + ':Q' + (i + 1), values: [[imageF_(ids[0]), imageF_(ids[1]), imageF_(ids[2])]] });
  });
  if (data.length) sheetsApi_('post', sid, '/values:batchUpdate', { valueInputOption: 'USER_ENTERED', data: data });
  Logger.log('完成：https://docs.google.com/spreadsheets/d/' + sid + '　補圖 ' + data.length + ' 筆');
}

function sheetsApi_(method, id, path, payload) {
  const opt = { method: method, muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } };
  if (payload) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(payload); }
  const r = UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets/' + id + path, opt);
  if (r.getResponseCode() >= 300) throw new Error('Sheets ' + r.getResponseCode() + '：' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText() || '{}');
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* =============== 內部查詢頁（只有擁有者能開） =============== */
/*
 * 另外部署一個「誰可以存取：只有我自己」的網頁應用程式，打開 …/exec?page=admin
 * 雙重保護：Google 只讓擁有者進入該部署；程式再比對登入者 = 擁有者。
 * 客戶用的公開部署即使加上 ?page=admin 也只會看到「沒有權限」。
 */
function isOwner_() {
  try {
    const me = Session.getEffectiveUser().getEmail();
    const who = Session.getActiveUser().getEmail();
    return !!who && who === me;
  } catch (err) {
    return false;
  }
}

function adminPage_() {
  if (!isOwner_()) {
    return HtmlService.createHtmlOutput('<p style="font:16px sans-serif;padding:40px;text-align:center">沒有權限</p>')
      .setTitle('沒有權限');
  }
  return HtmlService.createHtmlOutput(ADMIN_HTML)
    .setTitle('小日子｜每日指定造型')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** 某天各店的指定造型（給內部頁 google.script.run 呼叫） */
function adminDay(date) {
  if (!isOwner_()) throw new Error('沒有權限');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('日期格式錯誤');
  const d = String(date).replace(/\D/g, '');
  const imgOf = {};
  exportAll_().styles.forEach(s => { if (s.img && s.img[0]) imgOf[s.id] = s.img[0]; });
  const rows = sheetsApi_('get', recordId_(), '/values/A:Q').values || [];
  const list = [];
  rows.forEach((r, i) => {
    if (!i) return;
    const st = String(r[12] || '');
    if (st === CFG.SUPERSEDED || st.indexOf('取消') === 0) return;
    if (String(r[6] || '').replace(/\D/g, '') !== d) return;
    const ids = String(r[13] || '').split(',').filter(Boolean);
    const names = [r[9], r[10], r[11]].map(x => String(x || '').replace(/（[^（）]*）$/, ''));
    list.push({
      no: r[0], time: r[1], store: r[2], name: r[4], phone: r[5], center: r[8] || r[7] || '',
      status: st, row: i + 1,
      picks: ids.map((id, k) => ({ id: id, name: names[k] || '',
        img: imgOf[id] ? CFG.SITE + 'img/' + imgOf[id] + '_t.webp' : '' }))
    });
  });
  return { date: date, stores: CFG.STORES, list: list, sheet: 'https://docs.google.com/spreadsheets/d/' + recordId_() };
}

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><base target="_top">
<style>
:root{--bg:#FAF6F1;--paper:#fff;--ink:#3B3330;--ink2:#7A6E68;--ink3:#A89D96;--line:#EAE1D8;--accent:#B07A63;--soft:#F3E7DF;--bad:#B4492E;--ok:#6F8F72}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif}
.top{position:sticky;top:0;z-index:5;background:rgba(250,246,241,.96);border-bottom:1px solid var(--line);padding:12px 16px}
.row{max-width:1100px;margin:0 auto;display:flex;flex-wrap:wrap;gap:10px;align-items:center}
h1{font:600 18px "Noto Serif TC",serif;margin:0 12px 0 0;letter-spacing:.04em}
.date{display:flex;align-items:center;gap:4px}
.date input{font:inherit;font-size:16px;padding:7px 10px;border:1px solid var(--line);border-radius:10px;background:#fff}
.nav{width:36px;height:36px;border-radius:10px;border:1px solid var(--line);background:#fff;font-size:16px;cursor:pointer}
.chips{display:flex;gap:6px;flex-wrap:wrap}
.chip{padding:7px 14px;border-radius:999px;border:1px solid var(--line);background:#fff;font:inherit;font-size:14px;color:var(--ink2);cursor:pointer}
.chip b{font-weight:600;margin-left:4px;color:var(--ink3)}
.chip.on{background:var(--ink);border-color:var(--ink);color:#fff}.chip.on b{color:#d9cfc8}
.spacer{flex:1}
a.sheet{font-size:13px;color:var(--accent)}
main{max-width:1100px;margin:0 auto;padding:14px 16px 60px}
.sum{color:var(--ink2);font-size:14px;margin:4px 0 14px}
.store{margin:22px 0 6px;font:600 16px "Noto Serif TC",serif;display:flex;align-items:center;gap:8px}
.store small{font:13px sans-serif;color:var(--ink3)}
.center{background:var(--paper);border-radius:16px;padding:14px 16px;margin:10px 0;box-shadow:0 1px 3px rgba(59,51,48,.05)}
.ch{display:flex;align-items:baseline;gap:8px;margin-bottom:10px}
.ch h3{margin:0;font-size:16px}
.ch span{font-size:13px;color:var(--ink3)}
.tag{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--soft);color:var(--accent)}
.cust{display:grid;grid-template-columns:180px 1fr;gap:12px;padding:10px 0;border-top:1px dashed var(--line)}
.cust:first-of-type{border-top:0}
.who b{display:block;font-size:15px}
.who div{font-size:13px;color:var(--ink2)}
.st{display:inline-block;margin-top:4px;font-size:12px;padding:1px 8px;border-radius:6px;background:#F1EBE5;color:var(--ink2)}
.st.mod{background:#FBEFE6;color:var(--bad)}
.picks{display:flex;gap:10px;flex-wrap:wrap}
.pk{width:96px}
.pk .ph{position:relative;aspect-ratio:4/5;border-radius:9px;overflow:hidden;background:#efe7df}
.pk img{width:100%;height:100%;object-fit:cover;display:block}
.pk .id{position:absolute;left:4px;bottom:4px;font-size:11px;font-weight:600;color:#fff;background:rgba(40,33,30,.65);border-radius:5px;padding:2px 5px}
.pk .nm{font-size:12px;color:var(--ink2);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dup{outline:3px solid var(--bad);outline-offset:-3px}
.empty{text-align:center;color:var(--ink3);padding:60px 0}
.err{color:var(--bad);text-align:center;padding:30px}
.legend{font-size:12px;color:var(--ink3)}
@media(max-width:600px){.cust{grid-template-columns:1fr}.pk{width:30%}}
</style></head><body>
<div class="top"><div class="row">
  <h1>每日指定造型</h1>
  <div class="date"><button class="nav" id="prev" title="前一天">◀</button><input type="date" id="d"><button class="nav" id="next" title="後一天">▶</button><button class="chip" id="today">今天</button></div>
  <div class="chips" id="chips"></div>
  <span class="spacer"></span><a class="sheet" id="sheet" target="_blank">開啟紀錄表 ↗</a>
</div></div>
<main><div class="sum" id="sum">載入中…</div><div id="out"></div></main>
<script>
{
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const iso=dt=>dt.getFullYear()+'-'+pad(dt.getMonth()+1)+'-'+pad(dt.getDate());
const W='日一二三四五六';
let data=null, store='全部';
function shift(n){const p=$('#d').value.split('-').map(Number);const dt=new Date(p[0],p[1]-1,p[2]+n);$('#d').value=iso(dt);load();}
$('#prev').onclick=()=>shift(-1); $('#next').onclick=()=>shift(1);
$('#today').onclick=()=>{$('#d').value=iso(new Date());load();};
$('#d').onchange=load;
function load(){
  $('#sum').textContent='載入中…'; $('#out').innerHTML='';
  google.script.run.withSuccessHandler(d=>{data=d;$('#sheet').href=d.sheet;render();})
    .withFailureHandler(e=>{$('#sum').textContent='';$('#out').innerHTML='<div class="err">讀取失敗：'+esc(e.message)+'</div>';})
    .adminDay($('#d').value);
}
function phone(p){p=String(p||'');return /^09\\d{8}$/.test(p)?p.replace(/(\\d{4})(\\d{3})(\\d{3})/,'$1-$2-$3'):p;}
function render(){
  const all=data.list, cnt={全部:all.length};
  data.stores.forEach(s=>cnt[s]=all.filter(x=>x.store===s).length);
  $('#chips').innerHTML=['全部'].concat(data.stores).map(s=>'<button class="chip '+(s===store?'on':'')+'" data-s="'+esc(s)+'">'+esc(s)+'<b>'+cnt[s]+'</b></button>').join('');
  const p=data.date.split('-').map(Number), w=W[new Date(p[0],p[1]-1,p[2]).getDay()];
  const list=all.filter(x=>store==='全部'||x.store===store);
  const nPick=list.reduce((a,x)=>a+x.picks.length,0);
  $('#sum').innerHTML=esc(p[1]+'/'+p[2]+'（'+w+'）')+'　'+(store==='全部'?'三家店':esc(store))+'共 <b>'+list.length+'</b> 位客人、<b>'+nPick+'</b> 個造型'+(list.length?'　<span class="legend">紅框＝同店同日有兩組客人選到同一造型</span>':'');
  if(!list.length){$('#out').innerHTML='<div class="empty">這天沒有指定造型</div>';return;}
  const stores=store==='全部'?data.stores.filter(s=>cnt[s]):[store];
  $('#out').innerHTML=stores.map(s=>{
    const L=list.filter(x=>x.store===s);
    const idCount={}; L.forEach(x=>x.picks.forEach(pk=>idCount[pk.id]=(idCount[pk.id]||0)+1));
    const centers={}; L.forEach(x=>{const c=x.center||'（未填）';(centers[c]=centers[c]||[]).push(x);});
    const keys=Object.keys(centers).sort((a,b)=>a.localeCompare(b,'zh-Hant'));
    return '<div class="store">'+esc(s)+'<small>'+L.length+' 位・'+keys.length+' 間月子中心</small></div>'+keys.map(c=>{
      const g=centers[c];
      return '<div class="center"><div class="ch"><h3>'+esc(c)+'</h3><span>'+g.length+' 位客人</span></div>'+g.map(x=>
        '<div class="cust"><div class="who"><b>'+esc(x.name)+'</b><div>'+esc(phone(x.phone))+'</div><div>單號 '+esc(x.no)+'</div>'+
        '<span class="st '+(String(x.status).indexOf('修改')>=0?'mod':'')+'">'+esc(x.status||'未處理')+'</span></div>'+
        '<div class="picks">'+x.picks.map(pk=>'<div class="pk"><div class="ph '+(idCount[pk.id]>1?'dup':'')+'">'+(pk.img?'<img src="'+esc(pk.img)+'" loading="lazy" alt="">':'')+'<span class="id">'+esc(pk.id)+'</span></div><div class="nm">'+esc(pk.name)+'</div></div>').join('')+'</div></div>'
      ).join('')+'</div>';
    }).join('');
  }).join('');
}
$('#chips').addEventListener('click',e=>{const b=e.target.closest('[data-s]');if(b){store=b.dataset.s;render();}});
document.addEventListener('error',e=>{const t=e.target;if(t.tagName==='IMG'&&t.src.indexOf('_t.webp')>0){t.src=t.src.replace('_t.webp','_s.jpg');}},true);
$('#d').value=iso(new Date()); load();
}
</script></body></html>`;
