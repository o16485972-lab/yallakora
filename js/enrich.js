/* ============================================================
   yallaakora - إثراء البيانات الحية (طقس فقط)
   ------------------------------------------------------------
   نضيف طقس مدينة البطولة من Open-Meteo (مجاني ويدعم CORS).
   أوقفتُ طلبات TheSportsDB من المتصفح لأن نقاط search_all_teams
   وeventstv لا ترسل ترويسة CORS فتظهر أخطاء في الكونسول؛
   شعارات ESPN وناقلو ESPN يبقون هم المصدر الأساسي داخل البطاقات.
   ============================================================ */
(function () {
  "use strict";

  const CACHE_KEY = "kora_enrich_v3";
  const TTL = 30 * 60e3;
  const CITIES = {
    "eng.1": [51.5074, -0.1278],
    "esp.1": [40.4168, -3.7038],
    "ita.1": [45.4642, 9.1900],
    "ger.1": [52.5200, 13.4050],
    "fra.1": [48.8566, 2.3522],
    "ksa.1": [24.7136, 46.6753],
    "caf.champions": [30.0444, 31.2357],
    "uefa.champions": [48.8566, 2.3522]
  };
  const WEATHER = {
    0: "صافٍ", 1: "غائم جزئياً", 2: "غائم جزئياً", 3: "غائم",
    45: "ضباب", 48: "ضباب",
    51: "رذاذ", 53: "رذاذ", 55: "رذاذ", 56: "رذاذ", 57: "رذاذ",
    61: "مطر", 63: "مطر", 65: "مطر غزير", 66: "مطر", 67: "مطر",
    71: "ثلوج", 73: "ثلوج", 75: "ثلوج", 77: "ثلوج",
    80: "زخات مطر", 81: "زخات مطر", 82: "زخات غزيرة",
    95: "عاصفة", 96: "عاصفة", 99: "عاصفة"
  };

  async function get(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  }

  function readCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); } catch (_) { return {}; }
  }
  function writeCache(c) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (_) {}
  }
  const fresh = (ts) => !!ts && (Date.now() - ts < TTL);

  async function load(data) {
    const usedKeys = new Set();
    ["yesterday", "today", "tomorrow"].forEach((d) =>
      (data.matches && data.matches[d] || []).forEach((m) => usedKeys.add(m.leagueKey))
    );
    if (data.live && data.live.leagueKey) usedKeys.add(data.live.leagueKey);
    const cityKeys = [...usedKeys].filter((k) => CITIES[k]);
    if (!cityKeys.length) return data;

    const cache = readCache();
    if (!fresh(cache.weatherTs) || !cache.weather) {
      const res = await Promise.allSettled(cityKeys.map((k) => {
        const c = CITIES[k];
        return get("https://api.open-meteo.com/v1/forecast?latitude=" + c[0] + "&longitude=" + c[1] +
          "&current=temperature_2m,weather_code&timezone=auto");
      }));
      const w = {};
      cityKeys.forEach((k, i) => {
        const r = res[i];
        if (r.status !== "fulfilled" || !r.value.current) return;
        const code = r.value.current.weather_code;
        w[k] = { temp: Math.round(r.value.current.temperature_2m), desc: WEATHER[code] || "طقس معتدل" };
      });
      if (Object.keys(w).length) {
        cache.weather = w;
        cache.weatherTs = Date.now();
        writeCache(cache);
      }
    }

    const decorate = (m) => { m.weather = (cache.weather || {})[m.leagueKey] || null; };
    ["yesterday", "today", "tomorrow"].forEach((d) =>
      (data.matches && data.matches[d] || []).forEach(decorate)
    );
    if (data.live) decorate(data.live);
    return data;
  }

  window.KORA_ENRICH = { load: load };
})();
