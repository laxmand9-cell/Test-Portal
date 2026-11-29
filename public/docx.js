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
  async function read(buf) {
    const zip = await window.JSZip.loadAsync(buf);
    const docXml = await zip.file("word/document.xml").async("string");
    const relsFile = zip.file("word/_rels/document.xml.rels");
    const rels = {};
    if (relsFile) {
      const rd = new DOMParser().parseFromString(await relsFile.async("string"), "application/xml");
      for (const r of rd.getElementsByTagName("Relationship")) rels[r.getAttribute("Id")] = r.getAttribute("Target");
    }
    // numbering may also come from a paragraph style ("List Number")
    const styleNum = {};
    const stFile = zip.file("word/styles.xml");
    if (stFile) {
      const sd = new DOMParser().parseFromString(await stFile.async("string"), "application/xml"), raw = {};
      for (const st of sd.getElementsByTagNameNS(W, "style")) {
        const ppr = kid(st, W, "pPr"), np = ppr && kid(ppr, W, "numPr");
        raw[attr(st, "styleId")] = { np, based: attr(kid(st, W, "basedOn"), "val") };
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
    function block(el) {
      for (const c of kids(el)) {
        if (c.localName === "p" && c.namespaceURI === W) lines.push(paraText(c));
        else if (c.localName === "tbl") {
          // tables of options (A)(B)/(C)(D): each cell becomes its own line(s)
          for (const tr of kids(c, W, "tr")) for (const tc of kids(tr, W, "tc")) block(tc);
        } else if (["sdt", "sdtContent", "customXml"].includes(c.localName)) block(c);
      }
    }
    block(body);
    for (const im of images) {
      const f = zip.file(im.path);
      im.ext = im.name.split(".").pop().toLowerCase();
      im.blob = f ? new Blob([await f.async("uint8array")], { type: { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" }[im.ext] || "application/octet-stream" }) : null;
      im.ok = !!im.blob && ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(im.ext);
    }
    return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n"), images, equations, oldEquations };
  }
  window.DocxQ = { read, ommlToTex: el => tidy(m(el)) };
})();
