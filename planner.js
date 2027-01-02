// Year plan: one academic year for a batch type (JB, JP, ...) or a single batch.
// A plan holds the teaching order of chapters with dates, the exams with their syllabus, and holidays and events.
// This file checks a plan sent by the browser and makes a starting plan from the chapter list.
"use strict";

const DAY = 86400000;
const isDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z"));
const toDate = s => new Date(s + "T00:00:00Z");
const fmt = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => fmt(new Date(toDate(s).getTime() + n * DAY));
const weekday = s => toDate(s).getUTCDay();   // 0 = Sunday
const txt = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

const EXAM_KINDS = ["weekly", "cumulative", "grand", "board", "jee", "other"];
const EVENT_KINDS = ["holiday", "revision", "event", "ptm"];

// the first Class 12 chapter of each subject in the institute's list (chapters are in teaching order)
const CLASS12_FROM = { Physics: "Electrostatics", Chemistry: "Solid State", Mathematics: "Relations, Functions & ITF" };
const norm = x => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
function chaptersFor(level, subject, list) {
  const names = (list || []).map(c => c.chapter);
  if (level === "Dropper" || !names.length) return list || [];
  let cut = names.findIndex(n => norm(n) === norm(CLASS12_FROM[subject]));
  if (cut < 0) cut = Math.ceil(names.length / 2);
  return level === "12" ? list.slice(cut) : list.slice(0, cut);
}

let seq = 0;
const newId = () => Date.now().toString(36) + (++seq).toString(36) + Math.random().toString(36).slice(2, 5);

// a plan sent by the browser: keep only what we understand, dates checked, sizes limited
function cleanPlan(p) {
  p = p || {};
  const bad = m => { const e = new Error(m); e.status = 400; throw e; };
  if (!isDate(p.start) || !isDate(p.end)) bad("Give the year's start and end dates.");
  if (p.end <= p.start) bad("The year must end after it starts.");
  if ((toDate(p.end) - toDate(p.start)) / DAY > 800) bad("A year plan can cover at most about two years.");
  const teach_end = isDate(p.teach_end) && p.teach_end >= p.start && p.teach_end <= p.end ? p.teach_end : p.end;
  const off = [...new Set((Array.isArray(p.off_days) ? p.off_days : []).map(Number))].filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
  const chapters = [];
  for (const c of (Array.isArray(p.chapters) ? p.chapters : []).slice(0, 400)) {
    const s = txt(c && c.s, 40), ch = txt(c && c.c, 120);
    if (!s || !ch || !isDate(c.from) || !isDate(c.to)) continue;
    // days: what is taught on each teaching day of the chapter, in order (left out: spread out by itself)
    const days = Array.isArray(c.days) ? c.days.slice(0, 150).map(x => txt(x, 300)) : null;
    const row = { s, c: ch, from: c.from, to: c.to < c.from ? c.from : c.to, note: txt(c.note, 200) };
    if (days && days.some(Boolean)) { while (days.length && !days[days.length - 1]) days.pop(); row.days = days; }
    chapters.push(row);
  }
  const syllabus = list => (Array.isArray(list) ? list : []).slice(0, 200).map(x => Array.isArray(x) ? [txt(x[0], 40), txt(x[1], 120)] : null).filter(x => x && x[0] && x[1]);
  const exams = [];
  for (const e of (Array.isArray(p.exams) ? p.exams : []).slice(0, 400)) {
    if (!e || !isDate(e.date)) continue;
    const name = txt(e.name, 100); if (!name) continue;
    exams.push({ id: txt(e.id, 40) || newId(), date: e.date, name, kind: EXAM_KINDS.includes(e.kind) ? e.kind : "other", syllabus: syllabus(e.syllabus), note: txt(e.note, 300) });
  }
  const events = [];
  for (const e of (Array.isArray(p.events) ? p.events : []).slice(0, 300)) {
    if (!e || !isDate(e.from)) continue;
    const name = txt(e.name, 100); if (!name) continue;
    const to = isDate(e.to) && e.to >= e.from ? e.to : e.from;
    events.push({ id: txt(e.id, 40) || newId(), from: e.from, to, name, kind: EVENT_KINDS.includes(e.kind) ? e.kind : "event" });
  }
  const byDate = (a, b) => (a.date || a.from).localeCompare(b.date || b.from);
  exams.sort(byDate); events.sort(byDate);
  const subjects = [...new Set([...(Array.isArray(p.subjects) ? p.subjects : []).map(s => txt(s, 40)).filter(Boolean), ...chapters.map(c => c.s)])].slice(0, 8);
  return { start: p.start, end: p.end, teach_end, off_days: off, subjects, chapters, exams, events, note: txt(p.note, 500) };
}

