/* STUDIODO monitor service worker: shows push notifications (payments, booth problems) and opens the monitor when tapped.
   It deliberately caches nothing, so the app can never serve a stale screen. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: "STUDIODO", body: event.data ? event.data.text() : "" }; }
  const title = data.title || "STUDIODO";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: data.tag || "studiodo",
    renotify: true,
    data: { url: data.url || "/#/m" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/#/m", self.location.origin).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of all) {
      if (new URL(client.url).origin === self.location.origin && "focus" in client) {
        await client.focus();
        if ("navigate" in client) { try { await client.navigate(target); } catch { /* cross-document navigate can fail; focusing is enough */ } }
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
