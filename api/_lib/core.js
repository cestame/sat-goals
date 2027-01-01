import { readFile } from "node:fs/promises";
// Shared server helpers: responses, sessions, private storage, roster, names.
import crypto from "node:crypto";
import { get, head, put, list, del, BlobPreconditionFailedError, BlobNotFoundError } from "@vercel/blob";
import { parseICS, wallToUtc } from "./ics.js";
import { getTest } from "./tests.js";

/* ---------- responses ---------- */
export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
export const ok = (res, body = { ok: true }) => send(res, 200, body);
export const fail = (res, status, error) => send(res, status, { error });

export async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch { return {}; } }
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 200_000) throw Object.assign(new Error("Too large"), { status: 413 }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return {}; }
}

/* ---------- sessions (signed cookie) ---------- */
const COOKIE = "satsess";
function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) throw Object.assign(new Error("Server is missing SESSION_SECRET"), { status: 500 });
  return s;
}
const b64u = (buf) => Buffer.from(buf).toString("base64url");
function sign(payload) {
  const body = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}
function verify(token) {
  if (!token || !token.includes(".")) return null;
  const [body, mac] = token.split(".");
  const want = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}
export function setSession(res, data, days = 30) {
  const token = sign({ ...data, exp: Date.now() + days * 86400e3 });
  res.setHeader("Set-Cookie", `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${days * 86400}`);
}
export function clearSession(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}
export function getSession(req) {
  const raw = req.headers.cookie || "";
  const m = raw.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  return m ? verify(m.slice(COOKIE.length + 1)) : null;
}
export function requireTutor(req, res) {
  const s = getSession(req);
  if (!s || s.r !== "t") { fail(res, 401, "Please log in as the tutor."); return null; }
  return s;
}
export function requireStudent(req, res) {
  const s = getSession(req);
  if (!s || s.r !== "s" || !s.id) { fail(res, 401, "Please log in with your name."); return null; }
  return s;
}
export function safeEqual(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/* ---------- private storage ---------- */
const OPTS = { access: "private" };
async function streamToString(stream) {
  const reader = stream.getReader(); const parts = [];
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); }
  return Buffer.concat(parts).toString("utf8");
}
const notFound = (e) => e instanceof BlobNotFoundError || e?.name === "BlobNotFoundError" || /not.?found|does not exist/i.test(e?.message || "");
export async function readJSON(path, fallback = null) {
  // The version stamp comes from the storage API (head), not the download, so it matches what a conditional save checks.
  let meta;
  try { meta = await head(path); } catch (e) { if (notFound(e)) return { data: fallback, etag: null }; throw e; }
  let r;
  try { r = await get(path, { ...OPTS, useCache: false }); }
  catch (e) { if (notFound(e)) return { data: fallback, etag: null }; throw e; }
  if (!r || r.statusCode !== 200 || !r.stream) return { data: fallback, etag: null };
  return { data: JSON.parse(await streamToString(r.stream)), etag: meta?.etag || null };
}
export async function writeJSON(path, data, etag) {
  const opts = { ...OPTS, contentType: "application/json", addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 };
  if (etag) opts.ifMatch = etag;
  return put(path, JSON.stringify(data), opts);
}
const isConflict = (e) => e instanceof BlobPreconditionFailedError || e?.name === "BlobPreconditionFailedError";
/** Read, change, write. Retries if the file changed in between; as a last resort saves anyway rather than failing. */
export async function updateJSON(path, fallback, fn) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, etag } = await readJSON(path, fallback);
    const next = await fn(structuredClone(data ?? fallback));
    if (next === undefined) return data;
    try { await writeJSON(path, next, attempt < 3 ? etag : null); return next; }
    catch (e) { if (!isConflict(e)) throw e; console.warn("save conflict, retrying", path, attempt); await new Promise((r) => setTimeout(r, 150 * (attempt + 1))); }
  }
  throw Object.assign(new Error("Couldn't save just now. Try again."), { status: 409 });
}
export async function removePrefix(prefix) {
  let cursor;
  do {
    const r = await list({ prefix, cursor, limit: 1000 });
    if (r.blobs.length) await del(r.blobs.map((b) => b.url));
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
}

/* ---------- students ---------- */
export const P = {
  student: (id) => `students/${id}/student.json`,
  tutor: (id) => `students/${id}/tutor.json`,
  prep: "meta/prep.json",
  imports: "meta/imports.json",
  seeded: "meta/seeded.json",
  ignored: "meta/ignored.json",
  todos: "meta/todos.json",
  testFiles: "meta/testfiles.json",
};
export const norm = (s) => String(s || "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
export const newId = () => crypto.randomBytes(6).toString("base64url").replace(/[-_]/g, "x").toLowerCase();
export const str = (v, max = 600) => (typeof v === "string" ? v.slice(0, max) : "");
export const now = () => Date.now();

export function blankStudent(name) {
  return { name: str(name, 80).trim(), createdAt: now(), profile: { goals: [] }, scores: [], questions: [], hw: {} };
}
export function blankTutor(name) {
  return { status: "Active", calNames: name ? [name] : [], notes: "", plan: { summary: "", steps: [] }, sessions: [], questions: [] };
}

/* Roster changes are applied once each, in order. */
const ROSTER_VERSIONS = [
  { v: 1, add: [["Una K."], ["Riley Z."], ["Mason D."], ["Benjamin D.", "Benjamin D"], ["Adriana M."], ["Bailee K."]] },
  { v: 2, add: [["Phuong"]] },
  { v: 3, rename: [["Una K.", "Euna K."], ["Phuong", "Phuong N."]], add: [["Joshua S."], ["Clayton"]] },
  { v: 4, remove: ["Bailee K."], add: [["Asher M."]] },
  { v: 5, add: [["Srihan S."]] },
];
/** Calendar names of former students: never listed as unmatched. */
export async function ignoredNames() {
  const { data } = await readJSON(P.ignored, { names: [] });
  return (data?.names || []).map(norm);
}
export async function ensureSeed() {
  const { data, etag } = await readJSON(P.seeded, null);
  const have = data?.v ?? (data ? 1 : 0);
  const todo = ROSTER_VERSIONS.filter((r) => r.v > have);
  if (!todo.length) return;
  const existing = await loadAll(true);
  const names = existing.flatMap((p) => [p.student.name, ...(p.tutor.calNames || [])].map(norm));
  for (const r of todo) {
    for (const [from, to] of r.rename || []) {
      const p = existing.find((x) => [x.student.name, ...(x.tutor.calNames || [])].some((n) => norm(n) === norm(from)));
      if (!p) continue;
      await updateJSON(P.student(p.id), null, (s) => (s ? { ...s, name: to } : undefined));
      await updateJSON(P.tutor(p.id), blankTutor(""), (t) => ({ ...t, calNames: [...new Set([to, from, ...(t.calNames || [])])] }));
      names.push(norm(to));
    }
    for (const name of r.remove || []) {
      const gone = existing.filter((x) => [x.student.name, ...(x.tutor.calNames || [])].some((n) => norm(n) === norm(name)));
      for (const p of gone) await removePrefix(`students/${p.id}/`);
      await updateJSON(P.ignored, { names: [] }, (d) => ({ names: [...new Set([...(d?.names || []), name])] }));
    }
    for (const [name, ...alts] of r.add || []) {
      if (names.includes(norm(name))) continue;
      const id = newId();
      await writeJSON(P.student(id), blankStudent(name));
      await writeJSON(P.tutor(id), { ...blankTutor(name), calNames: [name, ...alts] });
      names.push(norm(name));
    }
  }
  try { await writeJSON(P.seeded, { v: ROSTER_VERSIONS.at(-1).v, at: now() }, etag); } catch {}
}

export async function studentIds() {
  const ids = new Set(); let cursor;
  do {
    const r = await list({ prefix: "students/", cursor, limit: 1000 });
    for (const b of r.blobs) { const m = b.pathname.match(/^students\/([^/]+)\/student\.json$/); if (m) ids.add(m[1]); }
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return [...ids];
}
export async function loadStudent(id, withTutor) {
  const [s, t] = await Promise.all([readJSON(P.student(id), null), withTutor ? readJSON(P.tutor(id), null) : Promise.resolve({ data: null })]);
  if (!s.data) return null;
  return { id, student: upgradeStudent(s.data), tutor: upgradeTutor(t.data || blankTutor(s.data.name)) };
}
export async function loadAll(withTutor) {
  const ids = await studentIds();
  return (await Promise.all(ids.map((id) => loadStudent(id, withTutor)))).filter(Boolean);
}

/** Bring older saved data up to the current shape (read-time only). */
export function upgradeStudent(s) {
  s = { ...s, profile: { ...(s.profile || {}) }, scores: [...(s.scores || [])], questions: s.questions || [], hw: s.hw || {} };
  const g = s.profile.goals;
  s.profile.goals = Array.isArray(g) ? g.map((x) => (typeof x === "string" ? { id: hashId(x), text: x, done: false } : x)).filter((x) => x && x.text) : [];
  const old = s.profile.scores;
  if (old && (old.rw || old.math) && !s.scores.length) s.scores.push({ id: "initial", date: "", type: old.source || "Earlier score", rw: old.rw || null, math: old.math || null });
  return s;
}
export function upgradeTutor(t) {
  t = { ...blankTutor(""), ...t };
  t.sessions = (t.sessions || []).map((x) => (x.start || x.notes !== undefined ? x : {
    id: x.calEventId || x.id, start: x.date ? Date.parse(x.date + "T17:00:00Z") : null, end: null, kind: "skill",
    notes: x.topics || "", homework: x.homework || "", practiceScore: x.score || null, manual: !x.calEventId,
  }));
  return t;
}
function hashId(s) { return crypto.createHash("sha1").update(String(s)).digest("hex").slice(0, 8); }

/** Find students whose name matches what someone typed on the login page. */
export function matchName(typed, people) {
  const t = norm(typed).split(" ").filter(Boolean);
  if (!t.length) return [];
  const exact = people.filter((p) => [p.name, ...(p.calNames || [])].some((n) => norm(n) === t.join(" ")));
  if (exact.length) return exact;
  return people.filter((p) => [p.name, ...(p.calNames || [])].some((n) => {
    const c = norm(n).split(" ");
    if (c[0] !== t[0]) return false;
    if (t.length === 1 || c.length === 1) return true;
    return t[1][0] === c[1][0];
  }));
}

/* ---------- calendar ---------- */
let calCache = { at: 0, events: null, error: null };
export async function calendarEvents(force) {
  const url = process.env.GCAL_ICS_URL;
  if (!url) return { configured: false, events: [] };
  if (!force && calCache.events && Date.now() - calCache.at < 3 * 60e3) return { configured: true, events: calCache.events, at: calCache.at };
  try {
    const r = await fetch(url, { headers: { "User-Agent": "sat-tutoring-site" } });
    if (!r.ok) throw new Error(`Google Calendar answered ${r.status}`);
    const all = parseICS(await r.text(), Date.now() - 400 * 86400e3, Date.now() + 120 * 86400e3);
    // "SAT - Name" events always count; an event titled with just a name counts only if it matches a student.
    const events = all.map((e) => { const m = e.summary.match(/^\s*SAT\s*[-–—:]\s*(.+?)\s*$/i); const t = e.summary.trim();
      return m ? { id: e.id, name: m[1], start: e.start, end: e.end, prefixed: true } : t ? { id: e.id, name: t, start: e.start, end: e.end, prefixed: false } : null; }).filter(Boolean);
    calCache = { at: Date.now(), events, error: null };
    return { configured: true, events, at: calCache.at };
  } catch (e) {
    if (calCache.events) return { configured: true, events: calCache.events, at: calCache.at, error: "Showing the last copy of your calendar: " + e.message };
    return { configured: true, events: [], error: "Couldn't read your calendar: " + e.message };
  }
}
/** Which student a calendar name belongs to: exact name first, then first name + last initial, only if exactly one fits. */
export function eventOwner(name, people) {
  const m = matchName(name, people.map((p) => ({ id: p.id, name: p.student.name, calNames: p.tutor.calNames || [] })));
  return m.length === 1 ? m[0].id : null;
}
export function eventsFor(person, events, people) {
  return events.filter((e) => eventOwner(e.name, people) === person.id);
}
/* Students added from this date on get their first session labeled as a diagnostic. */
const DIAGNOSTIC_FROM = Date.parse("2026-11-17T08:00:00Z");
/** Calendar events + saved session records, oldest first. */
export function mergeSessions(person, events, people) {
  const recs = new Map((person.tutor.sessions || []).map((r) => [r.id, r]));
  const out = [];
  const day = (ts) => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TUTOR_TZ || "America/Los_Angeles" }).format(new Date(ts));
  for (const ev of eventsFor(person, events, people || [person])) {
    let r = recs.get(ev.id);
    if (r) { recs.delete(ev.id); out.push({ ...r, id: ev.id, start: ev.start, end: ev.end, calendar: true }); continue; }
    // A session that was imported before it reached the calendar: same day → it is this event (keeps its notes, homework and files).
    const twins = [...recs.values()].filter((x) => x.importKey && x.manual && x.start && !x.cancelled && day(x.start) === day(ev.start));
    if (twins.length === 1) { r = twins[0]; recs.delete(r.id); out.push({ ...r, start: ev.start, end: ev.end, calendar: true }); continue; }
    out.push({ id: ev.id, start: ev.start, end: ev.end, calendar: true });
  }
  for (const r of recs.values()) if (r.start) out.push({ ...r, calendar: false });
  out.sort((a, b) => a.start - b.start);
  const newStudent = (person.student.createdAt || 0) >= DIAGNOSTIC_FROM;
  const first = out.find((x) => !x.cancelled);
  for (const x of out) {
    // A type the tutor picked always wins; otherwise a new student's first session is the diagnostic.
    if (x.kindChosen) continue;
    x.kind = newStudent && x === first ? "diagnostic" : (x.kind && x.kind !== "diagnostic" ? x.kind : "skill");
  }
  return out;
}
/* ---------- one-time session imports (private SESSION_IMPORTS setting, never in the repo) ---------- */
const TZ = () => process.env.TUTOR_TZ || "America/Los_Angeles";
const localDate = (ts) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts));
const isBlank = (v) => v == null || v === "" || (typeof v === "string" && !v.trim());
/** Applies each import once: fills empty fields on the student's session that day, or adds the session if it isn't on the calendar. */
export async function applyImports(all, events) {
  const parse = (v) => { try { const x = JSON.parse(v || "[]"); return Array.isArray(x) ? x : []; } catch { return []; } };
  const list = Object.keys(process.env).filter((k) => /^SESSION_IMPORTS(_\d+)?$/.test(k)).sort().flatMap((k) => parse(process.env[k]));
  if (!list.length) return false;
  const { data } = await readJSON(P.imports, { keys: [] });
  const done = new Set((data && data.keys) || []);
  const todo = list.filter((x) => x && x.key && !done.has(x.key));
  if (!todo.length) return false;
  const applied = [];
  for (const it of todo) {
    const pid = eventOwner(String(it.student || ""), all); if (!pid) continue;
    if (it.score) {   // a score report: added to the student's scores once
      let sc; try { sc = cleanScore({ ...it.score, importKey: it.key }); } catch { continue; }
      await updateJSON(P.student(pid), null, (s) => (s ? (s.scores || []).some((x) => x.importKey === it.key) ? undefined : { ...s, scores: [...(s.scores || []), { ...sc, by: "tutor" }].slice(-100) } : undefined));
      applied.push(it.key); continue;
    }
    if (it.assignTest) {   // assign a practice test from the reserve, once
      if (!getTest(it.assignTest.testId)) continue;
      const rec = { testId: it.assignTest.testId, due: date(it.assignTest.due) || "", at: now() };
      const taken = ((await readJSON(P.student(pid))).data?.tests) || {}, swap = it.assignTest.replaces;   // never drop a test that has been started
      await updateJSON(P.tutor(pid), null, (t) => { if (!t) return undefined; const kept = (t.tests || []).filter((x) => x.testId !== swap || taken[swap]); return { ...t, tests: kept.some((x) => x.testId === rec.testId) ? kept : [...kept, rec] }; });
      applied.push(it.key); continue;
    }
    if (it.link) {   // a shared link, added once (skipped if that URL is already there)
      let ln; try { ln = cleanLink(it.link); } catch { continue; }
      await updateJSON(P.tutor(pid), null, (t) => (t ? (t.links || []).some((x) => x.url === ln.url) ? undefined : { ...t, links: [...(t.links || []), ln].slice(-200) } : undefined));
      applied.push(it.key); continue;
    }
    if (it.planStep) {   // change one step of the course plan, found by its title; every other step (and its done mark) stays
      await updateJSON(P.tutor(pid), null, (t) => {
        const steps = t && t.plan && t.plan.steps; if (!steps || !steps.some((x) => x.title === it.planStep.title)) return undefined;
        return { ...t, plan: { ...t.plan, steps: steps.map((x) => (x.title === it.planStep.title ? { ...x, focus: str(it.planStep.focus, 500) } : x)) } };
      });
      applied.push(it.key); continue;
    }
    if (it.planEdit) {   // edit a course plan in place: change or tick steps found by title, and add past steps at the top; everything else stays
      const { edit = [], add = [] } = it.planEdit;
      await updateJSON(P.tutor(pid), null, (t) => {
        if (!t || !t.plan || !Array.isArray(t.plan.steps)) return undefined;
        const steps = t.plan.steps.map((x) => { const e = edit.find((y) => y.title === x.title); return e ? { ...x, title: e.newTitle || x.title, focus: e.focus != null ? e.focus : x.focus, done: e.done != null ? !!e.done : x.done } : x; });
        return { ...t, plan: cleanPlan({ ...t.plan, ...(it.planEdit.summary ? { summary: it.planEdit.summary } : {}), steps: [...add.filter((a) => !steps.some((x) => x.title === a.title)), ...steps] }) };
      });
      if (it.testDate && /^\d{4}-\d{2}-\d{2}$/.test(it.testDate)) await updateJSON(P.student(pid), null, (s) => (s ? { ...s, profile: { ...(s.profile || {}), testDate: it.testDate } } : undefined));
      applied.push(it.key); continue;
    }
    if (it.plan || it.profile) {   // a course plan (replaces) and/or empty profile fields (test date, target)
      if (it.plan) await updateJSON(P.tutor(pid), null, (t) => (t ? { ...t, plan: cleanPlan(it.plan) } : undefined));
      if (it.profile) await updateJSON(P.student(pid), null, (s) => {
        if (!s) return undefined;
        const p = { ...(s.profile || {}) };
        if (!p.testDate && /^\d{4}-\d{2}-\d{2}$/.test(it.profile.testDate || "")) p.testDate = it.profile.testDate;
        if (p.target == null && Number(it.profile.target) >= 400 && Number(it.profile.target) <= 1600) p.target = Number(it.profile.target);
        return { ...s, profile: p };
      });
      applied.push(it.key); continue;
    }
    const person = all.find((p) => p.id === pid);
    const day = mergeSessions(person, events, all).find((x) => !x.cancelled && localDate(x.start) === it.date);
    const patch = cleanSessionPatch(it.patch || {});
    let sid = null;
    await updateJSON(P.tutor(pid), blankTutor(""), (t0) => {
      const t = upgradeTutor(t0);
      const fill = (cur) => { const out = { ...cur }; for (const [k, v] of Object.entries(patch)) if (it.overwrite || isBlank(out[k]) || (k === "kind" && !out.kindChosen) || k === "kindChosen") out[k] = v; return out; };
      if (day) {
        const i = t.sessions.findIndex((x) => x.id === day.id);
        if (i < 0) t.sessions.push(fill({ id: day.id, start: day.start, end: day.end })); else t.sessions[i] = fill(t.sessions[i]);
        sid = day.id;
      } else if (t.sessions.some((x) => x.importKey === it.key)) {
        sid = t.sessions.find((x) => x.importKey === it.key).id;
      } else if (t.sessions.some((x) => !x.cancelled && x.start && localDate(x.start) === it.date)) {   // a session added earlier that day
        const i = t.sessions.findIndex((x) => !x.cancelled && x.start && localDate(x.start) === it.date);
        t.sessions[i] = fill(t.sessions[i]); sid = t.sessions[i].id;
      } else {
        const [y, mo, d] = String(it.date).split("-").map(Number), [hh, mm] = String(it.time || "15:00").split(":").map(Number);
        const start = wallToUtc(y, mo, d, hh, mm, 0, TZ());
        sid = "m" + newId();
        t.sessions.push({ id: sid, start, end: start + (Number(it.mins) || 60) * 60e3, manual: true, importKey: it.key, ...patch });
      }
      return t;
    });
    // Files to take off that session (by file name), e.g. when homework is replaced.
    const drop = new Set((Array.isArray(it.removeFiles) ? it.removeFiles : []).map(String));
    if (sid && drop.size) {
      let gone = [];
      await updateJSON(P.tutor(pid), null, (t) => {
        if (!t) return undefined;
        gone = (t.files || []).filter((f) => f.scope === "session" && f.sessionId === sid && drop.has(f.name));
        return gone.length ? { ...t, files: t.files.filter((f) => !gone.includes(f)) } : undefined;
      });
      for (const f of gone) await del(f.pathname).catch(() => {});
    }
    // Files bundled privately with the app (api/_imports), attached to that session's homework once.
    for (const name of (Array.isArray(it.files) ? it.files : []).map((n) => String(n)).filter((n) => /^[\w.\- ]+\.pdf$/i.test(n))) {
      if (!sid) break;
      try {
        const buf = await readFile(new URL(`../_imports/${name}`, import.meta.url));
        const pathname = `students/${pid}/files/${newId()}-${name.replace(/\s+/g, "_")}`;
        await put(pathname, buf, { access: "private", contentType: "application/pdf", addRandomSuffix: false });
        const rec = { id: newId(), pathname, name, size: buf.length, type: "application/pdf", scope: "session", sessionId: sid, at: now(), importKey: it.key + ":" + name };
        await updateJSON(P.tutor(pid), null, (t) => (t ? (t.files || []).some((f) => f.importKey === rec.importKey) ? undefined : { ...t, files: [...(t.files || []), rec].slice(-500) } : undefined));
      } catch (e) { console.error("import file failed", name, e && e.message); }
    }
    applied.push(it.key);
  }
  if (applied.length) await updateJSON(P.imports, { keys: [] }, (d) => ({ keys: [...new Set([...((d && d.keys) || []), ...applied])] }));
  return applied.length > 0;
}

