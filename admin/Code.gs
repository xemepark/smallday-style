/**
 * 小日子寫真館｜每日指定造型（內部查詢頁）v1.0.0
 *
 * ★ 權限設計：
 *   - 部署為網頁應用程式：執行身分「存取網頁應用程式的使用者」、存取「所有已登入 Google 帳戶的使用者」
 *   - 白名單：後台用打開者的登入權杖查出 Email，比對「小日子員工資料 › 所有員工」的 Email 欄，在名單裡才回傳資料
 *   - 紀錄表不需要分享給員工
 *   - 造型縮圖對照從公開的 GitHub 資料讀取，不需要碰造型資料庫
 */
const CFG = {
  API: 'https://script.google.com/macros/s/AKfycbyUyogPXJhCoZMCEicqjTWypeYS8Ao1LAslSTWCmFJg-aHHjZhXl9blSilst_o6oFIN/exec',
  VERSION: '1.5.0',
  RECORD_ID: '1q8_OA-m3ExcRL_VvX16u2iODZ-bHBpnUtlkVsEsm-NM',   // 新生兒造型選擇紀錄（三店）
  SITE: 'https://xemepark.github.io/smallday-style/',
  STORES: ['台北店', '楊梅店', '台中店'],
  DATA: { '台北店': 'styles-taipei.json', '楊梅店': 'styles-yangmei.json', '台中店': 'styles-taichung.json' },
  SUPERSEDED: '已被新單取代'
};

function doGet() {
  return HtmlService.createHtmlOutput(ADMIN_HTML)
    .setTitle('小日子｜每日指定造型')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 造型編號 → 縮圖檔案（公開資料，快取 10 分鐘） */
function imageMap_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('imgmap2');
  if (hit) return JSON.parse(hit);
  const map = {};
  CFG.STORES.forEach(st => {
    try {
      const r = UrlFetchApp.fetch(CFG.SITE + 'data/' + CFG.DATA[st] + '?t=' + Date.now(), { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) return;
      JSON.parse(r.getContentText()).styles.forEach(s => {
        map[s.id] = { img: s.img && s.img[0] ? s.img[0] + (s.t ? '_t.webp' : '_s.jpg') : '', keeper: s.keeper || '' };
      });
    } catch (err) {}
  });
  try { cache.put('imgmap2', JSON.stringify(map), 600); } catch (err) {}
  return map;
}


/** 透過後台讀紀錄表：後台用你的登入權杖確認你在員工名單（白名單）裡才回傳；紀錄表不用分享給員工 */
function rows_(date) {
  const r = UrlFetchApp.fetch(CFG.API, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ action: 'adminRows', date: date || '', accessToken: ScriptApp.getOAuthToken() }) });
  let d;
  try { d = JSON.parse(r.getContentText()); } catch (e) { throw new Error('後台沒有回應（' + r.getResponseCode() + '）'); }
  if (!d.ok) throw new Error(d.error || '讀取失敗');
  return d.rows || [];
}

/** 某天三家店的指定造型（用打開者自己的權限讀紀錄表） */
function adminDay(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('日期格式錯誤');
  const rows = rows_(date);
  const d = String(date).replace(/\D/g, '');
  const img = imageMap_();
  const list = [];
  rows.forEach((row, i) => {
    if (!i) return;
    const st = String(row[12] || '');
    if (st === CFG.SUPERSEDED) return;
    if (String(row[6] || '').replace(/\D/g, '') !== d) return;
    const ids = String(row[13] || '').split(',').filter(Boolean);
    list.push({
      no: row[0], time: row[1], store: row[2], name: row[4], phone: row[5], center: row[8] || row[7] || '',
      status: st, by: row[17] || '', at: row[18] || '', cancelled: st.indexOf('取消') === 0,
      picks: ids.map(id => ({ id: id, keeper: img[id] ? img[id].keeper : '', img: img[id] && img[id].img ? CFG.SITE + 'img/' + img[id].img : '' }))
    });
  });
  return { date: date, stores: CFG.STORES, list: list, sheet: 'https://docs.google.com/spreadsheets/d/' + CFG.RECORD_ID };
}

