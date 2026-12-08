/* ============================================================
   PHAROKORA — واجهة المساعد التحليلي (مستقلة)
   - لا iframe، لا مكتبات خارجية، لا innerHTML لمخرجات النموذج.
   - تعمل فقط عند وجود endpoint حقيقي في window.KORA_CONFIG.ai.endpoint
   ============================================================ */
(function () {
  "use strict";

  var MAX_LEN = 2000;
  var MAX_HISTORY = 8;
  var state = { open: false, busy: false, history: [] };

  function cfg() {
    var c = window.KORA_CONFIG || {};
    var ai = c.ai || {};
    var stored = "";
    try {
      var raw = localStorage.getItem("kora_ai_endpoint");
      if (raw) { var v = JSON.parse(raw); if (typeof v === "string") stored = v; }
    } catch (_) {}
    var ep = ai.endpoint || ai.chatEndpoint || c.aiEndpoint || stored || "";
    ep = typeof ep === "string" ? ep.trim() : "";
    return /^https?:\/\//i.test(ep) ? ep : "";
  }

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "class") n.className = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    if (text != null) n.textContent = text;
    return n;
  }

  var css = ""
    + ".ya-ai-fab{position:fixed;inset-inline-end:18px;inset-block-end:18px;z-index:2147483000;"
    + "min-width:56px;min-height:56px;border:0;border-radius:999px;padding:0 18px;"
    + "background:#0f7b3f;color:#fff;font:600 15px/1.2 system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;"
    + "box-shadow:0 6px 20px rgba(0,0,0,.28);cursor:pointer}"
    + ".ya-ai-fab:hover{background:#0b6432}"
    + ".ya-ai-fab:focus-visible{outline:3px solid #ffd34d;outline-offset:3px}"
    + ".ya-ai-panel{position:fixed;inset-inline-end:18px;inset-block-end:84px;z-index:2147483001;"
    + "width:min(380px,calc(100vw - 24px));max-height:min(560px,calc(100vh - 110px));"
    + "display:flex;flex-direction:column;background:#fff;color:#15221a;border:1px solid #d7e3da;"
    + "border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.3);overflow:hidden;"
    + "font:14px/1.6 system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;direction:rtl}"
    + ".ya-ai-head{display:flex;align-items:center;gap:8px;padding:12px 14px;background:#0f7b3f;color:#fff}"
    + ".ya-ai-head h2{margin:0;font-size:15px;flex:1}"
    + ".ya-ai-head button{min-width:36px;min-height:36px;border:0;border-radius:8px;background:rgba(255,255,255,.15);color:#fff;font-size:18px;cursor:pointer}"
    + ".ya-ai-head button:focus-visible{outline:2px solid #ffd34d;outline-offset:2px}"
    + ".ya-ai-note{padding:8px 14px;background:#fff8e1;color:#5a4300;font-size:12px;border-bottom:1px solid #f0e2b6}"
    + ".ya-ai-log{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px;background:#f6faf7}"
    + ".ya-ai-msg{max-width:85%;padding:9px 12px;border-radius:14px;white-space:pre-wrap;word-break:break-word}"
    + ".ya-ai-msg.user{align-self:flex-start;background:#0f7b3f;color:#fff;border-end-start-radius:4px}"
    + ".ya-ai-msg.bot{align-self:flex-end;background:#fff;border:1px solid #d7e3da;border-end-end-radius:4px}"
    + ".ya-ai-msg.sys{align-self:center;background:#eef2ef;color:#42544a;font-size:12px;text-align:center}"
    + ".ya-ai-form{display:flex;gap:8px;padding:10px;border-top:1px solid #d7e3da;background:#fff}"
    + ".ya-ai-form textarea{flex:1;resize:none;min-height:44px;max-height:120px;padding:10px;border:1px solid #b9c9bf;border-radius:10px;font:inherit;direction:rtl}"
    + ".ya-ai-form textarea:focus-visible{outline:2px solid #0f7b3f;outline-offset:1px}"
    + ".ya-ai-send{min-width:48px;min-height:44px;border:0;border-radius:10px;background:#0f7b3f;color:#fff;font-weight:700;cursor:pointer}"
    + ".ya-ai-send[disabled]{opacity:.55;cursor:not-allowed}"
    + ".ya-ai-send:focus-visible{outline:3px solid #ffd34d;outline-offset:2px}"
    + ".ya-ai-count{padding:0 12px 8px;font-size:11px;color:#6b7d72;text-align:start;background:#fff}"
    + "@media (prefers-reduced-motion:no-preference){.ya-ai-panel{animation:yaIn .18s ease-out}"
    + "@keyframes yaIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}}"
    + "@media (max-width:420px){.ya-ai-fab{inset-inline-end:12px;inset-block-end:12px}"
    + ".ya-ai-panel{inset-inline:12px;inset-block-end:76px;width:auto}}";

  function injectCss() {
    if (document.getElementById("ya-ai-css")) return;
    var s = document.createElement("style");
    s.id = "ya-ai-css";
    s.textContent = css;
    document.head.appendChild(s);
  }

  function build() {
    injectCss();

    var fab = el("button", {
      class: "ya-ai-fab", type: "button", "aria-haspopup": "dialog",
      "aria-expanded": "false", "aria-controls": "ya-ai-panel",
      "aria-label": "فتح المساعد التحليلي"
    }, "اسأل فاروكورا");
    document.body.appendChild(fab);

    var panel = el("section", {
      class: "ya-ai-panel", id: "ya-ai-panel", role: "dialog",
      "aria-modal": "false", "aria-labelledby": "ya-ai-title", hidden: ""
    });

    var head = el("div", { class: "ya-ai-head" });
    head.appendChild(el("h2", { id: "ya-ai-title" }, "المساعد التحليلي"));
    var clearBtn = el("button", { type: "button", "aria-label": "محادثة جديدة", title: "محادثة جديدة" }, "⟲");
    var closeBtn = el("button", { type: "button", "aria-label": "إغلاق المساعد", title: "إغلاق" }, "×");
    head.appendChild(clearBtn);
    head.appendChild(closeBtn);

    var note = el("p", { class: "ya-ai-note" },
      "مساعد تحليلي يعتمد على ما يُرسل له — ليس بثًا مباشرًا ولا مصدر نتائج رسمي.");
    var log = el("div", { class: "ya-ai-log", role: "log", "aria-live": "polite", "aria-relevant": "additions" });

    var form = el("form", { class: "ya-ai-form" });
    var ta = el("textarea", {
      rows: "1", maxlength: String(MAX_LEN), "aria-label": "اكتب سؤالك",
      placeholder: "اسأل عن مباراة، فريق، أو اطلب تحليلًا…"
    });
    var send = el("button", { class: "ya-ai-send", type: "submit" }, "إرسال");
    form.appendChild(ta);
    form.appendChild(send);

    var count = el("div", { class: "ya-ai-count" }, "0 / " + MAX_LEN);

    panel.appendChild(head);
    panel.appendChild(note);
    panel.appendChild(log);
    panel.appendChild(form);
    panel.appendChild(count);
    document.body.appendChild(panel);

    return { fab: fab, panel: panel, log: log, ta: ta, send: send, count: count, clearBtn: clearBtn, closeBtn: closeBtn };
  }

  function scrollLog(log) { log.scrollTop = log.scrollHeight; }

  function addMsg(log, role, text) {
    var cls = role === "user" ? "user" : role === "assistant" ? "bot" : "sys";
    var m = el("div", { class: "ya-ai-msg " + cls }, text);
    log.appendChild(m);
    scrollLog(log);
    return m;
  }

  function setBusy(ui, on) {
    state.busy = on;
    ui.send.disabled = on;
    ui.ta.disabled = on;
    ui.send.textContent = on ? "…" : "إرسال";
  }

  function open(ui) {
    state.open = true;
    ui.panel.hidden = false;
    ui.fab.setAttribute("aria-expanded", "true");
    ui.ta.focus();
  }

  function close(ui) {
    state.open = false;
    ui.panel.hidden = true;
    ui.fab.setAttribute("aria-expanded", "false");
    ui.fab.focus();
  }

  function reset(ui) {
    state.history = [];
    ui.log.textContent = "";
    addMsg(ui.log, "system", "مرحبًا! اسأل عن مباراة أو فريق أو اطلب تحليلًا. اذكر أن الرد قد يعتمد على معلومات غير محدّثة.");
  }

  async function send(ui, text) {
    var endpoint = cfg();
    if (!endpoint) {
      addMsg(ui.log, "system", "المساعد غير مفعّل بعد على هذا الموقع. جرّب لاحقًا.");
      return;
    }
    var msg = text.trim();
    if (!msg) return;

    addMsg(ui.log, "user", msg);
    ui.ta.value = "";
    ui.count.textContent = "0 / " + MAX_LEN;
    setBusy(ui, true);
    var typing = addMsg(ui.log, "assistant", "…");

    var payload = {
      message: msg.slice(0, MAX_LEN),
      history: state.history.slice(-MAX_HISTORY),
      context: (document.title || "").slice(0, 300)
    };

    try {
      var res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      var data = {};
      try { data = await res.json(); } catch (e) { data = {}; }

      if (!res.ok || !data || typeof data.reply !== "string" || !data.reply.trim()) {
        throw new Error((data && data.reply) ? data.reply : "تعذر الحصول على رد الآن (" + res.status + ").");
      }
      typing.textContent = data.reply;
      state.history.push({ role: "user", content: msg });
      state.history.push({ role: "assistant", content: data.reply });
      state.history = state.history.slice(-MAX_HISTORY * 2);
      scrollLog(ui.log);
    } catch (err) {
      typing.textContent = "تعذر الرد الآن. تأكد من الاتصال وحاول مرة أخرى. (" + (err && err.message ? err.message : "خطأ") + ")";
      typing.className = "ya-ai-msg sys";
    } finally {
      setBusy(ui, false);
      ui.ta.focus();
    }
  }

  function init() {
    /* لا نعرض أي زر أو نُنشئ أي طلب ما دام لا يوجد endpoint حقيقي */
    if (!cfg()) return;
    var ui = build();
    reset(ui);

    ui.fab.addEventListener("click", function () {
      if (state.open) close(ui); else open(ui);
    });
    ui.closeBtn.addEventListener("click", function () { close(ui); });
    ui.clearBtn.addEventListener("click", function () { reset(ui); ui.ta.focus(); });

    ui.panel.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); close(ui); }
      if (e.key === "Tab") {
        var f = ui.panel.querySelectorAll('button, textarea, [href], input, select');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    ui.form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (state.busy) return;
      send(ui, ui.ta.value);
    });

    ui.ta.addEventListener("input", function () {
      ui.count.textContent = ui.ta.value.length + " / " + MAX_LEN;
    });

    ui.ta.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        ui.form.dispatchEvent(new Event("submit", { cancelable: true }));
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
