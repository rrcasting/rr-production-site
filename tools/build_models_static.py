"""モデルの一覧と写真を、検索がすぐ読める形で書き込む（公開の時に site.yml が最後に呼ぶ）。
使い方: python3 tools/build_models_static.py <公開する物の置き場所>
  models.html・models-ja.html … 一覧のカードを HTML に入れる（ページが動き出すと、同じ中身に描き直される）
  sitemap.xml … 公開中の写真を全部、画像として載せる
名簿は <置き場所>/m/data.json。公開をやめた人は次の公開で両方から消える。リポジトリには残らない。"""
import html, json, pathlib, re, sys

SITE = 'https://rrcasting.jp/'
root = pathlib.Path(sys.argv[1])
d = json.loads((root / 'm/data.json').read_text(encoding='utf-8'))
files, people, main = d['files'], d['people'], d['main']
feat, feat2 = int(main.get('feat') or 0), int(main.get('feat2') or 0)
order = [int(n) for n in main['order'] if (people.get(str(n)) or {}).get('ph')]
order = [n for n in order if people[str(n)]['ph'][0]['f'] in files]
order.sort(key=lambda n: -((n == feat) * 2 + (n == feat2)))
esc = lambda v: html.escape(str(v), quote=True)


def alt(p, ja, lj):
    """models.html の AL() と同じ形"""
    man, h, l = p['g'] == 'M', int(float(p.get('h') or 0)), p.get('l') or ''
    if ja:
        l = '・'.join(lj.get(x, x) for x in l.split(', ')) if l else ''
        return '外国人モデル %s（%s）' % (p['nm'], '・'.join(x for x in ('男性' if man else '女性', '%dcm' % h if h else '', l) if x))
    more = ', '.join(x for x in ('%d cm' % h if h else '', l) if x)
    return '%s, international %s model in Japan%s' % (p['nm'], 'male' if man else 'female', ' (%s)' % more if more else '')


def card(n, ja, lj):
    p = people[str(n)]
    f, h = files[p['ph'][0]['f']], int(float(p.get('h') or 0))
    return ('<article class="card in" data-n="%d" tabindex="0"><div class="ph"><img loading="lazy" alt="%s" srcset="m/t/%s 300w, m/s/%s 700w" '
            'sizes="(max-width:600px) 1px, 700px" src="m/s/%s"></div><div class="nm"><h3>%s</h3><span>No. %d</span></div><p class="st">%s</p></article>'
            % (n, esc(alt(p, ja, lj)), f, f, f, esc(p['nm']), n, '%d cm' % h if h else ''))


for name, ja in (('models.html', False), ('models-ja.html', True)):
    fp = root / name
    s = fp.read_text(encoding='utf-8')
    m = re.search(r'const LJ=\{(.*?)\};', s)
    if s.count('<!--cards-->') != 1 or not m:
        raise SystemExit('build_models_static: 形が変わっています: ' + name)
    lj = dict(re.findall(r'(\w+):"([^"]*)"', m.group(1)))
    fp.write_text(s.replace('<!--cards-->', '\n'.join(card(n, ja, lj) for n in order)), encoding='utf-8')

imgs = ''.join('<image:image><image:loc>%sm/l/%s</image:loc></image:image>' % (SITE, files[c['f']])
               for n in order for c in people[str(n)]['ph'] if c['f'] in files)
fp = root / 'sitemap.xml'
s = fp.read_text(encoding='utf-8')
s = s.replace('<urlset ', '<urlset xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" ', 1)
for name in ('models.html', 'models-ja.html'):
    s, k = re.subn(r'(<loc>%s</loc>.*?)(</url>)' % re.escape(SITE + name), lambda m: m.group(1) + imgs + m.group(2), s, count=1, flags=re.S)
    if k != 1:
        raise SystemExit('build_models_static: sitemap に無い: ' + name)
fp.write_text(s, encoding='utf-8')
print('build_models_static: %d名・写真%d枚' % (len(order), imgs.count('<image:loc>')))
