// Everything a logged-in student can do. Their id comes only from the signed cookie.
import { handler, readBody, ok, fail, requireStudent, loadStudent, loadAll, readJSON, updateJSON, P, cleanProfile, cleanQuestion, cleanScore,
  calendarEvents, mergeSessions, applyImports, studentSafeSession, str, upgradeStudent, publicFile } from "./_lib/core.js";
import { getTest, testMeta, newAttempt, openModule, closeModule, settle, statusOf, mergeWork, moduleView, resultFor, assignedTests } from "./_lib/tests.js";

async function view(id) {
  let [all, cal] = await Promise.all([loadAll(true), calendarEvents(false)]);
  if (await applyImports(all, cal.events)) all = await loadAll(true);
  const p = all.find((x) => x.id === id); if (!p) return null;
  const s = p.student, t = p.tutor;
  const sessions = mergeSessions(p, cal.events, all).filter((x) => !x.cancelled).map((x) => studentSafeSession(x, s.hw));
  const plan = t.plan && t.plan.steps && t.plan.steps.length ? t.plan : null;
  const files = (t.files || []).map(publicFile);
  const links = t.links || [];
  return { id, name: s.name, tests: assignedTests(t, s, Date.now()), profile: s.profile, scores: s.scores, sessions, plan, files, links,
    questions: [...s.questions, ...(t.questions || [])].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.at - a.at)) };
}

/* Practice tests. The server keeps the clock and sends one module at a time; the key goes out only once the attempt is over. */
async function testOp(res, id, b) {
  const t = getTest(str(b.testId, 60)), now = Date.now();
  const p = await loadStudent(id, true);
  if (!t || !p || !(p.tutor.tests || []).some((x) => x.testId === t.id)) return fail(res, 404, "That test isn't assigned to you.");
  const stored = (p.student.tests || {})[t.id];
  let a = settle(t, stored, now);
  const save = async (fn) => {
    const s = await updateJSON(P.student(id), null, (s) => { if (!s) return undefined; const cur = settle(t, (s.tests || {})[t.id], now), next = fn(cur); return next && next !== (s.tests || {})[t.id] ? { ...s, tests: { ...(s.tests || {}), [t.id]: next } } : undefined; });
    a = settle(t, (s && s.tests || {})[t.id], now);
  };
  if (b.op === "testStart" && t.mode === "pdf" && !((await readJSON(P.testFiles, {})).data || {})[t.id]) return fail(res, 400, "The questions for this test aren't here yet. Ask your tutor to add them. Your clock hasn't started.");
  if (b.op === "testStart") await save((x) => (x ? openModule(t, x, now) : newAttempt(t, now)));
  else if (a && (b.op === "testSave" || b.op === "testSubmit") && a.endsAt && !a.submittedAt && Number(b.mod) === (a.mod || 0))
    await save((x) => { if (!x || x.submittedAt || !x.endsAt || (x.mod || 0) !== Number(b.mod)) return x; const m = mergeWork(t, x, b); return b.op === "testSubmit" ? closeModule(t, m, now) : m; });
  else if (a && a !== stored) await save((x) => x);
  const status = statusOf(a), name = p.student.name;
  if (status === "new") return ok(res, { status, name, test: testMeta(t) });
  if (status === "between") return ok(res, { status, name, test: testMeta(t), mod: a.mod });
  if (status === "done") return ok(res, { status, name, ...resultFor(t, a) });
  if (b.op === "testSave" && Number(b.mod) === (a.mod || 0)) return ok(res, { status, now, endsAt: a.endsAt });
  return ok(res, { status, name, now, ...moduleView(t, a) });
}

export default handler(async (req, res) => {
  const sess = requireStudent(req, res); if (!sess) return;
  const id = sess.id;
  if (req.method === "GET") { const v = await view(id); return v ? ok(res, v) : fail(res, 401, "We couldn't find your profile. Log in again."); }
  if (req.method !== "POST") return fail(res, 405, "Use POST");
  const b = await readBody(req);
  if (["testInfo", "testStart", "testSave", "testSubmit"].includes(b.op)) return testOp(res, id, b);
  const change = (fn) => updateJSON(P.student(id), null, (s) => (s ? fn(upgradeStudent(s)) : undefined));
  switch (b.op) {
    case "profile": await change((s) => { s.profile = cleanProfile(b.profile || {}, s.profile); return s; }); break;
    case "addScore": { const sc = cleanScore(b.score); await change((s) => { s.scores = [...s.scores, { ...sc, by: "student" }].slice(-100); return s; }); break; }
    case "deleteScore": await change((s) => { s.scores = s.scores.filter((x) => x.id !== str(b.scoreId, 40)); return s; }); break;
    case "addQuestion": { const q = cleanQuestion(b.question, "student"); await change((s) => { s.questions = [...s.questions, q].slice(-3000); return s; }); break; }
    case "deleteQuestion": await change((s) => { s.questions = s.questions.filter((q) => q.id !== str(b.qid, 40)); return s; }); break;
    case "homework": await change((s) => { s.hw = { ...s.hw, [str(b.sessionId, 200)]: !!b.done }; return s; }); break;
    default: return fail(res, 400, "Unknown action");
  }
  return ok(res, await view(id));
});
