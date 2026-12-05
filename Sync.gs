/**
 * 小日子寫真館｜新生兒造型選擇系統 — 同步器＋收單 (獨立 Apps Script 專案)
 * 版本 v3.6.0
 *
 * ★ 不會修改「新生兒造型資料庫」：
 *   - 這是獨立專案，不綁在原試算表裡
 *   - 權限只要求 spreadsheets.readonly / drive.readonly（見 appsscript.json）
 *     → Google 層級就不允許它寫入原試算表或改圖片分享設定
 *   - 客戶選擇寫進「另一份」新的試算表（第一次執行時自動建立在你的雲端硬碟）
 *     → 建立新檔用的是 drive.file 權限，只能碰它自己建立的檔案
 *
 * 運作：
 *   每 15 分鐘 sync()：唯讀讀取造型 → 每個造型取「圖例一」轉成 480px 縮圖
 *   → 連同 data/styles.json 一次 commit 到 GitHub repo → GitHub Pages 自動更新
 *   客戶送出 → doPost() 寫入「新生兒造型選擇紀錄」
 *
 * 安裝：
 *   1. script.google.com 新增專案，貼上 Sync.gs；專案設定勾「顯示 appsscript.json」，貼上 appsscript.json
 *   2. 專案設定 → 指令碼屬性 新增 GITHUB_TOKEN（GitHub fine-grained token，只給這個 repo 的 Contents 讀寫）
 *   3. 修改下方 CFG.REPO，執行 setup()
 *   4. 部署 → 網頁應用程式（執行身分：我／存取：所有人），/exec 網址貼到 index.html 的 SUBMIT_URL
 */

const CFG = {
  VERSION: '3.6.0',
  SOURCE_ID: '1laiG54-4HgjVztTzR8SP-s9l_ZzHRWNxTDwH2Yl4lYE', // 新生兒造型資料庫（唯讀）
  SHEET_NAME: '造型列表',
  IMAGE_FOLDER: '造型列表_Images',
  STORE: '台北店',            // 只同步這間店的造型；客戶也只能送這間店
  ONLY_STATUS: '',            // 正式上線建議改 '上架'；留空 = 全部（排除「下架」）
  MAX_PICK: 3,                // 最多選幾個（至少 1 個）
  REPO: 'xemepark/smallday-style',   // ← 改成你的 repo
  BRANCH: 'main',
  SMALL: 480,                 // 縮圖最長邊
  TIME_BUDGET_MS: 270000,     // 單次最多跑 4.5 分鐘，沒做完下次接著做
  RECORD_NAME: '新生兒造型選擇紀錄_台北店',
  PLACES: ['月子中心', '家中', '台北棚'],
  // 識別碼 = 電話_拍攝日期（同一客戶同一拍攝日視為同一筆；重送時舊筆標為「已被新單取代」）
  RECORD_HEAD: ['單號', '送出時間', '門市', '識別碼', '客戶姓名', '聯絡電話', '拍攝日期', '拍攝地點',
                '月子中心名稱', '第1順位', '第2順位', '第3順位', '處理狀態', '造型編號'],
  SUPERSEDED: '已被新單取代'
};
const IMG_COLS = ['圖例一', '圖例二', '圖例三', '圖例四', '圖例五',
                  '圖例六', '圖例七', '圖例八', '圖例九', '圖例十'];
const P = () => PropertiesService.getScriptProperties();

/* =============== 安裝 =============== */

function setup() {
  if (!P().getProperty('GITHUB_TOKEN')) throw new Error('請先在指令碼屬性設定 GITHUB_TOKEN');
  recordId_();
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'sync') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(15).create();
  sync();
  Logger.log('紀錄表：https://docs.google.com/spreadsheets/d/' + recordId_());
}

/* =============== 同步（唯讀來源 → GitHub） =============== */

