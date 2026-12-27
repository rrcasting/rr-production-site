/**
 * Rr.production's — 応募フォーム 受信スクリプト v1.20（v1.20＝子ども用フォーム register-kids.html を受ける・2026-12）
 * 2026-08-26
 *
 * 置き場所: rcomp.productions@gmail.com のApps Script
 * 書き込み先: Tracker B（業務用アカウント）
 *
 * 使い方
 *  1. このコードを貼って保存
 *  2. 関数 setupColumns を1回実行（不足している列を追加する）
 *  3. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *       次のユーザーとして実行 : 自分
 *       アクセスできるユーザー : 全員
 *     → 出てきたURLを index.html の SCRIPT_URL に貼る
 *  4. 個人アカウント(iloveryu06)側の古いウェブアプリは「デプロイを管理」からアーカイブする
 *
 * 定期作業
 *  - Trackerの「カード確認日」を埋めたあと deleteCheckedCards を実行すると、
 *    在留カードの画像がゴミ箱に移り、URL欄が「削除済み」になる。
 */

var SHEET_ID  = '1aPMS2UfgS-bUYexmgRLatVdqmcLBLjjhToFJJ_XwfNQ'; // Tracker B
var PHOTO_DIR = '1KUzskRjuQHi3e7heqlPVHnVgrpGFhohg';            // 応募者写真用フォルダ
var CARD_DIR  = '1pkhomwruW8hn57wwjh6UQ2dl_UvcsFvY';            // 在留カード_確認待ち

var EXTRA_COLS = ['日本の電話番号','資格外活動許可','就労制限','カード確認日','確認者','紹介者',
                  'Face Photo URL','Body Photo URL','Card Front URL','Card Back URL',
                  '出演実績','所属事務所','ポートフォリオLink','Portfolio File URL'];

/* 先頭の0が消えると困る列。文字列として書き込む */
var TEXT_COLS = ['ID','Postal Code 〒','WhatsApp #','日本の電話番号','Acct Number 口座番号'];

var BANNED_VISA = ['Tourist','Temporary Visitor','短期滞在','観光'];

/* ポートフォリオの上限（Base64前の実バイト目安）。クライアント側でも8MBで弾いている */
var PF_MAX_BYTES = 9 * 1024 * 1024;

/* ================= 守り（v1.23・2026-12-25 の安全点検で足した） ================= */
var IMG_MAX_BYTES    = 14 * 1024 * 1024;   /* 1枚の上限。フォーム側の上限 12MB より少し大きくしておく */
var CELL_MAX_CHARS   = 2000;               /* 1つの欄に書く最大の文字数 */
var REG_MAX_PER_HOUR = 60;                 /* 1時間に受ける登録の上限（いたずらの大量送信よけ） */

/* 応募者が入れた文字を、式として動かない形にしてからシートに書く。
   シートは = などで始まる文字を式として扱うため。
   電話など TEXT_COLS は +81… で始まるので、= だけを止める。 */
function safeCell(name, val) {
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  var s = String(val).slice(0, CELL_MAX_CHARS);
  var bad = TEXT_COLS.indexOf(name) >= 0 ? /^\s*=/ : /^\s*[=+\-@]/;
  return bad.test(s) ? "'" + s : s;
}

/* 写真の送り先の行が、本当にその登録の行かを確かめる。
   ①submissionId の控えがあれば行番号が同じこと ②行の Full Name が base の名前と同じこと
   ③控えが消えている時は、base の日付が2日以内であること。
   行の並べ替えなどで番号がずれた時は書かない。 */
function photoRowOk(d, sh, H, row, base) {
  if (row !== Math.floor(row) || row < 1 || row > sh.getLastRow()) return false;
  var m = String(base || '').match(/^(\d{4})(\d{2})(\d{2})-\d{6}_(.*)$/);
  if (!m || H['Full Name'] == null) return false;
  var sid = cleanSid(d.submissionId), rec = null;
  if (sid) { try { rec = JSON.parse(CacheService.getScriptCache().get('sub_' + sid) || 'null'); } catch (e) { rec = null; } }
  if (rec && rec.row) {
    if (Number(rec.row) !== row || rec.base !== String(d.base || '')) return false;
  } else {
    var sent = new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T00:00:00+09:00').getTime();
    var gap = new Date().getTime() - sent;
    if (!(gap >= -3600000 && gap < 2 * 86400000)) return false;
  }
  var nm = String(sh.getRange(row, H['Full Name'] + 1).getValue());
  return baseName(nm).trim() === m[4].trim();
}
function baseName(v) { return String(v || 'unknown').replace(/[^\w぀-ヿ一-龯 -]/g, '').slice(0, 40); }

/* 1時間の登録数。上限を超えたら true。最初に超えた時だけメールで知らせる */
function tooManyRegs() {
  try {
    var c = CacheService.getScriptCache();
    var key = 'regs_' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMddHH');
    var n = Number(c.get(key) || 0) + 1;
    c.put(key, String(n), 3700);
    if (n === REG_MAX_PER_HOUR + 1) MailApp.sendEmail(NOTIFY_TO, '【注意】登録フォームに大量の送信', '1時間に ' + REG_MAX_PER_HOUR + ' 件を超えたので、この1時間は新しい登録を止めています。');
    return n > REG_MAX_PER_HOUR;
  } catch (e) { return false; }
}

/* ================= 入口 ================= */

function doGet() {
  return json({ success: true, service: "Rr.production's registration endpoint", version: '1.24', portfolio: true, extras: 2, notify: true, kids: true });}

/* 写真の種類 → 保存先フォルダと Tracker の列 */
var PHOTO_MAP = {
  face:      { dir: 'PHOTO', suffix: '_face.jpg',       col: 'Face Photo URL' },
  body:      { dir: 'PHOTO', suffix: '_body.jpg',       col: 'Body Photo URL' },
  front:     { dir: 'CARD',  suffix: '_card_front.jpg', col: 'Card Front URL' },
  back:      { dir: 'CARD',  suffix: '_card_back.jpg',  col: 'Card Back URL' },
  extra1:    { dir: 'PHOTO', suffix: '_extra1.jpg',     col: '追加写真1 URL' },
  extra2:    { dir: 'PHOTO', suffix: '_extra2.jpg',     col: '追加写真2 URL' },
  extra3:    { dir: 'PHOTO', suffix: '_extra3.jpg',     col: '追加写真3 URL' },   /* 古い画面から来たときのために残す */
  shiteisho: { dir: 'CARD',  suffix: '_shiteisho.jpg',  col: '指定書 URL' },      /* 列は addShiteishoCol() で作る。無い間は URL を書かずに飛ばす */
  portfolio: { dir: 'PHOTO', suffix: '_portfolio',      col: 'Portfolio File URL' }
};

/* 写真を1枚だけ受け取って保存する（1リクエスト＝1枚。通信が切れにくい） */
function handlePhoto(d) {
  var m = PHOTO_MAP[String(d.kind || '')];
  if (!m) return json({ success:false, error:'unknown kind' });
  var row = Number(d.row || 0);
  /* register の再送で row を受け取れなかったクライアントでも、submissionId から行を引ける */
  if (!row && d.submissionId) {
    try {
      var sid2 = String(d.submissionId).replace(/[^\w-]/g, '').slice(0, 60);
      var rec  = JSON.parse(CacheService.getScriptCache().get('sub_' + sid2) || 'null');
      if (rec && rec.row) { row = Number(rec.row); if (!d.base && rec.base) d.base = rec.base; }
    } catch (e3) {}
  }
  if (!row) return json({ success:false, error:'no row' });

  var ctx = openTracker(), sh = ctx.sheet, H = ctx.headers;
  var base = String(d.base || 'photo').replace(/[^\w\- ぀-ヿ一-龯]/g, '').slice(0, 60);
  if (!photoRowOk(d, sh, H, row, base)) return json({ success:false, error:'row does not match' });
  var url;
  if (d.kind === 'portfolio') {
    url = savePortfolio({ dataUrl: d.dataUrl }, base);
  } else {
    url = saveImage({ dataUrl: d.dataUrl }, m.dir === 'CARD' ? CARD_DIR : PHOTO_DIR, base + m.suffix);
  }
  if (!url) return json({ success:false, error:'save failed' });

  applyPhotoToRow(d.kind, url, sh, H, row);

  /* 最後の1枚が届いた時点で「写真完了」メールを送る。追加の通信はさせない。 */
  notifyPhotosComplete(d, sh, H, row, base);

  return json({ success:true, url:url });
}

