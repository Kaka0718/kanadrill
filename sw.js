/* 五十音读音测验 — Service Worker
 * 作用：把站点静态资源缓存到本地，安装后离线也能打开；更新时自动换缓存。
 * 版本号改动即触发清理旧缓存，格式 kanadrill-v<数字>。
 */
const CACHE = 'kanadrill-v4';

/* 应用外壳：安装时预缓存。均为站内相对路径，部署在子目录也正确。 */
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './style.css',
  './check.js',
  './data.js',
  './storage.js',
  './words.js',
  './lessons.js',
  './strokes.js',
  './recog.js',
  './multifeat.js',
  './word-recog.js',
  './app.js',
  './pwa.js',
  './icon-192.png',
  './icon-512.png'
];

/* 安装：预缓存应用外壳。字体来自 Google，跨域且不稳定，交由运行时策略处理。 */
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

/* 激活：删除旧版本缓存，让新 SW 立即接管已打开的页面。 */
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('kanadrill-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* 请求策略：
 * - 导航请求：网络优先，失败回退到缓存的首页（离线可开）；
 *   同源导航成功后顺手把首页更新进缓存。
 * - 跨域资源（Google Fonts）：缓存优先，命中直接用，未命中走网络并存入缓存。
 * - 其他同源静态资源：缓存优先，命中即返回，未命中走网络并回填缓存。
 */
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html').then(hit => hit || caches.match('./')))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then(hit => {
        if (hit) return hit;
        return fetch(req).then(res => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  /* 跨域：缓存优先 + 网络回填 */
  event.respondWith(
    caches.match(req).then(hit => {
      if (hit) return hit;
      return fetch(req).then(res => {
        if (res && (res.status === 200 || res.type === 'opaque')) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(req, copy));
        }
        return res;
      }).catch(() => hit);
    })
  );
});