function sync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const t0 = Date.now();
    const rows = readStyles_();

    const ref = gh_('get', '/git/ref/heads/' + CFG.BRANCH);
    const head = ref.object.sha;
    const commit = gh_('get', '/git/commits/' + head);
    const tree = gh_('get', '/git/trees/' + commit.tree.sha + '?recursive=1');
    const have = new Set(tree.tree.map(x => x.path));
    const ok = f => have.has('img/' + f + '_s.jpg');

    const need = [...new Set([].concat(...rows.map(s => s.fids)))].filter(f => !ok(f));
    const entries = [];
    let added = 0;
    for (const fid of need) {
      if (Date.now() - t0 > CFG.TIME_BUDGET_MS) break;
      try {
        const blob = thumb_(fid);
        if (!blob) continue;
        const b = gh_('post', '/git/blobs', { content: Utilities.base64Encode(blob.getBytes()), encoding: 'base64' });
        const path = 'img/' + fid + '_s.jpg';
        entries.push({ path: path, mode: '100644', type: 'blob', sha: b.sha });
        have.add(path);
        added++;
      } catch (err) {
        console.warn('圖片失敗 ' + fid + '：' + err);
      }
    }

    const styles = rows
      .map(s => {
        const o = Object.assign({}, s, { img: s.fids.filter(ok) });
        delete o.fids;
        return o;
      })
      .filter(s => s.img.length);

    const body = { v: CFG.VERSION, store: CFG.STORE, maxPick: CFG.MAX_PICK, styles: styles };
    const hash = md5_(JSON.stringify(body));
    if (hash !== P().getProperty('JSON_HASH') || !have.has('data/styles.json')) {
      body.updated = new Date().toISOString();
      entries.push({ path: 'data/styles.json', mode: '100644', type: 'blob', content: JSON.stringify(body) });
    }

    if (entries.length) {
      const nt = gh_('post', '/git/trees', { base_tree: commit.tree.sha, tree: entries });
      const nc = gh_('post', '/git/commits', {
        message: '同步造型 ' + styles.length + ' 個（新圖 ' + added + '）',
        tree: nt.sha, parents: [head]
      });
      gh_('patch', '/git/refs/heads/' + CFG.BRANCH, { sha: nc.sha });
      P().setProperty('JSON_HASH', hash);
    }
    P().setProperty('LAST_SYNC', new Date().toISOString() + ' 造型' + styles.length +
                    ' 新圖' + added + ' 待處理' + (need.length - added));
    Logger.log(P().getProperty('LAST_SYNC'));
  } finally {
    lock.releaseLock();
  }
}