/* 保存した写真の URL を Tracker の行に書く（op:'photo' と、stage 済みの写真の移動で共通） */
function applyPhotoToRow(kind, url, sh, H, row) {
  var m = PHOTO_MAP[kind];
  if (!m) return;
  if (H[m.col] != null) {
    if (m.dir === 'CARD') trashReplacedCard(kind, url, sh.getRange(row, H[m.col] + 1).getValue());   /* 送り直しで古い在留カード画像が残らないように */
    sh.getRange(row, H[m.col] + 1).setValue(url);
  }
  if (kind === 'face') {
    if (H['Photo URL']   != null) sh.getRange(row, H['Photo URL'] + 1).setValue(url);
    if (H['Face Photo']  != null) sh.getRange(row, H['Face Photo'] + 1).setValue('Yes');
  }
  if (kind === 'body' && H['Body Photo'] != null) sh.getRange(row, H['Body Photo'] + 1).setValue('Yes');
}

/* 在留カード表・裏・指定書（CARD フォルダ）が同じ行に2回届いたとき、URL の列を書き換える前に、古い方をゴミ箱に入れる。
   行がずれて別の人の行に書いてしまった場合に別人の画像を消さないよう、古いファイルの名前が
   「新しいファイルの名前から種類の部分（_card_front 等）を取った base」で始まり、同じ種類の名前で終わるときだけ消す。
   開けない・名前が合わない・すでにゴミ箱のときは何もしない（登録は止めない）。完全削除（eraseFile）は使わない。 */
function trashReplacedCard(kind, newUrl, oldValue) {
  try {
    var m = PHOTO_MAP[kind];
    var idRe = /[-\w]{25,}/;
    var oldId = (String(oldValue || '').match(idRe) || [])[0];
    var newId = (String(newUrl || '').match(idRe) || [])[0];
    if (!m || !oldId || !newId || oldId === newId) return;
    var tail = m.suffix.replace(/\.(jpg|png)$/i, '');                 /* 例 _card_front */
    var newName = DriveApp.getFileById(newId).getName().replace(/\.(jpg|png)$/i, '');
    if (tail === '' || newName.length <= tail.length || newName.slice(-tail.length) !== tail) return;
    var base = newName.slice(0, newName.length - tail.length);        /* 例 20261013-120000_Jane */
    if (base.length < 8) return;
    var old = DriveApp.getFileById(oldId);
    if (old.isTrashed()) return;
    var oldName = old.getName().replace(/\.(jpg|png)$/i, '');
    if (oldName.indexOf(base) !== 0 || oldName.slice(-tail.length) !== tail) return;
    old.setTrashed(true);
  } catch (e) { /* 何もしない */ }
}

/* 写真が全部届いたことを知らせるメール。最後の1枚（index === total-1）のリクエストの中で送る。
   index / total を送ってこない古いフォームからは何も送らない（v1.8 のフォームでも動く）。 */
function notifyPhotosComplete(d, sh, H, row, base) {
  var total = Number(d.total || 0);
  if (!total) return;
  if (Number(d.index) !== total - 1) return;
  sendPhotosCompleteMail(sh, H, row, base, Number(d.all || total));   /* all＝stage 済みも含めた全枚数（表示用） */
}

function sendPhotosCompleteMail(sh, H, row, base, total) {
  try {

    /* 同じ登録で2通出さない。base をキーに10分だけ送信済みフラグを置く。 */
    var key = 'pc_' + String(base || row).replace(/[^\w-]/g, '').slice(0, 200);
    var cache = CacheService.getScriptCache();
    if (cache.get(key)) return;
    cache.put(key, '1', 600);

    /* 届いた枚数は Tracker の行を1回読んで数える（空でない写真URL列の数） */
    var width = Math.max(sh.getLastColumn(), 1);
    var vals = sh.getRange(row, 1, 1, width).getValues()[0];
    var arrived = 0;
    for (var k in PHOTO_MAP) {
      var idx = H[PHOTO_MAP[k].col];
      if (idx == null || idx >= width) continue;
      if (String(vals[idx]).trim() !== '') arrived++;
    }
    var name = (H['Full Name'] != null && H['Full Name'] < width) ? String(vals[H['Full Name']]) : '';

    MailApp.sendEmail({
      to: NOTIFY_TO,
      subject: '【写真完了】' + name + ' ' + arrived + '/' + total,
      body: [
        '写真がすべて届きました。（登録の通知メールとは別です）',
        '',
        '名前　　　　: ' + name,
        '届いた枚数　: ' + arrived + ' / ' + total,
        'Tracker 行　: ' + row,
        '',
        '次にやること: 在留カードを確認 → 記録 → deleteCheckedCards で画像を削除'
      ].join('\n')
    });
  } catch (err) {}
}

/* ================= stage（写真を選んだ瞬間に届く一時保存） =================
   op:'stage' は Drive の一時フォルダに「submissionId_kind.拡張子」で置くだけ。シートには書かない・ロックは取らない。
   op:'register' の staged で知らされた kind を、行ができたあとで本番の保存先・本番の名前に移す。
   24時間たった一時ファイルは cleanupStage（1時間ごとのトリガー）が消す。 */
var STAGE_NAME      = 'Rr_一時アップロード';
var STAGE_KINDS     = ['face','body','front','back','extra1','extra2','extra3','shiteisho'];
var STAGE_MAX_FILES = 12;
var STAGE_MAX_BYTES = 60 * 1024 * 1024;
var STAGE_FILE_MAX  = 12 * 1024 * 1024;
var STAGE_TTL_MS    = 23 * 60 * 60 * 1000;   /* 23時間：1時間ごとの掃除でも「24時間以内」に収める */
var STAGE_DIR_MAX_FILES = 300;                   /* 一時フォルダ全体の上限（超えたら 'stage full'） */
var STAGE_DIR_MAX_BYTES = 3 * 1024 * 1024 * 1024;

function cleanSid(v) { return String(v || '').replace(/[^\w-]/g, '').slice(0, 60); }

function validStagedKinds(list) {
  var out = [];
  if (!(list instanceof Array)) return out;
  for (var i = 0; i < list.length; i++) {
    var k = String(list[i]);
    if (STAGE_KINDS.indexOf(k) >= 0 && out.indexOf(k) < 0) out.push(k);
  }
  return out;
}

function stageDir() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('STAGE_DIR');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  var it = DriveApp.getFoldersByName(STAGE_NAME);
  var f = it.hasNext() ? it.next() : DriveApp.createFolder(STAGE_NAME);
  props.setProperty('STAGE_DIR', f.getId());
  return f;
}

/* 一時ファイルを完全に消す。Drive の高度なサービスが有効ならゴミ箱を経由せず削除、無ければゴミ箱へ */
function eraseFile(f) {
  try {
    if (typeof Drive !== 'undefined' && Drive.Files && Drive.Files.remove) { Drive.Files.remove(f.getId()); return; }
  } catch (e) {}
  f.setTrashed(true);
}

function findStageFiles(dir, sid, kind) {
  var out = [], exts = ['jpg', 'png'];
  for (var i = 0; i < exts.length; i++) {
    var it = dir.getFilesByName(sid + '_' + kind + '.' + exts[i]);
    while (it.hasNext()) out.push(it.next());
  }
  return out;
}

function handleStage(d) {
  try {
    var sid = cleanSid(d.submissionId), kind = String(d.kind || '');
    if (!sid) return json({ success:false, error:'no submissionId' });
    if (STAGE_KINDS.indexOf(kind) < 0) return json({ success:false, error:'unknown kind' });
    var du = String(d.dataUrl || '');
    var mm = du.match(/^data:image\/(jpeg|png);base64,/);
    if (!mm) return json({ success:false, error:'jpeg or png only' });
    var bytes = Utilities.base64Decode(du.slice(mm[0].length));
    if (!bytes.length) return json({ success:false, error:'empty image' });
    if (bytes.length > STAGE_FILE_MAX) return json({ success:false, error:'file too large' });

    var dir = stageDir();
    /* 一時フォルダ全体の上限。いっぱいなら断る（フォームは op:'photo' で送り直す） */
    var allFiles = 0, allBytes = 0, itAll = dir.getFiles();
    while (itAll.hasNext()) { allFiles++; allBytes += itAll.next().getSize(); }
    if (allFiles >= STAGE_DIR_MAX_FILES || allBytes >= STAGE_DIR_MAX_BYTES) return json({ success:false, error:'stage full' });

    /* 同じ submissionId の他の kind の数と合計サイズ */
    var files = 0, total = 0, it = dir.searchFiles("title contains '" + sid + "'");
    while (it.hasNext()) {
      var f0 = it.next(), nm = f0.getName();
      if (nm.indexOf(sid + '_') !== 0) continue;
      if (nm.indexOf(sid + '_' + kind + '.') === 0) continue;   /* 同じ kind は置き換えるので数えない */
      files++; total += f0.getSize();
    }
    if (files + 1 > STAGE_MAX_FILES) return json({ success:false, error:'too many files' });
    if (total + bytes.length > STAGE_MAX_BYTES) return json({ success:false, error:'too large in total' });

    /* 選び直し：古い方を消してから保存 */
    var old = findStageFiles(dir, sid, kind);
    for (var i = 0; i < old.length; i++) eraseFile(old[i]);
    var ext = mm[1] === 'png' ? 'png' : 'jpg';
    dir.createFile(Utilities.newBlob(bytes, mm[1] === 'png' ? 'image/png' : 'image/jpeg', sid + '_' + kind + '.' + ext));
    return json({ success:true, kind:kind });
  } catch (err) {
    return json({ success:false, error: String(err && err.message ? err.message : err) });
  }
}

