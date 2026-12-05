"""小日子寫真館｜新生兒造型選擇 — GitHub Actions 同步腳本 v4.2.0
從 Apps Script 取得台北店造型清單與縮圖，存成 data/styles.json 與 img/*.jpg，並產生裁成 4:5 的小 WebP（img/*_t.webp）給前台快速顯示。
不需要任何 token：Apps Script 網址是公開的唯讀資料端點。
"""
import base64, json, os, pathlib, sys, time, urllib.parse, urllib.request

API = os.environ.get('SYNC_API') or 'https://script.google.com/macros/s/AKfycbyUyogPXJhCoZMCEicqjTWypeYS8Ao1LAslSTWCmFJg-aHHjZhXl9blSilst_o6oFIN/exec'
ROOT = pathlib.Path(__file__).resolve().parent
IMG = ROOT / 'img'
DATA_DIR = ROOT / 'data'
# 門市 → 資料檔（台北店另外保留 styles.json 給舊網址相容）
STORES = {'台北店': ['styles-taipei.json', 'styles.json'],
          '楊梅店': ['styles-yangmei.json'],
          '台中店': ['styles-taichung.json']}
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


def ensure_pillow():
    """GitHub 的主機預設沒有 Pillow，第一次用時自動安裝"""
    try:
        import PIL  # noqa: F401
        return True
    except ImportError:
        pass
    import importlib, site, subprocess
    for extra in ([], ['--user'], ['--user', '--break-system-packages']):
        r = subprocess.run([sys.executable, '-m', 'pip', 'install', '--quiet', *extra, 'pillow'])
        if r.returncode == 0:
            break
    try:
        site.addsitedir(site.getusersitepackages())
    except Exception:  # noqa: BLE001
        pass
    importlib.invalidate_caches()
    try:
        import PIL  # noqa: F401
        return True
    except ImportError:
        print('Pillow 安裝失敗，先用 JPG', file=sys.stderr)
        return False


PIL_OK = None


def make_webp(f):
    """把縮圖裁成卡片比例 4:5、最寬 360px 的 WebP（約 5–15KB）"""
    src, dst = IMG / f'{f}_s.jpg', IMG / f'{f}_t.webp'
    if dst.exists():
        return True
    if not src.exists():
        return False
    global PIL_OK
    if PIL_OK is None:
        PIL_OK = ensure_pillow()
    if not PIL_OK:
        return False
    try:
        from PIL import Image, ImageOps
        im = Image.open(src).convert('RGB')
        w, h = im.size
        cw, ch = (w, round(w * 5 / 4)) if w * 5 <= h * 4 else (round(h * 4 / 5), h)
        k = min(1, 360 / cw)
        im = ImageOps.fit(im, (max(1, round(cw * k)), max(1, round(ch * k))), Image.LANCZOS)
        im.save(dst, 'WEBP', quality=72, method=6)
        return True
    except Exception as e:  # noqa: BLE001
        print('webp 失敗', f, e, file=sys.stderr)
        return False


def write_json(path, body):
    old = {}
    if path.exists():
        old = json.loads(path.read_text('utf-8'))
        old.pop('updated', None)
    if old != body:
        out = dict(body, updated=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
        path.write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')), 'utf-8')
        print(path.name, '已更新')


def main():
    t0 = time.time()
    IMG.mkdir(exist_ok=True)
    DATA_DIR.mkdir(exist_ok=True)
    data = {st: call(action='export', store=st, fresh='1' if i == 0 else '0') for i, st in enumerate(STORES)}
    have = lambda f: (IMG / f'{f}_s.jpg').exists()
    need = sorted({f for d in data.values() for s in d['styles'] for f in s['img'] if not have(f)})
    print('造型：' + '、'.join(f"{st} {len(d['styles'])}" for st, d in data.items()) + f'；待下載縮圖 {len(need)} 張')
    got = 0
    for i in range(0, len(need), BATCH):
        if time.time() - t0 > TIME_LIMIT:
            print('時間到，剩下的下次繼續')
            break
        imgs = call(action='thumbs', ids=','.join(need[i:i + BATCH]))['images']
        for f, b64 in imgs.items():
            (IMG / f'{f}_s.jpg').write_bytes(base64.b64decode(b64))
            got += 1
    for st, d in data.items():
        if d.get('store') != st:
            print('門市不符，略過', st, d.get('store'), file=sys.stderr)
            continue
        styles = []
        for s in d['styles']:
            s['img'] = [f for f in s['img'] if have(f)]
            if s['img']:
                if make_webp(s['img'][0]):
                    s['t'] = 1          # 前台優先用 _t.webp
                styles.append(s)
        body = {'v': d['v'], 'store': st, 'maxPick': d['maxPick'], 'styles': styles}
        for name in STORES[st]:
            write_json(DATA_DIR / name, body)
        print(f'{st}：可選造型 {len(styles)} 個')
    print(f'新縮圖 {got} 張')


if __name__ == '__main__':
    main()
