// Delivery wakes this worker even when every S.T. window is closed.
self.addEventListener("push", event => {
  const message = event.data?.json() || {};
  let link = new URL("/agents", self.location.origin);
  if (typeof message.url === "string") {
    const target = new URL(message.url, link);
    if (target.origin === link.origin && target.pathname === "/agents") link = target;
  }
  event.waitUntil(self.registration.showNotification(message.title || "S.T. Agents", {
    body: message.body, tag: message.tag, renotify: Boolean(message.tag), icon: "/st-192.png",
    data: {url: link.href},
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = event.notification.data.url;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const exact = windows.find(client => client.url === url);
    if (exact) await exact.focus();
    else await self.clients.openWindow(url);
  })());
});