function handleUnstage(d) {
  try {
    var sid = cleanSid(d.submissionId), kind = String(d.kind || '');
    if (!sid || STAGE_KINDS.indexOf(kind) < 0) return json({ success:false, error:'bad request' });
    var old = findStageFiles(stageDir(), sid, kind);
    for (var i = 0; i < old.length; i++) eraseFile(old[i]);
    return json({ success:true, kind:kind });
  } catch (err) {
    return json({ success:false, error: String(err && err.message ? err.message : err) });
  }
}

/* register のあと：staged の kind を本番の保存先に移し（名前は base＋PHOTO_MAP の suffix）、URL を Tracker に書く。
   戻り値 { moved:[kind], missing:[kind] }。missing はクライアントが op:'photo' で送り直す。 */
function processStaged(d, row, base, ctx) {
  var kinds = validStagedKinds(d.staged), res = { moved:[], missing:[] };
  if (!kinds.length) return res;
  var sid = cleanSid(d.submissionId);
  if (!sid) { res.missing = kinds; return res; }

  var cache = CacheService.getScriptCache(), ck = 'stg_' + sid, done = [];
  try { done = JSON.parse(cache.get(ck) || '[]'); } catch (e) { done = []; }   /* 前の呼び出しで移し済みの kind */

  ctx = ctx || openTracker();
  var dir = stageDir();
  for (var i = 0; i < kinds.length; i++) {
    var k = kinds[i], m = PHOTO_MAP[k];
    var found = findStageFiles(dir, sid, k);
    if (!found.length) {
      if (done.indexOf(k) >= 0) res.moved.push(k); else res.missing.push(k);
      continue;
    }
    try {
      var f = found[0];
      var ext = /\.png$/i.test(f.getName()) ? 'png' : 'jpg';
      f.setName(base + m.suffix.replace(/\.jpg$/, '.' + ext));
      f.moveTo(DriveApp.getFolderById(m.dir === 'CARD' ? CARD_DIR : PHOTO_DIR));
      for (var j = 1; j < found.length; j++) eraseFile(found[j]);
      applyPhotoToRow(k, f.getUrl(), ctx.sheet, ctx.headers, row);
      res.moved.push(k);
      if (done.indexOf(k) < 0) done.push(k);
    } catch (err) {
      res.missing.push(k);
    }
  }
  try { cache.put(ck, JSON.stringify(done), 21600); } catch (e2) {}
  return res;
}

/* 24時間を過ぎた一時ファイルを消す（1時間ごとのトリガーから呼ばれる） */
function cleanupStage() {
  var dir = stageDir(), now = new Date().getTime(), it = dir.getFiles(), n = 0;
  while (it.hasNext()) {
    var f = it.next();
    if (now - f.getDateCreated().getTime() > STAGE_TTL_MS) { eraseFile(f); n++; }
  }
  return n;
}

/* 手で1回だけ実行：一時フォルダを作り、cleanupStage を1時間ごとに動かす */
function installStageCleanup() {
  stageDir();
  stopStageCleanup();
  ScriptApp.newTrigger('cleanupStage').timeBased().everyHours(1).create();
}

function stopStageCleanup() {
  var ts = ScriptApp.getProjectTriggers();
  for (var i = 0; i < ts.length; i++) if (ts[i].getHandlerFunction() === 'cleanupStage') ScriptApp.deleteTrigger(ts[i]);
}

/* フォーム診断ログ（名前・住所・電話・画像は受け取らない。決まった項目だけ拾う）
   Tracker とは別タブ。見出しに「Full Name」を入れない（openTracker が見出しで Tracker を探すため）。ロックは取らない。 */
var DIAG_SHEET = 'フォーム診断';
var DIAG_MAX_ROWS = 2000;
function handleLog(d) {
  try {
    var cut = function (v, n) {
      var s = String(v == null ? '' : v).slice(0, n);
      return /^[=+\-@]/.test(s) ? "'" + s : s;   /* 数式として解釈させない */
    };
    var num = function (v) { var n = Number(v); return isNaN(n) ? '' : Math.round(n); };
    var photos = (d.photos instanceof Array ? d.photos : []).slice(0, 12).map(function (p) {
      p = p || {};
      return cut(p.kind, 12) + ' ' + cut(p.type, 24) + ' ' + num(p.origKB) + '→' + num(p.outKB) + 'KB ' + num(p.ms) + 'ms' + (p.raw ? ' 元ファイル' : '');
    }).join(' / ').slice(0, 6000);
    var reqs = (d.requests instanceof Array ? d.requests : []).slice(0, 40).map(function (r) {
      r = r || {};
      return cut(r.kind, 20) + ' ' + num(r.tries) + '回 ' + num(r.ms) + 'ms ' + cut(r.res, 80);
    }).join(' / ').slice(0, 6000);
    var stg = (d.stages instanceof Array ? d.stages : []).slice(0, 40).map(function (r) {
      r = r || {};
      return 'stage:' + cut(r.kind, 12) + ' ' + num(r.ms) + 'ms ' + cut(r.res, 80);
    }).join(' / ');
    if (stg) reqs = (reqs ? reqs + ' / ' : '') + stg;
    reqs = reqs.slice(0, 6000);
    var row = [
      Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss'),
      cut(String(d.submissionId || '').replace(/[^\w-]/g, ''), 60),
      cut(d.lang, 5),
      d.inApp === true ? 'yes' : 'no',
      Math.round(Number(d.totalMs || 0) / 100) / 10,
      photos, reqs, cut(d.userAgent, 300)
    ];
    var ss = SpreadsheetApp.openById(SHEET_ID);
    var sh = ss.getSheetByName(DIAG_SHEET);
    if (!sh) {
      sh = ss.insertSheet(DIAG_SHEET);
      sh.appendRow(['日時', 'submissionId', 'lang', 'アプリ内', '合計秒', '写真の内訳', 'リクエストの内訳', 'UA']);
      sh.setFrozenRows(1);
    }
    sh.appendRow(row);
    var n = sh.getLastRow();
    if (n > DIAG_MAX_ROWS + 1) sh.deleteRows(2, n - DIAG_MAX_ROWS - 1);   /* 古い行から消す */
  } catch (err) {}
  return json({ success:true });
}

/* 全部終わったあとの通知メール */
function handleDone(d) {
  /* 旧バージョンのフォーム用。今のフォームは register の時点で通知するので何もしない */
  return json({ success:true });
}