// working days between two dates: not a weekly day off, not a holiday
function workingDays(from, to, off, holidays) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!off.includes(weekday(d)) && !holidays.has(d)) out.push(d);
  return out;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// a starting plan: chapters spread over the teaching days by size (number of subtopics), tests on the test day,
// a monthly test over everything taught so far, full-syllabus tests in the revision weeks, and the three national holidays.
function draftPlan(o, syllabus) {
  const bad = m => { const e = new Error(m); e.status = 400; throw e; };
  if (!isDate(o.start) || !isDate(o.end) || o.end <= o.start) bad("Give a start date and a later end date.");
  const teach_end = isDate(o.teach_end) && o.teach_end > o.start && o.teach_end <= o.end ? o.teach_end : o.end;
  const off = [...new Set((Array.isArray(o.off_days) ? o.off_days : [0]).map(Number))].filter(n => n >= 0 && n <= 6);
  const level = ["11", "12", "Dropper"].includes(o.level) ? o.level : "11";
  const subjects = (Array.isArray(o.subjects) && o.subjects.length ? o.subjects : ["Physics", "Chemistry", "Mathematics"]).filter(s => syllabus[s]);
  if (!subjects.length) bad("Choose at least one subject.");
  const testDay = Number.isInteger(Number(o.test_day)) && Number(o.test_day) >= 0 && Number(o.test_day) <= 6 ? Number(o.test_day) : 0;
  const every = [0, 1, 2].includes(Number(o.test_every)) ? Number(o.test_every) : 1;   // 0 none, 1 every week, 2 every two weeks
  const monthly = o.monthly !== false, grand = o.grand !== false;

  // fixed-date national holidays inside the year
  const events = [];
  for (let y = Number(o.start.slice(0, 4)); y <= Number(o.end.slice(0, 4)); y++)
    for (const [md, name] of [["01-26", "Republic Day"], ["08-15", "Independence Day"], ["10-02", "Gandhi Jayanti"]]) {
      const d = `${y}-${md}`; if (d >= o.start && d <= o.end) events.push({ id: newId(), from: d, to: d, name, kind: "holiday" });
    }
  if (teach_end < o.end) events.push({ id: newId(), from: addDays(teach_end, 1), to: o.end, name: "Revision and full-syllabus tests", kind: "revision" });
  const holidays = new Set(events.filter(e => e.kind === "holiday").map(e => e.from));

  // teaching: every subject runs side by side; within a subject chapters follow the list's order
  const days = workingDays(o.start, teach_end, off, holidays);
  if (days.length < 5) bad("There are too few working days before teaching ends.");
  const chapters = [];
  for (const s of subjects) {
    // chapters picked on the form (names from the question bank's list), in the list's order; otherwise the class's half of the list
    const pick = o.chapters && Array.isArray(o.chapters[s]) ? new Set(o.chapters[s].map(norm)) : null;
    const list = pick ? (syllabus[s] || []).filter(c => pick.has(norm(c.chapter))) : chaptersFor(level, s, syllabus[s]);
    if (pick && !list.length) bad(`Choose at least one ${s} chapter.`);
    const w = list.map(c => Math.max(2, (c.topics || []).length)), W = w.reduce((a, b) => a + b, 0) || 1;
    let cum = 0;
    list.forEach((c, i) => {
      const a = Math.floor(days.length * cum / W); cum += w[i];
      const b = Math.max(a, Math.floor(days.length * cum / W) - 1);
      chapters.push({ s, c: c.chapter, from: days[Math.min(a, days.length - 1)], to: days[Math.min(b, days.length - 1)], note: "" });
    });
  }

  // tests on the test day: what was taught since the last test; the month's last test covers everything so far
  const exams = [], taughtBy = (from, to) => chapters.filter(c => c.from <= to && c.to >= from).map(c => [c.s, c.c]);
  const doneBy = d => chapters.filter(c => c.from < d).map(c => [c.s, c.c]);
  let first = o.start; while (weekday(first) !== testDay) first = addDays(first, 1);
  if ((toDate(first) - toDate(o.start)) / DAY < 6) first = addDays(first, 7);   // the first week is for teaching
  const testDates = []; for (let d = first; d <= o.end; d = addDays(d, 7)) if (!holidays.has(d)) testDates.push(d);
  let last = o.start, n = { weekly: 0, cumulative: 0, grand: 0 }, wk = 0;
  for (const d of testDates) {
    if (d > teach_end) {
      if (grand) exams.push({ id: newId(), date: d, name: `Grand test ${++n.grand}`, kind: "grand", syllabus: chapters.map(c => [c.s, c.c]), note: "Full syllabus" });
      continue;
    }
    const nextSame = testDates.find(x => x > d && x <= teach_end);
    const monthEnd = monthly && (!nextSame || nextSame.slice(0, 7) !== d.slice(0, 7));
    if (monthEnd) {
      const m = MONTHS[Number(d.slice(5, 7)) - 1];
      exams.push({ id: newId(), date: d, name: `Cumulative test ${++n.cumulative} (${m})`, kind: "cumulative", syllabus: doneBy(d), note: "Everything taught so far" });
      last = d; wk = 0; continue;
    }
    if (!every) continue;
    if (every === 2 && (wk++ % 2 === 1)) continue;
    const syl = taughtBy(last, addDays(d, -1));
    if (syl.length) exams.push({ id: newId(), date: d, name: `${every === 2 ? "Fortnightly" : "Weekly"} test ${++n.weekly}`, kind: "weekly", syllabus: syl, note: "" });
    last = d;
  }
  return cleanPlan({ start: o.start, end: o.end, teach_end, off_days: off, subjects, chapters, exams, events, note: "" });
}

