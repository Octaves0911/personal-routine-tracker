'use strict';
// Service worker: shows reminder notifications when the server sends a push.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let title = 'Routine reminder', body = 'Time to log your routine.', tag = 'routine';
    try {
      const n = new Date(), p = (x) => String(x).padStart(2, '0');
      const date = `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
      const r = await fetch(`/api/due?date=${date}&time=${p(n.getHours())}:${p(n.getMinutes())}`, { credentials: 'same-origin' });
      if (r.ok) {
        const { items } = await r.json();
        if (items.length === 1) { title = `${items[0].icon} ${items[0].name}`; body = `It's ${items[0].time} — time to log it.`; tag = 'routine-' + items[0].name; }
        else if (items.length > 1) { title = `${items.length} routines to log`; body = items.map((i) => `${i.icon} ${i.name}`).join(' · '); }
      }
    } catch { /* fall back to the generic text */ }
    await self.registration.showNotification(title, { body, tag, icon: '/icon.svg', badge: '/icon.svg', renotify: true });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { await c.focus(); return; } }
    await self.clients.openWindow('/');
  })());
});
