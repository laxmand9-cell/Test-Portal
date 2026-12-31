// Picks a question's subtopic from its chapter's subtopics, with word rules only (no AI).
// tagQuestion(q, topics, subject) -> { best, score, guesses: [{ topic, score }], sure }
"use strict";
const RULES = require("./tagrules");

const STOP = new Set("and the of in on a an to for by with its from at as is are be or into using law laws theorem principle problems basics their it this that energy motion".split(" "));
const GREEK = /\\(alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|nu|pi|rho|sigma|tau|phi|varphi|chi|psi|omega|kappa|eta|zeta|xi)\b/g;

const GREEK_U = { α: "alpha", β: "beta", γ: "gamma", δ: "delta", Δ: "delta", ε: "epsilon", θ: "theta", κ: "kappa", λ: "lambda", μ: "mu", ν: "nu", π: "pi", ρ: "rho", σ: "sigma", φ: "phi", χ: "chi", ψ: "psi", ω: "omega", Ω: "omega", τ: "tau", η: "eta" };
// lower-case text with tags and images out; maths kept as written (rules may match it), Greek letters doubled as words
function norm(s) {
  const t = String(s || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/[’‘]/g, "'").replace(/[–—]/g, "-")
    .replace(/[αβγδΔεθκλμνπρσφχψωΩτη]/g, c => "\\" + GREEK_U[c] + " ")
    .toLowerCase().replace(/\s+/g, " ");
  const names = [...t.matchAll(GREEK)].map(m => m[1]); // Greek letters also as plain words, at the end, so maths patterns stay intact
  return names.length ? `${t} | ${[...new Set(names)].join(" ")}` : t;
}

const cache = new Map(); // subject|chapter|topics -> compiled rules
function compile(subject, chapter, topics) {
  const key = `${subject}|${chapter}|${topics.join("|")}`;
  if (cache.has(key)) return cache.get(key);
  const book = RULES[subject] || {};
  const chKey = Object.keys(book).find(k => k.toLowerCase() === String(chapter || "").toLowerCase());
  const rules = chKey ? book[chKey] : {};
  const out = topics.map(topic => {
    const rk = Object.keys(rules).find(k => k.toLowerCase() === topic.toLowerCase());
    const terms = (rk ? rules[rk] : []).map(t => (t.startsWith("re:") ? { re: new RegExp(t.slice(3), "i") } : { s: t.toLowerCase() }));
    const words = [...new Set(topic.toLowerCase().replace(/[^a-z0-9' -]/g, " ").split(/[\s-]+/).filter(w => w.length >= 4 && !STOP.has(w)))];
    return { topic, terms, words };
  });
  // a word in every subtopic's name, or in the chapter's own name, tells them apart from nothing
  const seen = {}; for (const r of out) for (const w of r.words) seen[w] = (seen[w] || 0) + 1;
  const chw = String(chapter || "").toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 5).map(w => w.slice(0, 6));
  const fromChapter = w => chw.some(c => w.startsWith(c));
  for (const r of out) {
    r.words = r.words.filter(w => (seen[w] < out.length || out.length === 1) && !fromChapter(w)).map(w => ({ w, k: 1.5 / seen[w] })); // shared words count less
  }
  if (cache.size > 2000) cache.clear();
  cache.set(key, out);
  return out;
}

const hit = (term, t) => (term.re ? term.re.test(t) : t.includes(term.s));
const wordHit = (w, t) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(t);

function tagQuestion(q, topics, subject) {
  if (!topics || !topics.length) return { best: "", score: 0, guesses: [], sure: false };
  const text = norm([q.text, ...(Array.isArray(q.options) ? q.options : [])].join(" ")), sol = norm(q.solution);
  const rs = compile(subject || q.subject, q.chapter, topics);
  const scored = rs.map(r => {
    let s = 0;
    for (const term of r.terms) {
      const w = term.re || / /.test(term.s) ? 3 : 2; // an exact phrase says more than one word
      if (hit(term, text)) s += w; else if (hit(term, sol)) s += w / 3;
    }
    for (const { w, k } of r.words) { if (wordHit(w, text)) s += k; else if (wordHit(w, sol)) s += k / 3; }
    return { topic: r.topic, score: Math.round(s * 10) / 10 };
  }).sort((a, b) => b.score - a.score);
  const [a, b] = scored, second = b ? b.score : 0;
  const sure = a.score >= 3 && a.score - second >= 2 && (second === 0 || a.score >= 1.5 * second);
  return { best: a.score > 0 ? a.topic : "", score: a.score, guesses: scored.filter(x => x.score > 0).slice(0, 4), sure };
}

module.exports = { tagQuestion, norm };
