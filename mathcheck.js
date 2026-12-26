// Maths check: finds maths in question text, options, solutions and paragraphs that the page cannot draw
// (KaTeX shows it as red code), and LaTeX left outside the $ … $ marks (shown as raw code).
// Some slips have one safe fix and are fixed here; the rest are listed to be fixed by hand.
const katex = require("./public/vendor/katex/katex.min.js");

// the same marks the pages use (auto-render), in the same order
const DELIMS = [["$$", "$$", true], ["\\[", "\\]", true], ["\\(", "\\)", false], ["$", "$", false]];
function findEnd(d, t, i) {
  let braces = 0;
  while (i < t.length) {
    const c = t[i];
    if (braces <= 0 && t.slice(i, i + d.length) === d) return i;
    if (c === "\\") i++; else if (c === "{") braces++; else if (c === "}") braces--;
    i++;
  }
  return -1;
}
// text -> [{ math: false, data }] / [{ math: true, data, l, r, display }], cut exactly as the page's auto-render cuts it:
// the earliest opening mark of any kind, the first mark in the list that fits there, then its closing mark
const LEFT = new RegExp("(" + DELIMS.map(d => d[0].replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")).join("|") + ")");
function split(t) {
  let s = String(t || "");
  const out = [];
  let i;
  while ((i = s.search(LEFT)) !== -1) {
    if (i > 0) { out.push({ math: false, data: s.slice(0, i) }); s = s.slice(i); }
    const d = DELIMS.find(x => s.startsWith(x[0]));
    const e = findEnd(d[1], s, d[0].length);
    if (e === -1) break;
    out.push({ math: true, data: s.slice(d[0].length, e), l: d[0], r: d[1], display: d[2] });
    s = s.slice(e + d[1].length);
  }
  if (s) out.push({ math: false, data: s });
  return out;
}
const join = parts => parts.map(p => (p.math ? p.l + p.data + p.r : p.data)).join("");

function mathError(tex, display) {
  if (!String(tex).trim()) return "";
  const warn = console.warn; console.warn = () => {};   // KaTeX's notes on missing letter sizes are not slips
  try { katex.renderToString(tex, { throwOnError: true, displayMode: !!display, strict: "ignore", maxSize: 10, maxExpand: 200 }); return ""; }
  catch (e) { return String(e.message || e).replace(/^KaTeX parse error:\s*/, "").slice(0, 120); }
  finally { console.warn = warn; }
}

// what the page shows as separate pieces of text: HTML is cut at its tags; plain text as plainNode (app.js) cuts it:
// two or more "| … | … |" lines in a row are a table (each cell its own piece, a | inside $ … $ or \( … \) is not a cut),
// and stored pictures ![](/qimg/…) sit between pieces
const PIC = /!\[[^\]\n]*\]\((?:\/qimg\/[0-9a-f]+\.(?:webp|jpg|png)|blob:[^)\s]+)\)/g;
const ENT = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
function cellsOf(line) {
  let s = line.trim(); if (!s.startsWith("|") || !s.endsWith("|") || s.length < 3) return null;
  s = s.slice(1, -1);
  const cells = []; let cur = "", dollar = false, paren = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length) { const d = s[i + 1]; if (d === "(") paren = true; else if (d === ")") paren = false; cur += c + d; i++; continue; }
    if (c === "$") dollar = !dollar;
    if (c === "|" && !dollar && !paren) { cells.push(cur.trim()); cur = ""; } else cur += c;
  }
  cells.push(cur.trim());
  return cells.length >= 2 ? cells : null;
}
function nodes(text, fmt) {
  const t = String(text || "");
  if (fmt === "html") return t.split(/<[^>]*>/).map(s => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, m => ENT[m]));
  if (!t.includes("|") && !t.includes("](/qimg/") && !t.includes("](blob:")) return [t];
  const lines = t.split("\n"), out = [];
  let buf = [];
  const flush = () => { if (buf.length) out.push(buf.join("\n")); buf = []; };
  for (let i = 0; i < lines.length;) {
    const run = [];
    for (let j = i; j < lines.length; j++) { const c = cellsOf(lines[j]); if (!c) break; run.push(c); }
    if (run.length >= 2) { flush(); run.forEach(r => out.push(...r.map(c => c.replace(/^\*\*(.*)\*\*$/, "$1")))); i += run.length; }
    else { buf.push(lines[i]); i++; }
  }
  flush();
  return out.flatMap(s => s.split(PIC));
}

