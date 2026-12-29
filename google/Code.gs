/**
 * حجوزات موقع أسامة الرقيشي
 * يعمل داخل حسابك في جوجل: يستقبل طلب الحجز من الموقع، ويرسله إلى بريدك،
 * وعند موافقتك يضيفه إلى تقويمك ويمنع حجزاً آخر في اليوم نفسه.
 */
var TZ = 'Asia/Muscat';
var PREFIX = 'تصوير';        // كل موعد في التقويم يبدأ بهذه الكلمة يجعل يومه محجوزاً في الموقع
var MAX_PER_DAY = 40;        // أقصى عدد طلبات يستقبلها في اليوم، للحماية من الإزعاج

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.a === 'busy') return json_({ ok: true, busy: busyDays_() });
  if (p.id && p.k) return page_(p.id, p.k);
  return HtmlService.createHtmlOutput('<p dir="rtl">خدمة حجوزات أسامة الرقيشي تعمل.</p>');
}

function doPost(e) {
  var d;
  try { d = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, error: 'bad' }); }
  if (!d || d.web) return json_({ ok: false, error: 'bad' }); // web: خانة مخفية لا يملؤها إلا البرامج
  var r = {
    type: cut_(d.type, 60), pkg: cut_(d.pkg, 60), pub: cut_(d.pub, 60), date: cut_(d.date, 10),
    place: cut_(d.place, 150), note: cut_(d.note, 600), name: cut_(d.name, 80), tel: String(d.tel || '').replace(/\D/g, '')
  };
  if (!r.type || !r.name || !validDate_(r.date) || r.tel.length < 8 || r.tel.length > 15) return json_({ ok: false, error: 'bad' });
  if (r.tel.length === 8) r.tel = '968' + r.tel;
  if (r.date < today_()) return json_({ ok: false, error: 'past' });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'retry' });
  try {
    if (busyDays_().indexOf(r.date) >= 0) return json_({ ok: false, error: 'busy' });
    var props = PropertiesService.getScriptProperties(), ck = 'count_' + today_(), n = Number(props.getProperty(ck) || 0);
    if (n >= MAX_PER_DAY) return json_({ ok: false, error: 'limit' });
    clean_(props);
    var id = Utilities.getUuid();
    r.key = Utilities.getUuid(); r.state = 'new';
    props.setProperty('r_' + id, JSON.stringify(r));
    props.setProperty(ck, String(n + 1));
    try { mail_(id, r); } catch (x) { props.deleteProperty('r_' + id); return json_({ ok: false, error: 'mail' }); }
    return json_({ ok: true });
  } finally { lock.releaseLock(); }
}

/** قرارك من صفحة المراجعة */
function decide(id, key, yes, from, to) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var props = PropertiesService.getScriptProperties(), r = load_(id, key);
    if (!r) return { error: 'هذا الطلب غير موجود أو انتهت مدته.' };
    if (r.state !== 'new') return { error: r.state === 'ok' ? 'وافقت على هذا الطلب من قبل.' : 'اعتذرت عن هذا الطلب من قبل.' };
    if (yes) {
      if (r.date < today_()) return { error: 'تاريخ هذا الطلب مضى.' };
      if (busyDays_().indexOf(r.date) >= 0) return { error: 'يوجد حجز آخر في هذا اليوم، ولا يُقبل أكثر من حجز. اعتذر عن الطلب أو اتفق مع الزبون على يوم آخر.' };
      addEvent_(r, time_(from), time_(to));
    }
    r.state = yes ? 'ok' : 'no';
    props.setProperty('r_' + id, JSON.stringify(r));
    return { ok: true, yes: !!yes, wa: wa_(r, yes) };
  } finally { lock.releaseLock(); }
}

function addEvent_(r, from, to) {
  var cal = CalendarApp.getDefaultCalendar(), title = PREFIX + ': ' + r.type + '، ' + r.name;
  var opt = { location: r.place, description: rows_(r).map(function (x) { return x[0] + ': ' + x[1]; }).join('\n') };
  if (!from) {
    var q = r.date.split('-');
    cal.createAllDayEvent(title, new Date(+q[0], q[1] - 1, +q[2], 12), opt);
    return;
  }
  var a = at_(r.date, from), b = to ? at_(r.date, to) : new Date(a.getTime() + 3 * 3600000);
  if (b <= a) b = new Date(b.getTime() + 86400000);
  cal.createEvent(title, a, b, opt);
}