function doPost(e) {
  /* 写真1枚ずつの通信はロックを取らない（並行して速く終わらせる） */
  try {
    if (e && e.postData && e.postData.contents) {
      var pre = JSON.parse(e.postData.contents);
      if (pre && pre.op === 'photo') return handlePhoto(pre);
      if (pre && pre.op === 'done')  return handleDone(pre);
      if (pre && pre.op === 'log')   return handleLog(pre);
      if (pre && pre.op === 'stage')   return handleStage(pre);
      if (pre && pre.op === 'unstage') return handleUnstage(pre);
    }
  } catch (e0) { /* 続行して従来処理へ */ }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (err) { return json({ success:false, error:'busy, please retry' }); }

  var regResp = null;   /* register の応答。通知メールはロックを外してから送る */
  try {
    if (!e || !e.postData || !e.postData.contents) return json({ success:false, error:'no data' });
    var d = JSON.parse(e.postData.contents);

    var v = validate(d);
    if (v) return json({ success:false, error:v });

    /* 同じ送信が2回届いても1回しか登録しない（通信エラー時の押し直し対策） */
    var cache = CacheService.getScriptCache();
    var sid = String(d.submissionId || '').replace(/[^\w-]/g, '').slice(0, 60);
    if (sid) {
      var seen = cache.get('sub_' + sid);
      if (seen) {
        var prev = null;
        try { prev = JSON.parse(seen); } catch (e1) {}
        if (prev && prev.row) {
          var dup = { success:true, duplicate:true, row:prev.row, base:prev.base };
          try {
            if (d.op === 'register') { var rs0 = processStaged(d, prev.row, prev.base); if (rs0.missing.length) dup.missing = rs0.missing; }
          } catch (e5) {}
          return json(dup);
        }
        /* まだ1回目が処理中（pending） → クライアントに再送させる */
        return json({ success:false, error:'busy, please retry' });
      }
      cache.put('sub_' + sid, 'pending', 21600);   /* 6時間。行ができたら row/base に書き換える */
    }
    if (tooManyRegs()) { if (sid) cache.remove('sub_' + sid); return json({ success:false, error:'busy, please retry later' }); }
    var t0 = new Date().getTime();
    var isJP    = (d.visa === 'Japanese National');
    var isMyNum = isTrue(d.cardMyNumber);
    var sz      = cleanSizes(d);   /* 3サイズ：おかしい値は捨てる（登録は失敗させない） */

    var ctx  = openTracker();
    var sh   = ctx.sheet, H = ctx.headers, hRow = ctx.headerRow;
    var row  = firstEmptyRow(sh, H, hRow);
    var stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd-HHmmss');
    var safe  = baseName(d.fullName);
    var base  = stamp + '_' + safe;

    /* 写真は別リクエストで1枚ずつ受け取る（op:'photo'）。ここでは保存しない */
    var later   = (d.op === 'register');
    var faceUrl  = later ? '' : saveImage(d.photoFace, PHOTO_DIR, base + '_face.jpg');
    var bodyUrl  = later ? '' : saveImage(d.photoBody, PHOTO_DIR, base + '_body.jpg');
    var frontUrl = later ? '' : saveImage(d.cardFront, CARD_DIR,  base + '_card_front.jpg');
    var backUrl  = later ? '' : saveImage(d.cardBack,  CARD_DIR,  base + '_card_back.jpg');
    var pfUrl    = later ? '' : savePortfolio(d.portfolio, base);
    var x1Url    = later ? '' : saveImage(d.photoExtra1, PHOTO_DIR, base + '_extra1.jpg');
    var x2Url    = later ? '' : saveImage(d.photoExtra2, PHOTO_DIR, base + '_extra2.jpg');
    var x3Url    = later ? '' : saveImage(d.photoExtra3, PHOTO_DIR, base + '_extra3.jpg');

    /* セルを1つずつ書くと35回の通信になって遅い。配列に貯めて最後に1回で書く */
    var width = Math.max(sh.getLastColumn(), 1);
    var rowRange = sh.getRange(row, 1, 1, width);
    var rowVals = rowRange.getValues()[0];     /* 既存の中身（チェックボックス等）を壊さない */
    var rowFmt = [];
    for (var ci = 0; ci < width; ci++) rowFmt.push(null);
    var touched = false;
    var put = function (name, val) {
      if (H[name] == null || val === '' || val == null) return;
      var idx = H[name];
      if (idx >= width) return;
      rowVals[idx] = safeCell(name, val);
      if (TEXT_COLS.indexOf(name) >= 0) rowFmt[idx] = '@';
      touched = true;
    };

    put('ID',                 nextId(sh, H, hRow, row));
    put('Date Received',      Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'));
    put('Source',             d.source || 'Website');
    put('Full Name',          d.fullName);
    put('Age',                d.age);
    put('DOB',                d.dob);
    put('Gender',             d.gender);
    put('Nationality',        d.nationality);
    put('Postal Code 〒',     String(d.postalCode || ''));
    put('Full Address 住所',  d.address);
    put('Nearest Station 最寄駅', d.nearestStation);
    put('Walk (min) 徒歩',    d.walkMin);
    put('VISA',               d.visa);
    put('VISA Expiry',        isJP ? '2099-12-31' : d.visaExpiry);
    put('Height (cm)',        d.height);
    put('バスト',              sz.bust);
    put('ウエスト',            sz.waist);
    put('ヒップ',              sz.hip);
    put('Clothing Size',      d.clothingSize);
    put('Shoe Size (cm)',     d.shoeSize);
    put('Hair Color',         d.hairColor);
    put('Eye Color',          d.eyeColor);
    put('Features (タトゥー等)', d.features);
    put('Languages',          d.languages);
    put('Acting Experience',  d.actingExp);
    put('WhatsApp #',         String(d.whatsapp || ''));
    put('Email',              d.email);
    put('Face Photo',         faceUrl ? 'Yes' : 'No');
    put('Body Photo',         bodyUrl ? 'Yes' : 'No');
    put('Photo URL',          faceUrl);
    put('Status',             '新規応募');
    put('Owner',              'Richard');

    put('日本の電話番号',      String(d.jpPhone || ''));
    put('資格外活動許可',      isJP ? 'N/A' : d.permit);
    put('紹介者',             d.referrer);
    put('Face Photo URL',     faceUrl);
    put('Body Photo URL',     bodyUrl);
    put('Card Front URL',     frontUrl);
    put('Card Back URL',      backUrl);
    put('出演実績',            d.expDetail);
    put('所属事務所',          d.agency);
    put('ポートフォリオLink',  d.portfolioUrl);
    put('Portfolio File URL',  pfUrl);
    put('外見',               jpLookName(d.appearance));
    put('追加写真1 URL',       x1Url);
    put('追加写真2 URL',       x2Url);
    put('追加写真3 URL',       x3Url);
    if (isJP) put('在留カード番号下4桁', 'JPN');   /* 列があれば */
    var notes = 'フォーム登録 / 表示言語: ' + (d.lang || '') + ' / 同意: ' + (d.consent ? 'yes' : 'no');
    if (sz.bad.length) notes += ' / 3サイズ入力値エラー（原文: ' + sz.bad.join(', ') + '）';
    if (isMyNum) notes = MYNUM_FLAG + '（本人入力の交付日 ' + (d.cardIssued || '') + '）/ ' + notes;
    var shiNote = shiteiNote(d);
    if (shiNote) notes = shiNote + ' / ' + notes;
    if (isJP)    notes = '日本国籍・パスポートで確認 / ' + notes;
    if (isKids(d)) {
      notes = minorLabel(d) + '（保護者が登録・連絡は保護者だけ）/ ' + notes;
      put('未成年',          minorLabel(d));                                    /* 列は addMinorCols() で作る。無い間は書かずに飛ばす */
      put('保護者',          String(d.guardianName || '').slice(0, 80) + '（' + jpRelation(d.guardianRelation) + '）');
      put('付き添い',        jpAccompany(d.accompany));
      put('親子で出られる',  jpParentAppear(d.parentAppear));
      put('子どもの情報',    kidInfo(d));
    }
    put('規約同意',            termsCell(d));   /* 列は addTermsCol() で作る。無い間は書かずに飛ばす */
    put('コミュニティ希望',     communityCell(d));   /* 列は addCommunityCols() で作る。無い間は書かずに飛ばす */
    put('Notes',              notes);

    if (touched) {
      var rg = rowRange;
      var fmts = rg.getNumberFormats()[0];
      for (var fi = 0; fi < width; fi++) if (rowFmt[fi]) fmts[fi] = rowFmt[fi];
      rg.setNumberFormats([fmts]);
      rg.setValues([rowVals]);
    }
    SpreadsheetApp.flush();
    if (sid) cache.put('sub_' + sid, JSON.stringify({ row:row, base:base }), 21600);

    if (d.op === 'register') {
      regResp = { success:true, row:row, base:base, ms:new Date().getTime() - t0 };
    } else {
      notifyNewRegistration(d, row, faceUrl);
      return json({ success: true, ms: new Date().getTime() - t0 });
    }
  } catch (err) {
    if (sid) cache.remove('sub_' + sid);   /* pending のまま残すと押し直しが永久に弾かれる */
    return json({ success:false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }

  /* ここはロックの外（register のときだけ到達する）。写真を待たずにすぐ通知する */
  try {
    var rs = processStaged(d, regResp.row, regResp.base, ctx);
    if (rs.missing.length) regResp.missing = rs.missing;
    /* stage だけで全部揃った（op:'photo' が1枚も来ない）ときは、ここで「写真完了」メールを1通 */
    if (rs.moved.length && !rs.missing.length && !Number(d.photoCount || 0)) {
      sendPhotosCompleteMail(ctx.sheet, ctx.headers, regResp.row, regResp.base, rs.moved.length);
    }
  } catch (e6) {
    /* 移せなかった分は、クライアントが op:'photo' で送り直す */
    regResp.missing = validStagedKinds(d.staged);
  }
  try { notifyNewRegistration(d, regResp.row, ''); } catch (e4) {}
  return json(regResp);
}

/* ================= 検証（クライアントを信用しない） ================= */

function validate(d) {
  var isJP = (d.visa === 'Japanese National');   /* 日本国籍：在留カードなし。期限・許可は見ない */
  var need = ['fullName','dob','gender','nationality','postalCode','address',
              'nearestStation','visa','whatsapp','jpPhone'];
  if (!isJP) need.push('visaExpiry', 'permit');
  for (var i = 0; i < need.length; i++) {
    if (!d[need[i]] || String(d[need[i]]).trim() === '') return 'missing field: ' + need[i];
  }
  if (!d.consent) return 'consent required';

  var kids = isKids(d);
  if (kids) {
    var gneed = ['guardianName','guardianRelation','guardianSign','accompany','parentAppear','height','clothingSize','schoolGrade','weekday'];
    for (var gi = 0; gi < gneed.length; gi++) {
      if (!d[gneed[gi]] || String(d[gneed[gi]]).trim() === '') return 'missing field: ' + gneed[gi];
    }
  }

  var age = ageFrom(d.dob);
  if (age === null) return 'invalid date of birth';
  if (kids) {
    if (age < 0 || age >= 18) return 'the children form is for under 18 only';
    if (beforeJHSGrad(d.dob) && d.accompany === 'None') return 'a child before junior high graduation must be accompanied';
  } else if (age < 18) return 'applicants must be 18 or over';

  for (var b = 0; b < BANNED_VISA.length; b++) {
    if (String(d.visa).indexOf(BANNED_VISA[b]) >= 0) return 'this visa status cannot be registered';
  }

  if (!isJP) {
    var exp = new Date(d.visaExpiry);
    if (isNaN(exp.getTime())) return 'invalid residence card expiry date';
    var today = new Date(); today.setHours(0,0,0,0);
    if (exp < today) return 'residence card has expired';

    if ((d.visa === 'Student' || d.visa === 'Dependent') && d.permit !== 'Yes') {
      return 'student and dependent visas require permission to engage in other activity';
    }
  }
  var isMyNum = isTrue(d.cardMyNumber);
  /* 特定在留カード（裏なし）は 2025/6/14 以降の交付だけ。交付日が無い・それより前＝ふつうのカードの誤選択（12/19 Nilupul） */
  if (isMyNum && !isJP) {
    var iss = String(d.cardIssued || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iss)) return 'missing card issue date (uncheck 特定在留カード and upload the back)';
    if (iss < MYNUM_START) return 'card issued before 2025-06-14 is not a 特定在留カード: uncheck it and upload the back';
  }

  /* 写真は別リクエストで1枚ずつ送るので、op:'register' のときは枚数だけ確かめる */
  if (d.op === 'register') {
    /* photoCount＝これから op:'photo' で送る枚数。stage 済み（staged）と足して数える。
       通常は face・body・front・back の4枚。日本国籍（パスポート）・特定在留カード（表のみ）は3枚 */
    /* 子ども用で日本国籍：パスポートは任意＝顔・全身の2枚でよい */
    var minImgs = (kids && isJP) ? 2 : ((isJP || isMyNum) ? 3 : 4);
    if (Number(d.photoCount || 0) + validStagedKinds(d.staged).length < minImgs) return 'missing images';
  } else {
    var imgs = (kids && isJP) ? ['photoFace','photoBody'] : (isJP || isMyNum) ? ['cardFront','photoFace','photoBody'] : ['cardFront','cardBack','photoFace','photoBody'];
    for (var k = 0; k < imgs.length; k++) {
      var o = d[imgs[k]];
      if (!o || !o.dataUrl || String(o.dataUrl).indexOf('data:image') !== 0) return 'missing image: ' + imgs[k];
    }
  }
  var opt = ['photoExtra1','photoExtra2','photoExtra3'];   /* 任意。送られてきた時だけ形式を見る */
  for (var k2 = 0; k2 < opt.length; k2++) {
    var o2 = d[opt[k2]];
    if (o2 && (!o2.dataUrl || String(o2.dataUrl).indexOf('data:image') !== 0)) return 'invalid image: ' + opt[k2];
  }
  return null;
}

/* 3サイズ（cm）。数字に直せて範囲内のときだけ数値にする。それ以外は捨てて bad に原文を残す */
var SIZE_RANGE = { bust:[60,160], waist:[45,150], hip:[60,170] };
function cleanSizes(d) {
  var out = { bust:'', waist:'', hip:'', bad:[] };
  for (var k in SIZE_RANGE) {
    var raw = d[k];
    if (raw == null || String(raw).trim() === '') continue;
    var s = String(raw);
    if (s.normalize) s = s.normalize('NFKC');
    s = s.replace(/cm/ig, '').replace(/\s+/g, '');
    var n = /^\d+(\.\d+)?$/.test(s) ? parseFloat(s) : NaN;
    if (isNaN(n) || n < SIZE_RANGE[k][0] || n > SIZE_RANGE[k][1] || Math.round(n * 2) !== n * 2) {
      out.bad.push(k + '=' + String(raw).slice(0, 20));
    } else {
      out[k] = n;
    }
  }
  return out;
}

/* 特定在留カードの誤選択を見つけるための目印（Notes の先頭と通知メール）。2025/6/14 より前に交付されたカードは特定在留カードではない */
var MYNUM_START = '2025-06-14';   /* 特定在留カードの交付開始日 */
var MYNUM_FLAG = '⚠️特定在留カード（表のみ）＝交付日を確認・2025/6/14 より前なら誤選択 → 裏面を依頼';

/* ワーホリ・特定活動の指定書。'has'（staged か photoKinds に shiteisho がある）／'none'（photoKinds があり shiteisho が無い）／
   'unknown'（photoKinds が無い＝古いフォーム。なしとは言えない） */
function shiteishoState(d) {
  if (validStagedKinds(d.staged).indexOf('shiteisho') >= 0) return 'has';
  if (d.photoKinds instanceof Array) return d.photoKinds.indexOf('shiteisho') >= 0 ? 'has' : 'none';
  return 'unknown';
}

/* Notes の先頭に足す文（ワーホリ・特定活動のときだけ） */
function shiteiNote(d) {
  var s;
  if (d.visa === 'Working Holiday') s = '特定活動（ワーホリ）・指定書（要確認）';
  else if (d.visa === 'Designated Activities') s = '特定活動（ワーホリ以外）・指定書（要確認）・原則不可';
  else return '';
  if (shiteishoState(d) === 'none') s += '・指定書なし';
  return s;
}

/* 通知メールの1行（ワーホリ・特定活動のときだけ。そうでなければ null） */
function shiteiMailLine(d) {
  if (d.visa !== 'Working Holiday' && d.visa !== 'Designated Activities') return null;
  var st = shiteishoState(d);
  if (st === 'has') return '指定書　　: 添付あり（要確認）';
  if (st === 'none') return '指定書　　: なし（本人に依頼）';
  return '指定書　　: 要確認（旧フォームのため有無が分からない）';
}

/* 登録規約の同意（v1.19・2026-12）。版は rr-docs 20/20-8。フォームが termsVersion を送る。
   古い画面（キャッシュ）からの登録は termsVersion が無い＝同意は今までの文（現場ルールまで）だけ。登録は止めない */
function termsCell(d) {
  var v = String(d.termsVersion || '').trim();
  var now = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm');
  if (v && isKids(d)) return v + '｜フォーム ' + now + '｜親権者の署名（入力）: ' + String(d.guardianSign || '').slice(0, 80);
  if (v) return v + '｜フォーム ' + now;
  return '旧フォーム（現場ルールのみ）｜' + now;
}
function termsMailText(d) {
  var v = String(d.termsVersion || '').trim();
  return v ? v + ' に同意' : '旧フォームのため規約の同意なし（参加が決まった時に知らせる）';
}

/* WhatsApp コミュニティの希望（v1.24・2026-12）。大人のフォームだけが community を送る。
   古い画面（キャッシュ）・子ども用は空欄のまま＝登録完了の文は今までどおり。登録は止めない */
function communityCell(d) {
  if (isKids(d)) return '';
  return d.community === 'Yes' ? 'はい' : d.community === 'No' ? 'いいえ' : '';
}

/* 手で1回だけ実行：Tracker に「コミュニティ希望」「コミュニティ追加日」の2列が無ければ、いちばん右に足す。何度実行しても同じ */
function addCommunityCols() {
  var ctx = openTracker(), sh = ctx.sheet, H = ctx.headers, hRow = ctx.headerRow, made = [];
  ['コミュニティ希望','コミュニティ追加日'].forEach(function (name) {
    if (H[name] != null) return;
    var col = sh.getLastColumn() + 1;
    if (col > sh.getMaxColumns()) sh.insertColumnAfter(sh.getMaxColumns());
    sh.getRange(hRow, col).setValue(name).setFontWeight('bold');
    H[name] = col - 1;
    made.push(name + '＝列 ' + col);
  });
  return made.length ? '作りました：' + made.join('／') : '2列とも既にあります';
}

/* 手で1回だけ実行：Tracker に「規約同意」列が無ければ、いちばん右の列のさらに右に1列足す
   （途中に差し込むと、列の位置で読むほかのスクリプト＝AR=Notes・BA=指定書 URL などがずれるため）。何度実行しても同じ */
function addTermsCol() {
  var ctx = openTracker(), sh = ctx.sheet, H = ctx.headers, hRow = ctx.headerRow;
  if (H['規約同意'] != null) return '既にあります（列 ' + (H['規約同意'] + 1) + '）';
  var col = sh.getLastColumn() + 1;              /* 1始まりの列番号 */
  if (col > sh.getMaxColumns()) sh.insertColumnAfter(sh.getMaxColumns());
  sh.getRange(hRow, col).setValue('規約同意').setFontWeight('bold');
  return '「規約同意」を列 ' + col + ' に作りました';
}

/* 手で1回だけ実行：Tracker に「指定書 URL」列が無ければ、「Card Back URL」のすぐ右に1列差し込む。何度実行しても同じ */
function addShiteishoCol() {
  var ctx = openTracker(), sh = ctx.sheet, H = ctx.headers, hRow = ctx.headerRow;
  if (H['指定書 URL'] != null) return '既にあります（列 ' + (H['指定書 URL'] + 1) + '）';
  if (H['Card Back URL'] == null) throw new Error('Card Back URL の列が見つかりません');
  var after = H['Card Back URL'] + 1;            /* 1始まりの列番号 */
  sh.insertColumnAfter(after);
  sh.getRange(hRow, after + 1).setValue('指定書 URL').setFontWeight('bold');
  return '「指定書 URL」を列 ' + (after + 1) + ' に作りました';
}

/* ================= 子ども用（18歳未満・v1.20） 決まりの正＝rr-docs 20/20-10 ================= */
function isKids(d) { return d && d.form === 'kids'; }

/* 中学校を卒業する前か（満15歳になった日以後の最初の3月31日まで）。労基法56条 */
function beforeJHSGrad(s) {
  var b = new Date(s);
  if (isNaN(b.getTime())) return false;
  var y15 = new Date(b.getFullYear() + 15, b.getMonth(), b.getDate());
  var gy = (y15.getMonth() < 3 || (y15.getMonth() === 3 && y15.getDate() === 1)) ? y15.getFullYear() : y15.getFullYear() + 1;
  return new Date() <= new Date(gy, 2, 31, 23, 59, 59);
}
/* Tracker・Notes・メールに書く目印。中学卒業前＝労基署の許可・夜8時／16〜17歳＝夜10時 */
function minorLabel(d) {
  return beforeJHSGrad(d.dob) ? '👶未成年・中学卒業前（許可要・夜8時まで）' : '👶未成年・16〜17歳（夜10時まで）';
}
function jpRelation(v) { return ({ 'Mother':'母', 'Father':'父', 'Legal guardian':'その他の法定代理人' })[v] || String(v || ''); }
function jpAccompany(v) { return ({ 'Parent':'保護者', 'Other adult':'保護者が決めた大人', 'None':'なし（16〜17歳）' })[v] || String(v || ''); }
/* 「学年：小学1〜3年｜体重 22kg｜平日：はい｜きょうだい：◯◯」（身長・服サイズは今の列に書く。子どもは伸びる＝案件の前に聞き直す） */
function kidInfo(d) {
  var g = ({ 'Preschool':'未就学', 'Elementary 1-3':'小学1〜3年', 'Elementary 4-6':'小学4〜6年', 'Junior high':'中学生', 'High school / other':'高校生・その他' })[d.schoolGrade] || String(d.schoolGrade || '');
  var w = ({ 'Yes':'はい', 'Holidays only':'土日・休みだけ' })[d.weekday] || String(d.weekday || '');
  var out = ['学年：' + g];
  if (d.weight) out.push('体重 ' + String(d.weight).slice(0, 6) + 'kg');
  out.push('平日：' + w);
  if (d.siblings) out.push('きょうだい：' + String(d.siblings).slice(0, 80));
  out.push('サイズの記入日 ' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'));
  return out.join('｜');
}
function jpParentAppear(v) { return ({ 'Yes':'はい', 'Maybe':'案件による', 'No':'いいえ' })[v] || String(v || ''); }

/* 手で1回だけ実行：Tracker に子ども用の5列が無ければ、いちばん右に足す（途中に差し込むと列の位置で読む物がずれる）。何度実行しても同じ */
function addMinorCols() {
  var ctx = openTracker(), sh = ctx.sheet, H = ctx.headers, hRow = ctx.headerRow, made = [];
  ['未成年','保護者','付き添い','親子で出られる','子どもの情報'].forEach(function (name) {
    if (H[name] != null) return;
    var col = sh.getLastColumn() + 1;
    if (col > sh.getMaxColumns()) sh.insertColumnAfter(sh.getMaxColumns());
    sh.getRange(hRow, col).setValue(name).setFontWeight('bold');
    H[name] = col - 1;
    made.push(name + '＝列 ' + col);
  });
  return made.length ? '作りました：' + made.join('／') : '5列とも既にあります';
}

function isTrue(v) { return v === true || v === 'true' || v === 'on'; }

function ageFrom(s) {
  var d = new Date(s);
  if (isNaN(d.getTime())) return null;
  var n = new Date(), a = n.getFullYear() - d.getFullYear(), m = n.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && n.getDate() < d.getDate())) a--;
  return a;
}

/* ================= シート操作 ================= */

function openTracker() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var hit = ss.createTextFinder('Full Name').matchEntireCell(true).findNext();
  if (!hit) throw new Error('Tracker tab not found (no "Full Name" header)');
  var sh = hit.getSheet(), hRow = hit.getRow();
  var vals = sh.getRange(hRow, 1, 1, sh.getMaxColumns()).getValues()[0];
  var H = {};
  for (var i = 0; i < vals.length; i++) {
    var k = String(vals[i]).trim();
    if (k && H[k] == null) H[k] = i;
  }
  return { sheet: sh, headers: H, headerRow: hRow };
}

