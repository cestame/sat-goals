(() => {
  "use strict";
  const { $, h, api, modal, fmtDate } = SAT;
  const root = $("#root"), qs = new URLSearchParams(location.search);
  const testId = qs.get("id") || "", student = qs.get("student"), TRY = qs.has("preview");
  const L = "ABCD", home = TRY || student ? "/tutor" : "/student";
  let D = null, i = 0, offset = 0, elimOn = false, hidden = false, pop = false, tick = null, saveT = null, warned = false, shownAt = 0, saving = Promise.resolve(), online = true, ending = false, showAns = false, look = false, full = null;
  const out = {};   // crossed-out choices, this browser only
  const modOf = (k) => (D.mods || []).find((m) => k >= m.from && k < m.from + m.count);
  const numOf = (k) => k - (modOf(k)?.from || 0) + 1;
  const heading = () => (D.mods ? `${modOf(i).title}` : D.test.mods[D.mod].title);
  const call = (op, extra) => (TRY ? tryout(op, extra || {}) : api("/api/student", { body: { op, testId, ...extra } }));
  // The tutor's own run-through: same steps as a student's, kept in this page only.
  let T = null;
  async function tryout(op, b) {
    const t = full.test, now = Date.now(), base = { name: "Tutor preview: nothing is saved", test: t };
    const m = () => t.mods[T.mod];
    if (op === "testStart") {
      if (!T) T = { mod: 0, used: 0, answers: full.questions.map(() => ""), secs: full.questions.map(() => 0), flags: [] };
      if (!T.endsAt) { T.at = now; T.endsAt = now + m().minutes * 60e3; }
    }
    if (!T) return { ...base, status: "new" };
    if ((op === "testSave" || op === "testSubmit") && b.mod === T.mod && T.endsAt) {
      const { from, count } = m();
      b.answers.forEach((x, k) => { T.answers[from + k] = x; }); b.secs.forEach((x, k) => { T.secs[from + k] = x; });
      T.flags = [...T.flags.filter((k) => k < from || k >= from + count), ...b.flags.map((k) => k + from)];
      if (op === "testSubmit") { T.used += Math.min(now, T.endsAt) - T.at; T.endsAt = null; if (T.mod < t.mods.length - 1) T.mod++; else T.done = true; }
    }
    if (T.done) return { ...base, status: "done", questions: full.questions, attempt: { answers: T.answers, secs: T.secs, flags: T.flags, used: T.used }, score: full.questions.filter((q, k) => q.ans === T.answers[k]).length };
    if (!T.endsAt) return { ...base, status: "between", mod: T.mod };
    const { from, count } = m(), cut = (x) => x.slice(from, from + count);
    return { ...base, status: "going", now, mod: T.mod, questions: cut(full.questions).map(({ ans, why, skill, ...q }) => q), attempt: { answers: cut(T.answers), secs: cut(T.secs), flags: T.flags.filter((k) => k >= from && k < from + count).map((k) => k - from), endsAt: T.endsAt } };
  }
  const A = () => D.attempt;
  const flagSvg = () => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 16 18"); s.setAttribute("aria-hidden", "true"); const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", "M2 1.5h12v15l-6-4.6-6 4.6z"); s.append(p); return s; };
  const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const left = () => A().endsAt - (Date.now() + offset);
  const blanks = (t) => t.split(/_{4,}/).flatMap((x, k) => (k ? [h("span", { class: "t-blank" }, h("i", { text: "blank" })), x] : [x]));

  function passage(p) {
    return h("div", { class: "t-pass" }, (Array.isArray(p) ? p : [{ p }]).flatMap((b) => [
      b.intro ? h("p", { text: b.intro }) : null,
      b.table ? h("table", {}, h("caption", { text: b.table.title }), h("thead", {}, h("tr", {}, b.table.cols.map((c) => h("th", { scope: "col", text: c })))), h("tbody", {}, b.table.rows.map((r) => h("tr", {}, r.map((c) => h("td", { text: c })))))) : null,
      b.label ? h("h2", { text: b.label }) : null,
      b.p ? h("p", {}, blanks(b.p)) : null,
      b.notes ? h("ul", {}, b.notes.map((n) => h("li", { text: n }))) : null]));
  }

  /* ---------- questions shown from the tutor's PDF ---------- */
  const X0 = 68, X1 = 544;   // the printed column, in points
  let lib = null, doc = null; const panes = new Map(), sheets = new Map();
  const trim = (map, n) => { while (map.size > n) map.delete(map.keys().next().value); };   // keeps tablets from running out of memory
  const viewer = () => (lib ||= import("/assets/vendor/pdf.min.js").then((m) => { m.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdf.worker.min.js"; return m; }).catch((e) => { lib = null; throw e; }));
  const openDoc = () => (doc ||= (async () => {
    const [m, r] = await Promise.all([viewer(), fetch("/api/file?t=" + encodeURIComponent(testId), { credentials: "same-origin" })]);
    if (!r.ok) throw new Error(r.status === 404 ? (TRY || student ? "Add the PDF for this test on your Practice tests page first." : "The questions aren’t here yet. Tell your tutor.") : "The questions didn’t load.");
    return m.getDocument({ data: await r.arrayBuffer() }).promise;
  })().catch((e) => { doc = null; throw e; }));
  function sheet(n, scale) {
    const key = n + "@" + scale; if (!sheets.has(key)) sheets.set(key, (async () => { const p = await (await openDoc()).getPage(n), v = p.getViewport({ scale }), c = document.createElement("canvas"); c.width = Math.ceil(v.width); c.height = Math.ceil(v.height); await p.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: v }).promise; return c; })().catch((e) => { sheets.delete(key); throw e; }));
    trim(sheets, 6); return sheets.get(key);
  }
  async function draw(box, q, k) {
    const scale = Math.min(4, 760 / (X1 - X0) * Math.max(1.5, devicePixelRatio || 1));
    try {
      const cuts = await Promise.all(q.at.map(async ([n, a, b]) => { const s = await sheet(n, scale), c = document.createElement("canvas"); c.width = Math.round((X1 - X0) * scale); c.height = Math.round((b - a) * scale); c.getContext("2d").drawImage(s, Math.round(X0 * scale), Math.round(a * scale), c.width, c.height, 0, 0, c.width, c.height); c.setAttribute("role", "img"); c.setAttribute("aria-label", `Question ${numOf(k)}, shown as a picture of the test page`); return c; }));
      box.replaceChildren(...cuts);
      const next = D.questions[k + 1]; if (next?.at) next.at.forEach(([n]) => sheet(n, scale).catch(() => {}));
    } catch (e) { box.replaceChildren(h("p", { class: "t-off", text: e.message || "The question didn’t load." }), h("button", { type: "button", class: "t-btn alt", text: "Try again", onclick: () => { box.replaceChildren(h("p", { text: "Loading…" })); draw(box, q, k); } })); }
  }
  function pdfPane(q, k) {
    const key = D.status + ":" + (D.mod ?? "") + ":" + k; if (panes.has(key)) return panes.get(key);
    const box = h("div", { class: "t-sheet" }, h("p", { text: "Loading…" })), pane = h("section", { class: "t-pane", tabindex: "0", "aria-label": "Question" }, box);
    panes.set(key, pane); trim(panes, 8); draw(box, q, k); return pane;
  }

  /* ---------- saving ---------- */
  function clockIn() { if (shownAt) A().secs[i] = (A().secs[i] || 0) + (Date.now() - shownAt) / 1000; shownAt = Date.now(); }
  const work = () => ({ answers: A().answers, flags: A().flags, secs: A().secs });
  function save() {
    clearTimeout(saveT); clockIn(); const body = work(), mod = D.mod;
    saving = saving.then(() => call("testSave", { mod, ...structuredClone(body) })).then((r) => { const was = online; online = true; if (ending) return; if (r.status !== "going") route(r); else if (!was) status(); })
      .catch(() => { online = false; status(); if (!ending) saveT = setTimeout(save, 5000); });
    return saving;
  }
  const soon = () => { clearTimeout(saveT); saveT = setTimeout(save, 700); };
  function status() { const s = $("#stat"); if (s) s.replaceChildren(online ? "" : h("span", { class: "t-off", text: "Not saved. Trying again…" })); }
  async function submit() {
    if (ending) return; ending = true; clearTimeout(saveT); clockIn();
    for (;;) {
      try { await saving; const r = await call("testSubmit", { mod: D.mod, ...work() }); return route(r); }
      catch { online = false; status(); await new Promise((r) => setTimeout(r, 4000)); }
    }
  }
  function finish(r) { clearInterval(tick); clearTimeout(saveT); D = { ...r, mods: r.test.mods }; i = 0; pop = false; shownAt = 0; summary(); }

  /* ---------- clock ---------- */
  function paint() {
    const ms = left(), c = $("#clock"); if (ms <= 0) { clearInterval(tick); submit(); }
    if (ms <= 300e3 && !warned) { warned = true; hidden = false; if (ms > 270e3) { const w = h("div", { class: "t-warn", role: "status", text: "5 minutes left" }); document.body.append(w); setTimeout(() => w.remove(), 6000); } if (c) return top(); }
    if (c) { c.querySelector("b").textContent = hidden ? "⏱" : mmss(ms); c.classList.toggle("low", ms <= 300e3); }
  }
  function top() { const old = $(".t-top"); if (old) old.replaceWith(topBar()); paint2(); }
  function paint2() { const c = $("#clock b"); if (c) { c.textContent = hidden ? "⏱" : mmss(left()); $("#clock").classList.toggle("low", left() <= 300e3); } }
  const directions = () => modal("Directions", h("div", { style: "display:grid;gap:10px" },
    h("p", { text: D.test.mode === "pdf" ? "Each question is shown as it’s printed, with its answer choices. Read it, then mark A, B, C, or D beside it. Scroll down if you can’t see all four choices." : D.test.mode === "sheet" ? "Open your own copy of the test to this module. Read each question there and mark your answer here." : "Each question has one or more passages, which may include a table. Read each passage and question carefully, then choose the best answer based on the passage." }),
    h("p", { text: "Every question has one best answer. There’s no penalty for guessing, so answer all of them." })), () => true, "Close");

  function topBar(review) {
    return h("header", { class: "t-top" },
      h("div", { style: "display:grid;gap:2px" }, h("h1", { text: review ? D.test.title : `${D.test.title.split(":").pop().trim()}: ${heading()}` }), review ? null : h("button", { type: "button", class: "t-link", text: "Directions", onclick: directions })),
      review ? h("div", { class: "t-clock" }, h("b", { text: look ? "Answers" : "Review" })) : h("div", { class: "t-clock", id: "clock" }, h("b", { role: "timer", text: "" }), left() > 300e3 ? h("button", { type: "button", class: "t-pill", text: hidden ? "Show" : "Hide", onclick: () => { hidden = !hidden; top(); } }) : null),
      h("div", { class: "t-right" }, review ? h("div", { style: "display:grid;gap:4px;justify-items:end" }, look ? h("button", { type: "button", class: "t-pill", "aria-pressed": String(showAns), text: showAns ? "Hide answers" : "Show answers", onclick: () => { showAns = !showAns; question(true); } }) : null, h("a", { href: home, text: "Back to the site" })) : h("span", { id: "stat", role: "status" })));
  }
  function grid(onPick, review) {
    const cell = (q, k) => {
      const a = A()?.answers[k], res = review ? (look ? "" : !a ? " none" : a === q.ans ? " ok" : " bad") : a ? " set" : "";
      const say = review ? (look ? "" : !a ? ", blank" : a === q.ans ? ", correct" : ", incorrect") : a ? ", answered" : ", not answered";
      return h("button", { type: "button", class: "t-cell" + res + (k === i && pop ? " cur" : "") + (A()?.flags?.includes(k) ? " flag" : ""), "aria-label": `${D.mods ? modOf(k).title + ", " : ""}Question ${numOf(k)}${say}${A()?.flags?.includes(k) ? ", marked for review" : ""}`, text: String(numOf(k)), onclick: () => onPick(k) });
    };
    const cells = D.questions.map(cell);
    return D.mods && D.mods.length > 1 ? h("div", { style: "display:grid;gap:14px" }, D.mods.map((m) => h("div", {}, h("h3", { style: "margin-bottom:10px", text: m.title }), h("div", { class: "t-grid" }, cells.slice(m.from, m.from + m.count))))) : h("div", { class: "t-grid" }, cells);
  }
  const go = (k, review) => { if (!review) { clockIn(); soon(); } i = k; pop = false; question(review); };

  /* ---------- question screen ---------- */
  function question(review) {
    const q = D.questions[i], a = A()?.answers[i] || "", n = D.questions.length, full = D.test.mode === "full", pdf = D.test.mode === "pdf" && (!review || TRY || !!student), key = review && (!look || showAns), of = D.mods ? modOf(i).count : n;
    if (!review && !shownAt) shownAt = Date.now();
    const flagged = A()?.flags?.includes(i);
    const set = (v) => { A().answers[i] = A().answers[i] === v ? "" : v; if (out[i]) out[i].delete(v); soon(); question(); $(`[data-l="${v}"]`)?.focus(); };
    const cross = (v) => { (out[i] ||= new Set()).has(v) ? out[i].delete(v) : out[i].add(v); if (out[i].has(v) && A().answers[i] === v) { A().answers[i] = ""; soon(); } question(); };
    const rows = [...L].map((l, k) => {
      const isOut = !review && out[i]?.has(l), good = key && l === q.ans, bad = review && !look && a === l && l !== q.ans;
      return h("div", { class: "t-row" },
        h("button", { type: "button", role: "radio", "data-l": l, "aria-checked": String(!review && a === l), disabled: !!review, class: "t-ch" + (isOut ? " out" : "") + (good ? " ok" : bad ? " bad" : ""), onclick: () => set(l) },
          h("span", { class: "lt", text: l }), h("span", { class: "tx", text: full ? q.ch[k] : "Choice " + l }), good || bad ? h("span", { class: "say", text: look ? "Correct answer" : good ? (a === l ? "Your answer · Correct" : "Correct answer") : "Your answer" }) : null),
        !review && elimOn ? h("button", { type: "button", class: "t-x" + (isOut ? " un" : ""), "aria-label": `${isOut ? "Bring back" : "Cross out"} choice ${l}`, text: isOut ? "Undo" : l, onclick: () => cross(l) }) : null);
    });
    const secs = Math.round(A()?.secs?.[i] || 0);
    const right = h("section", { class: "t-pane", "aria-label": `Question ${i + 1}` },
      h("div", { class: "t-bar" }, h("span", { class: "t-num", text: String(numOf(i)) }),
        review ? h("span", { class: "small", text: [D.mods && D.mods.length > 1 ? heading() : "", q.skill, !look && secs ? `${mmss(secs * 1000)} spent` : "", flagged ? "Marked" : ""].filter(Boolean).join(" · ") })
          : h("button", { type: "button", class: "t-mark", "aria-pressed": String(!!flagged), onclick: () => { const f = A().flags; A().flags = flagged ? f.filter((x) => x !== i) : [...f, i]; soon(); question(); } }, flagSvg(), "Mark for Review"),
        review ? null : h("button", { type: "button", class: "t-elim", "aria-pressed": String(elimOn), "aria-label": "Cross out answer choices", title: "Cross out answer choices", text: "ABC", onclick: () => { elimOn = !elimOn; question(); } })),
      pdf ? h("p", { class: "t-ask", text: review ? "The question is on the other side." : "Read the question and its choices, then pick your answer here." }) : full ? h("p", { class: "t-ask", text: q.ask }) : h("p", { class: "t-ask", text: review ? "Look back at this question in your copy of the test." : `Read question ${numOf(i)} of ${heading()} in your copy of the test.` }),
      h("div", { role: "radiogroup", "aria-label": "Answer choices" }, rows),
      review && !look && !a ? h("p", { class: "t-off", text: "You left this one blank." }) : null,
      key && q.why ? h("div", { class: "t-why" }, h("b", { text: "Why " + q.ans + ": " }), q.why) : null);
    const last = i === n - 1;
    const popEl = pop ? h("div", { class: "t-pop", role: "dialog", "aria-label": "All questions" }, D.mods && D.mods.length > 1 ? null : h("h2", { text: heading() }), review ? null : h("div", { class: "t-key" }, h("span", { text: "Solid = answered" }), h("span", { text: "Dashed = not answered" }), h("span", { text: "Red flag = for review" })), grid((k) => go(k, review), review),
      h("div", { class: "t-mid", style: "margin-top:18px" }, h("button", { type: "button", class: "t-btn alt", text: review ? (look ? "All questions" : "Go to Results") : "Go to Review Page", onclick: () => { pop = false; review ? summary() : check(); } }))) : null;
    const sheetPane = pdf ? pdfPane(q, i) : null, down = sheetPane?.isConnected ? sheetPane.scrollTop : 0;
    root.replaceChildren(h("div", { class: "t-app" }, topBar(review),
      h("main", { class: "t-main" + (full || pdf ? "" : " one") + (pdf ? " pdf" : "") }, pdf ? sheetPane : full ? h("section", { class: "t-pane", "aria-label": "Passage" }, passage(q.passage)) : null, right),
      h("footer", { class: "t-bot" }, h("span", { class: "t-who", text: D.name || "" }),
        h("button", { type: "button", class: "t-nav", "aria-expanded": String(pop), text: `Question ${numOf(i)} of ${of} ${pop ? "▾" : "▴"}`, onclick: () => { pop = !pop; question(review); } }),
        h("div", { class: "t-go" }, i ? h("button", { type: "button", class: "t-btn", text: "Back", onclick: () => go(i - 1, review) }) : null,
          h("button", { type: "button", class: "t-btn", text: last && review ? (look ? "Done" : "Results") : "Next", onclick: () => (last ? (review ? summary() : check()) : go(i + 1, review)) })), popEl)));
    if (sheetPane) sheetPane.scrollTop = down;
    if (!review) { paint2(); status(); }
  }

  /* ---------- check your work ---------- */
  const lastMod = () => D.mod >= D.test.mods.length - 1;
  function check() {
    clockIn(); shownAt = 0; soon();
    const open = A().answers.filter((x) => !x).length;
    root.replaceChildren(h("div", { class: "t-app" }, topBar(),
      h("main", { class: "t-page" }, h("div", { class: "t-check" }, h("h1", { text: "Check Your Work" }),
        h("p", { style: "text-align:center", text: open ? `You have ${open} unanswered question${open === 1 ? "" : "s"}. There’s no penalty for guessing.` : "You’ve answered every question. Use any time left to check your work." }),
        h("div", { class: "t-box" }, h("div", { class: "t-key" }, h("span", { text: "Solid = answered" }), h("span", { text: "Dashed = not answered" }), h("span", { text: "Red flag = for review" })), grid((k) => { i = k; question(); })))),
      h("footer", { class: "t-bot" }, h("span", { class: "t-who", text: D.name || "" }), h("span"),
        h("div", { class: "t-go" }, h("button", { type: "button", class: "t-btn", text: "Back", onclick: () => question() }),
          h("button", { type: "button", class: "t-btn", text: lastMod() ? "Submit" : "Finish module", onclick: () => modal(lastMod() ? "Submit your test?" : `Finish ${heading()}?`, h("p", { text: (open ? `${open} question${open === 1 ? " is" : "s are"} still blank. ` : "") + (lastMod() ? "You can’t change your answers after you submit." : "You can’t come back to this module after you finish it.") }), async () => { submit(); }, lastMod() ? "Submit" : "Finish module") })))));
    paint2(); status();
  }

  /* ---------- results ---------- */
  function summary() {
    if (look) { root.replaceChildren(h("div", { class: "t-app" }, topBar(true), h("main", { class: "t-page" }, h("div", { class: "t-sum" }, h("h1", { text: D.test.title }), h("p", { style: "text-align:center", text: D.test.about }), h("div", { class: "t-box" }, grid((k) => { i = k; question(true); }, true)))), h("span"))); return; }
    const n = D.questions.length, by = new Map();
    D.questions.forEach((q, k) => { const r = by.get(q.skill) || [0, 0]; r[1]++; if (A().answers[k] === q.ans) r[0]++; by.set(q.skill, r); });
    const used = A().used, multi = D.mods.length > 1;
    const firstMiss = D.questions.findIndex((q, k) => A().answers[k] !== q.ans);
    root.replaceChildren(h("div", { class: "t-app" }, topBar(true), h("main", { class: "t-page" }, h("div", { class: "t-sum" },
      h("h1", { text: student ? `${D.name}’s results` : TRY ? "Preview results" : "Your results" }),
      h("div", { class: "t-box" }, h("div", { class: "t-score" }, `${D.score} of ${n}`, multi ? h("small", { text: D.mods.map((m) => `${m.title}: ${D.questions.slice(m.from, m.from + m.count).filter((q, k) => A().answers[m.from + k] === q.ans).length} of ${m.count}`).join(" · ") }) : null, h("small", { text: `${mmss(used)} of ${D.test.minutes}:00 used` }))),
      h("div", { class: "t-box" }, h("h2", { text: "Questions" }), h("div", { class: "t-key" }, h("span", { text: "Green = right" }), h("span", { text: "Red = wrong" }), h("span", { text: "Red outline = blank" })), grid((k) => { i = k; question(true); }, true)),
      h("div", { class: "t-box" }, h("h2", { text: "By skill" }), h("div", { class: "t-sk" }, [...by].sort((a, b) => a[1][0] / a[1][1] - b[1][0] / b[1][1]).map(([k, r]) => h("div", {}, h("span", { text: k }), h("b", { text: `${r[0]} of ${r[1]}` }))))),
      h("div", { class: "t-mid" }, firstMiss >= 0 ? h("button", { type: "button", class: "t-btn", text: "Review from the first miss", onclick: () => { i = firstMiss; question(true); } }) : null, h("a", { class: "t-btn alt", href: home, text: "Back to the site" })))), h("span")));
  }

  /* ---------- start ---------- */
  function begin(r) {
    D = r; ending = false; hidden = false; elimOn = false; for (const k in out) delete out[k];
    offset = r.now - Date.now(); warned = left() <= 300e3; i = Math.max(0, A().answers.findIndex((x) => !x)); shownAt = 0;
    question(); clearInterval(tick); tick = setInterval(paint, 500);
  }
  function card(title, body, label) {
    const err = h("p", { class: "t-off", role: "alert" });
    const btn = h("button", { type: "button", class: "t-btn", text: label, onclick: async () => { btn.disabled = true; try { if (D.test.mode === "pdf") await viewer().catch(() => { throw new Error("The test screen didn’t load. Check your internet connection and try again."); }); if (D.test.mode === "pdf" && TRY) await openDoc(); begin(await call("testStart")); } catch (e) { err.textContent = e.message; btn.disabled = false; } } });
    root.replaceChildren(h("main", { class: "t-page", style: "height:100%" }, h("div", { class: "t-check" }, h("h1", { text: title }), h("div", { class: "t-box" }, body), err, h("div", { class: "t-mid" }, h("a", { class: "t-btn alt", href: home, text: "Not now" }), TRY ? h("button", { type: "button", class: "t-btn alt", text: "See answers", onclick: () => { D = { status: "look", test: full.test, questions: full.questions, mods: full.test.mods }; look = true; showAns = true; i = 0; question(true); } }) : null, btn), TRY ? h("p", { class: "small", style: "text-align:center", text: "You’re previewing this as the tutor. It works like it does for a student, but nothing is saved." }) : null)));
  }
  function startScreen(r) {
    D = r; const t = r.test, m = t.mods;
    card(t.title, [h("p", { text: t.about }), h("ul", {},
      m.map((x) => h("li", {}, h("b", { text: `${x.title}: ` }), `${x.count} questions, ${x.minutes} minutes`)),
      h("li", { text: "The clock starts when you press Start and keeps running if you close the page. Your answers are saved, so you can come back." }),
      m.length > 1 ? h("li", { text: "When Module 1 ends, you can’t go back to it. Take a short break, then start Module 2." }) : null,
      h("li", { text: "Each module ends by itself when time runs out." }), h("li", { text: "When you finish, you’ll see what you got right and wrong." }))], "Start");
  }
  function between(r) {
    clearInterval(tick); clearTimeout(saveT); shownAt = 0; pop = false; D = r; const m = r.test.mods[r.mod];
    card(`${r.test.mods[r.mod - 1].title} is done`, [h("p", { text: "Your answers are saved. Take a short break if you need one." }), h("p", {}, h("b", { text: `Next: ${m.title}. ` }), `${m.count} questions, ${m.minutes} minutes. The clock starts when you press the button.`)], `Start ${m.title}`);
  }
  function route(r) { if (r.status === "done") finish(r); else if (r.status === "between") between(r); else if (r.status === "new") startScreen(r); else begin(r); }
  addEventListener("visibilitychange", () => { if (D?.status === "going" && !ending) { if (document.hidden) { save(); shownAt = 0; } else if (!shownAt && $(".t-ask")) shownAt = Date.now(); } });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && pop) { pop = false; question(D.status !== "going"); } });
  (async () => {
    try {
      if (TRY) { full = await api("/api/tutor", { body: { op: "testPreview", testId } }); document.title = "Preview · " + full.test.title; return route(await call("testInfo")); }
      if (student) { return finish(await api("/api/tutor", { body: { op: "testResult", id: student, testId } })); }
      const r = await call("testInfo"); document.title = r.test.title;
      route(r);
    } catch (e) { root.replaceChildren(h("div", { class: "t-load" }, h("div", { style: "display:grid;gap:12px;justify-items:center" }, h("p", { text: e.message }), h("a", { class: "t-btn", href: home, text: "Back to the site" })))); }
  })();
})();
