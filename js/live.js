/* ============================================================
   PHAROKORA - طبقة البيانات الحية
   تجمع البيانات من واجهات ESPN الرياضية العامة وترجمها للعربية
   ============================================================ */
(function () {
  "use strict";

  const SITE = "https://site.api.espn.com/apis/site/v2/sports/soccer/";
  const WEB = "https://site.web.api.espn.com/apis/v2/sports/soccer/";
  const CORE = "https://sports.core.api.espn.com/v2/sports/soccer/";
  const TRANS = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ar&dt=t&q=";

  const LEAGUES = [
    { key: "eng.1", ar: "الدوري الإنجليزي", icon: "🏴" },
    { key: "esp.1", ar: "الدوري الإسباني", icon: "🇪🇸" },
    { key: "ita.1", ar: "الدوري الإيطالي", icon: "🇮🇹" },
    { key: "ger.1", ar: "الدوري الألماني", icon: "🇩🇪" },
    { key: "fra.1", ar: "الدوري الفرنسي", icon: "🇫🇷" },
    { key: "ksa.1", ar: "الدوري السعودي", icon: "🇸🇦" },
    { key: "caf.champions", ar: "دوري أبطال أفريقيا", icon: "🏆" },
    { key: "uefa.champions", ar: "دوري أبطال أوروبا", icon: "⭐" }
  ];

  /* لوحة الترتيب والهدافين لعدة دوريات — زي مواقع النتائج العالمية */
  const STATS_LEAGUES = [
    { key: "eng.1", label: "الإنجليزي" },
    { key: "esp.1", label: "الإسباني" },
    { key: "ita.1", label: "الإيطالي" },
    { key: "ger.1", label: "الألماني" },
    { key: "ksa.1", label: "السعودي" },
    { key: "egy", label: "المصري" }
  ];
  const statsCache = new Map();
  const STATS_TTL = 30 * 60e3;

  /* بطولات إضافية تم التحقق من مفاتيح ESPN لها فعلياً (HTTP 200).
     المفاتيح التي رجعت 400 (uae.1 / egy.2 / ksa.2) غير مدرجة. */
  const EXTRA_LEAGUES = [
    { key: "tur.1", ar: "الدوري التركي", icon: "🇹🇷" },
    { key: "por.1", ar: "الدوري البرتغالي", icon: "🇵🇹" },
    { key: "ned.1", ar: "الدوري الهولندي", icon: "🇳🇱" },
    { key: "jpn.1", ar: "الدوري الياباني", icon: "🇯🇵" },
    { key: "eng.fa", ar: "كأس الاتحاد الإنجليزي", icon: "🏴" },
    { key: "caf.confed", ar: "كأس الكونفدرالية الأفريقية", icon: "🏆" },
    { key: "fifa.world.u17", ar: "كأس العالم تحت 17", icon: "🌍" },
    { key: "eng.league_cup", ar: "كأس الرابطة الإنجليزية", icon: "🏴" },
    { key: "uefa.europa", ar: "الدوري الأوروبي", icon: "⭐" },
    { key: "uefa.europa.conf", ar: "دوري المؤتمر الأوروبي", icon: "⭐" },
    { key: "bel.1", ar: "الدوري البلجيكي", icon: "🇧🇪" },
    { key: "sco.1", ar: "الدوري الاسكتلندي", icon: "🏴" },
    { key: "mex.1", ar: "الدوري المكسيكي", icon: "🇲🇽" },
    { key: "usa.1", ar: "الدوري الأمريكي", icon: "🇺🇸" },
    { key: "arg.1", ar: "الدوري الأرجنتيني", icon: "🇦🇷" },
    { key: "bra.1", ar: "الدوري البرازيلي", icon: "🇧🇷" },
    { key: "aus.1", ar: "الدوري الأسترالي", icon: "🇦🇺" },
    { key: "fifa.cwc", ar: "كأس العالم للأندية", icon: "🌍" },
    { key: "afc.champions", ar: "دوري أبطال آسيا", icon: "🏆" },
    { key: "concacaf.champions", ar: "دوري أبطال الكونكاكاف", icon: "🏆" },
    { key: "esp.copa_del_rey", ar: "كأس ملك إسبانيا", icon: "🇪🇸" },
    { key: "ita.coppa_italia", ar: "كأس إيطاليا", icon: "🇮🇹" },
    { key: "ger.dfb_pokal", ar: "كأس ألمانيا", icon: "🇩🇪" },
    { key: "fra.coupe_de_france", ar: "كأس فرنسا", icon: "🇫🇷" },
    { key: "fifa.worldq.afc", ar: "تصفيات كأس العالم — آسيا", icon: "🌏" },
    { key: "fifa.worldq.caf", ar: "تصفيات كأس العالم — أفريقيا", icon: "🌍" }
  ];

  /* دوريات عربية عبر TheSportsDB (المفتاح المجاني 123).
     التغطية المجانية محدودة (خمسة صفوف جدول ومباراة أو اثنتان) — نعلن ذلك صراحةً. */
  const TSDB_LEAGUES = [
    {
      id: "4678", ar: "دوري الإمارات للمحترفين", icon: "🇦🇪", season: "2026-2027",
      note: "بيانات دوري الإمارات من TheSportsDB (مفتاح مجاني). التغطية المجانية محدودة (٥ فرق في الجدول ومباريات قليلة)؛ لا نعرض أرقاماً غير متوفرة لدى المصدر."
    },
    {
      id: "4663", ar: "دوري نجوم قطر", icon: "🇶🇦", season: "2026-2027",
      note: "بيانات دوري قطر من TheSportsDB (مفتاح مجاني). التغطية المجانية محدودة (٥ فرق في الجدول ومباريات قليلة)؛ لا نعرض أرقاماً غير متوفرة لدى المصدر."
    }
  ];

  /* طلبات متطابقة في نفس اللحظة تُشارك نفس الوعد، ومهلة قصوى تمنع تعليق الواجهة */
  const inflight = new Map();
  const FETCH_TIMEOUT = 12000;
  function fetchJSON(url) {
    if (inflight.has(url)) return inflight.get(url);
    const p = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
      try {
        const res = await fetch(url, { headers: { Accept: "application/json" }, signal: ctrl.signal });
        if (!res.ok) throw new Error("HTTP " + res.status + " - " + url);
        return await res.json();
      } finally { clearTimeout(timer); }
    })();
    inflight.set(url, p);
    p.then(() => inflight.delete(url), () => inflight.delete(url));
    return p;
  }

  async function fetchJSONRetry(url, tries) {
    let last;
    for (let i = 0; i < (tries || 2); i++) {
      try { return await fetchJSON(url); }
      catch (e) { last = e; if (i + 1 < (tries || 2)) await new Promise((r) => setTimeout(r, 350)); }
    }
    throw last;
  }

  /* ترجمة دفعات مع كاش محلي: يقلل الطلبات في كل تحديث للصفحة */
  const TRANS_KEY = "kora_trans_v1";
  let transCache = null;
  function getTransCache() {
    if (transCache) return transCache;
    try { transCache = JSON.parse(localStorage.getItem(TRANS_KEY) || "{}"); }
    catch (_) { transCache = {}; }
    return transCache;
  }
  function saveTransCache() {
    try {
      const c = getTransCache();
      const keys = Object.keys(c);
      if (keys.length > 600) keys.slice(0, keys.length - 600).forEach((k) => delete c[k]);
      localStorage.setItem(TRANS_KEY, JSON.stringify(c));
    } catch (_) {}
  }

  async function translateAll(texts) {
    const list = texts.map((t) => String(t || ""));
    const out = new Array(list.length).fill("");
    const positions = new Map();
    list.forEach((t, i) => {
      if (!t) return;
      if (!positions.has(t)) positions.set(t, []);
      positions.get(t).push(i);
    });
    const cache = getTransCache();
    const unique = [...positions.keys()];
    const missing = [];
    unique.forEach((t) => {
      if (cache[t]) positions.get(t).forEach((idx) => { out[idx] = cache[t]; });
      else missing.push(t);
    });
    for (let i = 0; i < missing.length; i += 15) {
      const chunk = missing.slice(i, i + 15);
      try {
        const json = await fetchJSON(TRANS + encodeURIComponent(chunk.join(" ||| ")));
        const parts = ((json[0] || []).map((x) => x[0]).join("")).split(" ||| ");
        chunk.forEach((t, k) => {
          const value = (parts[k] || "").trim() || t;
          cache[t] = value;
          positions.get(t).forEach((idx) => { out[idx] = value; });
        });
        saveTransCache();
      } catch (_) {
        chunk.forEach((t) => positions.get(t).forEach((idx) => { out[idx] = t; }));
      }
    }
    return out;
  }

  function dateKey(offset) {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
  }

  function timeOf(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "--:--";
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function dateOf(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    return d.getDate() + " " + d.toLocaleString("ar-EG", { month: "long" }) + " " + d.getFullYear();
  }

  function textColor(hex) {
    try {
      const h = String(hex || "").replace("#", "");
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      return (r * 299 + g * 587 + b * 114) / 1000 > 165 ? "#111827" : "#ffffff";
    } catch (_) { return "#ffffff"; }
  }

  function stateOf(ev) {
    const t = (ev && ev.status && ev.status.type) || {};
    const n = t.name || "";
    const s = t.state || "";
    if (s === "in" || n === "STATUS_IN_PROGRESS" || n === "STATUS_HALFTIME" || n === "STATUS_END_PERIOD") return "live";
    if (s === "post" || t.completed || n === "STATUS_FULL_TIME" || n === "STATUS_FINAL") return "finished";
    return "upcoming";
  }

  /* أسماء عربية موثوقة للأندية التي تَلبس على المترجم (MUN / MON ...) */
  const TEAM_FIX = {
    "Manchester United": "مانشستر يونايتد",
    "Man United": "مانشستر يونايتد",
    "MUN": "مانشستر يونايتد",
    "Borussia Mönchengladbach": "بوروسيا مونشنجلادباخ",
    "Borussia Monchengladbach": "بوروسيا مونشنجلادباخ",
    "BMG": "بوروسيا مونشنجلادباخ",
    "MON": "بوروسيا مونشنجلادباخ",
    "Al Ahly": "الأهلي",
    "Al Ahly SC": "الأهلي",
    "Ahly": "الأهلي",
    "Zamalek": "الزمالك",
    "Zamalek SC": "الزمالك",
    "Pyramids": "بيراميدز",
    "Pyramids FC": "بيراميدز"
  };

  function teamFrom(comp, teams, sourceNames, namesMap) {
    if (!comp || !comp.team) return null;
    const id = String(comp.team.id);
    const english = comp.team.displayName || comp.team.name || "Team";
    sourceNames.push(english);
    teams[id] = {
      name: TEAM_FIX[english] || english,
      rawName: english,
      code: comp.team.abbreviation || english.slice(0, 2),
      c1: "#" + String(comp.team.color || "334155").replace("#", ""),
      c2: textColor(comp.team.color),
      logo: comp.team.logo
    };
    return id;
  }

  function buildMatches(dayResults, leagueNames, namesMap) {
    const teams = {};
    const rawNames = [];
    const grouped = { yesterday: [], today: [], tomorrow: [] };
    const seen = new Set();
    const keyOf = (d) => d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
    const dayKeys = { [dateKey(-1)]: "yesterday", [dateKey(0)]: "today", [dateKey(1)]: "tomorrow" };

    dayResults.forEach((r) => {
      if (!r.json || !r.json.events) return;
      const leagueLabel = r.league.ar;
      r.json.events.forEach((ev) => {
        if (!ev || !ev.id || seen.has(String(ev.id))) return;
        const d = new Date(ev.date);
        const day = (!isNaN(d) && dayKeys[keyOf(d)]) || r.day;
        seen.add(String(ev.id));
        const comp = (ev.competitions && ev.competitions[0]) || {};
        const cs = comp.competitors || [];
        const homeC = cs.find((c) => c.homeAway === "home") || cs[0];
        const awayC = cs.find((c) => c.homeAway === "away") || cs[1];
        if (!homeC || !awayC) return;
        const hid = teamFrom(homeC, teams, rawNames);
        const aid = teamFrom(awayC, teams, rawNames);
        if (!hid || !aid) return;
        const st = stateOf(ev);
        /* ESPN يرسل 0-0 للمباريات غير المبدأة؛ نعرض «-» حتى لا تبدو نتيجة */
        const hs = st !== "upcoming" && homeC.score != null ? homeC.score : "-";
        const as = st !== "upcoming" && awayC.score != null ? awayC.score : "-";
        /* حراسة الصحة: إذا مضى موعد الانطلاق ولم يتحول الحدث إلى «مباشر/انتهت»
           فالبيانات متأخرة. نعلن ذلك صراحةً ولا نعرض نتيجة ولا «لم تبدأ» كأن الموعد مستقبلي. */
        const kick = Date.parse(ev.date || "");
        const stale = st === "upcoming" && isFinite(kick) && Date.now() - kick > 20 * 60e3;
        /* حراسة ثانية: حدث «انتهى» لكن لا نتيجة موثّقة — لا نطبع صفراً ولا شرطة كنتيجة */
        const scoreMissing = st === "finished" && (homeC.score == null || awayC.score == null);
        grouped[day].push({
          id: "lv-" + r.league.key.replace(/\W/g, "") + "-" + ev.id + "-" + day,
          eventId: String(ev.id),
          league: leagueLabel,
          home: hid,
          away: aid,
          homeRaw: teams[hid].rawName,
          awayRaw: teams[aid].rawName,
          hs: hs,
          as: as,
          time: timeOf(ev.date),
          iso: ev.date || "",
          status: st,
          stale: stale,
          scoreMissing: scoreMissing,
          minute: st === "live" ? ((ev.status && (ev.status.displayClock || (ev.status.type && ev.status.type.shortDetail))) || "الآن") : "",
          leagueKey: r.league.key,
          link: (ev.links && ev.links[0] && ev.links[0].href) || "",
          streamUrl: ((window.KORA_STREAMS || {})[r.league.key]) || "",
          details: comp.details || []
        });
      });
    });

    Object.keys(grouped).forEach((day) => grouped[day].sort((a, b) => (a.iso || "").localeCompare(b.iso || "") || a.time.localeCompare(b.time)));
    return { matches: grouped, teams, rawNames };
  }

  function buildNews(articleSets, leagueMap, namesMap) {
    const seen = new Set();
    const seenLinks = new Set();
    const raw = [];
    articleSets.forEach((set) => {
      const label = leagueMap[set.key] || "أخبار رياضية";
      (set.json.articles || []).forEach((a) => {
        const headline = a.headline || "";
        const link = (a.links && a.links.web && a.links.web.href) || "";
        if (!headline || seen.has(headline) || (link && seenLinks.has(link))) return;
        seen.add(headline);
        if (link) seenLinks.add(link);
        const desc = a.description || a.subhead || "";
        raw.push({
          id: "lv-n" + (raw.length + 1),
          category: label,
          title: ["headline", headline],
          excerpt: ["excerpt", desc.slice(0, 180)],
          image: (a.images && a.images[0] && a.images[0].url) || "",
          date: dateOf(a.published),
          time: timeOf(a.published),
          bodyText: desc,
          link: link,
          source: label
        });
      });
    });

    const strings = [];
    raw.forEach((n) => { strings.push(n.title[1], n.excerpt[1], n.bodyText); });
    return translateAll(strings).then((translated) => {
      let k = 0;
      const news = raw.map((n) => {
        const title = translated[k++] || n.title[1];
        const excerpt = translated[k++] || n.excerpt[1];
        const bodyFirst = translated[k++] || n.bodyText;
        return {
          id: n.id,
          category: n.category,
          title: title,
          excerpt: excerpt,
          image: n.image,
          date: n.date,
          time: n.time,
          views: 0,
          link: n.link,
          source: n.source,
          /* لا نخترع فقرات؛ المصدر الأصلي هو المرجع */
          body: bodyFirst ? [bodyFirst] : []
        };
      });
      return news.slice(0, 30);
    });
  }

  function buildStats(standingsJson, leadersJson, teams, namesMap) {
    const rawNames = [];
    const table = [];
    const entries = standingsJson && standingsJson.children && standingsJson.children[0] &&
      standingsJson.children[0].standings && standingsJson.children[0].standings.entries;
    if (entries) {
      entries.slice(0, 6).forEach((e, i) => {
        const t = e.team || {};
        const id = "table-" + (t.id || i);
        const name = t.displayName || t.name || "Team";
        rawNames.push(name);
        const stat = (n, d) => { const s = (e.stats || []).find((x) => x.name === n); return s ? (s.value != null ? s.value : (s.displayValue || d)) : d; };
        teams[id] = {
          name: name, code: t.abbreviation || name.slice(0, 2),
          c1: "#" + String(t.color || "334155").replace("#", ""), c2: textColor(t.color)
        };
        table.push({
          pos: i + 1, team: id, code: t.abbreviation || name.slice(0, 2),
          c1: teams[id].c1, c2: teams[id].c2,
          pts: stat("points", 0), p: stat("gamesPlayed", 0), w: stat("wins", 0),
          d: stat("ties", 0), l: stat("losses", 0)
        });
      });
    }

    const scorerRefs = [];
    const goalsCat = leadersJson && leadersJson.categories && leadersJson.categories.find((c) => c.name === "goals");
    if (goalsCat && goalsCat.leaders) {
      goalsCat.leaders.slice(0, 5).forEach((l) => {
        scorerRefs.push({
          value: l.value,
          athlete: l.athlete && l.athlete.$ref ? l.athlete.$ref.replace("http://", "https://") : "",
          team: l.team && l.team.$ref ? l.team.$ref.replace("http://", "https://") : ""
        });
      });
    }

    return Promise.all(scorerRefs.map(async (r) => {
      let athlete = {}, team = {};
      try { if (r.athlete) athlete = await fetchJSON(r.athlete); } catch (_) {}
      try { if (r.team) team = await fetchJSON(r.team); } catch (_) {}
      return {
        value: r.value,
        name: athlete.displayName || athlete.fullName || "لاعب",
        teamName: team.displayName || team.name || "فريق",
        code: team.abbreviation || "",
        color: "#" + String(team.color || "334155").replace("#", "")
      };
    })).then((scorers) => {
      const allNames = [...rawNames, ...scorers.flatMap((s) => [s.name, s.teamName])];
      return translateAll(allNames).then((translated) => {
        let k = 0;
        table.forEach((row) => {
          const name = translated[k++];
          teams[row.team].name = name;
          row.teamName = name;
        });
        scorers.forEach((s) => { s.name = translated[k++] || s.name; s.teamName = translated[k++] || s.teamName; });
        table.forEach((row) => { row.teamLabel = row.teamName; });
        return {
          table: table.map((row) => ({
            pos: row.pos, team: row.teamLabel, code: row.code, c1: row.c1, c2: row.c2,
            pts: row.pts, p: row.p, w: row.w, d: row.d, l: row.l
          })),
          scorers: scorers.map((s) => ({
            name: s.name, team: s.teamName, goals: s.value, code: s.code || s.teamName.slice(0, 2),
            c1: s.color, c2: textColor(s.color)
          }))
        };
      });
    });
  }

  function buildLive(liveMatches, rawNames, namesMap) {
    /* لا نعرض "مباشر" إلا إذا كانت هناك مباراة مباشرة فعلاً */
    const live = liveMatches.find((m) => m.status === "live");
    if (!live) return null;
    const events = [];
    (live.details || []).slice().reverse().forEach((d) => {
      const type = d.type && d.type.text ? d.type.text : "";
      let kind = "sub";
      if (/goal/i.test(type)) kind = "goal";
      else if (/yellow|card/i.test(type)) kind = "yellow";
      const txt = [type, d.text || "", d.athlete && d.athlete.displayName ? d.athlete.displayName : ""].filter(Boolean).join(" - ");
      if (txt) events.push({ min: (d.clock && d.clock.displayValue) || "", type: kind, text: txt, team: d.team && d.team.id ? String(d.team.id) : "" });
    });
    if (!events.length) events.push({ min: "", type: "sub", text: "متابعة المباراة", team: "" });
    return {
      id: live.id,
      league: live.league,
      leagueKey: live.leagueKey,
      home: live.home, away: live.away,
      hs: live.hs, as: live.as,
      minute: live.minute || "الآن",
      iso: live.iso || "",
      rawEvents: events,
      rawNames: events.map((e) => e.text)
    };
  }

  /* ---------- التحميل الرئيسي ---------- */
  const LOAD_TTL = 60e3;
  let loadMemo = null;
  async function load() {
    if (loadMemo && Date.now() - loadMemo.at < LOAD_TTL) return loadMemo.data;
    const base = window.KORA_DATA;
    /* نجلب أمس/اليوم/غدًا لكل الدوريات الرئيسية (تصحيح: كان يجلب أمس/غدًا لأول 4 فقط). */
    const calls = [];
    LEAGUES.forEach((l) => {
      calls.push({ day: "yesterday", league: l, url: SITE + l.key + "/scoreboard?dates=" + dateKey(-1) });
      calls.push({ day: "today", league: l, url: SITE + l.key + "/scoreboard?dates=" + dateKey(0) });
      calls.push({ day: "tomorrow", league: l, url: SITE + l.key + "/scoreboard?dates=" + dateKey(1) });
      calls.push({ day: "news", league: l, url: SITE + l.key + "/news?limit=12" });
    });
    const responses = await Promise.allSettled(calls.map((c) => fetchJSON(c.url)));
    const results = calls.map((c, i) => ({ ...c, json: responses[i].status === "fulfilled" ? responses[i].value : null }));

    const scoreResults = results.filter((r) => ["today", "yesterday", "tomorrow"].includes(r.day));
    const namesMap = new Map();
    const built = buildMatches(scoreResults, LEAGUES, namesMap);
    const newsSets = results.filter((r) => r.day === "news" && r.json);
    const news = await buildNews(newsSets, Object.fromEntries(LEAGUES.map((l) => [l.key, l.ar])), namesMap);
    const stats = await statsFor("eng.1");

    const allEvents = [...built.matches.today, ...built.matches.yesterday, ...built.matches.tomorrow];
    const liveData = buildLive(built.matches.today, built.rawNames, namesMap);

    /* أسماء الفرق التي عالجناها يدوياً لا تُرسل للترجمة حتى لا تتحول MUN إلى MON */
    const translateNames = [...new Set([...built.rawNames, ...(liveData ? liveData.rawEvents : [])])]
      .filter((n) => n && !TEAM_FIX[n]);
    if (translateNames.length || liveData) {
      const translated = translateNames.length ? await translateAll(translateNames) : [];
      const map = new Map(translateNames.map((n, i) => [n, translated[i]]));
      Object.keys(TEAM_FIX).forEach((n) => map.set(n, TEAM_FIX[n]));
      Object.keys(built.teams).forEach((id) => {
        const t = built.teams[id];
        if (map.has(t.name)) t.name = map.get(t.name);
      });
      if (liveData) {
        liveData.events = liveData.rawEvents.map((e) => ({ ...e, text: map.get(e.text) || e.text }));
      }
    }

    const featured = news.slice(0, 5).map((n, i) => ({ newsId: n.id, label: n.category, item: n }));
    const reels = news.slice(0, 8).map((n, i) => ({
      id: "lr" + i, newsId: n.id, title: n.title, image: n.image, date: n.date, time: n.time, views: ""
    }));
    const media = news.slice(8, 18).map((n, i) => ({
      id: "lm" + i, newsId: n.id, type: i % 3 === 0 ? "video" : "image", title: n.title, image: n.image, duration: ""
    }));
    const upcoming = built.matches.today.filter((m) => m.status === "upcoming").slice(0, 3).concat(
      built.matches.tomorrow.filter((m) => m.status === "upcoming").slice(0, 2)
    ).map((m) => ({
      home: built.teams[m.home] ? built.teams[m.home].name : "فريق",
      away: built.teams[m.away] ? built.teams[m.away].name : "فريق",
      time: m.time + " " + (m.dateLabel || ""),
      iso: m.iso || "",
      hc: built.teams[m.home] ? built.teams[m.home].c1 : "#334155",
      ac: built.teams[m.away] ? built.teams[m.away].c1 : "#334155"
    }));

    const data = {
      ...base,
      teams: built.teams,
      matches: {
        yesterday: built.matches.yesterday,
        today: built.matches.today,
        tomorrow: built.matches.tomorrow
      },
      news: news,
      featured: featured,
      reels: reels,
      media: media,
      poll: base.poll,
      stats: { ...stats, upcoming: upcoming },
      live: liveData ? {
        id: liveData.id,
        league: liveData.league,
        leagueKey: liveData.leagueKey,
        home: liveData.home,
        away: liveData.away,
        hs: liveData.hs,
        as: liveData.as,
        minute: liveData.minute,
        iso: liveData.iso,
        status: "live",
        events: liveData.events
      } : null,
      nav: base.nav,
      socials: base.socials,
      footerCols: base.footerCols,
      IMG: base.IMG,
      leagues: LEAGUES.map((l) => ({ name: l.ar, icon: l.icon, key: l.key, count: "—" })),
      liveMode: true,
      updatedAt: new Date().toISOString()
    };
    loadMemo = { at: Date.now(), data: data };
    return data;
  }

  /* ---------- النقل المباشر النصي (دقيقة بدقيقة) ----------
     يجلب تعليقات المباراة الحية من ESPN ويترجمها للعربية،
     مع أسماء الناقلين الرسميين المتاحة في نفس الاستجابة. */
  async function commentary(leagueKey, eventId) {
    const j = await fetchJSON(SITE + leagueKey + "/summary?event=" + encodeURIComponent(eventId));
    const items = (j.commentary || []).map((c) => {
      const play = c.play || {};
      const min = (play.clock && play.clock.displayValue) || (c.time && c.time.displayValue) || "";
      return {
        seq: c.sequence || 0,
        min: min,
        period: (play.period && play.period.number) || 0,
        type: (play.type && play.type.text) || "",
        text: c.text || play.text || ""
      };
    }).filter((x) => x.text);
    items.sort((a, b) => b.seq - a.seq);
    const top = items.slice(0, 60);
    const translated = await translateAll(top.map((x) => x.text));
    top.forEach((x, i) => { x.text = translated[i] || x.text; });
    const broadcasts = [...new Set((j.broadcasts || [])
      .map((b) => (b.media && (b.media.name || b.media.shortName)) || "")
      .filter(Boolean))];
    return { items: top, broadcasts: broadcasts };
  }

  /* ---------- تفاصيل مباراة واحدة: أحداث + إحصائيات + تشكيلات ----------
     scoreboard لا يعطي كل التفاصيل؛ summary هو المصدر الأغنى one event. */
  async function summary(leagueKey, eventId) {
    if (!leagueKey || !eventId) throw new Error("no-match");
    const j = await fetchJSONRetry(SITE + leagueKey + "/summary?event=" + encodeURIComponent(eventId));
    const boxTeams = (j.boxscore && j.boxscore.teams) || [];
    const details = j.keyEvents || j.details || [];
    const rosters = j.rosters || [];
    const translated = details.length
      ? await translateAll(details.map((d) => [d.type && d.type.text, d.shortText, d.text].filter(Boolean).join(" — ")).slice(0, 40))
      : [];
    const lineups = rosters.map((r) => ({
      teamId: String((r.team && r.team.id) || ""),
      teamName: (r.team && (r.team.displayName || r.team.name)) || "",
      homeAway: r.homeAway || "",
      formation: r.formation || "",
      players: (r.roster || []).map((p) => ({
        name: (p.athlete && (p.athlete.displayName || p.athlete.fullName)) || "لاعب",
        pos: (p.position && (p.position.abbreviation || p.position.displayName)) || "",
        jersey: p.jersey || "",
        starter: Boolean(p.starter)
      }))
    }));
    return {
      details: details,
      detailTexts: translated,
      statistics: boxTeams.map((t) => ({
        teamId: String((t.team && t.team.id) || ""),
        teamName: (t.team && (t.team.displayName || t.team.name)) || "",
        stats: t.statistics || []
      })),
      lineups: lineups,
      lineupAvailable: lineups.some((l) => l.players.length > 0),
      broadcasts: [...new Set((j.broadcasts || [])
        .map((b) => (b.media && (b.media.name || b.media.shortName)) || "")
        .filter(Boolean))]
    };
  }

  /* ---------- ترتيب وهدافين حسب البطولة ---------- */
  async function egyptStats() {
    const y = new Date().getFullYear();
    const seasons = [y + "-" + (y + 1), (y - 1) + "-" + y, (y + 1) + "-" + (y + 2)];
    let rows = [];
    for (const season of seasons) {
      try {
        const j = await fetchJSONRetry("https://www.thesportsdb.com/api/v1/json/123/lookuptable.php?l=4829&s=" + season, 3);
        if (j.table && j.table.length) {
          rows = j.table.slice(0, 14).map((r, i) => ({
            pos: Number(r.intRank || i + 1),
            team: r.strTeam || "فريق",
            code: (r.strTeamShort || r.strTeam || "؟").slice(0, 4).toUpperCase(),
            c1: "#0f766e", c2: "#ffffff",
            pts: Number(r.intPoints || 0), p: Number(r.intPlayed || 0),
            w: Number(r.intWin || 0), d: Number(r.intDraw || 0), l: Number(r.intLoss || 0)
          })).sort((a, b) => a.pos - b.pos);
          break;
        }
      } catch (_) {}
    }
    const translated = rows.length ? await translateAll(rows.map((r) => r.team)) : [];
    rows.forEach((r, i) => { r.team = translated[i] || r.team; });
    return {
      table: rows,
      scorers: [],
      note: "الترتيب من TheSportsDB (مفتاح مجاني). قائمة الهدافين غير متوفرة في هذه الواجهة المجانية، لذلك لا نعرض أرقاماً مختلقة."
    };
  }

  async function espnStats(key) {
    const y = new Date().getFullYear();
    const urls = [
      WEB + key + "/standings?region=us&lang=en&contentorigin=espn",
      CORE + "leagues/" + key + "/seasons/" + y + "/types/1/leaders?lang=en&region=us"
    ];
    const rs = await Promise.allSettled(urls.map(fetchJSON));
    const standings = rs[0].status === "fulfilled" ? rs[0].value : {};
    let leaders = rs[1].status === "fulfilled" ? rs[1].value : {};
    if (!leaders || !leaders.categories || !leaders.categories.length) {
      try { leaders = await fetchJSON(CORE + "leagues/" + key + "/seasons/" + (y - 1) + "/types/1/leaders?lang=en&region=us"); } catch (_) {}
    }
    return buildStats(standings, leaders || {}, {}, new Map());
  }

  async function statsFor(leagueKey) {
    const key = STATS_LEAGUES.some((l) => l.key === leagueKey) ? leagueKey : "eng.1";
    const hit = statsCache.get(key);
    if (hit && Date.now() - hit.at < STATS_TTL) return hit.data;
    const result = key === "egy" ? await egyptStats() : await espnStats(key);
    statsCache.set(key, { at: Date.now(), data: result });
    return result;
  }

  /* ترجمة أسماء الفرق دفعة واحدة (تُستخدم في لوحات البطولات الإضافية) */
  async function translateTeams(teams, rawNames) {
    const names = [...new Set(rawNames || [])].filter((n) => n && !TEAM_FIX[n]);
    const map = new Map(Object.keys(TEAM_FIX).map((n) => [n, TEAM_FIX[n]]));
    if (names.length) {
      try {
        const tr = await translateAll(names);
        names.forEach((n, i) => map.set(n, tr[i] || n));
      } catch (_) {}
    }
    Object.keys(teams || {}).forEach((id) => {
      const t = teams[id];
      if (map.has(t.name)) t.name = map.get(t.name);
    });
  }

  /* ---------- لوحة بطولة واحدة (مباريات اليوم + الترتيب + الهدافون) ---------- */
  async function leagueBoard(key) {
    const lg = LEAGUES.find((l) => l.key === key) || EXTRA_LEAGUES.find((l) => l.key === key);
    if (!lg) return null;
    const rs = await Promise.allSettled([
      fetchJSONRetry(SITE + key + "/scoreboard?dates=" + dateKey(0), 2),
      espnStats(key)
    ]);
    const sb = rs[0].status === "fulfilled" ? rs[0].value : null;
    const stats = rs[1].status === "fulfilled" ? rs[1].value : { table: [], scorers: [] };
    const built = buildMatches([{ day: "today", league: lg, json: sb }], [lg], new Map());
    await translateTeams(built.teams, built.rawNames);
    return {
      key: key, ar: lg.ar, icon: lg.icon, tsdb: false,
      matches: built.matches.today, teams: built.teams,
      table: (stats && stats.table) || [], scorers: (stats && stats.scorers) || [],
      tableNote: "", note: ""
    };
  }

  /* ---------- لوحة دوري عربي عبر TheSportsDB ---------- */
  async function tsdbBoard(id) {
    const lg = TSDB_LEAGUES.find((l) => l.id === String(id));
    if (!lg) return null;
    const base = "https://www.thesportsdb.com/api/v1/json/123/";
    const seasons = [lg.season, "2026-2027", "2025-2026"].filter((s, i, a) => a.indexOf(s) === i);
    let table = [];
    for (const season of seasons) {
      try {
        const j = await fetchJSONRetry(base + "lookuptable.php?l=" + lg.id + "&s=" + season, 2);
        if (j.table && j.table.length) {
          table = j.table.map((r, i) => ({
            pos: Number(r.intRank || i + 1), team: r.strTeam || "فريق",
            code: (r.strTeamShort || r.strTeam || "؟").slice(0, 4).toUpperCase(),
            c1: "#0f766e", c2: "#ffffff",
            pts: Number(r.intPoints || 0), p: Number(r.intPlayed || 0),
            w: Number(r.intWin || 0), d: Number(r.intDraw || 0), l: Number(r.intLoss || 0)
          })).sort((a, b) => a.pos - b.pos);
          break;
        }
      } catch (_) {}
    }
    const [nextR, pastR] = await Promise.allSettled([
      fetchJSONRetry(base + "eventsnextleague.php?id=" + lg.id, 2),
      fetchJSONRetry(base + "eventspastleague.php?id=" + lg.id, 2)
    ]);
    const next = nextR.status === "fulfilled" ? ((nextR.value && nextR.value.events) || []) : [];
    const past = pastR.status === "fulfilled" ? ((pastR.value && pastR.value.events) || []) : [];
    const allNames = [...new Set(
      table.map((r) => r.team)
        .concat(next.flatMap((e) => [e.strHomeTeam, e.strAwayTeam]))
        .concat(past.flatMap((e) => [e.strHomeTeam, e.strAwayTeam]))
        .filter(Boolean)
    )];
    const nameMap = {};
    try {
      const tr = allNames.length ? await translateAll(allNames) : [];
      allNames.forEach((n, i) => { nameMap[n] = tr[i] || n; });
    } catch (_) {}
    table.forEach((r) => { r.team = nameMap[r.team] || r.team; });
    const ev = (e, withScore) => ({
      id: "tsdb-" + lg.id + "-" + (e.idEvent || e.strEvent || ""),
      league: lg.ar,
      homeName: nameMap[e.strHomeTeam] || e.strHomeTeam || "فريق",
      awayName: nameMap[e.strAwayTeam] || e.strAwayTeam || "فريق",
      hs: withScore && e.intHomeScore != null && e.intHomeScore !== "" ? e.intHomeScore : "-",
      as: withScore && e.intAwayScore != null && e.intAwayScore !== "" ? e.intAwayScore : "-",
      iso: e.strTimestamp || e.dateEvent || "",
      date: e.dateEvent || "",
      time: e.strTime || "",
      round: e.intRound || ""
    });
    return {
      key: "tsdb/" + lg.id, ar: lg.ar, icon: lg.icon, tsdb: true,
      table: table, scorers: [],
      next: next.slice(0, 4).map((e) => ev(e, false)),
      past: past.slice(0, 4).map((e) => ev(e, true)),
      tableNote: "تغطية الجدول المجانية محدودة بخمسة فرق.",
      note: lg.note
    };
  }

  /* ---------- تحميل البطولات الإضافية عند الطلب (لا نُثقل الإقلاع) ---------- */
  let extrasMemo = null;
  async function extras() {
    if (extrasMemo && Date.now() - extrasMemo.at < LOAD_TTL) return extrasMemo.data;
    const calls = EXTRA_LEAGUES.map((l) => ({ league: l, url: SITE + l.key + "/scoreboard?dates=" + dateKey(0) }));
    const rs = await Promise.allSettled(calls.map((c) => fetchJSON(c.url)));
    const results = calls.map((c, i) => ({ day: "today", league: c.league, json: rs[i].status === "fulfilled" ? rs[i].value : null }));
    const built = buildMatches(results, EXTRA_LEAGUES, new Map());
    await translateTeams(built.teams, built.rawNames);
    const data = { matches: built.matches.today, teams: built.teams, at: Date.now() };
    extrasMemo = { at: Date.now(), data: data };
    return data;
  }

  window.KORA_LIVE = {
    load: load, leagues: LEAGUES, commentary: commentary, summary: summary, translate: translateAll,
    stats: statsFor, statsLeagues: STATS_LEAGUES,
    leagueBoard: leagueBoard, tsdbBoard: tsdbBoard, extras: extras,
    extraLeagues: EXTRA_LEAGUES, tsdbLeagues: TSDB_LEAGUES
  };
})();
