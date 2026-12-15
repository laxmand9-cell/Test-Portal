// Question templates: one question written with blanks such as {u} and {theta}, number ranges for each blank,
// and formulas for the answer and the wrong options. Each call to make() gives a fresh version with new numbers.
// Used by the server (to make and save versions) and by the browser (live preview while writing a template).
// Formulas are read by a small calculator of our own, never run as program code.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TPL = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------------------------------------------------------------- formula calculator
  // + - * / ^ ( ) , numbers (2.5, 3e8), names; sin cos tan asin acos atan take/give DEGREES; sinr cosr tanr use radians.
  const DEG = Math.PI / 180;
  // JEE convention: 37° and 53° use the 3-4-5 triangle (sin 37° = 3/5), as students do
  const NEAT = { 37: [0.6, 0.8], 53: [0.8, 0.6], 127: [0.6, -0.8], 143: [0.6, -0.8], 217: [-0.6, -0.8], 233: [-0.8, -0.6], 307: [-0.8, 0.6], 323: [-0.6, 0.8] };
  const neat = x => { const k = ((x % 360) + 360) % 360; const r = Math.round(k); return Math.abs(k - r) < 1e-9 ? NEAT[r] : null; };
  const FUNCS = {
    sin: x => (neat(x) || [Math.sin(x * DEG)])[0], cos: x => { const n = neat(x); return n ? n[1] : Math.cos(x * DEG); },
    tan: x => { const n = neat(x); return n ? n[0] / n[1] : Math.tan(x * DEG); },
    asin: x => Math.asin(x) / DEG, acos: x => Math.acos(x) / DEG, atan: x => Math.atan(x) / DEG,
    sinr: Math.sin, cosr: Math.cos, tanr: Math.tan, sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs,
    ln: Math.log, log: Math.log10, exp: Math.exp, floor: Math.floor, ceil: Math.ceil,
    round: (x, d) => { const k = Math.pow(10, d || 0); return Math.round(x * k) / k; },
    min: Math.min, max: Math.max, sq: x => x * x,
    // counting and whole numbers (Permutations & Combinations, Binomial, number theory)
    fact: n => { n = Math.round(n); if (n < 0 || n > 170) return NaN; let f = 1; for (let i = 2; i <= n; i++) f *= i; return f; },
    nCr: (n, r) => { n = Math.round(n); r = Math.round(r); if (r < 0 || n < 0 || r > n) return 0; r = Math.min(r, n - r); let c = 1; for (let i = 1; i <= r; i++) c = (c * (n - r + i)) / i; return Math.round(c); },
    nPr: (n, r) => { n = Math.round(n); r = Math.round(r); if (r < 0 || n < 0 || r > n) return 0; let p = 1; for (let i = 0; i < r; i++) p *= n - i; return p; },
    gcd: (a, b) => { a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b)); while (b) [a, b] = [b, a % b]; return a; },
    lcm: (a, b) => { a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b)); if (!a || !b) return 0; let x = a, y = b; while (y) [x, y] = [y, x % y]; return (a / x) * b; },
    mod: (a, b) => ((a % b) + b) % b,
  };
  const CONSTS = { pi: Math.PI, e: Math.E };
  const FN_ANY_CASE = Object.fromEntries(Object.keys(FUNCS).map(k => [k.toLowerCase(), k]));
  // function names and "ans" can't be names; pi and e can (a generator's own e, e.g. how many E's in a word, wins over 2.718…)
  const RESERVED = new Set([...Object.keys(FUNCS), "ans"]);

  function tokens(src) {
    const out = [], s = String(src || "");
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
      if (num) { out.push({ t: "n", v: parseFloat(num[0]) }); i += num[0].length; continue; }
      const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
      if (id) { out.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
      if ("+-*/^(),×÷!".includes(c)) { out.push({ t: "op", v: c === "×" ? "*" : c === "÷" ? "/" : c }); i++; continue; }
      if (c === "π") { out.push({ t: "id", v: "pi" }); i++; continue; }
      throw new Error(`"${c}" is not allowed in a formula`);
    }
    return out;
  }
  // recursive descent: expr = term (+|- term)*; term = unary (*|/ unary)* (also 2u = 2*u); unary = -unary | power; power = atom (^ unary)?
  // so -3^2 = -(3^2) = -9, as in maths
  function parse(src) {
    const tk = tokens(src); let p = 0;
    const peek = () => tk[p], eat = v => { const t = tk[p]; if (!t || t.v !== v) throw new Error(`expected "${v}"`); p++; };
    function expr() { let n = term(); while (peek() && (peek().v === "+" || peek().v === "-")) { const op = tk[p++].v; n = { op, a: n, b: term() }; } return n; }
    function term() {
      let n = unary();
      for (;;) {
        const t = peek();
        if (t && (t.v === "*" || t.v === "/")) { p++; n = { op: t.v, a: n, b: unary() }; }
        else if (t && (t.t === "n" || t.t === "id" || t.v === "(") && n) n = { op: "*", a: n, b: power() };   // 2u, 2(u+1)
        else return n;
      }
    }
    function power() { const a = atom(); if (peek() && peek().v === "^") { p++; return { op: "^", a, b: unaryPow() }; } return a; }
    function unaryPow() { if (peek() && (peek().v === "-" || peek().v === "+")) { const s = tk[p++].v; const x = unaryPow(); return s === "-" ? { op: "neg", a: x } : x; } return power(); }
    function unary() { if (peek() && (peek().v === "-" || peek().v === "+")) { const s = tk[p++].v; const x = unary(); return s === "-" ? { op: "neg", a: x } : x; } return power(); }
    // n! is a factorial, as in maths: 5!, n!, (n-1)!
    function atom() { let a = atom1(); while (peek() && peek().v === "!") { p++; a = { fn: "fact", args: [a] }; } return a; }
    function atom1() {
      const t = tk[p++];
      if (!t) throw new Error("the formula ends too early");
      if (t.t === "n") return { n: t.v };
      if (t.v === "(") { const e = expr(); eat(")"); return e; }
      if (t.t === "id") {
        const fn = FUNCS[t.v] ? t.v : FN_ANY_CASE[t.v.toLowerCase()];
        if (peek() && peek().v === "(" && fn) {
          p++; const args = [];
          if (peek() && peek().v !== ")") { args.push(expr()); while (peek() && peek().v === ",") { p++; args.push(expr()); } }
          eat(")"); return { fn, args };
        }
        if (peek() && peek().v === "(") {
          // not a function: a name times a bracket, k(n-1), as in maths (term() multiplies), unless the bracket holds a list
          let d = 0, comma = false;
          for (let i = p; i < tk.length; i++) { const v = tk[i].v; if (v === "(") d++; else if (v === ")") { if (--d === 0) break; } else if (v === "," && d === 1) { comma = true; break; } }
          if (comma) throw new Error(`"${t.v}" is not a known function`);
        }
        return { id: t.v };
      }
      throw new Error(`unexpected "${t.v}"`);
    }
    if (!tk.length) throw new Error("the formula is empty");
    const n = expr();
    if (p < tk.length) throw new Error(`unexpected "${tk[p].v}"`);
    return n;
  }
  function run(n, scope) {
    if ("n" in n) return n.n;
    if ("id" in n) {
      if (Object.prototype.hasOwnProperty.call(scope, n.id)) return scope[n.id];
      if (n.id in CONSTS) return CONSTS[n.id];
      throw new Error(`"${n.id}" is not defined`);
    }
    if ("fn" in n) return FUNCS[n.fn](...n.args.map(a => run(a, scope)));
    const a = run(n.a, scope);
    if (n.op === "neg") return -a;
    const b = run(n.b, scope);
    switch (n.op) { case "+": return a + b; case "-": return a - b; case "*": return a * b; case "/": return a / b; case "^": return Math.pow(a, b); }
    throw new Error("bad formula");
  }
  const calc = (src, scope) => run(parse(src), scope || {});

  // ---------------------------------------------------------------- numbers as text
  // whole numbers stay whole; others are rounded to d decimal places (trailing zeros dropped);
  // very large or small numbers use powers of ten
  function fmt(v, d = 2, latex = true) {
    if (!Number.isFinite(v)) return "?";
    if (Math.abs(v - Math.round(v)) < 1e-9 && Math.abs(v) < 1e7) return String(Math.round(v));
    const a = Math.abs(v);
    if (a !== 0 && (a >= 1e5 || a < 1e-3)) {
      let ex = Math.floor(Math.log10(a)), m = v / Math.pow(10, ex);
      let ms = trim(m.toFixed(Math.max(1, d))); if (Math.abs(parseFloat(ms)) >= 10) { ex++; ms = trim((v / Math.pow(10, ex)).toFixed(Math.max(1, d))); }
      return latex ? `${ms}\\times10^{${ex}}` : `${ms} × 10^${ex}`;
    }
    return trim(v.toFixed(d));
  }
  const trim = s => (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s);

  // ---------------------------------------------------------------- filling the text
  // {u} -> the value of u; {= u^2/(2*g)} -> worked out. Inside maths (\( \), \[ \], $ $) numbers are written as LaTeX;
  // outside, a power of ten is wrapped in \( \) so it still looks right.
  // the changing numbers themselves are shown as chosen (0.25 stays 0.25 even when answers round to 0 places)
  function fill(text, scope, d, given) {
    const s = String(text || ""), maths = [];
    const MR = /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|\$[^$\n]*?\$/g; let m;
    while ((m = MR.exec(s))) maths.push([m.index, m.index + m[0].length]);
    const inMath = i => maths.some(([a, b]) => i > a && i < b);
    return s.replace(/\{=\s*([^{}]+?)\s*\}|\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (all, ex, name, at) => {
      let v;
      if (name) { if (!Object.prototype.hasOwnProperty.call(scope, name)) return all; v = scope[name]; }
      else { try { v = calc(ex, scope); } catch (e) { return `[${e.message}]`; } }
      const t = name && given && given.has(name) ? fmt(v, Math.max(d, 6)) : fmt(v, d);
      return t.includes("\\times") && !inMath(at) ? `\\(${t}\\)` : t;
    });
  }

  // ---------------------------------------------------------------- one version
  const RAND = Math.random;
  function pickValue(v, rnd) {
    if (v.list != null && String(v.list).trim()) {
      const vals = String(v.list).split(/[,\s]+/).filter(Boolean).map(Number);
      if (!vals.length || vals.some(x => !Number.isFinite(x))) throw new Error(`the list for ${v.name} has something that is not a number`);
      return vals[Math.floor(rnd() * vals.length)];
    }
    const from = Number(v.from), to = Number(v.to), step = Number(v.step) || 1;
    if (![from, to].every(Number.isFinite)) throw new Error(`give ${v.name} a "from" and "to" value`);
    if (to < from) throw new Error(`for ${v.name}, "to" is smaller than "from"`);
    const n = Math.floor((to - from) / step + 1e-9);
    return +(from + step * Math.floor(rnd() * (n + 1))).toFixed(10);
  }
  // ---------------------------------------------------------------- forms
  // A generator can ask the same concept in up to 4 ways ("forms"). Form 1 is the generator's own question, answer,
  // wrong options, unit, rounding and solution; spec.forms holds Forms 2-4. Numbers, worked values and the condition are shared.
  // A box a form leaves blank is taken from Form 1, except the wrong options of a form with its own answer
  // (they belong to that answer; when blank the options are made automatically).
  const blank = x => !String(x == null ? "" : x).trim();
  function formsOf(spec) {
    const f1 = { text: spec.text, answer: spec.answer, wrongs: spec.wrongs || [], unit: spec.unit || "", decimals: spec.decimals, solution: spec.solution || "" };
    const out = [f1];
    for (const x of (spec.forms || []).slice(0, 3)) {
      if (!x || [x.text, x.answer, x.solution, ...(x.wrongs || [])].every(blank)) continue;   // an empty form is no form
      const ownAnswer = !blank(x.answer), w = x.wrongs || [];
      out.push({ text: blank(x.text) ? f1.text : x.text, answer: ownAnswer ? x.answer : f1.answer,
        wrongs: [0, 1, 2].map(i => (!blank(w[i]) ? w[i] : ownAnswer ? "" : (f1.wrongs[i] || ""))),
        unit: blank(x.unit) ? f1.unit : /^(-|—|none)$/i.test(String(x.unit).trim()) ? "" : x.unit,
        decimals: x.decimals === "" || x.decimals == null || !Number.isFinite(+x.decimals) ? f1.decimals : +x.decimals,
        solution: blank(x.solution) ? f1.solution : x.solution });
    }
    return out;
  }
  // problems that can be found without making a version: names, formulas
  // the same limit the server applies when saving, so a check never says "ready" for something the save refuses
  const FORMULA_MAX = 10000;
  function check(spec) {
    const errs = [], names = new Set();
    const tooLong = (v, what) => { if (String(v == null ? "" : v).trim().length > FORMULA_MAX) errs.push(`${what} is too long (over ${FORMULA_MAX} characters)`); };
    (spec.vars || []).forEach(v => tooLong(v.list, `The list of ${v.name || "a number"}`));
    (spec.calcs || []).forEach(c => tooLong(c.formula, `The worked-out value ${c.name || ""}`.trim()));
    tooLong(spec.answer, "The answer formula"); tooLong(spec.condition, "The condition"); (spec.wrongs || []).forEach((w, i) => tooLong(w, `Wrong option ${i + 1}`));
    (spec.forms || []).forEach((f, i) => { tooLong(f && f.answer, `Form ${i + 2}'s answer formula`); ((f && f.wrongs) || []).forEach((w, k) => tooLong(w, `Form ${i + 2}'s wrong option ${k + 1}`)); });
    for (const v of spec.vars || []) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name || "")) errs.push(`"${v.name || ""}" can't be a name: use letters, digits and _ (e.g. u, theta, m1)`);
      else if (RESERVED.has(v.name)) errs.push(`"${v.name}" is a reserved word; choose another name`);
      else if (names.has(v.name)) errs.push(`${v.name} is defined twice`);
      names.add(v.name);
    }
    for (const c of spec.calcs || []) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(c.name || "")) errs.push(`"${c.name || ""}" can't be a name`);
      else if (RESERVED.has(c.name) || names.has(c.name)) errs.push(`${c.name} is used twice or is reserved`);
      names.add(c.name);
      try { parse(c.formula); } catch (e) { errs.push(`${c.name}: ${e.message}`); }
    }
    if ((spec.forms || []).length > 3) errs.push("a generator can have at most 4 forms");
    formsOf(spec).forEach((f, i) => {
      const at = i ? `Form ${i + 1}, ` : "";
      try { parse(f.answer); } catch (e) { errs.push(`${at}answer formula: ${e.message}`); }
      if (spec.qtype === "single") f.wrongs.filter(x => !blank(x)).forEach((w, k) => { try { parse(w); } catch (e) { errs.push(`${at}wrong option ${k + 1}: ${e.message}`); } });
      if (blank(f.text)) errs.push(i ? `Form ${i + 1}: the question text is empty` : "the question text is empty");
    });
    if (spec.condition && String(spec.condition).trim()) { try { parse(spec.condition); } catch (e) { errs.push(`condition: ${e.message}`); } }
    if (!(spec.vars || []).length) errs.push("add at least one number that changes (a variable)");
    return errs;
  }
  // one form with these numbers -> a question, or a reason it can't be made
  function renderForm(spec, f, scope0, rnd) {
    const d = Number.isFinite(+f.decimals) ? +f.decimals : 2, scope = Object.assign({}, scope0);
    let ans = calc(f.answer, scope);
    if (!Number.isFinite(ans)) return { err: "the answer comes out impossible (divide by zero or square root of a negative)" };
    const out = { qtype: spec.qtype };
    if (spec.qtype === "integer") {
      if (Math.abs(ans - Math.round(ans)) > 1e-6) return { err: `the answer (${fmt(ans, 4, false)}) is not a whole number for some values: change the ranges or add a condition` };
      ans = Math.round(ans); out.answer = String(ans);
    } else if (spec.qtype === "decimal") {
      const k = Math.pow(10, d), r = Math.round(ans * k) / k, tol = 1 / k;
      out.answer = Number.isInteger(r) && d === 0 ? String(r) : `${trim((r - tol).toFixed(d))}:${trim((r + tol).toFixed(d))}`;
      out.exact = trim(r.toFixed(d));
    } else {
      // single correct: the right value plus wrong values from the teacher's formulas (or made up if too few), all different once rounded
      const unit = f.unit ? " " + f.unit : "";
      const show = x => fmt(x, d);
      const right = show(ans), seen = new Set([right]), wrong = [];
      for (const w0 of f.wrongs.filter(x => !blank(x))) {
        let w; try { w = calc(w0, scope); } catch (e) { continue; }
        if (!Number.isFinite(w)) continue;
        const t = show(w); if (seen.has(t) || Math.abs(w - ans) <= Math.abs(ans) * 0.01) continue;
        seen.add(t); wrong.push(t);
        if (wrong.length === 3) break;
      }
      for (const k of [2, 0.5, 1.5, 4, 0.25, 3, 1 / 3, 0.75, 1.25]) {
        if (wrong.length >= 3) break;
        const t = show(ans * k); if (!seen.has(t) && ans !== 0) { seen.add(t); wrong.push(t); }
      }
      if (wrong.length < 3) return { err: "could not make 3 different wrong options" };
      const opts = [right, ...wrong.slice(0, 3)];
      for (let i = opts.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [opts[i], opts[j]] = [opts[j], opts[i]]; }
      const wrap = t => (/\\times/.test(t) ? `\\(${t}\\)` : t) + unit;
      out.options = opts.map(wrap); out.answer = "ABCD"[opts.indexOf(right)]; out.exact = wrap(right);
    }
    scope.ans = ans;
    const given = new Set(spec.vars.map(v => v.name));
    out.text = fill(f.text, scope, d, given);
    out.solution = fill(f.solution, scope, d, given);
    return { out };
  }
  // makes one version: first a valid set of numbers, then a form for it.
  // opt.avoid: value keys already used (that set is skipped for every form), or "key#f2" (only that form is skipped for it)
  // opt.formSeen: {form index: times met} - the form met least is tried first; opt.preferNot: a form index to try last
  // opt.form: only this form. Throws if no new version can be made.
  function make(spec, opt = {}) {
    const rnd = opt.random || RAND, avoid = opt.avoid || new Set(), seenF = opt.formSeen || {};
    const errs = check(spec); if (errs.length) throw new Error(errs[0]);
    const forms = formsOf(spec), only = opt.form != null && forms[opt.form] ? [opt.form] : null;
    let lastErr = "no version fits the condition";
    for (let tries = 0; tries < 400; tries++) {
      const scope = {}, vals = {};
      try {
        for (const v of spec.vars) { scope[v.name] = vals[v.name] = pickValue(v, rnd); }
        const key = JSON.stringify(vals);
        if (avoid.has(key)) { lastErr = "every set of numbers has been used already"; continue; }
        for (const c of spec.calcs || []) {
          const x = calc(c.formula, scope);
          if (!Number.isFinite(x)) { lastErr = `${c.name} comes out impossible (divide by zero or square root of a negative)`; throw 0; }
          scope[c.name] = x;
        }
        if (spec.condition && String(spec.condition).trim() && !(calc(spec.condition, scope) > 0)) { lastErr = "the condition is not met for these numbers"; continue; }
        // forms for this set: least met first, a random order among equals; one that fails for these numbers is skipped
        const order = (only || forms.map((_, i) => i)).filter(i => !avoid.has(`${key}#f${i}`))
          .map((i, _, all) => ({ i, w: (Number(seenF[i]) || 0) + (opt.preferNot === i && forms.length > 1 ? 0.5 : 0), r: all.length > 1 ? rnd() : 0 }))
          .sort((x, y) => x.w - y.w || x.r - y.r);
        if (!order.length) { lastErr = "every set of numbers has been used already"; continue; }
        for (const { i } of order) {
          const r = renderForm(spec, forms[i], scope, rnd);
          if (r.out) return Object.assign(r.out, { vals, key, form: i });
          lastErr = forms.length > 1 ? `Form ${i + 1}: ${r.err}` : r.err;
        }
      } catch (e) { if (e !== 0) lastErr = e.message || String(e); }
    }
    throw new Error(lastErr);
  }
  // how many different sets of numbers the ranges allow (capped)
  function sets(spec) {
    let n = 1;
    for (const v of spec.vars || []) {
      const c = v.list != null && String(v.list).trim() ? String(v.list).split(/[,\s]+/).filter(Boolean).length
        : Math.max(1, Math.floor((Number(v.to) - Number(v.from)) / (Number(v.step) || 1) + 1e-9) + 1);
      n *= Number.isFinite(c) ? c : 1; if (n > 1e6) return 1e6;
    }
    return n;
  }
  // forms that can make at least one question (checked once per generator)
  const usableCache = new Map();
  function usableForms(spec) {
    const k = key(spec);
    if (usableCache.has(k)) return usableCache.get(k);
    const forms = formsOf(spec), ok = [];
    forms.forEach((_, i) => { try { make(spec, { form: i }); ok.push(i); } catch (e) { /* not usable */ } });
    if (usableCache.size > 2000) usableCache.clear();
    usableCache.set(k, ok);
    return ok;
  }
  // versions possible: number sets x usable forms (capped); varietyInfo gives the parts
  function varietyInfo(spec) {
    const n = sets(spec), all = formsOf(spec).length, forms = all > 1 ? usableForms(spec).length : 1;
    return { sets: n, forms, allForms: all, total: Math.min(1e6, n * Math.max(1, forms)) };
  }
  function variety(spec) { return varietyInfo(spec).total; }
  // fingerprint of what a generator makes: same question, numbers, working and answer = the same generator
  // (the name, chapter, level, picture and solution wording are ignored; spaces and capitals too)
  function key(spec) {
    const z = x => String(x == null ? "" : x).toLowerCase().replace(/\s+/g, "");
    // a list ignores from/to/step; a range's step defaults to 1 (so a Word file and the saved generator match)
    const num = x => (x === "" || x == null || !Number.isFinite(Number(x)) ? "" : String(Number(x)));
    const vars = (spec.vars || []).map(v => !blank(v.list) ? [z(v.name), "list", String(v.list).split(/[,\s]+/).filter(Boolean).map(num).join(",")].join(":")
      : [z(v.name), num(v.from), num(v.to), num(v.step) || "1"].join(":")).sort().join("|");
    const calcs = (spec.calcs || []).map(c => z(c.name) + "=" + z(c.formula)).join("|");
    const wrongs = (spec.wrongs || []).map(z).filter(Boolean).sort().join("|");
    const base = [z(spec.qtype), z(spec.text), vars, calcs, z(spec.answer), wrongs, z(spec.unit), z(spec.condition)].join("#");
    const extra = formsOf(spec).slice(1).map(f => [z(f.text), z(f.answer), f.wrongs.map(z).filter(Boolean).sort().join("|"), z(f.unit), f.decimals].join("~"));
    return extra.length ? base + "#forms:" + extra.join("^") : base;   // a one-form generator keeps its old fingerprint
  }
  return { calc, parse, fmt, fill, make, check, variety, varietyInfo, formsOf, key, FUNCS: Object.keys(FUNCS) };
});
