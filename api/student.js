// Everything a logged-in student can do. Their id comes only from the signed cookie.
import { handler, readBody, ok, fail, requireStudent, loadStudent, loadAll, updateJSON, P, cleanProfile, cleanQuestion, cleanScore,
  calendarEvents, mergeSessions, applyImports, studentSafeSession, str, upgradeStudent, publicFile } from "./_lib/core.js";
import { getTest, testMeta, questionsFor, newAttempt, isDone, mergeWork, resultFor, assignedTests } from "./_lib/tests.js";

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

/* Practice tests. The server keeps the clock; the key is sent only once the attempt is over. */
async function testOp(res, id, b) {
  const t = getTest(str(b.testId, 60)), now = Date.now();
  const p = await loadStudent(id, true);
  if (!t || !p || !(p.tutor.tests || []).some((x) => x.testId === t.id)) return fail(res, 404, "That test isn't assigned to you.");
  let a = (p.student.tests || {})[t.id];
  const save = (fn) => updateJSON(P.student(id), null, (s) => { if (!s) return undefined; const next = fn((s.tests || {})[t.id]); return next ? { ...s, tests: { ...(s.tests || {}), [t.id]: next } } : undefined; });
  const read = (s) => (s && s.tests || {})[t.id];
  if (b.op === "testInfo" && !a) return ok(res, { test: testMeta(t), status: "new", name: p.student.name });
  if (b.op === "testStart" && !a) a = read(await save((x) => x || newAttempt(t, now)));
  if (!a) return fail(res, 400, "Start the test first.");
  if ((b.op === "testSave" || b.op === "testSubmit") && !isDone(a, now))
    a = read(await save((x) => (!x || isDone(x, now) ? undefined : { ...mergeWork(t, x, b), submittedAt: b.op === "testSubmit" ? Math.min(now, x.endsAt) : null }))) || a;
  if (isDone(a, now)) return ok(res, { status: "done", name: p.student.name, ...resultFor(t, a) });
  if (b.op === "testSave") return ok(res, { status: "going", now, endsAt: a.endsAt });
  return ok(res, { status: "going", name: p.student.name, test: testMeta(t), questions: questionsFor(t, false), attempt: a, now });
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
