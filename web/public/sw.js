// Minimal service worker: makes Moker installable as a home-screen app.
// No caching — the game is always live, so every request goes to the network.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(
    fetch(e.request).catch(
      () => new Response('<meta charset="utf-8"><body style="background:#0a0d17;color:#eef1f8;font-family:sans-serif;display:grid;place-items:center;height:100vh;margin:0">인터넷 연결을 확인해 주세요</body>', { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    ),
  );
});