function firstEmptyRow(sh, H, hRow) {
  var col = (H['Full Name'] || 0) + 1;
  var last = Math.max(sh.getLastRow(), hRow);
  var vals = sh.getRange(hRow + 1, col, Math.max(1, last - hRow), 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === '') return hRow + 1 + i;
  }
  return last + 1;
}

function nextId(sh, H, hRow, row) {
  if (H['ID'] == null) return '';
  var last = sh.getLastRow();
  var max = 0;
  if (last > hRow) {
    var vals = sh.getRange(hRow + 1, H['ID'] + 1, last - hRow, 1).getValues();
    for (var i = 0; i < vals.length; i++) {
      var n = parseInt(String(vals[i][0]).replace(/\D/g, ''), 10);
      if (!isNaN(n) && n > max) max = n;
    }
  }
  var next = String(max + 1);
  while (next.length < 3) next = '0' + next;
  return next;
}

/* ================= 画像保存 ================= */

/* ポートフォリオ（PDF可・任意）。壊れていても登録全体を失敗させない */
function savePortfolio(o, base) {
  if (!o || !o.dataUrl) return '';
  try {
    var head = String(o.dataUrl).split(',')[0] || '';
    var body = String(o.dataUrl).split(',')[1] || '';
    if (!body) return '';
    if (body.length * 0.75 > PF_MAX_BYTES) return 'サイズ超過のため保存せず';
    var isPdf = /pdf/i.test(head);
    var ext = isPdf ? '.pdf' : '.jpg';
    return saveImage(o, PHOTO_DIR, base + '_portfolio' + ext);
  } catch (e) {
    return '保存エラー: ' + (e && e.message ? e.message : e);
  }
}

