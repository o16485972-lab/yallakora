/* ============================================================
   PHAROKORA - منطق التطبيق
   ============================================================ */
(function () {
  "use strict";

  let D = window.KORA_DATA;
  /* أرشيف الواجهة الأصلي: يبقى للبحث حتى لو استبدلت البيانات الحية أخبار اليوم */
  const SEED_NEWS = (((window.KORA_DATA && window.KORA_DATA.archiveNews) || (window.KORA_DATA && window.KORA_DATA.news)) || []).slice();
  const SEED_TEAMS = Object.assign({}, (window.KORA_DATA && window.KORA_DATA.archiveTeams) || (window.KORA_DATA && window.KORA_DATA.teams) || {});
  const view = document.getElementById("view");
  const modalRoot = document.getElementById("modalRoot");
  const searchOverlay = document.getElementById("searchOverlay");
  const searchInput = document.getElementById("searchInput");
  const toastEl = document.getElementById("toast");

  const state = {
    homeMatchDay: "today",
    newsFilter: "الكل",
    newsShown: 8,
    statsTab: "scorers",
    statsLeague: "eng.1",
    statsData: null,
    statsLoading: false,
    egyptData: null,
    showFavorites: false,
    extNews: [],
    extrasData: null,
    extrasLoading: false,
    liveMinute: 74,
    toastTimer: null
  };
  state.statsData = (D && D.stats) || null;

  /* توقيت آخر جلب ناجح — أساس شارة «آخر تحديث قبل X ثانية» الحقيقية */
  let liveFetchedAt = 0;
  let liveSourceOk = false;

  /* ================= الميزات الجديدة ================= */
  const CFG = window.KORA_CONFIG || {};
  /* لوحة التحكم المحلية مخفية في النسخة العامة؛ تُفعّل فقط بعلم صريح في config.js */
  const ADMIN_ENABLED = !!(CFG.admin && CFG.admin.enabled);
  const CITIES = (CFG.cities && CFG.cities.length) ? CFG.cities : [{ key: "cairo", label: "القاهرة", tz: "Africa/Cairo" }];
  const getCity = () => CITIES.find((c) => c.key === store.get("city", CFG.defaultCity || "cairo")) || CITIES[0];
  const cityTime = (iso, fallback) => {
    if (!iso) return fallback || "";
    const d = new Date(iso);
    if (isNaN(d)) return fallback || "";
    try { return new Intl.DateTimeFormat("ar-EG", { hour: "2-digit", minute: "2-digit", timeZone: getCity().tz }).format(d); }
    catch (_) { return fallback || ""; }
  };
  const matchTime = (m) => cityTime(m && m.iso, m && m.time);

  /* --- نظام النقاط والمستويات --- */
  const LEVELS = [
    { at: 0, name: "مشجع جديد", badge: "⚽" },
    { at: 25, name: "متابع شغوف", badge: "🔥" },
    { at: 75, name: "خبير كرة", badge: "🎯" },
    { at: 150, name: "أسطورة المدرجات", badge: "🏆" }
  ];
  const getPoints = () => Number(store.get("points", 0)) || 0;
  const levelInfo = () => {
    const p = getPoints();
    let lvl = LEVELS[0];
    LEVELS.forEach((x) => { if (p >= x.at) lvl = x; });
    const next = LEVELS.find((x) => x.at > p);
    return { ...lvl, points: p, next: next ? next.at : null };
  };
  function award(n, reason) {
    if (!n || n <= 0) return;
    store.set("points", getPoints() + n);
    toast("+" + n + " نقطة · " + reason);
  }

  /* --- إشعارات المتصفح (تعمل أثناء فتح الموقع) --- */
  const notifyOn = () => "Notification" in window && Notification.permission === "granted" && store.get("notify_on", false);
  function pushNotify(title, body) {
    if (!notifyOn()) return;
    try { new Notification(title, { body: body, icon: "./icon.svg", badge: "./icon.svg", tag: "kora" + Date.now() }); }
    catch (_) {}
  }
  function checkKickoffs() {
    if (!notifyOn()) return;
    const favs = getFavs();
    const sent = store.get("notified", []);
    const now = Date.now();
    const before = Number((CFG.notifications || {}).minutesBefore || 15) * 60000;
    const soon = [...((D.matches && D.matches.today) || []), ...((D.matches && D.matches.tomorrow) || [])]
      .filter((m) => {
        const t = m.iso ? Date.parse(m.iso) : 0;
        return t && t - now > 0 && t - now <= before && !sent.includes(m.id);
      })
      .filter((m) => !favs.length || favs.includes(String(m.home)) || favs.includes(String(m.away)));
    if (!soon.length) return;
    soon.forEach((m) => pushNotify("⚽ مباراة تبدأ قريباً", (D.teams[m.home] || {}).name + " × " + (D.teams[m.away] || {}).name + " — " + matchTime(m) + " · " + getCity().label));
    store.set("notified", [...sent, ...soon.map((m) => m.id)].slice(-200));
  }

  /* --- Firebase Cloud Messaging (يُفعّل تلقائياً عند وجود البيانات في config.js) --- */
  let fcmToken = "";
  let fcmState = "off";
  const fcmConfigured = () => {
    const f = CFG.firebase || {};
    return !!(f.apiKey && f.messagingSenderId && f.appId && f.vapidKey);
  };
  const getFunctionsUrl = () => store.get("functions_url", CFG.functionsUrl || "");
  const getWorkerUrl = () => store.get("worker_url", CFG.workerUrl || "");
  const getVapidKey = () => store.get("vapid_public", CFG.vapidPublicKey || "");
  const fcmStatusText = () => ({
    off: "غير مُعدّ", ready: "جاهز ✔", denied: "إذن مرفوض", error: "تعذّر الاتصال", loading: "جارٍ التهيئة..."
  })[fcmState] || fcmState;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.async = true;
      s.onload = resolve; s.onerror = () => reject(new Error("script load failed: " + src));
      document.head.appendChild(s);
    });
  }

  async function initFCM() {
    if (!fcmConfigured() || !("Notification" in window)) return;
    fcmState = "loading";
    try {
      await loadScript("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
      await loadScript("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");
      const f = CFG.firebase;
      if (!window.firebase.apps.length) {
        window.firebase.initializeApp({ apiKey: f.apiKey, messagingSenderId: f.messagingSenderId, appId: f.appId });
      }
      const messaging = window.firebase.messaging();
      if (Notification.permission === "default") await Notification.requestPermission();
      if (Notification.permission !== "granted") { fcmState = "denied"; return; }
      fcmToken = await messaging.getToken({ vapidKey: f.vapidKey });
      store.set("fcm_token", fcmToken);
      fcmState = "ready";
      const fn = getFunctionsUrl();
      if (fn) {
        fetch(fn.replace(/\/$/, "") + "/registerToken", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: fcmToken, city: getCity().key, favorites: getFavs() })
        }).catch(() => {});
      }
      messaging.onMessage((p) => {
        const n = p.notification || {};
        pushNotify(n.title || "PHAROKORA ⚽", n.body || "");
      });
      if ((location.hash || "").includes("settings")) renderSettingsPage();
    } catch (err) {
      fcmState = "error";
      console.warn("FCM init failed:", err);
    }
  }

  /* --- Web Push عبر Cloudflare Worker (بدون Firebase وبطاقة) --- */
  let webpushState = "off";
  const webpushStatusText = () => ({
    off: "غير مُعدّ", ready: "مفعّل ✔", denied: "إذن مرفوض", error: "تعذّر الاشتراك", loading: "جارٍ التفعيل..."
  })[webpushState] || webpushState;

  function urlB64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  async function initWebPush() {
    const worker = getWorkerUrl();
    const key = getVapidKey();
    if (!worker || !key || !("PushManager" in window) || !("serviceWorker" in navigator)) return;
    webpushState = "loading";
    try {
      if (Notification.permission === "default") await Notification.requestPermission();
      if (Notification.permission !== "granted") { webpushState = "denied"; return; }
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlB64ToUint8Array(key)
        });
      }
      let id = store.get("webpush_id", "");
      if (!id) { id = "wp_" + Math.random().toString(36).slice(2) + Date.now().toString(36); store.set("webpush_id", id); }
      await fetch(worker.replace(/\/$/, "") + "/register", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, endpoint: sub.endpoint, city: getCity().key, favorites: getFavs() })
      });
      webpushState = "ready";
      store.set("webpush_on", true);
      if ((location.hash || "").includes("settings")) renderSettingsPage();
    } catch (err) {
      webpushState = "error";
      console.warn("Web Push init failed:", err);
    }
  }

  /* --- SEO ديناميكي لكل صفحة ومقال --- */
  function setSEO(o) {
    o = o || {};
    const title = o.title ? o.title + " | PHAROKORA" : "PHAROKORA | أخبار ومباريات ونتائج كرة القدم";
    const desc = o.desc || "نتائج حية وأخبار وتغطية دقيقة بدقيقة لكل البطولات العربية والعالمية.";
    document.title = title;
    const setMeta = (sel, attr, val) => { const el = document.querySelector(sel); if (el) el.setAttribute(attr, val); };
    setMeta('meta[name="description"]', "content", desc);
    setMeta('meta[name="robots"]', "content", o.noindex ? "noindex,follow" : "index,follow");
    setMeta('meta[property="og:title"]', "content", title);
    setMeta('meta[property="og:description"]', "content", desc);
    setMeta('meta[property="og:type"]', "content", o.type || "website");
    setMeta('meta[property="og:url"]', "content", location.href);
    setMeta('meta[name="twitter:title"]', "content", title);
    setMeta('meta[name="twitter:description"]', "content", desc);
    if (o.image) {
      setMeta('meta[property="og:image"]', "content", o.image);
      setMeta('meta[name="twitter:image"]', "content", o.image);
    }
    const canonPath = location.hash && location.hash !== "#/" ? location.hash : "";
    setMeta('link[rel="canonical"]', "href", (CFG.siteUrl || location.origin) + location.pathname + canonPath);
    let ld = document.getElementById("ldPage");
    if (!ld) { ld = document.createElement("script"); ld.type = "application/ld+json"; ld.id = "ldPage"; document.head.appendChild(ld); }
    ld.textContent = JSON.stringify(o.schema || {
      "@context": "https://schema.org", "@type": "WebPage", "name": title,
      "description": desc, "inLanguage": "ar", "url": location.href
    });
  }

  /* --- مساحات إعلانية/رعاة (تُفعّل من config.js فقط) --- */
  let adsStarted = false;
  function adCfg() {
    const a = CFG.ads || {};
    return {
      enabled: store.get("ads_enabled", a.enabled || false),
      adsenseClient: store.get("ads_client", a.adsenseClient || ""),
      adsenseSlot: store.get("ads_slot", a.adsenseSlot || "")
    };
  }
  function initAds() {
    const a = adCfg();
    if (adsStarted || !a.enabled || !a.adsenseClient) return;
    adsStarted = true;
    const s = document.createElement("script");
    s.id = "adsbygooglejs"; s.async = true;
    s.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=" + encodeURIComponent(a.adsenseClient);
    s.crossOrigin = "anonymous";
    s.onload = () => { document.querySelectorAll(".adsbygoogle").forEach(() => { try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) {} }); };
    document.head.appendChild(s);
  }
  function adSlotHTML(slot) {
    const a = adCfg();
    if (a.enabled && a.adsenseClient && a.adsenseSlot) {
      const id = slot || a.adsenseSlot;
      return `<div class="ad-slot"><small>إعلان</small><ins class="adsbygoogle" style="display:block" data-ad-client="${esc(a.adsenseClient)}" data-ad-slot="${esc(id)}" data-ad-format="auto" data-full-width-responsive="true"></ins></div>`;
    }
    const sponsors = [...(a.sponsors || []), ...(store.get("sponsors", []) || [])];
    if (sponsors.length) {
      return `<div class="sponsor-strip"><span>شركاء PHAROKORA</span>${sponsors.map((s) => `<a href="${safeAttrUrl(s.url)}" target="_blank" rel="noopener noreferrer">${s.logo ? `<img src="${safeAttrUrl(s.logo)}" alt="${esc(s.name)}" loading="lazy" onerror="koraImgFallback(this)">` : esc(s.name)}</a>`).join("")}</div>`;
    }
    return "";
  }

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);

  /* لا نمرّر أي رابط غير http(s) إلى href/src */
  const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? String(u) : "#");
  /* safeUrl لا يهرّب علامات الاقتباس: نهرّب أيضًا قبل الحقن في href/src */
  const safeAttrUrl = (u) => esc(safeUrl(u));
  /* ألوان الفرق قد تأتي من مصادر خارجية: نسمح فقط بصيغة hex صحيحة */
  const safeColor = (c) => (/^#[0-9a-fA-F]{3,8}$/.test(String(c || "")) ? String(c) : "#0f172a");

  /* أي صورة مكسورة تُستبدل بأيقونة محلية (icon.svg) بدل صورة مكسورة أو مساحة فارغة */
  window.koraImgFallback = function (el) {
    if (!el || el.getAttribute("data-fallback") === "1") return;
    el.setAttribute("data-fallback", "1");
    el.onerror = null;
    el.src = "icon.svg";
    el.classList.add("img-fallback");
  };

  const img = (src, alt, cls) =>
    `<div class="img-wrap ${cls || ""}"><img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" onerror="koraImgFallback(this)"></div>`;

  /* العناصر التفاعلية غير الأصلية (div مثل بطاقة المباراة) تحتاج وصولاً بالكيبورد */
  const NATIVE_INTERACTIVE = ["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA"];
  function hardenInteractive(root) {
    const scope = root || document;
    const nodes = scope.matches && scope.matches("[data-action]") ? [scope, ...scope.querySelectorAll("[data-action]")]
      : [...scope.querySelectorAll("[data-action]")];
    nodes.forEach((el) => {
      if (NATIVE_INTERACTIVE.includes(el.tagName) || el.hasAttribute("disabled")) return;
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
      if (!el.hasAttribute("role")) el.setAttribute("role", "button");
    });
  }

  function streamWrap(inner, extra) {
    return `<div class="stream-wrap">${inner}<div class="stream-tools">${extra || ""}<button class="stream-fs" data-action="stream-fullscreen" title="ملء الشاشة" aria-label="ملء الشاشة">⛶</button></div></div>`;
  }

  /* لا نضمّن أي بث داخل الموقع؛ نحيل الزائر إلى المصدر الرسمي فقط */
  function streamEmbed(url) {
    const link = safeUrl(url);
    if (link === "#") return "";
    return `<div class="stream-wrap"><div class="stream-tools"><a class="source-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">المشاهدة على المصدر الرسمي ↗</a></div></div>`;
  }

  function attachHls(url, v) {
    if (window.__koraHls) { try { window.__koraHls.destroy(); } catch (_) {} }
    const hls = new window.Hls();
    window.__koraHls = hls;
    hls.loadSource(url); hls.attachMedia(v);
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
      const sel = document.querySelector(".hls-quality");
      if (!sel || !hls.levels.length) return;
      sel.innerHTML = `<option value="-1">تلقائي</option>` + hls.levels.map((l, i) =>
        `<option value="${i}">${l.height ? l.height + "p" : "جودة " + (i + 1)}</option>`).join("");
      sel.disabled = false;
    });
  }

  function initStreamPlayer() {
    const v = document.getElementById("liveStreamVideo");
    if (!v) return;
    const url = v.dataset.src;
    if (!url) return;
    if (v.canPlayType("application/vnd.apple.mpegurl")) { v.src = url; return; }
    if (window.Hls && window.Hls.isSupported()) { attachHls(url, v); return; }
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js";
    s.onload = () => { if (window.Hls && window.Hls.isSupported()) attachHls(url, v); };
    document.head.appendChild(s);
  }

  const badge = (team, cls) => {
    const t = typeof team === "string" ? D.teams[team] : team;
    if (!t) return "";
    return `<span class="team-badge ${cls || ""}" style="--c1:${safeColor(t.c1)};--c2:${safeColor(t.c2)}">${t.logo ? `<img class="badge-img" src="${safeAttrUrl(t.logo)}" alt="شعار ${esc(t.name || "الفريق")}" loading="lazy" onerror="koraImgFallback(this)">` : ""}<span class="badge-code">${esc(t.code)}</span></span>`;
  };

  const num = (n) => new Intl.NumberFormat("ar-EG").format(n);

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem("kora_" + key); return v ? JSON.parse(v) : fallback; }
      catch (_) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem("kora_" + key, JSON.stringify(value)); } catch (_) {}
      try { if (typeof syncMaybePush === "function") syncMaybePush(key); } catch (_) {}
    }
  };

  /* ---------- cross-device sync (MVP: link code + D1) ---------- */
  const SYNC_KEYS = ["challenges","friends","nickname","points","predictions","pred_awarded","pred_log","streak","fantasy_name","favorites","onboarded"];
  const SYNC_NS_KEY = "kora_sync_ns";
  const SYNC_TS_KEY = "kora_sync_ts";
  let _syncPushTimer = null;
  let _syncApplying = false;
  function syncNs() {
    let ns = "";
    try { ns = localStorage.getItem(SYNC_NS_KEY) || ""; } catch (_) {}
    return /^[A-Za-z0-9_-]{8,64}$/.test(ns) ? ns : "";
  }
  function setSyncNs(v) {
    const ns = String(v || "").trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(ns)) return "";
    try { localStorage.setItem(SYNC_NS_KEY, ns); } catch (_) {}
    return ns;
  }
  function genSyncNs() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789abcdefghjkmnpqrstuvwxyz";
    let out = "pk_";
    const rnd = new Uint8Array(18);
    (crypto && crypto.getRandomValues ? crypto.getRandomValues(rnd) : rnd).forEach((n) => { out += chars[n % chars.length]; });
    return out;
  }
  function syncUrl() { return ((CFG && CFG.workerUrl) || "").replace(/\/$/, ""); }
  function syncEnabled() { return !!(syncUrl() && syncNs()); }
  function syncStamp() { try { return Number(localStorage.getItem(SYNC_TS_KEY) || 0) || 0; } catch (_) { return 0; } }
  function setSyncStamp(ts) { try { localStorage.setItem(SYNC_TS_KEY, String(Number(ts)||0)); } catch (_) {} }
  function syncPayload() {
    const data = {};
    SYNC_KEYS.forEach((k) => { data[k] = store.get(k, null); });
    return { ns: syncNs(), updatedAt: Date.now(), deviceId: (store.get("webpush_id", "") || "dev"), data };
  }
  function applySyncPayload(payload) {
    if (!payload || typeof payload !== "object") return 0;
    const data = payload.data && typeof payload.data === "object" ? payload.data : payload;
    let n = 0;
    _syncApplying = true;
    try {
      SYNC_KEYS.forEach((k) => {
        if (Object.prototype.hasOwnProperty.call(data, k) && data[k] !== null && data[k] !== undefined) {
          try { localStorage.setItem("kora_" + k, JSON.stringify(data[k])); n++; } catch (_) {}
        }
      });
      if (payload.updatedAt) setSyncStamp(Number(payload.updatedAt) || Date.now());
    } finally { _syncApplying = false; }
    return n;
  }
  async function pullSync(manual) {
    if (!syncUrl()) { if (manual) toast("خادم المزامنة غير مُعدّ."); return; }
    if (!syncNs()) { if (manual) toast("ضع رمز ربط المزامنة أولًا."); return; }
    try {
      const r = await fetch(syncUrl() + "/sync?ns=" + encodeURIComponent(syncNs()), { cache: "no-store" });
      const j = await r.json();
      if (!j || j.error) throw new Error((j && j.error) || "sync error");
      if (j.data && (Number(j.updatedAt)||0) >= syncStamp()) {
        applySyncPayload(j);
        if (manual) toast("تم سحب أحدث نسخة من السحابة ✅");
        redrawCurrent();
      } else if (manual) {
        toast("لا توجد نسخة أحدث في السحابة.");
      }
    } catch (err) {
      console.warn("sync pull failed", err);
      if (manual) toast("تعذّر سحب المزامنة — تحقق من الاتصال.");
    }
  }
  async function pushSync(manual) {
    if (!syncUrl()) { if (manual) toast("خادم المزامنة غير مُعدّ."); return; }
    if (!syncNs()) { if (manual) toast("ضع رمز ربط المزامنة أولًا."); return; }
    try {
      const body = syncPayload();
      const r = await fetch(syncUrl() + "/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!j || j.error) throw new Error((j && j.error) || "sync error");
      if (j.conflict && j.server) { applySyncPayload(j.server); redrawCurrent(); if (manual) toast("وجدنا نسخة أحدث — تم اعتمادها."); return; }
      setSyncStamp(body.updatedAt);
      if (manual) toast("تم رفع بياناتك للمزامنة ✅");
    } catch (err) {
      console.warn("sync push failed", err);
      if (manual) toast("تعذّر رفع المزامنة — تحقق من الاتصال.");
    }
  }
  function syncMaybePush(key) {
    if (_syncApplying) return;
    if (!SYNC_KEYS.includes(key)) return;
    if (!syncEnabled()) return;
    clearTimeout(_syncPushTimer);
    _syncPushTimer = setTimeout(() => { pushSync(false); }, 2500);
  }

  const eventIdOf = (m) => String((m && m.eventId) || String((m && m.id) || "").split("-")[2] || "");
  const upcomingForLeague = (key) => {
    const all = ["yesterday", "today", "tomorrow"].flatMap((d) => ((D.matches || {})[d] || []));
    const list = all.filter((m) => m.status === "upcoming" && (!key || !m.leagueKey || m.leagueKey === key));
    return list.slice(0, 6).map((m) => {
      const h = (D.teams || {})[m.home] || {}, a = (D.teams || {})[m.away] || {};
      return {
        home: h.name || m.homeRaw || "فريق", away: a.name || m.awayRaw || "فريق",
        time: matchTime(m), iso: m.iso || "", hc: h.c1 || "#334155", ac: a.c1 || "#334155"
      };
    });
  };

  const STAT_LABELS = {
    foulsCommitted: "الأخطاء", yellowCards: "بطاقات صفراء", redCards: "بطاقات حمراء",
    offsides: "التسلل", possessionPct: "الاستحواذ", possession: "الاستحواذ",
    shotsOnGoal: "تسديدات على المرمى", totalShots: "إجمالي التسديدات", shots: "التسديدات",
    cornerKicks: "ركلات الزاوية", saves: "تصديات", passes: "التمريرات",
    passAccuracyPct: "دقة التمرير", accuratePasses: "التمريرات الناجحة"
  };

  const scoreText = (m) => {
    if (!m || m.status === "upcoming" || m.hs === "-" || m.as === "-" || m.hs == null || m.as == null) return "-";
    return num(m.hs) + " - " + num(m.as);
  };

  function applyTheme() {
    const theme = store.get("theme", "light") === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", theme);
    const btn = document.getElementById("themeBtn");
    if (btn) {
      btn.textContent = theme === "dark" ? "☀️" : "🌙";
      btn.setAttribute("aria-label", theme === "dark" ? "الوضع النهاري" : "الوضع الليلي");
    }
  }

  const getFavs = () => (store.get("favorites", []) || []).map(String);
  const isFav = (id) => getFavs().includes(String(id));
  const getComments = () => store.get("comments", []) || [];

  function commentsHTML(key) {
    const list = getComments().filter((c) => c.key === key);
    return `<div class="comment-box" data-key="${esc(key)}">
      <div class="comment-list">${list.length ? list.map((c) => `<div class="comment-item">
        <div class="comment-avatar">${esc((c.name || "م").trim().charAt(0))}</div>
        <div class="comment-body"><b>${esc(c.name)}</b><span>${esc(c.date)}</span><p>${esc(c.text)}</p></div>
      </div>`).join("") : `<p class="modal-note">كن أول من يعلّق. شاركنا رأيك!</p>`}</div>
      <div class="comment-form">
        <input type="text" class="comment-name" placeholder="اسمك" maxlength="30" aria-label="اسمك" />
        <textarea class="comment-text" placeholder="اكتب تعليقك..." maxlength="400" rows="2" aria-label="تعليقك"></textarea>
        <button type="button" data-action="comment-submit" data-key="${esc(key)}">نشر التعليق</button>
      </div>
    </div>`;
  }

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
  }

  function sectionHead(title, href, label, extraClass) {
    return `<div class="section-head ${extraClass || ""}">
      <h2 class="section-title">${esc(title)}</h2>
      ${href ? `<a class="more-link" href="${href}">${esc(label || "المزيد")}</a>` : ""}
    </div>`;
  }

  /* ---------- header / footer ---------- */
  function initChrome() {
    /* لا تُعرض أي أيقونة تواصل بلا رابط حقيقي مضبوط في js/config.js */
    const socials = (D.socials || []).filter((s) => /^https?:\/\//i.test(String((s && s.href) || "")));
    const socialHTML = socials.map((s) =>
      `<a href="${safeAttrUrl(s.href)}" target="_blank" rel="noopener noreferrer" title="${esc(s.name)}" aria-label="${esc(s.name)}">${esc(s.short)}</a>`
    ).join("");
    ["topSocials", "footerSocials"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) { el.innerHTML = socialHTML; el.hidden = !socialHTML; }
    });

    document.getElementById("todayDate").textContent =
      "اليوم، " + new Date().toLocaleDateString("ar-EG", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    document.getElementById("copyYear").textContent = new Date().getFullYear();
    const cityPill = document.getElementById("cityPill");
    if (cityPill) cityPill.textContent = "📍 " + getCity().label;

    document.getElementById("mainNav").innerHTML = D.nav.map((n) =>
      `<a href="${n.href}" data-nav="${n.href}">${esc(n.label)}</a>`
    ).join("");

    const drawer = document.getElementById("mobileDrawer");
    drawer.innerHTML = `
      <div class="drawer-head">
        <span class="drawer-title">القائمة</span>
        <button class="icon-btn" id="drawerClose" aria-label="إغلاق">✕</button>
      </div>
      <div class="drawer-links">
        <a href="#/">الرئيسية <span>‹</span></a>
        ${D.nav.map((n) => `<a href="${n.href}">${esc(n.label)} <span>‹</span></a>`).join("")}
      </div>
      <div class="drawer-socials">
        <h4 style="font-size:13px;margin-bottom:8px">تابعنا على</h4>
        <div class="socials">${socialHTML}</div>
      </div>`;

    if (!socialHTML) { const ds = drawer.querySelector(".drawer-socials"); if (ds) ds.remove(); }

    const burger = document.getElementById("burgerBtn");
    const overlay = document.getElementById("drawerOverlay");
    const closeDrawer = () => { drawer.classList.remove("open"); overlay.classList.remove("open"); burger.setAttribute("aria-expanded", "false"); };
    burger.addEventListener("click", () => {
      drawer.classList.add("open"); overlay.classList.add("open"); burger.setAttribute("aria-expanded", "true");
    });
    overlay.addEventListener("click", closeDrawer);
    drawer.addEventListener("click", (e) => { if (e.target.closest("a")) closeDrawer(); });
    document.getElementById("drawerClose").addEventListener("click", closeDrawer);

    document.getElementById("footerCols").innerHTML = D.footerCols.map((col) =>
      `<div><h4>${esc(col.title)}</h4>${col.links.map((l) => `<a href="${hrefFor(l)}">${esc(l)}</a>`).join("")}</div>`
    ).join("");

    // search
    document.getElementById("searchBtn").addEventListener("click", openSearch);
    document.getElementById("searchClose").addEventListener("click", closeSearch);
    searchOverlay.addEventListener("click", (e) => { if (e.target === searchOverlay) closeSearch(); });
    searchInput.addEventListener("input", () => renderSearchResults(searchInput.value));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { closeSearch(); closeModal(); }
      if (e.key === "/" && document.activeElement.tagName !== "INPUT") { e.preventDefault(); openSearch(); }
    });

    document.getElementById("notifyForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const email = document.getElementById("notifyEmail");
      if (!email.checkValidity()) { toast("من فضلك أدخل بريداً إلكترونياً صحيحاً"); return; }
      const list = store.get("notify", []);
      if (list.includes(email.value)) toast("أنت مشترك بالفعل في خدمة الإشعارات");
      else { list.push(email.value); store.set("notify", list); toast("تم الاشتراك بنجاح!"); }
      email.value = "";
    });
  }

  function hrefFor(label) {
    const map = {
      "المباريات": "#/matches", "الأخبار": "#/news", "دوريات وبطولات": "#/leagues",
      "مالتيميديا": "#/media", "الانتقالات": "#/transfers", "التوقعات": "#/fantasy",
      "الدوري المصري": "#/egypt", "الدوري الإنجليزي": "#/leagues?league=الدوري%20الإنجليزي",
      "الدوري الإسباني": "#/leagues?league=الدوري%20الإسباني", "دوري أبطال أفريقيا": "#/leagues?league=دوري%20أبطال%20أفريقيا",
      "الدوري السعودي": "#/leagues?league=الدوري%20السعودي", "من نحن": "#/about",
      "اتصل بنا": "#/contact", "للإعلان معنا": "#/advertise", "سياسة الخصوصية": "#/policy",
      "المصادر الرسمية": "#/sources", "الناقلون الرسميون": "#/broadcasters",
      "الملخص اليومي": "#/brief", "الإعدادات والإشعارات": "#/settings",
      "فيديو": "#/videos"
    };
    return map[label] || "#/";
  }

  /* قناة التواصل المؤقتة: صفحة فيسبوك/Messenger — تُعرض فقط عند ضبط رابط حقيقي */
  function facebookContactHTML() {
    const url = String((CFG.social && CFG.social.facebook) || "");
    if (!/^https?:\/\//i.test(url)) return "";
    return `<a class="source-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">صفحتنا على فيسبوك / ماسنجر ↗</a>`;
  }

  function openSearch() {
    searchOverlay.classList.add("open");
    searchOverlay.setAttribute("aria-hidden", "false");
    setTimeout(() => searchInput.focus(), 60);
    renderSearchResults("");
  }
  function closeSearch() {
    searchOverlay.classList.remove("open");
    searchOverlay.setAttribute("aria-hidden", "true");
  }

  /* توحيد الهمزات والياء/التاء المربوطة حتى يجد «الأهلي» و«محمد صلاح» مهما كُتبتا */
  const normAr = (s) => String(s || "").toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآا]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[^a-z0-9\u0600-\u06FF\s]/g, " ")
    .replace(/\s+/g, " ").trim();
  /* مرادفات إنجليزية شائعة حتى لا يفشل البحث باسم لاعب أو فريق مكتوب بالإنجليزية */
  const SEARCH_ALIASES = [
    ["salah", "صلاح"], ["mohamed salah", "صلاح"], ["liverpool", "ليفربول"],
    ["al ahly", "الأهلي"], ["ahly", "الأهلي"], ["pyramids", "بيراميدز"],
    ["tottenham", "توتنهام"], ["real madrid", "ريال مدريد"], ["barcelona", "برشلونة"],
    ["manchester united", "مانشستر يونايتد"], ["man united", "مانشستر يونايتد"],
    ["al hilal", "الهلال"], ["al nasr", "النصر"]
  ];

  function renderSearchResults(q) {
    const box = document.getElementById("searchResults");
    const term = normAr(q);
    if (!term) {
      box.innerHTML = `<div class="search-empty">اكتب كلمة للبحث في الأخبار والفرق والمباريات</div>`;
      return;
    }
    if (term.length < 2) {
      box.innerHTML = `<div class="search-empty">اكتب حرفين على الأقل لبدء البحث</div>`;
      return;
    }
    const extra = SEARCH_ALIASES.filter(([en]) => normAr(en).includes(term)).map(([, ar]) => normAr(ar));
    const terms = [term, ...extra];
    const hit = (s) => { const n = normAr(s); return terms.some((x) => n.includes(x)); };
    const nameOf = (id) => ((D.teams || {})[id] || (SEED_TEAMS || {})[id] || {}).name || "فريق";
    const allNews = [...(D.news || []), ...SEED_NEWS.filter((s) => !(D.news || []).some((n) => n.id === s.id))];
    const newsText = (n) => [n.title, n.category, n.excerpt, n.body].join(" ");
    const newsRes = allNews.filter((n) => hit(newsText(n))).slice(0, 10);
    const teamMap = Object.assign({}, SEED_TEAMS, D.teams || {});
    const teamRes = Object.entries(teamMap).filter(([, t]) => hit(t.name)).slice(0, 8);
    const matchRes = ["yesterday", "today", "tomorrow"]
      .flatMap((d) => ((D.matches || {})[d] || []))
      .filter((m) => hit(nameOf(m.home) + " " + nameOf(m.away) + " " + (m.league || "")))
      .slice(0, 5);
    const egy = state.egyptData;
    const egyNames = egy ? [...new Set([...(egy.upcoming || []), ...(egy.results || [])]
      .flatMap((e) => [e.strHomeTeam, e.strAwayTeam]).filter(Boolean)
      .map((raw) => [raw, egyTeamName(egy, raw)]))].filter(([raw, ar]) => hit(raw + " " + ar)).slice(0, 6) : [];
    const html = [];
    if (newsRes.length) {
      html.push(`<div style="padding:6px 10px;font-size:11px;font-weight:800;color:var(--muted)">الأخبار</div>`);
      newsRes.forEach((n) => html.push(`
        <div class="search-result" data-action="article" data-id="${esc(n.id)}">
          ${img(n.image, n.title)}
          <div><small>${esc(n.category)}${SEED_NEWS.some((s) => s.id === n.id) ? " · أرشيف الواجهة" : ""}</small><h4>${esc(n.title)}</h4></div>
        </div>`));
    }
    if (teamRes.length) {
      html.push(`<div style="padding:10px 10px 6px;font-size:11px;font-weight:800;color:var(--muted)">الفرق</div>`);
      teamRes.forEach(([id, t]) => html.push(`
        <div class="search-result" data-action="team" data-id="${esc(id)}" data-name="${esc(t.name)}">
          ${badge(t)}<div><small>فريق</small><h4>${esc(t.name)}</h4></div>
        </div>`));
    }
    if (egyNames.length) {
      html.push(`<div style="padding:10px 10px 6px;font-size:11px;font-weight:800;color:var(--muted)">الدوري المصري</div>`);
      egyNames.forEach(([raw, ar]) => html.push(`
        <a class="search-result" href="#/egypt">
          <span class="team-badge" style="--c1:#0f766e;--c2:#fff">🇪🇬</span>
          <div><small>${esc(raw)}</small><h4>${esc(ar)}</h4></div>
        </a>`));
    }
    if (matchRes.length) {
      html.push(`<div style="padding:10px 10px 6px;font-size:11px;font-weight:800;color:var(--muted)">المباريات</div>`);
      matchRes.forEach((m) => html.push(`
        <div class="search-result" data-action="match" data-id="${esc(m.id)}">
          <span class="team-badge" style="--c1:#0e7490;--c2:#fff">⚽</span>
          <div><small>${esc(m.league)} · ${esc(matchTime(m))}</small><h4>${esc(nameOf(m.home))} × ${esc(nameOf(m.away))}</h4></div>
        </div>`));
    }
    box.innerHTML = html.join("") || `<div class="search-empty">لا توجد نتائج مطابقة لـ «${esc(q)}»</div>`;
  }

  /* ---------- shared pieces ---------- */
  function matchStateInfo(m) {
    if (!m) return { cls: "", text: "" };
    if (m.status === "live") return { cls: "is-live", text: "مباشر " + (m.minute || "") };
    if (m.status === "finished") {
      /* نتيجة ناقصة = لا نطبع شرطة أو صفراً كأنها نتيجة */
      if (m.scoreMissing) return { cls: "is-stale", text: "انتهت · النتيجة قيد المراجعة" };
      return { cls: "", text: "انتهت" };
    }
    if (m.stale) return { cls: "is-stale", text: "قيد التحديث" };
    return { cls: "", text: "لم تبدأ" };
  }

  function matchCard(m) {
    const h = D.teams[m.home], a = D.teams[m.away];
    const info = matchStateInfo(m);
    const stxt = scoreText(m);
    let score;
    if (m.status === "upcoming" || m.stale) {
      score = `<div class="match-score"><span class="kickoff-time">${m.stale ? "الموعد انطلق — بانتظار النتيجة" : esc(matchTime(m))}</span></div>`;
    } else if (stxt === "-") {
      score = `<div class="match-score"><span class="score-pending">—</span><span class="sep">:</span><span class="score-pending">—</span></div>`;
    } else {
      const parts = stxt.split(" - ");
      score = `<div class="match-score"><span>${esc(parts[0] || "-")}</span><span class="sep">-</span><span>${esc(parts[1] || "-")}</span></div>`;
    }
    const foot = m.status === "live" ? "جارية الآن"
      : m.stale ? "آخر تحديث متأخر — لا نعرض نتيجة غير مؤكدة"
        : m.status === "finished" ? "انتهت المباراة" : esc(matchTime(m));
    return `<div class="match-card" data-action="match" data-id="${esc(m.id)}">
      <div class="match-league"><span>${esc(m.league)}</span><span class="match-state ${info.cls}">${esc(info.text)}</span></div>
      <div class="match-row"><div class="team-side">${badge(h)}<span class="team-name">${esc(h.name)}</span></div>${score}</div>
      <div class="match-row"><div class="team-side away">${badge(a)}<span class="team-name">${esc(a.name)}</span></div></div>
      <div class="match-time ${m.status === "live" ? "live-time" : m.stale ? "stale-time" : ""}">${foot}</div>
    </div>`;
  }

  function stripHTML(day, stripId) {
    const titles = { yesterday: "مباريات الأمس", today: "مباريات اليوم", tomorrow: "مباريات الغد" };
    const tabs = Object.keys(titles).map((d) =>
      `<button class="strip-tab ${d === day ? "active" : ""}" data-action="strip-tab" data-day="${d}" data-strip="${stripId}">${titles[d]}</button>`
    ).join("");
    const items = (D.matches && D.matches[day]) ? D.matches[day] : [];
    const body = items.length
      ? `<div class="strip-scroll">${items.map(matchCard).join("")}</div>`
      : `<div class="empty-state" style="padding:18px 8px"><span class="emoji">📅</span>لا توجد مباريات ${day === "today" ? "اليوم" : day === "tomorrow" ? "غدًا" : "أمس"} في البيانات الحالية.<br><small>المصدر: ESPN · آخر تحديث ${relAge(Date.now() - liveFetchedAt)} · <button class="source-link" data-action="refresh-live" style="display:inline;margin:0;padding:2px 8px">تحديث</button></small></div>`;
    return `<div class="matches-strip" id="${stripId}">
      <div class="strip-head">
        <div class="strip-tabs">${tabs}</div>
        <a class="more-link" href="#/matches">جميع المباريات</a>
      </div>
      <div class="strip-body">
        <button class="strip-nav prev" data-action="strip-scroll" data-dir="-1" aria-label="السابق">‹</button>
        ${body}
        <button class="strip-nav next" data-action="strip-scroll" data-dir="1" aria-label="التالي">›</button>
      </div>
    </div>`;
  }

    function newsCard(n) {
    if (n && n.external) return extNewsCard(n);
    return `<article class="card news-item" data-action="article" data-id="${n.id}">
      ${img(n.image, n.title)}
      <div class="news-body">
        <span class="chip">${esc(n.category)}</span>
        <h3>${esc(n.title)}</h3>
        <div class="news-meta"><span>${esc(n.date)}</span><span>${esc(n.time)}</span></div>
      </div>
    </article>`;
  }

  function newsRow(n) {
    if (n && n.external) return extNewsRow(n);
    return `<article class="card news-row" data-action="article" data-id="${n.id}">
      ${img(n.image, n.title)}
      <div class="news-row-body">
        <span class="chip">${esc(n.category)}</span>
        <h3>${esc(n.title)}</h3>
        <p>${esc(n.excerpt)}</p>
        <div class="news-row-meta"><span>${esc(n.date)}</span><span>${esc(n.time)}</span>${n.link ? `<a href="${safeAttrUrl(n.link)}" target="_blank" rel="noopener noreferrer">المصدر ↗</a>` : ""}</div>
      </div>
    </article>`;
  }

  /* ---------- أخبار خارجية: عنوان + مصدر + رابط فقط (RSS رسمي) ---------- */
  function extTime(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return { date: "", time: "" };
    return {
      date: d.toLocaleDateString("ar-EG", { day: "numeric", month: "long" }),
      time: d.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" })
    };
  }
  function normalizeExtNews(items) {
    return (items || []).map((x) => {
      const t = extTime(x.published);
      return {
        id: x.id, title: x.title, source: x.source || "أخبار",
        category: "أخبار", excerpt: x.summary || "", body: [],
        link: x.link || "", image: "", external: true,
        date: t.date, time: t.time, published: x.published || ""
      };
    }).filter((n) => n.id && n.title && /^https?:\/\//i.test(n.link));
  }
  /* الدمج بعد كل تحديث حي: D.news يُستبدل بالكامل من المصدر، فنعيد ضمّ الخارجي */
  function applyExternalNews() {
    const ext = state.extNews || [];
    if (!ext.length) return;
    const base = (D.news || []).filter((n) => !n.external);
    D.news = [...ext, ...base];
  }
  function loadExternalNews() {
    return fetch("data/news.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || !Array.isArray(j.items)) return;
        state.extNews = normalizeExtNews(j.items);
        applyExternalNews();
      })
      .catch(() => { /* بلا أخبار خارجية: تبقى أخبار البيانات الحية */ });
  }
  /* دمج مباريات البطولات الإضافية في D بعد أي تحديث حي (D يُستبدل) */
  function applyExtras() {
    const ex = state.extrasData;
    if (!ex) return;
    if (ex.teams) D.teams = Object.assign(D.teams || {}, ex.teams);
    if (!D.matches) D.matches = { yesterday: [], today: [], tomorrow: [] };
    const today = D.matches.today || (D.matches.today = []);
    const ids = new Set(today.map((m) => m.id));
    (ex.matches || []).forEach((m) => {
      if (m && m.id && !ids.has(m.id)) { today.push(m); ids.add(m.id); }
    });
  }
  function extNewsCard(n) {
    return `<a class="card news-item ext-card" href="${safeAttrUrl(n.link)}" target="_blank" rel="noopener noreferrer">
      <div class="news-body">
        <span class="chip">${esc(n.source)}</span>
        <h3>${esc(n.title)}</h3>
        <div class="news-meta"><span>${esc(n.date)}</span><span>${esc(n.time)}</span><span class="ext-arrow" aria-hidden="true">↗</span></div>
      </div>
    </a>`;
  }
  function extNewsRow(n) {
    return `<a class="card news-row ext-row" href="${safeAttrUrl(n.link)}" target="_blank" rel="noopener noreferrer">
      <div class="news-row-body">
        <span class="chip">${esc(n.source)}</span>
        <h3>${esc(n.title)}</h3>
        ${n.excerpt ? `<p>${esc(n.excerpt)}</p>` : ""}
        <div class="news-row-meta"><span>${esc(n.date)}</span><span>${esc(n.time)}</span><span class="ext-arrow" aria-hidden="true">↗ المصدر</span></div>
      </div>
    </a>`;
  }

  function featuredHTML() {
    const [main, ...side] = D.featured || [];
    if (!main || !main.item) return "";
    const m = main.item;
    return `<section class="section">
      ${sectionHead("الأبرز اليوم", "#/news")}
      <div class="featured-grid">
        <div class="hero-card" data-action="article" data-id="${esc(m.id)}">
          ${img(m.image, m.title)}
          <div class="hero-content">
            <div class="hero-tags"><span class="chip dark">${esc(main.label)}</span><span class="time-meta">${esc(m.date)} - ${esc(m.time)}</span></div>
            <h2>${esc(m.title)}</h2>
            <p>${esc(m.excerpt)}</p>
          </div>
        </div>
        <div class="side-featured">
          ${side.filter((f) => f && f.item).map((f) => `<article class="card side-card" data-action="article" data-id="${f.item.id}">
            ${img(f.item.image, f.item.title)}
            <div class="side-card-body"><span class="chip">${esc(f.label)}</span><h3>${esc(f.item.title)}</h3><span class="time-meta">${esc(f.item.time)}</span></div>
          </article>`).join("")}
        </div>
      </div>
    </section>`;
  }

  function pollHTML() {
    const saved = store.get("poll_vote", null);
    const options = D.poll.options.map((o) => {
      return `<div class="poll-option ${saved === o.id ? "selected" : ""}" data-action="poll-option" data-id="${esc(o.id)}">
        <span>${esc(o.label)}</span>
        ${saved === o.id ? `<span class="poll-percent">✓ صوتك</span>` : ""}
      </div>`;
    }).join("");
    return `<div class="poll-card" id="pollCard">
      <div class="poll-top"><h3 class="poll-title">استطلاع PHAROKORA</h3><span class="chip">📊</span></div>
      <p class="poll-q">${esc(D.poll.question)}</p>
      <div class="poll-options">${options}</div>
      <button class="vote-btn" data-action="vote" ${saved ? "disabled" : ""}>${saved ? "تم تسجيل تصويتك" : "تصويت"}</button>
      <p class="poll-hint">${saved ? "اختيارك محفوظ على جهازك فقط. لا نعرض نسباً لأن التصويت محلي وليس مجمّعاً من كل الزوار." : "اختر إجابة ثم اضغط تصويت — يُحفظ على جهازك فقط ولا يُرسل لأي خادم."}</p>
    </div>`;
  }

  function videoSpotHTML() {
    const n = D.news[14] || D.news[0];
    if (!n) return "";
    return `<section class="section">
      ${sectionHead("مش كورة وبس")}
      <div class="video-spot" data-action="article" data-id="${esc(n.id || "")}">
        ${img(n.image, n.title)}
        <span class="play-circle">📰</span>
        <div class="video-spot-caption">${esc(n.title)}</div>
      </div>
    </section>`;
  }

  function statsHTML() {
    const tabs = [["scorers", "الهدافون"], ["table", "ترتيب الفرق"], ["upcoming", "المباريات القادمة"]];
    const data = state.statsData || D.stats || { table: [], scorers: [], upcoming: [] };
    const leagues = (window.KORA_LIVE && window.KORA_LIVE.statsLeagues) || [];
    const active = leagues.find((l) => l.key === state.statsLeague);
    const label = active ? active.label : "الإنجليزي";
    const sourceNote = state.statsLeague === "egy" ? "TheSportsDB (مفتاح تجريبي عام)" : "ESPN (الموسم الحالي)";
    const leagueBar = leagues.length ? `<div class="filter-bar stat-league-bar">${leagues.map((l) => `<button class="filter-btn ${state.statsLeague === l.key ? "active" : ""}" data-action="stats-league" data-key="${l.key}">${esc(l.label)}</button>`).join("")}</div>` : "";
    let body = "";
    if (state.statsLoading) {
      body = `<div class="rank-row"><span class="rank-name">جارٍ تحميل ترتيب البطولة…</span></div>`;
    } else if (state.statsTab === "scorers") {
      body = (data.scorers || []).length ? data.scorers.map((s, i) => `<div class="rank-row">
        <span class="rank-num">${num(i + 1)}</span>
        <span class="team-badge" style="--c1:${safeColor(s.c1)};--c2:${safeColor(s.c2)}">${esc(s.code)}</span>
        <span class="rank-name">${esc(s.name)}<small>${esc(s.team)}</small></span>
        <span class="rank-val">${num(s.goals)}</span>
      </div>`).join("") : `<p class="modal-note">${esc(data.note || "لا تتوفر قائمة هدافين لهذه البطولة من المصادر المجانية حالياً.")}</p>`;
    } else if (state.statsTab === "table") {
      body = (data.table || []).length ? `<div class="table-scroll"><table class="mini-table">
        <thead><tr><th>#</th><th>الفريق</th><th>لعب</th><th>ف</th><th>ت</th><th>خ</th><th>نقاط</th></tr></thead>
        <tbody>${data.table.map((t) => `<tr>
          <td>${num(t.pos)}</td>
          <td><span class="team-cell">${badge(t)} ${esc(t.team)}</span></td>
          <td>${num(t.p)}</td><td>${num(t.w)}</td><td>${num(t.d)}</td><td>${num(t.l)}</td><td><b>${num(t.pts)}</b></td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="modal-note">تعذّر تحميل الترتيب، سيظهر مرة أخرى عند توفر المصدر.</p>`;
    } else {
      const upcoming = state.statsLeague === "egy" ? (data.upcoming || []) : upcomingForLeague(state.statsLeague);
      body = upcoming.length ? upcoming.map((u) => `<div class="upcoming-row">
        <span class="tm"><span class="team-badge" style="--c1:${safeColor(u.hc)};--c2:#fff">${esc(String(u.home).charAt(0))}</span>${esc(u.home)}</span>
        <span class="when">${esc(cityTime(u.iso, u.time))}</span>
        <span class="tm"><span class="team-badge" style="--c1:${safeColor(u.ac)};--c2:#fff">${esc(String(u.away).charAt(0))}</span>${esc(u.away)}</span>
      </div>`).join("") : `<p class="modal-note">لا توجد مباريات قادمة مسجّلة لهذه البطولة في البيانات الحالية.</p>`;
    }
    return `<div class="stats-panel" id="statsPanel">
      <div class="stats-league-line">البطولة المختارة: <b>${esc(label)}</b> · المصدر: ${esc(sourceNote)}</div>
      ${leagueBar}
      <div class="panel-tabs">${tabs.map((t) => `<button class="panel-tab ${state.statsTab === t[0] ? "active" : ""}" data-action="stats-tab" data-tab="${t[0]}">${t[1]}</button>`).join("")}</div>
      <div class="panel-body">${body}</div>
    </div>`;
  }

  function liveWidgetHTML() {
    const l = D.live;
    if (!l || !l.id || !D.teams[l.home] || !D.teams[l.away]) {
      return `<div class="live-widget" id="liveWidget"><p class="modal-note">لا توجد مباراة مباشرة حالياً في البيانات المتاحة. تابع مركز المباريات للنتائج والمواعيد.</p></div>`;
    }
    const score = scoreText(l).split(" - ");
    return `<div class="live-widget" id="liveWidget">
      <div class="live-head"><span class="badge-live"><span class="live-dot"></span> مباشر</span><span>${esc(l.league)}</span></div>
      <div class="live-score-row">
        <div class="live-team">${badge(l.home)}<span>${esc(D.teams[l.home].name)}</span></div>
        <div class="live-big-score"><span>${esc(score[0])}</span> - <span>${esc(score[1])}</span><div style="font-size:10px;color:#4ade80;font-weight:800" data-live-minute>${esc(l.minute || "الآن")}</div></div>
        <div class="live-team">${badge(l.away)}<span>${esc(D.teams[l.away].name)}</span></div>
      </div>
      <div class="live-events">${(l.events || []).map((e) => `<div class="live-event ${e.type}">
        <span class="min">${esc(e.min)}</span><span class="ico">${e.type === "goal" ? "⚽" : e.type === "yellow" ? "▮" : "↔"}</span>
        <span>${esc(e.text)}</span>
      </div>`).join("") || `<p class="modal-note">لا توجد أحداث مسجّلة بعد.</p>`}</div>
      <div class="live-actions">
        <button data-action="match-details" data-id="${esc(l.id || "")}">تفاصيل المباراة</button>
        <button data-action="rate-player" data-id="${esc(l.id || "")}">اختر رجل المباراة</button>
      </div>
    </div>`;
  }

  function mediaGridHTML(items) {
    const valid = (items || []).filter((m) => m && m.newsId && D.news.some((n) => n.id === m.newsId));
    if (!valid.length) return `<p class="modal-note">لا توجد صور أو فيديوهات مرخّصة قابلة للعرض حالياً من المصادر المجانية.</p>`;
    return `<div class="media-grid">${valid.map((m) => `<div class="media-card" data-action="article" data-id="${esc(m.newsId)}">
      ${img(m.image, m.title)}
      <span class="media-badge">📰 خبر مصوّر</span>
      <span class="media-title">${esc(m.title)}</span>
    </div>`).join("")}</div>`;
  }

  function reelsGridHTML(items) {
    const valid = (items || []).filter((r) => r && r.newsId && D.news.some((n) => n.id === r.newsId));
    if (!valid.length) return `<p class="modal-note">لا توجد مقاطع قصيرة مرخّصة قابلة للتضمين حالياً. تابع الأخبار المصوّرة بدلاً من ذلك.</p>`;
    return `<div class="reels-grid">${valid.map((r) => `<div class="reel-card" data-action="article" data-id="${esc(r.newsId)}">
      ${img(r.image, r.title)}
      <span class="reel-play">📰</span>
      <div class="reel-info"><h4>${esc(r.title)}</h4><span>${esc(r.date)} - ${esc(r.time)}</span></div>
    </div>`).join("")}</div>`;
  }

  /* ---------- مصادر رسمية / فيديو قانوني ---------- */
  function officialVideosHTML(limit) {
    const list = (window.KORA_OFFICIAL_VIDEOS || []).slice(0, limit || 6);
    if (!list.length) return "";
    return `<div class="official-grid">${list.map((v) => `<button class="official-card" data-action="official-video" data-id="${esc(v.id)}" data-title="${esc(v.title)}" data-source="${esc(v.source)}" data-source-url="${esc(v.sourceUrl)}" data-kind="${esc(v.kind)}">
      <span class="official-thumb"><img src="${esc(v.thumb)}" alt="${esc(v.title)}" loading="lazy" onerror="koraImgFallback(this)"><span class="official-play">▶</span><span class="official-kind">${esc(v.kind)}</span></span>
      <span class="official-meta"><b>${esc(v.title)}</b><small>${esc(v.source)} · رابط رسمي</small></span>
    </button>`).join("")}</div>`;
  }

  function sourcesHTML() {
    const list = window.KORA_SOURCES || [];
    return `<div class="sources-grid">${list.map((s) => `<article class="source-card card">
      <div class="source-card-head"><span class="source-tag">${esc(s.tag)}</span><h3>${esc(s.name)}</h3></div>
      <p>${esc(s.desc)}</p>
      <div class="source-links"><a class="source-link" href="${safeAttrUrl(s.url)}" target="_blank" rel="noopener noreferrer">زيارة المصدر ↗</a>${s.extra ? `<a class="source-link" href="${safeAttrUrl(s.extraUrl)}" target="_blank" rel="noopener noreferrer">${esc(s.extra)} ↗</a>` : ""}</div>
    </article>`).join("")}</div>`;
  }

  function renderSourcesPage() {
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>المصادر الرسمية</span></div>
        <h1>المصادر الرسمية والفيديو القانوني</h1>
        <p>مصادر تم التحقق منها توفر فيديو رسمياً أو بيانات برخصة مجانية. الموقع لا يضمّن الفيديو ولا يعيد بث مباريات محجوزة الحقوق، بل يحيلك إلى القناة صاحبة الحق.</p></div>
      <section class="section"><a class="source-link" href="#/broadcasters">📺 دليل الناقلين الرسميين — من يملك حقوق بث كل بطولة؟ ↗</a></section>
      <section class="section">${sectionHead("فيديوهات رسمية — روابط خارجية")}
        ${officialVideosHTML(7)}
        <p class="modal-note" style="margin-top:12px">لا نضمّن الفيديو داخل الموقع: بعض الناشرين يمنعون التضمين خارج يوتيوب. اضغط أي بطاقة للانتقال إلى الفيديو على القناة الرسمية صاحبة الحقوق.</p>
      </section>
      <section class="section">${sectionHead("دليل المصادر والتراخيص")}
        ${sourcesHTML()}
      </section>
      <section class="section"><div class="card" style="padding:20px;line-height:2;color:var(--ink-2)">
        <h3 style="margin-top:0">ملاحظة حقوقية</h3>
        <p>«مجاني» لا تعني دائماً «حرّ الحقوق». بعض القنوات الرسمية تسمح بالمشاهدة والتضمين عبر يوتيوب فقط، بينما ترخص ويكيميديا كومنز وOpen-Meteo إعادة الاستخدام مع ذكر المصدر. لا نستخدم أي رابط بث غير موثّق أو غير مصرّح بتضمينه.</p>
        <p>بيانات النتائج من ESPN، والشعارات والتشكيلات وقنوات البث من TheSportsDB (مفتاح مجاني 123)، والطقس من Open-Meteo برخصة CC BY 4.0.</p>
      </div></section>`;
  }

  /* ---------- دليل الناقلين الرسميين (حقوق البث) ---------- */
  function renderBroadcastersPage() {
    const list = window.KORA_BROADCASTERS || [];
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>الناقلون الرسميون</span></div>
        <h1>دليل الناقلين الرسميين وحقوق البث</h1>
        <p>من يملك حقوق بث كل بطولة في منطقتنا؟ ولماذا لا يوجد مصدر واحد لكل المباريات؟</p></div>
      <section class="section"><div class="card rights-note">
        <h3 style="margin-top:0">لماذا لا يوجد «مصدر واحد لكل المباريات»؟</h3>
        <p>لأن حقوق البث مقسّمة بين ناقلين مختلفين حسب <b>البطولة + الدولة + الموسم + باقة الاشتراك</b>: beIN وTOD، وSSC وثمانية، وأبوظبي الرياضية، والرياضية المغربية، وON Sport وغيرها. أي موقع يعدك ببث كل المباريات مجاناً من مصدر واحد هو غالباً موقع غير مرخّص يجمع روابط خارجية متغيرة — ونحن لا نتعامل مع هذه المواقع.</p>
        <p>PHAROKORA وسيط إخباري فقط: نرصد النتائج والأحداث والتغطية النصية، ونرشدك إلى <b>الناقل الرسمي صاحب الحق</b> للمشاهدة الكاملة. لا ننشر أي مادة مقرصنة، ولا نتحمل مسؤولية مواقع لا نملكها أو نديرها.</p>
      </div></section>
      <section class="section">${sectionHead("الناقلون الرسميون في المنطقة")}
        <div class="broadcasters-grid">${list.map((b) => `<article class="broadcaster-card card">
          <div class="broadcaster-head"><h3>${esc(b.name)}</h3><span class="source-tag">${esc(b.region)}</span></div>
          <ul class="broadcaster-comps">${b.comps.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
          <div class="source-links">${b.platforms.map((p) => `<a class="source-link" href="${safeAttrUrl(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.label)} ↗</a>`).join("")}</div>
          <p class="broadcaster-note">${esc(b.note)}</p>
        </article>`).join("")}</div>
      </section>
      <section class="section"><div class="card" style="padding:20px;line-height:2;color:var(--ink-2)">
        <h3 style="margin-top:0">كيف تتابع المباراة بشكل قانوني؟</h3>
        <p>1) افتح <a href="#/matches">صفحة المباريات</a> واختر مباراتك — ستجد القناة الناقلة الرسمية إن كانت متاحة في مصدر البيانات. 2) تابع <b>النقل المباشر النصي دقيقة بدقيقة</b> داخل مركز المباراة مجاناً. 3) للمشاهدة الكاملة، انتقل إلى منصة الناقل الرسمي المذكورة أعلاه عبر اشتراكه. 4) للملخصات والأهداف المجانية، زر <a href="#/sources">صفحة المصادر الرسمية</a>.</p>
        <p class="modal-note">هذا الدليل إرشادي وقد تتغير الحقوق حسب الموسم والاتفاقيات؛ المرجع النهائي هو إعلان الناقل نفسه.</p>
      </div></section>`;
  }

  /* ---------- الدوري المصري الممتاز (TheSportsDB) ---------- */
  const EGY_LEAGUE_ID = "4829";

  async function loadEgyptData() {
    const cached = store.get("egy_v2", null);
    if (cached && Date.now() - cached.at < 6 * 3600e3) {
      state.egyptData = cached.data;
      return cached.data;
    }
    const base = "https://www.thesportsdb.com/api/v1/json/123/";
    /* eventsseason لا يعطي إلا الجولتين الأولى والثانية في المفتاح المجاني،
       لذلك نجلب الجولات 1..10 صراحةً عبر eventsround حتى لا تُفقد 3-8. */
    const roundUrls = Array.from({ length: 10 }, (_, i) =>
      base + "eventsround.php?id=" + EGY_LEAGUE_ID + "&r=" + (i + 1) + "&s=2026-2027");
    const urls = roundUrls.concat([
      base + "eventsnextleague.php?id=" + EGY_LEAGUE_ID,
      base + "eventspastleague.php?id=" + EGY_LEAGUE_ID,
      base + "eventsseason.php?id=" + EGY_LEAGUE_ID + "&s=2026-2027"
    ]);
    const settled = await Promise.allSettled(urls.map((u) => tsdb(u)));
    const all = [];
    settled.forEach((r) => {
      if (r.status === "fulfilled" && r.value && r.value.events) all.push(...r.value.events);
    });
    const seen = new Set();
    const events = all.filter((e) => e && e.idEvent && !seen.has(e.idEvent) && seen.add(e.idEvent));
    const upcoming = events.filter((e) => e.intHomeScore == null || e.intHomeScore === "")
      .sort((a, b) => String(a.strTimestamp || a.dateEvent).localeCompare(String(b.strTimestamp || b.dateEvent)));
    const results = events.filter((e) => e.intHomeScore != null && e.intHomeScore !== "")
      .sort((a, b) => String(b.strTimestamp || b.dateEvent).localeCompare(String(a.strTimestamp || a.dateEvent)));
    const names = [...new Set(events.flatMap((e) => [e.strHomeTeam, e.strAwayTeam]).filter(Boolean))];
    let nameMap = {};
    try {
      if (window.KORA_LIVE && window.KORA_LIVE.translate && names.length) {
        const tr = await window.KORA_LIVE.translate(names);
        names.forEach((n, i) => { nameMap[n] = tr[i] || n; });
      }
    } catch (_) {}
    const rounds = {};
    events.forEach((e) => {
      const r = Number(e.intRound) || 0;
      if (!r) return;
      (rounds[r] = rounds[r] || []).push(e);
    });
    /* لا توجد واجهة هدافين مجانية لهذا الدوري؛ نستخرج الأسماء فقط إن وُجدت في تفاصيل الأهداف */
    const scorers = new Map();
    const addGoals = (details, team) => {
      String(details || "").split(";").forEach((part) => {
        const m = String(part).match(/\d+['"]?\s*(.+)/);
        const who = m && m[1] ? m[1].replace(/\(.*?\)/g, "").trim() : "";
        if (who) scorers.set(who, (scorers.get(who) || 0) + 1);
      });
    };
    events.forEach((e) => { addGoals(e.strHomeGoalDetails, e.strHomeTeam); addGoals(e.strAwayGoalDetails, e.strAwayTeam); });
    const data = {
      upcoming: upcoming.slice(0, 8), results: results.slice(0, 20), rounds: rounds, nameMap: nameMap,
      scorers: [...scorers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([name, goals]) => ({ name: nameMap[name] || name, goals: goals }))
    };
    state.egyptData = data;
    store.set("egy_v2", { at: Date.now(), data: data });
    return data;
  }

  function egyTeamName(data, raw) {
    return (data.nameMap && data.nameMap[raw]) || raw || "فريق";
  }

  function egyDate(e) {
    const d = new Date(e.strTimestamp || e.dateEvent);
    if (isNaN(d)) return e.dateEvent || "";
    const tz = getCity().tz;
    return d.toLocaleDateString("ar-EG", { weekday: "long", day: "numeric", month: "long", timeZone: tz }) + " · " +
      d.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit", timeZone: tz });
  }

  function egyMatchCard(data, e, withScore) {
    const hn = egyTeamName(data, e.strHomeTeam), an = egyTeamName(data, e.strAwayTeam);
    return `<div class="egy-card card">
      <div class="egy-teams">
        <span class="egy-team">${e.strHomeTeamBadge ? `<img src="${esc(e.strHomeTeamBadge)}" alt="شعار ${esc(hn)}" loading="lazy" onerror="koraImgFallback(this)">` : ""}<b>${esc(hn)}</b></span>
        <span class="egy-score">${withScore ? esc(e.intHomeScore) + " - " + esc(e.intAwayScore) : "VS"}</span>
        <span class="egy-team">${e.strAwayTeamBadge ? `<img src="${esc(e.strAwayTeamBadge)}" alt="شعار ${esc(an)}" loading="lazy" onerror="koraImgFallback(this)">` : ""}<b>${esc(an)}</b></span>
      </div>
      <div class="egy-meta"><span>${esc(egyDate(e))}</span>${e.intRound ? `<span>الجولة ${esc(e.intRound)}</span>` : ""}${e.strStatus ? `<span>${esc(e.strStatus === "FT" ? "انتهت" : e.strStatus)}</span>` : ""}</div>
    </div>`;
  }

  async function renderEgyptPage() {
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>الدوري المصري</span></div>
        <h1>الدوري المصري الممتاز</h1>
        <p>مواعيد ونتائج وجولات الدوري المصري — بيانات حية من TheSportsDB</p></div>
      <div id="egyBox"><p class="modal-note">جارٍ جلب بيانات الدوري المصري...</p></div>`;
    const box = document.getElementById("egyBox");
    try {
      const data = await loadEgyptData();
      if (!data.upcoming.length && !data.results.length) throw new Error("empty");
      box.innerHTML = `
        ${data.upcoming.length ? `<section class="section">${sectionHead("المباريات القادمة")}
          <div class="egy-grid">${data.upcoming.map((e) => egyMatchCard(data, e, false)).join("")}</div></section>` : ""}
        ${data.results.length ? `<section class="section">${sectionHead("أحدث النتائج")}
          <div class="egy-grid">${data.results.map((e) => egyMatchCard(data, e, true)).join("")}</div></section>` : ""}
        <section class="section">${sectionHead("جولات الموسم المتاحة")}
          ${Object.keys(data.rounds || {}).length ? `<div class="filter-bar">${Object.keys(data.rounds).sort((a, b) => Number(a) - Number(b)).map((r) => `<a class="filter-btn" href="#/egypt/round/${encodeURIComponent(r)}">الجولة ${num(r)}</a>`).join("")}</div>
          <p class="modal-note">اختر جولة لعرض صفحتها الكاملة.</p>` : `<p class="modal-note">لا تتوفر بيانات جولات مرتبة من مصدر TheSportsDB المجاني لهذا الموسم.</p>`}
          <p class="modal-note">المصدر: TheSportsDB (مفتاح مجاني) — قد لا يغطي الموسم كل الجولات.</p>
        </section>
        <section class="section">${sectionHead("ترتيب الدوري والهدافون")}
          <div id="egyStatsBox"><p class="modal-note">جارٍ جلب الترتيب من TheSportsDB…</p></div>
        </section>
        <section class="section"><div class="card" style="padding:18px;line-height:2;color:var(--ink-2)">
          <p style="margin:0">📺 الناقل المحلي الأبرز للدوري المصري هو <b>ON Sport</b> — <a href="#/broadcasters" data-action="goto-broadcasters">دليل الناقلين الرسميين</a>. البيانات من TheSportsDB (مفتاح مجاني 123) وقد تتأخر بعض الجولات عن التحديث.</p>
        </div></section>`;
      fillEgyptStats();
    } catch (err) {
      console.warn("Egypt league unavailable:", err);
      box.innerHTML = `<div class="empty-state card"><span class="emoji">🇪🇬</span>تعذر جلب بيانات الدوري المصري حالياً. حاول التحديث لاحقاً.</div>`;
    }
  }

  async function renderEgyptRoundPage(round) {
    const r = String(round || "");
    setSEO({ title: "الجولة " + r + " — الدوري المصري", desc: "مباريات ونتائج الجولة " + r + " من الدوري المصري الممتاز على PHAROKORA" });
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/egypt">الدوري المصري</a> ‹ <span>الجولة ${esc(r)}</span></div>
        <h1>الجولة ${esc(r)} — الدوري المصري</h1><p>مباريات الجولة كاملة كما وردت من TheSportsDB</p></div>
      <div id="egyRoundBox"><p class="modal-note">جارٍ جلب مباريات الجولة…</p></div>`;
    let data = currentEgyData();
    if (!data) { try { data = await loadEgyptData(); } catch (_) {} }
    const box = document.getElementById("egyRoundBox");
    if (!box) return;
    const list = (data && data.rounds && data.rounds[r]) || [];
    box.innerHTML = list.length
      ? `<section class="section"><div class="egy-grid">${list.map((e) => egyMatchCard(data, e, e.intHomeScore != null && e.intHomeScore !== "")).join("")}</div></section>`
      : `<div class="empty-state card"><span class="emoji">📭</span>لا تتوفر مباريات لهذه الجولة في المصدر المجاني. <a href="#/egypt">عودة إلى الدوري المصري</a>.</div>`;
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  async function fillEgyptStats() {
    const box = document.getElementById("egyStatsBox");
    if (!box) return;
    try {
      const s = await window.KORA_LIVE.stats("egy");
      const table = (s.table || []).length ? `<div class="table-scroll"><table class="mini-table">
        <thead><tr><th>#</th><th>الفريق</th><th>لعب</th><th>ف</th><th>ت</th><th>خ</th><th>نقاط</th></tr></thead>
        <tbody>${s.table.map((t) => `<tr><td>${num(t.pos)}</td><td>${esc(t.team)}</td><td>${num(t.p)}</td><td>${num(t.w)}</td><td>${num(t.d)}</td><td>${num(t.l)}</td><td><b>${num(t.pts)}</b></td></tr>`).join("")}</tbody></table></div>`
        : `<p class="modal-note">تعذّر تحميل الترتيب من المصدر المجاني.</p>`;
      const data = state.egyptData || {};
      const scorers = (s.scorers || []).length ? s.scorers : (data.scorers || []);
      const scorersHTML = scorers.length ? scorers.map((x, i) => `<div class="rank-row">
        <span class="rank-num">${num(i + 1)}</span><span class="rank-name">${esc(x.name)}</span><span class="rank-val">${num(x.goals)}</span></div>`).join("")
        : `<p class="modal-note">قائمة الهدافين غير متوفرة في واجهة TheSportsDB المجانية لهذا الموسم؛ لا نعرض أرقاماً مختلقة.</p>`;
      box.innerHTML = `<div class="two-col"><div class="card" style="padding:12px">${table}</div>
        <div class="card" style="padding:12px"><h4 style="margin:0 0 8px">الهدافون</h4>${scorersHTML}</div></div>
        <p class="modal-note">${esc(s.note || "الترتيب من TheSportsDB (مفتاح مجاني).")}</p>`;
    } catch (_) {
      box.innerHTML = `<p class="modal-note">تعذّر تحميل ترتيب الدوري المصري حالياً.</p>`;
    }
  }

  function fillEgyptHome() {
    const box = document.getElementById("egyHomeBox");
    if (!box) return;
    /* لا نجلب TheSportsDB من الرئيسية؛ الصفحة وحدها تطلب البيانات عند زيارتها */
    const cached = store.get("egy_v2", null);
    const data = cached && Date.now() - cached.at < 6 * 3600e3 ? cached.data : null;
    const link = `<a class="load-more" href="#/egypt" style="margin-top:10px">كل مباريات الدوري المصري ←</a>`;
    if (!data) {
      box.innerHTML = `<p class="modal-note">تابع مواعيد ونتائج الدوري المصري من صفحة الدوري.</p>` + link;
      return;
    }
    const next = data.upcoming && data.upcoming[0];
    const last = data.results && data.results[0];
    const pick = next || last;
    box.innerHTML = (pick ? egyMatchCard(data, pick, !next) : `<p class="modal-note">لا توجد مباريات متاحة حالياً.</p>`) + link;
  }

  /* ================= صفحات الميزات الجديدة ================= */

  /* --- الملخص اليومي التلقائي --- */
  function briefFacts() {
    const today = D.matches.today || [];
    const live = today.filter((m) => m.status === "live");
    const done = today.filter((m) => m.status === "finished");
    const goals = [];
    const seenGoals = new Set();
    today.forEach((m) => (m.details || []).forEach((d) => {
      if (!/goal|penalty/i.test(String((d.type && d.type.text) || ""))) return;
      const name = (d.athlete && d.athlete.displayName) || "";
      const min = (d.clock && d.clock.displayValue) || "";
      const team = (D.teams[String((d.team || {}).id)] || {}).code || "";
      const key = name + "|" + min + "|" + team;
      if (seenGoals.has(key)) return;
      seenGoals.add(key);
      goals.push({ name, min, team });
    }));
    const scorer = ((state.statsData || D.stats || {}).scorers || [])[0];
    const facts = [
      "عدد مباريات اليوم حسب " + (D.liveMode ? "ESPN" : "البيانات المحلية") + ": " + num(today.length) + "، منها " + num(live.length) + " مباشرة الآن و" + num(done.length) + " انتهت.",
      "الأهداف المسجلة في تغطية اليوم: " + num(goals.length) + ".",
      goals.slice(0, 3).map((g) => (g.min ? g.min + " — " : "") + (g.name || "هدف") + (g.team ? " (" + g.team + ")" : "")).join(" · "),
      scorer ? "هداف الدوري: " + scorer.name + " (" + num(scorer.goals) + " هدف)." : "",
      D.news[0] ? "الخبر الأبرز: " + D.news[0].title : ""
    ].filter(Boolean);
    return facts;
  }

  function briefCacheKey(facts) {
    const day = new Date().toISOString().slice(0, 10);
    const raw = facts.join("|");
    let h = 0;
    for (let i = 0; i < raw.length; i++) h = ((h * 31) + raw.charCodeAt(i)) | 0;
    return day + "_" + (h >>> 0).toString(36);
  }

  function renderBriefPage() {
    const facts = briefFacts();
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>الملخص اليومي</span></div>
        <h1>الملخص اليومي</h1>
        <p>قراءة سريعة لكل ما حدث ويحدث اليوم، مولّدة تلقائياً من البيانات الحية</p></div>
      <section class="section"><div class="brief-card card">
        <div class="brief-head"><span>ملخص تلقائي</span><small>${esc(new Date().toLocaleString("ar-EG"))}</small></div>
        <ul class="brief-list">${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
        <div class="brief-actions">
          <button class="filter-btn" id="copyBrief">نسخ الملخص</button>
        </div>
        <p class="modal-note">هذا الملخص مبني على بيانات ESPN/TheSportsDB ولا يتدخل محرر في صياغته.</p>
      </div></section>
      <section class="section">${sectionHead("أخبار اليوم", "#/news")}<div class="news-grid">${D.news.slice(0, 4).map(newsCard).join("")}</div></section>
      ${adSlotHTML()}`;

    document.getElementById("copyBrief")?.addEventListener("click", async () => {
      const text = ["الملخص اليومي", ...facts].join("\n");
      try { await navigator.clipboard.writeText(text); toast("تم نسخ الملخص."); }
      catch (_) { toast("تعذر النسخ، حدد النص يدويًا."); }
    });
  }

  function briefHomeHTML() {
    const facts = briefFacts().slice(0, 3);
    return `<div class="card brief-home">
      <div class="brief-head"><span>ملخص اليوم</span><a href="#/brief">التفاصيل ←</a></div>
      <ul>${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
    </div>`;
  }

  /* --- مسابقة التوقعات --- */
  function weekKey(d) {
    const x = d ? new Date(d) : new Date();
    const t = new Date(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
    const wk = 1 + Math.round(((t - y) / 864e5 - 3 + ((y.getUTCDay() || 7) + 6) % 7) / 7);
    return t.getUTCFullYear() + "-W" + String(wk).padStart(2, "0");
  }
  const pickOutcome = (p) => typeof p === "string" ? p : (p && p.outcome) || null;

  function settlePredictions() {
    const picks = store.get("predictions", {});
    const awarded = store.get("pred_awarded", []);
    const log = store.get("pred_log", []);
    let gained = 0, awardedChanged = false, logChanged = false;
    Object.keys(picks).forEach((id) => {
      const m = findMatch(id);
      if (!m || m.status !== "finished" || m.hs === "-" || m.as === "-" || awarded.includes(id)) return;
      const p = picks[id];
      const outcome = pickOutcome(p);
      const real = Number(m.hs) > Number(m.as) ? "H" : Number(m.hs) < Number(m.as) ? "A" : "D";
      let pts = 0;
      if (outcome === real) pts += 10;
      if (p && p.hs != null && p.as != null && Number(p.hs) === Number(m.hs) && Number(p.as) === Number(m.as)) pts += 10;
      awarded.push(id);
      awardedChanged = true;
      if (pts) {
        gained += pts;
        log.push({ id: id, week: weekKey(), pts: pts, at: Date.now() });
        logChanged = true;
      }
    });
    if (awardedChanged) store.set("pred_awarded", awarded);
    if (logChanged) store.set("pred_log", log.slice(-800));
    if (gained) store.set("points", getPoints() + gained);
  }

  function predictionScore() {
    const picks = store.get("predictions", {});
    const log = store.get("pred_log", []);
    const wk = weekKey();
    const total = log.reduce((s, x) => s + Number(x.pts || 0), 0);
    const week = log.filter((x) => x.week === wk).reduce((s, x) => s + Number(x.pts || 0), 0);
    return { pts: total, weekPts: week, picks: Object.keys(picks).length, settled: log.length };
  }

  function renderFantasyPage() {
    settlePredictions();
    const picks = store.get("predictions", {});
    /* التوقعات تُغلق بعد انطلاق المباراة: نعرض المباريات القادمة فقط */
    const matches = (D.matches.today || []).filter((m) => m.status === "upcoming").slice(0, 8);
    const score = predictionScore();
    const me = store.get("fantasy_name", "أنت");
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>التوقعات</span></div>
        <h1>مسابقة التوقعات 🎯</h1>
        <p>توقّع الفائز أو النتيجة بالظبط، واجمع النقاط أسبوعياً</p></div>
      <section class="section"><div class="card fantasy-bar">
        <div><span>نقاطك</span><b>${num(score.pts)}</b></div>
        <div><span>هذا الأسبوع</span><b>${num(score.weekPts)}</b></div>
        <div><span>توقعاتك</span><b>${num(score.picks)}</b></div>
        <input id="fantasyName" maxlength="20" value="${esc(me)}" placeholder="اسمك في اللوحة" aria-label="اسمك" />
        <button data-action="fantasy-save">حفظ الاسم</button>
      </div>
      <p class="modal-note" style="margin-top:8px">نقطة الفائز الصحيح = 10 · النتيجة بالظبط = +10 إضافية. كل شيء محلي على جهازك، ويُحسب عند انتهاء المباراة من نفس البيانات المعروضة.</p></section>
      <section class="section">${sectionHead("توقع مباريات اليوم")}
        ${matches.length ? `<div class="predict-grid">${matches.map((m) => {
          const h = D.teams[m.home] || {}, a = D.teams[m.away] || {};
          const raw = picks[m.id];
          const pick = pickOutcome(raw);
          const ex = raw && typeof raw === "object" ? raw : {};
          return `<div class="predict-card card" data-pid="${esc(m.id)}">
            <div class="predict-top"><b>${esc(h.name || m.homeRaw)}</b><span>× ${esc(matchTime(m))}</span><b>${esc(a.name || m.awayRaw)}</b></div>
            <div class="predict-btns">
              ${[["H", "فوز " + (h.code || "1")], ["D", "تعادل"], ["A", "فوز " + (a.code || "2")]].map(([k, label]) =>
                `<button class="predict-btn ${pick === k ? "active" : ""}" data-action="predict" data-id="${esc(m.id)}" data-pick="${k}">${esc(label)}</button>`).join("")}
            </div>
            <div class="predict-exact">
              <span>النتيجة بالظبط:</span>
              <input type="number" min="0" max="20" inputmode="numeric" aria-label="أهداف ${esc(h.name || "الفريق الأول")}" data-side="hs" value="${ex.hs != null ? esc(ex.hs) : ""}" />
              <b>-</b>
              <input type="number" min="0" max="20" inputmode="numeric" aria-label="أهداف ${esc(a.name || "الفريق الثاني")}" data-side="as" value="${ex.as != null ? esc(ex.as) : ""}" />
              <button data-action="predict-score" data-id="${esc(m.id)}">حفظ</button>
            </div>
            <div class="challenge-actions" style="margin:6px 0">
              <button class="source-link" data-action="share-challenge" data-id="${esc(m.id)}" data-pick="${esc(pick || "H")}">⚔️ تحدَّ صديقاً</button>
            </div>
            <small>${esc(m.league)} · التوقع مفتوح حتى انطلاق المباراة</small>
          </div>`;
        }).join("")}</div>` : `<div class="empty-state card"><span class="emoji">📅</span>لا توجد مباريات قادمة مفتوحة للتوقع الآن. المباريات الجارية أو المنتهية لا تقبل توقعات جديدة.</div>`}
      </section>
      <section class="section">${sectionHead("ترتيب هذا الأسبوع (على جهازك)")}
        <div class="card leaderboard">
          <div class="leader-row"><span>1</span><b>${esc(me)}</b><strong>${num(score.weekPts)} نقطة هذا الأسبوع</strong></div>
          <div class="leader-row"><span>—</span><b>الإجمالي</b><strong>${num(score.pts)} نقطة · ${num(score.settled)} توقع محسوب</strong></div>
        </div>
        <p class="modal-note">لا يوجد خادم ألعاب: الترتيب محلي على متصفحك فقط، ولا ندّعي ترتيباً بين زوار آخرين. أضف أصدقاءك بتحدي خاص عند تفعيل الخادم لاحقاً.</p>
      </section>`;
  }

  /* --- الإعدادات والإشعارات --- */
  function renderSettingsPage() {
    const city = getCity();
    const perm = "Notification" in window ? Notification.permission : "unsupported";
    const on = notifyOn();
    let installBtn = "";
    if (window.__koraInstallPrompt) installBtn = `<button class="source-link" data-action="install-app">📲 تثبيت الموقع كتطبيق</button>`;
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>الإعدادات</span></div>
        <h1>الإعدادات والإشعارات 🔔</h1>
        <p>خصّص تجربتك: توقيت المباريات، الإشعارات، وتثبيت الموقع</p></div>
      <section class="section"><div class="settings-grid">
        <div class="card settings-card">
          <h3>☁️ مزامنة بين الأجهزة</h3>
          <p>زامن تحدياتك وأصدقاءك وترتيبك وتوقعاتك بين أجهزتك برمز ربط واحد (بدون حساب).</p>
          <p>رمز الربط: <b id="syncNsShow">${esc(syncNs() || "غير مُفعّل")}</b> ${syncEnabled() ? '· <span style="color:#22c55e">مفعّل</span>' : '· <span style="opacity:.7">غير مفعّل</span>'}</p>
          <div class="source-links" style="gap:8px;flex-wrap:wrap">
            <button class="source-link" data-action="sync-generate">إنشاء رمز ربط</button>
            <button class="source-link" data-action="sync-copy">نسخ الرمز</button>
            <button class="source-link" data-action="sync-pull">سحب من السحابة</button>
            <button class="source-link" data-action="sync-push">رفع للسحابة</button>
          </div>
          <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
            <input id="syncNsInput" type="text" placeholder="ألصق رمز الربط هنا" value="${esc(syncNs())}" style="flex:1;min-width:180px;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink)">
            <button class="source-link" data-action="sync-save">حفظ الرمز</button>
          </div>
          <p class="modal-note">انسخ نفس الرمز على جهازك الآخر ثم اضغط «سحب من السحابة». المزامنة تشمل: التحديات، الأصدقاء، اللقب، النقاط، التوقعات، السلسلة، الفانتازي، الفرق المفضلة.</p>
        </div>
        <div class="card settings-card">
          <h3>📍 توقيت المباريات</h3>
          <p>كل أوقات المباريات تُعرض حسب مدينتك تلقائياً.</p>
          <select id="citySelect" data-action="city-change" aria-label="اختر مدينتك">
            ${CITIES.map((c) => `<option value="${esc(c.key)}" ${c.key === city.key ? "selected" : ""}>${esc(c.label)} (${esc(c.tz)})</option>`).join("")}
          </select>
        </div>
        <div class="card settings-card">
          <h3>🔔 إشعارات المباريات</h3>
          <p>حالة الإذن: <b>${esc(perm === "granted" ? "مسموح" : perm === "denied" ? "مرفوض" : "لم يُطلب بعد")}</b> · التفعيل: <b>${on ? "مفعّل" : "غير مفعّل"}</b></p>
          <p class="modal-note">تنبيه قبل بدء مباريات فرقك المتابَعة بـ ${esc((CFG.notifications || {}).minutesBefore || 15)} دقيقة، وأثناء فتح الموقع.</p>
          <p>إشعارات الخلفية: <b>${esc(webpushStatusText())}</b>${getWorkerUrl() ? "" : " — غير مُعدّة حالياً"}</p>
          ${getWorkerUrl() ? `<button class="source-link" data-action="webpush-toggle">${webpushState === "ready" ? "إلغاء اشتراك الإشعارات" : "تفعيل إشعارات الخلفية"}</button>` : ""}
          <p>FCM في الخلفية: <b>${esc(fcmStatusText())}</b>${fcmConfigured() ? "" : " — غير مُعدّ حالياً"}</p>
          ${fcmToken ? `<p class="modal-note">تم تسجيل هذا الجهاز لاستقبال الإشعارات.</p>` : ""}
          <div class="source-links">
            <button class="source-link" data-action="notify-toggle">${on ? "إيقاف الإشعارات" : "تفعيل الإشعارات"}</button>
            <button class="source-link" data-action="notify-test">إرسال إشعار تجريبي</button>
            ${installBtn}
          </div>
        </div>
        <div class="card settings-card">
          <h3>⚽ مستواك</h3>
          <p>${esc(levelInfo().badge)} <b>${esc(levelInfo().name)}</b> — ${levelInfo().points} نقطة${levelInfo().next ? " · المتبقي للمستوى التالي: " + (levelInfo().next - levelInfo().points) : " · أعلى مستوى!"}</p>
          <a class="source-link" href="#/profile">عرض ملفي الكامل ↗</a>
        </div>
        <div class="card settings-card">
          <h3>🎨 مظهر الموقع</h3>
          <p>الوضع الحالي: <b>${esc(document.documentElement.getAttribute("data-theme") === "dark" ? "ليلي 🌙" : "نهاري ☀️")}</b></p>
          <p class="modal-note">اختر الوضع المريح لعينك؛ سيُحفظ على جهازك تلقائياً.</p>
          <button class="source-link" data-action="theme-toggle">${document.documentElement.getAttribute("data-theme") === "dark" ? "التبديل للوضع النهاري ☀️" : "التبديل للوضع الليلي 🌙"}</button>
        </div>
      </div></section>`;
  }

  /* --- الملف الشخصي --- */
  function renderProfilePage() {
    const lv = levelInfo();
    const favs = getFavs();
    const comments = getComments().filter((c) => c.key.startsWith("news_") || c.key.startsWith("match_"));
    const score = predictionScore();
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>ملفي</span></div>
        <h1>ملفي ونقاطي ⚽</h1><p>ملخص تفاعلك مع PHAROKORA — محفوظ على جهازك</p></div>
      <section class="section"><div class="profile-card card">
        <div class="profile-avatar">${esc(lv.badge)}</div>
        <div><h2>${esc(lv.name)}</h2><p>${lv.points} نقطة${lv.next ? " · " + (lv.next - lv.points) + " نقطة للمستوى التالي" : ""}</p></div>
      </div></section>
      <section class="section"><div class="profile-stats">
        <div class="card"><b>${esc(favs.length)}</b><span>فرق متابَعة</span></div>
        <div class="card"><b>${esc(comments.length)}</b><span>تعليقات</span></div>
        <div class="card"><b>${esc(score.picks)}</b><span>توقعات</span></div>
        <div class="card"><b>${esc(score.pts)}</b><span>نقاط توقعات</span></div>
      </div></section>
      <section class="section">${sectionHead(" كيف تجمع النقاط؟")}
        <div class="card" style="padding:20px;line-height:2;color:var(--ink-2)">
          <p>⭐ متابعة فريق: +2 · 💬 تعليق: +5 · 📊 تصويت في الاستطلاع: +5 · 🏆 اختيار رجل المباراة: +5 · 🎯 توقع صحيح: +10 · 📖 قراءة خبر: +1</p>
          <a class="source-link" href="#/fantasy">العب مسابقة التوقعات ↗</a>
        </div></section>`;
  }

  /* --- لوحة تحكم خفيفة (محلية بالكامل) --- */
  function renderAdminPage() {
    const a = CFG.ads || {};
    const sponsors = store.get("sponsors", []) || [];
    const keys = Object.keys(localStorage).filter((k) => k.indexOf("kora_") === 0).sort();
    const status = (ok) => ok ? `<span class="pill-ok">مفعّل</span>` : `<span class="pill-off">غير مفعّل</span>`;
    const cfg = [
      ["بيانات حية (ESPN)", status(!!D.liveMode)],
      ["إشعارات المتصفح", status(notifyOn())],
      ["Cloudflare Worker", status(!!getWorkerUrl())],
      ["Web Push", status(webpushState === "ready")],
      ["Firebase / FCM", fcmConfigured() ? status(fcmState === "ready") : `<span class="pill-off">بانتظار البيانات</span>`],
      ["واجهة AI", status(!!((CFG.ai || {}).endpoint))],
      ["AdSense", status(!!(a.enabled && a.adsenseClient))],
      ["PWA / Service Worker", status("serviceWorker" in navigator)]
    ];
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>لوحة التحكم</span></div>
        <h1>لوحة التحكم ⚙️</h1><p>نظرة سريعة على حالة الموقع والإعدادات — كل شيء محفوظ على جهازك فقط</p></div>
      <section class="section"><div class="admin-grid">
        <div class="card admin-card"><h3>حالة المصادر والميزات</h3>
          <div class="admin-rows">${cfg.map(([k, v]) => `<div><span>${esc(k)}</span>${v}</div>`).join("")}</div>
        </div>
        <div class="card admin-card"><h3>إحصائيات المحتوى</h3>
          <div class="admin-rows">
            <div><span>مباريات اليوم</span><b>${(D.matches.today || []).length}</b></div>
            <div><span>الأخبار</span><b>${D.news.length}</b></div>
            <div><span>الدوريات</span><b>${Object.keys(D.leagues || {}).length}</b></div>
            <div><span>مفاتيح التخزين المحلي</span><b>${keys.length}</b></div>
            <div><span>الرعاة المحليون</span><b>${sponsors.length}</b></div>
          </div>
        </div>
      </div></section>
      <section class="section"><div class="card admin-card">
        <h3>🗂️ البيانات المحفوظة على الجهاز</h3>
        ${keys.length ? `<div class="cache-list">${keys.map((k) => `<div><code>${esc(k)}</code><small>${(localStorage.getItem(k) || "").length} حرف</small><button data-action="cache-clear" data-key="${esc(k)}">حذف</button></div>`).join("")}</div>`
          : `<p class="modal-note">لا توجد بيانات محفوظة بعد.</p>`}
        <div class="source-links" style="margin-top:12px">
          <button class="source-link" data-action="cache-clear-all">مسح كل الكاش المحلي</button>
          <button class="source-link" data-action="admin-export">تصدير الإعدادات JSON</button>
        </div>
      </div></section>
      <section class="section"><div class="card admin-card">
        <h3>🔌 الربط بالـ Backend والإعلانات</h3>
        <p class="modal-note">تُحفظ هذه الروابط على جهازك فقط. <b>لا تكتب مفاتيح سرية هنا</b> — الروابط ومعرّف المعلن بيانات عامة.</p>
        <div class="admin-form admin-form-2">
          <input id="cfgWorkerUrl" dir="ltr" placeholder="https://yallakora-push.<account>.workers.dev" value="${esc(getWorkerUrl())}" />
          <input id="cfgVapidPublic" dir="ltr" placeholder="VAPID public key" value="${esc(getVapidKey())}" />
          <input id="cfgFunctionsUrl" dir="ltr" placeholder="https://europe-west1-PROJECT.cloudfunctions.net" value="${esc(getFunctionsUrl())}" />
          <input id="cfgAdsClient" dir="ltr" placeholder="ca-pub-XXXXXXXXXXXXXXXX" value="${esc(adCfg().adsenseClient)}" />
          <input id="cfgAdsSlot" dir="ltr" placeholder="معرف مساحة الإعلان" value="${esc(adCfg().adsenseSlot)}" />
        </div>
        <label class="admin-check"><input type="checkbox" id="cfgAdsEnabled" ${adCfg().enabled ? "checked" : ""} /> تفعيل مساحات AdSense</label>
        <div class="source-links" style="margin-top:10px"><button class="source-link" data-action="admin-save-config">حفظ الإعدادات وإعادة التحميل</button></div>
      </div></section>
      <section class="section"><div class="card admin-card">
        <h3>🤝 شركاء الموقع (يظهرون في مساحات الإعلان)</h3>
        <p class="modal-note">أضف راعياً من رابطه الرسمي فقط. تظهر هذه القائمة على جهازك.</p>
        <div class="admin-form">
          <input id="sponsorName" placeholder="اسم الشريك" maxlength="40" />
          <input id="sponsorUrl" placeholder="https://..." dir="ltr" />
          <input id="sponsorLogo" placeholder="رابط الشعار (اختياري)" dir="ltr" />
          <button data-action="sponsor-add">إضافة</button>
        </div>
        ${sponsors.length ? `<div class="cache-list" style="margin-top:12px">${sponsors.map((s, i) => `<div><b>${esc(s.name)}</b><small>${esc(s.url)}</small><button data-action="sponsor-remove" data-index="${i}">حذف</button></div>`).join("")}</div>` : ""}
      </div></section>
      <p class="modal-note">هذه لوحة عرض وإدارة محلية، وليست لوحة تحكم خادم. النشر المركزي وتحليلات الزوار تحتاج استضافة TypeScript/backend أو خدمة تحليلات خارجية.</p>`;
  }

  /* ---------- views ---------- */
  /* ================= أقسام الرئيسية المركّزة ================= */

  function currentEgyData() {
    if (state.egyptData) return state.egyptData;
    const c = store.get("egy_v2", null);
    return c && Date.now() - c.at < 6 * 3600e3 ? c.data : null;
  }
  const EGY_DERBY = /الاهلي|الزمالك/;
  const isDerbyName = (s) => EGY_DERBY.test(normAr(s)) || /^(al ahly|ahly|zamalek)/i.test(String(s || ""));

  function matchesForTeam(me) {
    const out = [];
    ["yesterday", "today", "tomorrow"].forEach((day) => {
      ((D.matches || {})[day] || []).forEach((m) => {
        const h = (D.teams || {})[m.home] || {}, a = (D.teams || {})[m.away] || {};
        if (String(m.home) === String(me.id) || String(m.away) === String(me.id) ||
          normAr(h.name) === normAr(me.name) || normAr(a.name) === normAr(me.name)) {
          out.push({ kind: "espn", m });
        }
      });
    });
    const egy = currentEgyData();
    if (egy) {
      [...(egy.upcoming || []), ...(egy.results || [])].forEach((e) => {
        const hn = egyTeamName(egy, e.strHomeTeam), an = egyTeamName(egy, e.strAwayTeam);
        const match = [hn, an, e.strHomeTeam, e.strAwayTeam].some((x) => normAr(x) === normAr(me.name));
        if (match) out.push({ kind: "egy", e, withScore: e.intHomeScore != null && e.intHomeScore !== "", data: egy });
      });
    }
    return out;
  }

  function teamOptionList() {
    const map = Object.assign({}, SEED_TEAMS, D.teams || {});
    const seen = new Set(), out = [];
    Object.entries(map).forEach(([id, t]) => {
      if (!t || !t.name) return;
      const k = normAr(t.name);
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ id: id, name: t.name });
    });
    const egy = currentEgyData();
    if (egy) {
      [...(egy.upcoming || []), ...(egy.results || [])].forEach((e) => {
        [e.strHomeTeam, e.strAwayTeam].forEach((raw) => {
          const ar = egyTeamName(egy, raw);
          const k = normAr(ar);
          if (!k || seen.has(k)) return;
          seen.add(k);
          out.push({ id: "egy:" + ar, name: ar });
        });
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "ar"));
  }

  function myTeamHTML() {
    const me = store.get("my_team", null);
    if (!me || !me.name) {
      if (Number(store.get("myteam_hide_until", 0)) > Date.now()) return "";
      const choices = teamOptionList();
      if (!choices.length) return "";
      return `<section class="section"><div class="card myteam-card">
        <div class="myteam-head">
          <h2>فريقك مين؟</h2>
          <p>اختر فريقك مرة واحدة، وستجد مبارياته في أول الصفحة — يُحفظ على جهازك فقط.</p>
        </div>
        <div class="myteam-form">
          <select id="myTeamSelect" aria-label="اختر فريقك">
            <option value="">— اختر فريقك —</option>
            ${choices.map((c) => `<option value="${esc(c.id)}" data-name="${esc(c.name)}">${esc(c.name)}</option>`).join("")}
          </select>
          <button data-action="save-myteam">احفظ فريقي</button>
          <button class="ghost-btn" data-action="myteam-later">لاحقًا</button>
        </div>
      </div></section>`;
    }
    const list = matchesForTeam(me);
    return `<section class="section myteam-section">
      ${sectionHead("مباريات " + me.name, "#/team/" + encodeURIComponent(me.id || me.name), "صفحة الفريق")}
      <div class="myteam-bar">
        <span>فريقك: <b>${esc(me.name)}</b></span>
        <button class="ghost-btn" data-action="change-myteam">تغيير</button>
      </div>
      ${list.length
        ? `<div class="strip-scroll">${list.slice(0, 8).map((it) => it.kind === "espn" ? matchCard(it.m) : egyMatchCard(it.data, it.e, it.withScore)).join("")}</div>`
        : `<p class="modal-note">لا توجد مباريات لـ${esc(me.name)} في البيانات المتاحة (أمس/اليوم/غدًا). <a href="#/team/${encodeURIComponent(me.id || me.name)}">افتح صفحة الفريق</a>.</p>`}
    </section>`;
  }

  function derbyMatches() {
    const out = [];
    ["yesterday", "today", "tomorrow"].forEach((day) => {
      ((D.matches || {})[day] || []).forEach((m) => {
        const h = (D.teams || {})[m.home] || {}, a = (D.teams || {})[m.away] || {};
        if (isDerbyName(h.name) || isDerbyName(a.name) || isDerbyName(m.homeRaw) || isDerbyName(m.awayRaw)) {
          out.push({ kind: "espn", m });
        }
      });
    });
    const egy = currentEgyData();
    if (egy) {
      [...(egy.upcoming || []), ...(egy.results || [])].forEach((e) => {
        const hn = egyTeamName(egy, e.strHomeTeam), an = egyTeamName(egy, e.strAwayTeam);
        if ([hn, an, e.strHomeTeam, e.strAwayTeam].some(isDerbyName)) {
          out.push({ kind: "egy", e, withScore: e.intHomeScore != null && e.intHomeScore !== "", data: egy });
        }
      });
    }
    return out.slice(0, 6);
  }

  function derbyHTML() {
    const list = derbyMatches();
    return `<section class="section derby-section">
      ${sectionHead("مباريات الأهلي والزمالك", "#/egypt", "كل الدوري المصري")}
      ${list.length
        ? `<div class="strip-scroll">${list.map((it) => it.kind === "espn" ? matchCard(it.m) : egyMatchCard(it.data, it.e, it.withScore)).join("")}</div>`
        : `<p class="modal-note">لا توجد مباريات للأهلي أو الزمالك في البيانات المتاحة الآن. <a href="#/egypt">افتح صفحة الدوري المصري</a>.</p>`}
    </section>`;
  }

  /* «رقم اليوم» أصلي مشتق من البيانات المعروضة نفسها — لا رقم مُختلق */
  function dailyNumberHTML() {
    const today = ((D.matches || {}).today || []);
    const live = today.filter((m) => m.status === "live");
    const finished = today.filter((m) => m.status === "finished" && m.hs !== "-" && m.as !== "-");
    const goals = finished.reduce((s, m) => s + Number(m.hs) + Number(m.as), 0);
    const total = (m) => Number(m.hs) + Number(m.as);
    const best = finished.slice().sort((a, b) => total(b) - total(a))[0];
    let fact;
    if (live.length) fact = `مباشر الآن: <b>${num(live.length)}</b> ${live.length === 1 ? "مباراة" : "مباريات"} — والنتائج تتحدّث تلقائياً.`;
    else if (finished.length) fact = `سُجّل <b>${num(goals)}</b> هدفاً في <b>${num(finished.length)}</b> ${finished.length === 1 ? "مباراة" : "مباريات"} منتهية حتى الآن اليوم.`;
    else if (today.length) fact = `لدينا <b>${num(today.length)}</b> ${today.length === 1 ? "مباراة" : "مباريات"} اليوم — مواعيدها بتوقيت مدينتك.`;
    else fact = "لا توجد مباريات مسجّلة اليوم في الدوريات المتابعة حالياً.";
    const pick = live[0] || best || today.find((m) => m.status === "upcoming");
    let pickLine = "";
    if (pick) {
      const h = (D.teams || {})[pick.home] || {}, a = (D.teams || {})[pick.away] || {};
      const why = pick.status === "live" ? "مباشرة الآن" : pick.status === "finished" ? "أعلى نتيجة اليوم" : "أقرب موعد اليوم";
      pickLine = `<div class="dn-pick"><span>مباراة تستحق المشاهدة</span><b>${esc(h.name || pick.homeRaw)} × ${esc(a.name || pick.awayRaw)}</b><small>${esc(why)} · ${esc(pick.league || "")}</small></div>`;
    }
    return `<section class="section"><div class="daily-number card">
      <div class="dn-head"><span class="dn-label">رقم اليوم</span><span class="dn-src">من بيانات اليوم المعروضة</span></div>
      <p class="dn-fact">${fact}</p>
      ${pickLine}
      <div class="dn-actions"><button class="ghost-btn" data-action="share-today">شارك مباريات اليوم 📤</button></div>
    </div></section>`;
  }

  function renderHome() {
    const latest = D.news.slice(0, 8);
    const spot = D.news.find((n) => !n.external) || D.news[0] || {};
    view.innerHTML = `
      <h1 class="sr-only">PHAROKORA — أخبار ومباريات ونتائج كرة القدم</h1>
      ${trustBadgeHTML()}
      ${myTeamHTML()}
      ${homeGamifyHTML()}
      <section class="section">${stripHTML(state.homeMatchDay, "homeStrip")}</section>
      ${derbyHTML()}
      ${dailyNumberHTML()}
      <div class="brief-slot">${briefHomeHTML()}</div>
      ${featuredHTML()}
      <section class="section">
        <div class="two-col">
          <div>
            <div class="poll-card" style="margin-bottom:20px">
              <div class="video-spot" data-action="article" data-id="${esc(spot.id || "")}" style="min-height:210px">
                ${img(spot.image, spot.title)}<span class="play-circle">📰</span>
                <div class="video-spot-caption">${esc(spot.title || "")}</div>
              </div>
            </div>
            ${sectionHead("الأخبار", "#/news")}
            <div class="news-grid">${latest.map(newsCard).join("")}</div>
            <a class="load-more" href="#/news">عرض كل الأخبار</a>
          </div>
          <aside>
            ${pollHTML()}
            <div style="height:20px"></div>
            ${liveWidgetHTML()}
            <div style="height:20px"></div>
            <div class="ask-card">
              <h4>من تختار رجل المباراة؟</h4>
              <p>شاركنا رأيك في مباراة اليوم من مركز المباريات</p>
              <button data-action="rate-player" data-id="${esc((D.matches.today[0] || {}).id || "")}">اختر الآن</button>
            </div>
          </aside>
        </div>
      </section>
      <section class="section">
        ${sectionHead("أبرز الأخبار", "#/reels")}
        ${reelsGridHTML(D.reels.slice(0, 4))}
      </section>
      <section class="section">
        <div class="two-col">
          <div>
            ${sectionHead("إحصائيات الدوريات", "#/stats")}
            ${statsHTML()}
          </div>
          <div>
            ${sectionHead("المباريات القادمة", "#/matches")}
            <div class="stats-panel">
              ${(upcomingForLeague(state.statsLeague).length ? upcomingForLeague(state.statsLeague) : ((state.statsData || D.stats || {}).upcoming || [])).map((u) => `<div class="upcoming-row">
                <span class="tm"><span class="team-badge" style="--c1:${safeColor(u.hc)};--c2:#fff">${esc(String(u.home).charAt(0))}</span>${esc(u.home)}</span>
                <span class="when">${esc(cityTime(u.iso, u.time))}</span>
                <span class="tm"><span class="team-badge" style="--c1:${safeColor(u.ac)};--c2:#fff">${esc(String(u.away).charAt(0))}</span>${esc(u.away)}</span>
              </div>`).join("") || `<p class="modal-note">لا توجد مباريات قادمة مسجّلة حالياً.</p>`}
            </div>
          </div>
        </div>
      </section>
      <section class="section">
        ${sectionHead("الدوري المصري — أرض الفراعنة", "#/egypt", "كل المباريات", "egypt")}
        <div id="egyHomeBox"><p class="modal-note">جارٍ جلب بيانات الدوري المصري...</p></div>
      </section>
      <section class="section">
        ${sectionHead("فيديو من مصادر رسمية", "#/sources", "كل المصادر")}
        ${officialVideosHTML(4)}
      </section>
      <section class="section">
        ${sectionHead("أخبار مصوّرة", "#/media")}
        ${mediaGridHTML(D.media.slice(0, 10))}
      </section>
      <section class="section">
        ${sectionHead("كلام في الكورة", "#/news")}
        <div class="news-grid">${D.news.slice(8, 16).map(newsCard).join("")}</div>
        ${adSlotHTML("home")}
      </section>`;
  }

  function renderNewsPage(query) {
    const cats = ["الكل", ...new Set(D.news.map((n) => n.category))];
    const cat = query.get("cat") || state.newsFilter;
    state.newsFilter = cats.includes(cat) ? cat : "الكل";
    const filtered = state.newsFilter === "الكل" ? D.news : D.news.filter((n) => n.category === state.newsFilter);
    const shown = filtered.slice(0, state.newsShown);
    view.innerHTML = `
      <div class="page-head">
        <div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>الأخبار</span></div>
        <h1>الأخبار الرياضية</h1>
        <p>كل المستجدات والنتائج والتحليلات من عالم الكرة</p>
      </div>
      <div class="filter-bar">${cats.map((c) => `<button class="filter-btn ${c === state.newsFilter ? "active" : ""}" data-action="news-filter" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}</div>
      <div class="two-col">
        <div>
          <div class="news-list">${shown.map(newsRow).join("") || `<div class="empty-state card"><span class="emoji">📭</span>لا توجد أخبار في هذا القسم</div>`}</div>
          ${shown.length < filtered.length ? `<button class="load-more" data-action="load-more">المزيد من الأخبار</button>` : ""}
        </div>
        <aside>
          ${sectionHead("الأكثر مشاهدة")}
          <div class="card" style="padding:8px">${D.news.slice(0, 6).map((n, i) => `<div class="news-row" data-action="article" data-id="${n.id}" style="grid-template-columns:22px 1fr;gap:8px;padding:8px;border:0">
            <span class="rank-num">${i + 1}</span><div><h4 style="font-size:12px;font-weight:800;line-height:1.5">${esc(n.title)}</h4><span class="time-meta">${esc(n.time)}</span></div>
          </div>`).join("")}</div>
          <div style="height:20px"></div>
          ${pollHTML()}
        </aside>
      </div>`;
  }

  function renderExternalArticle(n) {
    setSEO({ title: n.title, desc: (n.excerpt || n.title).slice(0, 150), type: "article" });
    const share = [
      ["f", "https://www.facebook.com/sharer/sharer.php?u=" + encodeURIComponent(n.link)],
      ["𝕏", "https://twitter.com/intent/tweet?text=" + encodeURIComponent(n.title) + "&url=" + encodeURIComponent(n.link)]
    ];
    const related = (D.news || []).filter((x) => x.external && x.id !== n.id).slice(0, 6);
    view.innerHTML = `
      <div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/news">الأخبار</a> ‹ <span>${esc(n.source)}</span></div>
      <article class="article-view ext-article">
        <div class="page-head"><h1>${esc(n.title)}</h1>
          <p>${esc(n.date)} · ${esc(n.time)} · المصدر: ${esc(n.source)}</p></div>
        <div class="card" style="padding:22px;line-height:2">
          <p>هذا عنوان خبر منشور لدى <b>${esc(n.source)}</b>، ونعرضه هنا مع رابط المصدر فقط. لا ننسخ نص المقال أو صوره لأن حقوقها محفوظة لأصحابها.</p>
          ${n.excerpt ? `<p class="modal-note">${esc(n.excerpt)}</p>` : ""}
          <a class="source-link" href="${safeAttrUrl(n.link)}" target="_blank" rel="noopener noreferrer">اقرأ الخبر كاملاً في ${esc(n.source)} ↗</a>
          <div class="article-share"><span>مشاركة:</span>${share.map((s) => `<a href="${s[1]}" target="_blank" rel="noopener noreferrer">${s[0]}</a>`).join("")}</div>
        </div>
      </article>
      ${related.length ? `<section class="section"><h2 class="search-section-title">أخبار أخرى</h2><div class="news-list">${related.map(newsRow).join("")}</div></section>` : ""}`;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderArticle(id) {
    const n = (D.news || []).find((x) => x.id === id) || SEED_NEWS.find((x) => x.id === id);
    if (!n) { renderNotFound(id); return; }
    if (n.external) { renderExternalArticle(n); return; }
    const reads = store.get("reads", {});
    const todayKey = new Date().toDateString();
    if (reads[n.id] !== todayKey) {
      reads[n.id] = todayKey;
      store.set("reads", reads);
      store.set("points", getPoints() + 1);
    }
    setSEO({
      title: n.title, desc: n.excerpt || n.body[0], image: n.image, type: "article",
      schema: {
        "@context": "https://schema.org", "@type": "NewsArticle",
        "headline": n.title, "description": n.excerpt || n.body[0],
        "image": n.image ? [n.image] : [], "datePublished": n.date || "",
        "articleSection": n.category, "inLanguage": "ar",
        "publisher": { "@type": "Organization", "name": "PHAROKORA" },
        "mainEntityOfPage": location.href
      }
    });
    const related = D.news.filter((x) => x.category === n.category && x.id !== n.id).slice(0, 4);
    const share = [
      ["f", "https://www.facebook.com/sharer/sharer.php?u=" + encodeURIComponent(location.href)],
      ["𝕏", "https://twitter.com/intent/tweet?text=" + encodeURIComponent(n.title) + "&url=" + encodeURIComponent(location.href)],
      ["●", "https://api.whatsapp.com/send?text=" + encodeURIComponent(n.title + " " + location.href)]
    ];
    view.innerHTML = `
      <div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/news">الأخبار</a> ‹ <span>${esc(n.category)}</span></div>
      <article class="article-view">
        <div class="article-hero">${img(n.image, n.title)}
          <div class="article-hero-inner"><span class="chip dark">${esc(n.category)}</span><h1>${esc(n.title)}</h1>
          <span class="time-meta" style="color:#cbd5e1">${esc(n.date)} - ${esc(n.time)}</span></div>
        </div>
        <div class="article-content">
          <div class="article-meta"><span>📅 ${esc(n.date)}</span><span>🕒 ${esc(n.time)}</span><span>المصدر: ${esc(n.source || "ESPN")}</span></div>
          ${(n.body || []).map((p) => `<p>${esc(p)}</p>`).join("") || `<p class="modal-note">لا يتوفر نص إضافي لدى المصدر. افتح المقال الأصلي للتفاصيل الكاملة.</p>`}
          ${n.link ? `<a class="source-link" href="${safeAttrUrl(n.link)}" target="_blank" rel="noopener noreferrer">اقرأ المقال الأصلي في المصدر ↗</a>` : ""}
          <div class="article-tools"><button class="vote-btn speak-btn" data-action="speak">🔊 استمع للخبر</button><button class="vote-btn" data-action="webshare">🔗 مشاركة سريعة</button></div>
          <div class="article-share"><span>مشاركة:</span>${share.map((s) => `<a href="${s[1]}" target="_blank" rel="noopener noreferrer">${s[0]}</a>`).join("")}</div>
          <section class="article-comments"><h3>آراء القرّاء</h3>${commentsHTML("news_" + n.id)}</section>
          ${adSlotHTML("article")}
        </div>
      </article>
      ${related.length ? `<section class="section related-box">${sectionHead("أخبار ذات صلة", "#/news")}<div class="news-grid">${related.map(newsCard).join("")}</div></section>` : ""}`;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderMatchesPage() {
    applyExtras();
    const days = [["yesterday", "مباريات الأمس"], ["today", "مباريات اليوم"], ["tomorrow", "مباريات الغد"]];
    const favs = getFavs();
    const keep = (m) => !state.showFavorites || favs.includes(String(m.home)) || favs.includes(String(m.away));
    const empty = `<div class="empty-state card"><span class="emoji">⭐</span>لم تتابع أي فريق بعد. افتح مباراة واضغط «متابعة» بجانب الفريق.</div>`;
    view.innerHTML = `
      <div class="page-head">
        <div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>المباريات</span></div>
        <h1>مركز المباريات</h1><p>نتائج ومواعيد كل المباريات في مختلف الدوريات</p>
        <div class="filter-bar"><button class="filter-btn ${state.showFavorites ? "active" : ""}" data-action="fav-filter">⭐ متابعتي ${favs.length ? "(" + favs.length + ")" : ""}</button></div>
      </div>
      <div class="matches-page-grid">
        <div>${days.map(([d, t]) => {
          const list = D.matches[d].filter(keep);
          return `<div class="day-group"><h3>${t}</h3>${list.length
            ? `<div class="strip-scroll">${list.map(matchCard).join("")}</div>`
            : `<p class="modal-note">${state.showFavorites ? "لا توجد مباريات لفرقك المتابعَة في هذا اليوم." : "لا توجد مباريات مسجّلة في هذا اليوم."}</p>`}</div>`;
        }).join("")}${state.showFavorites && !getFavs().length ? empty : ""}</div>
        <aside>${liveWidgetHTML()}<div style="height:20px"></div>${pollHTML()}</aside>
      </div>
      <section class="section">
        <div class="section-head"><h2 class="section-title">بطولات إضافية</h2>${state.extrasData ? "" : `<button class="more-link" data-action="load-extras" ${state.extrasLoading ? "disabled" : ""}>${state.extrasLoading ? "جارٍ التحميل…" : "تحميل مبارياتها"}</button>`}</div>
        ${state.extrasData
          ? (state.extrasData.matches.length
            ? `<p class="modal-note">تمت إضافة ${num(state.extrasData.matches.length)} مباراة من البطولات الإضافية إلى مباريات اليوم أعلاه (المصدر: ESPN).</p>`
            : `<p class="modal-note">لا توجد مباريات في البطولات الإضافية اليوم حسب المصدر.</p>`)
          : `<p class="modal-note">تُحمَّل عند الطلب لتقليل البيانات: البطولات الإضافية (تركيا، البرتغال، هولندا، اليابان، كؤوس، دوري أبطال آسيا…) من ESPN.</p>`}
      </section>`;
  }

  function leagueMainCards() {
    const live = window.KORA_LIVE || {};
    if (live.leagues && live.leagues.length) {
      return live.leagues.map((l) => `<a class="card league-card" href="#/leagues/${encodeURIComponent(l.key)}">
        <span class="league-icon">${l.icon || "🏆"}</span><div><h4>${esc(l.ar)}</h4><small>مباريات · ترتيب · هدافون</small></div></a>`).join("");
    }
    return (D.leagues || []).map((l) => `<div class="card league-card" data-action="league" data-name="${esc(l.name)}">
      <span class="league-icon">${l.icon || "🏆"}</span><div><h4>${esc(l.name)}</h4><small>${esc(l.count || "تابع المباريات")}</small></div></div>`).join("");
  }

  function renderLeagues(query) {
    const live = window.KORA_LIVE || {};
    const extra = live.extraLeagues || [];
    const tsdb = live.tsdbLeagues || [];
    const filter = query.get("league") || "";
    const filtered = filter ? (D.leagues || []).filter((l) => normAr(l.name) === normAr(filter)) : [];
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>دوريات وبطولات</span></div>
        <h1>دوريات وبطولات</h1><p>اختر بطولة لعرض مبارياتها وترتيبها وهدافيها من المصدر المتاح.</p></div>
      ${filter ? `<div class="filter-bar"><a class="filter-btn" href="#/leagues">كل البطولات</a>${filtered.map((l) => `<span class="filter-btn active">${esc(l.name)}</span>`).join("")}</div>` : ""}
      <section class="section"><h2 class="search-section-title">البطولات الرئيسية</h2>
        <div class="league-grid">${leagueMainCards()}</div></section>
      ${extra.length ? `<section class="section"><h2 class="search-section-title">بطولات إضافية (${extra.length})</h2>
        <div class="league-grid">${extra.map((l) => `<a class="card league-card ext-league" href="#/leagues/${encodeURIComponent(l.key)}">
          <span class="league-icon">${l.icon || "🏆"}</span><div><h4>${esc(l.ar)}</h4><small>مباريات · ترتيب</small></div></a>`).join("")}</div></section>` : ""}
      ${tsdb.length ? `<section class="section"><h2 class="search-section-title">دوريات عربية</h2>
        <div class="league-grid">${tsdb.map((l) => `<a class="card league-card ext-league" href="#/leagues/tsdb/${encodeURIComponent(l.id)}">
          <span class="league-icon">${l.icon || "🏆"}</span><div><h4>${esc(l.ar)}</h4><small>تغطية محدودة — TheSportsDB</small></div></a>`).join("")}</div>
        <p class="modal-note">دوريات الإمارات وقطر تُعرض عبر TheSportsDB بمفتاح مجاني، وتغطيتها محدودة (٥ فرق في الجدول ومباريات قليلة). لا نعرض أرقاماً غير متوفرة لدى المصدر.</p></section>` : ""}
      <section class="section" style="margin-top:26px"><a class="source-link" href="#/stats">عرض الترتيب والهدافين لكل البطولات ↗</a></section>`;
  }

  function tsdbMatchRow(e) {
    const score = e.hs != null && e.hs !== "-" ? " · " + esc(e.hs) + "-" + esc(e.as) : "";
    return `<div class="ld-match"><span>${esc(e.homeName)} × ${esc(e.awayName)}</span><small>${esc(e.date || "")} ${esc(e.time || "")}${score}</small></div>`;
  }

  function leagueDetailHTML(board) {
    const matches = board.matches || [];
    const table = board.table || [];
    const scorers = board.scorers || [];
    const tsdb = !!board.tsdb;
    const matchHTML = tsdb
      ? `${(board.next || []).length ? `<h3 class="ld-h">المباريات القادمة</h3><div class="ld-list">${board.next.map(tsdbMatchRow).join("")}</div>` : ""}
         ${(board.past || []).length ? `<h3 class="ld-h">آخر النتائج</h3><div class="ld-list">${board.past.map(tsdbMatchRow).join("")}</div>` : ""}`
      : (matches.length ? `<h3 class="ld-h">مباريات اليوم</h3><div class="strip-scroll">${matches.map(matchCard).join("")}</div>`
        : `<p class="modal-note">لا توجد مباريات لهذه البطولة اليوم في نافذة المصدر (أمس/اليوم/غداً).</p>`);
    const tableHTML = table.length ? `<h3 class="ld-h">الترتيب</h3><div class="table-wrap"><table class="rank-table"><thead><tr><th>#</th><th>الفريق</th><th>لعب</th><th>ف</th><th>ت</th><th>خ</th><th>نقاط</th></tr></thead><tbody>
      ${table.slice(0, 24).map((r) => `<tr><td>${esc(r.pos)}</td><td>${esc(r.team)}</td><td>${esc(r.p)}</td><td>${esc(r.w)}</td><td>${esc(r.d)}</td><td>${esc(r.l)}</td><td><b>${esc(r.pts)}</b></td></tr>`).join("")}
    </tbody></table></div>` : "";
    const scorersHTML = !tsdb && scorers.length ? `<h3 class="ld-h">الهدافون</h3><div class="ld-list">${scorers.slice(0, 10).map((s) => `<div class="rank-row"><span class="rank-name">${esc(s.player || s.name || "لاعب")}<small>${esc(s.team || "")}</small></span><b>${esc(s.goals || s.value || "")}</b></div>`).join("")}</div>` : "";
    return `${board.note ? `<p class="modal-note">${esc(board.note)}</p>` : ""}
      <div class="ld-grid"><div class="card" style="padding:18px">${matchHTML}</div>
      <div class="card" style="padding:18px">${tableHTML || `<p class="modal-note">لا يتوفر جدول ترتيب لهذه البطولة من المصدر المجاني.</p>`}${scorersHTML}</div></div>
      <p class="modal-note">المصدر: ${tsdb ? "TheSportsDB (مفتاح مجاني)" : "ESPN"}.${board.tableNote ? " " + esc(board.tableNote) : ""}</p>`;
  }

  function renderLeagueDetailPage(slug) {
    const live = window.KORA_LIVE || {};
    const all = [...(live.leagues || []), ...(live.extraLeagues || [])];
    const lg = slug.startsWith("tsdb/")
      ? (live.tsdbLeagues || []).find((l) => l.id === slug.slice(5))
      : all.find((l) => l.key === slug);
    if (!lg) { renderNotFound("leagues/" + slug); return; }
    const title = lg.ar;
    setSEO({ title: title, desc: "مباريات وترتيب وهدافو " + title + " من المصادر المتاحة." });
    view.innerHTML = `<div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/leagues">الدوريات</a> ‹ <span>${esc(title)}</span></div>
      <h1>${esc(lg.icon || "")} ${esc(title)}</h1><p>مباريات اليوم والترتيب والهدافون من المصدر المتاح.</p></div>
      <div class="league-detail" id="leagueDetail"><div class="card" style="padding:22px"><p class="modal-note">جارٍ تحميل بيانات ${esc(title)}…</p></div></div>`;
    (async () => {
      let board = null;
      try { board = slug.startsWith("tsdb/") ? await live.tsdbBoard(slug.slice(5)) : await live.leagueBoard(slug); }
      catch (_) { board = null; }
      const box = document.getElementById("leagueDetail");
      if (!box) return;
      if (!board) {
        box.innerHTML = `<div class="card" style="padding:22px"><p class="modal-note">تعذّر تحميل بيانات هذه البطولة الآن. لا نعرض أرقاماً غير مؤكدة؛ حاول التحديث بعد قليل.</p><a class="source-link" href="#/leagues">عودة للبطولات ↗</a></div>`;
        return;
      }
      if (board.teams) D.teams = Object.assign(D.teams || {}, board.teams);
      box.innerHTML = leagueDetailHTML(board);
    })();
  }

  function renderSearchPage(query) {
    const q = query.get("q") || "";
    const term = normAr(q);
    if (term.length < 2) {
      view.innerHTML = `<div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>البحث</span></div>
        <h1>البحث</h1><p>اكتب حرفين على الأقل للبحث في الأخبار والفرق والمباريات.</p></div>
        <div class="empty-state card"><span class="emoji">🔍</span>أدخل كلمة من حرفين أو أكثر في مربع البحث بالأعلى.</div>`;
      return;
    }
    const nameOf = (id) => ((D.teams || {})[id] || (SEED_TEAMS || {})[id] || {}).name || "";
    const allNews = [...(D.news || []), ...SEED_NEWS.filter((s) => !(D.news || []).some((n) => n.id === s.id))];
    const res = allNews.filter((n) => normAr([n.title, n.category, n.excerpt, n.body].join(" ")).includes(term));
    const teams = Object.entries(Object.assign({}, SEED_TEAMS, D.teams || {})).filter(([, t]) => normAr(t.name).includes(term));
    const matches = ["yesterday", "today", "tomorrow"]
      .flatMap((d) => ((D.matches || {})[d] || []))
      .filter((m) => normAr(nameOf(m.home) + " " + nameOf(m.away) + " " + (m.league || "")).includes(term));
    const total = res.length + teams.length + matches.length;
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>البحث</span></div>
        <h1>نتائج البحث عن «${esc(q)}»</h1><p>تم العثور على ${total} نتيجة</p></div>
      ${teams.length ? `<section class="section"><h2 class="search-section-title">الفرق (${teams.length})</h2><div class="league-grid">${teams.slice(0, 8).map(([id, team]) => `<div class="card league-card" data-action="team" data-id="${esc(id)}" data-name="${esc(team.name)}">${badge(team)}<div><h4>${esc(team.name)}</h4><small>${esc(team.code || "فريق")}</small></div></div>`).join("")}</div></section>` : ""}
      ${matches.length ? `<section class="section"><h2 class="search-section-title">المباريات (${matches.length})</h2><div class="strip-scroll">${matches.slice(0, 10).map(matchCard).join("")}</div></section>` : ""}
      <section class="section"><h2 class="search-section-title">الأخبار (${res.length})</h2>
        <div class="news-list">${res.map(newsRow).join("") || `<div class="empty-state card"><span class="emoji">🔍</span>لم نجد نتائج مطابقة</div>`}</div></section>`;
  }

  function renderVideosPage() {
    const vids = window.KORA_OFFICIAL_VIDEOS || [];
    setSEO({ title: "فيديو رسمي", desc: "مقاطع وملخصات من القنوات الرسمية صاحبة الحقوق عبر يوتيوب." });
    view.innerHTML = `<div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>فيديو</span></div>
      <h1>فيديو</h1><p>ملخصات ومقاطع من القنوات الرسمية صاحبة الحقوق. نعرض البطاقة ونحوّلك إلى المصدر — لا نضمّن الفيديو ولا نعيد نشره.</p></div>
      ${vids.length ? `<div class="video-grid">${vids.map((v) => `<a class="card video-card" href="${esc("https://www.youtube.com/watch?v=" + v.id)}" target="_blank" rel="noopener noreferrer">
        <div class="video-thumb"><img src="${safeAttrUrl(v.thumb)}" alt="${esc(v.title)}" loading="lazy" onerror="koraImgFallback(this)"><span class="play-circle">▶</span></div>
        <div class="video-body"><span class="chip">${esc(v.source)} · ${esc(v.kind || "فيديو")}</span><h3>${esc(v.title)}</h3><small>المصدر الرسمي ↗</small></div>
      </a>`).join("")}</div>` : `<div class="empty-state card"><span class="emoji">🎬</span>لا تتوفر مقاطع موثّقة حالياً.</div>`}
      <p class="modal-note">كل الروابط تفتح في يوتيوب على القناة الرسمية. المصادر: FIFA · CAF · UEFA.</p>`;
  }

  function renderSimplePage(key) {
    const pages = {
      media: ["الأخبار المصوّرة", "صور وأخبار من عالم الرياضة من مصادر قانونية", () => mediaGridHTML(D.media)],
      reels: ["أبرز الأخبار", "أبرز الأخبار والمستجدات في تغطية سريعة", () => reelsGridHTML(D.reels)],
      transfers: ["سوق الانتقالات", "الصفقات الموثّقة من المصادر المتاحة", () => {
        const pool = [...(D.news || []), ...SEED_NEWS.filter((s) => !(D.news || []).some((n) => n.id === s.id))];
        const items = pool.filter((n) => /انتقال|صفقة|رحيل|توقيع/i.test(String(n.category) + " " + String(n.title))).slice(0, 8);
        const news = items.length ? `<div class="news-list">${items.map(newsRow).join("")}</div>`
          : `<div class="empty-state card"><span class="emoji">📭</span>لا تتوفر بيانات انتقالات موثّقة من مصادر مجانية حالياً. الأخبار المتعلقة بالصفقات تظهر في صفحة الأخبار.</div>`;
        const links = [
          ["ESPN Transfer Centre", "https://www.espn.com/soccer/transfers/"],
          ["BBC Sport Transfers", "https://www.bbc.com/sport/football/transfers"],
          ["Sky Sports Transfer Centre", "https://www.skysports.com/transfer-centre"]
        ].map(([name, url]) => `<a class="source-link" href="${url}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`).join(" · ");
        return news + `<section class="section"><div class="card" style="padding:16px;line-height:2">
          <b>تابع الانتقالات من مصادرها الرسمية</b><p class="modal-note">نعرض فقط أخباراً واردة من مصادر بيانات متاحة، ولا نخترع صفقات. للمتابعة الكاملة استخدم مراكز الانتقالات الرسمية:</p><div>${links}</div>
        </div></section>`;
      }],
      stats: ["الإحصائيات", "أرقام وترتيبات الدوريات", () => statsHTML()],
      fantasy: ["التوقعات", "دليلك للجولة القادمة", () => `<div class="news-list">${D.news.filter((n) => n.category === "التوقعات").map(newsRow).join("")}</div>`],
      about: ["من نحن", "منصة عربية للإعلام الرياضي", () => `<div class="card" style="padding:24px;line-height:2;color:var(--ink-2)"><p>PHAROKORA منصة رياضية عربية تهدف إلى تقديم أخبار كرة القدم والرياضات الأخرى بصورة سريعة وموثوقة، مع تغطية المباريات والنتائج المباشرة والتحليلات.</p><p>«النقل المباشر» في PHAROKORA هو تغطية نصية لحظية دقيقة بدقيقة — أحداث وأهداف وإحصائيات ومواعيد وأخبار — وليس بالضرورة بثاً مرئياً كاملاً للمباراة. حقوق البث المرئي الكاملة ملك للناقلين الرسميين، ونرشدك إليهم عبر <a href="#/broadcasters">دليل الناقلين الرسميين</a>.</p><p>نسعى إلى توفير تجربة استخدام سهلة على كل الأجهزة، مستقلة وبدون إعلانات مزعجة حالياً، مع محتوى متجدد على مدار اليوم.</p></div>`],
      contact: ["اتصل بنا", "نسمع رأيك دائماً", () => {
        const fb = facebookContactHTML();
        return `<div class="card" style="padding:24px;line-height:2">${fb
          ? `<p>للتواصل المباشر استخدم صفحتنا الرسمية على فيسبوك (Messenger):</p><p>${fb}</p>`
          : `<p>لم تُعلن قناة تواصل رسمية بعد. ستظهر هنا وفي ترويسة الموقع فور تفعيلها.</p>`}<p class="modal-note">لا نعرض بريداً وهمياً أو غير مفعل.</p></div>`;
      }],
      policy: ["سياسة الخصوصية والمحتوى", "كيف نستخدم بياناتك ونحمي الحقوق", () => `<div class="card" style="padding:24px;line-height:2;color:var(--ink-2)"><h3 style="margin-top:0">خصوصيتك</h3><p>نحن نحترم خصوصيتك. ما تدخله من بيانات (مثل بريد الاشتراك أو تفضيلاتك) يُحفظ محلياً على جهازك ولا يُشارك مع أي طرف ثالث. لا نطلب تسجيل حساب، ولا نبيع بياناتك.</p><h3>الإشعارات والموافقة</h3><p>لا نرسل أي إشعار إلا <b>بعد موافقتك</b> من صفحة <a href="#/settings">الإعدادات</a>، ويمكنك إيقافها في أي وقت من نفس الصفحة أو من إعدادات المتصفح.</p><h3>سياسة المحتوى وحقوق النشر</h3><p>لا ننشر أي محتوى إلا بعد التأكد من مصدره، ونرفض المواد المقرصنة. لا نضمّن فيديو داخل الموقع؛ نحيل الزائر إلى القنوات والمنصات الرسمية صاحبة الحقوق عبر روابط خارجية، دون تنزيل أو إعادة بث.</p><p>حقوق البث المرئي الكاملة للمباريات مملوكة للناقلين الرسميين بحسب البطولة والدولة والموسم. الموقع <b>مستقل</b> و<b>غير تابع</b> لأي ناقل أو منصة رياضية، ويعمل كوسيط إخباري يرشدك إلى الناقل الرسمي فقط ولا يبث مباريات محجوزة الحقوق.</p><p>الموقع غير مسؤول عن أي مواقع أو روابط خارجية لا يملكها أو يديرها، بما فيها المواقع التي تنتحل أسماء مشابهة.</p><p>نعرض بيانات النتائج والأحداث من مصادر عامة معلنة في <a href="#/sources">صفحة المصادر</a> مع ذكر الجهة، ولا ندّعي ملكيتها.</p><p class="modal-note">هذه الصفحة توضيح عام وليست استشارة قانونية. أي التزامات تنظيمية محددة تُراجع مع مختص مرخّص بحسب بلد التشغيل.</p></div>`],
      advertise: ["للإعلان معنا", "مساحتك أمام جمهور رياضي واسع", () => {
        const fb = facebookContactHTML();
        return `<div class="card" style="padding:24px;line-height:2"><p>مساحات الإعلان معطّلة حالياً إلى حين تفعيل حساب المعلن الرسمي. لا نعرض معرف إعلان تجريبي.</p>${fb
          ? `<p>للاستفسار التجاري: ${fb}</p>`
          : `<p>للاستفسارات التجارية ستُعلن قناة التواصل الرسمية هنا عند تفعيل الإعلانات.</p>`}</div>`;
      }],
      app: ["تطبيق PHAROKORA", "النسخة القابلة للتثبيت من المتصفح", () => '<div class="card" style="padding:30px;text-align:center"><div style="font-size:50px">⚽</div><h3 style="margin-block:10px">ثبّت الموقع كتطبيق</h3><p style="color:var(--muted)">لا يوجد تطبيق منفصل في Google Play أو App Store حالياً. يمكنك تثبيت هذه البوابة على هاتفك من متصفحك وتفعيل الإشعارات من صفحة الإعدادات.</p>' + (window.__koraInstallPrompt ? '<button class="vote-btn" data-action="pwa-install" style="margin:8px 0">📲 تثبيت التطبيق الآن</button>' : '<p class="modal-note">زر التثبيت يظهر عندما يدعم متصفحك التثبيت. إن لم يظهر، استخدم قائمة المتصفح «إضافة إلى الشاشة الرئيسية».</p>') + '<a class="source-link" href="#/settings">اذهب إلى الإعدادات ↗</a></div>']
    };
    const p = pages[key];
    if (!p) { renderNotFound(key); return; }
    view.innerHTML = `<div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>${esc(p[0])}</span></div>
      <h1>${esc(p[0])}</h1><p>${esc(p[1])}</p></div>${p[2]()}`;
  }

  /* ================= التحديات والأصدقاء والترتيب (محلي أولاً) ================= */
  const dayKey = () => new Date().toISOString().slice(0, 10);
  function myNickname() {
    return store.get("fantasy_name", "") || store.get("nickname", "") || "أنت";
  }
  function bumpStreak() {
    const st = store.get("streak", { count: 0, last: "" }) || { count: 0, last: "" };
    const k = dayKey();
    if (st.last === k) return st;
    const d = new Date(); d.setDate(d.getDate() - 1);
    const y = d.toISOString().slice(0, 10);
    const count = st.last === y ? (Number(st.count) || 0) + 1 : 1;
    const out = { count: count, last: k };
    store.set("streak", out);
    return out;
  }
  function getStreak() {
    const st = store.get("streak", { count: 0, last: "" }) || { count: 0, last: "" };
    return st.last === dayKey() ? Number(st.count) || 0 : 0;
  }
  function getChallenges() { return (store.get("challenges", []) || []).filter((c) => c && c.id); }
  function saveChallenges(list) { store.set("challenges", (list || []).slice(-60)); }
  function getFriends() { return (store.get("friends", []) || []).filter((f) => f && f.name); }
  function saveFriends(list) { store.set("friends", (list || []).slice(-80)); }
  const pickLabel = (k) => k === "H" ? "فوز الأول" : k === "A" ? "فوز الثاني" : "تعادل";
  function challengeURL(matchId, pick) {
    return location.origin + location.pathname + "#/challenge?m=" + encodeURIComponent(matchId || "") + "&pick=" + encodeURIComponent(pick || "H");
  }
  function shareURLWhatsApp(text) {
    return "https://api.whatsapp.com/send?text=" + encodeURIComponent(text);
  }
  function upcomingMatches(n) {
    return ((D.matches || {}).today || []).filter((m) => m.status === "upcoming").slice(0, n || 6);
  }
  function challengeCardHTML(m) {
    const h = (D.teams || {})[m.home] || {}, a = (D.teams || {})[m.away] || {};
    return `<div class="card challenge-card">
      <div class="challenge-teams"><b>${esc(h.name || m.homeRaw || "الفريق الأول")}</b><span>×</span><b>${esc(a.name || m.awayRaw || "الفريق الثاني")}</b></div>
      <small>${esc(m.league || "")} · ${esc(matchTime(m))}</small>
      <div class="challenge-picks">
        ${[["H", "فوز " + (h.code || "1")], ["D", "تعادل"], ["A", "فوز " + (a.code || "2")]].map(([k, label]) =>
          `<button class="predict-btn" data-action="challenge-pick" data-id="${esc(m.id)}" data-pick="${k}">${esc(label)}</button>`).join("")}
      </div>
    </div>`;
  }
  function renderChallengesPage() {
    setSEO({ title: "التحديات اليومية", desc: "اختر توقعك، أنشئ تحدياً، وشارك رابط التحدي مع أصدقائك على PHAROKORA." });
    const list = getChallenges();
    const upcoming = upcomingMatches(6);
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>التحديات</span></div>
        <h1>التحديات اليومية ⚔️</h1>
        <p>اختر توقعك لمباراة، ثم شارك رابط التحدي مع صديق. كل شيء محلي على جهازك حتى تُفعّل المزامنة.</p></div>
      <section class="section"><div class="card streak-banner">
        <div><b>🔥 سلسلة الزيارات: ${num(getStreak())} يوم</b><small>افتح الموقع يومياً واختر تحدياً لتحافظ على السلسلة.</small></div>
        <a class="source-link" href="#/leaderboard">لوحة الترتيب ↗</a>
      </div></section>
      <section class="section">${sectionHead("أنشئ تحدياً من مباراة اليوم")}
        ${upcoming.length ? `<div class="challenge-grid">${upcoming.map(challengeCardHTML).join("")}</div>`
          : `<div class="empty-state card"><span class="emoji">📅</span>لا توجد مباريات قادمة مفتوحة الآن. عُد لاحقاً أو تابع التوقعات.</div>`}
        <p class="modal-note">التحديات تُحفظ على جهازك فقط. المشاركة ترسل رابطاً؛ وعند فتحه يُسجّل التحدي عند صديقك محلياً.</p>
      </section>
      <section class="section">${sectionHead("تحدياتي")}
        ${list.length ? `<div class="card challenge-list">${list.slice().reverse().map((c) => {
          const m = findMatch(c.id) || {};
          const h = (D.teams || {})[m.home] || {}, a = (D.teams || {})[m.away] || {};
          return `<div class="challenge-row">
            <div><b>${esc(h.name || "مباراة")} × ${esc(a.name || "")}</b><small>توقعك: ${esc(pickLabel(c.pick))} · ${esc(c.by || "أنت")}</small></div>
            <div class="challenge-actions">
              <button class="source-link" data-action="challenge-share" data-id="${esc(c.id)}" data-pick="${esc(c.pick)}">مشاركة</button>
              <button class="source-link danger-link" data-action="challenge-remove" data-id="${esc(c.id)}">حذف</button>
            </div>
          </div>`;
        }).join("")}</div>` : `<div class="empty-state card"><span class="emoji">⚔️</span>لا توجد تحديات بعد. اختر توقعاً من الأعلى لإنشاء أول تحدٍ.</div>`}
      </section>`;
  }
  function renderChallengeLanding(query) {
    const id = query.get("m") || "";
    const pick = (query.get("pick") || "H").toUpperCase();
    const m = findMatch(id) || {};
    const h = (D.teams || {})[m.home] || {}, a = (D.teams || {})[m.away] || {};
    setSEO({ title: "قبول تحدي", desc: "اقبل التحدي واختر توقعك على PHAROKORA." });
    const already = getChallenges().some((c) => c.id === id);
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>تحدي</span></div>
        <h1>تحدي مباشر ⚔️</h1><p>${m.id ? "صديقك تحدّاك على هذه المباراة. اختر توقعك واقبل." : "رابط التحدي غير مكتمل أو المباراة غير متاحة حالياً."}</p></div>
      <section class="section"><div class="card challenge-landing">
        ${m.id ? `<div class="challenge-teams"><b>${esc(h.name || m.homeRaw || "الفريق الأول")}</b><span>×</span><b>${esc(a.name || m.awayRaw || "الفريق الثاني")}</b></div>
          <p class="modal-note">${esc(m.league || "")} · ${esc(matchTime(m))}</p>
          <p>توقع صاحب التحدي: <b>${esc(pickLabel(pick))}</b></p>
          <div class="challenge-picks">${["H", "D", "A"].map((k) =>
            `<button class="predict-btn ${k === pick ? "active" : ""}" data-action="challenge-accept" data-id="${esc(id)}" data-pick="${k}">${k === "H" ? "فوز " + esc(h.code || "1") : k === "A" ? "فوز " + esc(a.code || "2") : "تعادل"}</button>`).join("")}</div>
          ${already ? `<p class="modal-note">لديك تحدٍ مسجّل على هذه المباراة بالفعل. اختيارك الجديد سيحدّثه.</p>` : ""}`
        : `<a class="source-link" href="#/challenges">العودة إلى التحديات ↗</a>`}
      </div></section>`;
  }
  function renderFriendsPage() {
    setSEO({ title: "دوري الأصدقاء", desc: "أضف أصدقاءك، شارك رابط الدعوة، وتنافسوا على نقاط التوقعات محلياً." });
    const friends = getFriends();
    const score = predictionScore();
    const me = myNickname();
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>الأصدقاء</span></div>
        <h1>دوري الأصدقاء 👥</h1><p>أضف أصدقاءك على هذا الجهاز، أو شارك رابط الدعوة. المزامنة بين الأجهزة تحتاج خادماً (غير مفعّل).</p></div>
      <section class="section"><div class="card friend-add-card">
        <h3>إضافة صديق</h3>
        <div class="friend-form">
          <input id="friendName" maxlength="24" placeholder="اسم الصديق" aria-label="اسم الصديق" />
          <input id="friendCode" maxlength="12" placeholder="كود الدعوة (اختياري)" aria-label="كود الدعوة" />
          <button class="vote-btn" data-action="friend-add">إضافة</button>
        </div>
        <p class="modal-note">الكود اختياري للتمييز بين الأصدقاء. لا نرسل أي بيانات لأي خادم.</p>
      </div></section>
      <section class="section">${sectionHead("أصدقائي")}
        ${friends.length ? `<div class="card friend-list">${friends.map((f) => `<div class="friend-row">
          <div class="friend-avatar">${esc(String(f.name).trim().charAt(0) || "👤")}</div>
          <div><b>${esc(f.name)}</b><small>${f.code ? "كود: " + esc(f.code) : "بدون كود"} · نقاط: ${num(f.points || 0)}</small></div>
          <button class="source-link danger-link" data-action="friend-remove" data-id="${esc(f.id || f.name)}">حذف</button>
        </div>`).join("")}</div>` : `<div class="empty-state card"><span class="emoji">👥</span>لا يوجد أصدقاء بعد. أضف أول صديق أو شارك رابط الدعوة.</div>`}
      </section>
      <section class="section"><div class="source-links">
        <button class="source-link" data-action="friend-share">📲 دعوة صديق عبر واتساب</button>
        <a class="source-link" href="#/leaderboard">لوحة الترتيب ↗</a>
        <a class="source-link" href="#/challenges">التحديات ↗</a>
      </div>
      <p class="modal-note">أنت: ${esc(me)} · ${num(score.pts)} نقطة إجمالية · ${num(score.weekPts)} هذا الأسبوع.</p></section>`;
  }
  function renderLeaderboardPage() {
    setSEO({ title: "الترتيب", desc: "ترتيبك المحلي مقابل أصدقائك على PHAROKORA حسب نقاط التوقعات." });
    const lv = levelInfo();
    const score = predictionScore();
    const me = myNickname();
    const friends = getFriends();
    const rows = [
      { name: me, points: score.pts, me: true, tag: lv.name },
      ...friends.map((f) => ({ name: f.name, points: Number(f.points) || 0, me: false, tag: f.code ? "صديق · " + f.code : "صديق" }))
    ].sort((a, b) => b.points - a.points);
    const max = Math.max(1, ...rows.map((r) => r.points));
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>الترتيب</span></div>
        <h1>الترتيب 🏆</h1><p>ترتيب محلي على هذا الجهاز: أنت + أصدقاؤك المسجّلون. لا ندّعي ترتيباً بين زوار آخرين.</p></div>
      <section class="section"><div class="card leaderboard-list">
        ${rows.map((r, i) => `<div class="leader-row ${r.me ? "me" : ""}">
          <span>${i + 1}</span>
          <div><b>${esc(r.name)}${r.me ? " (أنت)" : ""}</b><small>${esc(r.tag)}</small>
            <div class="rank-bar"><i style="width:${Math.round((r.points / max) * 100)}%"></i></div></div>
          <strong>${num(r.points)} نقطة</strong>
        </div>`).join("")}
      </div></section>
      <section class="section"><div class="card streak-banner">
        <div><b>🔥 سلسلة زياراتك: ${num(getStreak())} يوم</b><small>${num(score.picks)} توقع · ${num(score.settled)} محسوب · المستوى: ${esc(lv.name)}</small></div>
        <a class="source-link" href="#/fantasy">توقّع الآن ↗</a>
      </div></section>
      <section class="section"><div class="source-links">
        <a class="source-link" href="#/friends">إدارة الأصدقاء ↗</a>
        <a class="source-link" href="#/challenges">التحديات ↗</a>
      </div></section>`;
  }
  function renderOnboarding() {
    setSEO({ title: "ابدأ هنا", desc: "إعداد سريع: اسمك، فريقك، ومدينتك لتحويل التوقيت." });
    const teams = teamOptionList().slice(0, 40);
    const city = getCity();
    const name = myNickname() === "أنت" ? "" : myNickname();
    view.innerHTML = `
      <div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <span>ابدأ</span></div>
        <h1>أهلاً بك في PHAROKORA ⚽</h1><p>ثلاث خطوات سريعة لتخصيص تجربتك. كل شيء يُحفظ على جهازك فقط.</p></div>
      <section class="section"><div class="card onboard-card">
        <label>1) اسمك في اللوحة<input id="onboardName" maxlength="20" value="${esc(name)}" placeholder="مثال: كابتن محمد" /></label>
        <label>2) فريقك المفضل<select id="onboardTeam"><option value="">— اختر فريقاً —</option>${teams.map((t) => `<option value="${esc(t.id)}" data-name="${esc(t.name)}" ${store.get("my_team", {}).id === t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
        <label>3) مدينتك<select id="onboardCity">${CITIES.map((c) => `<option value="${esc(c.key)}" ${c.key === city.key ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select></label>
        <button class="vote-btn" data-action="onboard-save">حفظ والبدء ✓</button>
        <p class="modal-note">لن نطلب بريداً أو حساباً. يمكنك تغيير هذه الإعدادات لاحقاً من صفحة الإعدادات.</p>
      </div></section>`;
  }
  function homeGamifyHTML() {
    const score = predictionScore();
    const streak = getStreak();
    const friends = getFriends();
    const lv = levelInfo();
    const onboard = store.get("onboarded", false);
    return `<section class="section">${onboard ? "" : `<div class="card streak-banner" style="margin-bottom:12px">
      <div><b>أهلاً بك 👋</b><small>أكمل إعدادك السريع (اسمك + فريقك) في 30 ثانية.</small></div>
      <a class="source-link" href="#/onboarding">ابدأ الآن ↗</a>
    </div>`}
    <div class="gamify-grid">
      <a class="card gamify-card" href="#/challenges"><span class="g-ico">⚔️</span><b>تحدي اليوم</b><small>اختر توقعك وشارك التحدي</small></a>
      <a class="card gamify-card" href="#/friends"><span class="g-ico">👥</span><b>دوري الأصدقاء</b><small>${num(friends.length)} صديق · ${num(score.pts)} نقطة</small></a>
      <a class="card gamify-card" href="#/leaderboard"><span class="g-ico">🏆</span><b>الترتيب</b><small>${esc(lv.name)} · 🔥 ${num(streak)} يوم</small></a>
      <a class="card gamify-card" href="#/fantasy"><span class="g-ico">🎯</span><b>التوقعات</b><small>${num(score.picks)} توقع · ${num(score.weekPts)} هذا الأسبوع</small></a>
    </div></section>`;
  }

  function renderNotFound(key) {
    setSEO({ title: "الصفحة غير موجودة", desc: "لم نعثر على الصفحة المطلوبة في PHAROKORA.", noindex: true });
    view.innerHTML = `<div class="empty-state card" style="margin:40px auto;max-width:620px">
      <span class="emoji">🧭</span><h1 style="font-size:22px;margin-block:12px">404 — الصفحة غير موجودة</h1>
      <p>لا توجد صفحة باسم «${esc(location.hash || ("#/" + (key || "")))}» على هذه البوابة.</p>
      <a class="source-link" href="#/">العودة إلى الرئيسية ↗</a>
    </div>`;
  }

  /* ---------- modal ---------- */
  let modalReturnFocus = null;
  let modalFocusTimer = null;
  function stopModalFocusTimer() {
    if (modalFocusTimer) clearInterval(modalFocusTimer);
    modalFocusTimer = null;
  }
  function focusModal() {
    const modal = modalRoot.querySelector(".modal");
    if (!modal) return;
    /* زر الإغلاق عنصر أصلي قابل للتركيز دائماً، حتى لو لم يكن الحاوية جاهزة بعد */
    const target = modal.querySelector('[data-action="modal-close"]') || modal;
    const put = () => { try { target.focus({ preventScroll: true }); } catch (_) { try { target.focus(); } catch (_) {} } };
    put();
    requestAnimationFrame(put);
  }
  /* إذا أعاد المتصفح التركيز إلى البطاقة بعد النقر، نُعيده فوراً إلى النافذة */
  document.addEventListener("focusin", (e) => {
    if (!modalRoot.classList.contains("open")) return;
    if (modalRoot.contains(e.target)) return;
    focusModal();
  });
  function openModal(html, title) {
    stopModalFocusTimer();
    modalReturnFocus = document.activeElement;
    modalRoot.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1"><div class="modal-head"><h3 id="modalTitle">${esc(title || "التفاصيل")}</h3><button data-action="modal-close" aria-label="إغلاق">✕</button></div><div class="modal-body">${html}</div></div>`;
    modalRoot.classList.add("open");
    modalRoot.setAttribute("aria-hidden", "false");
    hardenInteractive(modalRoot);
    focusModal();
    modalFocusTimer = setInterval(() => {
      if (!modalRoot.classList.contains("open")) { stopModalFocusTimer(); return; }
      if (!modalRoot.contains(document.activeElement)) focusModal();
    }, 50);
    initStreamPlayer();
  }
  function closeModal() {
    stopModalFocusTimer();
    modalRoot.classList.remove("open");
    modalRoot.setAttribute("aria-hidden", "true");
    if (modalReturnFocus && modalReturnFocus.focus) modalReturnFocus.focus();
  }
  modalRoot.addEventListener("click", (e) => { if (e.target === modalRoot) closeModal(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modalRoot.classList.contains("open")) { closeModal(); return; }
    if (e.key !== "Tab" || !modalRoot.classList.contains("open")) return;
    const focusable = [...modalRoot.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.hasAttribute("disabled"));
    if (!focusable.length) { e.preventDefault(); return; }
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!modalRoot.contains(document.activeElement)) {
      e.preventDefault(); (e.shiftKey ? last : first).focus(); return;
    }
    if (e.shiftKey && (document.activeElement === first || document.activeElement === modalRoot.querySelector(".modal"))) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus();
    }
  });

  function findMatch(id) {
    for (const d of Object.keys(D.matches)) {
      const m = D.matches[d].find((x) => x.id === id);
      if (m) return m;
    }
    return null;
  }

  function matchExtras(m) {
    const bits = [];
    if (m.weather) {
      bits.push(`<div class="match-extra"><span class="ex-ico">🌡️</span><div class="ex-txt"><b>طقس المباراة</b><span>${esc(m.weather.temp)}° · ${esc(m.weather.desc)} · <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" title="بيانات الطقس برخصة CC BY 4.0">Open-Meteo</a></span></div></div>`);
    }
    if (m.tv) {
      bits.push(`<div class="match-extra">${m.tv.logo ? `<img class="ex-logo" src="${esc(m.tv.logo)}" alt="شعار ${esc(m.tv.channel || "القناة الناقلة")}" loading="lazy" onerror="koraImgFallback(this)">` : `<span class="ex-ico">📺</span>`}<div class="ex-txt"><b>قناة البث الرسمية</b><span>${esc(m.tv.channel || "قناة رسمية")}${m.tv.country ? " · " + esc(m.tv.country) : ""}</span></div></div>`);
    }
    return bits.length ? `<div class="match-extras">${bits.join("")}</div>` : "";
  }

  const POS = (s) => {
    const v = String(s || "");
    if (/goal|keeper/i.test(v)) return "حارس";
    if (/sub/i.test(v)) return "بديل";
    if (/back|defen/i.test(v)) return "مدافع";
    if (/mid|centre|center/i.test(v)) return "خط وسط";
    if (/forward|wing|attack|striker/i.test(v)) return "مهاجم";
    return v;
  };

  async function tsdb(url) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error("HTTP " + r.status);
        return await r.json();
      } catch (e) {
        if (attempt === 1) throw e;
        await new Promise((res) => setTimeout(res, 400));
      }
    }
  }

  async function findLineupEvent(m) {
    const ht = D.teams[m.home] || {}, at = D.teams[m.away] || {};
    const h = String(m.homeRaw || ht.rawName || ht.name || "");
    const a = String(m.awayRaw || at.rawName || at.name || "");
    const queries = [h + " vs " + a, a + " vs " + h, h, a].filter((q) => q.trim());
    for (const q of queries) {
      try {
        const j = await tsdb("https://www.thesportsdb.com/api/v1/json/123/searchevents.php?e=" + encodeURIComponent(q));
        const ev = (j.event || [])[0];
        if (ev && ev.idEvent) return ev;
      } catch (_) {}
    }
    return null;
  }

  function lineupHTML(m, rows) {
    const side = (title, list) => {
      const xi = list.filter((r) => String(r.strSubstitute).toLowerCase() !== "yes");
      const subs = list.filter((r) => String(r.strSubstitute).toLowerCase() === "yes");
      const one = (r) => `<div class="lineup-player">
        ${r.strCutout || r.strThumb ? `<img src="${esc(r.strCutout || r.strThumb)}" alt="صورة ${esc(r.strPlayer || "اللاعب")}" loading="lazy" onerror="koraImgFallback(this)">` : `<span class="lineup-num">${esc(r.intSquadNumber || "—")}</span>`}
        <div><b>${esc(r.strPlayer || "لاعب")}</b><small>${esc(POS(r.strPosition))}${r.intSquadNumber ? " · #" + esc(r.intSquadNumber) : ""}</small></div>
      </div>`;
      return `<div class="lineup-side"><h4>${esc(title)}</h4>
        <div class="lineup-label">التشكيل الأساسي</div>${xi.map(one).join("") || `<p class="modal-note">غير متوفر</p>`}
        <div class="lineup-label">البدلاء</div>${subs.map(one).join("") || `<p class="modal-note">غير متوفر</p>`}
      </div>`;
    };
    return `<div class="lineup-grid">
      ${side((D.teams[m.home] || {}).name || m.homeRaw || "الفريق الأول", rows.filter((r) => String(r.strHome).toLowerCase() === "yes"))}
      ${side((D.teams[m.away] || {}).name || m.awayRaw || "الفريق الثاني", rows.filter((r) => String(r.strHome).toLowerCase() !== "yes"))}
    </div>`;
  }

  async function loadLineup(box, m) {
    const key = "lineup_rows_" + m.id;
    const cached = store.get(key, null);
    if (cached && cached.length) { box.innerHTML = lineupHTML(m, cached); return; }
    box.innerHTML = `<p class="modal-note">جارٍ جلب التشكيلات...</p>`;
    try {
      const ev = await findLineupEvent(m);
      if (!ev) throw new Error("no-event");
      const data = await tsdb("https://www.thesportsdb.com/api/v1/json/123/lookuplineup.php?id=" + encodeURIComponent(ev.idEvent));
      const rows = data.lineup || [];
      if (!rows.length) throw new Error("empty");
      store.set(key, rows);
      box.innerHTML = lineupHTML(m, rows);
    } catch (err) {
      console.warn("Lineup unavailable:", m.id, err);
      box.innerHTML = `<p class="modal-note">التشكيلات غير متوفرة لهذه المباراة في مصدر البيانات حالياً.</p>`;
    }
  }

  /* ---------- النقل المباشر النصي: دقيقة بدقيقة ---------- */
  function commentaryIcon(t) {
    if (/goal|penalty/i.test(t)) return "⚽";
    if (/red/i.test(t)) return "🟥";
    if (/yellow/i.test(t)) return "🟨";
    if (/sub/i.test(t)) return "↔";
    if (/corner/i.test(t)) return "🚩";
    if (/foul/i.test(t)) return "⚠️";
    if (/offside/i.test(t)) return "🚫";
    if (/save/i.test(t)) return "🧤";
    return "•";
  }

  function commentaryHTML(m, data) {
    const head = `<div class="cm-head">
      <span class="cm-live ${m.status === "live" ? "on" : ""}">${m.status === "live" ? "🔴 تغطية حية" : "📝 تغطية نصية"}</span>
      <span class="cm-src">دقيقة بدقيقة · المصدر: ESPN</span>
      ${m.status === "live" ? `<button class="cm-refresh" data-action="commentary-refresh" data-id="${esc(m.id)}">⟳ تحديث</button>` : ""}
    </div>`;
    const tv = data.broadcasts && data.broadcasts.length
      ? `<p class="modal-note">الناقلون المرصودين في مصدر البيانات: ${data.broadcasts.map(esc).join(" · ")} — <a href="#/broadcasters" data-action="goto-broadcasters">دليل الناقلين الرسميين</a></p>`
      : "";
    if (!data.items.length) {
      return head + tv + `<p class="modal-note">التغطية النصية غير متاحة لهذه المباراة حالياً في مصدر البيانات. يمكنك متابعة تبويب «أحداث المباراة» للأهداف والبطاقات.</p>`;
    }
    const rows = data.items.map((x) => `<div class="cm-row ${/goal|penalty/i.test(x.type) ? "is-goal" : ""}">
      <span class="cm-min">${esc(x.min || (x.period ? "ش" + x.period : "—"))}</span>
      <span class="cm-ico">${commentaryIcon(x.type)}</span>
      <p class="cm-text">${esc(x.text)}</p>
    </div>`).join("");
    return head + tv + `<div class="cm-list">${rows}</div>
      <p class="modal-note">أحدث ${data.items.length} تعليقاً · التغطية النصية بديل قانوني عن البث المرئي، وحقوق الفيديو الكاملة للناقل الرسمي.</p>`;
  }

  async function loadCommentary(box, m, force) {
    const key = "commentary_" + m.id;
    const cached = store.get(key, null);
    const ttl = m.status === "live" ? 60e3 : 12 * 3600e3;
    if (!force && cached && Date.now() - cached.at < ttl) {
      box.innerHTML = commentaryHTML(m, cached.data);
      return;
    }
    box.innerHTML = `<p class="modal-note">جارٍ جلب التغطية النصية دقيقة بدقيقة...</p>`;
    const eventId = eventIdOf(m);
    try {
      if (!window.KORA_LIVE || !window.KORA_LIVE.commentary || !m.leagueKey || !eventId) throw new Error("no-source");
      const data = await window.KORA_LIVE.commentary(m.leagueKey, eventId);
      store.set(key, { at: Date.now(), data: data });
      box.innerHTML = commentaryHTML(m, data);
    } catch (err) {
      console.warn("Commentary unavailable:", m.id, err);
      if (cached && cached.data) {
        box.innerHTML = commentaryHTML(m, cached.data) + `<p class="modal-note">تعذر التحديث الآن — يتم عرض آخر نسخة محفوظة.</p>`;
      } else {
        box.innerHTML = `<p class="modal-note">التغطية النصية غير متوفرة لهذه المباراة حالياً. تابع تبويب «أحداث المباراة» أو عد لاحقاً.</p>`;
      }
    }
  }

  function detailsEventsHTML(m, data) {
    const rows = (data.details || []).slice().reverse().slice(0, 30);
    if (!rows.length) return `<p class="modal-note">لا توجد أحداث مسجّلة لهذه المباراة في مصدر ESPN حتى الآن.</p>`;
    return `<div class="mc-event-list">${rows.map((d, i) => {
      const type = String((d.type && d.type.text) || "");
      const label = /penalty/i.test(type) ? "ركلة جزاء" : /goal/i.test(type) ? "هدف" : /red/i.test(type) ? "بطاقة حمراء" : /yellow|card/i.test(type) ? "بطاقة صفراء" : /sub/i.test(type) ? "تبديل" : "حدث";
      const ico = /goal|penalty/i.test(type) ? "⚽" : /red/i.test(type) ? "🟥" : /yellow|card/i.test(type) ? "🟨" : "↔";
      const body = (data.detailTexts && data.detailTexts[i]) || d.shortText || d.text || "";
      const side = (D.teams[String((d.team || {}).id || "")] || {}).code || "";
      return `<div class="mc-event">
        <span class="mc-min">${esc((d.clock && d.clock.displayValue) || "—")}</span>
        <span class="mc-ico">${ico}</span>
        <span class="mc-what"><b>${label}</b><small>${esc(body)}</small></span>
        <span class="mc-side">${esc(side)}</span>
      </div>`;
    }).join("")}</div><p class="modal-note">المصدر: ESPN · قد لا تظهر الأحداث إلا بعد بدء المباراة.</p>`;
  }

  function detailsStatsHTML(m, stats, h, a) {
    const byId = {};
    (stats || []).forEach((t) => { byId[t.teamId] = t.stats || []; });
    const home = byId[String(m.home)] || [];
    const away = byId[String(m.away)] || [];
    const names = [...new Set([...home, ...away].map((s) => s.name))].filter((n) => STAT_LABELS[n]);
    if (!names.length) return `<p class="modal-note">لا تتوفر إحصائيات تفصيلية لهذه المباراة في مصدر البيانات.</p>`;
    const val = (list, name) => {
      const s = list.find((x) => x.name === name);
      return s ? String(s.displayValue != null ? s.displayValue : s.value || "—") : "—";
    };
    return `<div class="mc-stats">
      <div class="mc-stat-head"><span>${esc(h.code || "")}</span><b>إحصائيات المباراة</b><span>${esc(a.code || "")}</span></div>
      ${names.slice(0, 12).map((n) => `<div class="mc-stat-row"><span>${esc(val(home, n))}</span><b>${esc(STAT_LABELS[n])}</b><span>${esc(val(away, n))}</span></div>`).join("")}
    </div><p class="modal-note">المصدر: ESPN boxscore.</p>`;
  }

  function detailsLineupsHTML(m, data, h, a) {
    const teams = (data.lineups || []).filter((l) => l.players && l.players.length);
    if (!teams.length) return `<p class="modal-note">التشكيلات غير متوفرة لهذه المباراة في مصدر ESPN أو TheSportsDB.</p>`;
    return `<div class="lineup-grid">${teams.map((t) => {
      const label = t.teamId === String(m.home) ? (h.name || t.teamName) : t.teamId === String(m.away) ? (a.name || t.teamName) : t.teamName;
      const one = (p) => `<div class="lineup-player"><span>${esc(p.jersey || "")}</span><b>${esc(p.name)}</b><small>${esc(p.pos)}</small></div>`;
      return `<div class="lineup-side"><h4>${esc(label)}</h4>${t.formation ? `<div class="lineup-label">التشكيل ${esc(t.formation)}</div>` : ""}
        <div class="lineup-label">التشكيل الأساسي</div>${t.players.filter((p) => p.starter).map(one).join("") || `<p class="modal-note">غير متوفر</p>`}
        <div class="lineup-label">البدلاء</div>${t.players.filter((p) => !p.starter).map(one).join("") || `<p class="modal-note">غير متوفر</p>`}
      </div>`;
    }).join("")}</div><p class="modal-note">المصدر: ESPN rosters.</p>`;
  }

  async function loadMatchDetails(m) {
    if (!m || !window.KORA_LIVE || !window.KORA_LIVE.summary) return;
    state.detailsPending = state.detailsPending || {};
    if (state.detailsPending[m.id]) return;
    state.detailsPending[m.id] = true;
    const key = "match_details_" + m.id;
    const cached = store.get(key, null);
    const ttl = m.status === "live" ? 2 * 60e3 : 12 * 3600e3;
    let data = cached && Date.now() - cached.at < ttl ? cached.data : null;
    if (!data) {
      try {
        data = await window.KORA_LIVE.summary(m.leagueKey, eventIdOf(m));
        store.set(key, { at: Date.now(), data: data });
      } catch (err) {
        console.warn("Match details unavailable:", m.id, err);
        data = cached ? cached.data : null;
      }
    }
    state.detailsPending[m.id] = false;
    const center = document.querySelector(".match-center");
    if (!center || center.dataset.match !== String(m.id) || !data) return;
    const h = D.teams[m.home] || {}, a = D.teams[m.away] || {};
    const ev = center.querySelector('[data-panel="events"]');
    const st = center.querySelector('[data-panel="stats"]');
    const lu = center.querySelector('[data-panel="lineups"] .lineup-box');
    if (ev) ev.innerHTML = detailsEventsHTML(m, data);
    if (st) st.innerHTML = data.statistics && data.statistics.length
      ? detailsStatsHTML(m, data.statistics, h, a)
      : `<p class="modal-note">لا تتوفر إحصائيات تفصيلية لهذه المباراة في مصدر البيانات.</p>`;
    if (lu) lu.innerHTML = data.lineupAvailable
      ? detailsLineupsHTML(m, data, h, a)
      : `<p class="modal-note">التشكيلات غير متوفرة لهذه المباراة في مصدر البيانات.</p>`;
  }

  function matchCenter(m, h, a) {
    const events = (m.details || []).slice().reverse();
    const typeOf = (d) => String((d.type && d.type.text) || "");
    const labelOf = (s) => /penalty/i.test(s) ? "ركلة جزاء" : /goal/i.test(s) ? "هدف" : /red/i.test(s) ? "بطاقة حمراء" : /yellow|card/i.test(s) ? "بطاقة صفراء" : /substitution|sub/i.test(s) ? "تبديل" : "حدث";
    const iconOf = (s) => /goal|penalty/i.test(s) ? "⚽" : /red/i.test(s) ? "🟥" : /yellow|card/i.test(s) ? "🟨" : "↔";
    const ofSide = (id) => events.filter((d) => String((d.team || {}).id || "") === String(id));
    const count = (id, re) => ofSide(id).filter((d) => re.test(typeOf(d))).length;
    const rows = [
      ["الأهداف", /goal|penalty/i, "⚽"],
      ["بطاقات صفراء", /yellow/i, "🟨"],
      ["بطاقات حمراء", /red/i, "🟥"],
      ["تبديلات", /substitution|sub/i, "↔"]
    ];

    const cacheAt = (store.get("match_details_" + m.id, null) || {}).at;
    const updatedTxt = cacheAt
      ? new Date(cacheAt).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" })
      : "لم تُجلب التفاصيل بعد";
    const summary = `
      <div style="font-size:12px;line-height:2;color:var(--ink-2)">
        <p>الموعد: ${esc(matchTime(m))} · ${esc(getCity().label)}</p>
        <p>الحالة: ${m.status === "live" ? "مباشر الآن" : m.status === "finished" ? "انتهت المباراة" : "لم تبدأ بعد"}</p>
        <p>البطولة: ${esc(m.league)}</p>
      </div>
      <div class="trust-line">
        <span>📡 المصدر: ESPN</span>
        <span>🕒 آخر جلب للتفاصيل: ${esc(updatedTxt)}</span>
        <span>🔄 ${m.status === "live" ? "تحديث الصفحة كل 5 دقائق" : "بيانات ثابتة — تُحدَّث عند إعادة الجلب"}</span>
      </div>
      <p class="modal-note">نعرض فقط ما يصل فعلاً من المصدر. إن غاب التشكيل أو الإحصاء التفصيلي أو الأحداث نعلن ذلك بدل عرض أرقام تقديرية. المباريات المنتهية قد تُعرض من نسخة مخزّنة حتى 12 ساعة.</p>
      ${matchExtras(m)}
      <div class="follow-row">
        <button class="follow-btn ${isFav(m.home) ? "active" : ""}" data-action="follow-team" data-id="${esc(m.home)}" data-name="${esc(h.name)}">${isFav(m.home) ? "⭐ متابَع" : "☆ متابعة"} ${esc(h.code)}</button>
        <button class="follow-btn ${isFav(m.away) ? "active" : ""}" data-action="follow-team" data-id="${esc(m.away)}" data-name="${esc(a.name)}">${isFav(m.away) ? "⭐ متابَع" : "☆ متابعة"} ${esc(a.code)}</button>
      </div>
      <div class="match-tools">
        <button class="vote-btn" data-action="ics" data-id="${esc(m.id)}">📅 أضف إلى تقويمي</button>
        <button class="vote-btn" data-action="card" data-id="${esc(m.id)}">🖼 بطاقة للمشاركة</button>
        <button class="vote-btn" data-action="webshare">🔗 مشاركة</button>
      </div>
      <div class="match-team-links"><a data-action="modal-nav" href="#/team/${esc(m.home)}">صفحة ${esc(h.code)} ↗</a><a data-action="modal-nav" href="#/team/${esc(m.away)}">صفحة ${esc(a.code)} ↗</a></div>
      <button class="vote-btn" data-action="rate-player" data-id="${esc(m.id)}" style="margin-top:14px">اختر رجل المباراة</button>
      ${m.link ? `<a class="vote-btn" style="display:block;text-align:center;margin-top:10px;text-decoration:none" href="${esc(m.link)}" target="_blank" rel="noopener noreferrer">المشاهدة الرسمية / المصدر ↗</a>` : `<p class="modal-note" style="margin-top:10px">المشاهدة الكاملة تخضع لحقوق النقل.</p>`}
      <a class="source-link" style="margin-top:10px" href="#/broadcasters" data-action="goto-broadcasters">📺 دليل الناقلين الرسميين — من يملك حقوق هذه البطولة؟</a>`;

    const eventList = events.length
      ? events.slice(0, 20).map((d) => {
          const ty = typeOf(d);
          const who = (d.athlete && d.athlete.displayName) || (d.text || "").replace(/^Goal\s*[-:]?\s*/i, "");
          return `<div class="mc-event">
            <span class="mc-min">${esc((d.clock && d.clock.displayValue) || "—")}</span>
            <span class="mc-ico">${iconOf(ty)}</span>
            <span class="mc-what"><b>${esc(labelOf(ty))}</b><small>${esc(who)}</small></span>
            <span class="mc-side">${esc((D.teams[String((d.team || {}).id)] || {}).code || "")}</span>
          </div>`;
        }).join("")
      : `<p class="modal-note">لا توجد أحداث متاحة لهذه المباراة بعد. تابع التحديث المباشر.</p>`;

    const stats = `<div class="mc-stats">
      <div class="mc-stat-head"><span>${esc(h.code)}</span><b>إحصائيات الأحداث</b><span>${esc(a.code)}</span></div>
      ${rows.map(([label, re, ico]) => `<div class="mc-stat-row"><span>${count(m.home, re)}</span><b>${ico} ${label}</b><span>${count(m.away, re)}</span></div>`).join("")}
      <div class="mc-stat-row"><span>${ofSide(m.home).length}</span><b>إجمالي الأحداث</b><span>${ofSide(m.away).length}</span></div>
    </div><p class="modal-note" style="margin-top:10px">الإحصائيات محسوبة من أحداث المباراة المتاحة في مصدر البيانات الحي.</p>`;

    return `<div class="match-center" data-match="${esc(m.id)}">
      <div class="mc-tabs" role="tablist">
        <button class="mc-tab active" data-action="match-tab" data-tab="summary">الملخص</button>
        <button class="mc-tab" data-action="match-tab" data-tab="live">النقل المباشر</button>
        <button class="mc-tab" data-action="match-tab" data-tab="events">أحداث المباراة</button>
        <button class="mc-tab" data-action="match-tab" data-tab="stats">الإحصائيات</button>
        <button class="mc-tab" data-action="match-tab" data-tab="lineups">التشكيلات</button>
        <button class="mc-tab" data-action="match-tab" data-tab="comments">آراء القرّاء</button>
      </div>
      <div class="mc-panel active" data-panel="summary">${summary}</div>
      <div class="mc-panel" data-panel="live"><div class="commentary-box" data-match="${esc(m.id)}"><p class="modal-note">اضغط تبويب «النقل المباشر» لجلب التغطية النصية دقيقة بدقيقة.</p></div></div>
      <div class="mc-panel" data-panel="events">${eventList}</div>
      <div class="mc-panel" data-panel="stats">${stats}</div>
      <div class="mc-panel" data-panel="lineups"><div class="lineup-box" data-match="${esc(m.id)}"><p class="modal-note">اضغط تبويب «التشكيلات» لجلب التشكيل من المصدر.</p></div></div>
      <div class="mc-panel" data-panel="comments">${commentsHTML("match_" + m.id)}</div>
    </div>`;
  }

  function matchSEO(m) {
    const h = D.teams[m.home], a = D.teams[m.away];
    const eventSchema = {
      "@context": "https://schema.org", "@type": "SportsEvent",
      "name": h.name + " × " + a.name,
      "eventStatus": "https://schema.org/EventScheduled",
      "eventAttendanceMode": "https://schema.org/OfflineEventAttendanceMode",
      "homeTeam": { "@type": "SportsTeam", "name": h.name },
      "awayTeam": { "@type": "SportsTeam", "name": a.name },
      "location": { "@type": "Place", "name": getCity().label },
      "url": location.href,
      "inLanguage": "ar",
      "description": (m.league || "") + " — النتيجة: " + scoreText(m) + " — بيانات ESPN مع ذكر المصدر."
    };
    if (m.iso && !isNaN(Date.parse(m.iso))) eventSchema.startDate = m.iso;
    setSEO({
      title: h.name + " × " + a.name,
      desc: (m.league || "") + " — " + matchTime(m) + " — النتيجة: " + scoreText(m) + ". التفاصيل من ESPN مع ذكر المصدر.",
      type: "article",
      schema: eventSchema
    });
  }

  function renderMatchPage(id) {
    const m = findMatch(id);
    if (!m) {
      setSEO({ title: "مركز المباراة", desc: "تفاصيل المباراة والأحداث والتشكيل والتغطية النصية." });
      view.innerHTML = `<div class="page-head"><div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/matches">المباريات</a> ‹ <span>مركز المباراة</span></div><h1>مركز المباراة</h1></div>
        <div class="card" style="padding:24px"><p class="modal-note">هذه المباراة غير متاحة في نافذة البيانات الحالية (أمس/اليوم/غداً) أو انتهت قبل ذلك. لا نعرض تفاصيل غير مؤكدة. <a href="#/matches">تصفّح المباريات المتاحة</a>.</p></div>`;
      return;
    }
    const h = D.teams[m.home], a = D.teams[m.away];
    matchSEO(m);
    view.innerHTML = `<div class="page-head">
        <div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/matches">المباريات</a> ‹ <span>${esc(m.league)}</span></div>
        <h1>${esc(h.name)} × ${esc(a.name)}</h1>
        <p>${esc(matchTime(m))} · ${esc(getCity().label)} · النتيجة: ${esc(scoreText(m))}</p>
      </div>
      <div class="card" style="padding:16px">${matchCenter(m, h, a)}</div>`;
    loadMatchDetails(m);
  }

  function showMatch(id) {
    const m = findMatch(id);
    if (!m) return;
    const h = D.teams[m.home], a = D.teams[m.away];
    matchSEO(m);
    openModal(`
      ${streamEmbed(m.streamUrl) || img(D.IMG.match1, "المباراة", "modal-hero")}
      <div style="font-size:12px;color:var(--muted);font-weight:800;margin-bottom:10px">${esc(m.league)}</div>
      <div class="modal-match-score">
        <div class="tm">${badge(h)}<span>${esc(h.name)}</span></div>
        <div class="scarab">${esc(scoreText(m))}</div>
        <div class="tm">${badge(a)}<span>${esc(a.name)}</span></div>
      </div>
      ${matchCenter(m, h, a)}`, "مركز المباراة");
    loadMatchDetails(m);
  }

  function showOfficialVideo(v) {
    if (!v || !v.id) return;
    const url = safeAttrUrl(v.sourceUrl || ("https://www.youtube.com/watch?v=" + encodeURIComponent(v.id)));
    openModal(`
      ${v.thumb ? `<img src="${safeAttrUrl(v.thumb)}" alt="صورة من ${esc(v.source || "المصدر الرسمي")}" style="width:100%;border-radius:11px;display:block" loading="lazy" onerror="koraImgFallback(this)">` : ""}
      <h3 style="font-size:15px;font-weight:800;margin-top:12px">${esc(v.title)}</h3>
      <p class="modal-note">${esc(v.source || "القناة الرسمية")} · ${esc(v.kind || "فيديو رسمي")}. لا نضمّن الفيديو داخل الموقع احتراماً لقيود الناشر؛ شاهده على القناة الرسمية.</p>
      <a class="source-link" href="${url}" target="_blank" rel="noopener noreferrer">فتح الفيديو على القناة الرسمية ↗</a>`, "فيديو رسمي");
  }

  function showRate(matchId) {
    const id = matchId ||
      (D.matches.today[0] && D.matches.today[0].id) ||
      (D.matches.yesterday[0] && D.matches.yesterday[0].id) ||
      (D.matches.tomorrow[0] && D.matches.tomorrow[0].id);
    const m = id ? findMatch(id) : null;
    const cached = m ? store.get("match_details_" + m.id, null) : null;
    const lineups = (cached && cached.data && cached.data.lineups) || [];
    const all = [], starters = [];
    lineups.forEach((t) => (t.players || []).forEach((p) => {
      if (!p || !p.name) return;
      all.push(p.name);
      if (p.starter) starters.push(p.name);
    }));
    const names = [...new Set(starters.length ? starters : all)];
    const title = m ? ((D.teams[m.home] || {}).name || "") + " × " + ((D.teams[m.away] || {}).name || "") : "";
    if (!names.length) {
      openModal(`<p class="modal-note">التشكيل غير متاح من المصدر لهذه المباراة بعد، لذلك لا نعرض قائمة لاعبين غير حقيقية. افتح مركز المباراة ثم تبويب «التشكيلات» أولاً، وبعد تحميلها أعد المحاولة.</p>`, "رجل المباراة");
      return;
    }
    const key = "motm_" + (m ? m.id : "general");
    const saved = store.get(key, null);
    openModal(`<p style="font-size:13px;font-weight:700;margin-bottom:12px">من تختار كأفضل لاعب في المباراة؟${title ? ` <span style="color:var(--muted);font-weight:600">${esc(title)}</span>` : ""}</p>
      <div class="rating-options">${names.map((p) => `<button data-action="rate-save" data-name="${esc(p)}" data-match="${esc(m ? m.id : "general")}" class="${saved === p ? "selected" : ""}">${esc(p)}</button>`).join("")}</div>
      <p class="modal-note" id="rateNote">${saved ? "اختيارك الحالي: " + esc(saved) : "اختر لاعباً واحداً من التشكيل المتاح"}</p>`, "رجل المباراة");
  }

  /* ---------- شريط الدوريات السريع + لوحة النتائج (مقارنة بالموقعات العالمية) ---------- */
  /* ---------- ميزات إضافية: تقويم، بطاقة مشاركة، استماع، صفحة فريق ---------- */
  function downloadICS(id) {
    const m = findMatch(id);
    if (!m || !m.iso || isNaN(Date.parse(m.iso))) { toast("الموعد غير معروف لإضافته للتقويم"); return; }
    const h = ((D.teams[m.home] || {}).name) || "الفريق الأول";
    const a = ((D.teams[m.away] || {}).name) || "الفريق الثاني";
    const fmt = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const clean = (s) => String(s).replace(/\\/g, "\\\\").replace(/,/g, "\\,").replace(/;/g, "\\;").replace(/\r?\n/g, "\\n");
    const start = new Date(m.iso);
    const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);
    const ics = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PHAROKORA//AR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
      "BEGIN:VEVENT", "UID:" + String(m.id || "match").replace(/[^\w-]/g, "") + "@PHAROKORA",
      "DTSTAMP:" + fmt(new Date()), "DTSTART:" + fmt(start), "DTEND:" + fmt(end),
      "SUMMARY:" + clean(h + " × " + a),
      "DESCRIPTION:" + clean(String(m.league || "") + " — أضيفت من PHAROKORA"),
      "LOCATION:" + clean(m.league || ""), "END:VEVENT", "END:VCALENDAR"
    ].join("\r\n");
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "PHAROKORA-" + String(m.id || "match").replace(/[^\w-]/g, "") + ".ics";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    toast("تم تنزيل المباراة إلى التقويم 📅");
    award(3, "إضافة مباراة للتقويم");
  }

  /* ---------- مشاركة الصور: نافذة المشاركة الأصلية (واتساب) ثم تنزيل كبديل ---------- */
  function canvasToBlob(c) {
    return new Promise((resolve) => {
      try { c.toBlob((b) => resolve(b), "image/png"); } catch (_) { resolve(null); }
    });
  }
  async function shareCanvas(c, filename, text) {
    try {
      const blob = await canvasToBlob(c);
      if (blob && navigator.canShare) {
        const file = new File([blob], filename, { type: "image/png" });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: "PHAROKORA", text: text });
          toast("تم فتح نافذة المشاركة 📤");
          return;
        }
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
    const link = document.createElement("a");
    link.href = c.toDataURL("image/png");
    link.download = filename;
    link.click();
    toast("تم تنزيل الصورة — شاركها على واتساب 🖼");
  }
  function cardBase(c) {
    const x = c.getContext("2d");
    const g = x.createLinearGradient(0, 0, c.width, c.height);
    g.addColorStop(0, "#0f172a"); g.addColorStop(1, "#0e7490");
    x.fillStyle = g; x.fillRect(0, 0, c.width, c.height);
    x.direction = "rtl"; x.textAlign = "right";
    x.fillStyle = "#67e8f9"; x.font = "bold 24px Cairo, Arial";
    x.fillText("PHAROKORA ⚽", c.width - 40, 54);
    return x;
  }

  function shareMatchCard(id) {
    const m = findMatch(id);
    if (!m) { toast("تعذّر إنشاء البطاقة"); return; }
    const h = ((D.teams[m.home] || {}).name) || "الفريق الأول";
    const a = ((D.teams[m.away] || {}).name) || "الفريق الثاني";
    const c = document.createElement("canvas"); c.width = 720; c.height = 400;
    const x = cardBase(c);
    x.fillStyle = "#ffffff"; x.font = "bold 22px Cairo, Arial";
    x.fillText(String(m.league || ""), 680, 96);
    x.font = "bold 42px Cairo, Arial";
    x.fillText(h, 680, 180);
    x.fillText(a, 680, 240);
    x.fillStyle = "#5eead4"; x.font = "bold 70px Arial"; x.textAlign = "center";
    x.fillText((m.hs === "-" ? "–" : m.hs) + "  :  " + (m.as === "-" ? "–" : m.as), 360, 225);
    x.fillStyle = "#cbd5e1"; x.font = "20px Cairo, Arial"; x.textAlign = "right";
    x.fillText(matchTime(m) + " · " + getCity().label, 680, 330);
    x.fillText(location.host || "PHAROKORA", 680, 370);
    shareCanvas(c, "PHAROKORA-card-" + String(m.id || "match").replace(/[^\w-]/g, "") + ".png",
      h + " × " + a + " — " + matchTime(m));
    award(3, "مشاركة بطاقة مباراة");
  }

  /* صورة مباريات اليوم — تُبنى من البيانات المعروضة نفسها، لا من أرقام مخترعة */
  function shareToday() {
    const today = ((D.matches || {}).today || []).slice(0, 6);
    if (!today.length) { toast("لا توجد مباريات اليوم للمشاركة"); return; }
    const c = document.createElement("canvas");
    c.width = 720; c.height = 200 + today.length * 58;
    const x = cardBase(c);
    x.fillStyle = "#ffffff"; x.font = "bold 30px Cairo, Arial";
    x.fillText("مباريات اليوم", 680, 100);
    x.fillStyle = "#cbd5e1"; x.font = "16px Cairo, Arial";
    x.fillText(new Date().toLocaleDateString("ar-EG", { weekday: "long", day: "numeric", month: "long", timeZone: getCity().tz }), 680, 130);
    let y = 176;
    today.forEach((m) => {
      const h = (D.teams || {})[m.home] || {}, a = (D.teams || {})[m.away] || {};
      x.textAlign = "right"; x.fillStyle = "#ffffff"; x.font = "bold 20px Cairo, Arial";
      x.fillText(h.name || m.homeRaw || "الأول", 680, y);
      x.textAlign = "center"; x.fillStyle = "#5eead4"; x.font = "bold 22px Arial";
      x.fillText(scoreText(m), 360, y);
      x.textAlign = "left"; x.fillStyle = "#ffffff"; x.font = "bold 20px Cairo, Arial";
      x.fillText(a.name || m.awayRaw || "الثاني", 40, y);
      x.textAlign = "right"; x.fillStyle = "#94a3b8"; x.font = "13px Cairo, Arial";
      x.fillText(String(m.league || "") + " · " + matchTime(m), 680, y + 20);
      y += 58;
    });
    x.textAlign = "center"; x.fillStyle = "#cbd5e1"; x.font = "16px Cairo, Arial";
    x.fillText(location.host || "PHAROKORA", 360, c.height - 16);
    shareCanvas(c, "PHAROKORA-today.png", "مباريات اليوم على PHAROKORA");
  }

  let speakingEl = null;
  function speakText(text, btn) {
    if (!("speechSynthesis" in window)) { toast("متصفحك لا يدعم القراءة الصوتية"); return; }
    if (speakingEl) {
      window.speechSynthesis.cancel(); speakingEl = null;
      document.querySelectorAll("[data-action='speak']").forEach((b) => { b.textContent = "🔊 استمع للخبر"; });
      return;
    }
    const clean = String(text || "").replace(/([.!?؟])\s+/g, "$1\n").split("\n").filter((s) => s.trim()).slice(0, 10).join(" ");
    if (!clean.trim()) { toast("لا يوجد نص لقراءته"); return; }
    const u = new SpeechSynthesisUtterance(clean.slice(0, 1800));
    const voices = window.speechSynthesis.getVoices() || [];
    u.voice = voices.find((v) => /^ar/i.test(v.lang)) || voices.find((v) => /ar/i.test(v.lang)) || null;
    u.lang = u.voice ? u.voice.lang : "ar-SA";
    u.rate = 0.95;
    const reset = () => { speakingEl = null; if (btn) btn.textContent = "🔊 استمع للخبر"; };
    u.onend = reset; u.onerror = reset;
    speakingEl = btn || document.body;
    if (btn) btn.textContent = "⏹ إيقاف الاستماع";
    window.speechSynthesis.speak(u);
  }

  async function renderEgyTeamPage(name) {
    const nm = String(name || "");
    setSEO({ title: nm + " — الدوري المصري", desc: "مباريات ونتائج " + nm + " في الدوري المصري على PHAROKORA", schema: { "@context": "https://schema.org", "@type": "SportsTeam", name: nm, url: location.href } });
    view.innerHTML = `
      <div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/egypt">الدوري المصري</a> ‹ <span>${esc(nm)}</span></div>
      <div class="page-head team-hero">
        <span class="team-badge" style="--c1:#0f766e;--c2:#fff">🇪🇬</span>
        <div><h1>${esc(nm)}</h1><p class="modal-note">الدوري المصري الممتاز · المصدر TheSportsDB</p></div>
      </div>
      <div id="egyTeamBox"><p class="modal-note">جارٍ جلب مباريات ${esc(nm)}…</p></div>`;
    window.scrollTo({ top: 0, behavior: "auto" });
    let data = currentEgyData();
    if (!data) { try { data = await loadEgyptData(); } catch (_) {} }
    const box = document.getElementById("egyTeamBox");
    if (!box) return;
    if (!data) { box.innerHTML = `<div class="empty-state card"><span class="emoji">🇪🇬</span>تعذّر جلب بيانات الدوري المصري حالياً. <a href="#/egypt">افتح صفحة الدوري</a>.</div>`; return; }
    const all = [];
    Object.keys(data.rounds || {}).forEach((r) => (data.rounds[r] || []).forEach((e) => all.push(e)));
    [...(data.upcoming || []), ...(data.results || [])].forEach((e) => all.push(e));
    const seen = new Set(), uniq = [];
    all.forEach((e) => { if (e && e.idEvent && !seen.has(e.idEvent)) { seen.add(e.idEvent); uniq.push(e); } });
    const mine = uniq.filter((e) => [egyTeamName(data, e.strHomeTeam), egyTeamName(data, e.strAwayTeam), e.strHomeTeam, e.strAwayTeam]
      .some((x) => normAr(x) === normAr(nm)));
    const played = mine.filter((e) => e.intHomeScore != null && e.intHomeScore !== "")
      .sort((a, b) => String(b.strTimestamp || b.dateEvent).localeCompare(String(a.strTimestamp || a.dateEvent)));
    const next = mine.filter((e) => e.intHomeScore == null || e.intHomeScore === "")
      .sort((a, b) => String(a.strTimestamp || a.dateEvent).localeCompare(String(b.strTimestamp || b.dateEvent)));
    box.innerHTML = `
      ${next.length ? `<section class="section">${sectionHead("المباريات القادمة")}<div class="egy-grid">${next.slice(0, 4).map((e) => egyMatchCard(data, e, false)).join("")}</div></section>` : ""}
      ${played.length ? `<section class="section">${sectionHead("آخر 5 مباريات")}<div class="egy-grid">${played.slice(0, 5).map((e) => egyMatchCard(data, e, true)).join("")}</div></section>` : ""}
      ${(!next.length && !played.length) ? `<div class="empty-state card"><span class="emoji">📭</span>لا توجد مباريات مسجّلة لهذا الفريق في البيانات المتاحة حالياً.</div>` : ""}
      <p class="modal-note">قد لا يغطي مفتاح TheSportsDB المجاني كل الجولات؛ لا نعرض نتائج غير موثّقة.</p>`;
  }

  function renderTeamPage(id) {
    const key = String(id || "");
    if (key.indexOf("egy:") === 0) { renderEgyTeamPage(key.slice(4)); return; }
    const entry = Object.entries(D.teams || {}).find(([k, t]) => k === key || t.name === key || t.rawName === key);
    if (!entry) {
      if (teamOptionList().some((o) => normAr(o.name) === normAr(key))) { renderEgyTeamPage(key); return; }
      renderNotFound(key); return;
    }
    const teamId = entry[0], team = entry[1], name = team.name || "فريق";
    const matches = ["yesterday", "today", "tomorrow"]
      .flatMap((d) => ((D.matches || {})[d] || []).filter((m) => String(m.home) === teamId || String(m.away) === teamId))
      .sort((a, b) => String(a.iso || "").localeCompare(String(b.iso || "")));
    const row = ((state.statsData || D.stats || {}).table || []).find((r) => r.team === name || r.code === team.code);
    const news = (D.news || []).filter((n) => (n.title + " " + n.excerpt).toLowerCase().includes(name.toLowerCase())).slice(0, 6);
    const egy = currentEgyData();
    const egyMine = [];
    if (egy) {
      const seenE = new Set();
      const pushE = (e) => {
        if (!e || !e.idEvent || seenE.has(e.idEvent)) return;
        const names = [egyTeamName(egy, e.strHomeTeam), egyTeamName(egy, e.strAwayTeam), e.strHomeTeam, e.strAwayTeam];
        if (!names.some((x) => normAr(x) === normAr(name))) return;
        seenE.add(e.idEvent); egyMine.push(e);
      };
      Object.keys(egy.rounds || {}).forEach((r) => (egy.rounds[r] || []).forEach(pushE));
      [...(egy.upcoming || []), ...(egy.results || [])].forEach(pushE);
      egyMine.sort((a, b) => String(a.strTimestamp || a.dateEvent).localeCompare(String(b.strTimestamp || b.dateEvent)));
    }
    const egyHasScore = (e) => e.intHomeScore != null && e.intHomeScore !== "";
    setSEO({ title: name + " — الفريق", desc: "مباريات ونتائج وأخبار فريق " + name + " على PHAROKORA", schema: { "@context": "https://schema.org", "@type": "SportsTeam", name: name, url: location.href } });
    view.innerHTML = `
      <div class="breadcrumb"><a href="#/">الرئيسية</a> ‹ <a href="#/matches">المباريات</a> ‹ <span>${esc(name)}</span></div>
      <div class="page-head team-hero">
        ${badge(team)}
        <div><h1>${esc(name)}</h1><p class="modal-note">${esc(team.code || "")} · متابعة الفريق تُنبهك قبل مبارياته</p></div>
        <button class="follow-btn ${isFav(teamId) ? "active" : ""}" data-action="follow-team" data-id="${esc(teamId)}" data-name="${esc(name)}">${isFav(teamId) ? "⭐ متابَع" : "☆ متابعة"}</button>
      </div>
      ${row ? `<section class="section"><div class="card" style="padding:12px;display:flex;gap:18px;flex-wrap:wrap"><b>المركز: ${row.pos}</b><span>نقاط: ${row.pts}</span><span>لعب: ${row.p}</span><span>فوز: ${row.w}</span><span>تعادل: ${row.d}</span><span>خسارة: ${row.l}</span></div></section>` : ""}
      <section class="section">${sectionHead("مباريات الفريق", "#/matches")}
        ${matches.length ? `<div class="strip-scroll">${matches.map(matchCard).join("")}</div>` : `<p class="modal-note">لا توجد مباريات مسجلة لهذا الفريق في البيانات الحالية.</p>`}
      </section>
      ${egyMine.length ? `<section class="section">${sectionHead("مباريات في الدوري المصري", "#/egypt")}
        <div class="egy-grid">${egyMine.map((e) => egyMatchCard(egy, e, egyHasScore(e))).join("")}</div>
      </section>` : ""}
      <section class="section">${sectionHead("أخبار الفريق", "#/news")}
        ${news.length ? `<div class="news-grid">${news.map(newsCard).join("")}</div>` : `<p class="modal-note">لا توجد أخبار مطابقة لهذا الفريق حالياً.</p>`}
      </section>`;
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function renderLeagueTabs() {
    const el = document.getElementById("leagueTabs");
    if (!el) return;
    const list = (D.leagues || []).slice(0, 7);
    el.innerHTML = `<button class="league-tab fav-chip ${state.showFavorites ? "active" : ""}" data-action="fav-filter">⭐ متابعتي ${getFavs().length ? "(" + getFavs().length + ")" : ""}</button>` +
      list.map((l) =>
      `<button class="league-tab" data-action="league" data-name="${esc(l.name)}">${esc(l.icon || "⚽")} ${esc(l.name)}</button>`
    ).join("");
  }

  function renderScoreTicker() {
    const el = document.getElementById("scoreTicker");
    if (!el) return;
    const list = [
      ...((D.matches && D.matches.yesterday) || []),
      ...((D.matches && D.matches.today) || []),
      ...((D.matches && D.matches.tomorrow) || [])
    ].slice(0, 14);
    const body = list.length ? list.map((m) => {
        const h = D.teams[m.home] || {}, aw = D.teams[m.away] || {};
        return `<button class="ticker-item ${m.status === "live" ? "is-live" : ""}" data-action="match" data-id="${esc(m.id)}">
          <span class="t-league">${esc(m.league)}</span>
          <span class="t-team">${badge(h)} ${esc(h.code || "")}</span>
          <b class="t-score">${esc(scoreText(m))}</b>
          <span class="t-team">${badge(aw)} ${esc(aw.code || "")}</span>
          <span class="t-time">${esc(m.status === "live" ? m.minute : matchTime(m))}</span>
        </button>`;
      }).join("") : `<span class="ticker-item" style="opacity:.75">لا توجد مباريات محمّلة الآن · <button class="source-link" data-action="refresh-live" style="display:inline;margin:0;padding:2px 8px">تحديث</button></span>`;
    el.innerHTML = `<div class="container ticker-inner">
      <span class="ticker-label"><span class="live-dot"></span> لوحة المباريات</span>
      <div class="ticker-scroll">${body}</div>
      <a class="ticker-all" href="#/matches">كل المباريات ←</a>
    </div>`;
  }

    /* ---------- delegation ---------- */
  document.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-action]");
    if (!t) return;
    const a = t.dataset.action;

    if (a === "article") { location.hash = "#/news/" + t.dataset.id; closeSearch(); return; }
    if (a === "team") { closeSearch(); location.hash = "#/team/" + encodeURIComponent(t.dataset.id || t.dataset.name || ""); return; }
    if (a === "league") { location.hash = "#/leagues?league=" + encodeURIComponent(t.dataset.name); return; }
    if (a === "match") { location.hash = "#/match/" + t.dataset.id; return; }
    if (a === "official-video") {
      const v = (window.KORA_OFFICIAL_VIDEOS || []).find((x) => x.id === t.dataset.id);
      showOfficialVideo(v || { id: t.dataset.id, title: t.dataset.title, source: t.dataset.source, sourceUrl: t.dataset.sourceUrl, kind: t.dataset.kind });
      return;
    }
    if (a === "match-tab") {
      const box = t.closest(".match-center");
      if (box) {
        box.querySelectorAll(".mc-tab").forEach((x) => x.classList.toggle("active", x === t));
        box.querySelectorAll(".mc-panel").forEach((p) => p.classList.toggle("active", p.dataset.panel === t.dataset.tab));
        if (["events", "stats", "lineups"].includes(t.dataset.tab)) {
          const m = findMatch(box.dataset.match);
          if (m) loadMatchDetails(m);
        }
        if (t.dataset.tab === "live") {
          const panel = box.querySelector('[data-panel="live"] .commentary-box');
          if (panel && panel.dataset.loaded !== "1") {
            panel.dataset.loaded = "1";
            const m = findMatch(panel.dataset.match);
            if (m) loadCommentary(panel, m);
          }
        }
      }
      return;
    }
    if (a === "commentary-refresh") {
      const box = document.querySelector('.commentary-box[data-match="' + t.dataset.id + '"]');
      const m = findMatch(t.dataset.id);
      if (box && m) loadCommentary(box, m, true);
      return;
    }
    if (a === "goto-broadcasters") { closeModal(); return; }
    if (a === "stream-fullscreen") {
      const w = t.closest(".stream-wrap");
      if (w && w.requestFullscreen) w.requestFullscreen().catch(() => {});
      return;
    }
    if (a === "follow-team") {
      const id = String(t.dataset.id);
      const favs = getFavs();
      const i = favs.indexOf(id);
      if (i >= 0) { favs.splice(i, 1); toast("تمت إزالة الفريق من متابعتي"); }
      else { favs.push(id); toast("تمت متابعة الفريق"); award(2, "متابعة فريق"); }
      store.set("favorites", favs);
      document.querySelectorAll('[data-action="follow-team"]').forEach((b) => {
        if (String(b.dataset.id) !== id) return;
        const on = isFav(id);
        b.classList.toggle("active", on);
        b.textContent = (on ? "⭐ متابَع" : "☆ متابعة") + " " + (b.dataset.name || "");
      });
      return;
    }
    if (a === "fav-filter") {
      state.showFavorites = !state.showFavorites;
      if (location.hash !== "#/matches") location.hash = "#/matches";
      else { renderMatchesPage(); renderLeagueTabs(); }
      return;
    }
    if (a === "save-myteam") {
      const sel = document.getElementById("myTeamSelect");
      if (!sel || !sel.value) { toast("اختر فريقك أولاً"); return; }
      const opt = sel.options[sel.selectedIndex];
      store.set("my_team", { id: sel.value, name: opt.dataset.name || opt.textContent || "" });
      store.set("myteam_hide_until", 0);
      toast("تم حفظ فريقك ⭐");
      route();
      return;
    }
    if (a === "myteam-later") {
      store.set("myteam_hide_until", Date.now() + 7 * 864e5);
      const sec = t.closest(".section");
      if (sec) sec.remove();
      return;
    }
    if (a === "change-myteam") {
      store.set("my_team", null);
      store.set("myteam_hide_until", 0);
      route();
      return;
    }
    if (a === "share-today") { shareToday(); return; }
    if (a === "load-extras") {
      if (state.extrasLoading || !window.KORA_LIVE || !window.KORA_LIVE.extras) return;
      state.extrasLoading = true;
      route();
      try { state.extrasData = await window.KORA_LIVE.extras(); }
      catch (_) { state.extrasData = { matches: [], teams: {} }; }
      state.extrasLoading = false;
      applyExtras();
      route();
      return;
    }
    if (a === "pwa-install") {
      const pr = window.__koraInstallPrompt;
      if (!pr) { toast("افتح الموقع في متصفح يدعم التثبيت (Chrome/Edge) أو استخدم «إضافة إلى الشاشة الرئيسية»."); return; }
      try { pr.prompt(); await pr.userChoice; } catch (_) {}
      window.__koraInstallPrompt = null;
      route();
      return;
    }
    if (a === "comment-submit") {
      const box = t.closest(".comment-box");
      const name = box.querySelector(".comment-name").value.trim() || "مشارك";
      const text = box.querySelector(".comment-text").value.trim();
      if (!text) { toast("اكتب تعليقك أولاً"); return; }
      const all = getComments();
      all.push({ key: box.dataset.key, name, text, date: new Date().toLocaleString("ar-EG") });
      store.set("comments", all);
      box.outerHTML = commentsHTML(box.dataset.key);
      toast("تم نشر تعليقك");
      award(5, "تعليق جديد");
      return;
    }
    if (a === "match-details") {
      const id = t.dataset.id ||
        (D.matches.today[0] && D.matches.today[0].id) ||
        (D.matches.yesterday[0] && D.matches.yesterday[0].id) ||
        (D.matches.tomorrow[0] && D.matches.tomorrow[0].id);
      if (id) showMatch(id); else toast("لا توجد تفاصيل متاحة حالياً");
      return;
    }
    if (a === "rate-player") { showRate(t.dataset.id); return; }
    if (a === "rate-save") {
      store.set("motm_" + (t.dataset.match || "general"), t.dataset.name);
      const note = document.getElementById("rateNote");
      if (note) note.textContent = "تم تسجيل اختيارك: " + t.dataset.name;
      t.parentElement.querySelectorAll("button").forEach((b) => b.classList.remove("selected"));
      t.classList.add("selected");
      toast("تم تسجيل اختيارك بنجاح");
      award(5, "اختيار رجل المباراة");
      return;
    }
    if (a === "modal-close") { closeModal(); return; }
    if (a === "modal-nav") { e.preventDefault(); closeModal(); location.hash = t.getAttribute("href"); return; }
    if (a === "theme-toggle") {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      store.set("theme", next);
      applyTheme();
      toast(next === "dark" ? "تم تفعيل الوضع الليلي 🌙" : "تم تفعيل الوضع النهاري ☀️");
      if (location.hash === "#/settings") renderSettingsPage();
      return;
    }
    if (a === "open-settings") { location.hash = "#/settings"; return; }
    if (a === "notify-toggle") {
      if (!("Notification" in window)) { toast("متصفحك لا يدعم الإشعارات"); return; }
      if (store.get("notify_on", false)) { store.set("notify_on", false); toast("تم إيقاف الإشعارات"); }
      else {
        const perm = await Notification.requestPermission();
        if (perm === "granted") { store.set("notify_on", true); toast("تم تفعيل إشعارات المباريات 🔔"); pushNotify("PHAROKORA", "تم تفعيل الإشعارات بنجاح ⚽"); }
        else toast("لم يتم منح إذن الإشعارات");
      }
      renderSettingsPage();
      return;
    }
    if (a === "notify-test") { pushNotify("PHAROKORA ⚽", "إشعار تجريبي — الإشعارات تعمل بشكل صحيح!"); toast("تم إرسال الإشعار التجريبي"); return; }
    if (a === "webpush-toggle") {
      if (!getWorkerUrl()) { toast("إشعارات الخلفية غير مُعدّة لهذه النسخة"); return; }
      if (webpushState === "ready") {
        try {
          const reg = await navigator.serviceWorker.ready;
          const sub = await reg.pushManager.getSubscription();
          if (sub) await sub.unsubscribe();
        } catch (_) {}
        store.set("webpush_on", false);
        webpushState = "off";
        toast("تم إيقاف إشعارات الخلفية");
      } else {
        await initWebPush();
        toast(webpushState === "ready" ? "تم تفعيل إشعارات الخلفية 🔔" : "تعذّر التفعيل — تأكد من إذن الإشعارات");
      }
      renderSettingsPage();
      return;
    }
    if (a === "fcm-copy") {
      try { await navigator.clipboard.writeText(fcmToken); toast("تم نسخ رمز الجهاز"); }
      catch (_) { toast("تعذّر النسخ — انسخ الرمز يدوياً"); }
      return;
    }
    if (a === "install-app") {
      const p = window.__koraInstallPrompt;
      if (p) { p.prompt(); await p.userChoice; window.__koraInstallPrompt = null; renderSettingsPage(); }
      return;
    }
    if (a === "predict") {
      const m = findMatch(t.dataset.id);
      if (!m || m.status !== "upcoming") { toast("انطلقت المباراة — لا يمكن تعديل التوقع بعد البداية"); return; }
      const picks = store.get("predictions", {});
      const cur = picks[t.dataset.id] && typeof picks[t.dataset.id] === "object" ? picks[t.dataset.id] : { hs: null, as: null };
      cur.outcome = t.dataset.pick;
      picks[t.dataset.id] = cur;
      store.set("predictions", picks);
      renderFantasyPage();
      return;
    }
    if (a === "predict-score") {
      const m = findMatch(t.dataset.id);
      if (!m || m.status !== "upcoming") { toast("انطلقت المباراة — لا يمكن تعديل التوقع بعد البداية"); return; }
      const card = t.closest(".predict-card");
      const hs = Number(card.querySelector('[data-side="hs"]').value);
      const as = Number(card.querySelector('[data-side="as"]').value);
      if (!Number.isInteger(hs) || !Number.isInteger(as) || hs < 0 || as < 0 || hs > 20 || as > 20) { toast("أدخل نتيجة صحيحة من 0 إلى 20"); return; }
      const picks = store.get("predictions", {});
      const cur = picks[t.dataset.id] && typeof picks[t.dataset.id] === "object" ? picks[t.dataset.id] : { outcome: null };
      cur.hs = hs; cur.as = as;
      cur.outcome = hs > as ? "H" : hs < as ? "A" : "D";
      picks[t.dataset.id] = cur;
      store.set("predictions", picks);
      toast("تم حفظ توقع النتيجة");
      renderFantasyPage();
      return;
    }
    if (a === "fantasy-save") {
      const input = document.getElementById("fantasyName");
      if (input && input.value.trim()) { store.set("fantasy_name", input.value.trim().slice(0, 20)); toast("تم حفظ اسمك في اللوحة"); renderFantasyPage(); }
      return;
    }
    if (a === "challenge-pick") {
      const picks = store.get("predictions", {});
      const cur = picks[t.dataset.id] && typeof picks[t.dataset.id] === "object" ? picks[t.dataset.id] : { hs: null, as: null };
      cur.outcome = t.dataset.pick;
      picks[t.dataset.id] = cur;
      store.set("predictions", picks);
      const list = getChallenges();
      const rec = { id: t.dataset.id, pick: t.dataset.pick, by: myNickname(), at: Date.now() };
      const idx = list.findIndex((c) => String(c.id) === String(t.dataset.id));
      if (idx >= 0) list[idx] = rec; else list.push(rec);
      saveChallenges(list);
      toast("تم حفظ توقعك وإنشاء التحدي ⚔️");
      award(4, "إنشاء تحدٍ");
      renderChallengesPage();
      return;
    }
    if (a === "challenge-accept") {
      const list = getChallenges();
      const rec = { id: t.dataset.id, pick: t.dataset.pick, by: myNickname(), at: Date.now() };
      const idx = list.findIndex((c) => String(c.id) === String(t.dataset.id));
      if (idx >= 0) list[idx] = rec; else list.push(rec);
      saveChallenges(list);
      const picks = store.get("predictions", {});
      const cur = picks[t.dataset.id] && typeof picks[t.dataset.id] === "object" ? picks[t.dataset.id] : { hs: null, as: null };
      cur.outcome = t.dataset.pick;
      picks[t.dataset.id] = cur;
      store.set("predictions", picks);
      toast("قبلت التحدي — حظاً موفقاً ⚔️");
      award(4, "قبول تحدي");
      location.hash = "#/challenges";
      return;
    }
    if (a === "challenge-share" || a === "share-challenge") {
      const id = t.dataset.id || "";
      const pick = t.dataset.pick || "H";
      const url = challengeURL(id, pick);
      const m = findMatch(id) || {};
      const h = (D.teams || {})[m.home] || {}, aw = (D.teams || {})[m.away] || {};
      const text = "⚔️ تحديك في PHAROKORA: " + (h.name || "الأول") + " × " + (aw.name || "الثاني") + " — توقعي: " + pickLabel(pick) + "\n" + url;
      if (navigator.share) { try { await navigator.share({ title: "تحدي PHAROKORA", text: text }); } catch (_) {} }
      else if (navigator.clipboard) { try { await navigator.clipboard.writeText(text); toast("تم نسخ رابط التحدي"); } catch (_) { window.open(shareURLWhatsApp(text), "_blank"); } }
      else window.open(shareURLWhatsApp(text), "_blank");
      return;
    }
    if (a === "challenge-remove") {
      saveChallenges(getChallenges().filter((c) => String(c.id) !== String(t.dataset.id)));
      toast("تم حذف التحدي");
      renderChallengesPage();
      return;
    }
    if (a === "friend-add") {
      const nameEl = document.getElementById("friendName");
      const codeEl = document.getElementById("friendCode");
      const name = (nameEl && nameEl.value || "").trim();
      if (!name) { toast("اكتب اسم الصديق أولاً"); return; }
      const friends = getFriends();
      friends.push({ id: String(Date.now()), name: name.slice(0, 24), code: (codeEl && codeEl.value || "").trim().slice(0, 12), points: 0 });
      saveFriends(friends);
      toast("تمت إضافة الصديق 👥");
      award(2, "إضافة صديق");
      renderFriendsPage();
      return;
    }
    if (a === "friend-remove") {
      saveFriends(getFriends().filter((f) => String(f.id) !== String(t.dataset.id) && String(f.name) !== String(t.dataset.id)));
      toast("تم حذف الصديق");
      renderFriendsPage();
      return;
    }
    if (a === "friend-share") {
      const text = "👥 انضم لـدوري أصدقائي على PHAROKORA: " + location.origin + location.pathname + "#/friends";
      if (navigator.share) { try { await navigator.share({ title: "دوري الأصدقاء", text: text }); } catch (_) {} }
      else window.open(shareURLWhatsApp(text), "_blank");
      return;
    }
    if (a === "onboard-save") {
      const name = (document.getElementById("onboardName").value || "").trim();
      const teamSel = document.getElementById("onboardTeam");
      const citySel = document.getElementById("onboardCity");
      if (name) store.set("fantasy_name", name.slice(0, 20));
      if (teamSel && teamSel.value) {
        const opt = teamSel.options[teamSel.selectedIndex];
        store.set("my_team", { id: teamSel.value, name: opt.dataset.name || opt.textContent || "" });
        store.set("myteam_hide_until", 0);
      }
      if (citySel && citySel.value) store.set("city", citySel.value);
      store.set("onboarded", true);
      bumpStreak();
      award(5, "إكمال الإعداد");
      toast("تم حفظ إعدادك ✓");
      location.hash = "#/";
      return;
    }
    if (["cache-clear", "cache-clear-all", "admin-export", "sponsor-add", "sponsor-remove", "admin-save-config"].includes(a) && !ADMIN_ENABLED) {
      toast("هذه الأدوات غير متاحة في النسخة العامة");
      return;
    }
    if (a === "cache-clear" || a === "cache-clear-all") {
      if (a === "cache-clear-all") {
        Object.keys(localStorage).filter((k) => k.indexOf("kora_") === 0).forEach((k) => localStorage.removeItem(k));
        toast("تم مسح البيانات المحلية");
      } else {
        localStorage.removeItem("kora_" + t.dataset.key);
        toast("تم حذف المفتاح");
      }
      renderAdminPage();
      return;
    }
    if (a === "sponsor-add") {
      const name = document.getElementById("sponsorName")?.value.trim();
      const url = document.getElementById("sponsorUrl")?.value.trim();
      const logo = document.getElementById("sponsorLogo")?.value.trim() || "";
      if (!name || !/^https?:\/\//i.test(url)) { toast("أدخل الاسم ورابطاً صحيحاً يبدأ بـ https"); return; }
      const list = store.get("sponsors", []) || [];
      list.push({ name: name.slice(0, 40), url, logo });
      store.set("sponsors", list);
      toast("تمت إضافة الشريك");
      renderAdminPage();
      return;
    }
    if (a === "sponsor-remove") {
      const list = store.get("sponsors", []) || [];
      list.splice(Number(t.dataset.index), 1);
      store.set("sponsors", list);
      renderAdminPage();
      return;
    }
    if (a === "admin-save-config") {
      store.set("worker_url", (document.getElementById("cfgWorkerUrl")?.value || "").trim());
      store.set("vapid_public", (document.getElementById("cfgVapidPublic")?.value || "").trim());
      store.set("functions_url", (document.getElementById("cfgFunctionsUrl")?.value || "").trim());
      store.set("ai_endpoint", (document.getElementById("cfgAiEndpoint")?.value || "").trim());
      store.set("ads_client", (document.getElementById("cfgAdsClient")?.value || "").trim());
      store.set("ads_slot", (document.getElementById("cfgAdsSlot")?.value || "").trim());
      store.set("ads_enabled", !!(document.getElementById("cfgAdsEnabled")?.checked));
      toast("تم حفظ الإعدادات");
      const ver = new URLSearchParams(location.search).get("v");
      location.href = location.pathname + (ver ? "?v=" + encodeURIComponent(ver) : "") + location.hash;
      return;
    }
    if (a === "admin-export") {
      const data = {};
      Object.keys(localStorage).filter((k) => k.indexOf("kora_") === 0).forEach((k) => { data[k] = localStorage.getItem(k); });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "PHAROKORA-settings.json";
      link.click();
      URL.revokeObjectURL(link.href);
      toast("تم تصدير الإعدادات");
      return;
    }
    if (a === "refresh-live") { refreshLive(true); return; }
    if (a === "sync-generate") { const ns = genSyncNs(); setSyncNs(ns); const inp=document.getElementById("syncNsInput"); if(inp) inp.value=ns; const sh=document.getElementById("syncNsShow"); if(sh) sh.textContent=ns; toast("تم إنشاء رمز ربط — انسخه وضعه على جهازك الآخر."); pushSync(false); return; }
    if (a === "sync-copy") { const ns = syncNs() || (document.getElementById("syncNsInput")||{}).value || ""; if(!ns){ toast("لا يوجد رمز بعد."); return; } try { await navigator.clipboard.writeText(ns); toast("تم نسخ رمز الربط ✅"); } catch(_) { prompt("انسخ الرمز:", ns); } return; }
    if (a === "sync-save") { const v=((document.getElementById("syncNsInput")||{}).value||"").trim(); const ns=setSyncNs(v); if(!ns){ toast("رمز غير صالح (8-64 حرف/رقم/-_)."); return; } const sh=document.getElementById("syncNsShow"); if(sh) sh.textContent=ns; toast("تم حفظ رمز الربط ✅"); pullSync(true); return; }
    if (a === "sync-pull") { pullSync(true); return; }
    if (a === "sync-push") { pushSync(true); return; }

    if (a === "strip-tab") {
      const day = t.dataset.day;
      const id = t.dataset.strip;
      if (id === "homeStrip") { state.homeMatchDay = day; document.getElementById("homeStrip").outerHTML = stripHTML(day, id); }
      return;
    }
    if (a === "strip-scroll") {
      const scroller = t.closest(".strip-body").querySelector(".strip-scroll");
      scroller.scrollBy({ left: Number(t.dataset.dir) * 240, behavior: "smooth" });
      return;
    }
    if (a === "poll-option") {
      if (store.get("poll_vote", null)) { toast("لقد صوتت بالفعل"); return; }
      document.querySelectorAll(".poll-option").forEach((o) => o.classList.remove("selected"));
      t.classList.add("selected");
      return;
    }
    if (a === "vote") {
      const chosen = document.querySelector(".poll-option.selected");
      if (!chosen) { toast("اختر إجابة أولاً"); return; }
      store.set("poll_vote", chosen.dataset.id);
      const card = document.getElementById("pollCard");
      if (card) card.outerHTML = pollHTML();
      toast("تم حفظ تصويتك على جهازك فقط");
      award(5, "تصويت في الاستطلاع");
      return;
    }
    if (a === "egy-round") {
      const box = document.getElementById("egyRoundMatches");
      const data = state.egyptData || {};
      const list = (data.rounds || {})[t.dataset.round] || [];
      if (box) box.innerHTML = list.length ? list.map((e) => egyMatchCard(data, e, e.intHomeScore != null && e.intHomeScore !== "")).join("")
        : `<p class="modal-note">لا تتوفر مباريات لهذه الجولة في المصدر المجاني.</p>`;
      document.querySelectorAll('[data-action="egy-round"]').forEach((b) => b.classList.toggle("active", b === t));
      return;
    }
    if (a === "stats-tab") {
      state.statsTab = t.dataset.tab;
      const panel = document.getElementById("statsPanel");
      if (panel) panel.outerHTML = statsHTML();
      return;
    }
    if (a === "stats-league") {
      state.statsLeague = t.dataset.key;
      state.statsLoading = true;
      let panel = document.getElementById("statsPanel");
      if (panel) panel.outerHTML = statsHTML();
      try {
        if (window.KORA_LIVE && window.KORA_LIVE.stats) {
          const s = await window.KORA_LIVE.stats(state.statsLeague);
          state.statsData = { ...s, upcoming: (state.statsData || D.stats || {}).upcoming || [] };
        }
      } catch (_) { toast("تعذّر تحميل ترتيب هذه البطولة"); }
      state.statsLoading = false;
      panel = document.getElementById("statsPanel");
      if (panel) panel.outerHTML = statsHTML();
      return;
    }
    if (a === "ics") { downloadICS(t.dataset.id); return; }
    if (a === "card") { shareMatchCard(t.dataset.id); return; }
    if (a === "speak") {
      const text = document.querySelector(".article-content")?.innerText || document.getElementById("view")?.innerText || "";
      speakText(text, t);
      return;
    }
    if (a === "webshare") {
      const title = document.title;
      const url = location.href;
      const copy = async () => {
        try { await navigator.clipboard.writeText(url); toast("تم نسخ رابط الصفحة"); return true; }
        catch (_) { return false; }
      };
      if (navigator.share) {
        try { await navigator.share({ title: title, text: title, url: url }); return; }
        catch (_) { if (await copy()) return; }
      }
      if (!(await copy())) toast("تعذّر نسخ الرابط — انسخه من شريط العنوان");
      return;
    }
    if (a === "news-filter") {
      state.newsShown = 8;
      const qs = "cat=" + encodeURIComponent(t.dataset.cat);
      const target = "#/news?" + qs;
      if (location.hash === target) renderNewsPage(new URLSearchParams(qs));
      else location.hash = target;
      return;
    }
    if (a === "load-more") { state.newsShown += 8; renderNewsPage(new URLSearchParams(location.hash.split("?")[1] || "")); return; }
  });

  document.addEventListener("change", (e) => {
    if (e.target && e.target.id === "citySelect") {
      store.set("city", e.target.value);
      const c = getCity();
      const pill = document.getElementById("cityPill");
      if (pill) pill.textContent = "📍 " + c.label;
      toast("التوقيت الآن حسب مدينة " + c.label);
      route();
    } else if (e.target && e.target.classList && e.target.classList.contains("hls-quality")) {
      if (window.__koraHls) window.__koraHls.currentLevel = Number(e.target.value);
    }
  });

  /* ---------- router ---------- */
  function route() {
    const raw = location.hash.replace(/^#\/?/, "");
    const [path, qs] = raw.split("?");
    const parts = path.split("/").filter(Boolean);
    const query = new URLSearchParams(qs || "");

    document.querySelectorAll("[data-nav]").forEach((a) => {
      const seg = a.getAttribute("data-nav").replace("#/", "");
      a.classList.toggle("active", parts[0] === seg || (parts[0] === "news" && seg === "news"));
    });

    const key = parts[0] || "home";
    /* عنوان ووصف فريدان لكل مسار: لا عنوان مكرر بين صفحتين */
    const SEO_PAGES = {
      home: ["", "أخبار ومباريات ونتائج كرة القدم — تغطية حية ودقيقة بدقيقة لكل البطولات."],
      matches: ["مركز المباريات", "نتائج ومواعيد كل المباريات في مختلف الدوريات مع تحديث حي."],
      match: ["مركز المباراة", "تفاصيل المباراة والأحداث والتشكيل والتغطية النصية مع ذكر مصدر البيانات."],
      news: ["الأخبار الرياضية", "آخر أخبار كرة القدم والانتقالات والتحليلات."],
      leagues: ["الدوريات والبطولات", "تصفّح الدوريات والبطولات واختر بطولتك لمتابعة الترتيب والنتائج."],
      egypt: ["الدوري المصري الممتاز", "مواعيد ونتائج الدوري المصري الممتاز وجولاته."],
      brief: ["الملخص اليومي", "ملخص تلقائي لأحداث اليوم من البيانات الحية."],
      fantasy: ["مسابقة التوقعات", "توقع نتائج المباريات واجمع النقاط."],
      challenges: ["التحديات اليومية", "اختر توقعك وأنشئ تحدياً وشاركه مع أصدقائك."],
      challenge: ["قبول تحدي", "اقبل التحدي واختر توقعك على المباراة."],
      friends: ["دوري الأصدقاء", "أضف أصدقاءك وتنافسوا على نقاط التوقعات محلياً."],
      leaderboard: ["الترتيب", "ترتيبك المحلي مقابل أصدقائك حسب النقاط."],
      onboarding: ["ابدأ هنا", "إعداد سريع لاسمك وفريقك ومدينتك."],
      media: ["الأخبار المصوّرة", "صور وأخبار رياضية موثّقة من مصادر قانونية دون تضمين فيديو."],
      reels: ["أبرز الأخبار", "أبرز الأخبار والمستجدات في تغطية سريعة ومختصرة."],
      transfers: ["سوق الانتقالات", "الصفقات والانتقالات الموثّقة من مصادر رسمية متاحة."],
      stats: ["الإحصائيات والترتيب", "جداول الترتيب والهدافين وأرقام الدوريات من المصادر المتاحة."],
      sources: ["المصادر الرسمية", "مصادر الفيديو والبيانات المرخّصة والموثّقة."],
      broadcasters: ["الناقلون الرسميون", "دليل حقوق بث البطولات في الشرق الأوسط وشمال أفريقيا."],
      about: ["من نحن", "تعرّف على PHAROKORA: منصة رياضية عربية للأخبار والنتائج والتغطية النصية."],
      contact: ["اتصل بنا", "قنوات التواصل الرسمية مع PHAROKORA وطريقة إرسال ملاحظاتك."],
      policy: ["سياسة الخصوصية", "كيف نحمي بياناتك ونلتزم بحقوق المحتوى والنشر."],
      advertise: ["للإعلان معنا", "حالة المساحات الإعلانية وطريقة التواصل التجاري الرسمية."],
      app: ["التثبيت من المتصفح", "ثبّت PHAROKORA كتطبيق من متصفحك وفعّل الإشعارات."],
      search: ["البحث", "ابحث عن فريق أو مباراة أو خبر داخل بوابة PHAROKORA."],
      settings: ["الإعدادات والإشعارات", "اضبط توقيت المباريات والإشعارات حسب مدينتك."],
      profile: ["ملفي ونقاطي", "مستواك ونقاطك وتفاعلك مع PHAROKORA."],
      videos: ["فيديو رسمي", "مقاطع وملخصات من القنوات الرسمية صاحبة الحقوق عبر يوتيوب."],
      team: ["صفحة الفريق", "مباريات ونتائج وأخبار الفريق المختار."]
    };
    const seo = SEO_PAGES[key] || [];
    setSEO({ title: seo[0] || "", desc: seo[1] });
    initAds();

    renderLeagueTabs();
    if (key === "home") { renderHome(); fillEgyptHome(); }
    else if (key === "news") parts[1] ? renderArticle(parts[1]) : renderNewsPage(query);
    else if (key === "matches") renderMatchesPage();
    else if (key === "match") renderMatchPage(parts[1]);
    else if (key === "leagues") { if (parts[1]) renderLeagueDetailPage(parts.slice(1).join("/")); else renderLeagues(query); }
    else if (key === "videos") renderVideosPage();
    else if (key === "search") renderSearchPage(query);
    else if (key === "sources") renderSourcesPage();
    else if (key === "broadcasters") renderBroadcastersPage();
    else if (key === "egypt") { if (parts[1] === "round" && parts[2]) renderEgyptRoundPage(parts[2]); else renderEgyptPage(); }
    else if (key === "brief") renderBriefPage();
    else if (key === "fantasy") renderFantasyPage();
    else if (key === "challenges") renderChallengesPage();
    else if (key === "challenge") renderChallengeLanding(query);
    else if (key === "friends") renderFriendsPage();
    else if (key === "leaderboard") renderLeaderboardPage();
    else if (key === "onboarding") renderOnboarding();
    else if (key === "settings") renderSettingsPage();
    else if (key === "profile") renderProfilePage();
    else if (key === "team") renderTeamPage(parts[1]);
    else if (key === "admin" && ADMIN_ENABLED) renderAdminPage();
    else renderSimplePage(key);

    if (location.hash !== "#/") window.scrollTo({ top: 0, behavior: "auto" });
  }

  /* ---------- تحديث البيانات الحية ---------- */
  const LAST_GOOD_KEY = "kora_last_good_v35";
  function showDataNotice(text) {
    let el = document.getElementById("dataNotice");
    if (!el) {
      el = document.createElement("div");
      el.id = "dataNotice";
      el.className = "data-notice";
      el.setAttribute("role", "status");
      document.body.insertBefore(el, document.getElementById("view"));
    }
    el.textContent = text || "";
    el.hidden = !text;
  }
  function saveLastGood(data) {
    try { localStorage.setItem(LAST_GOOD_KEY, JSON.stringify({ at: Date.now(), data: data })); } catch (_) {}
  }
  function readLastGood() {
    try { return JSON.parse(localStorage.getItem(LAST_GOOD_KEY) || "null"); } catch (_) { return null; }
  }
  function ago(ts) {
    const mins = Math.max(1, Math.round((Date.now() - Number(ts || Date.now())) / 60000));
    return mins < 60 ? "قبل " + mins + " دقيقة" : "قبل " + Math.round(mins / 60) + " ساعة";
  }
  /* عمر نسبيّ بالثواني — لا نعرض «30 ثانية» ثابتة، بل الزمن الفعلي المنقضي */
  function relAge(ms) {
    const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
    if (s < 60) return "قبل " + num(s) + " ثانية";
    const m = Math.round(s / 60);
    if (m < 60) return "قبل " + num(m) + " دقيقة";
    const h = Math.round(m / 60);
    return "قبل " + num(h) + " ساعة";
  }
  function updateStatusTicker() {
    if (!liveSourceOk || !liveFetchedAt) return;
    const age = relAge(Date.now() - liveFetchedAt);
    const status = document.getElementById("dataStatus");
    if (status) {
      status.classList.remove("error");
      status.textContent = "بيانات موثّقة · " + age;
    }
    document.querySelectorAll("[data-age]").forEach((el) => { el.textContent = "آخر تحديث " + age; });
  }
  /* شارة ثقة تُقرأ لا تُدّعى: المصدر + الزمن الفعلي + زر تحديث */
  function trustBadgeHTML() {
    const age = liveFetchedAt ? relAge(Date.now() - liveFetchedAt) : "جارٍ الجلب";
    return `<div class="trust-badge" role="status" aria-live="polite">
      <span class="tb-dot" aria-hidden="true"></span>
      <b>بيانات حية موثّقة</b>
      <span class="tb-src">المصدر: ESPN</span>
      <span data-age>آخر تحديث ${esc(age)}</span>
      <button class="tb-refresh" data-action="refresh-live">تحديث الآن</button>
    </div>`;
  }
  function redrawCurrent() {
    const key = (location.hash.replace(/^#\/?/, "").split("?")[0].split("/")[0] || "home");
    /* لا نعيد رسم مقال أو نموذج أثناء قراءة المستخدم */
    if (!["home", "matches", "match", "news", "egypt", "leagues", "stats", "search", "brief"].includes(key)) return;
    const y = window.scrollY || 0;
    route();
    window.scrollTo({ top: y, behavior: "auto" });
  }

  async function refreshLive(showToast) {
    if (!window.KORA_LIVE) return;
    const status = document.getElementById("dataStatus");
    status.textContent = "جارٍ التحديث...";
    try {
      let data = await window.KORA_LIVE.load();
      if (window.KORA_ENRICH) {
        try { data = await window.KORA_ENRICH.load(data); } catch (err) { console.warn("Enrichment unavailable:", err); }
      }
      D = data;
      applyExternalNews();
      applyExtras();
      saveLastGood(data);
      liveFetchedAt = Date.now();
      liveSourceOk = true;
      const leagues = (window.KORA_LIVE.statsLeagues || []).map((l) => l.key);
      if (leagues.length && !leagues.includes(state.statsLeague)) state.statsLeague = "eng.1";
      if (state.statsLeague === "egy" && window.KORA_LIVE.stats) {
        try {
          const s = await window.KORA_LIVE.stats("egy");
          state.statsData = { ...s, upcoming: (D.stats || {}).upcoming || [] };
        } catch (_) { state.statsData = D.stats; }
      } else state.statsData = D.stats;
      renderLeagueTabs();
      renderScoreTicker();
      redrawCurrent();
      checkKickoffs();
      settlePredictions();
      const totalMatches = ((D.matches||{}).today||[]).length + ((D.matches||{}).tomorrow||[]).length + ((D.matches||{}).yesterday||[]).length;
      showDataNotice(totalMatches ? "" : "لا توجد مباريات في نافذة (أمس/اليوم/غدًا) من المصدر الآن. جرّب التحديث لاحقًا.");
      status.classList.remove("error");
      status.textContent = "بيانات موثّقة · " + relAge(0);
      if (showToast) toast(totalMatches ? "تم تحديث البيانات من المصدر الحي" : "تم التحديث — لا مباريات في النافذة الحالية");
    } catch (err) {
      liveSourceOk = false;
      const cached = readLastGood();
      if (cached && cached.data && cached.data.matches) {
        D = cached.data;
        applyExternalNews();
        applyExtras();
        state.statsData = D.stats || null;
        showDataNotice("تعذّر تحديث المصدر الآن — نعرض آخر نسخة محفوظة " + ago(cached.at) + " وقد تكون النتائج قديمة.");
        if (showToast) toast("تعذر التحديث، عُرضت آخر نسخة محفوظة");
      } else {
        D = window.KORA_DATA;
        applyExternalNews();
        applyExtras();
        state.statsData = D.stats || null;
        showDataNotice("تعذّر تحميل البيانات الحية حالياً؛ لا نعرض نتائج أو أرقاماً غير موثّقة. يُرجى المحاولة لاحقاً.");
        if (showToast) toast("المصدر غير متاح حالياً");
      }
      renderLeagueTabs();
      renderScoreTicker();
      redrawCurrent();
      status.textContent = "المصدر غير متاح";
      status.classList.add("error");
      console.warn("Live data unavailable:", err);
    }
  }

  /* تحديث دقيقة المباراة المعروضة بين تحديثات المصدر */
  setInterval(() => {
    if (document.hidden) return;
    if (D.liveMode) {
      if (!D.live || D.live.status !== "live") return;
      document.querySelectorAll("[data-live-minute]").forEach((el) => {
        const match = String(el.textContent || "").match(/(\d+)/);
        if (match) {
          const next = Math.min(90, Number(match[1]) + 1);
          el.textContent = next + "'";
          D.live.minute = next + "'";
        }
      });
      return;
    }
    state.liveMinute = state.liveMinute >= 90 ? 46 : state.liveMinute + 1;
    document.querySelectorAll("[data-live-minute]").forEach((el) => { el.textContent = state.liveMinute + "'"; });
  }, 60000);

  /* دعم الكيبورد لكل بطاقة/زر غير أصلي يُضاف بعد التحميل */
  if ("MutationObserver" in window) {
    new MutationObserver((muts) => {
      muts.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        if (n.matches && n.matches("[data-action]")) hardenInteractive(n);
        if (n.querySelectorAll) hardenInteractive(n);
      }));
    }).observe(document.body, { childList: true, subtree: true });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const el = e.target && e.target.closest && e.target.closest("[data-action]");
    if (!el || NATIVE_INTERACTIVE.includes(el.tagName) || el.hasAttribute("disabled")) return;
    e.preventDefault();
    el.click();
  });

  /* ---------- boot ---------- */
  fcmToken = store.get("fcm_token", "");
  fcmState = fcmToken ? "ready" : "off";
  webpushState = store.get("webpush_on", false) ? "ready" : "off";
  bumpStreak();
  initChrome();
  hardenInteractive(document);
  applyTheme();
  renderLeagueTabs();
  renderScoreTicker();
  if (!location.hash) location.hash = "#/";
  window.addEventListener("hashchange", route);
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); window.__koraInstallPrompt = e; });
  route();
  loadExternalNews().then(() => {
    const seg = (location.hash.replace(/^#\/?/, "").split("?")[0].split("/")[0] || "home");
    if (state.extNews.length && ["home", "news", "leagues", "search"].includes(seg)) route();
  });
  // مزامنة بين الأجهزة (إن وُجد رمز ربط)
  pullSync(false).finally(() => { try { redrawCurrent(); } catch(_){} });
  refreshLive(true);
  /* تحديث أسرع أثناء وجود مباراة مباشرة (60 ثانية)، وأهدأ خارجها (5 دقائق) */
  function scheduleLiveRefresh() {
    const hasLive = !!((D.matches && D.matches.today) || []).some((m) => m.status === "live");
    setTimeout(async () => {
      if (!document.hidden) await refreshLive(false);
      scheduleLiveRefresh();
    }, hasLive ? 60e3 : 5 * 60e3);
  }
  scheduleLiveRefresh();
  setInterval(updateStatusTicker, 15e3);

  /* تثبيت الموقع كتطبيق (PWA) + العمل دون اتصال + FCM اختياري */
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      const f = CFG.firebase || {};
      const q = new URLSearchParams();
      if (f.apiKey && f.messagingSenderId && f.appId) {
        q.set("senderId", f.messagingSenderId);
        q.set("appId", f.appId);
      }
      const worker = getWorkerUrl();
      if (worker) q.set("worker", worker);
      const swUrl = "./sw.js" + (q.toString() ? "?" + q.toString() : "");

      navigator.serviceWorker.register(swUrl)
        .then(() => { if (worker) initWebPush(); else if (fcmConfigured()) initFCM(); })
        .catch(() => {});
    });
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    window.__koraInstallPrompt = e;
    if ((location.hash || "").includes("settings")) renderSettingsPage();
  });
})();
