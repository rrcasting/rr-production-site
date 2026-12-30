"""日本語のモデルのページ /models-ja.html を models.html から作る（公開の時に site.yml が呼ぶ）。
使い方: python3 tools/build_models_ja.py <出力先>
本文は models.html の TX の ja がそのまま入る。ここにあるのは検索結果に出る題名と説明だけ。"""
import html, pathlib, re, sys

URL = 'https://rrcasting.jp/models-ja.html'
TITLE = "外国人モデルのキャスティング・手配（東京）｜Rr.production's"
DESC = '日本在住の外国人モデルを、写真・身長・話せる言語で探せます。広告・ファッション・カタログ・Web・雑誌の撮影に。在留資格は弊社で全員確認しています。'
OG = '日本在住の外国人モデル。広告・ファッション・カタログ・Web・雑誌に。'

s = (pathlib.Path(__file__).resolve().parent.parent / 'models.html').read_text(encoding='utf-8')


def sub(pat, rep):
    """ちょうど1回置き換わらなければ止める（形が変わったのに気づかず公開しないため）"""
    global s
    s, k = re.subn(pat, lambda m: rep, s, flags=re.S)
    if k != 1:
        raise SystemExit('build_models_ja: 形が変わっています（%d回）: %s' % (k, pat[:70]))


attr = lambda v: html.escape(v, quote=True)
ja = re.search(r'\n ja:\{(.*?)\n', s)
if not ja:
    raise SystemExit('build_models_ja: 日本語の文が見つかりません')
tx = dict(re.findall(r'(?:^|,)(\w+):"([^"]*)"', ja.group(1)))


def word(m):
    if m.group(3) not in tx:
        raise SystemExit('build_models_ja: 日本語が無い文: ' + m.group(3))
    return m.group(1) + html.escape(tx[m.group(3)], quote=False) + m.group(5)


body = s.index('<body')
s = s[:body] + re.sub(r'(<(\w+)[^>]*\bdata-t="(\w+)"[^>]*>)([^<]*)(</\2>)', word, s[body:])
sub(r'<html lang="en">', '<html lang="ja">')
sub(r'<title>.*?</title>', '<title>%s</title>' % attr(TITLE))
sub(r'<meta name="description" content="[^"]*">', '<meta name="description" content="%s">' % attr(DESC))
sub(r'<meta property="og:title" content="[^"]*">', '<meta property="og:title" content="%s">' % attr(TITLE))
sub(r'<meta property="og:description" content="[^"]*">', '<meta property="og:description" content="%s">' % attr(OG))
sub(r'<meta property="og:url" content="[^"]*">', '<meta property="og:url" content="%s">' % URL)
sub(r'<meta property="og:locale" content="[^"]*">', '<meta property="og:locale" content="ja_JP">')
sub(r'<link rel="canonical" href="[^"]*">', '<link rel="canonical" href="%s">' % URL)
sub(r'<!-- 日本語のページ [^\n]*-->', '<!-- tools/build_models_ja.py が models.html から作ったページ。手で直さない -->')
sub(r'let f="all",L="en"', 'let f="all",L="ja"')
sub(r'if\(Q\.get\("lang"\)==="ja"\)L="ja";', 'if(Q.get("lang")==="en")L="en";')
sub(r'href="productions-en\.html" data-t="bookL"', 'href="productions.html" data-t="bookL"')
out = pathlib.Path(sys.argv[1])
out.write_text(s, encoding='utf-8')
print('build_models_ja: %d字 → %s' % (len(s), out))