function saveImage(o, folderId, filename) {
  if (!o || !o.dataUrl) return '';
  var parts = String(o.dataUrl).split(',');
  if (parts.length < 2) return '';
  var type = (parts[0].match(/data:([^;]+);/) || [])[1] || 'image/jpeg';
  var isPf = /_portfolio\.pdf$/.test(filename);
  if (!(isPf && type === 'application/pdf') && !/^image\/(jpeg|png|webp|heic|heif|gif)$/i.test(type)) return '';   /* 画像と PDF だけ */
  if (parts[1].length * 0.75 > IMG_MAX_BYTES) return '';
  if (type === 'image/png') filename = String(filename).replace(/\.jpg$/i, '.png');   /* 中身が PNG なら拡張子も PNG */
  var blob = Utilities.newBlob(Utilities.base64Decode(parts[1]), type, filename);
  return DriveApp.getFolderById(folderId).createFile(blob).getUrl();
}

/* ================= セットアップ（1回だけ手で実行） ================= */

function setupColumns() {
  var ctx = openTracker(), sh = ctx.sheet, H = ctx.headers, hRow = ctx.headerRow;
  var lastCol = sh.getLastColumn();
  var added = [];
  for (var i = 0; i < EXTRA_COLS.length; i++) {
    var name = EXTRA_COLS[i];
    if (H[name] != null) continue;
    lastCol++;
    if (lastCol > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), 1);
    sh.getRange(hRow, lastCol).setValue(name).setFontWeight('bold');
    H[name] = lastCol - 1;
    added.push(name);
  }
  var msg = added.length ? '追加した列: ' + added.join(', ') : '追加は不要（全部そろっている）';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return msg;
}

/* ================= Tracker の整備（エディタで guardTracker を1回実行） ================= */

/* 1) ID重複の条件付き書式  2) Source の入力規則に WhatsApp Community  3) ID重複・空IDの一覧
   4) Source の集計  5) O:AR を列グループにする＋Dashboard の列参照の一覧
   ログは最後にまとめて return する（実行ログにそのまま出る）。
   シートの書式や規則を変えるので、登録処理（doPost）と同じロックを取ってから実行する。 */