/** 已確認 / 改回未處理：用打開者的 Google 身分權杖，交給後台驗證是否為員工後寫入 */
function adminSetStatus(no, act) {
  const token = ScriptApp.getOAuthToken();
  const set = act === true || act === 'confirm' ? 'confirm' : act === 'cancel' ? 'cancel' : 'undo';
  const r = UrlFetchApp.fetch(CFG.API, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ action: 'status', no: String(no), set: set, accessToken: token }) });
  let d;
  try { d = JSON.parse(r.getContentText()); } catch (e) { throw new Error('後台沒有回應（' + r.getResponseCode() + '）'); }
  if (!d.ok) throw new Error(d.error || '更新失敗');
  return d;
}

/** 各店被指定次數排行（全部有效紀錄，不含已被取代／取消），每店前 30 名 */
function adminTop() {
  const rows = rows_('');
  const img = imageMap_();
  const cnt = {}, orders = {};
  CFG.STORES.forEach(s => { cnt[s] = {}; orders[s] = 0; });
  rows.forEach((row, i) => {
    if (!i || !cnt[row[2]]) return;
    const st = String(row[12] || '');
    if (st === CFG.SUPERSEDED || st.indexOf('取消') === 0) return;
    orders[row[2]]++;
    const seen = {};
    String(row[13] || '').split(',').filter(Boolean).forEach(id => {
      if (seen[id]) return; seen[id] = 1;
      cnt[row[2]][id] = (cnt[row[2]][id] || 0) + 1;
    });
  });
  const out = {};
  CFG.STORES.forEach(s => {
    out[s] = Object.keys(cnt[s]).map(id => ({ id: id, count: cnt[s][id],
        keeper: img[id] ? img[id].keeper : '', img: img[id] && img[id].img ? CFG.SITE + 'img/' + img[id].img : '' }))
      .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)).slice(0, 30);
  });
  return { stores: CFG.STORES, top: out, orders: orders };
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
.cust{display:grid;grid-template-columns:300px 1fr;gap:12px;padding:10px 0;border-top:1px dashed var(--line)}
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
.ab{margin-top:8px;padding:7px 14px;border-radius:999px;font:inherit;font-size:13px;cursor:pointer;border:1px solid var(--accent);background:var(--accent);color:#fff}
.ab.undo{background:#fff;color:var(--ink2);border-color:var(--line)}
.ab.cx{background:#fff;color:var(--bad);border-color:#E7C4B8}
.ab.cx.armed{background:var(--bad);color:#fff;border-color:var(--bad)}
.cxd{margin-top:10px;padding:10px 12px;border:1px dashed var(--line);border-radius:14px;background:#FBF8F5}
.cxd h4{margin:0 0 6px;font-size:13px;color:var(--ink2);font-weight:600}
.cust.off{opacity:.55}
.cust.off .ph img{filter:grayscale(1)}
.st.cxs{background:#EFE9E4;color:var(--ink2)}
.ab:disabled{opacity:.5}
.cf{font-size:12px;color:var(--ok);margin-top:6px}
.aerr{font-size:12px;color:var(--bad);margin-top:4px}
.st.ok{background:#E6EFE6;color:var(--ok)}
.pk .nm{font-size:12px;color:var(--ink2);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.views{display:flex;gap:4px;background:#EFE7DF;border-radius:999px;padding:3px}
.views .chip{border:0;background:transparent;padding:6px 14px}
.views .chip.on{background:#fff;color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.08)}
.top-mode .date{display:none}
.rank{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:12px;background:var(--paper);border-radius:16px;padding:14px;margin:10px 0}
.rk{position:relative}
.rk .ph{position:relative;aspect-ratio:4/5;border-radius:10px;overflow:hidden;background:#efe7df}
.rk img{width:100%;height:100%;object-fit:cover;display:block}
.rk .no{position:absolute;left:6px;top:6px;min-width:28px;height:28px;border-radius:999px;background:rgba(40,33,30,.75);color:#fff;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center;padding:0 7px}
.rk .no.g{background:var(--accent)}
.rk .id{position:absolute;left:6px;bottom:6px;font-size:11px;font-weight:600;color:#fff;background:rgba(40,33,30,.65);border-radius:5px;padding:2px 5px}
.rk .kp{font-size:13px;margin-top:6px}
.rk .ct{font-size:13px;color:var(--accent);font-weight:600}
.who .l1{display:flex;flex-wrap:nowrap;align-items:baseline;gap:8px;white-space:nowrap;overflow:hidden}
.who .l1 b{display:inline;font-size:15px;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
.who .l1 span{font-size:13px;color:var(--ink2);flex:none}
.who .l1 a.tel{font-size:13px;color:var(--accent);flex:none;text-decoration:underline;text-underline-offset:3px;padding:4px 0}
.who .l2{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin-top:6px}
.who .l2 .st,.who .l2 .cf,.who .l2 .ab{margin-top:0}
.who .l2 .ab{padding:4px 12px;font-size:12px}
.dup{outline:3px solid var(--bad);outline-offset:-3px}
.empty{text-align:center;color:var(--ink3);padding:60px 0}
.err{color:var(--bad);text-align:center;padding:30px}
.legend{font-size:12px;color:var(--ink3)}
@media(max-width:600px){.who .l1{gap:6px}.who .l1 span,.who .l1 a.tel{font-size:12px}.cust{grid-template-columns:1fr}.pk{width:30%}.rank{grid-template-columns:repeat(3,1fr);gap:8px;padding:10px}.rk .kp,.rk .ct{font-size:11px}.rk .kp{margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.rk .no{min-width:22px;height:22px;font-size:11px;left:4px;top:4px}.rk .id{font-size:10px;left:4px;bottom:4px}}
</style></head><body>
<div class="top"><div class="row">
  <h1>每日指定造型</h1>
  <div class="views" id="views"><button class="chip on" data-v="day">每日</button><button class="chip" data-v="top">排行前 30</button></div>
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
let data=null, store='全部', view='day', topData=null;
function shift(n){const p=$('#d').value.split('-').map(Number);const dt=new Date(p[0],p[1]-1,p[2]+n);$('#d').value=iso(dt);load();}
$('#prev').onclick=()=>shift(-1); $('#next').onclick=()=>shift(1);
$('#today').onclick=()=>{$('#d').value=iso(new Date());load();};
$('#d').onchange=load;
function load(){
  if(view==='top'){loadTop();return;}
  $('#sum').textContent='載入中…'; $('#out').innerHTML='';
  google.script.run.withSuccessHandler(d=>{data=d;$('#sheet').href=d.sheet;render();})
    .withFailureHandler(e=>{$('#sum').textContent='';$('#out').innerHTML='<div class="err">讀取失敗：'+esc(e.message)+'</div>';})
    .adminDay($('#d').value);
}
function phone(p){p=String(p||'');return /^09\\d{8}$/.test(p)?p.replace(/(\\d{4})(\\d{3})(\\d{3})/,'$1-$2-$3'):p;}
function loadTop(){
  $('#sum').textContent='載入中…'; $('#out').innerHTML='';
  google.script.run.withSuccessHandler(d=>{topData=d;renderTop();})
    .withFailureHandler(e=>{$('#sum').textContent='';$('#out').innerHTML='<div class="err">讀取失敗：'+esc(e.message)+'</div>';})
    .adminTop();
}
function renderTop(){
  const d=topData;
  $('#chips').innerHTML=['全部'].concat(d.stores).map(s=>'<button class="chip '+(s===store?'on':'')+'" data-s="'+esc(s)+'">'+esc(s)+'</button>').join('');
  const stores=store==='全部'?d.stores:[store];
  $('#sum').innerHTML='各店被客人指定最多的造型（前 30 名）・統計所有有效紀錄，不含已被取代或取消的單';
  $('#out').innerHTML=stores.map(s=>{
    const L=d.top[s]||[];
    return '<div class="store">'+esc(s)+'<small>共 '+(d.orders[s]||0)+' 張有效指定單</small></div>'+
      (L.length?'<div class="rank">'+L.map((x,i)=>'<div class="rk"><div class="ph">'+(x.img?'<img src="'+esc(x.img)+'" loading="lazy" alt="">':'')+
        '<span class="no '+(i<3?'g':'')+'">'+(i+1)+'</span><span class="id">'+esc(x.id)+'</span></div>'+
        '<div class="kp">保管人：'+esc(x.keeper||'未填')+'</div><div class="ct">被指定 '+x.count+' 次</div></div>').join('')+'</div>'
       :'<div class="empty">還沒有指定紀錄</div>');
  }).join('');
}
$('#views').addEventListener('click',e=>{const b=e.target.closest('[data-v]');if(!b||b.dataset.v===view)return;
  view=b.dataset.v;document.querySelectorAll('#views .chip').forEach(c=>c.classList.toggle('on',c===b));
  document.querySelector('.top').classList.toggle('top-mode',view==='top');load();});
function isOk(x){return String(x.status||'').indexOf('已確認')===0;}
function render(){
  const all=data.list.filter(x=>!x.cancelled), off=data.list.filter(x=>x.cancelled), cnt={全部:all.length};
  data.stores.forEach(s=>cnt[s]=all.filter(x=>x.store===s).length);
  $('#chips').innerHTML=['全部'].concat(data.stores).map(s=>'<button class="chip '+(s===store?'on':'')+'" data-s="'+esc(s)+'">'+esc(s)+'<b>'+cnt[s]+'</b></button>').join('');
  const p=data.date.split('-').map(Number), w=W[new Date(p[0],p[1]-1,p[2]).getDay()];
  const list=all.filter(x=>store==='全部'||x.store===store);
  const nPick=list.reduce((a,x)=>a+x.picks.length,0);
  $('#sum').innerHTML=esc(p[1]+'/'+p[2]+'（'+w+'）')+'　'+(store==='全部'?'三家店':esc(store))+'共 <b>'+list.length+'</b> 位客人、<b>'+nPick+'</b> 個造型'+(list.length?'　<span class="legend">紅框＝同店同日有兩組客人選到同一造型</span>':'');
  const offList=off.filter(x=>store==='全部'||x.store===store);
  if(!list.length&&!offList.length){$('#out').innerHTML='<div class="empty">這天沒有指定造型</div>';return;}
  const stores=store==='全部'?data.stores.filter(s=>cnt[s]||offList.some(x=>x.store===s)):[store];
  $('#out').innerHTML=stores.map(s=>{
    const L=list.filter(x=>x.store===s);
    const idCount={}; L.forEach(x=>x.picks.forEach(pk=>idCount[pk.id]=(idCount[pk.id]||0)+1));
    const centers={}; L.forEach(x=>{const c=x.center||'（未填）';(centers[c]=centers[c]||[]).push(x);});
    const keys=Object.keys(centers).sort((a,b)=>a.localeCompare(b,'zh-Hant'));
    const O=offList.filter(x=>x.store===s);
    const offHtml=O.length?'<div class="cxd"><h4>已取消（'+O.length+'）</h4>'+O.map(x=>'<div class="cust off"><div class="who"><div class="l1"><b>'+esc(x.name)+'</b><a class="tel" target="_top" href="tel:'+esc(String(x.phone||''))+'">'+esc(phone(x.phone))+'</a><span>單號 '+esc(x.no)+'</span></div><div class="l2"><span class="st cxs">已取消</span><span class="cf" style="color:var(--ink2)">'+(x.by?esc(x.by)+(x.at?'・'+esc(String(x.at).slice(5)):''):esc(String(x.status||'').replace(/^取消（|）$/g,'')))+'</span></div><div class="aerr">'+esc(x.err||'')+'</div></div><div class="picks">'+x.picks.map(pk=>'<div class="pk"><div class="ph">'+(pk.img?'<img src="'+esc(pk.img)+'" loading="lazy" alt="">':'')+'<span class="id">'+esc(pk.id)+'</span></div><div class="nm">保管人：'+esc(pk.keeper||'未填')+'</div></div>').join('')+'</div></div>').join('')+'</div>':'';
    return '<div class="store">'+esc(s)+'<small>'+L.length+' 位・'+keys.length+' 間月子中心</small></div>'+keys.map(c=>{
      const g=centers[c];
      return '<div class="center"><div class="ch"><h3>'+esc(c)+'</h3><span>'+g.length+' 位客人</span></div>'+g.map(x=>
        '<div class="cust"><div class="who"><div class="l1"><b>'+esc(x.name)+'</b><a class="tel" target="_top" href="tel:'+esc(String(x.phone||'').replace(/\\D/g,''))+'">'+esc(phone(x.phone))+'</a><span>單號 '+esc(x.no)+'</span></div><div class="l2">'+
        '<span class="st '+(isOk(x)?'ok':String(x.status).indexOf('修改')>=0?'mod':'')+'">'+esc(x.status||'未處理')+'</span>'+(isOk(x)?'<span class="cf">'+esc(x.by||'')+(x.at?'・'+esc(String(x.at).slice(5)):'')+'</span><button class="ab undo" data-no="'+esc(x.no)+'" data-on="0"'+(x.pending?' disabled':'')+'>改回未處理</button>':'<button class="ab" data-no="'+esc(x.no)+'" data-on="1"'+(x.pending?' disabled':'')+'>已確認</button>')+'<button class="ab cx'+(x.armed?' armed':'')+'" data-no="'+esc(x.no)+'" data-act="cancel"'+(x.pending?' disabled':'')+'>'+(x.armed?'確定取消？':'取消指定')+'</button></div><div class="aerr">'+esc(x.err||'')+'</div></div>'+
        '<div class="picks">'+x.picks.map(pk=>'<div class="pk"><div class="ph '+(idCount[pk.id]>1?'dup':'')+'">'+(pk.img?'<img src="'+esc(pk.img)+'" loading="lazy" alt="">':'')+'<span class="id">'+esc(pk.id)+'</span></div><div class="nm">保管人：'+esc(pk.keeper||'未填')+'</div></div>').join('')+'</div></div>'
      ).join('')+'</div>';
    }).join('')+offHtml;
  }).join('');
}
$('#out').addEventListener('click',e=>{
  const b=e.target.closest('.ab');if(!b||b.disabled)return;
  const no=b.dataset.no,x=data.list.find(y=>y.no===no);if(!x)return;
  const act=b.dataset.act==='cancel'?'cancel':b.dataset.on==='1'?'confirm':'undo';
  if(act==='cancel'&&!x.armed){data.list.forEach(y=>y.armed=false);x.armed=true;render();return;}
  data.list.forEach(y=>y.armed=false);
  const prev={status:x.status,by:x.by,at:x.at,cancelled:x.cancelled};
  if(act==='cancel')Object.assign(x,{status:'取消（員工取消）',cancelled:true,by:'儲存中…',at:'',pending:true,err:''});
  else Object.assign(x,{status:act==='confirm'?'已確認':'未處理',by:act==='confirm'?'儲存中…':'',at:'',pending:true,err:''});
  render();
  google.script.run.withSuccessHandler(r=>{Object.assign(x,{status:r.status,by:r.by,at:r.at,pending:false});render();})
    .withFailureHandler(ex=>{Object.assign(x,prev,{pending:false,err:'沒有存到：'+ex.message});render();})
    .adminSetStatus(no,act);
});
$('#chips').addEventListener('click',e=>{const b=e.target.closest('[data-s]');if(b){store=b.dataset.s;view==='top'?renderTop():render();}});
document.addEventListener('error',e=>{const t=e.target;if(t.tagName==='IMG'&&t.src.indexOf('_t.webp')>0){t.src=t.src.replace('_t.webp','_s.jpg');}},true);
$('#d').value=iso(new Date()); load();
}
</script></body></html>`;
