// Reads a Word (.docx) file of questions into plain lines of text for the bulk-upload reader.
// - Word equations (the built-in equation editor, OMML) become LaTeX between \( \) or \[ \]
// - list numbering that Word adds by itself (1., 2., (a), (b) ...) is written out as text
// - pictures become [[img:N]] markers; their files are returned alongside
// - subscript / superscript in normal text (H2O, x2) becomes small LaTeX pieces
// Old-style equations (Equation 3.0 / MathType objects) are pictures inside Word; they come out as
// pictures too, and EMF/WMF pictures are reported because browsers cannot show them.
(function () {
  "use strict";
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const M = "http://schemas.openxmlformats.org/officeDocument/2006/math";
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const kids = (el, ns, name) => [...el.childNodes].filter(n => n.nodeType === 1 && (!ns || n.namespaceURI === ns) && (!name || n.localName === name));
  const kid = (el, ns, name) => kids(el, ns, name)[0] || null;
  const attr = (el, name) => (el ? el.getAttributeNS(W, name) || el.getAttributeNS(M, name) || el.getAttribute("w:" + name) || el.getAttribute("m:" + name) || "" : "");
  const prop = (el, pr, name) => { const p = el && kid(el, M, pr); const v = p && kid(p, M, name); return v ? attr(v, "val") || "on" : null; };

  // ---------------------------------------------------------------- OMML -> LaTeX
  const ESC = { "{": "\\{", "}": "\\}", "%": "\\%", "#": "\\#", "&": "\\&", "$": "\\$", "_": "\\_", "^": "\\^{}", "\\": "\\backslash " };
  const SYM = { "−": "-", "∙": "\\cdot ", "⋅": "\\cdot ", "·": "\\cdot ", "→": "\\rightarrow ", "⇒": "\\Rightarrow ", "←": "\\leftarrow ", "↔": "\\leftrightarrow ", "⇌": "\\rightleftharpoons ",
    "∞": "\\infty ", "∝": "\\propto ", "∂": "\\partial ", "∇": "\\nabla ", "°": "^{\\circ}", "′": "'", "″": "''", "…": "\\ldots ", "⋯": "\\cdots ", "∴": "\\therefore ", "∵": "\\because ",
    "≠": "\\neq ", "≤": "\\le ", "≥": "\\ge ", "≈": "\\approx ", "≅": "\\cong ", "≡": "\\equiv ", "∼": "\\sim ", "±": "\\pm ", "∓": "\\mp ", "×": "\\times ", "÷": "\\div ", "∈": "\\in ", "∉": "\\notin ",
    "⊂": "\\subset ", "⊆": "\\subseteq ", "∪": "\\cup ", "∩": "\\cap ", "∅": "\\emptyset ", "∀": "\\forall ", "∃": "\\exists ", "ℏ": "\\hbar ", "Å": "\\text{Å}", "∠": "\\angle ", "⊥": "\\perp ", "∥": "\\parallel ",
    "\u2061": "", "\u200b": "", "\u2062": "", "\u2063": "" };
  const FUNCS = ["sin", "cos", "tan", "cot", "sec", "csc", "cosec", "log", "ln", "exp", "lim", "max", "min", "sinh", "cosh", "tanh", "arcsin", "arccos", "arctan", "det", "deg"];
  const NARY = { "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint", "⋃": "\\bigcup", "⋂": "\\bigcap" };
  const ACC = { "\u0307": "\\dot", "\u0308": "\\ddot", "\u0302": "\\hat", "\u0303": "\\tilde", "\u20d7": "\\vec", "\u0304": "\\bar", "\u0305": "\\overline", "\u20d1": "\\vec", "\u2192": "\\vec", "\u02d9": "\\dot", "^": "\\hat", "~": "\\tilde" };
  const DELIM = { "(": "(", ")": ")", "[": "[", "]": "]", "{": "\\{", "}": "\\}", "|": "|", "‖": "\\|", "⟨": "\\langle", "⟩": "\\rangle", "〈": "\\langle", "〉": "\\rangle", "⌊": "\\lfloor", "⌋": "\\rfloor", "⌈": "\\lceil", "⌉": "\\rceil", "": "." };
  const texChars = s => [...s].map(c => ESC[c] || SYM[c] || c).join("");
  const grp = s => `{${s}}`;
  function m(el) {
    if (!el) return "";
    if (el.nodeType === 3) return "";
    const name = el.localName;
    const sub = (n) => m(kid(el, M, n));
    switch (name) {
      case "r": {
        let t = kids(el, M, "t").map(x => x.textContent).join("");
        if (!t) t = kids(el, W, "t").map(x => x.textContent).join("");
        const plain = el.getElementsByTagNameNS(M, "nor").length;
        if (plain && /[A-Za-z]{2,}/.test(t)) return `\\text{${t.replace(/[{}\\]/g, "")}}`;
        return texChars(t);
      }
      case "f": { const type = prop(el, "fPr", "type"); const n = sub("num"), d = sub("den");
        return type === "lin" ? `${n}/${d}` : type === "noBar" ? `\\genfrac{}{}{0pt}{}{${n}}{${d}}` : `\\frac{${n}}{${d}}`; }
      case "sSup": return `${grp(sub("e"))}^{${sub("sup")}}`;
      case "sSub": return `${grp(sub("e"))}_{${sub("sub")}}`;
      case "sSubSup": return `${grp(sub("e"))}_{${sub("sub")}}^{${sub("sup")}}`;
      case "sPre": return `{}_{${sub("sub")}}^{${sub("sup")}}${grp(sub("e"))}`;
      case "rad": { const deg = sub("deg"); const hide = prop(el, "radPr", "degHide"); return hide && hide !== "0" && hide !== "off" || !deg ? `\\sqrt{${sub("e")}}` : `\\sqrt[${deg}]{${sub("e")}}`; }
      case "d": {
        const beg = prop(el, "dPr", "begChr"), end = prop(el, "dPr", "endChr"), sep = prop(el, "dPr", "sepChr");
        const b = beg === null ? "(" : beg === "on" ? "" : beg, e = end === null ? ")" : end === "on" ? "" : end, sp = sep === null || sep === "on" ? "|" : sep;
        const inner = kids(el, M, "e").map(m).join(sp === "|" ? "\\mid " : texChars(sp));
        return `\\left${DELIM[b] ?? texChars(b)}${inner}\\right${DELIM[e] ?? texChars(e)}`;
      }
      case "nary": {
        const chr = prop(el, "naryPr", "chr"), op = NARY[chr === null || chr === "on" ? "∫" : chr] || texChars(chr);
        const lo = prop(el, "naryPr", "subHide"), hi = prop(el, "naryPr", "supHide");
        const s1 = lo && lo !== "0" && lo !== "off" ? "" : sub("sub"), s2 = hi && hi !== "0" && hi !== "off" ? "" : sub("sup");
        return `${op}${s1 ? `_{${s1}}` : ""}${s2 ? `^{${s2}}` : ""}${grp(sub("e"))}`;
      }
      case "func": {
        const fn = sub("fName").trim(), plainName = fn.replace(/\\text\{|\}/g, "");
        const head = FUNCS.includes(plainName) ? `\\${plainName === "cosec" ? "operatorname{cosec}" : plainName} ` : /^\\?lim/.test(plainName) ? fn : FUNCS.some(f => plainName.startsWith(f)) ? fn : `\\operatorname{${plainName}}`;
        return `${head}${grp(sub("e"))}`;
      }
      case "limLow": { const base = sub("e").trim(); return /^(lim|\\lim|max|min)$/.test(base) ? `\\${base.replace("\\", "")}_{${sub("lim")}}` : `\\underset{${sub("lim")}}{${base}}`; }
      case "limUpp": return `\\overset{${sub("lim")}}{${sub("e")}}`;
      case "acc": { const chr = prop(el, "accPr", "chr"); const cmd = ACC[chr === null || chr === "on" ? "\u0302" : chr] || "\\hat"; return `${cmd}{${sub("e")}}`; }
      case "bar": { const pos = prop(el, "barPr", "pos"); return pos === "top" ? `\\overline{${sub("e")}}` : `\\underline{${sub("e")}}`; }
      case "groupChr": { const pos = prop(el, "groupChrPr", "pos"), chr = prop(el, "groupChrPr", "chr");
        if (chr === "→" || chr === "⟶") return `\\xrightarrow{${sub("e")}}`;
        return pos === "top" ? `\\overbrace{${sub("e")}}` : `\\underbrace{${sub("e")}}`; }
      case "borderBox": return `\\boxed{${sub("e")}}`;
      case "box": case "phant": return sub("e");
      case "m": return `\\begin{matrix}${kids(el, M, "mr").map(r => kids(r, M, "e").map(m).join(" & ")).join(" \\\\ ")}\\end{matrix}`;
      case "eqArr": return `\\begin{aligned}${kids(el, M, "e").map(m).join(" \\\\ ")}\\end{aligned}`;
      default:
        if (/Pr$/.test(name) || name === "ctrlPr") return "";
        return [...el.childNodes].filter(n => n.nodeType === 1).map(m).join("");
    }
  }
  const tidy = s => s.replace(/\s+/g, " ").replace(/\{\s*\}/g, "{}").trim();

  // ---------------------------------------------------------------- numbering that Word draws by itself
  const roman = n => { const v = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]]; let o = ""; for (const [k, r] of v) while (n >= k) { o += r; n -= k; } return o; };
  const letter = n => { let s = ""; while (n > 0) { n--; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };
  const FMT = { decimal: String, upperLetter: n => letter(n).toUpperCase(), lowerLetter: letter, upperRoman: n => roman(n).toUpperCase(), lowerRoman: roman, decimalZero: n => String(n).padStart(2, "0") };
  function numbering(xml) {
    const out = { nums: {}, abs: {} };
    if (!xml) return out;
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    for (const a of doc.getElementsByTagNameNS(W, "abstractNum")) {
      const lv = {};
      for (const l of kids(a, W, "lvl")) lv[attr(l, "ilvl")] = { fmt: attr(kid(l, W, "numFmt"), "val") || "decimal", text: attr(kid(l, W, "lvlText"), "val"), start: Number(attr(kid(l, W, "start"), "val") || 1) };
      out.abs[attr(a, "abstractNumId")] = lv;
    }
    for (const n of doc.getElementsByTagNameNS(W, "num")) out.nums[attr(n, "numId")] = attr(kid(n, W, "abstractNumId"), "val");
    return out;
  }

  // ---------------------------------------------------------------- the document
  async function read(buf, opts) {
    const zip = await window.JSZip.loadAsync(buf);
    const docXml = await zip.file("word/document.xml").async("string");
    const relsFile = zip.file("word/_rels/document.xml.rels");
    const rels = {};
    if (relsFile) {
      const rd = new DOMParser().parseFromString(await relsFile.async("string"), "application/xml");
      for (const r of rd.getElementsByTagName("Relationship")) rels[r.getAttribute("Id")] = r.getAttribute("Target");
    }
    // numbering may also come from a paragraph style ("List Number")
    const styleNum = {}, styleName = {};
    const stFile = zip.file("word/styles.xml");
    if (stFile) {
      const sd = new DOMParser().parseFromString(await stFile.async("string"), "application/xml"), raw = {};
      for (const st of sd.getElementsByTagNameNS(W, "style")) {
        const ppr = kid(st, W, "pPr"), np = ppr && kid(ppr, W, "numPr");
        raw[attr(st, "styleId")] = { np, based: attr(kid(st, W, "basedOn"), "val") };
        styleName[attr(st, "styleId")] = attr(kid(st, W, "name"), "val");
      }
      const find = (id, d = 0) => { const x = raw[id]; return !x || d > 10 ? null : x.np || find(x.based, d + 1); };
      for (const id of Object.keys(raw)) { const np = find(id); if (np) styleNum[id] = np; }
    }
    const numFile = zip.file("word/numbering.xml");
    const nb = numbering(numFile ? await numFile.async("string") : "");
    const counters = {};
    const doc = new DOMParser().parseFromString(docXml, "application/xml");
    const body = doc.getElementsByTagNameNS(W, "body")[0];
    const images = [], imgIndex = {}, lines = [];
    let equations = 0, oldEquations = 0;
    const picture = (rid, px) => {
      if (!rid || !rels[rid]) return "";
      if (px) return ` [[img:${picture(rid).match(/\d+/)[0]}:${px}]] `;
      if (imgIndex[rid] == null) { imgIndex[rid] = images.length; images.push({ path: "word/" + rels[rid].replace(/^\.?\//, "").replace(/^word\//, ""), name: rels[rid].split("/").pop() }); }
      return ` [[img:${imgIndex[rid]}]] `;
    };
    function runText(r) {
      let out = "";
      const va = attr(kid(kid(r, W, "rPr") || r, W, "vertAlign"), "val");
      for (const c of kids(r)) {
        const n = c.localName;
        if (n === "t") out += c.textContent;
        else if (n === "tab") out += " ";
        else if (n === "br" || n === "cr") out += "\n";
        else if (n === "sym") { const ch = String.fromCharCode(parseInt(attr(c, "char"), 16) & 0xff); const map = { a: "α", b: "β", g: "γ", d: "δ", D: "Δ", q: "θ", l: "λ", m: "μ", p: "π", w: "ω", W: "Ω", s: "σ", r: "ρ", f: "φ", "®": "→", "¹": "≠", "£": "≤", "³": "≥", "»": "≈", "´": "×", "±": "±", "°": "°" }; out += map[ch] || ""; }
        else if (n === "drawing") { const blip = c.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/main", "blip")[0]; if (blip) { const ext = c.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing", "extent")[0]; const px = ext ? Math.round(Number(ext.getAttribute("cx")) / 9525) : 0; out += picture(blip.getAttributeNS(R, "embed"), Math.min(600, px)); } }
        else if (n === "pict" || n === "object") {
          const im = c.getElementsByTagNameNS("urn:schemas-microsoft-com:vml", "imagedata")[0];
          if (n === "object") oldEquations++;
          if (im) out += picture(im.getAttributeNS(R, "id") || im.getAttribute("r:id"));
        }
      }
      if (out.trim() && (va === "subscript" || va === "superscript")) return `\\(${va === "subscript" ? "_" : "^"}{${texChars(out.trim())}}\\)`;
      return out;
    }
    function paraText(p) {
      let out = "";
      const walk = el => {
        for (const c of kids(el)) {
          if (c.namespaceURI === M && c.localName === "oMathPara") { equations++; out += "\n\\[" + kids(c, M, "oMath").map(x => tidy(m(x))).join(" \\\\ ") + "\\]\n"; }
          else if (c.namespaceURI === M && c.localName === "oMath") { equations++; out += "\\(" + tidy(m(c)) + "\\)"; }
          else if (c.localName === "r" && c.namespaceURI === W) out += runText(c);
          else if (["hyperlink", "ins", "smartTag", "sdt", "sdtContent", "fldSimple", "customXml"].includes(c.localName)) walk(c);
        }
      };
      walk(p);
      // numbering drawn by Word: 1. 2. 3. / (a) (b) ...
      const ppr = kid(p, W, "pPr"), np = (ppr && kid(ppr, W, "numPr")) || (ppr && styleNum[attr(kid(ppr, W, "pStyle"), "val")]);
      if (np) {
        const id = attr(kid(np, W, "numId"), "val"), lvl = (kid(np, W, "ilvl") && attr(kid(np, W, "ilvl"), "val")) || "0";
        const def = nb.abs[nb.nums[id]], L = def && def[lvl];
        if (L && L.fmt !== "bullet" && L.fmt !== "none") {
          const c = counters[id] = counters[id] || {};
          c[lvl] = (c[lvl] == null ? L.start - 1 : c[lvl]) + 1;
          for (const k of Object.keys(c)) if (Number(k) > Number(lvl)) delete c[k];
          const label = L.text.replace(/%(\d)/g, (_, d) => { const lv = String(Number(d) - 1), v = c[lv] ?? (def[lv] ? def[lv].start : 1); return (FMT[(def[lv] || L).fmt] || String)(v); });
          // top-level 1. 2. 3. numbering marks a new question
          out = (lvl === "0" && L.fmt === "decimal" ? `Q${c[lvl]}.` : label) + " " + out;
        }
      }
      return out;
    }
    // the portal's Word template: one two-column table per question (Question | ..., Option A | ..., Answer | ...)
    const LABEL = { question: "text", questiontext: "text", optiona: "a", optionb: "b", optionc: "c", optiond: "d", a: "a", b: "b", c: "c", d: "d",
      answer: "answer", correctanswer: "answer", key: "answer", solution: "solution", explanation: "solution", subject: "subject", chapter: "chapter", topic: "topic",
      subtopic: "topic", level: "difficulty", difficulty: "difficulty", type: "type", questiontype: "type", exam: "exam", neet: "neet", neettag: "neet" };
    // a box's text; a table inside the box (List-I | List-II of a match-the-column question) becomes "| a | b |" rows
    const cellText = tc => kids(tc).map(c => c.namespaceURI !== W ? "" : c.localName === "p" ? paraText(c)
      : c.localName === "tbl" ? "\n" + kids(c, W, "tr").map(tr => "| " + kids(tr, W, "tc").map(x => cellText(x).replace(/\s*\n\s*/g, " ")).join(" | ") + " |").join("\n") + "\n"
      : c.localName === "sdt" ? cellText(kid(c, W, "sdtContent") || c) : "").join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const questions = [], pairTables = []; let lastPara = "", templateTables = 0;
    function templateTable(tbl) {
      const rows = kids(tbl, W, "tr").map(tr => kids(tr, W, "tc"));
      if (rows.length < 3 || rows.some(r => r.length !== 2)) return null;
      const keys = rows.map(r => LABEL[cellText(r[0]).toLowerCase().replace(/[^a-z]/g, "")]);
      if (!keys.includes("text") || !keys.includes("answer")) return null;
      const q = { options: [] };
      rows.forEach((r, i) => { const k = keys[i]; if (!k) return; const v = cellText(r[1]);
        if ("abcd".includes(k) && k.length === 1) q.options["abcd".indexOf(k)] = v; else q[k] = v; });
      return q;
    }
    function block(el) {
      for (const c of kids(el)) {
        if (c.localName === "p" && c.namespaceURI === W) { const t = paraText(c); lines.push(t); if (t.trim()) lastPara = t.trim(); }
        else if (c.localName === "tbl" && templateTable(c)) {
          templateTables++;
          const q = templateTable(c);
          // the template's filled examples are not uploaded; empty tables are skipped
          if (!/^EXAMPLE\b/i.test(lastPara) && (q.text || "").trim()) { q.no = String(questions.length + 1); questions.push(q); }
          lastPara = "";
        } else if (c.localName === "tbl" && kids(c, W, "tr").filter(tr => kids(tr, W, "tc").length === 2).length >= 5 && kids(c, W, "tr").every(tr => [1, 2].includes(kids(tr, W, "tc").length))) {
          // any other two-column table (e.g. question generators): label | value rows; a one-cell row is a heading such as "Form 2"
          pairTables.push({ example: /^EXAMPLE\b/i.test(lastPara), title: lastPara, rows: kids(c, W, "tr").map(tr => kids(tr, W, "tc").map(cellText)) });
          lastPara = "";
        } else if (c.localName === "tbl") {
          // tables of options (A)(B)/(C)(D): each cell becomes its own line(s)
          for (const tr of kids(c, W, "tr")) for (const tc of kids(tr, W, "tc")) block(tc);
        } else if (["sdt", "sdtContent", "customXml"].includes(c.localName)) block(c);
      }
    }
    block(body);
    // read as a document (theory notes): each paragraph with its kind (heading, bullet or plain) and each table as rows of cells
    let outline = null;
    if (opts && opts.outline) {
      for (const k of Object.keys(counters)) delete counters[k];
      const eq0 = equations;
      outline = [];
      const walk = el => {
        for (const c of kids(el)) {
          if (c.localName === "p" && c.namespaceURI === W) {
            const ppr = kid(c, W, "pPr"), sid = attr(ppr && kid(ppr, W, "pStyle"), "val"), nm = String(styleName[sid] || sid).toLowerCase();
            const ol = attr(ppr && kid(ppr, W, "outlineLvl"), "val");
            const np = (ppr && kid(ppr, W, "numPr")) || styleNum[sid];
            let bullet = false;
            if (np) { const L = (nb.abs[nb.nums[attr(kid(np, W, "numId"), "val")]] || {})[(kid(np, W, "ilvl") && attr(kid(np, W, "ilvl"), "val")) || "0"]; bullet = !!L && L.fmt === "bullet"; }
            const text = paraText(c);
            const kind = /^(title|heading ?1)$/.test(nm) || ol === "0" ? "h1" : /^(subtitle|heading ?[2-9])$/.test(nm) || /^[1-8]$/.test(ol) ? "h2" : bullet || /^list bullet/.test(nm) ? "li" : "p";
            outline.push({ kind, text });
          } else if (c.localName === "tbl" && c.namespaceURI === W) outline.push({ kind: "table", rows: kids(c, W, "tr").map(tr => kids(tr, W, "tc").map(cellText)) });
          else if (["sdt", "sdtContent", "customXml"].includes(c.localName)) walk(c);
        }
      };
      walk(body);
      equations = eq0;
    }
    for (const im of images) {
      const f = zip.file(im.path);
      im.ext = im.name.split(".").pop().toLowerCase();
      im.blob = f ? new Blob([await f.async("uint8array")], { type: { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" }[im.ext] || "application/octet-stream" }) : null;
      im.ok = !!im.blob && ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(im.ext);
    }
    return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n"), images, equations, oldEquations, questions, templateTables, pairTables, outline };
  }
  window.DocxQ = { read, ommlToTex: el => tidy(m(el)) };
})();

// ====================================================================== writing .docx
// Builds a Word file from questions. Maths (LaTeX) becomes real Word equations (editable in Word):
// LaTeX -> MathML (KaTeX) -> Word's equation format (OMML). Pictures are embedded as PNG.
(function () {
  "use strict";
  const X = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const NARY_OPS = new Set(["∑", "∏", "∫", "∬", "∭", "∮", "⋃", "⋂", "∐"]);
  const el = n => n && n.nodeType === 1;
  const kidsOf = n => [...n.childNodes].filter(el);
  const txt = n => (n.textContent || "").replace(/⁡|⁢|⁣/g, "");
  const run = (t, sty) => t ? `<m:r>${sty === "p" ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : sty === "nor" ? "<m:rPr><m:nor/></m:rPr>" : ""}<m:t xml:space="preserve">${X(t)}</m:t></m:r>` : "";
  const isOp = n => el(n) && n.localName === "mo" && NARY_OPS.has(txt(n).trim());
  function row(list) {
    let out = "";
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      const base = el(n) && ["msub", "msup", "msubsup", "munder", "mover", "munderover"].includes(n.localName) ? kidsOf(n)[0] : null;
      if (isOp(n) || (base && isOp(base))) {
        // a sum or integral takes the next item as what it applies to
        const parts = isOp(n) ? [n] : kidsOf(n);
        const ch = txt(parts[0]).trim(), lname = isOp(n) ? "" : n.localName;
        let lo = "", hi = "";
        if (lname === "msub" || lname === "munder") lo = mm(parts[1]);
        else if (lname === "msup" || lname === "mover") hi = mm(parts[1]);
        else if (lname === "msubsup" || lname === "munderover") { lo = mm(parts[1]); hi = mm(parts[2]); }
        const next = list[i + 1]; if (next) i++;
        out += `<m:nary><m:naryPr><m:chr m:val="${X(ch)}"/>${lo ? "" : '<m:subHide m:val="1"/>'}${hi ? "" : '<m:supHide m:val="1"/>'}</m:naryPr><m:sub>${lo}</m:sub><m:sup>${hi}</m:sup><m:e>${next ? mm(next) : ""}</m:e></m:nary>`;
        continue;
      }
      out += mm(n);
    }
    return out;
  }
  function mm(n) {
    if (!n) return "";
    if (n.nodeType === 3) return run(n.nodeValue.trim());
    if (!el(n)) return "";
    const k = kidsOf(n), name = n.localName;
    switch (name) {
      case "math": case "mrow": case "mstyle": case "mpadded": case "mtd": case "merror": return row(k);
      case "semantics": return k.length ? mm(k[0]) : "";
      case "annotation": case "annotation-xml": case "mphantom": return "";
      case "mi": { const t = txt(n); return run(t, t.length > 1 || n.getAttribute("mathvariant") === "normal" ? "p" : ""); }
      case "mn": return run(txt(n), "p");
      case "mo": return run(txt(n), "p");
      case "mtext": case "ms": return run(txt(n), "nor");
      case "mspace": return run(" ");
      case "mfrac": { const bar = /^0(px|em|pt)?$/.test(n.getAttribute("linethickness") || "");
        return `<m:f>${bar ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ""}<m:num>${mm(k[0])}</m:num><m:den>${mm(k[1])}</m:den></m:f>`; }
      // an empty base ({}^\circ) gets an invisible character, so Word shows no empty box
      case "msup": return `<m:sSup><m:e>${base(k[0])}</m:e><m:sup>${mm(k[1])}</m:sup></m:sSup>`;
      case "msub": return `<m:sSub><m:e>${base(k[0])}</m:e><m:sub>${mm(k[1])}</m:sub></m:sSub>`;
      case "msubsup": return `<m:sSubSup><m:e>${base(k[0])}</m:e><m:sub>${mm(k[1])}</m:sub><m:sup>${mm(k[2])}</m:sup></m:sSubSup>`;
      case "msqrt": return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${row(k)}</m:e></m:rad>`;
      case "mroot": return `<m:rad><m:deg>${mm(k[1])}</m:deg><m:e>${mm(k[0])}</m:e></m:rad>`;
      case "mover": {
        const o = txt(k[1]).trim();
        if (/^[‾¯_―─]$/.test(o)) return `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${mm(k[0])}</m:e></m:bar>`;
        if (n.getAttribute("accent") === "true" || /^[→⃗^ˆ~˜˙¨.→]$/.test(o)) {
          const chr = { "→": "⃗", "⃗": "⃗", "^": "̂", "ˆ": "̂", "~": "̃", "˜": "̃", "˙": "̇", ".": "̇", "¨": "̈" }[o] || o;
          return `<m:acc><m:accPr><m:chr m:val="${X(chr)}"/></m:accPr><m:e>${mm(k[0])}</m:e></m:acc>`;
        }
        if (o === "⏞") return `<m:groupChr><m:groupChrPr><m:chr m:val="⏞"/><m:pos m:val="top"/></m:groupChrPr><m:e>${mm(k[0])}</m:e></m:groupChr>`;
        return `<m:limUpp><m:e>${mm(k[0])}</m:e><m:lim>${mm(k[1])}</m:lim></m:limUpp>`;
      }
      case "munder": {
        const u = txt(k[1]).trim();
        if (/^[‾¯_―─]$/.test(u)) return `<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e>${mm(k[0])}</m:e></m:bar>`;
        if (u === "⏟") return `<m:groupChr><m:e>${mm(k[0])}</m:e></m:groupChr>`;
        return `<m:limLow><m:e>${mm(k[0])}</m:e><m:lim>${mm(k[1])}</m:lim></m:limLow>`;
      }
      case "munderover": return `<m:limUpp><m:e><m:limLow><m:e>${mm(k[0])}</m:e><m:lim>${mm(k[1])}</m:lim></m:limLow></m:e><m:lim>${mm(k[2])}</m:lim></m:limUpp>`;
      case "mtable": return `<m:m>${k.filter(r => r.localName === "mtr" || r.localName === "mlabeledtr").map(r => `<m:mr>${kidsOf(r).map(c => `<m:e>${mm(c)}</m:e>`).join("")}</m:mr>`).join("")}</m:m>`;
      case "menclose": return `<m:borderBox><m:e>${row(k)}</m:e></m:borderBox>`;
      default: return row(k);
    }
  }
  function base(n) { const x = mm(n); return x.includes("<m:t") ? x : run("\u200b"); }
  function texToOmml(tex, display) {
    let html;
    try { html = window.katex.renderToString(tex, { output: "mathml", throwOnError: false, displayMode: !!display }); } catch (e) { return null; }
    const doc = new DOMParser().parseFromString(html, "text/html"), math = doc.querySelector("math");
    if (!math) return null;
    return `<m:oMath>${mm(math)}</m:oMath>`;
  }

  // ---------------------------------------------------------------- text runs and paragraphs
  const MATH = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  const rText = (t, f = {}) => t ? `<w:r>${rPr(f)}<w:t xml:space="preserve">${X(t)}</w:t></w:r>` : "";
  function rPr(f) {
    const p = [];
    if (f.b) p.push("<w:b/>"); if (f.i) p.push("<w:i/>"); if (f.u) p.push('<w:u w:val="single"/>');
    if (f.va) p.push(`<w:vertAlign w:val="${f.va}"/>`); if (f.sz) p.push(`<w:sz w:val="${f.sz}"/>`); if (f.color) p.push(`<w:color w:val="${f.color}"/>`);
    return p.length ? `<w:rPr>${p.join("")}</w:rPr>` : "";
  }
  // a run of text that may hold maths; returns { inline: xml, blocks: [display maths as own paragraphs] }
  function mixed(text, f) {
    let out = "", last = 0, m; MATH.lastIndex = 0;
    const s = String(text || "");
    while ((m = MATH.exec(s))) {
      out += rText(s.slice(last, m.index), f);
      const display = m[2] != null || m[3] != null, tex = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
      const om = texToOmml(tex, display);
      out += om ? (display ? `</w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr><m:oMathPara>${om}</m:oMathPara></w:p><w:p>` : om) : rText(m[0], f);
      last = m.index + m[0].length;
    }
    return out + rText(s.slice(last), f);
  }

  function writer() {
    const body = [], media = [];
    let rid = 10;
    const P = (inner, ppr = "") => body.push(`<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${inner}</w:p>`.replace(/<w:p>(<w:pPr>[^]*?<\/w:pPr>)?<\/w:p>/g, m => m));
    async function picture(src, widthPx) {
      try {
        const img = new Image(); img.crossOrigin = "anonymous"; img.src = src; await img.decode();
        let w = widthPx || img.naturalWidth, hgt = Math.round(img.naturalHeight * w / img.naturalWidth);
        if (w > 600) { hgt = Math.round(hgt * 600 / w); w = 600; }
        const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0);
        const blob = await new Promise(r => c.toBlob(r, "image/png"));
        const id = "rId" + (++rid), name = `image${media.length + 1}.png`;
        media.push({ id, name, blob });
        const cx = w * 9525, cy = hgt * 9525, n = media.length;
        return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}"/>` +
          `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
          `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
          `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
          `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
      } catch (e) { return rText("[picture could not be added]", { i: true, color: "999999" }); }
    }
    // HTML question content (imported banks) -> paragraphs
    async function htmlBlocks(html, prefix) {
      const doc = new DOMParser().parseFromString(`<div>${html || ""}</div>`, "text/html"), root = doc.body.firstChild;
      const out = []; let cur = "";
      let first = prefix ? rText(prefix, { b: true }) : "";
      // a paragraph is written only when it holds something (text, maths, a picture); the question number joins the first one
      const solid = x => /<m:oMath|<w:drawing|<w:br\/>/.test(x) || /<w:t[^>]*>[^<]*[^\s<]/.test(x);
      const flush = () => { if (solid(cur)) { out.push(`<w:p>${first}${cur}</w:p>`); first = ""; } cur = ""; };
      async function inline(n, f) {
        for (const c of [...n.childNodes]) {
          if (c.nodeType === 3) { cur += mixed(c.nodeValue.replace(/\s+/g, " "), f); continue; }
          if (!el(c)) continue;
          const t = c.tagName;
          if (t === "SPAN" && c.classList.contains("math")) {
            const s = c.textContent.trim(), disp = c.classList.contains("display") || /^\\\[/.test(s);
            if (disp) { if (first && !solid(cur)) { out.push(`<w:p>${first}</w:p>`); first = ""; } flush(); const om = texToOmml(s.replace(/^\\\[|\\\]$/g, "").replace(/^\\\(|\\\)$/g, ""), true); out.push(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${om ? `<m:oMathPara>${om}</m:oMathPara>` : rText(s)}</w:p>`); }
            else cur += mixed(s, f);
            continue;
          }
          if (t === "BR") { cur += "<w:r><w:br/></w:r>"; continue; }
          if (t === "IMG") { const w = /width:(\d+)px/.exec(c.getAttribute("style") || ""); cur += await picture(c.getAttribute("src"), w ? +w[1] : 0); continue; }
          if (t === "TABLE") { flush(); out.push(await table(c)); continue; }
          if (["P", "DIV", "LI", "TR", "UL", "OL", "THEAD", "TBODY"].includes(t)) { flush(); await inline(c, f); flush(); continue; }
          const g = Object.assign({}, f);
          if (t === "B" || t === "STRONG") g.b = true; if (t === "I" || t === "EM") g.i = true; if (t === "U") g.u = true;
          if (t === "SUP") g.va = "superscript"; if (t === "SUB") g.va = "subscript";
          await inline(c, g);
        }
      }
      async function table(tb) {
        const rows = [...tb.querySelectorAll("tr")];
        let xml = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' + ["top", "left", "bottom", "right", "insideH", "insideV"].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join("") + "</w:tblBorders></w:tblPr>";
        for (const r of rows) {
          xml += "<w:tr>";
          for (const cell of r.querySelectorAll("td,th")) {
            const inner = await htmlBlocks(cell.innerHTML);
            xml += `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${inner.join("") || "<w:p/>"}</w:tc>`;
          }
          xml += "</w:tr>";
        }
        return xml + "</w:tbl><w:p/>";
      }
      await inline(root, {});
      flush();
      if (first) out.unshift(`<w:p>${first}</w:p>`);
      return out;
    }
    // plain text with LaTeX -> paragraphs (one per line)
    function textBlocks(text, prefix) {
      const lines = String(text || "").split(/\r?\n/);
      return lines.map((l, i) => `<w:p>${i === 0 && prefix ? rText(prefix, { b: true }) : ""}${mixed(l)}</w:p>`);
    }
    const api = {
      heading(t, size = 32, center = false) { P(rText(t, { b: true, sz: size }), (center ? '<w:jc w:val="center"/>' : "") + '<w:spacing w:after="80"/>'); },
      line(t, f = {}, ppr = "") { P(rText(t, f), ppr); },
      runs(xml, ppr = "") { P(xml, ppr); },
      gap() { body.push("<w:p/>"); },
      pageBreak() { body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); },
      rule() { body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="888888"/></w:pBdr></w:pPr></w:p>'); },
      // a question's content: fmt "html" (imported) or plain text with LaTeX
      async content(text, fmt, prefix) { const rich = fmt !== "html" && window.TPX && window.TPX.plainHtml && /(^|\n)\s*\|.*\|\s*\n\s*\|.*\||\]\(\/qimg\//.test(String(text || "")); const bl = fmt === "html" ? await htmlBlocks(text, prefix) : rich ? await htmlBlocks(window.TPX.plainHtml(text), prefix) : textBlocks(text, prefix); body.push(...(bl.length ? bl : prefix ? [`<w:p>${rText(prefix, { b: true })}</w:p>`] : [])); },
      async image(src, w) { body.push(`<w:p>${await picture(src, w)}</w:p>`); },
      table(rows) { // simple grid of text cells
        body.push('<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' + ["top", "left", "bottom", "right", "insideH", "insideV"].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join("") + "</w:tblBorders></w:tblPr>" +
          rows.map(r => `<w:tr>${r.map(c => `<w:tc><w:tcPr><w:tcW w:w="1100" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${rText(String(c.t ?? c), c.b ? { b: true } : {})}</w:p></w:tc>`).join("")}</w:tr>`).join("") + "</w:tbl>");
        body.push("<w:p/>");
      },
      async save(footer) {
        const zip = new window.JSZip();
        const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
        const clean = body.join("").replace(/<w:p><\/w:p>/g, "<w:p/>");
        zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${footer ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}</Types>`);
        zip.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
        zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${footer ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ""}${media.map(m => `<Relationship Id="${m.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join("")}</Relationships>`);
        zip.file("word/styles.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>');
        if (footer) zip.file("word/footer1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="16"/><w:color w:val="666666"/></w:rPr><w:t xml:space="preserve">${X(footer)}  ·  Page </w:t></w:r><w:r><w:rPr><w:sz w:val="16"/><w:color w:val="666666"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`);
        for (const m of media) zip.file("word/media/" + m.name, m.blob);
        zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${clean}<w:sectPr>${footer ? '<w:footerReference w:type="default" r:id="rId2"/>' : ""}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="850" w:header="400" w:footer="400" w:gutter="0"/></w:sectPr></w:body></w:document>`);
        return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
      },
    };
    return api;
  }
  window.DocxQ = Object.assign(window.DocxQ || {}, { writer, texToOmml });
})();
