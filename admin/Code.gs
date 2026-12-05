/**
 * 小日子寫真館｜每日指定造型（內部查詢頁）v1.0.0
 *
 * ★ 權限設計：
 *   - 部署為網頁應用程式：執行身分「存取網頁應用程式的使用者」、存取「所有已登入 Google 帳戶的使用者」
 *   - 程式用「打開的人自己的帳號」讀取紀錄表，只要求「唯讀試算表」權限
 *   - 誰看得到 = 「新生兒造型選擇紀錄（三店）」分享給誰（檢視者即可）；沒被分享的人只會看到「沒有權限」
 *   - 造型縮圖對照從公開的 GitHub 資料讀取，不需要碰造型資料庫
 */
const CFG = {
  VERSION: '1.0.0',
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
  const hit = cache.get('imgmap');
  if (hit) return JSON.parse(hit);
  const map = {};
  CFG.STORES.forEach(st => {
    try {
      const r = UrlFetchApp.fetch(CFG.SITE + 'data/' + CFG.DATA[st] + '?t=' + Date.now(), { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) return;
      JSON.parse(r.getContentText()).styles.forEach(s => {
        if (s.img && s.img[0]) map[s.id] = s.img[0] + (s.t ? '_t.webp' : '_s.jpg');
      });
    } catch (err) {}
  });
  try { cache.put('imgmap', JSON.stringify(map), 600); } catch (err) {}
  return map;
}

/** 某天三家店的指定造型（用打開者自己的權限讀紀錄表） */
function adminDay(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('日期格式錯誤');
  const r = UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets/' + CFG.RECORD_ID + '/values/A:Q',
    { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  const code = r.getResponseCode();
  if (code === 403 || code === 404) throw new Error('沒有權限：請管理員把「新生兒造型選擇紀錄（三店）」分享給你的 Google 帳號');
  if (code >= 300) throw new Error('讀取失敗（' + code + '）');
  const rows = JSON.parse(r.getContentText()).values || [];
  const d = String(date).replace(/\D/g, '');
  const img = imageMap_();
  const list = [];
  rows.forEach((row, i) => {
    if (!i) return;
    const st = String(row[12] || '');
    if (st === CFG.SUPERSEDED || st.indexOf('取消') === 0) return;
    if (String(row[6] || '').replace(/\D/g, '') !== d) return;
    const ids = String(row[13] || '').split(',').filter(Boolean);
    const names = [row[9], row[10], row[11]].map(x => String(x || '').replace(/（[^（）]*）$/, ''));
    list.push({
      no: row[0], time: row[1], store: row[2], name: row[4], phone: row[5], center: row[8] || row[7] || '',
      status: st,
      picks: ids.map((id, k) => ({ id: id, name: names[k] || '', img: img[id] ? CFG.SITE + 'img/' + img[id] : '' }))
    });
  });
  return { date: date, stores: CFG.STORES, list: list, sheet: 'https://docs.google.com/spreadsheets/d/' + CFG.RECORD_ID };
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
