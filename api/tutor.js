// Tutor-only: every student, every session. Requires the tutor's signed cookie.
import { handler, readBody, ok, fail, requireTutor, ensureSeed, loadAll, loadStudent, readJSON, writeJSON, updateJSON, removePrefix,
  P, blankStudent, blankTutor, newId, str, norm, cleanProfile, cleanQuestion, cleanScore, cleanSessionPatch, cleanPlan, cleanLink,
  calendarEvents, mergeSessions, eventOwner, applyImports, ignoredNames, upgradeStudent, upgradeTutor, cleanFileRecord, publicFile, head, del } from "./_lib/core.js";
import { getTest, testMeta, withKey, reserve, assignedTests, settle, resultFor } from "./_lib/tests.js";

const STATUSES = ["New", "Active", "Paused", "Done"];
const view = (p, events, people) => ({
  id: p.id, name: p.student.name, createdAt: p.student.createdAt, profile: p.student.profile, scores: p.student.scores,
  studentQuestions: p.student.questions, hw: p.student.hw,
  status: p.tutor.status, calNames: p.tutor.calNames, notes: p.tutor.notes, plan: p.tutor.plan, questions: p.tutor.questions,
  sessions: mergeSessions(p, events, people),
  files: (p.tutor.files || []).map(publicFile),
  links: p.tutor.links || [],
  tests: assignedTests(p.tutor, p.student, Date.now()),
});

/** The reserve, with the name of the PDF each on-screen test uses. */
async function shelf() { const files = (await readJSON(P.testFiles, {})).data || {}; return reserve().map((t) => (t.mode === "pdf" ? { ...t, file: files[t.id] ? { name: files[t.id].name, at: files[t.id].at } : null } : t)); }