// move everything on or after a date by some days (an unplanned holiday, a late start)
function shiftPlan(p, from, days) {
  if (!isDate(from) || !Number.isInteger(days) || !days || Math.abs(days) > 120) { const e = new Error("Give a date and a number of days (up to 120)."); e.status = 400; throw e; }
  const mv = d => (d >= from ? addDays(d, days) : d);
  const out = JSON.parse(JSON.stringify(p));
  out.chapters.forEach(c => { if (c.from >= from) c.from = mv(c.from); c.to = mv(c.to); if (c.to < c.from) c.to = c.from; });
  out.exams.forEach(e => { e.date = mv(e.date); });
  out.events.forEach(e => { if (e.kind === "holiday") return; if (e.from >= from) e.from = mv(e.from); e.to = mv(e.to); if (e.to < e.from) e.to = e.from; });   // holidays stay on their dates
  if (out.teach_end >= from) out.teach_end = mv(out.teach_end);
  // the year's end stays, unless something now falls after it
  const last = [...out.chapters.map(c => c.to), ...out.exams.map(e => e.date), ...out.events.map(e => e.to), out.teach_end].sort().pop();
  if (last > out.end) out.end = last;
  return cleanPlan(out);
}

// what is taught on each teaching day: for every date, the chapters running that day with the day's subtopics
// (the same spread as the Year plan page's "Day by day": a chapter's own day list, else its subtopics spread over its days)
const PRACTICE_DAY = "Practice and doubts";
function dayMap(p, syllabus) {
  const hol = new Set();
  for (const e of p.events || []) if (e.kind === "holiday") for (let d = e.from; d <= e.to; d = addDays(d, 1)) hol.add(d);
  const off = p.off_days || [];
  const topicsOf = c => (((syllabus || {})[c.s] || []).find(x => x.chapter === c.c) || {}).topics || [];
  const out = {};
  const order = [...new Set([...(p.subjects || []), ...(p.chapters || []).map(c => c.s)])];
  for (const c of p.chapters || []) {
    const ds = []; for (let d = c.from; d <= c.to; d = addDays(d, 1)) if (!off.includes(weekday(d)) && !hol.has(d)) ds.push(d);
    const m = ds.length, t = topicsOf(c), n = t.length, auto = [];
    if (m && !n) for (let j = 0; j < m; j++) auto.push(j ? `${c.c} (continued)` : c.c);
    else if (m && m >= n) {
      const k = m >= n + 2 ? m - 1 : m;
      for (let j = 0; j < k; j++) { const i = Math.floor(j * n / k); auto.push(j && Math.floor((j - 1) * n / k) === i ? `${t[i]} (continued)` : t[i]); }
      if (k < m) auto.push(PRACTICE_DAY);
    } else for (let j = 0; j < m; j++) auto.push(t.slice(Math.floor(j * n / m), Math.floor((j + 1) * n / m)).join(", "));
    const own = c.days;
    ds.forEach((d, j) => {
      const text = own ? (j === m - 1 && own.length > m ? own.slice(j).filter(Boolean).join(", ") : own[j] || PRACTICE_DAY) : auto[j];
      (out[d] = out[d] || []).push({ s: c.s, c: c.c, t: text, j: j + 1, n: m });
    });
  }
  for (const v of Object.values(out)) v.sort((a, b) => order.indexOf(a.s) - order.indexOf(b.s));
  return { days: out, holidays: [...hol].sort() };
}

module.exports = { cleanPlan, draftPlan, shiftPlan, chaptersFor, isDate, CLASS12_FROM, dayMap };