function guardTracker() {
  var out = [];
  var log = function (m) { out.push(m); Logger.log(m); };
  var colLetter = function (c) {
    var t = '';
    while (c > 0) { var m = (c - 1) % 26; t = String.fromCharCode(65 + m) + t; c = (c - m - 1) / 26; }
    return t;
  };

  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return 'NG: 登録処理中のためロックが取れない。少し待って再実行'; }

  try {
    var ss = SpreadsheetApp.openById(SHEET_ID);
    var ctx = openTracker(), sh = ctx.sheet, hRow = ctx.headerRow;
    var readHeaders = function () {
      var v = sh.getRange(hRow, 1, 1, sh.getLastColumn()).getValues()[0], h = {};
      for (var i = 0; i < v.length; i++) { var k = String(v[i]).trim(); if (k && h[k] == null) h[k] = i; }
      return { list: v, map: h };
    };
    var headerLine = function () {
      return readHeaders().list.map(function (v, i) { return colLetter(i + 1) + ':' + v; }).join(' | ');
    };
    log('Tracker シート: ' + sh.getName() + '（ヘッダー ' + hRow + '行目）');

    /* ---- 5) O:AR を列グループにする（列は動かさない・結合セルは触らない） ---- */
    var sec5 = ['【5】列グループ O:AR'];
    try {
      var hl = readHeaders().list;
      var hN = String(hl[13] || '').trim(), hO = String(hl[14] || '').trim(), hAR = String(hl[43] || '').trim();
      /* 列の並びが変わっていたら違う列をまとめてしまうので、N=VISA Expiry・AR=Notes のときだけ作る */
      if (hN !== 'VISA Expiry' || hAR !== 'Notes') {
        sec5.push('  列の並びが想定と違うので作らない（N: ' + hN + ' / AR: ' + hAR + '）');
      } else {
        var grouped = [];
        for (var gc = 15; gc <= 44; gc++) if (sh.getColumnGroupDepth(gc) > 0) grouped.push(colLetter(gc));
        if (grouped.length) {
          sec5.push('  すでにグループがあるので作らない: ' + grouped[0] + '〜' + grouped[grouped.length - 1] + '（' + grouped.length + '列）');
        } else {
          sh.getRange('O:AR').shiftColumnGroupDepth(1);
          SpreadsheetApp.flush();
          sec5.push('  作成: O（' + hO + '）〜 AR（' + hAR + '）。列の上の［−］で折りたたみ');
        }
      }
    } catch (e5) {
      sec5.push('  列グループでエラー: ' + (e5 && e5.message ? e5.message : e5));
    }

    var H = readHeaders().map;
    var last = sh.getLastRow();
    var nData = Math.max(last - hRow, 0);
    var colVals = function (name) {
      if (H[name] == null || nData === 0) return [];
      return sh.getRange(hRow + 1, H[name] + 1, nData, 1).getValues().map(function (r) { return r[0]; });
    };
    var names = colVals('Full Name');

    /* ---- 1) ID重複の条件付き書式 ---- */
    log('【1】ID重複の条件付き書式');
    if (H['ID'] == null) {
      log('  ID 列が無い');
    } else {
      var L1 = colLetter(H['ID'] + 1), first = hRow + 1;
      var oldFormula = '=COUNTIF($' + L1 + '$' + first + ':$' + L1 + ',$' + L1 + first + ')>1';   /* v1.10 で作った式（空セルも赤くなる） */
      var formula = '=AND($' + L1 + first + '<>"",COUNTIF($' + L1 + '$' + first + ':$' + L1 + ',$' + L1 + first + ')>1)';
      var rules = sh.getConditionalFormatRules();
      var fOf = function (r) { var b = r.getBooleanCondition(); return b ? String(b.getCriteriaValues()[0] || '') : ''; };
      var oldIdx = -1;
      for (var ri = 0; ri < rules.length; ri++) if (fOf(rules[ri]) === oldFormula) { oldIdx = ri; break; }
      var exists = rules.some(function (r) {
        var f0 = fOf(r);
        return f0.indexOf('COUNTIF(') >= 0 && f0.indexOf('$' + L1) >= 0;
      });
      if (oldIdx >= 0) {
        /* 前回作った式だけは、同じ位置・範囲・色のまま空セル除外の式に差し替える */
        rules[oldIdx] = rules[oldIdx].copy().whenFormulaSatisfied(formula).build();
        sh.setConditionalFormatRules(rules);
        log('  前回の式を空セル除外に差し替え: ' + formula);
      } else if (exists) {
        log('  既にある（追加しない）: COUNTIF と $' + L1 + ' を含むルールあり');
      } else {
        var rng = sh.getRange(first, H['ID'] + 1, sh.getMaxRows() - hRow, 1);
        rules.unshift(SpreadsheetApp.newConditionalFormatRule()
          .whenFormulaSatisfied(formula).setBackground('#F4B6B6').setRanges([rng]).build());
        sh.setConditionalFormatRules(rules);
        log('  先頭に追加: ' + rng.getA1Notation() + '  ' + formula + '  背景 #F4B6B6');
      }
    }

    /* ---- 2) Source の入力規則 ---- */
    log('【2】Source の入力規則');
    var ADD = 'WhatsApp Community';
    if (H['Source'] == null) {
      log('  Source 列が無い');
    } else {
      var srcRange = sh.getRange(hRow + 1, H['Source'] + 1, sh.getMaxRows() - hRow, 1);
      var dv = sh.getRange(hRow + 1, H['Source'] + 1).getDataValidation();
      var T = SpreadsheetApp.DataValidationCriteria;
      if (!dv) {
        log('  入力規則が無い（何もしない）');
      } else if (dv.getCriteriaType() === T.VALUE_IN_LIST) {
        var args = dv.getCriteriaValues(), list = args[0].slice();
        log('  種類: リスト（値）  現在: ' + list.join(' / '));
        if (list.indexOf(ADD) >= 0) {
          log('  ' + ADD + ' は既にある');
        } else {
          list.push(ADD);
          srcRange.setDataValidation(dv.copy().requireValueInList(list, args[1]).build());
          log('  追加した → ' + list.join(' / '));
        }
      } else if (dv.getCriteriaType() === T.VALUE_IN_RANGE) {
        var args2 = dv.getCriteriaValues(), ref = args2[0], rs = ref.getSheet();
        var refVals = ref.getValues().map(function (r) { return String(r[0]).trim(); });
        log('  種類: リスト（範囲） ' + rs.getName() + '!' + ref.getA1Notation() + '  現在: ' +
            refVals.filter(function (v) { return v; }).join(' / '));
        if (refVals.indexOf(ADD) >= 0) {
          log('  ' + ADD + ' は既にある');
        } else {
          var lastFilled = -1;
          for (var q = 0; q < refVals.length; q++) if (refVals[q]) lastFilled = q;
          if (lastFilled + 1 < refVals.length) {
            ref.getCell(lastFilled + 2, 1).setValue(ADD);
            log('  範囲の末尾に追記: ' + rs.getName() + '!' + ref.getCell(lastFilled + 2, 1).getA1Notation());
          } else {
            /* 範囲のすぐ下が空とは限らない。同じ列の次の空セルに書き、範囲をそこまで広げる */
            var eCol = ref.getColumn(), eStart = ref.getLastRow() + 1;
            var eEnd = Math.max(rs.getLastRow(), eStart);
            var eVals = rs.getRange(eStart, eCol, eEnd - eStart + 1, 1).getValues();
            var eAt = -1, eBetween = [];
            for (var ei = 0; ei < eVals.length; ei++) {
              var ev = String(eVals[ei][0]).trim();
              if (!ev) { eAt = eStart + ei; break; }
              eBetween.push(ev);
            }
            if (eAt < 0) eAt = eEnd + 1;
            rs.getRange(eAt, eCol).setValue(ADD);
            var grown = rs.getRange(ref.getRow(), eCol, eAt - ref.getRow() + 1, 1);
            srcRange.setDataValidation(dv.copy().requireValueInRange(grown, args2[1]).build());
            log('  範囲が満杯だったので ' + rs.getName() + '!' + rs.getRange(eAt, eCol).getA1Notation() +
                ' に追記し、規則を ' + rs.getName() + '!' + grown.getA1Notation() + ' に広げた');
            if (eBetween.length) log('  ※間にある既存の値も候補に入る: ' + eBetween.join(' / '));
          }
        }
      } else {
        log('  リスト以外の規則なので触らない（種類: ' + dv.getCriteriaType() + '）');
      }
    }

    /* ---- 3) ID重複・空ID ---- */
    log('【3】ID重複・空ID');
    var ids = colVals('ID'), seen = {}, emptyRows = [];
    for (var r = 0; r < ids.length; r++) {
      if (!String(names[r] || '').trim()) continue;           /* 氏名の無い空行は数えない */
      var raw = String(ids[r]).trim();
      if (!raw) { emptyRows.push(hRow + 1 + r); continue; }
      var num = parseInt(raw.replace(/\D/g, ''), 10);
      var key = isNaN(num) ? raw : String(num);
      (seen[key] = seen[key] || []).push(hRow + 1 + r);
    }
    var dups = Object.keys(seen).filter(function (k) { return seen[k].length > 1; });
    if (dups.length) dups.forEach(function (k) { log('  重複 ID ' + k + ' → 行 ' + seen[k].join(', ')); });
    else log('  重複なし');
    log('  空ID（氏名あり）: ' + emptyRows.length + '件' + (emptyRows.length ? ' → 行 ' + emptyRows.join(', ') : ''));

    /* ---- 4) Source 集計 ---- */
    log('【4】Source 集計');
    var src = colVals('Source'), cnt = {};
    for (var s2 = 0; s2 < src.length; s2++) {
      if (!String(names[s2] || '').trim()) continue;
      var sv = String(src[s2]).trim() || '（空）';
      cnt[sv] = (cnt[sv] || 0) + 1;
    }
    Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a]; })
      .forEach(function (k) { log('  ' + k + ' ' + cnt[k]); });

    /* ---- 5) 列グループの結果と Dashboard の列参照 ---- */
    sec5.forEach(log);
    var dash = ss.getSheetByName('Dashboard');
    if (!dash) {
      log('  Dashboard シートが無い');
    } else {
      var tn = sh.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var re = new RegExp("(?:'" + tn + "'|" + tn + ")!\\$?[A-Z]{1,3}\\$?\\d*(?::\\$?[A-Z]{1,3}\\$?\\d*)?", 'g');
      var fr = dash.getDataRange(), fs = fr.getFormulas(), hits = 0;
      for (var y = 0; y < fs.length; y++) for (var x = 0; x < fs[y].length; x++) {
        var f = fs[y][x];
        if (!f) continue;
        var m = f.match(re);
        if (!m) continue;
        hits++;
        log('  Dashboard!' + colLetter(fr.getColumn() + x) + (fr.getRow() + y) + '  参照: ' + m.join(', ') +
            (/QUERY\s*\(/i.test(f) ? '  ※QUERY 内の列文字は自動で追従しない' : '') +
            '  式: ' + (f.length > 160 ? f.slice(0, 160) + '…' : f));
      }
      log('  Dashboard の Tracker 列参照: ' + hits + '件（直していない）');
    }
  } catch (err) {
    log('NG: ' + (err && err.message ? err.message : err));
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
  return out.join('\n');
}