// LaTeX commands left in ordinary text, where the page shows them as code
const RAW = /\\(frac|dfrac|tfrac|circ|sqrt|times|cdot|alpha|beta|gamma|delta|theta|omega|Omega|pi|mu|lambda|sigma|rho|epsilon|varepsilon|phi|Delta|mathrm|mathbf|mathit|text|textit|textbf|left|right|quad|qquad|vec|hat|overline|overrightarrow|leq|geq|le|ge|neq|infty|sum|int|propto|approx|rightarrow|leftarrow|Rightarrow|to|sin|cos|tan|log|ln|degree|prime|pm|div|lbrack|rbrack|begin|end)(?![a-zA-Z])|\^\{|_\{|\\[,;](?=\S)/g;

function problems(text, fmt) {
  const errors = [], raw = [];
  for (const n of nodes(text, fmt)) {
    if (!n.includes("\\") && !n.includes("$") && !n.includes("^")) continue;
    for (const p of split(n)) {
      if (p.math) { const e = mathError(p.data, p.display); if (e) errors.push({ tex: p.data.slice(0, 160), error: e }); }
      else { const m = p.data.match(RAW); if (m) raw.push(...m); }
    }
  }
  return { errors, raw: [...new Set(raw)] };
}

// ---- safe fixes
const SPACES = "(\\\\[,;:!>]|\\\\quad|\\\\qquad|\\\\enspace|\\\\thinspace|\\\\medspace|\\\\thickspace|\\\\negthinspace)";
const GREEK = ["varepsilon", "epsilon", "lambda", "Lambda", "omega", "Omega", "alpha", "beta", "gamma", "Gamma", "delta", "Delta", "theta", "Theta", "sigma", "Sigma",
  "kappa", "zeta", "eta", "iota", "phi", "Phi", "varphi", "psi", "Psi", "chi", "rho", "tau", "nu", "mu", "xi", "Xi", "pi", "Pi", "times", "cdot", "pm", "circ"];
function fixMath(tex, display) {
  if (!mathError(tex, display)) return tex;
  let t = tex;
  // a superscript or subscript sitting on a space command: 27\,^\circ -> 27\,{}^\circ
  t = t.replace(new RegExp(SPACES + "(\\s*)([\\^_])", "g"), "$1$2{}$3");
  // Word's hat over a unit vector, a combining mark in \overset{̑}{k}: drawn as \hat{k}
  t = t.replace(/\\overset\{\s*\u0311\s*\}/g, "\\hat");
  // words put in $ … $ inside maths, p_{$ext$}: written as text, p_{\text{ext}}
  t = t.replace(/\{\s*\$([^${}]*)\$\s*\}/g, "{\\text{$1}}");
  // \mspace{2mu} (Word's maths) is not known to the page: \mkern2mu draws the same space
  t = t.replace(/\\mspace\s*\{\s*(-?[\d.]+\s*mu)\s*\}/g, "\\mkern$1");
  // a Greek letter run into the letters after it: \mumv -> \mu mv
  for (let k = 0; k < 6; k++) {
    const e = mathError(t, display), m = /Undefined control sequence: \\([a-zA-Z]+)/.exec(e);
    if (!m) break;
    const name = m[1], g = GREEK.find(x => name.startsWith(x) && name.length > x.length && /^[a-zA-Z]+$/.test(name.slice(x.length)));
    if (!g) break;
    t = t.replace(new RegExp("\\\\" + name + "(?![a-zA-Z])", "g"), `\\${g} ${name.slice(g.length)}`);
  }
  return mathError(t, display) ? null : t;
}
// a degree sign written outside the maths marks: 27\,^\circ C -> $27^\circ$ C
const DEG_OUT = /(-?\d+(?:\.\d+)?)?\s?(?:\\,|\\ |\\;)?\s*(?<![{\\])\^\s*(?:\{\s*\\circ\s*\}|\\circ(?=[CFK](?![a-zA-Z])|[^a-zA-Z]|$))/g;
function fixText(s) {
  return s.replace(DEG_OUT, (m, num) => (num ? `$${num}^\\circ$` : "$^\\circ$"));
}
const count = p => p.errors.length + p.raw.length;
// the field with every safe fix made, or null when nothing safe could be changed
function fix(text, fmt) {
  const t = String(text || "");
  if (!t.includes("\\") && !t.includes("^")) return null;
  const before = problems(t, fmt);
  if (!before.errors.length && !before.raw.length) return null;
  let changed = false, base = t;
  // a closing $ written as \$ after \right. (the maths never closes): the plain $ closes it
  if (t.includes("\\right.\\$")) { const c = t.replace(/\\right\.\\\$/g, "\\right.$"); if (count(problems(c, fmt)) < count(before)) { base = c; changed = true; } }
  const parts = split(base).map(p => {
    if (p.math) { const f = fixMath(p.data, p.display); if (f != null && f !== p.data) { changed = true; return Object.assign({}, p, { data: f }); } return p; }
    if (p.data.includes("$")) return p;   // a $ left without its pair: the marks themselves need a look by hand
    const f = fixText(p.data);
    if (f !== p.data) { changed = true; return { math: false, data: f }; }
    return p;
  });
  if (!changed) return null;
  const out = join(parts), after = problems(out, fmt);
  // keep the change only when it leaves fewer problems and makes none
  if (after.errors.length > before.errors.length) return null;
  if (after.errors.length + after.raw.length >= before.errors.length + before.raw.length) return null;
  return out;
}

// the fields of a question that hold text: text, options A-D, solution
function questionFields(r) {
  let opts = [];
  try { opts = JSON.parse(r.options || "[]"); } catch (e) { opts = []; }
  const out = [{ field: "text", value: r.text || "" }];
  (Array.isArray(opts) ? opts : []).forEach((o, i) => out.push({ field: "option " + "ABCD"[i], value: String(o || ""), opt: i }));
  out.push({ field: "solution", value: r.solution || "" });
  return out;
}
// a short piece of text around where it changed
function around(a, b) {
  a = String(a); b = String(b);
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const s = Math.max(0, i - 50);
  return { before: (s ? "…" : "") + a.slice(s, a.length - j + 50) + (a.length - j + 50 < a.length ? "…" : ""), after: (s ? "…" : "") + b.slice(s, b.length - j + 50) + (b.length - j + 50 < b.length ? "…" : "") };
}

module.exports = { split, join, problems, fix, fixMath, fixText, mathError, questionFields, around };