export function studentSafeSession(s, hw) {
  const { privateNote, prepared, agenda, ...rest } = s;   // the session plan is the tutor's own
  return { ...rest, hwDone: !!(hw && hw[s.id]) };
}

/* ---------- validation ---------- */
export const CATEGORIES = {
  info: { section: "RW", name: "Information and Ideas", skills: ["Central Ideas and Details", "Command of Evidence: Textual", "Command of Evidence: Quantitative", "Inferences"] },
  craft: { section: "RW", name: "Craft and Structure", skills: ["Words in Context", "Text Structure and Purpose", "Cross-Text Connections"] },
  expr: { section: "RW", name: "Expression of Ideas", skills: ["Rhetorical Synthesis", "Transitions"] },
  conv: { section: "RW", name: "Standard English Conventions", skills: ["Boundaries", "Form, Structure, and Sense"] },
  alg: { section: "Math", name: "Algebra", skills: ["Linear equations in one variable", "Linear functions", "Linear equations in two variables", "Systems of two linear equations in two variables", "Linear inequalities in one or two variables"] },
  adv: { section: "Math", name: "Advanced Math", skills: ["Nonlinear functions", "Nonlinear equations in one variable and systems of equations in two variables", "Equivalent expressions"] },
  psda: { section: "Math", name: "Problem-Solving and Data Analysis", skills: ["Ratios, rates, proportional relationships, and units", "Percentages", "One-variable data: distributions and measures of center and spread", "Two-variable data: models and scatterplots", "Probability and conditional probability", "Inference from sample statistics and margin of error", "Evaluating statistical claims: observational studies and experiments"] },
  geo: { section: "Math", name: "Geometry and Trigonometry", skills: ["Area and volume", "Lines, angles, and triangles", "Right triangles and trigonometry", "Circles"] },
};
export const DOMAINS = Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.name]));
const KINDS = ["diagnostic", "skill", "test-review", "other"];
const score = (v, lo, hi) => { if (v === "" || v == null) return null; const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : "");
const cat = (v) => (CATEGORIES[v] ? v : "");
const skillOf = (c, v) => (c && CATEGORIES[c].skills.includes(v) ? v : "");

