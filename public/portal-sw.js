// The service worker never caches pages or conversation content.
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("push", event => {
  event.waitUntil((async () => {
    const p = event.data?.json();
    if (!p?.title || !p.body || !p.audience) return;
    // An encrypted message may have been queued before sign-out or an account change.
    const auth = await fetch("/api/push", { cache: "no-store", credentials: "same-origin" }).catch(() => null);
    if (!auth?.ok || (await auth.json()).audience !== p.audience) return;
    const url = new URL("/", self.location.origin);
    if (p.device && p.thread && p.tool === "codex") {
      url.searchParams.set("device", p.device);
      url.searchParams.set("thread", p.thread);
      for (const tab of await self.clients.matchAll({type:"window", includeUncontrolled:true})) {
        const view = new URL(tab.url).searchParams;
        if (tab.focused && tab.visibilityState === "visible" && view.get("device") === p.device &&
            (view.get("tool") || "codex") === p.tool && view.get("thread") === p.thread) return;
      }
    }
    await self.registration.showNotification(p.title, {
      body: p.body, tag: p.tag, renotify: true, icon: "/mark.svg?v=3", data: { url: url.href }
    });
  })());
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL(event.notification.data?.url || "/", self.location.origin);
    if (url.origin !== self.location.origin || url.pathname !== "/") return;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const tab = windows.find(t => t.url === url.href) || windows.find(t => new URL(t.url).pathname === "/");
    if (tab) {
      try {
        const destination = tab.url === url.href || !url.search ? tab : await tab.navigate(url.href);
        if (destination) { await destination.focus(); return; }
      } catch { /* The selected window may have closed. */ }
    }
    await self.clients.openWindow(url.href);
  })());
});
