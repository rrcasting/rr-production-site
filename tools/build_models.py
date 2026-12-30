"""モデルの写真をサイト側に置くための下ごしらえ（GitHub Actions が動かす）。
公開中の名簿と写真（models.html が読んでいるのと同じ公開の口）を読み、<out>/ に書く。
  data.json … 名簿 ＋ 写真ごとのファイル名
  t/ … 顔を中心に切った小さい写真（300×400）  s/ … 一覧用（長辺700）  l/ … カード用（長辺1200）
写真はリポジトリに保存しない（公開をやめた人の写真が履歴に残るのを防ぐ）。配信用の成果物にだけ入れる。
使い方: python3 tools/build_models.py <out> [--if-changed <公開中の data.json の URL>]
"""
import base64, hashlib, io, json, os, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
import cv2
import numpy as np

API = 'https://script.google.com/macros/s/AKfycbzNIiHL2-gCadDCVRXNrmsl5cd8wwL2kQS62x97-0NCEORbeHbARplfUIy7BbIwLthn/exec?api='
MODEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'face_detection_yunet_2023mar.onnx')
VER = 1  # 切り方を変えたら上げる（全部作り直しになる）


def api(fn, args, tries=4):
    for i in range(tries):
        try:
            u = API + fn + '&a=' + urllib.parse.quote(json.dumps(args))
            j = json.load(urllib.request.urlopen(u, timeout=60))
            if j.get('error'):
                raise RuntimeError(j['error'])
            return j['r']
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(3 * (i + 1))


def fit(im, side):
    h, w = im.shape[:2]
    k = side / max(h, w)
    return im if k >= 1 else cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)


def face(im):
    """いちばん確かな顔の枠。小さい顔のために2倍でも探す。"""
    best = None
    for s in (1, 2):
        k = cv2.resize(im, None, fx=s, fy=s) if s > 1 else im
        _, f = cv2.FaceDetectorYN.create(MODEL, '', (k.shape[1], k.shape[0]), 0.6).detect(k)
        for q in (f if f is not None else []):
            if best is None or q[14] > best[0] + .05:
                best = (float(q[14]), [float(v) / s for v in q[:4]])
    return best and best[1]


def tile(im, c):
    H, W = im.shape[:2]
    b = face(im)
    if b:
        x, y, w, h = b
        th = min(H, h / .36)
    else:
        th = H
    tw = th * 3 / 4
    if tw > W:
        tw, th = W, W * 4 / 3
    if b:
        L, T = x + w / 2 - tw / 2, y + h / 2 - th * .42
    else:  # 顔が見つからない写真は、直す画面で決めた位置のまま
        L, T = (W - tw) * c.get('x', 50) / 100, (H - th) * c.get('y', 50) / 100
    L, T = max(0, min(W - tw, L)), max(0, min(H - th, T))
    cr = im[int(T):int(T + th), int(L):int(L + tw)]
    return cv2.resize(cr, (300, 400), interpolation=cv2.INTER_AREA if tw > 300 else cv2.INTER_CUBIC)


def main():
    out = sys.argv[1]
    d = api('apiModelsData', [False])
    order = [n for n in d['main']['order'] if (d['people'].get(str(n)) or {}).get('ph')]
    if len(order) < 5:
        raise SystemExit('名簿が少なすぎる（%d名）＝読み取りの失敗とみて止める' % len(order))
    sig = hashlib.sha256(json.dumps([VER, d['main'], d['people']], sort_keys=True).encode()).hexdigest()[:16]
    if '--if-changed' in sys.argv:
        try:
            u = sys.argv[sys.argv.index('--if-changed') + 1]
            if json.load(urllib.request.urlopen(u, timeout=30)).get('sig') == sig:
                print('unchanged')
                return
        except Exception as e:
            print('公開中の写しを読めない→作る:', e)
    for k in 'tsl':
        os.makedirs(os.path.join(out, k), exist_ok=True)
    firsts = {d['people'][str(n)]['ph'][0]['f'] for n in order}
    jobs = {c['f']: c for n in order for c in d['people'][str(n)]['ph']}

    def one(f):
        u = api('apiPhoto', [f])
        if not u:
            return f, None
        raw = base64.b64decode(u.split(',', 1)[1])
        im = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        name = hashlib.sha256(raw + bytes([VER])).hexdigest()[:14] + '.webp'
        cv2.imwrite(os.path.join(out, 's', name), fit(im, 700), [cv2.IMWRITE_WEBP_QUALITY, 76])
        cv2.imwrite(os.path.join(out, 'l', name), fit(im, 1200), [cv2.IMWRITE_WEBP_QUALITY, 82])
        if f in firsts:
            cv2.imwrite(os.path.join(out, 't', name), tile(im, jobs[f]), [cv2.IMWRITE_WEBP_QUALITY, 74])
        return f, name

    with ThreadPoolExecutor(4) as ex:
        files = {f: n for f, n in ex.map(one, jobs) if n}
    if len(files) < len(jobs) * .9:
        raise SystemExit('写真の読み取りの失敗が多い（%d/%d）' % (len(files), len(jobs)))
    with open(os.path.join(out, 'data.json'), 'w', encoding='utf-8') as fp:
        json.dump({'sig': sig, 'main': d['main'], 'people': d['people'], 'files': files}, fp, ensure_ascii=False, separators=(',', ':'))
    print('built', len(order), 'people', len(files), 'photos')


main()
