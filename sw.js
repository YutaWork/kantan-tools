/* Kantan Lab サービスワーカー（オフライン対応） */
var CACHE = 'kantan-tools-v2';
var CORE = [
  './',
  './index.html',
  './privacy.html',
  './terms.html',
  './favicon.svg',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './tools/age/',
  './tools/base/',
  './tools/calc/',
  './tools/chores/',
  './tools/colortools/',
  './tools/counter/',
  './tools/cssgen/',
  './tools/csvcheck/',
  './tools/csvtools/',
  './tools/dataconv/',
  './tools/date/',
  './tools/decision/',
  './tools/denki/',
  './tools/devtools/',
  './tools/diagram/',
  './tools/diff/',
  './tools/encode/',
  './tools/filecheck/',
  './tools/flashcard/',
  './tools/fuel/',
  './tools/health/',
  './tools/image/',
  './tools/imgpdf/',
  './tools/invoice/',
  './tools/listkanri/',
  './tools/loan/',
  './tools/markdown/',
  './tools/mealplan/',
  './tools/mojihenkan/',
  './tools/password/',
  './tools/paytax/',
  './tools/percent/',
  './tools/pricetax/',
  './tools/qrcode/',
  './tools/roulette/',
  './tools/salary/',
  './tools/savings/',
  './tools/stats/',
  './tools/templates/',
  './tools/textseiri/',
  './tools/timecalc/',
  './tools/timer/',
  './tools/unit/',
  './tools/warikan/',
  './tools/worldclock/',
  './tools/ziptool/'
];
self.addEventListener('install', function(e){
  e.waitUntil(caches.open(CACHE).then(function(c){ return c.addAll(CORE); }).then(function(){ return self.skipWaiting(); }));
});
self.addEventListener('activate', function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.map(function(k){ return k === CACHE ? null : caches.delete(k); }));
  }).then(function(){ return self.clients.claim(); }));
});
self.addEventListener('fetch', function(e){
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; /* 解析など外部はそのまま */
  /* ページはネットワーク優先（更新がすぐ届く）、失敗したら保存分 */
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').indexOf('text/html') >= 0) {
    e.respondWith(
      fetch(req).then(function(res){
        var copy = res.clone();
        caches.open(CACHE).then(function(c){ c.put(req, copy); });
        return res;
      }).catch(function(){ return caches.match(req, { ignoreSearch: true }); })
    );
    return;
  }
  /* それ以外は保存分を先に出し、裏で更新 */
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function(hit){
      var net = fetch(req).then(function(res){
        var copy = res.clone();
        caches.open(CACHE).then(function(c){ c.put(req, copy); });
        return res;
      }).catch(function(){ return hit; });
      return hit || net;
    })
  );
});
