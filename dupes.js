/*
  Duplicate search for the question bank, kept apart from server.js so it can be checked on its own.
  It finds the same groups as before, but never holds the whole bank in memory as text:
  - questions are read a few hundred at a time and kept only as numbered words (typed arrays);
  - questions that share a 4-word run are found by sorting one flat list of numbers,
    not by a map with one key per 4-word run (millions of keys for a big bank);
  - each pair of questions is compared once.
  db = { qa } from db.js
*/
"use strict";

const MAX_WORDS = 400;    // only the first 400 words of a question are compared
const RUN_MAX = 40;       // a 4-word run shared by more than 40 questions is too common to point to a copy
const PAGE = 400;

// the words of a question and its options, without formatting, maths commands or pictures (a picture counts as "fig")
// the fixed wording of statement and assertion-reason questions and their standard options: left out, so two such questions
// are compared on their statements only
const BOILER = [/given below are two statements[^.]*?labell?ed as reason\W*\(?r?\)?/g, /given below are two statements/g,
  /in the light of the above statements,? choose the (?:most )?(?:correct|appropriate) answer from the options given below/g,
  /choose the (?:most )?(?:correct|appropriate) answer from the options given below/g];
const BOILER_OPT = /^(?=.{0,140}$).*\b(?:a|r|assertion|reason|statement\W*(?:i{1,2}|1|2))\b.*\b(?:true|false|correct|incorrect)\b/i;
function qWords(html, options, noNumbers) {
  let opts = []; try { opts = JSON.parse(options || "[]"); } catch (e) { /* no options */ }
  opts = (Array.isArray(opts) ? opts : []).filter(o => !BOILER_OPT.test(String(o || "").replace(/<[^>]+>|\$/g, " ")));
  let t = [html, ...opts].map(t => String(t || "")).join(" ").toLowerCase();
  for (const re of BOILER) t = t.replace(re, " ");
  return t
    .replace(/<img[^>]*>/g, " fig ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\\[a-zA-Z]+/g, " ").toLowerCase().replace(/[^a-z0-9.]+/g, " ").replace(/(^|\s)\.+|\.+(?=\s|$)/g, " ").trim().split(/\s+/).filter(Boolean)
    .filter(x => !(noNumbers && /^[0-9.]+$/.test(x)));
}
// 2 x (words shared in the same order) / (words in both): 1 = the same question word for word
function inOrderMatch(a, b) {
  if (!a.length || !b.length) return a.length === b.length ? 1 : 0;
  if (a.length < b.length) [a, b] = [b, a];
  let prev = new Uint16Array(b.length + 1), cur = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const x = a[i - 1];
    for (let j = 1; j <= b.length; j++) cur[j] = x === b[j - 1] ? prev[j - 1] + 1 : (prev[j] > cur[j - 1] ? prev[j] : cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  return (2 * prev[b.length]) / (a.length + b.length);
}

// a 4-word run as one number below 2^43 (two mixed 32-bit hashes; equal runs give equal numbers)
function runKey(w, k) {
  let h1 = 0x811c9dc5 | 0, h2 = 0x01000193 | 0;
  for (let i = 0; i < 4; i++) {
    const x = w[k + i] | 0;
    h1 = Math.imul(h1 ^ x, 0x01000193); h1 ^= h1 >>> 15;
    h2 = Math.imul(h2 + x, 0x9e3779b1); h2 ^= h2 >>> 13; h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (BigInt(h1 >>> 0) << 11n) | BigInt((h2 >>> 0) & 0x7ff);
}

// words shared by two questions if word order is ignored (both lists sorted): the most two questions can match
function bagShare(A, C) {
  let i = 0, j = 0, same = 0;
  while (i < A.length && j < C.length) { if (A[i] === C[j]) { same++; i++; j++; } else if (A[i] < C[j]) i++; else j++; }
  return same;
}

// a question that belongs to a paragraph (comprehension): linked to one, marked as one, or with the paragraph typed in its text
const PARA_START = /^\s*(?:<[^>]+>\s*)*(?:paragraph|passage|comprehension)\b/i;
function isParagraphQ(r) {
  return r.passage_id != null || String(r.qstyle || "").toLowerCase() === "paragraph" || PARA_START.test(String(r.text || ""));
}

// opt: { where, args } keeps the search to the questions the bank's filters show; noNumbers: numbers are left out of the words,
// so the same question asked again with new numbers matches (questions with fewer than 10 words left are too short to judge); bySize: groups with the most questions first (most repeated)
async function findDuplicates(db, minPct, opt = {}) {
  const extra = opt.where ? ` AND ${opt.where}` : "", extraArgs = opt.args || [];
  const pct = Math.round(Math.min(100, Math.max(50, Number(minPct) || 80)));
  const min = pct / 100 - 1e-9;
  const dict = new Map(), subjNo = new Map();
  const qid = [], subj = [], words = [], meta = [];
  let pictures = 0, paragraphs = 0, short = 0, last = 0;
  // 1. read the bank a page at a time; keep each question only as numbered words
  for (;;) {
    const rows = await db.qa("SELECT id, text, options, subject, passage_id, qstyle, year, exam, paper FROM questions WHERE COALESCE(hidden,0)=0 AND tpl_id IS NULL AND id > ?" + extra + " ORDER BY id LIMIT " + PAGE, last, ...extraArgs);
    if (!rows.length) break;
    for (const r of rows) {
      // paragraph questions are left out: questions on one paragraph are short and alike by design
      if (isParagraphQ(r)) { paragraphs++; continue; }
      const w = qWords(r.text, r.options, opt.noNumbers);
      if (!w.some(x => x !== "fig")) { pictures++; continue; }
      if (opt.noNumbers && w.length < 10) { short++; continue; }
      const n = Math.min(w.length, MAX_WORDS), arr = new Int32Array(n);
      for (let k = 0; k < n; k++) { let id = dict.get(w[k]); if (id === undefined) dict.set(w[k], (id = dict.size)); arr[k] = id; }
      const s = String(r.subject || "").toLowerCase();
      let sn = subjNo.get(s); if (sn === undefined) subjNo.set(s, (sn = subjNo.size));
      qid.push(r.id); subj.push(sn); words.push(arr);
      meta.push(r.year ? `${r.exam === "JEE Advanced" ? "Adv " : r.exam === "JEE Main" ? "" : r.exam ? r.exam + " " : ""}${r.year}` : "");
    }
    last = rows[rows.length - 1].id;
  }
  dict.clear();
  const N = words.length;
  const bags = words.map(w => Int32Array.from(w).sort());

  // 2. every 4-word run of every question as one number (run key, question), sorted so equal runs sit together
  let P = 0;
  for (const w of words) if (w.length >= 4) P += w.length - 3;
  const flat = new BigUint64Array(P);
  let p = 0;
  for (let i = 0; i < N; i++) { const w = words[i]; for (let k = 0; k + 3 < w.length; k++) flat[p++] = (runKey(w, k) << 21n) | BigInt(i); }
  flat.sort();
  // the same run twice in one question counts once
  const qOf = new Uint32Array(P), keyEnd = [];   // keyEnd: where each run's block of questions ends
  let m = 0, prevKey = -1n, prevVal = -1n;
  for (let x = 0; x < P; x++) {
    const v = flat[x]; if (v === prevVal) continue; prevVal = v;
    const key = v >> 21n;
    if (key !== prevKey) { if (m) keyEnd.push(m); prevKey = key; }
    qOf[m++] = Number(v & 0x1fffffn);
  }
  if (m) keyEnd.push(m);
  // for each question, the runs it is in (only runs shared by 2 to 40 questions)
  const runStart = new Uint32Array(keyEnd.length), runEnd = Uint32Array.from(keyEnd);
  for (let r = 1; r < keyEnd.length; r++) runStart[r] = keyEnd[r - 1];
  const cnt = new Uint32Array(N + 1);
  for (let r = 0; r < runEnd.length; r++) { const len = runEnd[r] - runStart[r]; if (len >= 2 && len <= RUN_MAX) for (let x = runStart[r]; x < runEnd[r]; x++) cnt[qOf[x] + 1]++; }
  for (let i = 0; i < N; i++) cnt[i + 1] += cnt[i];
  const runsOfQ = new Uint32Array(cnt[N]), fill = cnt.slice(0, N);
  for (let r = 0; r < runEnd.length; r++) { const len = runEnd[r] - runStart[r]; if (len >= 2 && len <= RUN_MAX) for (let x = runStart[r]; x < runEnd[r]; x++) runsOfQ[fill[qOf[x]]++] = r; }
  // questions of 1 to 3 words: the same words exactly
  const shortGroup = new Map(), shortOf = new Int32Array(N).fill(-1), shortLists = [];
  for (let i = 0; i < N; i++) { const w = words[i]; if (w.length && w.length < 4) { const k = Array.from(w).join(","); let g = shortGroup.get(k); if (g === undefined) { shortGroup.set(k, (g = shortLists.length)); shortLists.push([]); } shortLists[g].push(i); shortOf[i] = g; } }
  shortGroup.clear();

  // 3. compare each pair of questions that share a run, once
  const parent = new Int32Array(N); for (let i = 0; i < N; i++) parent[i] = i;
  const size = new Uint32Array(N).fill(1), lead = Int32Array.from(parent);
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let a = 0; a < N; a++) {
    const cand = new Set();
    for (let y = cnt[a]; y < cnt[a + 1]; y++) { const r = runsOfQ[y]; for (let x = runStart[r]; x < runEnd[r]; x++) { const c = qOf[x]; if (c > a) cand.add(c); } }
    if (shortOf[a] >= 0) for (const c of shortLists[shortOf[a]]) if (c > a) cand.add(c);
    for (const c of cand) {
      if (find(a) === find(c)) continue;
      if (subj[a] !== subj[c]) continue;
      const la = words[a].length, lc = words[c].length;
      if ((2 * Math.min(la, lc)) / (la + lc) < min) continue;
      if ((2 * bagShare(bags[a], bags[c])) / (la + lc || 1) < min) continue;
      if (inOrderMatch(words[a], words[c]) < min) continue;
      if (!opt.noNumbers) { parent[find(a)] = find(c); continue; }
      // without numbers, many short questions look alike: a question joins a group only if it also matches the group's first question,
      // so a chain of "a bit like the last one" never grows into one huge group
      const ra = find(a), rc = find(c), sa = size[ra], sc = size[rc];
      if (sa > 1 && sc > 1) continue;
      const [grp, one] = sa > 1 ? [ra, c] : sc > 1 ? [rc, a] : [a, c];
      if (grp === one) continue;
      if (size[grp] > 1 && inOrderMatch(words[lead[grp]], words[one]) < min) continue;
      if (size[grp] === 1) lead[grp] = grp;
      parent[one] = grp; size[grp] += 1;
    }
  }

  // 4. groups, as before
  const groups = new Map();
  for (let i = 0; i < N; i++) { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(i); }
  const out = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    // the question most like the others goes first; each other one shows how much it matches that first one
    let first = g[0];
    if (g.length > 2 && g.length <= 12) { let best = -1; for (const a of g) { let t = 0; for (const c of g) if (c !== a) t += inOrderMatch(words[a], words[c]); if (t > best) { best = t; first = a; } } }
    const rest = g.filter(i => i !== first).map(i => ({ i, m: inOrderMatch(words[first], words[i]) })).sort((x, y) => y.m - x.m);
    const order = [first, ...rest.map(x => x.i)];
    // each later question shows its closest match among the questions above or below it in the group (A is 100% itself)
    const match = order.map((a, k) => { if (!k) return { pct: 100, with: 0 }; let best = 0, w = 0;
      order.forEach((c, j) => { if (j === k || (order.length > 12 && j)) return; const mm = j ? inOrderMatch(words[a], words[c]) : rest[k - 1].m; if (mm > best) { best = mm; w = j; } });
      return { pct: Math.floor(best * 100 + 1e-9), with: w }; });
    out.push({ similarity: Math.max(...match.slice(1).map(x => x.pct)), ids: order.map(i => qid[i]), match, years: order.map(i => meta[i]) });
  }
  if (opt.bySize) out.sort((a, b) => b.ids.length - a.ids.length || b.similarity - a.similarity);
  else out.sort((a, b) => b.similarity - a.similarity || b.ids.length - a.ids.length);
  return { groups: out.slice(0, 300), total: out.length, checked: N, pictures, paragraphs, short, min: pct, numbers: !opt.noNumbers, filtered: !!opt.where };
}

// one search at a time: a second press waits for the first instead of doubling the memory used
let running = Promise.resolve();
function findDuplicatesOneAtATime(db, minPct, opt) {
  const job = running.then(() => findDuplicates(db, minPct, opt));
  running = job.catch(() => {});
  return job;
}

module.exports = { findDuplicates: findDuplicatesOneAtATime, qWords, inOrderMatch };