function busyDays_() {
  var a = at_(today_(), '00:00'), b = new Date(a.getTime() + 730 * 86400000), out = {};
  CalendarApp.getDefaultCalendar().getEvents(a, b).forEach(function (ev) {
    if (String(ev.getTitle()).trim().indexOf(PREFIX) !== 0) return;
    if (ev.isAllDayEvent()) {
      for (var t = ev.getAllDayStartDate().getTime() + 43200000, z = ev.getAllDayEndDate().getTime(); t < z; t += 86400000)
        out[Utilities.formatDate(new Date(t), Session.getScriptTimeZone(), 'yyyy-MM-dd')] = 1;
    } else out[Utilities.formatDate(ev.getStartTime(), TZ, 'yyyy-MM-dd')] = 1;
  });
  return Object.keys(out).filter(function (d) { return d >= today_(); }).sort();
}

function mail_(id, r) {
  var url = ScriptApp.getService().getUrl() + '?id=' + id + '&k=' + r.key;
  var same = pending_(r.date) - 1;
  var html = '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:16px;line-height:1.8;color:#14181b;max-width:560px">'
    + '<h2 style="color:#194665;margin:0 0 12px">طلب حجز جديد</h2>' + table_(r)
    + (same > 0 ? '<p style="color:#8a1c34"><b>يوجد طلب آخر ينتظر موافقتك في اليوم نفسه (' + same + ').</b></p>' : '')
    + '<p style="margin:24px 0"><a href="' + esc_(url) + '" style="background:#e0b04a;color:#1d1604;padding:14px 26px;text-decoration:none;font-weight:bold;display:inline-block">راجع الطلب ووافق عليه</a></p>'
    + '<p style="color:#53606a;font-size:14px">لا يُحجز اليوم حتى توافق.</p></div>';
  MailApp.sendEmail({
    to: Session.getEffectiveUser().getEmail(), name: 'حجوزات الموقع',
    subject: 'طلب حجز: ' + r.type + '، ' + r.name + '، ' + r.date,
    body: rows_(r).map(function (x) { return x[0] + ': ' + x[1]; }).join('\n') + '\n\nراجع الطلب ووافق عليه:\n' + url, htmlBody: html
  });
}

