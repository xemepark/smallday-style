/**
 * 小日子寫真館｜新生兒造型選擇系統 — 資料提供＋收單 (獨立 Apps Script 專案)
 * 版本 v4.3.0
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
  VERSION: '4.10.0',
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
  PLACES: ['月子中心', '家中', '台北棚', '其他'],
  // 識別碼 = 電話_拍攝日期（同一客戶同一拍攝日視為同一筆；重送時舊筆標為「已被新單取代」）
  RECORD_HEAD: ['單號', '送出時間', '門市', '識別碼', '客戶姓名', '聯絡電話', '拍攝日期', '拍攝地點',
                '月子中心名稱', '造型1', '造型2', '造型3', '處理狀態', '造型編號', '造型圖1', '造型圖2', '造型圖3', '確認人', '確認時間'],
  SUPERSEDED: '已被新單取代',
  // 內部頁「已確認」按鈕：只有員工名單（所有員工分頁的 Email）裡的帳號可以按
  STAFF_ID: '1R_kRCUSyws5BJ7u0x6oRfv9f2CV4UUdhBNoVXhFklis',
  STAFF_SHEET: '所有員工',
  ADMIN_AUD: ''               // 內部頁身分權杖的 aud（留空＝不檢查）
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
  const styles = readStyles_().map(s => ({ id: s.id, store: s.store, name: s.name, color: s.color, keeper: s.keeper, img: s.fids }));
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
    out.push({ id: id, store: get(r, '所在地'), name: get(r, '名稱'), color: get(r, '主色系'), keeper: get(r, '保管人'), fids: [fid] });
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

/** 客人輸入的文字一律存成純文字（開頭加 '），避免被試算表當成公式執行 */
const txt_ = v => v ? "'" + v : '';
const normPhone_ = p => String(p || '').replace(/\D/g, '').replace(/^886/, '0');
const custKey_ = (phone, date) => phone + '_' + String(date).replace(/\D/g, '');
/** 月子中心名稱寬鬆比對：去空白、去常見後綴 */
function normCenter_(s) {
  if (/禾馨/.test(String(s || ''))) return '禾馨';   // 有「禾馨」兩字一律視為同一間
  return String(s || '').replace(/[\s　]/g, '').toLowerCase()
    .replace(/产/g, '產').replace(/后/g, '後').replace(/护/g, '護').replace(/会/g, '會')   // 簡體字也視為同一間
    .replace(/(產後護理之家|產後護理中心|產後護理機構|產後護理|月子中心|月子會所|護理之家)$/, '');
}
/** 「到府」或看起來是地址（路街巷弄號、縣市區…）→ 視為客人家 */
const isHome_ = c => /到府|\d+\s*(號|巷|弄|樓)|[路街段]\s*\d|[路街](\s*$|[一二三四五六七八九十]+段)|[縣市][^,，]{1,4}[區鄉鎮市][^,，]*[路街村里]|[區鄉鎮][^,，]{1,6}[路街]/.test(String(c || ''));
/** 地點鍵：同一間月子中心／同在台北棚 → 同地點，可共用造型；家中 → 每位客人各自一個地點 */
function placeKey_(place, center, phone) {
  if (isHome_(center)) return 'H:' + phone;   // 到府或填地址＝到客人家，每位客人地址不同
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
    if (b.action === 'status') return json_(setStatus_(b));
    if (b.action === 'cancel') return json_(cancel_(b));
    if (b.action === 'lookup') return json_(lookup_(b));
    if (b.action === 'adminRows') return json_(adminRows_(b));
    if (b.action !== 'submit') return json_({ ok: false, error: 'unknown action' });

    const no = String(b.no || '').slice(0, 20);
    const name = String(b.name || '').trim().slice(0, 30);
    const phone = normPhone_(b.phone);
    const date = String(b.date || '').trim();
    const place = String(b.place || '').trim();
    const center = place === '月子中心' || place === '其他' ? String(b.center || '').trim().slice(0, 40) : '';
    const room = place === '月子中心' ? String(b.room || '').trim().slice(0, 10) : '';   // 房號（選填）
    const picks = Array.isArray(b.picks) ? b.picks : [];
    if (!/^SD\d{6}-\w{4}$/.test(no)) return json_({ ok: false, error: '單號格式錯誤' });
    if (CFG.STORES.indexOf(b.store) < 0) return json_({ ok: false, error: '門市不正確' });
    const store = b.store;
    if (!name) return json_({ ok: false, error: '請填寫客戶姓名' });
    if (!/^09\d{8}$/.test(phone) && !/^0[2-8]\d{7,8}$/.test(phone)) return json_({ ok: false, error: '聯絡電話不正確' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json_({ ok: false, error: '拍攝日期不正確' });
    // 隔天的造型最晚前一天下午 5:30 前指定：5:30 前最早明天，之後最早後天
    // 以客人填完基本資料按確認的時間（startedAt）為準；不合理的時間（未來或 3 小時前）改用現在
    const now = Date.now(), st = Number(b.startedAt);
    const ref = st && st <= now + 60000 && st >= now - 3 * 3600000 ? st : now;
    const add = Utilities.formatDate(new Date(ref), 'Asia/Taipei', 'HHmm') < '1730' ? 1 : 2;
    const earliest = Utilities.formatDate(new Date(ref + add * 86400000), 'Asia/Taipei', 'yyyy-MM-dd');
    if (date < earliest) return json_({ ok: false, error: '隔天的造型請在前一天下午 5:30 前指定，目前最早可選 ' + earliest.replace(/-/g, '/') });
    if (CFG.PLACES.indexOf(place) < 0) return json_({ ok: false, error: '請選擇拍攝地點' });
    if (place === '月子中心' && !center) return json_({ ok: false, error: '請填寫月子中心名稱' });
    if (place === '其他' && !center) return json_({ ok: false, error: '請填寫拍攝地點' });
    if (picks.length < 1 || picks.length > CFG.MAX_PICK) return json_({ ok: false, error: '請選擇 1～' + CFG.MAX_PICK + ' 個造型' });
    const label = p => String(p.name || '').slice(0, 40) + '（' + String(p.id || '').replace(/[^\w-]/g, '').slice(0, 12) + '）';

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sid = recordId_(store);
      const key = custKey_(phone, date);
      const rows = sheetsApi_('get', sid, '/values/A:T').values || [];
      if (rows[0] && rows[0][19] !== '房號') sheetsApi_('put', sid, '/values/T1?valueInputOption=RAW', { values: [['房號']] });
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
        values: [[no, now, store, "'" + key, txt_(name), "'" + phone, "'" + date.replace(/-/g, '/'), place, txt_(center),
          txt_(picks[0] ? label(picks[0]) : ''), txt_(picks[1] ? label(picks[1]) : ''), txt_(picks[2] ? label(picks[2]) : ''), stale.length ? '未處理（修改）' : '未處理', ids.join(','),
          imageF_(ids[0]), imageF_(ids[1]), imageF_(ids[2]), '', '', txt_(room)]]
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

/* =============== 客人取消指定 =============== */
/** 以「門市 + 電話 + 拍攝日期」找到有效的那張單，標為取消並釋出造型；截止規則與指定相同 */
function cancel_(b) {
  try {
    if (CFG.STORES.indexOf(b.store) < 0) return { ok: false, error: '門市不正確' };
    const store = b.store;
    const phone = normPhone_(b.phone);
    const date = String(b.date || '').trim();
    if (!/^09\d{8}$/.test(phone) && !/^0[2-8]\d{7,8}$/.test(phone)) return { ok: false, error: '聯絡電話不正確' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: '拍攝日期不正確' };
    const now = Date.now();
    const add = Utilities.formatDate(new Date(now), 'Asia/Taipei', 'HHmm') < '1730' ? 1 : 2;
    const earliest = Utilities.formatDate(new Date(now + add * 86400000), 'Asia/Taipei', 'yyyy-MM-dd');
    if (date < earliest) return { ok: false, late: true, error: '這個拍攝日已超過線上取消時間（前一天下午 5:30），請直接聯繫小日子客服' };
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sid = recordId_(store);
      const key = custKey_(phone, date);
      const rows = sheetsApi_('get', sid, '/values/A:T').values || [];
      const hit = [];
      rows.forEach((r, i) => {
        if (!i || r[2] !== store || String(r[3] || '').replace(/^'/, '') !== key) return;
        const st = String(r[12] || '');
        if (st === CFG.SUPERSEDED || st.indexOf('取消') === 0) return;
        hit.push(i);
      });
      if (!hit.length) return { ok: false, notFound: true, error: '找不到這支電話在這個拍攝日的造型指定，請確認門市、電話與日期是否和當初送出時相同' };
      const at = Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd HH:mm');
      sheetsApi_('post', sid, '/values:batchUpdate', { valueInputOption: 'RAW',
        data: hit.map(i => ({ range: 'M' + (i + 1), values: [['取消（客人線上取消 ' + at + '）']] })) });
      CacheService.getScriptCache().remove(bkKey_(store, date));
      const r = rows[hit[hit.length - 1]];
      return { ok: true, no: r[0], name: r[4] || '', phone: phone, date: date, center: r[8] || r[7] || '', room: r[19] || '',
               ids: String(r[13] || '').split(',').filter(Boolean), at: at };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

/** 客人修改用：查出這支電話在這個拍攝日目前有效的指定（不寫入），讓頁面帶入原本的資料與造型 */
function lookup_(b) {
  try {
    if (CFG.STORES.indexOf(b.store) < 0) return { ok: false, error: '門市不正確' };
    const phone = normPhone_(b.phone);
    const date = String(b.date || '').trim();
    if (!/^09\d{8}$/.test(phone) && !/^0[2-8]\d{7,8}$/.test(phone)) return { ok: false, error: '聯絡電話不正確' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: '拍攝日期不正確' };
    const now = Date.now();
    const add = Utilities.formatDate(new Date(now), 'Asia/Taipei', 'HHmm') < '1730' ? 1 : 2;
    const earliest = Utilities.formatDate(new Date(now + add * 86400000), 'Asia/Taipei', 'yyyy-MM-dd');
    if (date < earliest) return { ok: false, late: true, error: '這個拍攝日已超過線上修改時間（前一天下午 5:30），請直接聯繫小日子客服' };
    const key = custKey_(phone, date);
    const rows = sheetsApi_('get', recordId_(b.store), '/values/A:T').values || [];
    let r = null;
    rows.forEach((x, i) => {
      if (!i || x[2] !== b.store || String(x[3] || '').replace(/^'/, '') !== key) return;
      const st = String(x[12] || '');
      if (st === CFG.SUPERSEDED || st.indexOf('取消') === 0) return;
      r = x;
    });
    if (!r) return { ok: false, notFound: true, error: '找不到這支電話在這個拍攝日的造型指定，請確認門市、電話與日期是否和當初送出時相同' };
    return { ok: true, no: r[0], name: r[4] || '', phone: phone, date: date, place: r[7] || '', center: r[8] || '', room: r[19] || '',
             ids: String(r[13] || '').split(',').filter(Boolean) };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

/* =============== 內部頁：白名單讀取紀錄表 =============== */
/** 內部頁用打開者的 Google 權杖查出 Email，只有員工名單（所有員工分頁）裡的人才回傳紀錄；紀錄表不需要分享給任何人 */
function adminRows_(b) {
  try {
    const who = verifyStaff_(b.accessToken);
    const rows = sheetsApi_('get', recordId_(), '/values/A:T').values || [];
    const d = String(b.date || '').replace(/\D/g, '');
    const out = d ? rows.filter((r, i) => !i || String(r[6] || '').replace(/\D/g, '') === d) : rows;
    return { ok: true, rows: out, me: who.name };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

/* =============== 內部頁：已確認 / 改回未處理 =============== */
function verifyStaff_(accessToken) {
  // 用打開內部頁那個人的 Google 存取權杖，向 Google 查出他的 Email
  const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(String(accessToken || '')), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('登入驗證失敗，請重新整理頁面');
  const t = JSON.parse(r.getContentText());
  if (String(t.email_verified) !== 'true' || !t.email) throw new Error('登入驗證失敗（拿不到 Email）');
  if (Number(t.expires_in) <= 0) throw new Error('登入已過期，請重新整理頁面');
  if (CFG.ADMIN_AUD && (t.azp || t.aud) !== CFG.ADMIN_AUD) throw new Error('來源不正確');
  t.aud = t.azp || t.aud;
  const email = String(t.email || '').toLowerCase();
  const staff = staff_();
  if (!staff[email]) throw new Error('你的帳號（' + email + '）不在員工名單裡');
  return { email: email, name: staff[email], aud: t.aud };
}

/** 員工名單：Email → 姓名（快取 10 分鐘） */
function staff_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('staff');
  if (hit) return JSON.parse(hit);
  const range = encodeURIComponent("'" + CFG.STAFF_SHEET + "'!A:Z");
  const v = gapi_('https://sheets.googleapis.com/v4/spreadsheets/' + CFG.STAFF_ID + '/values/' + range).values || [];
  const head = (v.shift() || []).map(h => String(h).trim());
  const ie = head.indexOf('Email'), inm = head.indexOf('姓名');
  const map = {};
  v.forEach(r => { const e = String(r[ie] || '').trim().toLowerCase(); if (e) map[e] = String(r[inm] || '').trim() || e; });
  try { cache.put('staff', JSON.stringify(map), 600); } catch (err) {}
  return map;
}

/** 紀錄表至少要有 19 欄（R 確認人、S 確認時間） */
function ensureCols_(sid) {
  if (P().getProperty('COLS19') === sid) return;
  const p = sheetsApi_('get', sid, '?fields=sheets.properties').sheets[0].properties;
  if (p.gridProperties.columnCount < 19)
    sheetsApi_('post', sid, ':batchUpdate', { requests: [{ appendDimension: { sheetId: p.sheetId, dimension: 'COLUMNS', length: 19 - p.gridProperties.columnCount } }] });
  sheetsApi_('put', sid, '/values/R1:S1?valueInputOption=RAW', { values: [['確認人', '確認時間']] });
  P().setProperty('COLS19', sid);
}

function setStatus_(b) {
  try {
    const who = verifyStaff_(b.accessToken);
    const no = String(b.no || '');
    if (!/^SD\d{6}-\w{4}$/.test(no)) return { ok: false, error: '單號格式錯誤' };
    const act = b.set === 'confirm' ? 'confirm' : b.set === 'cancel' ? 'cancel' : 'undo';
    const on = act === 'confirm';
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sid = recordId_();
      ensureCols_(sid);
      const rows = sheetsApi_('get', sid, '/values/A:M').values || [];
      const i = rows.findIndex((r, k) => k > 0 && r[0] === no);
      if (i < 0) return { ok: false, error: '找不到這張單' };
      if (rows[i][12] === CFG.SUPERSEDED) return { ok: false, error: '客人已重新選擇，請重新整理頁面' };
      if (String(rows[i][12] || '').indexOf('取消') === 0) return { ok: false, error: '這張單已經取消了，請重新整理頁面' };
      const now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm');
      const st = act === 'cancel' ? '取消（員工取消）' : on ? '已確認' : '未處理';
      const keep = act !== 'undo';   // 已確認／取消都記下是誰、什麼時間
      sheetsApi_('post', sid, '/values:batchUpdate', { valueInputOption: 'RAW', data: [
        { range: 'M' + (i + 1), values: [[st]] },
        { range: 'R' + (i + 1) + ':S' + (i + 1), values: [[keep ? who.name : '', keep ? now : '']] }
      ] });
      if (act === 'cancel') CacheService.getScriptCache().remove(bkKey_(rows[i][2], rows[i][6]));   // 造型立刻釋出
      return { ok: true, no: no, status: st, by: keep ? who.name : '', at: keep ? now : '', aud: who.aud };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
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
