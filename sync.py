"""小日子寫真館｜新生兒造型選擇 — GitHub Actions 同步腳本 v4.0.0
從 Apps Script 取得台北店造型清單與縮圖，存成 data/styles.json 與 img/*.jpg。
不需要任何 token：Apps Script 網址是公開的唯讀資料端點。
"""
import base64, json, os, pathlib, sys, time, urllib.parse, urllib.request

API = os.environ.get('SYNC_API') or 'https://script.google.com/macros/s/AKfycbyUyogPXJhCoZMCEicqjTWypeYS8Ao1LAslSTWCmFJg-aHHjZhXl9blSilst_o6oFIN/exec'
ROOT = pathlib.Path(__file__).resolve().parent
IMG = ROOT / 'img'
DATA = ROOT / 'data' / 'styles.json'
BATCH = 15
TIME_LIMIT = 15 * 60  # 單次最多 15 分鐘，沒做完下次接著做


def call(**q):
    url = API + '?' + urllib.parse.urlencode(q)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=180) as r:
                d = json.loads(r.read().decode('utf-8'))
            if not d.get('ok'):
                raise RuntimeError(d.get('error'))
            return d
        except Exception as e:  # noqa: BLE001
            print('retry', attempt + 1, e, file=sys.stderr)
            time.sleep(5 * (attempt + 1))
    raise SystemExit('Apps Script 連線失敗')


def main():
    t0 = time.time()
    IMG.mkdir(exist_ok=True)
    DATA.parent.mkdir(exist_ok=True)
    d = call(action='export', fresh='1')
    have = lambda f: (IMG / f'{f}_s.jpg').exists()
    need = sorted({f for s in d['styles'] for f in s['img'] if not have(f)})
    print(f"造型 {len(d['styles'])} 個，待下載縮圖 {len(need)} 張")
    got = 0
    for i in range(0, len(need), BATCH):
        if time.time() - t0 > TIME_LIMIT:
            print('時間到，剩下的下次繼續')
            break
        imgs = call(action='thumbs', ids=','.join(need[i:i + BATCH]))['images']
        for f, b64 in imgs.items():
            (IMG / f'{f}_s.jpg').write_bytes(base64.b64decode(b64))
            got += 1
    styles = []
    for s in d['styles']:
        s['img'] = [f for f in s['img'] if have(f)]
        if s['img']:
            styles.append(s)
    body = {'v': d['v'], 'store': d['store'], 'maxPick': d['maxPick'], 'styles': styles}
    old = {}
    if DATA.exists():
        old = json.loads(DATA.read_text('utf-8'))
        old.pop('updated', None)
    if old != body:
        body['updated'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        DATA.write_text(json.dumps(body, ensure_ascii=False, separators=(',', ':')), 'utf-8')
        print('styles.json 已更新')
    print(f'新縮圖 {got} 張，可選造型 {len(styles)} 個')


if __name__ == '__main__':
    main()