export function cleanGoals(list) {
  return (Array.isArray(list) ? list : []).slice(0, 12).map((g) => ({ id: str(g.id, 20) || newId(), text: str(g.text, 240).trim(), done: !!g.done })).filter((g) => g.text);
}
export function cleanProfile(o = {}, prev = {}) {
  const p = { ...prev };
  if ("goals" in o) p.goals = cleanGoals(o.goals);
  if ("testDate" in o) p.testDate = date(o.testDate);
  if ("target" in o) p.target = score(o.target, 400, 1600);
  if ("grade" in o) p.grade = str(o.grade, 20);
  if ("school" in o) p.school = str(o.school, 120);
  if ("contact" in o) p.contact = str(o.contact, 160);
  if ("about" in o) p.about = str(o.about, 1500);
  p.updatedAt = now();
  return p;
}
export function cleanScore(o = {}) {
  const rw = score(o.rw, 200, 800), math = score(o.math, 200, 800);
  const total = rw && math ? rw + math : score(o.total, 400, 1600);
  if (!rw && !math && !total) throw Object.assign(new Error("Add at least one score."), { status: 400 });
  // College Board score reports show each of the 8 domains as a bar of 7 segments, with a difficulty level.
  const domains = {}, levels = {};
  for (const k of Object.keys(CATEGORIES)) {
    const n = score(o.domains?.[k], 0, 7); if (n != null) domains[k] = n;
    if (["Easy", "Medium", "Hard"].includes(o.levels?.[k])) levels[k] = o.levels[k];
  }
  const totalQ = score(o.totalQ, 1, 200), correct = score(o.correct, 0, 200);
  return { id: newId(), date: date(o.date), type: str(o.type, 60) || "Practice test", rw, math, total, at: now(),
    ...(Object.keys(domains).length ? { domains } : {}), ...(Object.keys(levels).length ? { levels } : {}),
    ...(totalQ ? { totalQ, correct: correct != null && correct <= totalQ ? correct : null } : {}), ...(o.importKey ? { importKey: str(o.importKey, 80) } : {}) };
}
export function cleanQuestion(o = {}, by) {
  const c = cat(o.category ?? o.domain);
  const section = c ? CATEGORIES[c].section : (o.section === "Math" ? "Math" : "RW");
  return {
    id: newId(), by, at: now(), date: date(o.date) || new Date().toISOString().slice(0, 10),
    qid: str(o.qid, 40).trim(), section, category: c, skill: skillOf(c, o.skill),
    source: str(o.source, 120).trim(), topic: str(o.topic, 200).trim(),
    difficulty: ["Easy", "Medium", "Hard"].includes(o.difficulty) ? o.difficulty : "",
    result: ["right", "wrong", "guessed", "skipped"].includes(o.result) ? o.result : "wrong",
    note: str(o.note, 1000).trim(), sessionId: str(o.sessionId, 200) || undefined,
  };
}
/** Fields the tutor can change on a session. */
export function cleanSessionPatch(p = {}) {
  const out = {};
  if ("kind" in p) { out.kind = KINDS.includes(p.kind) ? p.kind : "skill"; out.kindChosen = true; }
  if ("category" in p) { out.category = cat(p.category); out.skill = skillOf(out.category, p.skill); }
  if ("title" in p) out.title = str(p.title, 120);
  if ("agenda" in p) out.agenda = str(p.agenda, 6000);
  if ("topic" in p) out.topic = str(p.topic, 140).trim();
  if ("notes" in p) out.notes = str(p.notes, 20000);
  if ("homework" in p) out.homework = str(p.homework, 2000);
  if ("homeworkDue" in p) out.homeworkDue = date(p.homeworkDue);
  if ("privateNote" in p) out.privateNote = str(p.privateNote, 4000);
  if ("prepared" in p) out.prepared = !!p.prepared;
  if ("cancelled" in p) out.cancelled = !!p.cancelled;
  if ("practiceScore" in p) out.practiceScore = score(p.practiceScore, 400, 1600);
  return out;
}
export function cleanFileRecord(o = {}, studentId) {
  const pathname = str(o.pathname, 400);
  if (!pathname.startsWith(`students/${studentId}/files/`) || pathname.includes("..")) throw Object.assign(new Error("Bad file path"), { status: 400 });
  return { id: newId(), pathname, name: str(o.name, 200).trim() || "file", size: Math.max(0, Math.min(1e9, Number(o.size) || 0)), type: str(o.type, 120),
    scope: o.scope === "session" ? "session" : "profile", sessionId: o.scope === "session" ? str(o.sessionId, 200) : undefined, at: now() };
}
export const publicFile = (f) => ({ id: f.id, name: f.name, size: f.size, type: f.type, scope: f.scope, sessionId: f.sessionId, at: f.at });
export { head, del };

/** A link the tutor shares with a student (http/https only). */
export function cleanLink(l = {}) {
  const url = str(l.url, 600).trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error("Enter a full link starting with https://");
  let title = str(l.title, 120).trim();
  if (!title) { try { title = new URL(url).hostname.replace(/^www\./, ""); } catch { title = "Link"; } }
  return { id: newId(), title, url, at: Date.now() };
}
export function cleanPlan(p = {}) {
  return { summary: str(p.summary, 400),
    steps: (Array.isArray(p.steps) ? p.steps : []).slice(0, 40).map((s) => ({ id: str(s.id, 40) || newId(), title: str(s.title, 140), focus: str(s.focus, 500), done: !!s.done })) };
}

export function handler(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error(e); fail(res, e.status || 500, e.status ? e.message : "Something went wrong on the server. Try again."); }
  };
}
