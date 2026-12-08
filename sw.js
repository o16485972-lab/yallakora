/* PHAROKORA - Service Worker: تثبيت كتطبيق + إشعارات (بلا اعتراض للطلبات) */
/* FCM اختياري: يُفعّل فقط عند تمرير بيانات Firebase في رابط التسجيل */
const FCM_Q = new URLSearchParams(self.location.search);
const FCM_SENDER = FCM_Q.get("senderId");
const FCM_APP = FCM_Q.get("appId") || "";
if (FCM_SENDER) {
  try {
    importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
    importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");
    if (!firebase.apps.length) firebase.initializeApp({ messagingSenderId: FCM_SENDER, appId: FCM_APP });
    firebase.messaging().onBackgroundMessage((payload) => {
      const n = payload.notification || {};
      self.registration.showNotification(n.title || "PHAROKORA ⚽", {
        body: n.body || "", icon: "./icon.svg", badge: "./icon.svg", tag: "kora-fcm",
        data: payload.data || {}
      });
    });
  } catch (err) { /* FCM غير متاح بدون بيانات صحيحة */ }
}

/* Cloudflare Worker للإشعارات في الخلفية — يُمرَّر في رابط التسجيل */
const WORKER_URL = FCM_Q.get("worker") || "";

const CACHE = "kora-v59";
const SHELL = [
  "./", "./index.html", "./manifest.json", "./icon.svg", "./assets/pharokora-mark.svg", "./favicon.ico", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png",
  "./css/styles.css?v=25", "./js/config.js?v=9", "./js/data.js?v=7",
  "./js/streams.js", "./js/sources.js?v=4", "./js/live.js?v=8",
  "./js/enrich.js?v=7", "./js/app.js?v=51", "./js/assistant.js?v=1"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL).then(() => c.put("feed-since", new Response(String(Date.now())))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* لا يوجد اعتراض لطلبات الشبكة هنا:
   الـ Service Worker مخصص للتثبيت والإشعارات فقط، وكل الطلبات تمر للمتصفح كما هي. */

/* استقبال إشعار Web Push: النص يُجلب من /feed (لا حاجة لتشفير الحمولة) */
self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    if (!WORKER_URL) return;
    try {
      const c = await caches.open(CACHE);
      const old = await c.match("feed-since");
      const since = old ? Number(await old.text()) : Date.now();
      const r = await fetch(WORKER_URL.replace(/\/$/, "") + "/feed?since=" + since, { cache: "no-store" });
      const j = await r.json();
      (j.items || []).filter((m) => Number(m.time) > since).forEach((m) => {
        self.registration.showNotification(m.title || "PHAROKORA ⚽", {
          body: m.body || "", icon: "./icon.svg", badge: "./icon.svg",
          tag: "kora-" + m.id, data: { url: m.url || "#/matches" }
        });
      });
      if (j.now) await c.put("feed-since", new Response(String(j.now)));
    } catch (_) {}
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  let target = "/";
  const routeMap = { "#/": "/", "#/matches": "/matches", "#/news": "/news", "#/sources": "/sources" };
  try {
    const raw = e.notification.data && e.notification.data.url;
    if (raw) {
      const u = new URL(raw, self.location.origin);
      if (u.origin === self.location.origin) {
        target = routeMap[u.hash] || (u.pathname === "/" ? "/" : u.pathname + u.search + u.hash);
      }
    }
  } catch (_) {}
  e.waitUntil(
    self.clients.matchAll({ type: "window" }).then((clients) => {
      if (!clients.length) return self.clients.openWindow(target);
      const c = clients[0];
      return (target !== "/" ? c.navigate(target) : Promise.resolve()).then(() => c.focus());
    })
  );
});