/** 唯讀讀取造型列表 */
function readStyles_() {
  const sh = SpreadsheetApp.openById(CFG.SOURCE_ID).getSheetByName(CFG.SHEET_NAME);
  const values = sh.getDataRange().getDisplayValues();
  const head = values.shift().map(h => String(h).trim());
  const ix = k => head.indexOf(k);
  const get = (r, k) => (ix(k) >= 0 ? String(r[ix(k)] || '').trim() : '');
  const imgIdx = IMG_COLS.map(ix);
  const map = imageMap_();
  const today = new Date(); today.setHours(0, 0, 0, 0);

  const out = [];
  values.forEach(r => {
    const id = get(r, 'UNID');
    if (!id || get(r, '所在地') !== CFG.STORE) return;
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

/** 圖片檔名 → Drive 檔案 ID（唯讀） */
function imageMap_() {
  const map = {};
  const parents = DriveApp.getFileById(CFG.SOURCE_ID).getParents();
  while (parents.hasNext()) {
    const fs = parents.next().getFoldersByName(CFG.IMAGE_FOLDER);
    while (fs.hasNext()) {
      const it = fs.next().getFiles();
      while (it.hasNext()) { const f = it.next(); map[f.getName()] = f.getId(); }
    }
  }
  return map;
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

function gh_(method, path, payload) {
  const opt = {
    method: method, muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + P().getProperty('GITHUB_TOKEN'),
      Accept: 'application/vnd.github+json'
    }
  };
  if (payload) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(payload); }
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + CFG.REPO + path, opt);
  if (r.getResponseCode() >= 300) {
    throw new Error('GitHub ' + method + ' ' + path + ' ' + r.getResponseCode() + '：' +
                    r.getContentText().slice(0, 300));
  }
  return JSON.parse(r.getContentText() || '{}');
}

function md5_(s) {
  return Utilities.base64Encode(Utilities.computeDigest(
    Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8));
}

/* =============== 收客戶選擇（寫入獨立紀錄表） =============== */

function doGet(e) {
  const q = (e && e.parameter) || {};
  if (q.action === 'taken') {
    try {
      const date = String(q.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json_({ ok: false, error: 'date' });
      const phone = normPhone_(q.phone);
      const pkey = placeKey_(q.place, q.center, phone);
      return json_({ ok: true, taken: takenIds_(bookingsFor_(date), pkey, custKey_(phone, date)) });
    } catch (err) {
      return json_({ ok: false, error: String(err) });
    }
  }
  return json_({ ok: true, version: CFG.VERSION, lastSync: P().getProperty('LAST_SYNC') });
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
function bookingsFromRows_(rows, date) {
  const d = String(date).replace(/\D/g, '');
  const out = [];
  rows.forEach((r, i) => {
    if (!i) return;
    const st = String(r[12] || '');
    if (st === CFG.SUPERSEDED || st.indexOf('取消') === 0) return;
    if (String(r[6] || '').replace(/\D/g, '') !== d) return;
    out.push({ k: String(r[3] || ''), p: placeKey_(r[7], r[8], normPhone_(r[5])),
               ids: String(r[13] || '').split(',').filter(Boolean) });
  });
  return out;
}
/** 讀取（有 5 分鐘快取，送出時清除） */
function bookingsFor_(date) {
  const cache = CacheService.getScriptCache(), ck = 'bk_' + String(date).replace(/\D/g, '');
  const hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  const rows = sheetsApi_('get', recordId_(), '/values/A:N').values || [];
  const list = bookingsFromRows_(rows, date);
  try { cache.put(ck, JSON.stringify(list), 300); } catch (err) {}
  return list;
}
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
    if (b.store !== CFG.STORE) return json_({ ok: false, error: '門市不正確' });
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
      const sid = recordId_();
      const key = custKey_(phone, date);
      const rows = sheetsApi_('get', sid, '/values/A:N').values || [];
      if (rows.some(r => r[0] === no)) return json_({ ok: true, no: no, dup: true }); // 網路重送，不重複記
      // 檔期檢查：同日其他地點已選走的造型
      const ids = picks.map(p => String(p.id || '').replace(/[^\w-]/g, '').slice(0, 12));
      const taken = takenIds_(bookingsFromRows_(rows, date), placeKey_(place, center, phone), key);
      const conflict = ids.filter(id => taken.indexOf(id) >= 0);
      if (conflict.length) {
        CacheService.getScriptCache().remove('bk_' + date.replace(/\D/g, ''));
        return json_({ ok: false, conflict: conflict, taken: taken, error: '有造型剛被其他客人選走' });
      }
      // 同一識別碼的舊單 → 標記為已被取代（保留歷史）
      const stale = [];
      rows.forEach((r, i) => {
        if (i > 0 && r[3] === key && r[12] !== CFG.SUPERSEDED) stale.push({ range: 'M' + (i + 1), values: [[CFG.SUPERSEDED]] });
      });
      if (stale.length) sheetsApi_('post', sid, '/values:batchUpdate', { valueInputOption: 'RAW', data: stale });
      const now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss');
      sheetsApi_('post', sid, '/values/A1:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS', {
        values: [[no, now, CFG.STORE, "'" + key, name, "'" + phone, "'" + date.replace(/-/g, '/'), place, center,
          picks[0] ? label(picks[0]) : '', picks[1] ? label(picks[1]) : '', picks[2] ? label(picks[2]) : '', stale.length ? '未處理（修改）' : '未處理', ids.join(',')]]
      });
      CacheService.getScriptCache().remove('bk_' + date.replace(/\D/g, ''));
    } finally {
      lock.releaseLock();
    }
    return json_({ ok: true, no: no });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

/** 紀錄表：用 Sheets API 建立/寫入（drive.file 權限只碰得到這份自己建立的檔案） */
function recordId_() {
  const id = P().getProperty('RECORD_ID');
  if (id) return id;
  const ss = UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({
      properties: { title: CFG.RECORD_NAME, timeZone: 'Asia/Taipei', locale: 'zh_TW' },
      sheets: [{ properties: { title: '客戶選擇', gridProperties: { frozenRowCount: 1 } } }]
    })
  });
  const newId = JSON.parse(ss.getContentText()).spreadsheetId;
  P().setProperty('RECORD_ID', newId);
  sheetsApi_('post', newId, '/values/A1:append?valueInputOption=RAW', { values: [CFG.RECORD_HEAD] });
  return newId;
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
