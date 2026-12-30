"""スペイン語だけのページ /es/ を index.html から作る（公開の時に site.yml が呼ぶ）。
使い方: python3 tools/build_es.py <出力先>
本文は index.html の data-lang="es" がそのまま入る＝スペイン語を直す時も index.html だけ直す。
ここにあるのは検索結果に出る題名・説明と、一番上の1行だけ。"""
import html, json, pathlib, re, sys

URL = 'https://rrcasting.jp/es/'
TITLE = "Trabajo de extra en Japón para extranjeros | Rr.production's"
DESC = ("Casting en Japón para extranjeros: extras, modelos y actores para cine, series, comerciales y videos musicales. "
        "Sin experiencia, registro gratuito y atención en español.")
LEAD = 'Trabajo de extra, modelo y actor en Japón para extranjeros'
ALT = "Extras y modelos extranjeros de Rr.production's en un rodaje en Japón"

s = (pathlib.Path(__file__).resolve().parent.parent / 'index.html').read_text(encoding='utf-8')


def sub(pat, rep, n=1, flags=re.S):
    """n 回ちょうど置き換わらなければ止める（index.html の形が変わったのに気づかず公開しないため）"""
    global s
    s, k = re.subn(pat, lambda m: rep(m) if callable(rep) else rep, s, flags=flags)
    if (n and k != n) or not k:
        raise SystemExit('build_es: 形が変わっています（%d回）: %s' % (k, pat[:70]))


def attr(v):
    return html.escape(v, quote=True).replace('&#x27;', "'")


# 1. 英語・日本語の文を外し、スペイン語だけにする
sub(r'<span data-lang="(?:en|ja)"[^>]*>(?:(?!</?span).)*</span>', '', n=0)
sub(r'<span data-lang="es">', '<span data-lang="es" class="active">', n=0)

# 2. head
sub(r'<html lang="en">', '<html lang="es">')
sub(r'<title>.*?</title>', '<title>%s</title>' % attr(TITLE))
for key, val in (('name="description"', DESC), ('property="og:title"', TITLE), ('property="og:description"', DESC),
                 ('property="og:url"', URL), ('property="og:locale"', 'es_ES'),
                 ('name="twitter:title"', TITLE), ('name="twitter:description"', DESC)):
    sub(r'<meta %s content="[^"]*" />' % key, '<meta %s content="%s" />' % (key, attr(val)))
sub(r'<meta property="og:locale:alternate" content="es_ES" />', '<meta property="og:locale:alternate" content="en_US" />')
sub(r'<link rel="canonical" href="[^"]*" />', '<link rel="canonical" href="%s" />' % URL)
sub(r'  <!-- スペイン語だけのページ[^\n]*-->\n', '  <!-- tools/build_es.py が index.html から作ったページ。手で直さない -->\n')

# 3. よくある質問の構造化データを、見えているスペイン語の文から作る
text = lambda h: html.unescape(re.sub(r'<[^>]+>', '', h)).strip()
qa = re.findall(r'<div class="faq-q"[^>]*><span data-lang="es"[^>]*>(.*?)</span>.*?<div class="faq-a"><span data-lang="es"[^>]*>(.*?)</span></div>', s, re.S)
faq = {'@context': 'https://schema.org', '@type': 'FAQPage', 'inLanguage': 'es', 'mainEntity': [
    {'@type': 'Question', 'name': text(q), 'acceptedAnswer': {'@type': 'Answer', 'text': text(a)}} for q, a in qa]}
if len(qa) != s.count('class="faq-item"'):
    raise SystemExit('build_es: よくある質問の数が合いません')
sub(r'<script type="application/ld\+json">(?:(?!</script>).)*"FAQPage"(?:(?!</script>).)*</script>',
    '<script type="application/ld+json">\n%s\n  </script>' % json.dumps(faq, ensure_ascii=False, indent=1).replace('</', '<\\/'))

# 4. 一番上の1行と写真の説明
sub(r'(<div class="side">.*?<p class="lb">)<span data-lang="es" class="active">[^<]*</span>',
    lambda m: m.group(1) + '<span data-lang="es" class="active">%s</span>' % LEAD)
sub(r'alt="Rr\.production\'s foreign talent on set in Japan"', 'alt="%s"' % attr(ALT), n=0)

# 5. 言語の切り替え：英語・日本語はトップへ（選んだ言語を覚えさせる）
sub(r'<div class="lang-btns">.*?</div>', '''<div class="lang-btns">
        <a class="lang-btn" href="/" hreflang="en" lang="en" aria-label="Switch language to English" data-code="en">ENGLISH</a>
        <a class="lang-btn active" href="/es/" hreflang="es" aria-current="true" data-code="es">ESPAÑOL</a>
        <a class="lang-btn" href="/" lang="ja" aria-label="言語を日本語に切り替え" data-code="ja">日本語</a>
      </div>''')
sub(r'  /\* Init: saved language first.*?\n  \}\)\(\);\n', '''  /* このページはスペイン語だけ */
  setLang('es');
  document.querySelectorAll('a.lang-btn').forEach(a => {
    a.addEventListener('click', () => { try { localStorage.setItem('rr_lang', a.dataset.code); } catch (e) {} });
  });
''')
sub(r'href="/productions\.html"', 'href="/productions-en.html"', n=0)

if re.search(r'data-lang="(en|ja)"', s) or re.search(r'(?:href|src)="(?!https?:|/|#|mailto:|tel:)', s):
    raise SystemExit('build_es: 英語・日本語の文か、/ で始まらないリンクが残っています')
out = pathlib.Path(sys.argv[1])
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(s, encoding='utf-8')
print('build_es: %d字・よくある質問 %d件 → %s' % (len(s), len(qa), out))