export default handler(async (req, res) => {
  if (!requireTutor(req, res)) return;
  if (req.method === "GET") {
    await ensureSeed();
    const force = /[?&]refresh=1/.test(req.url || "");
    let [all, cal] = await Promise.all([loadAll(true), calendarEvents(force)]);
    if (await applyImports(all, cal.events)) all = await loadAll(true);
    const ignored = await ignoredNames();
    const unmatched = cal.events.filter((e) => e.prefixed && !eventOwner(e.name, all) && !ignored.includes(norm(e.name)) && e.end > Date.now() - 14 * 86400e3);
    const todos = (await readJSON(P.todos, { items: [], dismissed: [] })).data || { items: [], dismissed: [] };
    return ok(res, { students: all.map((p) => view(p, cal.events, all)), unmatched, todos, reserve: await shelf(),
      calendar: { configured: cal.configured, at: cal.at || null, error: cal.error || null } });
  }
  if (req.method !== "POST") return fail(res, 405, "Use POST");
  const b = await readBody(req);
  const id = str(b.id, 40);
  const back = async (sid) => { const [all, cal] = await Promise.all([loadAll(true), calendarEvents(false)]); const p = all.find((x) => x.id === sid); if (!p) return fail(res, 404, "Student not found"); return ok(res, { student: view(p, cal.events, all) }); };
  const tutorUpdate = (fn) => updateJSON(P.tutor(id), blankTutor(""), (t) => fn(upgradeTutor(t)));
  const studentUpdate = (fn) => updateJSON(P.student(id), null, (s) => (s ? fn(upgradeStudent(s)) : undefined));

  // Tutor's own to-do list, plus "skip" marks for auto-generated reminders.
  if (String(b.op || "").startsWith("todo")) {
    const tid = str(b.tid, 40), key = str(b.key, 200);
    const d = await updateJSON(P.todos, { items: [], dismissed: [] }, (cur) => {
      const x = { items: [...(cur?.items || [])], dismissed: [...(cur?.dismissed || [])] };
      if (b.op === "todoAdd") {
        const text = str(b.text, 300).trim(); if (!text) return x;
        x.items.push({ id: newId(), text, done: false, at: Date.now(), due: /^\d{4}-\d{2}-\d{2}$/.test(b.due || "") ? b.due : "" });
      } else if (b.op === "todoToggle") x.items = x.items.map((i) => (i.id === tid ? { ...i, done: !!b.done, doneAt: b.done ? Date.now() : null } : i));
      else if (b.op === "todoDelete") x.items = x.items.filter((i) => i.id !== tid);
      else if (b.op === "todoClearDone") x.items = x.items.filter((i) => !i.done);
      else if (b.op === "todoDismiss" && key) x.dismissed = [...new Set([...x.dismissed, key])].slice(-2000);
      else if (b.op === "todoUndismiss") x.dismissed = x.dismissed.filter((k) => k !== key);
      x.items = x.items.slice(-500);
      return x;
    });
    return ok(res, { todos: d || (await readJSON(P.todos, { items: [], dismissed: [] })).data });
  }
  if (b.op === "testPreview") { const t = getTest(str(b.testId, 60)); return t ? ok(res, { test: testMeta(t), questions: withKey(t) }) : fail(res, 404, "Test not found"); }
  if (b.op === "testFile" || b.op === "testFileRemove") {
    const t = getTest(str(b.testId, 60)); if (t?.mode !== "pdf") return fail(res, 404, "Test not found");
    let rec = null, old = null;
    if (b.op === "testFile") {
      const f = b.file || {}, pathname = str(f.pathname, 400);
      if (!pathname.startsWith(`tests/${t.id}/`) || pathname.includes("..")) return fail(res, 400, "Bad file path");
      const meta = await head(pathname).catch(() => null); if (!meta) return fail(res, 400, "The upload didn't finish. Try again.");
      rec = { pathname, name: str(f.name, 200).trim() || "test.pdf", type: "application/pdf", size: meta.size || 0, at: Date.now() };
    }
    await updateJSON(P.testFiles, {}, (cur) => { const x = { ...(cur || {}) }; old = x[t.id] || null; if (rec) x[t.id] = rec; else delete x[t.id]; return x; });
    if (old && old.pathname !== rec?.pathname) await del(old.pathname).catch(() => {});
    return ok(res, { reserve: await shelf() });
  }
  if (b.op === "addStudent") {
    const name = str(b.name, 80).trim(); if (!name) return fail(res, 400, "Add a name.");
    const nid = newId();
    await writeJSON(P.student(nid), blankStudent(name));
    const cal = (Array.isArray(b.calNames) ? b.calNames : [name]).map((n) => str(n, 80).trim()).filter(Boolean).slice(0, 5);
    await writeJSON(P.tutor(nid), { ...blankTutor(name), status: "Active", calNames: cal.length ? cal : [name] });
    return back(nid);
  }
  if (!id || !(await readJSON(P.student(id))).data) return fail(res, 404, "Student not found");

  switch (b.op) {
    case "deleteStudent": await removePrefix(`students/${id}/`); return ok(res, { deleted: id });
    case "profile":
      await studentUpdate((s) => { if (str(b.name, 80).trim()) s.name = str(b.name, 80).trim(); if (b.profile) s.profile = cleanProfile(b.profile, s.profile); return s; });
      if (Array.isArray(b.calNames)) await tutorUpdate((t) => { t.calNames = b.calNames.map((n) => str(n, 80).trim()).filter(Boolean).slice(0, 5); return t; });
      return back(id);
    case "tutor": {
      const p = b.patch || {};
      await tutorUpdate((t) => {
        if (STATUSES.includes(p.status)) t.status = p.status;
        if (typeof p.notes === "string") t.notes = str(p.notes, 10000);
        if (p.plan) t.plan = cleanPlan(p.plan);
        return t;
      });
      return back(id);
    }
    case "session": {
      const sid = str(b.sessionId, 200); if (!sid) return fail(res, 400, "Missing session");
      const patch = cleanSessionPatch(b.patch);
      const cal = await calendarEvents(false); const ev = cal.events.find((e) => e.id === sid);
      await tutorUpdate((t) => {
        const i = t.sessions.findIndex((x) => x.id === sid);
        if (i < 0) { if (!ev) throw Object.assign(new Error("That session isn't on the calendar any more."), { status: 404 }); t.sessions.push({ id: sid, start: ev.start, end: ev.end, ...patch }); }
        else t.sessions[i] = { ...t.sessions[i], ...patch, ...(ev ? { start: ev.start, end: ev.end } : {}), updatedAt: Date.now() };
        return t;
      });
      return back(id);
    }
    case "addSession": {
      const d = str(b.date, 10), tm = /^\d{2}:\d{2}$/.test(b.time || "") ? b.time : "16:00";
      const start = Date.parse(`${d}T${tm}:00${str(b.offset, 6) || "-08:00"}`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(start)) return fail(res, 400, "Pick a date for the session.");
      const mins = Math.max(15, Math.min(300, Number(b.mins) || 60));
      const rec = { id: "m" + newId(), start, end: start + mins * 60e3, manual: true, ...cleanSessionPatch(b.patch || {}) };
      await tutorUpdate((t) => { t.sessions.push(rec); return t; });
      const [everyone, cal] = await Promise.all([loadAll(true), calendarEvents(false)]);
      return ok(res, { student: view(everyone.find((x) => x.id === id), cal.events, everyone), sessionId: rec.id });
    }
    case "addFile": {
      const rec = cleanFileRecord(b.file, id);
      const meta = await head(rec.pathname).catch(() => null);
      if (!meta) return fail(res, 400, "The upload didn't finish. Try again.");
      rec.size = meta.size || rec.size;
      await tutorUpdate((t) => { t.files = [...(t.files || []), rec].slice(-500); return t; });
      return back(id);
    }
    case "assignTest": {
      const t = getTest(str(b.testId, 60)); if (!t) return fail(res, 404, "Test not found");
      if (t.mode === "pdf" && !((await readJSON(P.testFiles, {})).data || {})[t.id]) return fail(res, 400, "Add the PDF for this test first.");
      const due = /^\d{4}-\d{2}-\d{2}$/.test(b.due || "") ? b.due : "";
      await tutorUpdate((x) => { const cur = x.tests || []; x.tests = cur.some((r) => r.testId === t.id) ? cur.map((r) => (r.testId === t.id ? { ...r, due } : r)) : [...cur, { testId: t.id, due, at: Date.now() }]; return x; });
      return back(id);
    }
    case "unassignTest": await tutorUpdate((x) => { x.tests = (x.tests || []).filter((r) => r.testId !== str(b.testId, 60)); return x; }); return back(id);
    case "resetTest": await studentUpdate((s) => { const tests = { ...(s.tests || {}) }; delete tests[str(b.testId, 60)]; return { ...s, tests }; }); return back(id);
    case "testResult": {
      const t = getTest(str(b.testId, 60)), s = (await readJSON(P.student(id))).data, a = t && settle(t, (s.tests || {})[t.id], Date.now());
      return a && a.submittedAt ? ok(res, { status: "done", name: s.name, ...resultFor(t, a) }) : fail(res, 404, "No finished attempt yet.");
    }
    case "addLink": { const ln = cleanLink(b.link || {}); await tutorUpdate((t) => { t.links = [...(t.links || []), ln].slice(-200); return t; }); return back(id); }
    case "deleteLink": { const lid = str(b.linkId, 40); await tutorUpdate((t) => { t.links = (t.links || []).filter((x) => x.id !== lid); return t; }); return back(id); }
    case "deleteFile": {
      const fid = str(b.fileId, 40); let gone = null;
      await tutorUpdate((t) => { gone = (t.files || []).find((f) => f.id === fid); t.files = (t.files || []).filter((f) => f.id !== fid); return t; });
      if (gone) await del(gone.pathname).catch(() => {});
      return back(id);
    }
    case "deleteSession":
      await tutorUpdate((t) => { t.sessions = t.sessions.filter((x) => x.id !== str(b.sessionId, 200)); return t; }); return back(id);
    case "addScore": { const sc = cleanScore(b.score); await studentUpdate((s) => { s.scores = [...s.scores, { ...sc, by: "tutor" }].slice(-100); return s; }); return back(id); }
    case "deleteScore": await studentUpdate((s) => { s.scores = s.scores.filter((x) => x.id !== str(b.scoreId, 40)); return s; }); return back(id);
    case "addQuestion": { const q = cleanQuestion(b.question, "tutor"); await tutorUpdate((t) => { t.questions = [...(t.questions || []), q].slice(-3000); return t; }); return back(id); }
    case "deleteQuestion": {
      const qid = str(b.qid, 40);
      await tutorUpdate((t) => { t.questions = (t.questions || []).filter((q) => q.id !== qid); return t; });
      await studentUpdate((s) => { const n = s.questions.filter((q) => q.id !== qid); if (n.length === s.questions.length) return undefined; s.questions = n; return s; });
      return back(id);
    }
    default: return fail(res, 400, "Unknown action");
  }
});