function page_(id, key) {
  var r = load_(id, key), css = '<style>body{margin:0;background:#fff;color:#14181b;font:17px/1.8 Tahoma,Arial,sans-serif;direction:rtl}main{max-width:560px;margin:auto;padding:24px 18px}h1{color:#194665;font-size:26px;margin:0 0 14px}input{font:17px Tahoma;padding:10px;width:100%;box-sizing:border-box;border:1.5px solid #8e979d}label{display:block}.t{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:18px 0 6px}button,.b{font:bold 17px Tahoma;padding:14px 22px;border:0;cursor:pointer;margin:14px 0 0 10px;display:inline-block;text-decoration:none}.y{background:#e0b04a;color:#1d1604}.n{background:#e4e3df;color:#14181b}button:disabled{opacity:.5}#m{font-weight:bold;margin-top:18px}small{color:#53606a}</style>';
  var body;
  if (!r) body = '<h1>الطلب غير موجود</h1><p>ربما انتهت مدته.</p>';
  else if (r.state !== 'new') body = '<h1>' + (r.state === 'ok' ? 'تمت الموافقة على هذا الطلب' : 'اعتذرت عن هذا الطلب') + '</h1>' + table_(r) + '<a class="b y" target="_blank" href="' + esc_(wa_(r, r.state === 'ok')) + '">راسل الزبون في واتساب</a>';
  else {
    var taken = busyDays_().indexOf(r.date) >= 0;
    body = '<h1>طلب حجز</h1>' + table_(r)
      + (taken ? '<p style="color:#8a1c34"><b>هذا اليوم محجوز، ولا يُقبل أكثر من حجز.</b></p>' : '<div class="t"><label>من الساعة<input type="time" id="f"></label><label>إلى الساعة<input type="time" id="z"></label></div><small>اتركهما فارغين ليُضاف الحجز ليوم كامل.</small><br>')
      + '<div id="b">' + (taken ? '' : '<button class="y" onclick="go(true)">أوافق وأضف إلى تقويمي</button>') + '<button class="n" onclick="go(false)">أعتذر عن الحجز</button></div><p id="m" role="status"></p>'
      + '<script>var I=' + js_(id) + ',K=' + js_(key) + ';function v(i){var e=document.getElementById(i);return e?e.value:""}'
      + 'function off(x){document.querySelectorAll("button").forEach(function(b){b.disabled=x})}function say(t){document.getElementById("m").textContent=t}'
      + 'function go(y){off(true);say("لحظة…");google.script.run.withSuccessHandler(function(r){if(r.error){off(false);say(r.error);return}'
      + 'say(y?"تمت الموافقة، وأُضيف الحجز إلى تقويمك.":"سُجّل الاعتذار.");var a=document.createElement("a");a.className="b y";a.target="_blank";a.href=r.wa;a.textContent=y?"أرسل التأكيد للزبون في واتساب":"أرسل الاعتذار للزبون في واتساب";document.getElementById("b").replaceChildren(a)})'
      + '.withFailureHandler(function(){off(false);say("تعذّر الحفظ. حاول مرة أخرى.")}).decide(I,K,y,v("f"),v("z"))}<\/script>';
  }
  return HtmlService.createHtmlOutput(css + '<main>' + body + '</main>').setTitle('مراجعة الحجز').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function wa_(r, yes) {
  var t = yes
    ? 'السلام عليكم ' + r.name + '،\nتم تأكيد حجزك: ' + r.type + (r.pkg ? '، الباقة ' + r.pkg : '') + '\nالتاريخ: ' + r.date + (r.place ? '\nالمكان: ' + r.place : '') + '\nنسعد بتوثيق لحظاتكم السعيدة.\nأسامة الرقيشي'
    : 'السلام عليكم ' + r.name + '،\nأعتذر، لا أستطيع قبول الحجز بتاريخ ' + r.date + '. هل يناسبك يوم آخر؟\nأسامة الرقيشي';
  return 'https://wa.me/' + r.tel + '?text=' + encodeURIComponent(t);
}
function rows_(r) {
  return [['الاسم', r.name], ['الهاتف', '+' + r.tel], ['النوع', r.type], ['الباقة', r.pkg], ['التاريخ', r.date], ['المكان', r.place], ['نشر الصور', r.pub || (r.pkg ? 'لم يجب' : '')], ['تفاصيل', r.note]].filter(function (x) { return x[1]; });
}
function table_(r) {
  return '<table cellpadding="6" style="border-collapse:collapse;width:100%">' + rows_(r).map(function (x) {
    return '<tr><td style="border-bottom:1px solid #e4e3df;color:#53606a;white-space:nowrap;vertical-align:top">' + x[0] + '</td><td style="border-bottom:1px solid #e4e3df"><bdi>' + esc_(x[1]).replace(/\n/g, '<br>') + '</bdi></td></tr>';
  }).join('') + '</table>';
}
function load_(id, key) {
  if (!/^[\w-]{10,60}$/.test(String(id))) return null;
  var s = PropertiesService.getScriptProperties().getProperty('r_' + id), r = s && JSON.parse(s);
  return r && r.key === String(key) ? r : null;
}
function each_(props, f) { var all = props.getProperties(); Object.keys(all).forEach(function (k) { f(k, all[k]); }); }
function pending_(date) {
  var n = 0;
  each_(PropertiesService.getScriptProperties(), function (k, v) { if (k.indexOf('r_') === 0) { var r = JSON.parse(v); if (r.date === date && r.state === 'new') n++; } });
  return n;
}
/** يحذف بيانات الطلبات بعد مرور تاريخها */
function clean_(props) {
  var t = today_();
  each_(props, function (k, v) {
    if (k.indexOf('count_') === 0 && k !== 'count_' + t) props.deleteProperty(k);
    if (k.indexOf('r_') === 0 && JSON.parse(v).date < t) props.deleteProperty(k);
  });
}
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function at_(d, t) { return new Date(d + 'T' + t + ':00+04:00'); }
function time_(t) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || '')) ? String(t) : ''; }
function validDate_(d) { if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false; var x = new Date(d + 'T00:00:00Z'); return !isNaN(x) && x.toISOString().slice(0, 10) === d; }
function cut_(s, n) { return String(s == null ? '' : s).trim().slice(0, n); }
function esc_(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
function js_(s) { return JSON.stringify(String(s)).replace(/</g, '\\u003c'); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
