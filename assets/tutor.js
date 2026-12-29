(() => {
  "use strict";
  const { $, h, toast, api, logout, CATEGORIES, KIND, ymd, today, fmtDate, fmtDay, fmtShort, fmtTime, daysUntil, relDay, ago, initials,
    sessionTitle, sessionSub, datebox, splitSessions, markdown, field, categorySelect, skillSelect, modal,
    questionForm, filterQuestions, questionFilters, questionTable, skillStats, skillBars, scoreTotal, scoreChart, scoreList, openScoreModal, goalsCard, homeworkCard, dueBadge, saver, hasUnsaved, clearUnsaved, homeworkTopics, needsHomework, fileList, linkList, uploadButton } = SAT;
  const STATUSES = ["Active", "New", "Paused", "Done"];
  const S = { students: new Map(), cal: {}, unmatched: [], todos: { items: [], dismissed: [] }, open: {}, loaded: false, qf: { result: "miss" } };
  const view = () => $("#view");
  const all = () => [...S.students.values()];
  const shape = (v) => ({ ...v, allQuestions: [...(v.studentQuestions || []), ...(v.questions || [])].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.at - a.at)) });

  /* ---------- server ---------- */
  async function load(refresh) {
    const r = await api("/api/tutor" + (refresh ? "?refresh=1" : ""));
    S.students = new Map(r.students.map((v) => [v.id, shape(v)])); S.cal = r.calendar || {}; S.unmatched = r.unmatched || []; S.reserve = r.reserve || []; S.todos = r.todos || { items: [], dismissed: [] }; S.loaded = true; S.at = Date.now();
  }
  async function op(body) { const r = await api("/api/tutor", { body }); if (r.student) S.students.set(r.student.id, shape(r.student)); return r; }
  const safe = (p) => p.catch((e) => { toast(e.message); throw e; });

  /* ---------- helpers ---------- */
  const latest = (st) => [...(st.scores || [])].filter(scoreTotal).sort((a, b) => ((a.date || "") < (b.date || "") ? 1 : -1))[0];
  const nextSession = (st) => splitSessions((st.sessions || []).filter((s) => !s.cancelled)).upcoming[0];
  function suggestSkill(st) {
    const covered = new Set((st.sessions || []).filter((s) => s.skill && (s.end || s.start) < Date.now()).map((s) => s.skill));
    return skillStats(st.allQuestions).find((v) => v.skill && !covered.has(v.skill) && v.pct < 100);
  }
  function prepToggle(st, s, after) {
    const on = !!s.prepared;
    return h("label", { class: "prep" + (on ? " on" : ""), style: "position:relative" },
      h("input", { type: "checkbox", checked: on, "aria-label": `Prepared for ${st.name} on ${fmtShort(s.start)}`, onchange: async (e) => {
        try { await op({ op: "session", id: st.id, sessionId: s.id, patch: { prepared: e.target.checked } }); } catch (x) { toast(x.message); }
        (after || render)();
      } }), h("span", { class: "o", "aria-hidden": "true" }), on ? "Prepared" : "Not prepped");
  }
  function sessionRow(st, s, opts = {}) {
    const href = `#session/${st.id}/${encodeURIComponent(s.id)}`;
    const past = (s.end || s.start) < Date.now();
    return h("div", { class: "srow" },
      datebox(s.start),
      h("div", { style: "min-width:0;display:grid;gap:2px" },
        h("a", { href, style: "font-weight:700;text-decoration:none;color:inherit", text: opts.showName ? `${st.name} · ${sessionTitle(s)}` : sessionTitle(s) }),
        h("span", { class: "small muted", text: [relDay(s.start), sessionSub(s), KIND[s.kind]].filter(Boolean).join(" · ") })),
      h("div", { class: "ctl" },
        s.cancelled ? h("span", { class: "badge", text: "Cancelled" }) : null,
        past ? (s.notes ? h("span", { class: "badge good", text: "Notes added" }) : h("span", { class: "badge accent", text: "Needs notes" })) : prepToggle(st, s, opts.after),
        h("a", { class: "btn sm", href, text: past ? "Open" : "Plan" })));
  }

  /* ---------- sidebar ---------- */
  function renderRoster() {
    const q = $("#q").value.trim().toLowerCase();
    const list = all().filter((s) => !q || s.name.toLowerCase().includes(q)).sort((a, b) => (a.status === "Done") - (b.status === "Done") || a.name.localeCompare(b.name));
    const cur = location.hash.split("/")[1];
    $("#roster").replaceChildren(...list.map((st) => {
      const n = nextSession(st);
      return h("button", { type: "button", class: "navlink", "aria-current": st.id === cur ? "page" : null, onclick: () => (location.hash = `student/${st.id}`) },
        h("span", { class: "avatar", "aria-hidden": "true", text: initials(st.name) }),
        h("span", { class: "n" }, st.name, st.status !== "Active" ? h("span", { class: "x", text: " · " + st.status }) : null),
        n ? h("span", { class: "x", text: fmtShort(n.start).split(",")[0] }) : null);
    }));
    $("#navHome").setAttribute("aria-current", !location.hash || location.hash === "#home" ? "page" : "false");
    $("#navTests").setAttribute("aria-current", location.hash === "#tests" ? "page" : "false");
  }

  /* ---------- overview ---------- */
  function renderHome() {
    const now = Date.now(), wk = now + 7 * 86400e3;
    const rows = all().flatMap((st) => (st.sessions || []).filter((s) => !s.cancelled).map((s) => ({ st, s })));
    const week = rows.filter(({ s }) => (s.end || s.start) >= now && s.start <= wk).sort((a, b) => a.s.start - b.s.start);
    const later = rows.filter(({ s }) => s.start > wk).length;
    const weekAgo = ymd(new Date(now - 7 * 86400e3));
    const qWeek = all().reduce((t, st) => t + st.allQuestions.filter((q) => q.date >= weekAgo).length, 0);
    const unprepped = week.filter(({ s }) => !s.prepared).length;
    const td = todoData(rows, now);
    const stat = (v, l, alert) => h("div", { class: "stat" + (alert ? " alert" : "") }, h("div", { class: "v", text: v }), h("div", { class: "l", text: l }));
    const days = h("div", {});
    let day = "", list = null;
    for (const { st, s } of week) {
      const k = ymd(new Date(s.start));
      if (k !== day) { day = k; days.append(h("div", { class: "card-h", style: "padding:10px 20px;background:var(--surface-2)" }, h("span", { class: "eyebrow", text: (relDay(s.start) ? relDay(s.start) + " · " : "") + fmtDay(s.start) }))); list = h("div", { class: "list" }); days.append(list); }
      list.append(sessionRow(st, s, { showName: true }));
    }
    const calLine = S.cal.configured === false ? "Calendar not connected" : S.cal.error ? S.cal.error : S.cal.at ? `Synced from Google Calendar ${ago(S.cal.at)}` : "";
    view().replaceChildren(
      h("div", { class: "page-head" }, h("div", { class: "grow" }, h("span", { class: "eyebrow", text: fmtDay(Date.now()) }), h("h1", { text: "Overview" })),
        h("span", { class: "small " + (S.cal.error ? "err" : "muted"), text: calLine }),
        h("button", { type: "button", class: "btn sm", text: "Sync calendar", onclick: async (e) => { e.target.disabled = true; try { await load(true); render(); toast("Calendar synced"); } catch (x) { toast(x.message); } e.target.disabled = false; } })),
      h("div", { class: "stats" }, stat(week.length, "sessions in the next 7 days"), stat(unprepped, unprepped ? "not prepped yet" : "all prepped", unprepped > 0),
        stat(td.notes.length, td.notes.length ? "sessions need notes" : "notes all added", td.notes.length > 0), stat(td.hw.length, td.hw.length ? "sessions need homework" : "homework all assigned", td.hw.length > 0), stat(qWeek, "questions logged this week")),
      todoCard(td),
      h("div", { class: "card" }, h("div", { class: "card-h" }, h("h2", { text: "This week" }), later ? h("span", { class: "small muted", text: `${later} more later` }) : null),
        week.length ? days : h("div", { class: "empty", text: "No sessions in the next 7 days. Sessions come from events titled “SAT - Name” on your Tutoring calendar." })),
      S.unmatched.length ? h("div", { class: "card" }, h("div", { class: "card-h" }, h("h2", { text: "Calendar names not on your roster" })),
        h("div", { class: "list" }, [...new Map(S.unmatched.map((e) => [e.name, e])).values()].map((e) => h("div", { class: "srow" }, h("span", { class: "avatar", text: initials(e.name) }),
          h("div", {}, h("div", { style: "font-weight:600", text: e.name }), h("div", { class: "small muted", text: "Next: " + fmtShort(e.start) })),
          h("div", { class: "ctl" }, h("button", { type: "button", class: "btn sm", text: "Link to student", onclick: () => openLinkModal(e.name) }),
            h("button", { type: "button", class: "btn sm primary", text: "Add as new", onclick: () => safe(op({ op: "addStudent", name: e.name, calNames: [e.name] })).then(async () => { await load(false); render(); toast("Added " + e.name); }) })))))) : null);
  }
  /* ---------- to-do list (overview) ---------- */
  const TODO_DAYS = 60;   // auto reminders look back this far
  const skipped = (k) => (S.todos.dismissed || []).includes(k);
  const hasHw = (st, s) => !!(s.homework && s.homework.trim()) || (st.files || []).some((f) => f.scope === "session" && f.sessionId === s.id);
  function todoData(rows, now) {
    const since = now - TODO_DAYS * 86400e3;
    const past = rows.filter(({ s }) => (s.end || s.start) < now && (s.end || s.start) > since).sort((a, b) => b.s.start - a.s.start);
    const key = (kind, st, s) => `${kind}:${st.id}:${s ? s.id : ""}`;
    const notes = past.filter(({ st, s }) => !(s.notes && s.notes.trim()) && !skipped(key("notes", st, s))).map((r) => ({ ...r, key: key("notes", r.st, r.s) }));
    const hw = past.filter(({ st, s }) => !hasHw(st, s) && !skipped(key("hw", st, s))).map((r) => ({ ...r, key: key("hw", r.st, r.s) }));
    const prep = rows.filter(({ s }) => s.start >= now && s.start <= now + 2 * 86400e3 && !s.prepared).sort((a, b) => a.s.start - b.s.start);
    const book = all().filter((st) => !["Paused", "Done"].includes(st.status) && !nextSession(st))
      .map((st) => ({ st, last: (st.sessions || []).filter((s) => !s.cancelled && s.start < now).sort((a, b) => b.start - a.start)[0], key: `book:${st.id}:` + ymd(new Date(now)).slice(0, 7) }))
      .filter((r) => !skipped(r.key)).sort((a, b) => (b.last?.start || 0) - (a.last?.start || 0));
    const mine = S.todos.items || [];
    const open = mine.filter((i) => !i.done).length;
    return { notes, hw, prep, book, mine, total: open + notes.length + hw.length + prep.length + book.length };
  }
  async function todoOp(body) {
    const r = await api("/api/tutor", { body });
    if (r.todos) S.todos = r.todos;
    renderHome();
  }
  function todoGroup(id, title, sub, items, rowFn) {
    if (!items.length) return null;
    const open = S.open[id], shown = open ? items : items.slice(0, 5);
    return h("div", { class: "todo-group" },
      h("div", { class: "todo-gh" }, h("h3", { text: title }), h("span", { class: "badge" + (items.length ? " accent" : ""), text: String(items.length) }), sub ? h("span", { class: "xs muted grow", text: sub }) : null),
      h("div", { class: "list" }, shown.map(rowFn)),
      items.length > 5 ? h("button", { type: "button", class: "btn sm ghost todo-more", text: open ? "Show fewer" : `Show all ${items.length}`, onclick: () => { S.open[id] = !open; renderHome(); } }) : null);
  }
  const skipBtn = (k, label = "Skip") => h("button", { type: "button", class: "btn sm ghost", text: label, title: "Hide this reminder", onclick: () => safe(todoOp({ op: "todoDismiss", key: k })) });
  function todoSessionRow({ st, s, key }, kind) {
    const href = `#session/${st.id}/${encodeURIComponent(s.id)}`;
    const topics = kind === "hw" && s.notes ? homeworkTopics(s, st.allQuestions).slice(0, 3) : [];
    return h("div", { class: "srow" }, datebox(s.start),
      h("div", { style: "min-width:0;display:grid;gap:4px" },
        h("a", { href, style: "font-weight:700;text-decoration:none;color:inherit", text: `${st.name} · ${sessionTitle(s)}` }),
        h("span", { class: "small muted", text: [relDay(s.start) || fmtShort(s.start), KIND[s.kind], kind === "hw" && !s.notes ? "no notes yet either" : ""].filter(Boolean).join(" · ") }),
        topics.length ? h("div", { class: "row", style: "gap:6px" }, h("span", { class: "xs muted", text: "Suggested:" }), topics.map((x) => h("span", { class: "badge brand", title: x.why, text: x.skill }))) : null),
      h("div", { class: "ctl" }, kind === "hw" ? skipBtn(key, "No homework") : skipBtn(key),
        h("a", { class: "btn sm primary", href: kind === "hw" ? href + "#hw" : href, text: kind === "hw" ? "Add homework" : "Add notes" })));
  }
  function todoCard(td) {
    const text = h("input", { type: "text", placeholder: "Add a to-do, e.g. Send Joshua the grammar rules sheet", maxlength: "300", "aria-label": "New to-do" });
    const due = h("input", { type: "date", "aria-label": "Due date (optional)", style: "width:auto" });
    const add = async () => { if (!text.value.trim()) { text.focus(); return; } const v = text.value; text.value = ""; await safe(todoOp({ op: "todoAdd", text: v, due: due.value })); };
    text.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    const today = ymd(new Date());
    const mine = [...td.mine].sort((a, b) => (a.done - b.done) || ((a.due || "9999") < (b.due || "9999") ? -1 : (a.due || "9999") > (b.due || "9999") ? 1 : a.at - b.at));
    const doneCount = mine.filter((i) => i.done).length;
    const mineRow = (i) => h("div", { class: "todo-item" + (i.done ? " done" : "") },
      h("input", { type: "checkbox", checked: i.done, "aria-label": (i.done ? "Mark not done: " : "Mark done: ") + i.text, onchange: (e) => safe(todoOp({ op: "todoToggle", tid: i.id, done: e.target.checked })) }),
      h("span", { class: "grow", text: i.text }),
      i.due ? h("span", { class: "badge" + (!i.done && i.due < today ? " bad" : !i.done && i.due === today ? " accent" : ""), text: (i.due < today && !i.done ? "Overdue · " : i.due === today ? "Today · " : "Due ") + fmtDate(i.due) }) : null,
      h("button", { type: "button", class: "icon-btn", "aria-label": "Delete to-do: " + i.text, title: "Delete", text: "×", onclick: () => safe(todoOp({ op: "todoDelete", tid: i.id })) }));
    const sk = S.todos.dismissed || [];
    return h("div", { class: "card private todo" },
      h("div", { class: "card-h" }, h("h2", { text: "To-do" }), h("span", { class: "small muted", text: td.total ? `${td.total} open · every session needs notes and homework` : "All caught up" })),
      h("div", { class: "todo-group" },
        h("div", { class: "todo-gh" }, h("h3", { text: "Your to-dos" }), h("span", { class: "badge", text: String(mine.length - doneCount) })),
        h("div", { class: "todo-add" }, text, due, h("button", { type: "button", class: "btn primary sm", text: "Add", onclick: add })),
        mine.length ? h("div", { class: "todo-items" }, mine.map(mineRow)) : h("div", { class: "xs muted", style: "padding:2px 0 4px", text: "Nothing here yet. Reminders about sessions are added for you below." }),
        doneCount ? h("button", { type: "button", class: "btn sm ghost todo-more", text: `Clear ${doneCount} done`, onclick: () => safe(todoOp({ op: "todoClearDone" })) }) : null),
      todoGroup("notes", "Add session notes", "Paste your Granola notes", td.notes, (r) => todoSessionRow(r, "notes")),
      todoGroup("hw", "Assign homework", "Homework text or attached files", td.hw, (r) => todoSessionRow(r, "hw")),
      todoGroup("prep", "Prep for upcoming sessions", "Next 48 hours", td.prep, ({ st, s }) => sessionRow(st, s, { showName: true, after: renderHome })),
      todoGroup("book", "Book a next session", "No upcoming session on the calendar", td.book, ({ st, last, key }) => h("div", { class: "srow" },
        h("span", { class: "avatar", text: initials(st.name) }),
        h("div", { style: "min-width:0;display:grid;gap:2px" }, h("a", { href: `#student/${st.id}`, style: "font-weight:700;text-decoration:none;color:inherit", text: st.name }),
          h("span", { class: "small muted", text: last ? "Last session " + fmtShort(last.start) : "No sessions yet" })),
        h("div", { class: "ctl" }, skipBtn(key, "Skip this month")))),
      sk.length ? h("div", { class: "todo-foot" }, h("button", { type: "button", class: "btn sm ghost", text: `Bring back ${sk.length} skipped reminder${sk.length === 1 ? "" : "s"}`, onclick: async () => { for (const k of sk) await api("/api/tutor", { body: { op: "todoUndismiss", key: k } }); await load(false); renderHome(); } })) : null);
  }
  function hwReminderRow(st, s) {
    const href = `#session/${st.id}/${encodeURIComponent(s.id)}`;
    const topics = homeworkTopics(s, st.allQuestions);
    return h("div", { class: "srow" }, datebox(s.start),
      h("div", { style: "min-width:0;display:grid;gap:6px" },
        h("a", { href, style: "font-weight:700;text-decoration:none;color:inherit", text: `${st.name} · ${sessionTitle(s)}` }),
        topics.length ? h("div", { class: "row", style: "gap:6px" }, h("span", { class: "xs muted", text: "Suggested topics:" }), topics.slice(0, 3).map((x) => h("span", { class: "badge brand", title: x.why, text: x.skill })))
          : h("span", { class: "xs muted", text: "No SAT skills spotted in the notes. Pick topics from the session." })),
      h("div", { class: "ctl" }, h("a", { class: "btn sm primary", href: href + "#hw", text: "Add homework" })));
  }
  function openLinkModal(calName) {
    const sel = h("select", { id: "lk_st" }, all().map((s) => h("option", { value: s.id, text: s.name })));
    modal(`Link “${calName}”`, field("This calendar name belongs to", sel), async () => {
      const st = S.students.get(sel.value);
      await op({ op: "profile", id: st.id, calNames: [...new Set([...(st.calNames || []), calName])] });
      await load(false); render(); toast("Linked");
    }, "Link");
  }

  /* ---------- student ---------- */
  function renderStudent(id, tab) {
    const st = S.students.get(id);
    if (!st) { view().replaceChildren(h("div", { class: "card" }, h("div", { class: "card-b" }, h("h2", { text: "Student not found" }), h("a", { href: "#home", text: "Back to overview" })))); return; }
    tab = tab || "overview";
    const p = st.profile || {}, d = daysUntil(p.testDate), lt = latest(st);
    const statusSel = h("select", { id: "st_status", style: "width:auto;height:34px", "aria-label": "Status", onchange: (e) => safe(op({ op: "tutor", id, patch: { status: e.target.value } })).then(render) }, STATUSES.map((s) => h("option", { value: s, text: s })));
    statusSel.value = st.status || "Active";
    const tabs = [["overview", "Overview"], ["sessions", "Sessions"], ["questions", "Questions"], ["plan", "Plan & notes"]];
    const stat = (v, l, alert) => h("div", { class: "stat" + (alert ? " alert" : "") }, h("div", { class: "v", text: v }), h("div", { class: "l", text: l }));
    const misses = st.allQuestions.filter((q) => q.result !== "right").length;
    const body = { overview: studentOverview, sessions: studentSessions, questions: studentQuestions, plan: studentPlan }[tab] || studentOverview;
    view().replaceChildren(
      h("div", { class: "page-head" },
        h("span", { class: "avatar", style: "width:48px;height:48px;font-size:17px", text: initials(st.name) }),
        h("div", { class: "grow" }, h("h1", { text: st.name }), h("p", { class: "muted small", text: [p.grade && `${p.grade} grade`, p.school, p.contact].filter(Boolean).join(" · ") || "No profile details yet" })),
        statusSel, h("button", { type: "button", class: "btn sm", text: "Edit profile", onclick: () => openProfileModal(st) })),
      h("div", { class: "stats" },
        stat(p.testDate ? (d >= 0 ? `${d}d` : "Done") : "—", p.testDate ? `to test day · ${fmtDate(p.testDate)}` : "no test date set", d != null && d >= 0 && d <= 21),
        stat(lt ? scoreTotal(lt) : "—", lt ? `latest · ${lt.type}` : "no scores yet"),
        stat(p.target ?? "—", lt && p.target ? `target · ${Math.max(0, p.target - scoreTotal(lt))} to go` : "target"),
        stat(misses, `missed or guessed · ${st.allQuestions.length} logged`)),
      h("div", { class: "tabs", role: "tablist" }, tabs.map(([k, l]) => h("a", { role: "tab", href: `#student/${id}/${k}`, "aria-selected": String(k === tab), text: l }))),
      body(st));
  }
  function studentOverview(st) {
    const id = st.id, p = st.profile || {};
    const { upcoming, past } = splitSessions((st.sessions || []).filter((s) => !s.cancelled));
    const sug = suggestSkill(st);
    const chart = scoreChart(st.scores || [], p.target);
    return h("div", { class: "cols" },
      h("div", { class: "stack" },
        h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Upcoming sessions" }), h("button", { type: "button", class: "btn sm", text: "Add session", onclick: () => openAddSession(st) })),
          h("div", { class: "list" }, upcoming.length ? upcoming.slice(0, 4).map((s) => sessionRow(st, s)) : [h("div", { class: "empty", text: `Nothing scheduled. Title an event “SAT - ${st.name}” on your Tutoring calendar, or add a session here.` })])),
        studentTestsCard(st),
        homeworkCard(st.sessions || [], { isDone: (s) => st.hw && st.hw[s.id], href: (s) => `#session/${id}/${encodeURIComponent(s.id)}`, emptyText: "No homework assigned. Add it on a session page.", title: "Homework", files: st.files || [], studentId: id }),
        sug ? h("div", { class: "callout" }, h("strong", { text: "Suggested next skill: " }), `${sug.skill} (${CATEGORIES[sug.cat].name}), ${sug.right}/${sug.n} right so far.`) : null,
        h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Previous sessions" }), h("a", { class: "small", href: `#student/${id}/sessions`, text: "All sessions" })),
          h("div", { class: "list" }, past.length ? past.slice(0, 5).map((s) => sessionRow(st, s)) : [h("div", { class: "empty", text: "No past sessions yet." })])),
        h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Weakest skills" }), h("a", { class: "small", href: `#student/${id}/questions`, text: "Question log" })), h("div", { class: "card-b" }, skillBars(st.allQuestions, 6)))),
      h("div", { class: "stack" },
        resourcesCard(st),
        goalsCard((p.goals || []).map((g) => ({ ...g })), (goals) => safe(op({ op: "profile", id, profile: { goals } })), { id: "tg_new", title: "Goals", badge: "Student can edit too", empty: "No goals yet." }),
        h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Scores" }), h("button", { type: "button", class: "btn sm", text: "Add score", onclick: () => openScoreModal(async (score) => { await op({ op: "addScore", id, score }); render(); toast("Score added"); }) })),
          h("div", { class: "card-b" }, chart, scoreList(st.scores || [], { canDelete: () => true, onDelete: (s) => safe(op({ op: "deleteScore", id, scoreId: s.id })).then(render) }), SAT.domainBars(SAT.latestBreakdown(st.scores)))),
        p.about ? h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "About" })), h("div", { class: "card-b" }, markdown(p.about))) : null));
  }
  function resourcesCard(st) {
    const id = st.id, files = (st.files || []).filter((f) => f.scope !== "session");
    const delFile = (f) => { if (!confirm(`Delete ${f.name}? The student will no longer see it.`)) return; safe(op({ op: "deleteFile", id, fileId: f.id })).then(() => { render(); toast("Deleted"); }); };
    const links = st.links || [];
    const delLink = (l) => { if (!confirm(`Remove the link "${l.title}"? The student will no longer see it.`)) return; safe(op({ op: "deleteLink", id, linkId: l.id })).then(() => { render(); toast("Removed"); }); };
    const addLink = () => {
      const title = h("input", { type: "text", id: "ln_title", maxlength: "120", placeholder: "e.g. Vocab flashcards" });
      const url = h("input", { type: "url", id: "ln_url", maxlength: "600", placeholder: "https://" });
      modal("Add a link", h("div", { style: "display:grid;gap:12px" }, field("Link", url), field("Name", title, "What the student sees")), async () => {
        await op({ op: "addLink", id, link: { title: title.value, url: url.value } }); render(); toast("Link added");
      });
    };
    return h("div", { class: "card" },
      h("div", { class: "card-h" }, h("h3", { text: "Resources" }), h("div", { class: "row", style: "gap:8px" }, h("button", { type: "button", class: "btn sm", text: "Add link", onclick: addLink }), uploadButton("Upload files", { studentId: id, scope: "profile", addRecord: (file) => op({ op: "addFile", id, file }), onDone: () => { if (!hasUnsaved()) render(); } }))),
      h("div", { class: "card-b", style: "display:grid;gap:10px" }, linkList(links, { onDelete: delLink }), fileList(files, { studentId: id, onDelete: delFile, empty: links.length ? null : "No files or links yet. Upload practice tests or worksheets, or add a link. The student can see them." })));
  }
  function studentSessions(st) {
    const { upcoming, past } = splitSessions(st.sessions || []);
    return h("div", { class: "stack" },
      h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Upcoming" }), h("button", { type: "button", class: "btn sm", text: "Add session", onclick: () => openAddSession(st) })),
        h("div", { class: "list" }, upcoming.length ? upcoming.map((s) => sessionRow(st, s)) : [h("div", { class: "empty", text: "No upcoming sessions." })])),
      h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Previous" })),
        h("div", { class: "list" }, past.length ? past.map((s) => sessionRow(st, s)) : [h("div", { class: "empty", text: "No past sessions yet." })])));
  }
  function studentQuestions(st) {
    const id = st.id;
    const table = h("div", {});
    const redraw = () => table.replaceChildren(questionTable(filterQuestions(st.allQuestions, S.qf), { sessions: st.sessions, showBy: true, canDelete: () => true,
      onDelete: (q) => safe(op({ op: "deleteQuestion", id, qid: q.id })).then(render) }));
    redraw();
    return h("div", { class: "cols" },
      h("div", { class: "stack" },
        h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Questions they've struggled with" }), h("span", { class: "xs muted", text: `${st.allQuestions.length} logged` })),
          h("div", { class: "card-b", style: "padding-bottom:0" }, questionFilters(S.qf, redraw, { showBy: true })), h("div", { class: "card-b tight" }, table)),
        h("details", { class: "card" }, h("summary", { class: "card-h" }, h("h3", { text: "Log a question for this student" }), h("span", { class: "btn sm", text: "Open" })),
          h("div", { class: "card-b" }, questionForm("tq", async (q) => { await op({ op: "addQuestion", id, question: q }); render(); }, { sessions: st.sessions })))),
      h("div", { class: "stack" }, h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Accuracy by skill" })), h("div", { class: "card-b" }, skillBars(st.allQuestions, 14)))));
  }
  function studentPlan(st) {
    const id = st.id, plan = st.plan && Array.isArray(st.plan.steps) ? st.plan : { summary: "", steps: [] };
    const cur = plan.steps.findIndex((s) => !s.done);
    const setPlan = (np) => safe(op({ op: "tutor", id, patch: { plan: np } })).then(render);
    const latestPlan = () => { const s = S.students.get(id); return s.plan && s.plan.steps ? s.plan : { summary: "", steps: [] }; };
    const notes = h("textarea", { id: "pn_notes", rows: "8", value: st.notes || "", placeholder: "Anything you want to remember: learning style, parent notes, what's working…" });
    const sv = saver("notes:" + id, [notes], () => op({ op: "tutor", id, patch: { notes: notes.value } }));
    return h("div", { class: "cols" },
      h("div", { class: "card private" }, h("div", { class: "card-h" }, h("h3", { text: "Course plan" }), h("button", { type: "button", class: "btn sm", text: "Paste a plan", onclick: () => openPastePlan(st) })),
        h("div", { class: "card-b" },
          plan.summary ? h("p", {}, h("strong", { text: "Strategy: " }), plan.summary) : null,
          plan.steps.length ? h("div", { style: "display:grid;gap:8px" }, plan.steps.map((s, i) => {
            const upd = (patch) => { const L = latestPlan(); return { ...L, steps: L.steps.map((x) => (x.id === s.id ? { ...x, ...patch } : x)) }; };
            return h("div", { class: "row", style: `align-items:flex-start;padding:10px 12px;border-radius:10px;border:1px solid ${i === cur ? "var(--accent)" : "var(--line-2)"};background:${i === cur ? "var(--accent-soft)" : "var(--surface-2)"};${s.done ? "opacity:.6" : ""}` },
              h("input", { type: "checkbox", checked: s.done, "aria-label": `Step ${i + 1} done`, style: "margin-top:3px;width:16px;height:16px;accent-color:var(--brand)", onchange: (e) => setPlan(upd({ done: e.target.checked })) }),
              h("div", { class: "grow", style: "display:grid;gap:2px" }, h("strong", { text: s.title }), s.focus ? h("span", { class: "small muted", text: s.focus }) : null),
              i === cur ? h("span", { class: "badge accent", text: "Current" }) : null,
              h("button", { type: "button", class: "btn ghost icon sm", "aria-label": `Remove step ${i + 1}`, text: "✕", onclick: () => { const L = latestPlan(); setPlan({ ...L, steps: L.steps.filter((x) => x.id !== s.id) }); } }));
          })) : h("p", { class: "muted", text: "No plan yet. Paste one (I can write it with you in Claude), or add steps one at a time." }),
          h("form", { class: "row", onsubmit: (e) => { e.preventDefault(); const t = e.target.querySelector("input"); if (!t.value.trim()) return; const L = latestPlan(); setPlan({ ...L, steps: [...L.steps, { title: t.value.trim(), focus: "", done: false }] }); } },
            h("input", { type: "text", id: "pl_new", placeholder: "Add a step, e.g. Week 3: Boundaries", "aria-label": "New plan step", class: "grow", style: "flex:1" }), h("button", { type: "submit", class: "btn", text: "Add" })))),
      h("div", { class: "card private" }, h("div", { class: "card-h" }, h("h3", { text: "Private notes" })), h("div", { class: "card-b" }, notes, sv.bar)));
  }
  function openPastePlan(st) {
    const ta = h("textarea", { id: "pp_text", rows: "12", class: "code", placeholder: "Strategy: Math first, then grammar\nWeek 1: Linear equations | slope, systems, Desmos checks\nWeek 2: Bluebook test 2 | full test, review misses" });
    modal(`Paste a plan for ${st.name}`, h("div", { style: "display:grid;gap:10px" }, h("p", { class: "small muted", text: "One step per line. Put details after a | or a dash. A first line starting with “Strategy:” becomes the summary. This replaces the current steps." }), ta), async () => {
      let summary = ""; const steps = [];
      for (const raw of ta.value.split("\n")) {
        const line = raw.trim().replace(/^[-*•]\s*/, ""); if (!line) continue;
        const m = line.match(/^(strategy|summary)\s*:\s*(.+)$/i); if (m) { summary = m[2]; continue; }
        const parts = line.split(/\s+\|\s+|\s+[—–]\s+/); steps.push({ title: parts.shift(), focus: parts.join(" — "), done: false });
      }
      if (!steps.length) throw new Error("No steps found. Put one step on each line.");
      await op({ op: "tutor", id: st.id, patch: { plan: { summary: summary || st.plan?.summary || "", steps } } }); render(); toast(`Plan saved: ${steps.length} steps`);
    }, "Save plan");
  }
  function openProfileModal(st) {
    const p = st.profile || {};
    const i = { name: h("input", { type: "text", id: "m_name", value: st.name }), grade: h("input", { type: "text", id: "m_grade", value: p.grade || "" }), school: h("input", { type: "text", id: "m_school", value: p.school || "" }),
      contact: h("input", { type: "text", id: "m_contact", value: p.contact || "" }), test: h("input", { type: "date", id: "m_test", value: p.testDate || "" }),
      target: h("input", { type: "number", id: "m_target", min: "400", max: "1600", step: "10", value: p.target ?? "" }),
      cal: h("input", { type: "text", id: "m_cal", value: (st.calNames || []).join(", ") }),
      about: h("textarea", { id: "m_about", rows: "5", value: p.about || "", placeholder: "From their Varsity Tutors profile: background, accommodations, learning style, parent notes" }) };
    let armed = false;
    const del = h("button", { type: "button", class: "btn danger sm", text: "Delete student", onclick: async (e) => {
      if (!armed) { armed = true; e.target.textContent = "Click again to delete everything"; return; }
      try { await op({ op: "deleteStudent", id: st.id }); } catch (x) { toast(x.message); return; }
      S.students.delete(st.id); $("#modalRoot").replaceChildren(); location.hash = "home"; render(); toast("Deleted");
    } });
    modal("Edit profile", h("div", { style: "display:grid;gap:12px" },
      h("div", { class: "grid2" }, field("Name", i.name), field("Grade", i.grade), field("School", i.school), field("Contact", i.contact), field("Test date", i.test), field("Target", i.target)),
      field("Calendar names", i.cal, "as written after “SAT - ”, comma-separated"), field("About", i.about), h("div", {}, del)), async () => {
      if (!i.name.value.trim()) throw new Error("Add a name.");
      if (i.target.value && !(Number(i.target.value) >= 400 && Number(i.target.value) <= 1600)) throw new Error("Target should be between 400 and 1600.");
      await op({ op: "profile", id: st.id, name: i.name.value, calNames: i.cal.value.split(",").map((s) => s.trim()).filter(Boolean),
        profile: { grade: i.grade.value, school: i.school.value, contact: i.contact.value, testDate: i.test.value, target: i.target.value, about: i.about.value } });
      render(); toast("Saved");
    });
  }
  function openAddSession(st) {
    const date = h("input", { type: "date", id: "as_date", value: today() }), time = h("input", { type: "time", id: "as_time", value: "16:00" });
    const mins = h("input", { type: "number", id: "as_mins", value: "60", min: "15", step: "15" });
    const kind = h("select", { id: "as_kind" }, h("option", { value: "", text: "Automatic (Diagnostic if it's their first session)" }), Object.entries(KIND).map(([k, l]) => h("option", { value: k, text: l })));
    modal("Add a session", h("div", { style: "display:grid;gap:12px" }, h("p", { class: "small muted", text: "Use this for sessions that aren't on your calendar. Calendar sessions appear on their own." }),
      h("div", { class: "grid3" }, field("Date", date), field("Start", time), field("Minutes", mins)), field("Type", kind)), async () => {
      if (!date.value) throw new Error("Pick a date.");
      const off = -new Date(`${date.value}T${time.value || "16:00"}:00`).getTimezoneOffset(); const sign = off >= 0 ? "+" : "-"; const a = Math.abs(off);
      const r = await op({ op: "addSession", id: st.id, date: date.value, time: time.value, mins: mins.value, offset: `${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`, patch: kind.value ? { kind: kind.value } : {} });
      location.hash = `session/${st.id}/${encodeURIComponent(r.sessionId)}`;
    }, "Add session");
  }

  /* ---------- one session ---------- */
  function renderSession(studentId, sessionId) {
    const st = S.students.get(studentId), s = st && st.sessions.find((x) => x.id === sessionId);
    if (!s) { view().replaceChildren(h("div", { class: "card" }, h("div", { class: "card-b" }, h("h2", { text: "Session not found" }), h("a", { href: "#home", text: "Back to overview" })))); return; }
    const past = (s.end || s.start) < Date.now();
    const save = (patch) => op({ op: "session", id: studentId, sessionId, patch });
    const refreshIfClean = () => { if (!hasUnsaved()) renderSessionKeep(); };
    const area = (key, rows, ph, cls) => h("textarea", { id: "se_" + key, rows: String(rows), value: s[key] || "", placeholder: ph, class: cls || null });
    const preview = (t) => { const box = h("div", { hidden: true }); const btn = h("button", { type: "button", class: "btn ghost sm", text: "Preview", onclick: () => { const on = box.hidden; box.hidden = !on; t.hidden = on; btn.textContent = on ? "Edit" : "Preview"; if (on) box.replaceChildren(t.value.trim() ? markdown(t.value) : h("p", { class: "muted", text: "Nothing yet." })); } }); return { box, btn }; };

    const agenda = area("agenda", 7, "What you'll cover, in order. Only you see this.\n- Warm-up: 5 boundary questions\n- Teach: semicolons vs. commas\n- Practice: 10 mixed questions");
    const notes = area("notes", 12, "Paste your Granola notes here after the session. Students see these.", "code");
    const hw = area("homework", 3, "e.g. 15 Boundaries questions in the question bank, Medium and Hard");
    const due = h("input", { type: "date", id: "se_due", value: s.homeworkDue || "" });
    const priv = area("privateNote", 3, "Only you see this.");
    const pa = preview(agenda), pn = preview(notes);
    const svAgenda = saver("agenda", [agenda], () => save({ agenda: agenda.value }), { after: refreshIfClean });
    const svNotes = saver("notes", [notes], () => save({ notes: notes.value }), { after: refreshIfClean });
    const svHw = saver("hw", [hw, due], () => save({ homework: hw.value, homeworkDue: due.value }), { after: refreshIfClean });
    const svPriv = saver("priv", [priv], () => save({ privateNote: priv.value }));

    const kind = h("select", { id: "se_kind" }, Object.entries(KIND).map(([k, l]) => h("option", { value: k, text: l }))); kind.value = s.kind || "skill";
    const cat = categorySelect("se_cat", s.category || "");
    const skill = skillSelect("se_skill", s.category || "", s.skill || "");
    const title = h("input", { type: "text", id: "se_title", value: s.title || "", placeholder: "e.g. Session 4: Boundaries" });
    const topic = h("input", { type: "text", id: "se_topic", value: s.topic || "", placeholder: "e.g. Semicolons and commas" });
    const score = h("input", { type: "number", id: "se_score", min: "400", max: "1600", step: "10", value: s.practiceScore ?? "", placeholder: "optional" });
    cat.addEventListener("change", () => skill.refill(cat.value, ""));
    const svFocus = saver("focus", [title, topic, kind, cat, skill, score], () => {
      if (score.value && !(Number(score.value) >= 400 && Number(score.value) <= 1600)) throw new Error("Practice score should be between 400 and 1600.");
      return save({ title: title.value, topic: topic.value, kind: kind.value, category: cat.value, skill: skill.value, practiceScore: score.value });
    }, { after: refreshIfClean });
    const sug = suggestSkill(st);
    const qs = st.allQuestions.filter((q) => q.sessionId === s.id);
    const hwDone = st.hw && st.hw[s.id];
    const topics = homeworkTopics(s, st.allQuestions);
    const addTopic = (x) => { const line = `- ${x.skill} (${CATEGORIES[x.cat]?.name || ""}): `; hw.value = (hw.value.trim() ? hw.value.replace(/\s*$/, "\n") : "") + line; svHw.mark(); hw.focus(); hw.setSelectionRange(hw.value.length, hw.value.length); };
    const hwReminder = needsHomework(s, st.files || []) ? h("div", { class: "callout", role: "note", style: "display:grid;gap:8px" },
      h("div", {}, h("strong", { text: "Your notes are in. Assign homework for this session." }), h("span", { class: "xs muted", text: "  Only you see this." })),
      topics.length ? h("div", { class: "row", style: "gap:6px" }, h("span", { class: "small", text: "Suggested topics:" }),
        topics.map((x) => h("button", { type: "button", class: "btn sm", title: x.why, text: "+ " + x.skill, onclick: () => addTopic(x) })))
        : h("span", { class: "small", text: "I didn't spot specific SAT skills in the notes. Pick topics from what you covered." })) : null;

    view().replaceChildren(
      h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: `#student/${st.id}`, text: st.name }), h("span", { text: "/" }), h("a", { href: `#student/${st.id}/sessions`, text: "Sessions" }), h("span", { text: "/" }), h("span", { text: fmtShort(s.start) })),
      h("div", { class: "page-head" }, h("div", { class: "grow" },
        h("div", { class: "row", style: "gap:8px" }, h("span", { class: "badge brand", text: KIND[s.kind] || "Session" }), s.calendar ? h("span", { class: "badge", text: "From calendar" }) : h("span", { class: "badge", text: "Added by you" }), s.cancelled ? h("span", { class: "badge bad", text: "Cancelled" }) : null),
        h("h1", { text: sessionTitle(s) }), h("p", { class: "muted", text: `${st.name} · ${fmtDay(s.start)} · ${fmtTime(s.start)}${s.end ? " – " + fmtTime(s.end) : ""}` })),
        past ? null : prepToggle(st, s, () => { if (!hasUnsaved()) renderSessionKeep(); })),
      h("div", { class: "cols" },
        h("div", { class: "stack" },
          h("div", { class: "card private" }, h("div", { class: "card-h" }, h("h3", { text: "Session plan" }), pa.btn), h("div", { class: "card-b" }, agenda, pa.box, h("div", { class: "row" }, h("span", { class: "xs muted grow", text: "Private. Students only see the planned topic." }), svAgenda.status, svAgenda.btn))),
          h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Session notes" }), h("span", { class: "xs muted", text: "Granola" }), pn.btn), h("div", { class: "card-b" }, notes, pn.box, h("div", { class: "row" }, h("span", { class: "xs muted grow", text: "Paste from Granola. Headings and bullet points keep their formatting. Shown to the student." }), svNotes.status, svNotes.btn))),
          hwReminder,
          h("div", { class: "card", id: "hwcard" }, h("div", { class: "card-h" }, h("h3", { text: "Homework" }), s.homework ? dueBadge(s.homeworkDue, hwDone) : null),
            h("div", { class: "card-b" }, hw, h("div", { class: "row", style: "align-items:flex-end" }, h("div", { style: "width:200px" }, field("Due date", due)), h("span", { class: "grow" }), svHw.status, svHw.btn),
              s.homework ? h("p", { class: "xs muted", text: hwDone ? "The student marked this done." : "Not marked done yet." }) : null,
              h("div", { style: "display:grid;gap:8px;border-top:1px solid var(--line-2);padding-top:12px" },
                h("div", { class: "row" }, h("strong", { class: "small grow", text: "Homework files" }),
                  uploadButton("Attach files", { studentId: st.id, scope: "session", sessionId: s.id, addRecord: (file) => op({ op: "addFile", id: st.id, file }), onDone: refreshIfClean })),
                fileList((st.files || []).filter((f) => f.scope === "session" && f.sessionId === s.id), { studentId: st.id, empty: "No files attached. Students see attached files with this homework.",
                  onDelete: (f) => { if (!confirm(`Delete ${f.name}?`)) return; safe(op({ op: "deleteFile", id: st.id, fileId: f.id })).then(refreshIfClean); } })))),
          h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Questions from this session" }), h("span", { class: "xs muted", text: `${qs.length}` })),
            h("div", { class: "card-b tight" }, questionTable(qs, { empty: "No questions logged for this session yet.", sessions: st.sessions, showBy: true, canDelete: () => true, onDelete: (q) => safe(op({ op: "deleteQuestion", id: st.id, qid: q.id })).then(refreshIfClean) })),
            h("details", {}, h("summary", { class: "card-h", style: "border-top:1px solid var(--line-2)" }, h("span", { class: "linkbtn", text: "+ Log a question from this session" })),
              h("div", { class: "card-b" }, questionForm("sq", async (q) => { await op({ op: "addQuestion", id: st.id, question: q }); refreshIfClean(); }, { sessionId: s.id }))))),
        h("div", { class: "stack" },
          h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Name and focus" })), h("div", { class: "card-b" },
            field("Session name", title, "students see this"), field("Planned topic", topic, "students see this"), field("Type", kind), field("Category", cat), field("Skill", skill),
            sug && !s.skill ? h("button", { type: "button", class: "callout", style: "text-align:left;cursor:pointer;font:inherit;color:inherit", onclick: () => { cat.value = sug.cat; skill.refill(sug.cat, sug.skill); svFocus.mark(); } },
              h("strong", { text: "Use weakest skill: " }), `${sug.skill} (${sug.right}/${sug.n} right)`) : null,
            field("Practice test score", score, "if they took one"), svFocus.bar)),
          h("div", { class: "card private" }, h("div", { class: "card-h" }, h("h3", { text: "Private note" })), h("div", { class: "card-b" }, priv, svPriv.bar)),
          h("div", { class: "card" }, h("div", { class: "card-b row" },
            h("button", { type: "button", class: "btn sm", text: s.cancelled ? "Mark as happening" : "Mark cancelled", onclick: () => safe(save({ cancelled: !s.cancelled })).then(refreshIfClean) }),
            !s.calendar ? h("button", { type: "button", class: "btn sm danger", text: "Delete session", onclick: async () => { if (!confirm("Delete this session and its notes?")) return; await safe(op({ op: "deleteSession", id: st.id, sessionId: s.id })); clearUnsaved(); location.hash = `student/${st.id}/sessions`; } }) : null)))));
  }
  function scrollToHw() { if (location.hash.endsWith("#hw")) setTimeout(() => { const c = $("#hwcard"); if (c) { c.scrollIntoView({ behavior: "smooth", block: "center" }); $("#se_homework")?.focus(); } }, 50); }
  function renderSessionKeep() { const y = window.scrollY; render(); window.scrollTo(0, y); }

  /* ---------- practice tests (the reserve) ---------- */
  function testActions(st, t) {
    const id = st.id, testId = t.id;
    return [t.status === "done" ? h("a", { class: "btn sm primary", href: `/test?id=${encodeURIComponent(testId)}&student=${encodeURIComponent(id)}`, text: "See results" }) : null,
      h("a", { class: "btn sm" + (t.status === "done" ? "" : " primary"), href: `/test?id=${encodeURIComponent(testId)}&preview=1`, text: "Open test" }),
      t.status !== "new" ? h("button", { type: "button", class: "btn sm", text: "Allow retake", onclick: () => { if (confirm(`Clear ${st.name}'s attempt so the test can be taken again? The answers and score will be deleted.`)) safe(op({ op: "resetTest", id, testId })).then(() => { render(); toast("Ready to take again"); }); } }) : null,
      h("button", { type: "button", class: "btn sm ghost", text: "Unassign", onclick: () => { if (confirm(`Take this test off ${st.name}'s page?`)) safe(op({ op: "unassignTest", id, testId })).then(() => { render(); toast("Unassigned"); }); } })];
  }
  const testState = (t) => (t.status === "done" ? h("span", { class: "badge good", text: `${t.score} of ${t.count} correct` }) : t.status === "going" || t.status === "between" ? h("span", { class: "badge accent", text: "In progress" }) : dueBadge(t.due, false));
  /** The tutor's own PDF for an on-screen test. Checked in the browser before it's uploaded. */
  function testFileRow(t) {
    const input = h("input", { type: "file", accept: ".pdf,application/pdf", hidden: true }), say = h("span", { class: "small muted", "aria-live": "polite", text: t.file ? `Questions: ${t.file.name}` : "Add the PDF of the test before you assign it." });
    const btn = h("button", { type: "button", class: "btn sm" + (t.file ? "" : " primary"), text: t.file ? "Replace PDF" : "Add the test PDF", onclick: () => input.click() });
    const done = (r) => { S.reserve = r.reserve; render(); };
    input.addEventListener("change", async () => {
      const f = input.files[0]; input.value = ""; if (!f) return;
      btn.disabled = true; say.textContent = "Checking the file…";
      try {
        const lib = await import("/assets/vendor/pdf.min.js"); lib.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdf.worker.min.js";
        const doc = await lib.getDocument({ data: await f.arrayBuffer() }).promise.catch(() => { throw new Error("That file couldn’t be opened as a PDF."); });
        const first = (await (await doc.getPage(1)).getTextContent()).items.map((x) => x.str).join(""), pages = doc.numPages; await doc.loadingTask.destroy();
        if (pages !== t.pages || !/Prep Test 2/.test(first)) throw new Error(`That doesn’t look like the right file. This test needs the ${t.pages}-page PDF of the Prep Test 2 reading section (READING SECTION.pdf).`);
        const up = await import("/assets/vendor/blob-client.js");
        const r = await up.upload(`tests/${t.id}/test.pdf`, f, { access: "private", handleUploadUrl: "/api/upload", clientPayload: JSON.stringify({ testId: t.id }), contentType: "application/pdf", onUploadProgress: (p) => { say.textContent = `Uploading… ${Math.round(p.percentage)}%`; } });
        done(await api("/api/tutor", { body: { op: "testFile", testId: t.id, file: { pathname: r.pathname, name: f.name } } })); toast("PDF added");
      } catch (e) { btn.disabled = false; say.textContent = e.message || "The upload failed. Try again."; }
    });
    return h("div", { class: "row", style: "gap:10px;flex-wrap:wrap" }, btn, input, t.file ? h("button", { type: "button", class: "btn sm ghost", text: "Remove PDF", onclick: () => { if (confirm("Remove this PDF? Students can't take the test until you add it again.")) safe(api("/api/tutor", { body: { op: "testFileRemove", testId: t.id } })).then((r) => r && done(r)); } }) : null, say);
  }
  function renderTests() {
    view().replaceChildren(h("div", { class: "page-head" }, h("div", { class: "grow" }, h("h1", { text: "Practice tests" }), h("p", { class: "muted", text: "Your reserve. Students only see the tests you assign." }))),
      ...(S.reserve || []).map((t) => {
        const has = all().map((st) => ({ st, a: (st.tests || []).find((x) => x.id === t.id) })).filter((x) => x.a);
        const free = all().filter((st) => st.status !== "Done" && !has.some((x) => x.st.id === st.id)).sort((a, b) => a.name.localeCompare(b.name));
        const who = h("select", { id: "as_" + t.id }, free.map((st) => h("option", { value: st.id, text: st.name }))), due = h("input", { type: "date", id: "due_" + t.id });
        return h("div", { class: "card" }, h("div", { class: "card-h" }, h("h2", { text: t.title }), h("a", { class: "btn sm", href: `/test?id=${encodeURIComponent(t.id)}&preview=1`, text: "Open test" })),
          h("div", { class: "card-b", style: "display:grid;gap:14px" }, h("p", { class: "small muted", text: `${t.mods.map((m) => `${m.title}: ${m.count} questions, ${m.minutes} minutes`).join(" · ")}. ${t.about}` }),
            t.mode === "pdf" ? testFileRow(t) : null,
            free.length && (t.mode !== "pdf" || t.file) ? h("div", { class: "row", style: "gap:10px;align-items:flex-end" }, field("Student", who), field("Due (optional)", due), h("button", { type: "button", class: "btn primary", text: "Assign", onclick: () => safe(op({ op: "assignTest", id: who.value, testId: t.id, due: due.value })).then(() => { render(); toast("Assigned"); }) })) : null),
          has.length ? h("div", { class: "list" }, has.map(({ st, a }) => h("div", { class: "srow", style: "grid-template-columns:minmax(0,1fr) auto" }, h("div", { class: "row", style: "gap:10px" }, h("a", { href: "#student/" + st.id, style: "font-weight:700", text: st.name }), testState(a)), h("div", { class: "ctl" }, testActions(st, a))))) : null);
      }));
  }
  function studentTestsCard(st) {
    const list = st.tests || []; if (!list.length) return null;
    return h("div", { class: "card" }, h("div", { class: "card-h" }, h("h3", { text: "Homework: practice test" }), h("a", { class: "small", href: "#tests", text: "Reserve" })),
      h("div", { class: "list" }, list.map((t) => h("div", { class: "srow", style: "grid-template-columns:minmax(0,1fr)" }, h("div", { style: "display:grid;gap:8px;justify-items:start" }, h("div", { style: "font-weight:700", text: t.title }), testState(t), h("div", { class: "row", style: "gap:6px" }, testActions(st, t)))))));
  }

  /* ---------- routing ---------- */
  function render() {
    const parts = (location.hash.slice(1) || "home").split("/");
    renderRoster();
    if (!S.loaded) return;
    if (parts[0] === "student") renderStudent(parts[1], parts[2]);
    else if (parts[0] === "session") { renderSession(parts[1], decodeURIComponent(parts.slice(2).join("/").replace(/#hw$/, ""))); scrollToHw(); }
    else if (parts[0] === "tests") renderTests();
    else renderHome();
  }
  let lastHash = location.hash, reverting = false;
  window.addEventListener("hashchange", async () => {
    if (reverting) { reverting = false; return; }
    if (hasUnsaved() && !confirm("You have unsaved changes. Leave this page without saving them?")) { reverting = true; location.hash = lastHash; return; }
    clearUnsaved(); lastHash = location.hash;
    render(); window.scrollTo(0, 0);
    if (Date.now() - (S.at || 0) > 20000) { try { await load(false); if (!hasUnsaved() && !$("#modalRoot").childElementCount && !document.activeElement?.matches("input,textarea,select")) render(); } catch {} }
  });
  $("#navTests").onclick = () => (location.hash = "tests");
  $("#navHome").onclick = () => (location.hash = "home");
  $("#q").addEventListener("input", renderRoster);
  $("#logout").onclick = () => { if (hasUnsaved() && !confirm("You have unsaved changes. Log out anyway?")) return; clearUnsaved(); logout(); };
  $("#addBtn").onclick = () => {
    const name = h("input", { type: "text", id: "n_name", placeholder: "e.g. Amy W." });
    const cal = h("input", { type: "text", id: "n_cal", placeholder: "Same as name" });
    modal("Add student", h("div", { class: "grid2", style: "grid-template-columns:1fr" }, field("Name", name), field("Calendar name", cal, "as written after “SAT - ”")), async () => {
      if (!name.value.trim()) throw new Error("Add a name.");
      const r = await op({ op: "addStudent", name: name.value, calNames: [cal.value.trim() || name.value.trim()] }); location.hash = `student/${r.student.id}`; toast("Added");
    }, "Add student");
  };
  (async () => {
    try { const me = await api("/api/login"); if (me.role !== "tutor") { location.href = "/"; return; } $("#who").textContent = me.name; $("#av").textContent = initials(me.name); } catch { return; }
    try { await load(false); } catch (e) { view().replaceChildren(h("div", { class: "loading", text: e.message })); return; }
    render();
    setInterval(async () => {
      if (document.hidden || hasUnsaved() || $("#modalRoot").childElementCount || document.activeElement?.matches("input,textarea,select")) return;
      try { await load(false); const y = window.scrollY; render(); window.scrollTo(0, y); } catch {}
    }, 3 * 60 * 1000);
  })();
})();
