// 이전 버전의 포괄 캐시에서 인증과 알림에 해당하는 항목만 제거한다.
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const base = new URL(__PIKU_API_BASE__);
    const cache = await caches.open('offlineCache');
    const prefix = base.pathname.replace(/\/$/, '');
    for (const request of await cache.keys()) {
      const url = new URL(request.url);
      if (url.origin !== base.origin || !url.pathname.startsWith(prefix + '/')) continue;
      const path = url.pathname.slice(prefix.length);
      if (/^\/auth\/me$/.test(path) || /^\/sse\/(notifications|subscribe)$/.test(path) ||
          /^\/diary\/\d+$/.test(path)) await cache.delete(request);
    }
  })());
});