/* ================= 確認済みカード画像の削除 ================= */

function deleteCheckedCards() {
  var ctx = openTracker(), sh = ctx.sheet, H = ctx.headers, hRow = ctx.headerRow;
  if (H['カード確認日'] == null) { Logger.log('先に setupColumns を実行'); return; }

  var last = sh.getLastRow();
  if (last <= hRow) { Logger.log('データなし'); return; }

  var n = last - hRow, done = 0, log = [];
  var checked = sh.getRange(hRow + 1, H['カード確認日'] + 1, n, 1).getValues();

  ['Card Front URL','Card Back URL'].forEach(function (colName) {
    if (H[colName] == null) return;
    var rng  = sh.getRange(hRow + 1, H[colName] + 1, n, 1);
    var urls = rng.getValues();
    for (var i = 0; i < n; i++) {
      var u = String(urls[i][0]);
      if (!checked[i][0] || u.indexOf('drive.google.com') < 0) continue;
      var id = (u.match(/[-\w]{25,}/) || [])[0];
      if (!id) continue;
      try {
        DriveApp.getFileById(id).setTrashed(true);
        urls[i][0] = '削除済み ' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
        done++;
      } catch (e) {
        log.push((hRow + 1 + i) + '行目 ' + colName + ': ' + e.message);
      }
    }
    rng.setValues(urls);
  });

  var msg = 'ゴミ箱に移した画像: ' + done + '件' + (log.length ? '\n' + log.join('\n') : '');
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return msg;
}

/* ================= 共通 ================= */

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o))
    .setMimeType(ContentService.MimeType.JSON);
} var NOTIFY_TO = 'rcomp.productions@gmail.com';

/* 外見（英語の選択値）→ Tracker の日本語表記。未選択は空のまま */
function jpLookName(v) {
  var m = {
    'African': 'アフリカ系', 'European': 'ヨーロッパ系', 'Latin American': 'ラテン系',
    'Middle Eastern': '中東系', 'South Asian': '南アジア系', 'East Asian': '東アジア系',
    'Southeast Asian': '東南アジア系', 'Mixed': 'ミックス'
  };
  var k = String(v || '').trim();
  return m[k] || '';
}

/* WhatsApp の国番号と番号の形が合わない時の注意（12/20・例 +380 のあとに日本の 80… が続く）。
   フォーム側で一度 +81 に直して止めるが、本人がそのまま送り直した時・古い画面から来た時にメールで気づけるように。
   値は書き換えない（本当に海外の番号の人がいるため）。 */
function waCcWarn(d) {
  var w = String(d.whatsapp || '').replace(/\D/g, ''), j = String(d.jpPhone || '').replace(/\D/g, '');
  var jn = /^0[1-9]\d{8,9}$/.test(j) ? j.slice(1) : '';
  var bad = /^0[789]0\d{8}$/.test(w) || /^810[789]0\d{8}$/.test(w) ||
            (jn && w !== '81' + jn && w.length > jn.length && w.length <= jn.length + 3 && w.slice(-jn.length) === jn);
  return bad ? '⚠ WhatsApp　: 国番号と番号の形が合わない（日本の番号なら +81' + (jn || w.replace(/^(81)?0/, '')) + '）→ Tracker の WhatsApp # を確かめる' : null;
}

function notifyNewRegistration(d, row, faceUrl) {
  try {
    var subject = (isKids(d) ? '【新規登録・子ども】' : '【新規登録】') + (d.fullName || '') + '（' + (d.nationality || '') + '／' + (d.visa || '') + '）';
    var lines = [
      '登録フォームから新しい登録がありました。',
      '',
      '名前　　　　: ' + (d.fullName || ''),
      '国籍　　　　: ' + (d.nationality || ''),
      '年齢／性別　: ' + (d.age || '') + ' / ' + (d.gender || ''),
      '在留資格　　: ' + (d.visa === 'Japanese National'
                          ? '日本国籍（パスポート）'
                          : (d.visa || '') + '（期限 ' + (d.visaExpiry || '') + '／資格外活動許可 ' + (d.permit || '') + '）'),
      shiteiMailLine(d),
      '規約　　　　: ' + termsMailText(d),
      isKids(d) ? null : 'コミュニティ: ' + (communityCell(d) || '（答えなし・古い画面）'),
      isKids(d) ? '未成年　　　: ' + minorLabel(d) : null,
      isKids(d) ? '保護者　　　: ' + (d.guardianName || '') + '（' + jpRelation(d.guardianRelation) + '）／署名入力: ' + (d.guardianSign || '') : null,
      isKids(d) ? '付き添い　　: ' + jpAccompany(d.accompany) + '／親子で出られる: ' + jpParentAppear(d.parentAppear) : null,
      isKids(d) ? '子ども　　　: 身長 ' + (d.height || '') + 'cm／服 ' + (d.clothingSize || '') + '／' + kidInfo(d) : null,
      isTrue(d.cardMyNumber) ? '在留カード　: ' + MYNUM_FLAG + '（本人入力の交付日 ' + (d.cardIssued || '') + '）' : null,
      '3サイズ　　: ' + sizesLine(d),
      '最寄駅　　　: ' + (d.nearestStation || ''),
      '外見　　　　: ' + (jpLookName(d.appearance) || '（未選択）'),
      'WhatsApp　　: ' + (d.whatsapp || ''),
      waCcWarn(d),
      '日本の電話　: ' + (d.jpPhone || ''),
      '言語　　　　: ' + (d.languages || ''),
      '経験　　　　: ' + (d.actingExp || '') + (d.expDetail ? ' / ' + d.expDetail : ''),
      '紹介者　　　: ' + (d.referrer || ''),
      '',
      '顔写真　　　: ' + (faceUrl || ''),
      'Tracker 行　: ' + row,
      '',
      '次にやること: 在留カードを確認 → 記録 → deleteCheckedCards で画像を削除'
    ];
    lines = lines.filter(function (x) { return x !== null; });
    MailApp.sendEmail({ to: NOTIFY_TO, subject: subject, body: lines.join('\n') });
  } catch (err) {}
}
/* 通知メール用：「3サイズ: B88 / W68 / H92」の右側。空は「―」、全部空なら「未記入」 */
function sizesLine(d) {
  var z = cleanSizes(d);
  if (z.bust === '' && z.waist === '' && z.hip === '') return '未記入';
  var f = function (x) { return x === '' ? '―' : x; };
  return 'B' + f(z.bust) + ' / W' + f(z.waist) + ' / H' + f(z.hip);
}
function testMail() {
  MailApp.sendEmail(NOTIFY_TO, '【テスト】通知の確認', 'これが届けばメール権限はOKです。');
}