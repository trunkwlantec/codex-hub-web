self.addEventListener("push", (event) => {
  const payload = event.data?.json() || {};
  event.waitUntil(
    self.registration.showNotification("AI Hub Web", {
      body: payload.state || "任务状态已更新",
      icon: "/icon-192.png?v=3",
      tag: payload.tag,
      data: { thread: payload.thread },
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL("/", self.location.origin);
  if (event.notification.data?.thread)
    url.searchParams.set("thread", event.notification.data.thread);
  event.waitUntil(
    (async () => {
      for (const tab of await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      })) {
        if (new URL(tab.url).origin === url.origin) {
          await tab.navigate(url.href);
          await tab.focus();
          return;
        }
      }
      await self.clients.openWindow(url.href);
    })(),
  );
});
