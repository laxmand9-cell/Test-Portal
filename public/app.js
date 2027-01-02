(function () {
  "use strict";
  const O = window.OMR, SH = window.OMRSheet;
  // Heavy tools (scanning, PDF, Excel) load only on the admin screens that use them, so student phones download little.
  const LIBS = { jsqr: "/vendor/jsQR.js", qrcode: "/vendor/qrcode.js", jspdf: "/vendor/jspdf.umd.min.js", jszip: "/vendor/jszip.min.js",
    pdf: "/vendor/pdf.min.js", pdfworker: "/vendor/pdf.worker.min.js", xlsx: "/vendor/xlsx.full.min.js",
    katex: "/vendor/katex/katex.min.js", katexauto: "/vendor/katex/auto-render.min.js", exam: "/exam.js", importer: "/import.js", docx: "/docx.js", mtable: "/mtable.js", tpl: "/vendor/tpl_core.js", charts: "/vendor/echarts-5.6.0.min.js", mathlive: "/vendor/mathlive/mathlive.min.js" };
  const libLoads = {};
  const loadLib = k => (libLoads[k] = libLoads[k] || new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = LIBS[k];
    s.onload = res; s.onerror = () => { delete libLoads[k]; s.remove(); rej(new Error("Could not load part of the page. Check the internet connection and try again.")); };
    document.head.append(s);
  }));
  async function need(...keys) { for (const k of keys) await loadLib(k); }
  // ---- questions written as HTML with LaTeX maths (imported question sets)
  const RICH_TAGS = new Set(["P", "BR", "SPAN", "B", "STRONG", "I", "EM", "SUP", "SUB", "U", "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "COLGROUP", "COL", "UL", "OL", "LI", "IMG", "DIV", "PRE", "CODE"]);
  function richNode(html) {
    const box = h("div", { class: "rich" }); box.append(...cleanRich(html));
    renderMath(box);
    return box;
  }
  function cleanRich(html) {
    const doc = new DOMParser().parseFromString(`<div>${html || ""}</div>`, "text/html");
    const clean = node => {
      for (const el of [...node.children]) {
        if (!RICH_TAGS.has(el.tagName)) { el.replaceWith(...[...el.childNodes].map(n => n.nodeType === 3 ? n : document.createTextNode(n.textContent))); continue; }
        for (const at of [...el.attributes]) {
          const ok = (at.name === "class") || (el.tagName === "IMG" && at.name === "src" && /^\/qimg\/[0-9a-f]+\.(webp|jpg|png)$/.test(at.value)) ||
            (el.tagName === "IMG" && at.name === "style" && /^width:\d+px$/.test(at.value)) || (el.tagName === "IMG" && at.name === "alt") || (/^(colspan|rowspan)$/.test(at.name) && /^\d+$/.test(at.value));
          if (!ok) el.removeAttribute(at.name);
        }
        if (el.tagName === "IMG") { if (!el.getAttribute("src")) { el.remove(); continue; } el.loading = "lazy"; el.setAttribute("alt", el.getAttribute("alt") || "Figure"); }
        clean(el);
      }
    };
    const root = doc.body.firstChild; clean(root);
    return [...root.childNodes];
  }
  // ---- plain-text questions can hold typed tables and pictures:
  //   rows written as "| (P) Physisorption | (1) $\Delta H>0$ |" (two or more rows) show as a real table, side by side,
  //   used for match the column; a first row "| List-I | List-II |" (or one followed by "|---|---|") is the heading row;
  //   "![](/qimg/...)" shows that stored picture where it is written, also inside a table cell.
  const PIC_LINK = /!\[[^\]\n]*\]\((\/qimg\/[0-9a-f]+\.(?:webp|jpg|png)|blob:[^)\s]+)\)/g;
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
  const isRule = cells => cells.every(c => /^:?-{2,}:?$/.test(c));
  // the text cut into pieces: { text } or { table: { head, rows } }
  function plainParts(text) {
    const lines = String(text || "").split("\n"), parts = [];
    let buf = [];
    const flush = () => { if (buf.length) parts.push({ text: buf.join("\n") }); buf = []; };
    for (let i = 0; i < lines.length;) {
      const run = [];
      for (let j = i; j < lines.length; j++) { const c = cellsOf(lines[j]); if (!c) break; run.push(c); }
      if (run.length >= 2) {
        let head = null, rows = run;
        if (rows.length > 2 && isRule(rows[1])) { head = rows[0]; rows = rows.slice(2); }
        else if (rows[0].filter(Boolean).every(c => /^(list|column|col\.?)\s*[-–—]?\s*\(?(i{1,2}|1|2|a|b)\)?\b/i.test(c.replace(/\*\*/g, "")))) { head = rows[0]; rows = rows.slice(1); }
        rows = rows.filter(r => !isRule(r));
        const n = Math.max(head ? head.length : 0, ...rows.map(r => r.length));
        const pad = r => r.concat(Array(n - r.length).fill(""));
        // the blank line around the table is not shown as extra space
        if (buf.length && buf[buf.length - 1].trim() === "") buf.pop();
        flush(); parts.push({ table: { head: head ? pad(head) : null, rows: rows.map(pad) } });
        i += run.length; if (i < lines.length && lines[i].trim() === "") i++;
      } else { buf.push(lines[i]); i++; }
    }
    flush();
    return parts;
  }
  // text with its pictures: text nodes and <img> for each stored picture link
  function inlinePics(t) {
    const out = []; let last = 0;
    String(t || "").replace(PIC_LINK, (m, src, at) => { if (at > last) out.push(document.createTextNode(t.slice(last, at))); out.push(h("img", { src, alt: "Figure", class: "in-img", loading: "lazy" })); last = at + m.length; return m; });
    if (last < String(t || "").length) out.push(document.createTextNode(String(t).slice(last)));
    return out;
  }
  function mcolTable(tb) {
    const cell = (tag, c) => h(tag, {}, ...inlinePics(c.replace(/^\*\*(.*)\*\*$/, "$1")));
    return h("div", { class: "mcol-wrap" }, h("table", { class: "mcol" + (tb.head ? "" : " nohead") },
      tb.head ? h("thead", {}, h("tr", {}, tb.head.map(c => cell("th", c)))) : null,
      h("tbody", {}, tb.rows.map(r => h("tr", {}, r.map(c => cell("td", c)))))));
  }
  // the same as HTML (for the Word download): one paragraph per line, tables as tables, pictures as pictures
  function plainHtml(text) {
    const esc = t => String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(PIC_LINK, (m, src) => `<img src="${src}" alt="Figure">`);
    const cell = (tag, c) => `<${tag}>${esc(c.replace(/^\*\*(.*)\*\*$/, "$1"))}</${tag}>`;
    return plainParts(text).map(p => !p.table ? p.text.split("\n").map(l => `<p>${esc(l)}</p>`).join("")
      : `<table>${p.table.head ? `<tr>${p.table.head.map(c => cell("th", c)).join("")}</tr>` : ""}${p.table.rows.map(r => `<tr>${r.map(c => cell("td", c)).join("")}</tr>`).join("")}</table>`).join("");
  }
  // a plain-text question, option or solution as shown everywhere (bank, tests, printing): line breaks kept, tables and pictures drawn
  function plainNode(text) {
    const box = h("div", { class: "plain", style: "white-space:pre-wrap" });
    const t = String(text || "");
    if (!t.includes("|") && !t.includes("](/qimg/") && !t.includes("](blob:")) { box.textContent = t; return box; }
    for (const p of plainParts(t)) box.append(...(p.table ? [mcolTable(p.table)] : inlinePics(p.text)));
    return box;
  }
  // ---- easy editing of HTML questions: the text reads like the question; every maths piece is a
  // typeset chip, and tapping a chip opens its LaTeX with a live preview. Saved back as the same HTML.
  const MATH_SPLIT = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g;
  function mathChip(tex, display) {
    const c = h("span", { class: "mchip" + (display ? " disp" : ""), contenteditable: "false", tabindex: "0", role: "button", title: "Tap to change this maths", "data-tex": tex, "data-display": display ? "1" : "0" });
    const draw = () => { try { window.katex.render(c.dataset.tex, c, { displayMode: c.dataset.display === "1", throwOnError: false }); } catch (e) { c.textContent = c.dataset.tex; } };
    c.redraw = draw; draw();
    return c;
  }
  function codeMathBox(tex, display, done, remove) {
    modal((b, close) => {
      const ta = h("textarea", { rows: 3, class: "mono", spellcheck: "false" }, tex || "");
      const disp = h("input", { type: "checkbox", checked: !!display });
      const pv = h("div", { class: "qprev no-math", style: "min-height:48px;font-size:18px" });
      const draw = () => { try { window.katex.render(ta.value || "\\;", pv, { displayMode: disp.checked, throwOnError: false }); } catch (e) { pv.textContent = ta.value; } };
      ta.oninput = draw; disp.onchange = draw; draw();
      b.append(h("form", { style: "display:grid;gap:10px", onsubmit: e => { e.preventDefault(); if (ta.value.trim()) done(ta.value.trim(), disp.checked); else if (remove) remove(); close(); } },
        h("h2", {}, tex ? "Change maths" : "Insert maths"), h("p", { class: "small muted no-math", style: "margin:0" }, "Write LaTeX. The preview below shows how it will look."), texBar(() => ta, true), ta, pv,
        h("label", { class: "small chk-line" }, disp, "Show on its own line (big)"),
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Done"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"),
          remove ? h("button", { class: "link danger-link", type: "button", onclick: () => { remove(); close(); } }, "Delete this maths") : null)));
      setTimeout(() => ta.focus(), 50);
    });
  }
  // ---- equations copied from Word: Word puts its own equation format (OMML) in the clipboard; turn it into LaTeX
  const OMML_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";
  const ENT = { nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", minus: "−", times: "×", deg: "°", plusmn: "±", middot: "·" };
  function ommlHtmlToTex(chunk) {
    let x = chunk.replace(/<\/?(?!m:)[a-zA-Z][^>]*>/g, "")                 // Word's own styling tags around the maths
      .replace(/&(\w+);/g, (m0, n) => (/^(lt|gt|amp|quot|apos)$/.test(n) ? m0 : ENT[n] ?? (() => { const t = document.createElement("textarea"); t.innerHTML = m0; return t.value; })()))
      .replace(/(\s[\w:]+)=([^"'\s>\/]+)/g, '$1="$2"')                        // unquoted attribute values
      .replace(/<m:r>((?:(?!<m:t[\s>])[\s\S])*?)<\/m:r>/g, (m0, inner) => {    // runs written as bare text
        const pr = (inner.match(/<m:rPr>[\s\S]*?<\/m:rPr>|<m:rPr\/>/) || [""])[0], t = inner.replace(pr, "").replace(/<[^>]+>/g, "");
        return `<m:r>${pr}<m:t>${t}</m:t></m:r>`; });
    const doc = new DOMParser().parseFromString(`<root xmlns:m="${OMML_NS}">${x}</root>`, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("bad equation");
    const maths = [...doc.getElementsByTagNameNS(OMML_NS, "oMath")];
    if (!maths.length || !window.DocxQ || !window.DocxQ.ommlToTex) throw new Error("no equation");
    return { tex: maths.map(mm => window.DocxQ.ommlToTex(mm)).join(" \\\\ "), display: doc.getElementsByTagNameNS(OMML_NS, "oMathPara").length > 0 };
  }
  // Word's maths letters (𝑣, 𝑎, 𝜃 …) become ordinary letters
  const plainMathText = t => /[\u{1D400}-\u{1D7FF}]/u.test(t) ? t.replace(/[\u{1D400}-\u{1D7FF}]/gu, c => c.normalize("NFKC")) : t;
  const wordHasMaths = html => /msEquation|<m:oMath/.test(html || "");
  // a Word paste as pieces: text, and maths { tex, display }
  async function wordPieces(html) {
    await need("jszip", "katex", "docx");
    const eqs = [];
    let x = String(html).replace(/<!\[if !msEquation\]>[\s\S]*?<!\[endif\]>/g, "")
      .replace(/<!--\[if gte msEquation 12\]>([\s\S]*?)<!\[endif\]-->/g, (m0, om) => { try { eqs.push(ommlHtmlToTex(om)); } catch (e) { eqs.push(null); } return `\u0001${eqs.length - 1}\u0002`; })
      .replace(/<m:oMathPara>[\s\S]*?<\/m:oMathPara>|<m:oMath>[\s\S]*?<\/m:oMath>/g, om => { try { eqs.push(ommlHtmlToTex(om)); } catch (e) { eqs.push(null); } return `\u0001${eqs.length - 1}\u0002`; });
    const body = new DOMParser().parseFromString(x, "text/html").body;
    let text = "";
    const walk = n => { for (const c of n.childNodes) {
      if (c.nodeType === 3) text += c.nodeValue.replace(/\s+/g, " ");
      else if (c.nodeType === 1 && !/^(STYLE|SCRIPT|META|TITLE|XML)$/.test(c.tagName)) {
        const block = /^(P|DIV|LI|H[1-6]|TR|TABLE)$/.test(c.tagName);
        if (c.tagName === "BR") text += "\n"; else { walk(c); if (block) text += "\n"; }
      } } };
    walk(body);
    text = plainMathText(text.replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
    const out = []; let bad = 0;
    text.split(/(\u0001\d+\u0002)/).forEach(part => { const m = /^\u0001(\d+)\u0002$/.exec(part);
      if (!m) { if (part) out.push(part); } else if (eqs[+m[1]]) out.push(eqs[+m[1]]); else bad++; });
    return { pieces: out, bad };
  }
  // ---- the maths box: edit maths like Word's equation editor (no LaTeX needed); "LaTeX code" is there for experts
  const ML_KEYS = [["a/b", "\\frac{#@}{#?}", "Fraction"], ["√", "\\sqrt{#@}", "Square root"], ["ⁿ√", "\\sqrt[#?]{#@}", "Root"], ["x²", "#@^{#?}", "Power"], ["x₂", "#@_{#?}", "Subscript"],
    ["→", "\\vec{#@}", "Vector"], ["x̂", "\\hat{#@}", "Unit vector"], ["x̄", "\\overline{#@}", "Bar"], ["( )", "\\left(#@\\right)", "Brackets"], ["|x|", "\\left|#@\\right|", "Modulus"],
    ["×", "\\times", "Times"], ["·", "\\cdot", "Dot"], ["÷", "\\div", "Divide"], ["±", "\\pm", "Plus-minus"], ["°", "^{\\circ}", "Degree"], ["≈", "\\approx", "Approximately"], ["≤", "\\le", "Less or equal"], ["≥", "\\ge", "Greater or equal"],
    ["≠", "\\ne", "Not equal"], ["∝", "\\propto", "Proportional"], ["∞", "\\infty", "Infinity"], ["π", "\\pi", "pi"], ["θ", "\\theta", "theta"], ["α", "\\alpha", "alpha"], ["β", "\\beta", "beta"], ["γ", "\\gamma", "gamma"],
    ["λ", "\\lambda", "lambda"], ["μ", "\\mu", "mu"], ["ω", "\\omega", "omega"], ["ρ", "\\rho", "rho"], ["σ", "\\sigma", "sigma"], ["ε₀", "\\varepsilon_0", "epsilon nought"], ["Δ", "\\Delta", "Delta"], ["Ω", "\\Omega", "Omega"],
    ["∫", "\\int_{#?}^{#?}#@", "Integral"], ["Σ", "\\sum_{#?}^{#?}#@", "Sum"], ["d/dx", "\\frac{d#@}{dx}", "Derivative"], ["sin", "\\sin", "sin"], ["cos", "\\cos", "cos"], ["tan", "\\tan", "tan"], ["log", "\\log", "log"], ["ln", "\\ln", "ln"]];
  let mlReady = null;
  function loadMathLive() {
    return mlReady = mlReady || need("mathlive").then(() => {
      const MF = window.MathfieldElement || (window.MathLive && window.MathLive.MathfieldElement);
      if (!MF) throw new Error("no editor");
      MF.fontsDirectory = "/vendor/mathlive/fonts"; MF.soundsDirectory = null; MF.plonkSound = null;
      return MF;
    }).catch(e => { mlReady = null; throw e; });
  }
  // what MathLive writes, made plain for the rest of the portal (KaTeX, Word download)
  const tidyMl = t => String(t || "").replace(/\\placeholder(\[[^\]]*\])?\{\}/g, "").replace(/\\differentialD/g, "d").replace(/\\exponentialE/g, "e").replace(/\\imaginaryI/g, "i").replace(/\\mleft/g, "\\left").replace(/\\mright/g, "\\right").replace(/\\(d?frac)(\d)(\d)/g, "\\$1{$2}{$3}").trim();
  async function mathBox(tex, display, done, remove) {
    try { await loadMathLive(); } catch (e) { return codeMathBox(tex, display, done, remove); }
    modal((b, close) => {
      const mf = document.createElement("math-field");
      mf.className = "ml-field"; mf.setAttribute("aria-label", "Maths");
      mf.smartFence = true; mf.smartSuperscript = true;
      try { mf.mathVirtualKeyboardPolicy = matchMedia("(pointer: coarse)").matches ? "auto" : "manual"; } catch (e) { /* default */ }
      const disp = h("input", { type: "checkbox", checked: !!display });
      const code = h("textarea", { rows: 2, class: "mono", spellcheck: "false", "aria-label": "LaTeX code" }, tex || "");
      const note = h("p", { class: "small", role: "status", style: "margin:0;min-height:1.2em" });
      let codeLast = false;   // the expert box was typed in last: it wins
      mf.addEventListener("input", () => { codeLast = false; code.value = tidyMl(mf.value); });
      code.addEventListener("input", () => { codeLast = true; mf.value = code.value; });
      // Ctrl+V of an equation copied in Word
      mf.addEventListener("paste", async e => {
        const cd = e.clipboardData; if (!cd) return;
        const html = cd.getData("text/html"), plain = cd.getData("text/plain");
        if (wordHasMaths(html)) {
          e.preventDefault(); e.stopImmediatePropagation();
          try { const r = await wordPieces(html), eq = r.pieces.filter(p => typeof p === "object");
            if (!eq.length) throw new Error("none");
            mf.insert(eq.map(p => p.tex).join("\\quad "), { insertionMode: "replaceSelection", selectionMode: "after", format: "latex" }); code.value = tidyMl(mf.value);
            if (eq.some(p => p.display)) disp.checked = true;
            note.textContent = "Equation pasted from Word."; }
          catch (x) { note.textContent = "That Word equation could not be read. Type it here, or paste it as LaTeX code below."; }
        } else if (plain && /[\u{1D400}-\u{1D7FF}]/u.test(plain)) {
          e.preventDefault(); e.stopImmediatePropagation(); mf.insert(plainMathText(plain), { format: "ascii-math" }); code.value = tidyMl(mf.value);
        }
      }, true);
      const keys = h("div", { class: "ml-keys no-math", role: "toolbar", "aria-label": "Maths symbols" }, ML_KEYS.map(([label, ins, title]) =>
        h("button", { type: "button", title, "aria-label": title, onmousedown: e => e.preventDefault(), onclick: () => { mf.focus(); mf.insert(ins, { selectionMode: "placeholder", format: "latex" }); code.value = tidyMl(mf.value); } }, label)));
      b.append(h("form", { class: "ml-box", onsubmit: e => { e.preventDefault(); const t = tidyMl(codeLast ? code.value : mf.value); if (t) done(t, disp.checked); else if (remove) remove(); close(); } },
        h("h2", {}, tex ? "Change maths" : "Insert maths"),
        h("p", { class: "small muted no-math", style: "margin:0" }, "Type like in Word: ", h("b", {}, "/"), " makes a fraction, ", h("b", {}, "^"), " a power, ", h("b", {}, "_"), " a subscript, arrow keys move out. Or copy an equation in Word and paste it here (Ctrl+V)."),
        mf, keys, note,
        h("label", { class: "small chk-line" }, disp, "Show on its own line (big)"),
        h("details", { class: "ml-code" }, h("summary", { class: "small" }, "LaTeX code (for experts)"), code),
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Done"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"),
          remove ? h("button", { class: "link danger-link", type: "button", onclick: () => { remove(); close(); } }, "Delete this maths") : null)));
      const card = $("#modal .modal-card"); if (card) card.classList.add("wide");
      const m = $("#modal"), vk = window.mathVirtualKeyboard, closeKb = () => { try { vk && vk.hide(); } catch (e) { /* none */ } };
      // on phones the maths keyboard covers the bottom of the screen: keep the box above it
      const lift = () => { const r = vk && vk.visible && vk.boundingRect; m.style.setProperty("--kb", r && r.height ? `${Math.round(r.height)}px` : "0px"); };
      if (vk) vk.addEventListener("geometrychange", lift);
      new MutationObserver((_, ob) => { if (m.hidden) { closeKb(); if (vk) vk.removeEventListener("geometrychange", lift); m.style.removeProperty("--kb"); ob.disconnect(); } }).observe(m, { attributes: true, attributeFilter: ["hidden"] });
      setTimeout(() => { mf.value = tex || ""; mf.focus(); }, 30);
    });
  }
  // text mode: the field holds plain text with maths in \( \) (or $ $); html mode: imported HTML questions
  const TEXT_SPLIT = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  async function richEditor(field, inline, textMode) {
    await need("katex");
    if (!katexCss) { katexCss = h("link", { rel: "stylesheet", href: "/vendor/katex/katex.min.css" }); document.head.append(katexCss); }
    const ed = h("div", { class: "reditor no-math" + (inline ? " inline" : ""), contenteditable: "true", spellcheck: "true" });
    const load = () => {
      if (textMode) {
        const v = field.value || "", out = []; let last = 0, m; TEXT_SPLIT.lastIndex = 0;
        const txt = t => t.split("\n").forEach((line, i) => { if (i) out.push(document.createElement("br")); if (line) out.push(document.createTextNode(line)); });
        while ((m = TEXT_SPLIT.exec(v))) { txt(v.slice(last, m.index)); out.push(mathChip((m[1] ?? m[2] ?? m[3] ?? m[4]).trim(), m[2] != null || m[3] != null)); last = m.index + m[0].length; }
        txt(v.slice(last)); ed.replaceChildren(...out); return;
      }
      ed.replaceChildren(...cleanRich(field.value));
      for (const sp of [...ed.querySelectorAll("span.math")]) {
        const t = sp.textContent.trim(), m = /^\\\(([\s\S]*)\\\)$|^\\\[([\s\S]*)\\\]$/.exec(t);
        if (m) sp.replaceWith(mathChip((m[1] ?? m[2]).trim(), m[2] != null || sp.classList.contains("display")));
      }
      const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT), texts = [];
      const has = new RegExp(MATH_SPLIT.source);
      while (walker.nextNode()) if (has.test(walker.currentNode.nodeValue)) texts.push(walker.currentNode);
      for (const tn of texts) {
        const parts = [], v = tn.nodeValue; let last = 0; MATH_SPLIT.lastIndex = 0; let m;
        while ((m = MATH_SPLIT.exec(v))) { parts.push(document.createTextNode(v.slice(last, m.index)), mathChip((m[1] ?? m[2]).trim(), m[2] != null)); last = m.index + m[0].length; }
        parts.push(document.createTextNode(v.slice(last))); tn.replaceWith(...parts);
      }
    };
    const save = () => {
      const c = ed.cloneNode(true);
      for (const ch of [...c.querySelectorAll(".mchip")]) {
        const d = ch.dataset.display === "1", sp = document.createElement("span");
        sp.className = "math " + (d ? "display" : "inline"); sp.textContent = d ? `\\[${ch.dataset.tex}\\]` : `\\(${ch.dataset.tex}\\)`; ch.replaceWith(sp);
      }
      if (textMode) {
        let t = "";
        const walk = n => { for (const k of n.childNodes) {
          if (k.nodeType === 3) t += k.nodeValue.replace(/\u00a0/g, " ");
          else if (k.tagName === "BR") t += "\n";
          else if (k.nodeType === 1) { const blk = /^(DIV|P|LI)$/.test(k.tagName); if (blk && t && !t.endsWith("\n")) t += "\n"; walk(k); }
        } };
        walk(c); field.value = t.replace(/\n$/, "");
      } else field.value = c.innerHTML.replace(/<br>$/, "");
      field.dispatchEvent(new Event("input"));
    };
    let range = null;
    const keep = () => { const sel = getSelection(); if (sel.rangeCount && ed.contains(sel.anchorNode)) range = sel.getRangeAt(0).cloneRange(); };
    ed.addEventListener("keyup", keep); ed.addEventListener("mouseup", keep); ed.addEventListener("input", save);
    ed.addEventListener("click", e => { const ch = e.target.closest(".mchip"); if (!ch) return;
      mathBox(ch.dataset.tex, ch.dataset.display === "1", (t, d) => { ch.dataset.tex = t; ch.dataset.display = d ? "1" : "0"; ch.classList.toggle("disp", d); ch.redraw(); save(); }, () => { ch.remove(); save(); }); });
    ed.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.closest && e.target.closest(".mchip")) { e.preventDefault(); e.target.click(); } if (inline && e.key === "Enter") e.preventDefault(); });
    // pasting brings plain text only, so no stray formatting from Word or websites;
    // equations copied from Word come in as maths
    const putAt = nodes => {
      const sel = getSelection(); let r = sel.rangeCount && ed.contains(sel.anchorNode) ? sel.getRangeAt(0) : range && ed.contains(range.startContainer) ? range : null;
      if (!r) { ed.append(...nodes); return; }
      r.deleteContents(); const frag = document.createDocumentFragment(); nodes.forEach(x => frag.append(x)); const lastN = nodes[nodes.length - 1];
      r.insertNode(frag); if (lastN) { r.setStartAfter(lastN); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
    };
    ed.addEventListener("paste", async e => {
      const cd = e.clipboardData; if (!cd || !cd.getData) return;
      const html = cd.getData("text/html"), t = cd.getData("text/plain");
      if ([...(cd.items || [])].some(i => i.type.startsWith("image/")) && !html && !t) return;   // a screenshot: the form takes it as the diagram
      e.preventDefault(); e.stopPropagation();
      if (wordHasMaths(html)) {
        try {
          const r = await wordPieces(html), nodes = [];
          for (const p of r.pieces) {
            if (typeof p === "object") nodes.push(mathChip(p.tex, p.display));
            else (inline ? p.replace(/\n+/g, " ") : p).split("\n").forEach((line, i) => { if (i) nodes.push(document.createElement("br")); if (line) nodes.push(document.createTextNode(line)); });
          }
          putAt(nodes); save();
          toast(r.bad ? `Pasted. ${r.bad} equation${r.bad === 1 ? "" : "s"} could not be read — add ${r.bad === 1 ? "it" : "them"} with Insert maths.` : "Pasted from Word with its equations");
          return;
        } catch (x) { /* fall back to text */ }
      }
      if (t != null) document.execCommand("insertText", false, plainMathText(inline ? t.replace(/\s*\n\s*/g, " ") : t));
    });
    const insertMath = () => mathBox("", false, (t, d) => {
      const chip = mathChip(t, d);
      if (range && ed.contains(range.startContainer)) { range.deleteContents(); range.insertNode(chip); range.setStartAfter(chip); range.collapse(true); } else ed.append(chip);
      save();
    });
    const code = h("button", { type: "button", class: "link small" }, textMode ? "Edit as LaTeX" : "Edit as code");
    const bar = texBar(() => field); bar.hidden = true;
    code.onclick = () => { const toCode = field.hidden; field.hidden = !toCode; ed.hidden = toCode; bar.hidden = !toCode || !textMode; tools.querySelector(".ins").hidden = toCode;
      code.textContent = toCode ? "Back to easy editing" : textMode ? "Edit as LaTeX" : "Edit as code"; if (!toCode) load(); };
    const tools = h("div", { class: "reditor-tools" }, h("button", { type: "button", class: "btn small ghost ins", onmousedown: e => e.preventDefault(), onclick: insertMath }, "＋ Insert maths"), code, bar);
    load(); field.hidden = true;
    field.after(tools, ed);
    return ed;
  }
  let katexCss = null;
  const MATH_DELIMS = [{ left: "$$", right: "$$", display: true }, { left: "\\[", right: "\\]", display: true }, { left: "\\(", right: "\\)", display: false }, { left: "$", right: "$", display: false }];
  const hasMath = t => /\\\(|\\\[|\$[^$\n]+\$/.test(t || "");
  async function renderMath(el) {
    // enquiry pages hold text typed by the public: it is never typeset as maths
    if (!el || el.classList?.contains("no-math") || !hasMath(el.textContent)) return;
    try {
      if (!katexCss) { katexCss = h("link", { rel: "stylesheet", href: "/vendor/katex/katex.min.css" }); document.head.append(katexCss); }
      await need("katex", "katexauto");
      window.renderMathInElement(el, { delimiters: MATH_DELIMS, throwOnError: false, maxSize: 10, maxExpand: 200, ignoredClasses: ["katex", "no-math"], ignoredTags: ["script", "noscript", "style", "textarea", "pre", "code", "option", "input", "select"] });
    } catch (e) { /* maths stays as plain text */ }
  }
  // diagrams are made small before upload: at most 1000 px wide, WEBP; usually 20-80 KB
  async function shrinkImage(blob, maxW = 1000) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const k = Math.min(1, maxW / img.naturalWidth), w = Math.round(img.naturalWidth * k), hh = Math.round(img.naturalHeight * k);
      const c = h("canvas", { width: w, height: hh }), x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, w, hh); x.drawImage(img, 0, 0, w, hh);
      let out = c.toDataURL("image/webp", 0.82);
      if (!out.startsWith("data:image/webp")) out = c.toDataURL("image/jpeg", 0.85);
      return out;
    } finally { URL.revokeObjectURL(url); }
  }
  // small LaTeX helper buttons for question fields
  const TEX_KEYS = [["\\( \\)", "\\(", "\\)", "Maths"], ["a/b", "\\frac{", "}{}", "Fraction"], ["√", "\\sqrt{", "}", "Square root"], ["x²", "^{", "}", "Power"], ["x₂", "_{", "}", "Subscript"],
    ["→", "\\vec{", "}", "Vector"], ["×", "\\times ", "", "Times"], ["°", "^\\circ ", "", "Degree"], ["π", "\\pi ", "", "pi"], ["θ", "\\theta ", "", "theta"], ["λ", "\\lambda ", "", "lambda"],
    ["μ", "\\mu ", "", "mu"], ["Ω", "\\Omega ", "", "Omega"], ["Δ", "\\Delta ", "", "Delta"], ["±", "\\pm ", "", "plus-minus"], ["≈", "\\approx ", "", "approx"], ["∫", "\\int_{}^{} ", "", "Integral"]];
  function texBar(getField, noWrap) {
    return h("div", { class: "texbar no-math", role: "toolbar", "aria-label": "Maths keys" }, TEX_KEYS.filter(k => !noWrap || k[3] !== "Maths").map(([label, a, b, title]) => h("button", { type: "button", title, "aria-label": title, onmousedown: e => e.preventDefault(), onclick: () => {
      const f = getField(); if (!f) return;
      const s0 = f.selectionStart ?? f.value.length, s1 = f.selectionEnd ?? s0, sel = f.value.slice(s0, s1);
      const inside = label === "\\( \\)" ? (sel || " ") : sel;
      f.value = f.value.slice(0, s0) + a + inside + b + f.value.slice(s1);
      const pos = s0 + a.length + inside.length; f.focus(); f.setSelectionRange(pos, pos); f.dispatchEvent(new Event("input"));
    } }, label)));
  }
  const plainText = (html, n) => { const t = new DOMParser().parseFromString(html || "", "text/html").body.textContent.replace(/\\[()\[\]]/g, "").replace(/\s+/g, " ").trim(); return n ? t.slice(0, n) : t; };
  const $ = (s, root = document) => root.querySelector(s);
  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const k in attrs) {
      const v = attrs[k];
      if (v === false || v == null) continue;
      if (k === "class") e.className = v;
      else if (k === "html") e.innerHTML = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  };
  // every view that holds maths written as LaTeX (\( \), \[ \], $ $, $$ $$) gets it typeset
  const show = (el, ...kids) => { el.replaceChildren(...kids.flat().filter(k => k != null && k !== false)); renderMath(el); };
  // short messages slide up from the bottom and ease away
  const toast = msg => {
    const t = $("#toast"); clearTimeout(toast.t); clearTimeout(toast.o);
    t.textContent = msg; t.classList.remove("out"); t.hidden = false;
    t.classList.remove("pop"); void t.offsetWidth; t.classList.add("pop");
    toast.t = setTimeout(() => { t.classList.add("out"); toast.o = setTimeout(() => { t.hidden = true; t.classList.remove("out", "pop"); }, 220); }, 3500);
  };
  window.TPX = { h, show: (...a) => show(...a), renderMath: el => renderMath(el), toast: m => toast(m), GET: u => GET(u), POST: (u, b) => POST(u, b), PUT: (u, b) => PUT(u, b), richNode: x => richNode(x), plainNode: x => plainNode(x), plainHtml: x => plainHtml(x) };
  const RESTARTING = "The portal is restarting or busy (this happens for 1–2 minutes when an update is installed). Please try again in a minute.";
  // Pages read again within 30 seconds open at once from what was just read; any change you save clears this,
  // so edits always show. Only the reads that open a page are kept, never the exam's or the login's.
  const readCache = new Map(), READ_KEEP = 30000;
  let routing = 0;
  const copy = d => d == null ? d : (typeof structuredClone === "function" ? structuredClone(d) : JSON.parse(JSON.stringify(d)));
  async function api(method, url, body, tries) {
    if (method !== "GET") { readCache.clear(); return apiNet(method, url, body, tries); }
    if (tries || routing <= 0 || /\/cbt\/|^\/api\/(me|version|login)\b/.test(url)) return apiNet(method, url, body, tries);
    const c = readCache.get(url);
    if (c && Date.now() - c.t < READ_KEEP) return copy(await c.p);
    const entry = { t: Date.now(), p: apiNet(method, url, body, tries) };
    readCache.set(url, entry);
    try { return copy(await entry.p); } catch (e) { if (readCache.get(url) === entry) readCache.delete(url); throw e; }
  }
  async function apiNet(method, url, body, tries) {
    let r;
    try { r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" }); }
    catch (e) { r = null; }
    // the server could not be reached (restart, network): reading is safe to repeat, so retry reads quietly
    if ((!r || [502, 503, 504].includes(r.status)) && method === "GET" && (tries || 0) < 6) { await new Promise(ok => setTimeout(ok, 5000)); return apiNet(method, url, body, (tries || 0) + 1); }
    if (!r) { const e = new Error(navigator.onLine === false ? "No internet connection. Check it and try again." : RESTARTING); e.restart = true; throw e; }
    let data = null; try { data = await r.json(); } catch (e) { /* empty */ }
    if (r.status === 401 && url !== "/api/login") { state.me = null; location.hash = "#/login"; throw new Error((data && data.error) || "Please log in."); }
    if (!r.ok) {
      if (data && data.error) throw new Error(data.error);
      if ([502, 503, 504].includes(r.status)) { const e = new Error(RESTARTING); e.restart = true; throw e; }
      if (r.status === 413) throw new Error("This is too large to send in one go (over 25 MB). Use smaller pictures or send fewer at a time.");
      throw new Error(`Request failed (code ${r.status}). Please try again.`);
    }
    return data;
  }
  const GET = u => api("GET", u), POST = (u, b) => api("POST", u, b || {}), PUT = (u, b) => api("PUT", u, b || {}), PATCH = (u, b) => api("PATCH", u, b || {}), DEL = u => api("DELETE", u);
  function download(name, blobOrText, type) {
    const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type: type || "text/csv" });
    if (window.__saveFile) return window.__saveFile(name, blob);
    const a = h("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  const csv = rows => rows.map(r => r.map(v => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n") + "\r\n";
  // pop-ups: on phones they rise from the bottom and can be swiped down; closing eases out
  // (the pop-up itself hides at once, as before; a picture of it fades away on top)
  function modalGhost(m) {
    try {
      const g = m.cloneNode(true);
      g.removeAttribute("id"); g.querySelectorAll("[id]").forEach(x => x.removeAttribute("id"));
      g.classList.add("closing"); g.setAttribute("aria-hidden", "true"); g.inert = true; g.hidden = false;
      document.body.append(g); setTimeout(() => g.remove(), 220);
    } catch (e) { /* only a picture */ }
  }
  function modal(build) {
    const m = $("#modal"), body = $("#modal-body"), card = m.querySelector(".modal-card");
    card.style.removeProperty("--drag");
    body.replaceChildren(); m.hidden = false;
    const close = () => {
      if (!m.hidden && !calm() && !document.body.classList.contains("exam-mode")) modalGhost(m);
      m.hidden = true; body.replaceChildren(); card.style.removeProperty("--drag");
    };
    m.closeTop = close;
    build(body, close);
    m.onclick = e => { if (e.target === m) close(); };
    const first = body.querySelector("input,select,textarea,button"); if (first) first.focus();
    return close;
  }
  // drag the little bar at the top of a phone pop-up down to close it
  (function sheetDrag() {
    const m = $("#modal"), card = m && m.querySelector(".modal-card"), grab = card && card.querySelector(".grab"); if (!grab) return;
    let y0 = null;
    grab.addEventListener("pointerdown", e => { y0 = e.clientY; card.classList.add("dragging"); try { grab.setPointerCapture(e.pointerId); } catch (x) { /* fine */ } });
    grab.addEventListener("pointermove", e => { if (y0 != null) card.style.setProperty("--drag", Math.max(0, e.clientY - y0) + "px"); });
    const end = e => { if (y0 == null) return; const d = e.clientY - y0; y0 = null; card.classList.remove("dragging");
      if (d > 90 && m.closeTop) m.closeTop(); else card.style.removeProperty("--drag"); };
    grab.addEventListener("pointerup", end); grab.addEventListener("pointercancel", end);
  })();
  function confirmBox(text, yes, onYes) {
    modal((b, close) => b.append(h("h2", {}, text), h("div", { class: "row" },
      h("button", { class: "btn danger", type: "button", onclick: async () => { close(); await onYes(); } }, yes),
      h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
  }
  const field = (label, input, hint) => h("label", { class: "f" }, label, hint ? h("span", { class: "h" }, hint) : null, input);
  const fmtDate = d => (d ? new Date(d + "T00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");
  const LEVEL = { "11": "11th", "12": "12th", Dropper: "Dropper" };
  // what the institute calls its two levels (Settings: Region / Centre by default)
  const LB = {};
  const plWord = w => (/(s|x|ch|sh)$/i.test(w) ? w + "es" : /[^aeiou]y$/i.test(w) ? w.slice(0, -1) + "ies" : w + "s");
  function setLabels(zone, campus) {
    const z = String(zone || "").trim() || "Region", c = String(campus || "").trim() || "Centre", low = w => w.toLowerCase();
    Object.assign(LB, { Zone: z, zone: low(z), Zones: plWord(z), zones: low(plWord(z)), Campus: c, campus: low(c), Campuses: plWord(c), campuses: low(plWord(c)) });
    Object.assign(ROLE, { zone: `${z} admin`, campus: `${c} admin` });
  }
  const ROLE = { central: "Central team", zone: "Region admin", campus: "Centre admin", student: "Student" };
  setLabels();

  const state = { me: null, s: null }; // s = structure cache
  async function structure(force) { if (!state.s || force) state.s = await GET("/api/structure"); return state.s; }
  const zoneName = id => (state.s?.zones.find(z => z.id === id) || {}).name || "";
  const campusName = id => (state.s?.campuses.find(c => c.id === id) || {}).name || "";
  const batchOf = id => state.s?.batches.find(b => b.id === id);
  const batchLabel = id => { const b = batchOf(id); return b ? `${b.name} (${LEVEL[b.level] || b.level})` : ""; };
  const batchFull = id => { const b = batchOf(id); return b ? `${campusName(b.campus_id)} · ${b.name}` : ""; };

  // ================================================================ routing
  const routes = [];
  const route = (re, fn, who) => routes.push({ re, fn, who });
  async function render() {
    const hash = location.hash.slice(1) || "/";
    // the public enquiry form: no login, no menu
    const pub = hash.match(/^\/enquiry(?:\/([\w-]+))?$/);
    document.body.classList.toggle("public-mode", !!pub);
    if (pub) {
      $("#bar").hidden = true; document.body.classList.remove("role-admin", "role-student", "login-mode");
      try { await enquiryPublic($("#view"), pub[1]); } catch (e) { show($("#view"), h("div", { class: "card enq-card" }, h("h2", {}, "The form could not open"), h("p", { class: "err" }, e.message))); }
      return;
    }
    if (!state.me && hash !== "/login") {
      try { state.me = await GET("/api/me"); } catch (e) { return; }
      if (state.me.labels) setLabels(state.me.labels.zone, state.me.labels.campus);
    }
    const view = $("#view");
    document.body.classList.toggle("login-mode", hash === "/login");
    if (hash === "/login") { $("#bar").hidden = true; return loginView(view); }
    view.classList.toggle("no-math", /^\/enquiries/.test(hash));
    for (const r of routes) {
      const m = hash.match(r.re);
      if (!m) continue;
      if (r.who && !r.who.includes(state.me.role)) break;
      const dir = pageDir(lastHash, hash); lastHash = hash;
      const seq = ++navSeq;
      drawBar(hash);
      // On a click the old page stays, dimmed, until the new one has its content; then the new one eases in once.
      // Grey loading shapes appear only if the server takes a while. No blank flash, no second animation.
      const moving = smooth(dir);
      let skel = null, done = false, skelTimer = null;
      const enter = () => {
        if (done) return; done = true; clearTimeout(skelTimer); watch.disconnect();
        view.classList.remove("pending");
        if (seq !== navSeq) return;
        if (moving) { window.scrollTo(0, 0); easeIn(view, skel ? "soft" : dir); }
        if (!calm()) fadeArrivals(view, seq);
      };
      const watch = new MutationObserver(() => { if (!skel || !view.contains(skel)) enter(); });
      if (moving) {
        view.classList.add("pending");
        skelTimer = setTimeout(() => { if (done || seq !== navSeq) return; skel = skeleton(); show(view, skel); view.classList.remove("pending"); window.scrollTo(0, 0); easeIn(view, "soft"); }, 450);
      } else { skel = skeleton(); show(view, skel); window.scrollTo(0, 0); }
      watch.observe(view, { childList: true });
      routing++;
      try { await r.fn(view, ...m.slice(1)); if (seq === navSeq) countUp(view); }
      catch (e) { if (seq === navSeq) show(view, h("div", { class: "card" }, h("h2", {}, "Could not open this page"), h("p", { class: "err" }, e.message))); }
      finally { routing--; }
      enter();
      return;
    }
    location.hash = state.me.role === "student" ? "#/my" : "#/";
  }
  window.addEventListener("hashchange", render);
  // page changes slide: a deeper page comes in from the right, going back slides the other way, side-by-side pages fade
  let lastHash = null, navSeq = 0;
  const STUDENT_TABS = ["/my", "/practice", "/account"];
  function pageDir(from, to) {
    if (from == null || from === to || /^\/exam\//.test(from) || /^\/exam\//.test(to)) return "none"; // the exam screen stays still
    const parts = x => x.split("?")[0].split("/").filter(Boolean), a = parts(from), b = parts(to);
    if (STUDENT_TABS.includes(from) && STUDENT_TABS.includes(to)) return "tab";
    if (a.length <= 1 && b.length <= 1) return "tab";
    if (a[0] !== b[0]) return b.length > a.length ? "fwd" : "tab";
    return b.length > a.length ? "fwd" : b.length < a.length ? "back" : "fwd";
  }
  const smooth = dir => dir !== "none" && !calm() && !document.body.classList.contains("exam-mode") && !document.body.classList.contains("print-mode") && !document.hidden;
  // parts of a page that load a moment later (lists, charts, cards) fade in instead of popping in
  function fadeArrivals(view, seq) {
    if (typeof view.animate !== "function") return;
    const until = Date.now() + 5000;
    const ob = new MutationObserver(recs => {
      if (seq !== navSeq || Date.now() > until || document.body.classList.contains("exam-mode")) { ob.disconnect(); return; }
      const byParent = new Map();
      for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && n.isConnected && !n.classList.contains("sk-page")) {
        if (!byParent.has(n.parentNode)) byParent.set(n.parentNode, []);
        byParent.get(n.parentNode).push(n);
      }
      byParent.forEach((kids, parent) => {
        const els = kids.length > 4 && parent !== view && parent.animate ? [parent] : kids;
        els.forEach(el => { try { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" }); } catch (e) { /* fine */ } });
      });
    });
    ob.observe(view, { childList: true, subtree: true });
  }
  // the new page arrives: from the right going deeper, from the left going back, a short rise between tabs
  function easeIn(el, how) {
    try {
      if (typeof el.animate !== "function") return;
      const from = how === "fwd" ? "translateX(24px)" : how === "back" ? "translateX(-24px)" : how === "soft" ? "none" : "translateY(8px)";
      el.animate([{ opacity: how === "soft" ? .4 : 0, transform: from }, { opacity: 1, transform: "none" }],
        { duration: how === "soft" ? 180 : 280, easing: "cubic-bezier(.16,1,.3,1)" });
    } catch (e) { /* only decoration */ }
  }
  // grey placeholder shapes while a page loads
  function skeleton() {
    const bar = (w, hh = 14) => h("i", { class: "sk", style: `width:${w};height:${hh}px` });
    return h("div", { class: "sk-page", "aria-busy": "true", "aria-label": "Loading" },
      h("div", { class: "sk-head" }, bar("38%", 26), bar("24%")),
      h("div", { class: "sk-tiles" }, ...[0, 1, 2].map(() => h("div", { class: "sk-card" }, bar("40%", 22), bar("60%")))),
      h("div", { class: "sk-card" }, bar("30%", 18), bar("100%"), bar("92%"), bar("96%"), bar("70%")));
  }
  // score tiles count up briefly when a page opens
  const calm = () => window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  function countUp(root) {
    if (calm() || document.body.classList.contains("exam-mode")) return;
    for (const b of root.querySelectorAll(".stats .stat > b")) {
      if (b.children.length) continue;
      const m = /^(\D{0,2})(\d{1,6}(?:\.\d+)?)(.*)$/.exec(b.textContent.trim()); if (!m) continue;
      const end = parseFloat(m[2]), dec = (m[2].split(".")[1] || "").length, t0 = performance.now(), dur = 650;
      if (!end) continue;
      const tick = now => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
        b.textContent = m[1] + (end * e).toFixed(dec) + m[3]; if (k < 1 && b.isConnected) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }
  }
  // ---- the frame: a side menu on wide screens, a top bar with a slide-in menu on narrow ones (students get tabs at the bottom)
  const NAV_ICON = {
    home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
    tests: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
    analysis: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
    students: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.5 3.3-5.5 6.5-5.5s5.9 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.2 2.5 3.5 5.2"/>',
    bank: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5M8 7h7"/>',
    structure: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-2h12v2"/>',
    admins: '<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    account: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.4-6 8-6s7 2 8 6"/>',
    results: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    mistakes: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
    practice: '<path d="M14 4l6 6L9 21H3v-6z"/><path d="M12 6l6 6"/>',
    attendance: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/><path d="m8.5 14.5 2.5 2.5 4.5-5"/>',
    plan: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4M7 13h4M7 17h7M14 13h3"/>',
    material: '<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6"/><path d="M9 13h7M9 17h5"/>',
    enquiry: '<path d="M4 4h16v12H8l-4 4z"/><path d="M8 9h8M8 12h5"/>',
    retry: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    concepts: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5l2.2 2.2 4.3-4.4"/>',
  };
  const navIcon = k => h("span", { class: "nav-ic", "aria-hidden": "true", html: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${NAV_ICON[k]}</svg>` });
  const initials = s => String(s || "?").trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
  let brandLoaded = false;
  async function loadBrand() {
    if (brandLoaded) return; brandLoaded = true;
    let b = {}; try { b = await GET("/api/brand"); } catch (e) { /* default look */ }
    const name = (b.institute || "").trim();
    $("#brand-name").textContent = name ? name.split(/[,(]/)[0].trim().slice(0, 28) : "Test Portal";
    $("#brand-sub").textContent = "Test Portal";
    $("#brand-sub").hidden = !name;
    if (name) { const short = name.split(/[,(]/)[0].trim(); document.title = `${short} Test Portal`; document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", short.slice(0, 24)); }
    show($("#brand-logo"), b.logo ? h("img", { src: b.logo, alt: "" }) : h("span", {}, initials(name || "Test Portal").slice(0, 1)));
  }
  function setMenu(open) {
    document.body.classList.toggle("menu-open", open);
    $("#menu-btn").setAttribute("aria-expanded", String(open));
    $("#scrim").hidden = !open;
    if (open) { const first = $("#nav a.on") || $("#nav a"); if (first) first.focus({ preventScroll: true }); }
  }
  $("#menu-btn").addEventListener("click", () => setMenu(!document.body.classList.contains("menu-open")));
  $("#scrim").addEventListener("click", () => setMenu(false));
  addEventListener("keydown", e => { if (e.key === "Escape" && document.body.classList.contains("menu-open")) setMenu(false); });
  // students' bottom tabs: one highlight that glides to the tab in use
  function placeGlow() {
    const nav = $("#nav"), g = nav && nav.querySelector(".nav-glow"), ic = nav && nav.querySelector("a.on .nav-ic");
    if (!g) return;
    if (!ic || !ic.offsetWidth) { g.style.opacity = "0"; return; }
    const n = nav.getBoundingClientRect(), r = ic.getBoundingClientRect();
    g.style.width = r.width + "px"; g.style.height = r.height + "px"; g.style.opacity = "1";
    g.style.transform = `translate(${r.left - n.left}px, ${r.top - n.top}px)`;
    if (nav.classList.contains("still")) requestAnimationFrame(() => requestAnimationFrame(() => nav.classList.remove("still")));
  }
  addEventListener("resize", () => { const nav = $("#nav"); if (nav) { nav.classList.add("still"); placeGlow(); } });
  function drawBar(hash) {
    $("#bar").hidden = false;
    const me = state.me, student = me.role === "student";
    document.body.classList.toggle("role-student", student);
    document.body.classList.toggle("role-admin", !student);
    setMenu(false);
    loadBrand();
    const items = student ? [["#/my", "Results", "results"], ["#/planner", "Planner", "plan"], ["#/practice", "Practice", "practice"], ["#/account", "Account", "account"]]
      : [["#/", "Home", "home"], ["#/tests", "Tests", "tests"], ["#/dashboard", "Analysis", "analysis"], ["#/attendance", "Attendance", "attendance"], ["#/plan", "Year plan", "plan"], ["#/material", "Material & DPP", "material"], ["#/students", "Students", "students"], ["#/enquiries", "Enquiries", "enquiry"],
        ...(me.role === "central" ? [["#/bank", "Question bank", "bank"], ["#/structure", `${LB.Zones} & batches`, "structure"], ["#/admins", "Admins", "admins"]] : [["#/structure", `${LB.Campuses} & batches`, "structure"]]),
        ["#/account", "Account", "account"]];
    const isOn = href => "#" + hash === href || (href !== "#/" && ("#" + hash).startsWith(href)) || (href === "#/dashboard" && (hash.startsWith("/readiness") || hash.startsWith("/practice-analysis"))) || (href === "#/practice" && hash.startsWith("/mistakes")) || (href === "#/planner" && hash.startsWith("/dpp/"));
    const nav = $("#nav"), key = me.role + "|" + items.map(x => x[0]).join(",");
    if (nav.dataset.key !== key) {
      // the menu is built once; later page changes only move the highlight, so it can glide instead of being rebuilt
      const head = h("div", { class: "drawer-head" }, h("span", {}, "Menu"),
        h("button", { class: "drawer-close", type: "button", "aria-label": "Close menu", onclick: () => { setMenu(false); $("#menu-btn").focus(); },
          html: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>' }));
      nav.replaceChildren(head, h("i", { class: "nav-glow", "aria-hidden": "true" }), ...items.map(([href, t, ic], i) =>
        h("a", { href, style: `--i:${i}`, onclick: () => setMenu(false) }, navIcon(ic), h("span", {}, t))));
      nav.dataset.key = key; nav.classList.add("still");
    }
    nav.querySelectorAll("a").forEach(a => { const on = isOn(a.getAttribute("href")); a.classList.toggle("on", on); if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    placeGlow();
    const place = me.role === "zone" ? me.zone : me.role === "campus" ? me.campus : student ? `Roll ${me.roll}` : "";
    $("#who").textContent = me.name || me.username;
    $("#who-role").textContent = [ROLE[me.role], place].filter(Boolean).join(" · ");
    $("#avatar").textContent = initials(me.name || me.username);
    syncInstall();
  }
  // ---- install as an app (Android/desktop Chrome: install prompt; iPhone: Share > Add to Home Screen)
  let installEvt = null;
  const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const syncInstall = () => document.querySelectorAll(".install-btn, #install").forEach(b => (b.hidden = !installEvt || standalone()));
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; syncInstall(); });
  addEventListener("appinstalled", () => { installEvt = null; syncInstall(); toast("Installed. Open Test Portal from your home screen."); });
  async function doInstall() { if (!installEvt) return; installEvt.prompt(); try { await installEvt.userChoice; } catch (e) { /* closed */ } installEvt = null; syncInstall(); }
  $("#install").addEventListener("click", doInstall);
  function installHint() {
    if (standalone()) return null;
    if (installEvt) return h("div", { class: "card", style: "border-left:4px solid var(--gold)" }, h("b", {}, "Get the app"),
      h("p", { class: "small", style: "margin:0" }, "Install Test Portal on this phone to open your results in one tap."),
      h("div", {}, h("button", { class: "btn gold small install-btn", type: "button", onclick: doInstall }, "Install app")));
    let hidden = false; try { hidden = localStorage.getItem("tp-ios-hint") === "off"; } catch (e) { /* storage off */ }
    if (isIOS && !hidden) {
      const card = h("div", { class: "card", style: "border-left:4px solid var(--gold)" }, h("b", {}, "Add to your home screen"),
        h("p", { class: "small", style: "margin:0" }, "In Safari, tap the Share button (square with an arrow), then Add to Home Screen. Test Portal then opens like an app."),
        h("div", {}, h("button", { class: "link small", type: "button", onclick: () => { try { localStorage.setItem("tp-ios-hint", "off"); } catch (e) { /* off */ } card.remove(); } }, "Don't show again")));
      return card;
    }
    return null;
  }
  // logging out reloads the page, so nothing of this account stays on a shared phone; if the server can't be reached, say so
  $("#logout").addEventListener("click", async () => {
    try { await POST("/api/logout"); } catch (e) { alert("Could not log out. Check the internet connection and try again."); return; }
    state.me = null; state.s = null; location.replace("/#/login"); location.reload();
  });

  // ================================================================ login
  function loginView(view) {
    const u = h("input", { id: "login-user", autocomplete: "username", required: true });
    const p = h("input", { id: "login-pass", type: "password", autocomplete: "current-password", required: true });
    const err = h("p", { class: "err small" });
    const eye = h("button", { class: "eye", type: "button", "aria-label": "Show password", html: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 5C6.5 5 2.7 9.3 1.5 12c1.2 2.7 5 7 10.5 7s9.3-4.3 10.5-7C21.3 9.3 17.5 5 12 5zm0 11.5A4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 0 1 0 9zm0-7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"/></svg>', onclick: () => { const show = p.type === "password"; p.type = show ? "text" : "password"; eye.setAttribute("aria-label", show ? "Hide password" : "Show password"); eye.classList.toggle("on", show); } });
    const brandBox = h("div", { class: "login-brand" }, h("h1", {}, "Test Portal"));
    GET("/api/brand").then(b => { if (b.institute) document.title = `${b.institute.split(/[,(]/)[0].trim()} Test Portal`; if (b.logo || b.institute) show(brandBox, b.logo ? h("img", { src: b.logo, alt: b.institute || "Logo" }) : null,
      b.institute ? h("div", { class: "login-org" }, b.institute) : null, b.tagline ? h("div", { class: "small muted" }, b.tagline) : null); }).catch(() => {});
    const form = h("form", { class: "card login", onsubmit: async e => {
      e.preventDefault(); err.textContent = "";
      try { await POST("/api/login", { username: u.value, password: p.value }); state.me = await GET("/api/me"); state.s = null; location.hash = state.me.role === "student" ? "#/my" : "#/"; }
      catch (x) { err.textContent = x.message; }
    } }, brandBox, h("div", { class: "login-subj", "aria-hidden": "true" },
        h("span", { class: "p" }, h("img", { src: "art/atom.svg", alt: "" }), "Physics"), h("span", { class: "c" }, h("img", { src: "art/flask.svg", alt: "" }), "Chemistry"),
        h("span", { class: "m" }, h("img", { src: "art/pi.svg", alt: "" }), "Maths")),
      h("p", { class: "sub", style: "text-align:center;margin:0" }, "Log in with the username and password your institute gave you."),
      field("Username / Roll number", u), h("label", { class: "f" }, "Password", h("div", { class: "pw" }, p, eye)), err, h("button", { class: "btn login-btn", type: "submit" }, "LOGIN"));
    const art = h("div", { class: "login-art", "aria-hidden": "true" }, ["atom", "pi", "wave", "flask"].map((n, i) => h("img", { src: `art/${n}.svg`, alt: "", class: `a${i + 1}` })));
    show(view, art, form);
    if (window.__previewAccounts) {
      form.append(h("div", { style: "border-top:1px solid var(--line);padding-top:12px;display:grid;gap:8px" },
        h("h3", {}, "Preview accounts"), h("p", { class: "small muted", style: "margin:0" }, "This preview runs inside your browser with demo data. Pick a role to fill in its login."),
        window.__previewAccounts.map(([label, un, pw]) => h("button", { class: "btn ghost small", type: "button", style: "text-align:left;white-space:normal", onclick: () => { u.value = un; p.value = pw; } }, `${label}  ·  ${un} / ${pw}`)),
        h("button", { class: "link small", type: "button", style: "justify-self:start", onclick: () => window.__resetPreview() }, "Reset demo data")));
    }
    const hint = installHint(); if (hint) { hint.classList.add("login"); hint.style.marginTop = "12px"; view.append(hint); }
    u.focus();
  }

  // ================================================================ home (admins)
  route(/^\/$/, async view => {
    const [o, tests] = await Promise.all([GET("/api/overview"), GET("/api/tests"), structure(true)]);
    const me = state.me;
    const tile = (n, label, ic, tone) => n == null ? null : h("div", { class: "stat si " + (tone || "") }, h("span", { class: "si-ic" }, navIcon(ic)), h("b", {}, n), h("span", {}, label));
    show(view,
      h("section", { class: "hero" }, h("div", { class: "hero-id" }, h("span", { class: "hero-av" }, initials(me.name || me.username)),
          h("div", {}, h("p", { class: "hero-hi" }, greeting()), h("h1", {}, me.name || me.username),
            h("p", { class: "hero-sub" }, me.role === "central" ? `You can see every ${LB.zone}, ${LB.campus} and batch.` : me.role === "zone" ? `You can see all ${LB.campuses} in ${me.zone} ${LB.zone}.` : `You can see ${me.campus} ${LB.campus}.`))),
        h("div", { class: "hero-actions" }, me.role === "central" ? h("a", { class: "btn gold", href: "#/tests/new" }, "+ New test") : null, h("a", { class: "btn glass", href: "#/dashboard" }, "Open analysis"))),
      o.temporary_storage ? h("div", { class: "card", style: "border-left:4px solid var(--bad)" }, h("h2", { class: "err" }, "Data is not being kept"),
        h("p", {}, "This site has no disk attached, so every student, test and mark is erased when the server restarts or updates. Fine for trying things out; attach a disk before adding real data.")) : null,
      h("div", { class: "stats" },
        tile(o.zones, `${LB.Zones}`, "structure", "t-violet"), tile(o.campuses, `${LB.Campuses}`, "home", "t-blue"), tile(o.batches, "Batches", "students", "t-teal"),
        tile(o.students, "Students", "account", "t-gold"), tile(o.tests, "Tests", "tests", "t-green"), me.role === "central" ? tile(o.questions, "Questions in bank", "bank", "t-rose") : null),
      h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Recent tests"), h("a", { href: "#/tests" }, "All tests")),
        testsTable(tests.slice(0, 8))));
  }, ["central", "zone", "campus"]);

  // exam cards: compact, clickable, with quick links (central/zone/campus)
  const tWhen = ms => { const d = new Date(ms); return [d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }).toUpperCase(),
    d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) + " '" + String(d.getFullYear()).slice(2)]; };
  function testStatus(t) {
    const online = t.mode && t.mode !== "omr", now = Date.now();
    if (online && t.opens_at && now < t.opens_at) return ["upcoming", "Upcoming"];
    if (online && t.opens_at && (!t.closes_at || now <= t.closes_at)) return ["live", "Live now"];
    if (online && t.closes_at && now > t.closes_at) return ["over", "Window closed"];
    return null;
  }
  const ICON = {
    results: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    analysis: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
    print: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    sheet: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.5 3.3-5.5 6.5-5.5s5.9 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.2 2.5 3.5 5.2"/>',
  };
  const icon = k => { const sp = document.createElement("span"); sp.className = "ic"; sp.setAttribute("aria-hidden", "true");
    sp.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg>`; return sp; };
  function examCard(t) {
    const online = t.mode && t.mode !== "omr";
    const kind = t.mode === "cbt" ? "Online" : t.mode === "both" ? "Online + OMR" : "OMR";
    const st = testStatus(t);
    const open = () => (location.hash = `#/tests/${t.id}`);
    const when = online && t.opens_at ? new Date(t.opens_at) : t.test_date ? new Date(t.test_date + "T00:00:00") : null;
    const ok = when && !isNaN(when);
    const names = t.batch_ids.map(id => { const b = batchOf(id); return b ? `${campusName(b.campus_id)} · ${b.name}` : ""; }).filter(Boolean);
    const done = online ? (t.attempt_count || 0) : t.result_count, of = t.student_count || 0;
    const pct = of ? Math.min(100, Math.round((done / of) * 100)) : 0;
    const act = (k, label, href) => h("a", { class: "ec-a", href, onclick: e => e.stopPropagation() }, icon(k), h("span", {}, label));
    const hm = ms => new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase();
    return h("article", { class: "ec " + (online ? "ec-on" : "ec-omr") + (st ? " st-" + st[0] : ""), tabindex: 0, role: "link", "aria-label": `Open ${t.name}`,
      onclick: open, onkeydown: e => { if (e.key === "Enter" && e.target === e.currentTarget) open(); } },
      h("div", { class: "ec-top" },
        h("div", { class: "ec-date" + (ok ? "" : " none") }, ok ? [h("small", {}, when.toLocaleDateString("en-IN", { month: "short" }).toUpperCase()),
          h("b", {}, when.getDate()), h("small", {}, when.toLocaleDateString("en-IN", { weekday: "short" }))] : h("b", {}, "—")),
        h("div", { class: "ec-head" },
          h("div", { class: "ec-badges" }, h("span", { class: "ec-kind" }, kind), st ? h("span", { class: "ec-st " + st[0] }, st[1]) : null,
            h("span", { class: "ec-pub " + (t.published ? "ok" : "") }, t.published ? "✓ Published" : "Draft")),
          h("b", { class: "ec-title", title: t.name }, t.name),
          h("span", { class: "ec-sub" }, h("span", { class: "mono" }, t.code), ` · ${t.linked_count ? `${t.linked_count}/` : ""}${t.questions} Qs`))),
      h("div", { class: "ec-facts" },
        online ? h("span", {}, icon("clock"), t.opens_at ? `${hm(t.opens_at)}${t.closes_at ? " – " + hm(t.closes_at) : ""}` : "No window set", h("em", {}, ` · ${t.duration} min`))
          : h("span", {}, icon("sheet"), t.sheet_title.replace(/\s*\(.*\)$/, "")),
        names.length ? h("span", { title: names.join("\n") }, icon("users"), names.length === 1 ? names[0] : `${names.length} batches`) : null),
      h("div", { class: "ec-prog" }, h("div", { class: "ec-prog-l" }, h("span", {}, online ? "Attempted" : "OMRs read"), h("b", {}, `${done}`, h("small", {}, ` / ${of}`))),
        h("div", { class: "ec-bar-t" }, h("i", { style: `width:${pct}%` }))),
      h("div", { class: "ec-foot" },
        h("span", { class: "ec-acts" }, act("results", "Results", `#/tests/${t.id}/results`), act("analysis", "Analysis", `#/tests/${t.id}/analysis`), act("print", "Print", `#/print/${t.id}`))));
  }
  function testsTable(tests) {
    if (!tests.length) return h("p", { class: "empty" }, state.me.role === "central" ? "No tests yet. Create one with New test." : `No tests for your ${LB.campuses} yet.`);
    return h("div", { class: "ecards" }, tests.map(examCard));
  }
  function testsList(tests) {
    if (!tests.length) return h("p", { class: "empty" }, "No tests match.");
    return h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Date", "Code", "Test", "Type", "Batches", "Sheets read", "Results"].map(t => h("th", {}, t)))),
      h("tbody", {}, tests.map(t => h("tr", { tabindex: 0, onclick: () => (location.hash = `#/tests/${t.id}`), onkeydown: e => e.key === "Enter" && (location.hash = `#/tests/${t.id}`) },
        h("td", {}, fmtDate(t.test_date)), h("td", { class: "mono" }, t.code), h("td", {}, t.name), h("td", {}, t.mode === "cbt" ? "Online" : t.mode === "both" ? "Online + OMR" : "OMR"),
        h("td", {}, t.batch_ids.length), h("td", { class: "num" }, `${t.result_count} / ${t.student_count}`),
        h("td", {}, h("span", { class: "pill " + (t.published ? "ok" : "") }, t.published ? "Published" : "Not published")))))));
  }

  // ================================================================ structure
  route(/^\/structure$/, async view => {
    const s = await structure(true);
    const central = state.me.role === "central";
    const box = h("div", { class: "st-zones" }), tiles = h("div", { class: "stats" }), logBox = h("div");
    const q = h("input", { id: "st-find", type: "search", placeholder: `Find a ${LB.campus} or batch`, "aria-label": `Find a ${LB.campus} or batch` });
    const plural = (n, w, ws) => `${n} ${n === 1 ? w : ws || w + "s"}`;
    const zoneStats = z => { const cs = s.campuses.filter(c => c.zone_id === z.id), bs = s.batches.filter(b => cs.some(c => c.id === b.campus_id));
      return { cs, bs, students: cs.reduce((a, c) => a + (c.students || 0), 0) }; };
    // "⋯" menu: rename / remove live here, away from one-tap reach
    function more(label, items) {
      const menu = h("div", { class: "more-menu", role: "menu", hidden: true }, items.map(([t, fn, danger]) => h("button", { type: "button", role: "menuitem", class: danger ? "danger" : "", onclick: () => { close(); fn(); } }, t)));
      const btn = h("button", { class: "more-btn", type: "button", "aria-label": `More for ${label}`, "aria-haspopup": "menu", "aria-expanded": "false", onclick: e => { e.stopPropagation(); menu.hidden ? open() : close(); } },
        h("span", { "aria-hidden": "true" }, "⋯"));
      const outside = e => { if (!wrap.contains(e.target)) close(); }, esc = e => { if (e.key === "Escape") { close(); btn.focus(); } };
      function open() { document.querySelectorAll(".more-menu").forEach(m => (m.hidden = true)); menu.hidden = false; btn.setAttribute("aria-expanded", "true"); document.addEventListener("click", outside); document.addEventListener("keydown", esc); }
      function close() { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); document.removeEventListener("click", outside); document.removeEventListener("keydown", esc); }
      const wrap = h("div", { class: "more" }, btn, menu);
      return wrap;
    }
    const draw = () => {
      const f = q.value.trim().toLowerCase();
      const allStudents = s.campuses.reduce((a, c) => a + (c.students || 0), 0);
      const zonesR = s.zones.filter(z => !z.online), campusesR = s.campuses.filter(c => !c.online);
      show(tiles, ...[[zonesR.length, `${LB.Zones}`, "structure", "t-violet"], [campusesR.length, `${LB.Campuses}`, "home", "t-blue"], [s.batches.length, "Batches", "students", "t-teal"], [allStudents, "Students", "account", "t-gold"]]
        .map(([n, l, ic, t]) => h("div", { class: "stat si " + t }, h("span", { class: "si-ic" }, navIcon(ic)), h("b", {}, n), h("span", {}, l))));
      drawTypes();
      const onl = drawOnline(f);
      if (!zonesR.length) { show(box, ...[onl, h("div", { class: "card" }, h("p", { class: "empty" }, central ? `No ${LB.zones} yet. Use Add ${LB.zone} to create the first one.` : onl ? `No ${LB.zones} assigned to you.` : "Nothing assigned to you yet."))].filter(Boolean)); return; }
      const shown = zonesR.map(z => {
        const { cs, bs, students } = zoneStats(z);
        const campusCards = cs.map(c => {
          const cb = s.batches.filter(b => b.campus_id === c.id);
          const hit = !f || z.name.toLowerCase().includes(f) || c.name.toLowerCase().includes(f) || cb.some(b => b.name.toLowerCase().includes(f));
          if (!hit) return null;
          const groups = ["11", "12", "Dropper"].map(l => [l, cb.filter(b => b.level === l)]).filter(([, l]) => l.length);
          return h("div", { class: "st-campus" },
            h("div", { class: "st-campus-h" }, h("div", { class: "st-campus-t" }, h("b", {}, c.name, " ", c.code ? h("span", { class: "st-code", title: `${LB.Campus} code` }, c.code) : h("span", { class: "st-code none" }, "no code")),
                h("span", { class: "small muted" }, `${plural(c.students || 0, "student")} · ${plural(cb.length, "batch", "batches")}`)),
              central ? more(c.name, [[`Edit ${LB.campus} (name, code)`, () => campusBox(z, c)], [`Remove ${LB.campus}…`, () => removeBox("campus", c.id), true]]) : null),
            groups.length ? groups.map(([l, list]) => h("div", { class: "st-level" }, h("span", { class: "st-lv lv-" + l }, LEVEL[l]),
              h("div", { class: "st-batches" }, list.map(b => h("span", { class: "st-batch" + (f && b.name.toLowerCase().includes(f) ? " hit" : "") },
                h("a", { href: `#/students?batch=${b.id}`, title: `Students in ${b.name}` }, h("b", {}, b.name), h("span", {}, b.students || 0)),
                central ? h("button", { type: "button", class: "st-edit", "aria-label": `Edit batch ${b.name}`, title: "Edit batch", onclick: () => batchBox(c, b) }, "✎") : null)))))
              : h("p", { class: "small muted", style: "margin:0" }, "No batches yet."),
            central ? h("button", { class: "st-add", type: "button", onclick: () => manyBox(z, c) }, "+ Add batches") : null);
        }).filter(Boolean);
        if (f && !campusCards.length && !z.name.toLowerCase().includes(f)) return null;
        return h("section", { class: "st-zone" },
          h("header", { class: "st-zone-h" }, h("span", { class: "si-ic t-violet" }, navIcon("structure")),
            h("div", { class: "st-zone-t" }, h("h2", {}, z.name), h("span", { class: "small muted" }, `${plural(cs.length, LB.campus, LB.campuses)} · ${plural(bs.length, "batch", "batches")} · ${plural(students, "student")}`)),
            central ? h("button", { class: "btn small ghost", type: "button", onclick: () => campusBox(z) }, `+ ${LB.Campus}`) : null,
            central ? more(z.name, [[`Rename ${LB.zone}`, () => nameBox(`Rename ${LB.zone}`, z.name, n => PATCH(`/api/zones/${z.id}`, { name: n }))], [`Remove ${LB.zone}…`, () => removeBox("zone", z.id), true]]) : null),
          campusCards.length ? h("div", { class: "st-campuses" }, campusCards) : h("p", { class: "small muted", style: "margin:0" }, `No ${LB.campuses} yet.`));
      }).filter(Boolean);
      show(box, ...[onl, ...(shown.length ? shown : onl && f ? [] : [h("div", { class: "card" }, h("p", { class: "empty" }, "Nothing matches that name."))])].filter(Boolean));
    };
    // ---- online batches: no region or centre, run straight from the central team
    const onlineCampus = () => s.campuses.find(c => c.online);
    function batchChips(cb, f, c) {
      const groups = ["11", "12", "Dropper"].map(l => [l, cb.filter(b => b.level === l)]).filter(([, l]) => l.length);
      return groups.map(([l, list]) => h("div", { class: "st-level" }, h("span", { class: "st-lv lv-" + l }, LEVEL[l]),
        h("div", { class: "st-batches" }, list.map(b => h("span", { class: "st-batch" + (f && b.name.toLowerCase().includes(f) ? " hit" : "") },
          h("a", { href: `#/students?batch=${b.id}`, title: `Students in ${b.name}` }, h("b", {}, b.name), h("span", {}, b.students || 0)),
          central ? h("button", { type: "button", class: "st-edit", "aria-label": `Edit batch ${b.name}`, title: "Edit batch", onclick: () => batchBox(c, b) }, "✎") : null)))));
    }
    async function addOnline() {
      let c = onlineCampus();
      if (!c) { try { await POST("/api/online"); Object.assign(s, await structure(true)); c = onlineCampus(); } catch (e) { toast(e.message); return; } }
      if ((s.types || []).length) manyBox(null, c); else batchBox(c);
    }
    function drawOnline(f) {
      const c = onlineCampus();
      if (!central && !c) return null;
      const cb = c ? s.batches.filter(b => b.campus_id === c.id) : [];
      if (f && !"online".includes(f) && !cb.some(b => b.name.toLowerCase().includes(f))) return null;
      const students = c ? c.students || 0 : 0;
      return h("section", { class: "st-zone st-online" },
        h("header", { class: "st-zone-h" }, h("span", { class: "si-ic t-teal" }, navIcon("students")),
          h("div", { class: "st-zone-t" }, h("h2", {}, "Online batches"),
            h("span", { class: "small muted" }, c ? `Run by the central team, no ${LB.zone} or ${LB.campus} · ${plural(cb.length, "batch", "batches")} · ${plural(students, "student")}` : `For students who study online. They sit straight under the central team, with no ${LB.zone} or ${LB.campus}.`)),
          central ? h("button", { class: "btn small ghost", type: "button", onclick: addOnline }, "+ Online batches") : null,
          central && c ? more("Online batches", [[`Change batch code start (${c.code || "none"})`, () => campusBox(null, c)]]) : null),
        cb.length ? h("div", { class: "st-campus st-online-b" }, batchChips(cb, f, c))
          : h("p", { class: "small muted", style: "margin:0" }, central ? "No online batches yet. Use + Online batches to add them." : "No online batches yet."));
    }
    async function drawLog() {
      if (!central) return;
      let rows = []; try { rows = await GET("/api/structure/log"); } catch (e) { return; }
      show(logBox, rows.length ? h("details", { class: "card st-log" }, h("summary", {}, h("b", {}, "Recent changes"), h("span", { class: "small muted" }, ` · last ${rows.length}`)),
        h("ul", {}, rows.map(r => h("li", {}, h("span", { class: "small muted" }, new Date(r.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })),
          h("span", {}, h("b", {}, r.action), ` · ${r.detail}`), h("span", { class: "small muted" }, `by ${r.who}`))))) : null);
    }
    async function act(fn) { try { await fn(); Object.assign(s, await structure(true)); draw(); drawLog(); } catch (e) { toast(e.message); } }
    function nameBox(title, val, save) {
      modal((b, close) => {
        const i = h("input", { id: "name-box", value: val, maxlength: 80 });
        const err = h("p", { class: "err small" });
        b.append(h("form", { class: "card", style: "border:0;padding:0;box-shadow:none", onsubmit: async e => { e.preventDefault(); try { await save(i.value); close(); act(async () => {}); } catch (x) { err.textContent = x.message; } } },
          h("h2", {}, title), field("Name", i), err, h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
        setTimeout(() => i.focus(), 50);
      });
    }
    // removing: first show what still depends on it; when nothing does, ask for the exact name and the admin's password
    async function removeBox(kind, id) {
      let c; try { c = await GET(`/api/structure/${kind}/${id}/check`); } catch (e) { toast(e.message); return; }
      const what = { zone: LB.zone, campus: LB.campus, batch: "batch" }[kind], typeName = kind === "batch" ? c.name.replace(/ \(.*\)$/, "") : c.name;
      modal((b, close) => {
        if (c.blockers.length) {
          b.append(h("div", { class: "danger-box" }, h("h2", {}, `${c.name} can't be removed yet`),
            h("ul", {}, c.blockers.map(x => h("li", {}, x))),
            h("p", { class: "small muted", style: "margin:0" }, `This protects marks and accounts: a ${what} can be removed only when nothing is attached to it.`),
            h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: close }, "OK"))));
          return;
        }
        const nm = h("input", { id: "rm-name", autocomplete: "off", spellcheck: "false", placeholder: typeName });
        const pw = h("input", { id: "rm-pass", type: "password", autocomplete: "current-password" });
        const err = h("p", { class: "err small" });
        const go = h("button", { class: "btn danger-solid", type: "submit", disabled: true }, `Remove ${what}`);
        const check = () => (go.disabled = nm.value.trim().toLowerCase() !== typeName.trim().toLowerCase() || !pw.value);
        nm.oninput = check; pw.oninput = check;
        b.append(h("form", { class: "danger-box", onsubmit: async e => { e.preventDefault(); go.disabled = true; err.textContent = "";
            try { await POST(`/api/structure/${kind}/${id}/remove`, { confirm: nm.value, password: pw.value }); close(); toast(`${c.name} removed`); act(async () => {}); }
            catch (x) { err.textContent = x.message; check(); } } },
          h("h2", {}, `Remove ${c.name}?`),
          h("p", { style: "margin:0" }, `This removes the ${what} for good. It can't be undone.`),
          field(h("span", {}, "Type ", h("b", { class: "mono" }, typeName), " to confirm"), nm),
          field("Your password", pw, "The password you log in with"), err,
          h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
        setTimeout(() => nm.focus(), 50);
      });
    }
    function batchBox(c, bt) {
      modal((b, close) => {
        const n = h("input", { id: "batch-name", value: bt ? bt.name : "", maxlength: 60, placeholder: "e.g. JP-2" });
        const l = h("select", { id: "batch-level" }, ["11", "12", "Dropper"].map(v => h("option", { value: v, selected: bt && bt.level === v }, LEVEL[v])));
        const y = h("input", { id: "batch-year", value: bt ? bt.year : "", maxlength: 20, placeholder: "e.g. 2026-27" });
        const err = h("p", { class: "err small" });
        b.append(h("form", { onsubmit: async e => { e.preventDefault();
            try { bt ? await PATCH(`/api/batches/${bt.id}`, { name: n.value, level: l.value, year: y.value }) : await POST("/api/batches", { campus_id: c.id, name: n.value, level: l.value, year: y.value }); close(); act(async () => {}); }
            catch (x) { err.textContent = x.message; } }, style: "display:grid;gap:12px" },
          h("h2", {}, bt ? `Edit batch ${bt.name}` : c.online ? "New online batch" : `New batch in ${c.name}`), field("Batch name", n), field("Class", l), field("Academic year", y, "Optional"), err,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel")),
          bt ? h("div", { class: "danger-zone" }, h("span", { class: "small muted" }, "Remove this batch only if it was made by mistake."),
            h("button", { class: "link danger-link", type: "button", onclick: () => { close(); removeBox("batch", bt.id); } }, "Remove batch…")) : null));
      });
    }
    // ---- batch types (JB, JP, ...), campus codes and batch codes (MB + JB + 1 = MBJB1)
    const typesBox = h("div");
    const typeOf = id => (s.types || []).find(t => t.id === id);
    function drawTypes() {
      if (!central) return;
      const ts = s.types || [];
      show(typesBox, h("section", { class: "card st-types" },
        h("div", { class: "head" }, h("div", {}, h("h2", {}, "Batch types"), h("p", { class: "small muted", style: "margin:0" }, `Institute-wide groups. A ${LB.campus} makes its batches from these: ${LB.campus} code + type + number, e.g. MB + JB + 1 = MBJB1.`)),
          h("div", { class: "row shrink" }, h("button", { class: "btn small ghost", type: "button", onclick: () => typeBox() }, "+ Batch type"),
            ts.some(t => t.next_id) ? h("button", { class: "btn small", type: "button", onclick: yearBox }, "New academic year…") : null)),
        ts.length ? h("div", { class: "st-tchips" }, ts.map(t => h("button", { type: "button", class: "st-tchip", onclick: () => typeBox(t), "aria-label": `Edit batch type ${t.code}` },
          h("b", {}, t.code), h("span", {}, [t.name, LEVEL[t.level]].filter(Boolean).join(" · ")),
          h("span", { class: "st-next" }, t.next_id ? `next year → ${(typeOf(t.next_id) || {}).code || "?"}` : "passes out")))) : h("p", { class: "small muted" }, "No batch types yet. Add JB, JP and the others.")));
    }
    function typeBox(t) {
      modal((b, close) => {
        const code = h("input", { id: "bt-code", value: t ? t.code : "", maxlength: 6, class: "mono", placeholder: "e.g. JB", disabled: !!t, style: "text-transform:uppercase" });
        const nm = h("input", { id: "bt-name", value: t ? t.name : "", maxlength: 60, placeholder: "e.g. JEE 11th" });
        const lv = h("select", { id: "bt-level" }, ["11", "12", "Dropper"].map(v => h("option", { value: v, selected: t && t.level === v }, LEVEL[v])));
        const nx = h("select", { id: "bt-next" }, h("option", { value: "" }, "Passes out (no next year)"),
          (s.types || []).filter(x => !t || x.id !== t.id).map(x => h("option", { value: x.id, selected: t && t.next_id === x.id }, `Becomes ${x.code}${x.name ? " · " + x.name : ""}`)));
        const err = h("p", { class: "err small" });
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => { e.preventDefault(); err.textContent = "";
            try {
              if (t) await PATCH(`/api/batch-types/${t.id}`, { name: nm.value, level: lv.value, next_id: nx.value || null });
              else { const r = await POST("/api/batch-types", { code: code.value, name: nm.value, level: lv.value }); if (nx.value) await PATCH(`/api/batch-types/${r.id}`, { name: nm.value, level: lv.value, next_id: nx.value }); }
              close(); act(async () => {});
            } catch (x) { err.textContent = x.message; } } },
          h("h2", {}, t ? `Batch type ${t.code}` : "New batch type"),
          field("Code", code, t ? "The code can't change once made" : "1–6 letters, e.g. JB, JP, MB, MP, UB"), field("Description", nm, "Optional"), field("Class", lv),
          field("Next academic year", nx, "Used by New academic year: e.g. JB batches become JP batches."), err,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel")),
          t ? h("div", { class: "danger-zone" }, h("span", { class: "small muted" }, "Only a type with no batches can be removed."),
            h("button", { class: "link danger-link", type: "button", onclick: async () => { try { await DEL(`/api/batch-types/${t.id}`); close(); toast(`${t.code} removed`); act(async () => {}); } catch (x) { err.textContent = x.message; } } }, "Remove type")) : null));
        setTimeout(() => (t ? nm : code).focus(), 50);
      });
    }
    function campusBox(z, c) {
      modal((b, close) => {
        const nm = h("input", { id: "cp-name", value: c ? c.name : "", maxlength: 80, placeholder: "e.g. Madhapur Main", disabled: !!(c && c.online) });
        const cd = h("input", { id: "cp-code", value: c ? c.code : "", maxlength: 6, class: "mono", placeholder: "e.g. MB", style: "text-transform:uppercase" });
        const nb = c ? s.batches.filter(x => x.campus_id === c.id && x.type_id).length : 0;
        const err = h("p", { class: "err small" });
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => { e.preventDefault(); err.textContent = "";
            try { c ? await PATCH(`/api/campuses/${c.id}`, { name: nm.value, code: cd.value }) : await POST("/api/campuses", { zone_id: z.id, name: nm.value, code: cd.value }); close(); act(async () => {}); }
            catch (x) { err.textContent = x.message; } } },
          h("h2", {}, c && c.online ? "Online batch codes" : c ? `Edit ${c.name}` : `New ${LB.campus} in ${z.name}`), c && c.online ? null : field(`${LB.Campus} name`, nm),
          c && c.online ? field("Batch code start", cd, `1–6 letters or digits, unique. Online batches made from a batch type start with it (${c.code || "ON"} + JB + 1 = ${c.code || "ON"}JB1).` + (nb ? ` Changing it renames the ${nb} online batch codes too.` : ""))
            : field(`${LB.Campus} code`, cd, `1–6 letters or digits, unique. Starts every batch code of this ${LB.campus} (MB → MBJB1).` + (nb ? ` Changing it renames this ${LB.campus}'s ${nb} batch codes too.` : "")), err,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
        setTimeout(() => nm.focus(), 50);
      });
    }
    // several batches of one type at once: tick 1, 2, 3 -> MBJB1, MBJB2, MBJB3
    function manyBox(z, c) {
      if (!c.code) { toast(`Give this ${LB.campus} a code first`); campusBox(z, c); return; }
      if (!(s.types || []).length) { toast("Add batch types first (JB, JP, …)"); typeBox(); return; }
      modal((b, close) => {
        const ty = h("select", { id: "mb-type" }, s.types.map(t => h("option", { value: t.id }, `${t.code}${t.name ? " · " + t.name : ""} (${LEVEL[t.level]})`)));
        const yr = h("input", { id: "mb-year", maxlength: 20, placeholder: "e.g. 2026-27" });
        const grid = h("div", { class: "mb-grid" }), prev = h("p", { class: "small mb-prev" }), err = h("p", { class: "err small" });
        const pick = new Set();
        const drawGrid = () => {
          const t = typeOf(Number(ty.value)), have = new Set(s.batches.filter(x => x.campus_id === c.id && x.type_id === t.id).map(x => x.section));
          for (const n of [...pick]) if (have.has(n)) pick.delete(n);
          const top = Math.max(12, ...have, ...pick);
          grid.replaceChildren(...Array.from({ length: top }, (_, i) => i + 1).map(n => h("label", { class: "mb-n" + (have.has(n) ? " have" : "") },
            h("input", { type: "checkbox", checked: have.has(n) || pick.has(n), disabled: have.has(n), onchange: e => { e.target.checked ? pick.add(n) : pick.delete(n); drawPrev(); } }),
            h("span", { class: "mono" }, `${c.code}${t.code}${n}`))));
          drawPrev();
        };
        const drawPrev = () => { const t = typeOf(Number(ty.value)), list = [...pick].sort((a, x) => a - x).map(n => `${c.code}${t.code}${n}`);
          prev.textContent = list.length ? `Will add ${list.length}: ${list.join(", ")}` : "Tick the batch numbers to add. Greyed ones already exist."; };
        ty.onchange = drawGrid; drawGrid();
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => { e.preventDefault(); err.textContent = "";
            try { const r = await POST("/api/batches/many", { campus_id: c.id, type_id: Number(ty.value), sections: [...pick], year: yr.value });
              close(); toast(r.made.length ? `Added ${r.made.join(", ")}` : "Nothing new to add"); act(async () => {}); }
            catch (x) { err.textContent = x.message; } } },
          h("h2", {}, c.online ? "Add online batches" : `Add batches to ${c.name}`), field("Batch type", ty), h("div", {}, h("b", { class: "small" }, "Batch numbers"), grid), prev,
          field("Academic year", yr, "Optional"), err,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Add batches"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"),
            h("span", { style: "flex:1" }), h("button", { class: "link small", type: "button", onclick: () => { close(); batchBox(c); } }, "Other batch with its own name…"))));
      });
    }
    // one click at the start of the year: JB batches become JP, finishing batches are kept as passed out
    async function yearBox() {
      let p; try { p = await GET("/api/year-end"); } catch (e) { toast(e.message); return; }
      modal((b, close) => {
        const pw = h("input", { id: "ye-pass", type: "password", autocomplete: "current-password" }), err = h("p", { class: "err small" });
        const go = h("button", { class: "btn danger-solid", type: "submit", disabled: true }, "Move everyone to next year");
        pw.oninput = () => (go.disabled = !pw.value);
        const list = (title, rows, note) => rows.length ? h("details", { class: "ye-list", open: rows.length <= 12 }, h("summary", {}, h("b", {}, `${title} (${rows.filter(r => !r.skip).length})`), note ? h("span", { class: "small muted" }, " · " + note) : null),
          h("ul", {}, rows.map(r => h("li", { class: r.skip ? "skip" : "" }, h("span", { class: "mono" }, r.from), " → ", h("span", { class: "mono" }, r.to), h("span", { class: "small muted" }, ` · ${r.campus}`))))) : null;
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => { e.preventDefault(); go.disabled = true; err.textContent = "";
            try { const r = await POST("/api/year-end", { password: pw.value }); close(); toast(`${r.moved} batches moved up · ${r.kept} kept as passed out`); act(async () => {}); }
            catch (x) { err.textContent = x.message; go.disabled = false; } } },
          h("h2", {}, "New academic year"),
          h("p", { style: "margin:0" }, "Every batch moves to its next-year type in one step. Students, their logins and all their marks stay as they are; only the batch code and class change."),
          list("Move up", p.promote, "students go with their batch"), list("Passing out", p.out, `kept with all marks, renamed with -${p.tag}`),
          !p.promote.length && !p.out.length ? h("p", { class: "empty" }, "No batches made from batch types yet.") : null,
          p.problems.length ? h("div", { class: "danger-box" }, h("b", {}, "Will be skipped:"), h("ul", {}, p.problems.map(x => h("li", {}, x)))) : null,
          field("Your password", pw, `Asked because this changes every ${LB.campus} at once`), err,
          h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    q.oninput = draw;
    show(view, h("div", { class: "head" }, h("div", {}, h("h1", {}, central ? `${LB.Zones}, ${LB.campuses} & batches` : `${LB.Campuses} & batches`),
        h("p", { class: "sub" }, `Batches are 11th, 12th or Dropper groups inside a ${LB.campus}. Tap a batch to see its students.`)),
        central ? h("button", { class: "btn gold", type: "button", onclick: () => nameBox(`New ${LB.zone}`, "", n => POST("/api/zones", { name: n })) }, `+ Add ${LB.zone}`) : null),
      tiles, typesBox, h("div", { class: "st-find" }, q), box, logBox);
    draw(); drawLog();
  }, ["central", "zone", "campus"]);

  // ================================================================ students
  function placeFilters(onChange, init = {}) {
    const s = state.s, me = state.me;
    const zs = h("select", { id: "f-zone", "aria-label": `${LB.Zone}` }, h("option", { value: "" }, `All ${LB.zones}`), s.zones.map(z => h("option", { value: z.id, selected: String(init.zone) === String(z.id) }, z.name)));
    const cs = h("select", { id: "f-campus", "aria-label": `${LB.Campus}` });
    const bs = h("select", { id: "f-batch", "aria-label": "Batch" });
    const fill = () => {
      const zv = zs.value, cv = cs.value || String(init.campus || ""), bv = bs.value || String(init.batch || "");
      const campuses = s.campuses.filter(c => !zv || String(c.zone_id) === zv);
      cs.replaceChildren(h("option", { value: "" }, `All ${LB.campuses}`), ...campuses.map(c => h("option", { value: c.id, selected: String(c.id) === cv }, c.name)));
      const batches = s.batches.filter(b => (cs.value ? String(b.campus_id) === cs.value : campuses.some(c => c.id === b.campus_id)));
      bs.replaceChildren(h("option", { value: "" }, "All batches"), ...batches.map(b => h("option", { value: b.id, selected: String(b.id) === bv }, `${b.name} · ${LEVEL[b.level]}${cs.value ? "" : " · " + campusName(b.campus_id)}`)));
      init = {};
    };
    if (init.batch) { const b = batchOf(Number(init.batch)); if (b) { init.campus = b.campus_id; const c = s.campuses.find(x => x.id === b.campus_id); if (c) zs.value = c.zone_id; } }
    fill();
    zs.onchange = () => { cs.value = ""; bs.value = ""; fill(); onChange(); };
    cs.onchange = () => { bs.value = ""; fill(); onChange(); };
    bs.onchange = onChange;
    const els = [me.role === "central" ? zs : null, me.role !== "campus" ? cs : null, bs].filter(Boolean);
    return { els, get: () => ({ zone: zs.value, campus: cs.value, batch: bs.value }) };
  }
  route(/^\/students(?:\?batch=(\d+))?$/, async (view, batch) => {
    await structure(true);
    const central = state.me.role === "central";
    const q = h("input", { id: "f-q", placeholder: "Search name, roll or username", "aria-label": "Search" });
    const body = h("tbody");
    const count = h("span", { class: "muted small" });
    let rows = [], total = 0, ask = 0;
    const PAGE = 200;
    const more = h("button", { class: "btn small ghost", type: "button", hidden: true, onclick: () => load(true) }, "Show more");
    const filters = placeFilters(() => load(), { batch });
    let t;
    q.oninput = () => { clearTimeout(t); t = setTimeout(() => load(), 250); };
    // the list comes 200 students at a time; "Show more" adds the next 200. A reply to an older search is ignored.
    async function load(next) {
      const mine = ++ask;
      const f = filters.get();
      const p = new URLSearchParams(Object.entries({ ...f, q: q.value }).filter(([, v]) => v));
      p.set("limit", PAGE); p.set("offset", next ? rows.length : 0);
      more.disabled = true;
      let page;
      try { page = await GET("/api/students?" + p); } finally { if (mine === ask) more.disabled = false; }
      if (mine !== ask) return;
      rows = next ? rows.concat(page.rows) : page.rows; total = page.total;
      count.textContent = rows.length < total ? `Showing ${rows.length} of ${total} students` : `${total} student${total === 1 ? "" : "s"}`;
      more.hidden = rows.length >= total;
      body.replaceChildren(...(rows.length ? rows.map(s => h("tr", {},
        h("td", { class: "mono" }, s.roll), h("td", {}, s.name), h("td", { class: "mono" }, s.username), h("td", {}, batchLabel(s.batch_id)),
        h("td", {}, campusName(s.campus_id)), h("td", {}, h("span", { class: "pill " + (s.active ? "ok" : "bad") }, s.active ? "Active" : "Off")),
        h("td", {}, central ? h("button", { class: "btn small ghost", type: "button", onclick: () => studentBox(s) }, "Edit") : null)))
        : [h("tr", {}, h("td", { colspan: 7, class: "empty" }, central ? "No students here yet. Add them one by one or import an Excel sheet." : "No students here yet."))]));
    }
    function studentBox(s) {
      modal((b, close) => {
        const roll = h("input", { id: "st-roll", value: s ? s.roll : "", inputmode: "numeric", maxlength: 8 });
        const name = h("input", { id: "st-name", value: s ? s.name : "", maxlength: 80 });
        const user = h("input", { id: "st-user", value: s ? s.username : "", maxlength: 40, placeholder: "Same as roll number if left empty" });
        const pass = h("input", { id: "st-pass", value: "", placeholder: s ? "Leave empty to keep the current password" : "At least 6 characters" });
        const bsel = h("select", { id: "st-batch" }, state.s.batches.map(x => h("option", { value: x.id, selected: s ? s.batch_id === x.id : String(filters.get().batch) === String(x.id) }, batchFull(x.id) + ` (${LEVEL[x.level]})`)));
        const err = h("p", { class: "err small" });
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => {
          e.preventDefault();
          try {
            if (s) {
              const body = { name: name.value, roll: roll.value, username: user.value || roll.value, batch_id: Number(bsel.value) };
              if (pass.value) body.password = pass.value;
              await PATCH(`/api/users/${s.id}`, body);
            } else await POST("/api/students", { roll: roll.value, name: name.value, username: user.value, password: pass.value, batch_id: Number(bsel.value) });
            close(); toast(s ? "Saved" : "Student added"); load();
          } catch (x) { err.textContent = x.message; }
        } }, h("h2", {}, s ? `Edit ${s.name || s.roll}` : "Add student"), h("div", { class: "row" }, field("Roll number", roll), field("Name", name)),
          field("Batch", bsel), h("div", { class: "row" }, field("Username", user), field("Password", pass)), err,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"),
            s ? h("button", { class: "btn ghost", type: "button", onclick: async () => { await PATCH(`/api/users/${s.id}`, { active: !s.active }); close(); load(); } }, s.active ? "Turn off login" : "Turn on login") : null,
            h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    show(view, 
      h("div", { class: "head" }, h("div", {}, h("h1", {}, "Students"), h("p", { class: "sub" }, central ? "Students log in with the username and password you set here." : "Student accounts are created by the central team.")),
        central ? h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: () => importBox(load) }, "Import from Excel"),
          h("button", { class: "btn gold", type: "button", onclick: () => studentBox(null) }, "Add student")) : null),
      h("div", { class: "card" }, h("div", { class: "row" }, filters.els, q), count,
        h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Roll no.", "Name", "Username", "Batch", `${LB.Campus}`, "Login", ""].map(t => h("th", {}, t)))), body)), more));
    load();
  }, ["central", "zone", "campus"]);

  // ---- Excel import
  function importBox(after) {
    modal((b, close) => {
      const out = h("div", { style: "display:grid;gap:10px" });
      const fileIn = h("input", { id: "xl-file", type: "file", accept: ".xlsx,.xls,.csv" });
      const tmpl = h("button", { class: "link", type: "button", onclick: async () => {
        try { await need("xlsx"); } catch (x) { toast(x.message); return; }
        const ws = XLSX.utils.aoa_to_sheet([["roll", "name", LB.zone, LB.campus, "batch", "username", "password"], ["2601001", "Aarav Sharma", "Madhapur", "Madhapur Main", "JP-2", "", ""]]);
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Students");
        download("students_template.xlsx", new Blob([XLSX.write(wb, { type: "array", bookType: "xlsx" })], { type: "application/octet-stream" }));
      } }, "Download the Excel template");
      fileIn.onchange = async () => {
        out.replaceChildren(h("p", { class: "muted" }, "Reading file…"));
        try {
          await need("xlsx");
          const wb = XLSX.read(await fileIn.files[0].arrayBuffer());
          const sheetRows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: false });
          const norm = k => String(k).toLowerCase().replace(/[^a-z]/g, "");
          const rows = sheetRows.map((r, i) => {
            const o = { row: i + 2 }; for (const k in r) o[norm(k)] = String(r[k]).trim();
            return o;
          }).filter(r => r.roll || r.rollno || r.rollnumber || r.name);
          const findBatch = r => {
            const lz = LB.zone.replace(/[^a-z]/g, ""), lc = LB.campus.replace(/[^a-z]/g, "");
            const bn = (r.batch || "").toLowerCase(), cn = (r[lc] || r.campus || r.centre || r.center || r.branch || "").toLowerCase(), zn = (r[lz] || r.zone || r.region || "").toLowerCase();
            const m = state.s.batches.filter(bt => bt.name.toLowerCase() === bn && (!cn || campusName(bt.campus_id).toLowerCase() === cn)
              && (!zn || zoneName((state.s.campuses.find(c => c.id === bt.campus_id) || {}).zone_id).toLowerCase() === zn));
            return m.length === 1 ? m[0].id : null;
          };
          const prepared = rows.map(r => ({ row: r.row, roll: r.roll || r.rollno || r.rollnumber, name: r.name || r.studentname, username: r.username, password: r.password,
            batch_id: findBatch(r), _batch: r.batch, _campus: r.campus }));
          const unknown = prepared.filter(p => !p.batch_id);
          out.replaceChildren(h("p", {}, `${prepared.length} students found in the file.`));
          if (unknown.length) {
            out.append(h("p", { class: "err" }, `${unknown.length} row(s) don't match a batch in the portal. Check the ${LB.zone}, ${LB.campus} and batch names (rows ${unknown.slice(0, 8).map(u => u.row).join(", ")}${unknown.length > 8 ? "…" : ""}).`));
            return;
          }
          out.append(h("button", { class: "btn gold", type: "button", onclick: async e => {
            e.target.disabled = true; e.target.textContent = "Creating accounts…";
            try {
              const res = await POST("/api/students/bulk", { rows: prepared });
              if (!res.ok) {
                out.replaceChildren(h("p", { class: "err" }, "Nothing was imported. Fix these rows and try again:"),
                  h("div", { class: "tablebox" }, h("table", {}, h("tbody", {}, res.errors.slice(0, 200).map(x => h("tr", {}, h("td", {}, `Row ${x.row}`), h("td", { class: "wrap" }, x.error)))))));
                return;
              }
              out.replaceChildren(h("p", {}, `${res.created.length} student accounts created.`),
                h("p", { class: "small muted" }, "Download the login list now. Passwords that were left empty in the file were generated, and they can't be shown again."),
                h("button", { class: "btn", type: "button", onclick: () => download("student_logins.csv", csv([["roll", "name", "username", "password"], ...res.created.map(c => [c.roll, c.name, c.username, c.password])])) }, "Download login list"));
              after && after();
            } catch (x) { out.append(h("p", { class: "err" }, x.message)); e.target.disabled = false; e.target.textContent = "Create accounts"; }
          } }, `Create ${prepared.length} accounts`));
        } catch (x) { out.replaceChildren(h("p", { class: "err" }, "Could not read this file: " + x.message)); }
      };
      b.append(h("h2", {}, "Import students from Excel"),
        h("p", { class: "small" }, `Columns: roll, name, ${LB.zone}, ${LB.campus}, batch, and optionally username and password. ${LB.Zone}, ${LB.campus} and batch names must match the portal. For an online batch, write Online in the ${LB.zone} and ${LB.campus} columns, or leave them empty. Username defaults to the roll number; empty passwords are generated.`),
        tmpl, field("Excel or CSV file", fileIn), out, h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: close }, "Close")));
    });
  }

  // ================================================================ admins
  route(/^\/admins$/, async view => {
    await structure(true);
    const list = await GET("/api/admins");
    const placeOf = a => a.role === "zone" ? zoneName(a.zone_id) + ` ${LB.zone}` : a.role === "campus" ? campusName(a.campus_id) : `All ${LB.zones}`;
    function adminBox(a) {
      modal((b, close) => {
        const role = h("select", { id: "ad-role", disabled: !!a }, ["central", "zone", "campus"].map(r => h("option", { value: r, selected: a && a.role === r }, ROLE[r])));
        const zone = h("select", { id: "ad-zone" }, state.s.zones.filter(z => !z.online).map(z => h("option", { value: z.id, selected: a && a.zone_id === z.id }, z.name)));
        const camp = h("select", { id: "ad-campus" }, state.s.campuses.filter(c => !c.online).map(c => h("option", { value: c.id, selected: a && a.campus_id === c.id }, `${c.name} (${zoneName(c.zone_id)})`)));
        const zf = field(`${LB.Zone}`, zone), cf = field(`${LB.Campus}`, camp);
        const sync = () => { zf.hidden = role.value !== "zone" || !!a; cf.hidden = role.value !== "campus" || !!a; };
        role.onchange = sync;
        const name = h("input", { id: "ad-name", value: a ? a.name : "", maxlength: 80 });
        const user = h("input", { id: "ad-user", value: a ? a.username : "", maxlength: 40 });
        const pass = h("input", { id: "ad-pass", placeholder: a ? "Leave empty to keep" : "At least 6 characters" });
        const err = h("p", { class: "err small" });
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => {
          e.preventDefault();
          try {
            if (a) { const body = { name: name.value, username: user.value }; if (pass.value) body.password = pass.value; await PATCH(`/api/users/${a.id}`, body); }
            else await POST("/api/admins", { role: role.value, zone_id: Number(zone.value), campus_id: Number(camp.value), name: name.value, username: user.value, password: pass.value });
            close(); render();
          } catch (x) { err.textContent = x.message; }
        } }, h("h2", {}, a ? `Edit ${a.name || a.username}` : "Add admin"), field("Level", role, `Central sees everything; ${LB.zone} sees its ${LB.campuses}; ${LB.campus} sees one ${LB.campus}.`), zf, cf,
          field("Name", name), h("div", { class: "row" }, field("Username", user), field("Password", pass)), err,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"),
            a && a.id !== state.me.id ? h("button", { class: "btn ghost", type: "button", onclick: async () => { await PATCH(`/api/users/${a.id}`, { active: !a.active }); close(); render(); } }, a.active ? "Turn off login" : "Turn on login") : null,
            h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
        sync();
      });
    }
    show(view, h("div", { class: "head" }, h("div", {}, h("h1", {}, "Admins"), h("p", { class: "sub" }, `Central team, ${LB.zone} heads and ${LB.campus} heads.`)),
      h("button", { class: "btn gold", type: "button", onclick: () => adminBox(null) }, "Add admin")),
      h("div", { class: "card" }, h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Name", "Username", "Level", "Sees", "Login", ""].map(t => h("th", {}, t)))),
        h("tbody", {}, list.map(a => h("tr", {}, h("td", {}, a.name), h("td", { class: "mono" }, a.username), h("td", {}, ROLE[a.role]), h("td", {}, placeOf(a)),
          h("td", {}, h("span", { class: "pill " + (a.active ? "ok" : "bad") }, a.active ? "Active" : "Off")),
          h("td", {}, h("button", { class: "btn small ghost", type: "button", onclick: () => adminBox(a) }, "Edit")))))))));
  }, ["central"]);

  // ================================================================ question bank
  const QT = { single: "Single correct", multi: "One or more correct", integer: "Integer", decimal: "Decimal" };
  // five levels: L1-L3 JEE Main, L4-L5 JEE Advanced (older Easy / Medium / Difficult read as L1 / L2 / L3)
  const QLEVELS = ["L1", "L2", "L3", "L4", "L5"];
  const LV_NAME = { L1: "Foundation", L2: "Main Standard", L3: "Main Tough", L4: "Advanced Standard", L5: "Advanced Tough" };
  const LV_OLD = { easy: "L1", basic: "L1", medium: "L2", moderate: "L2", difficult: "L3", hard: "L3", tough: "L3", "very hard": "L4", advanced: "L4" };
  const lvOf = v => { const t = String(v == null ? "" : v).trim(), m = /^(?:l|level|lvl)?\s*[-:]?\s*([1-5])\b/i.exec(t); if (m) return "L" + m[1];
    const low = t.toLowerCase().replace(/\s+/g, " "); return LV_OLD[low] || QLEVELS.find(l => LV_NAME[l].toLowerCase() === low) || "L2"; };
  const lvLabel = l => `${lvOf(l)} ${LV_NAME[lvOf(l)]}`;
  const lvCls = l => "lv" + (QLEVELS.indexOf(lvOf(l)) + 1);
  const lvPill = (l, extra, title) => h("span", { class: "pill " + lvCls(l), title: title || "" }, lvLabel(l) + (extra || ""));
  // one-or-more-correct and paragraph questions are JEE Advanced: never below level 4
  const lvFix = (l, qtype, qstyle) => ((qtype === "multi" || qstyle === "paragraph") && QLEVELS.indexOf(lvOf(l)) < 3 ? "L4" : lvOf(l));
  const LV_RULE = "One-or-more-correct and paragraph questions are always level 4 or 5.";
  // ---- question bank: one JEE Main + Advanced bank (past-year or practice → subject → chapter), EAPCET, NEET and the Portal bank (imported papers, own questions)
  // Past-year questions of the Main + Adv bank are split by exam (JEE Main / JEE Advanced), each by chapter or paper by paper.
  // NEET (NEET-tagged Physics/Chemistry + the Botany/Zoology bank) is a view, not a separate store
  const BANK_TABS = [["main", "JEE Main + Adv bank"], ["eapcet", "EAPCET bank"], ["neet", "NEET"], ["portal", "Portal bank"]];
  const PYQ_EXAMS = ["JEE Main", "JEE Advanced"];
  const BANK_TAB_NOTE = { adv: "level 4 and 5", neet: "tagged + Biology" };
  // where a question is kept
  const STORE_TABS = [["main", "JEE Main + Adv bank (Physics, Chemistry, Maths)"], ["neet", "NEET bank (Botany, Zoology)"], ["eapcet", "EAPCET bank"], ["portal", "Portal bank"]];
  const storeOf = (bank, subject) => (/^(botany|zoology|biology)$/i.test(subject || "") ? "neet" : bank === "adv" || bank === "neet" ? "main" : bank || "portal");
  const canNeet = subject => /^(physics|chemistry)$/i.test(String(subject || "").trim());
  // the chapter and subtopic list (kept on the server; changed on the Chapters & subtopics page)
  let SYL_CACHE = null;
  const loadSyl = async fresh => (!fresh && SYL_CACHE) || (SYL_CACHE = await GET("/api/syllabus"));
  const sylNorm = x => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
  const sylSubject = (syl, subject) => Object.keys(syl).find(k => sylNorm(k) === sylNorm(subject) || (/^math/i.test(k) && /^math/i.test(subject || "")));
  const sylChapters = (syl, subject) => { const k = sylSubject(syl, subject); return k ? syl[k] : []; };
  // same forgiving match as the server: "_" or "and" for "&", punctuation ignored, and short names like "ORM-I" or "LCD"
  const sylLoose = x => sylNorm(x).replace(/([a-z])_s\b/g, "$1s").replace(/_/g, "&").replace(/\band\b/g, "&").replace(/[^a-z0-9&]+/g, "");
  const sylShort = name => { const m = String(name).match(/^(.*?)\s*\(([^)]+)\)(.*)$/); return m ? [m[2] + m[3], m[1] + m[3]].map(sylLoose).filter(Boolean) : []; };
  const sylFind = (chs, name) => {
    if (!name) return null;
    const hit = chs.find(c => sylNorm(c.chapter) === sylNorm(name)) || chs.find(c => sylLoose(c.chapter) === sylLoose(name));
    if (hit) return hit;
    const short = chs.filter(c => sylShort(c.chapter).includes(sylLoose(name)));
    return short.length === 1 ? short[0] : null;
  };
  const sylTopic = (topics, name) => !name ? null : topics.find(t => sylNorm(t) === sylNorm(name)) || topics.find(t => sylLoose(t) === sylLoose(name)) || null;
  const sylIndex = (syl, subject, chapter) => { const i = sylChapters(syl, subject).indexOf(sylFind(sylChapters(syl, subject), chapter)); return i < 0 ? 999 : i; };
  const BANK_SUBJECTS = { main: ["Physics", "Chemistry", "Mathematics"], adv: ["Physics", "Chemistry", "Mathematics"], eapcet: ["Mathematics", "Physics", "Chemistry"],
    neet: ["Physics", "Chemistry", "Botany", "Zoology"], portal: [] };
  const SUBJ_ORDER = ["physics", "chemistry", "mathematics", "maths", "biology", "botany", "zoology"];
  const bankView = { bank: "main", pyq: "1", pexam: "JEE Main", subject: "", chapter: "", view: "chapter", ppaper: "", pyear: "" };
  let pendingPaper = null;   // a past paper chosen for "Make a test", picked up by the new-test form
  // ---- Word downloads: question bank (filtered questions) and question papers
  async function wordTools() {
    if (!katexCss) { katexCss = h("link", { rel: "stylesheet", href: "/vendor/katex/katex.min.css" }); document.head.append(katexCss); }
    await need("jszip", "katex", "docx");
    return window.DocxQ.writer();
  }
  const fileSafe = t => String(t).replace(/[^\w\- ]+/g, " ").replace(/\s+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "questions";
  async function writeQuestion(W, q, no, o) {
    if (q.passage && !(o.prev && o.prev.passage && o.prev.passage.id === q.passage.id)) {
      await W.content(q.passage.text || "", q.passage.fmt, "Paragraph: ");
      if (q.passage.image) await W.image(q.passage.image);
    }
    await W.content(stemOnly(q) || "", q.fmt, `${no}. `);
    if (q.image) await W.image(q.image);
    if ((q.qtype === "single" || q.qtype === "multi") && (q.options || []).some(Boolean))
      for (let k = 0; k < 4; k++) if (q.options[k]) await W.content(q.options[k], q.fmt, `(${o.letters ? o.letters[k] : "ABCD"[k]}) `);
    if (o.answer) W.runs(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Answer: </w:t></w:r><w:r><w:t>${String(o.answer).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:r>`);
    if (o.sol && q.solution) await W.content(q.solution, q.fmt, "Solution: ");
    if (o.tags) { if (q.chapter) W.line(`Chapter: ${q.chapter}`, { sz: 18, color: "666666" }); if (q.topic) W.line(`Topic: ${q.topic}`, { sz: 18, color: "666666" }); W.line(`Level: ${lvLabel(q.difficulty)}`, { sz: 18, color: "666666" }); }
    W.gap();
  }
  function wordBox(matching, params, title, preset) {
    if (!matching) { toast("No questions to download. Change the filters first."); return; }
    const MAX = preset ? preset.length : 300;
    modal((b, close) => {
      const ansSel = h("select", { id: "wd-ans" }, [["each", "Under each question"], ["end", "As an answer key at the end"], ["none", "Leave out (worksheet for students)"]].map(([v, t]) => h("option", { value: v }, t)));
      const sol = h("input", { type: "checkbox", id: "wd-sol", checked: true }), tags = h("input", { type: "checkbox", id: "wd-tags" });
      const err = h("p", { class: "err small" }), go = h("button", { class: "btn gold", type: "submit" }, "Download Word");
      ansSel.onchange = () => { sol.disabled = ansSel.value === "none"; if (sol.disabled) sol.checked = false; };
      b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => {
          e.preventDefault(); go.disabled = true; err.textContent = "";
          try {
            const W = await wordTools(), n = Math.min(matching, MAX), qs = preset ? preset.slice() : [];
            for (let off = 0; !preset && off < n; off += 50) {
              go.textContent = `Collecting ${Math.min(off + 50, n)} of ${n}…`;
              const p = new URLSearchParams(params); p.set("full", "1"); p.set("limit", 50); p.set("offset", off);
              qs.push(...(await GET("/api/questions?" + p)).rows);
            }
            qs.length = Math.min(qs.length, n);
            W.heading(title || "Question bank", 30); W.line(`${qs.length} questions`, { color: "666666" }); W.rule();
            for (let i = 0; i < qs.length; i++) {
              if (i % 10 === 0) go.textContent = `Writing ${i + 1}–${Math.min(i + 10, qs.length)} of ${qs.length}…`;
              const q = qs[i];
              await writeQuestion(W, q, `Q${i + 1}`, { answer: ansSel.value === "each" ? q.answer : "", sol: sol.checked && ansSel.value === "each", tags: tags.checked, prev: qs[i - 1] });
            }
            if (ansSel.value === "end") {
              W.pageBreak(); W.heading("Answer key", 28);
              const cells = qs.map((q, i) => [{ t: `Q${i + 1}`, b: true }, q.answer]);
              const rows = []; for (let i = 0; i < cells.length; i += 5) rows.push(cells.slice(i, i + 5).flat());
              W.table(rows);
              if (sol.checked) { W.heading("Solutions", 28); for (let i = 0; i < qs.length; i++) if (qs[i].solution) await W.content(qs[i].solution, qs[i].fmt, `Q${i + 1}. `); }
            }
            go.textContent = "Saving…";
            download(fileSafe(title) + ".docx", await W.save(title));
            close(); toast(`Word file with ${qs.length} questions downloaded`);
          } catch (x) { err.textContent = x.message || "The Word file could not be made."; go.disabled = false; go.textContent = "Download Word"; }
        } },
        h("h2", {}, "Download as Word"),
        h("p", { style: "margin:0" }, preset ? `${matching} question${matching === 1 ? "" : "s"}, made just for this file (not saved in the bank).`
          : matching > MAX ? h("span", {}, `${matching} questions match your filters. The first ${MAX} will be downloaded; choose a chapter to narrow it.`) : `${matching} question${matching === 1 ? "" : "s"} (everything matching your filters).`),
        field("Answers", ansSel), h("label", { class: "chk-line small" }, sol, "Include solutions"),
        h("label", { class: "chk-line small" }, tags, "Add Chapter / Topic / Level lines (so the file can be uploaded back after editing)"),
        h("p", { class: "small muted", style: "margin:0" }, "Maths comes out as Word equations you can edit in Word. Diagrams come out as pictures."), err,
        h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
    });
  }

  route(/^\/bank$/, async view => {
    const V = bankView;
    if (V.bank === "adv") V.bank = "main";   // the separate JEE Advanced tab is gone: its questions are in the Main + Adv bank
    if (!PYQ_EXAMS.includes(V.pexam)) V.pexam = "JEE Main";
    const chap = h("select", { id: "qb-chapter", "aria-label": "Chapter" });
    const topicSel = h("select", { id: "qb-topic", "aria-label": "Subtopic", hidden: true });
    const yr = h("select", { id: "qb-year", "aria-label": "Year" });
    const paper = h("select", { id: "qb-paper", "aria-label": "Imported paper" });
    const typ = h("select", { id: "qb-type", "aria-label": "Question type" });
    let typBank = null;
    const fillTypes = () => { // EAPCET and NEET have no "one or more correct"; the Main + Adv bank also has paragraph and match the column
      if (typBank === V.bank) return; typBank = V.bank;
      const keep = typ.value;
      const list = [["", "All types"], ...Object.entries(QT).filter(([k]) => k !== "multi" || V.bank === "main" || V.bank === "portal"),
        ...(V.bank === "main" ? [["style:paragraph", "Paragraph"], ["style:matrix", "Match the column"]] : [])];
      typ.replaceChildren(...list.map(([k, v]) => h("option", { value: k, selected: k === keep }, v)));
      if (typ.value !== keep) typ.value = "";
    };
    const dif = h("select", { id: "qb-diff", "aria-label": "Level" }, h("option", { value: "" }, "Any level"), QLEVELS.map(d => h("option", { value: d }, lvLabel(d))));
    const size = h("select", { id: "qb-size", "aria-label": "Questions per page" }, [10, 15, 20].map(n => h("option", { value: n }, `${n} per page`)));
    const q = h("input", { id: "qb-q", placeholder: "Search words, chapter or exam", "aria-label": "Search" });
    const tabsBox = h("div", { class: "bank-tabs", role: "tablist" }), pyqBox = h("div", { class: "seg pyq-seg", role: "group", "aria-label": "PYQ or Non-PYQ" }), subjBox = h("div", { class: "subj-pills" });
    const viewSeg = h("div", { class: "seg", role: "group", "aria-label": "Past-year questions by chapter or by paper" });
    const examSeg = h("div", { class: "seg", role: "group", "aria-label": "Past-year questions of JEE Main or JEE Advanced" });
    const papersBox = h("div", { class: "yp-list", hidden: true }), paperHead = h("div", { class: "yp-head", hidden: true });
    const filterRow = h("div", { class: "row" }), searchRow = h("div", { class: "row", style: "align-items:center" });
    // year-wise papers: only for JEE Main and JEE Advanced past-year questions
    const jeePyq = () => V.bank === "main" && V.pyq === "1";
    const paperMode = () => jeePyq() && V.view === "paper";
    const paperExam = () => V.pexam;
    const list = h("div", { class: "qlist" }), count = h("span", { class: "muted small" });
    const pager = h("div", { class: "pager" }), pagerTop = h("div", { class: "pager" });
    const ids = [];
    let page = 0, matching = 0;
    const fill = (sel, first, items, keep) => sel.replaceChildren(h("option", { value: "" }, first), ...items.map(([v, t]) => h("option", { value: v, selected: String(v) === String(keep) }, t)));
    const nice = s => (/^math/i.test(s) ? "Maths" : s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
    function drawPager(box) {
      const pages = Math.max(1, Math.ceil(matching / +size.value));
      const go = p => { page = Math.min(Math.max(0, p), pages - 1); load(true); };
      const jump = h("input", { type: "number", min: 1, max: pages, value: page + 1, "aria-label": "Page number", style: "width:70px" });
      jump.onchange = () => go(+jump.value - 1);
      box.replaceChildren(h("button", { class: "btn ghost small", type: "button", disabled: page === 0, onclick: () => go(page - 1) }, "‹ Previous"),
        h("span", { class: "small" }, "Page ", jump, ` of ${pages}`),
        h("button", { class: "btn ghost small", type: "button", disabled: page >= pages - 1, onclick: () => go(page + 1) }, "Next ›"));
      box.hidden = matching <= +size.value;
    }
    const pick = (k, v) => { V[k] = v; if (k === "bank") { V.subject = ""; V.chapter = ""; V.pyq = v === "portal" ? "" : "1"; paper.value = ""; yr.value = ""; V.ppaper = ""; }
      if (k === "pyq" || k === "pexam") { V.subject = ""; V.chapter = ""; yr.value = ""; V.ppaper = ""; V.pyear = ""; } if (k === "view") { V.ppaper = ""; V.subject = ""; V.chapter = ""; }
      if (k === "ppaper") { V.subject = ""; typ.value = ""; dif.value = ""; q.value = ""; }
      if (k === "subject") V.chapter = ""; topicSel.value = ""; load(false); };
    async function load(keepPage) {
      if (!keepPage) page = 0;
      fillTypes();
      if (paperMode() && !V.ppaper) return loadPapers();
      const n = +size.value, jee = V.bank !== "portal";
      const p = params();
      p.set("limit", n); p.set("offset", page * n); p.set("full", "1");
      const [r] = await Promise.all([GET("/api/questions?" + p), loadSyl().catch(() => null)]), F = r.facets;
      if (r.gens && r.gens.rows.length) await need("tpl").catch(() => { r.gens = null; });
      void jee; return drawLoaded(r, F, n, keepPage);
    }
    function params() {
      const jee = V.bank !== "portal";
      return new URLSearchParams(Object.entries({ bank: V.bank, pyq: jee ? V.pyq : "", subject: V.subject, chapter: V.chapter, topic: V.chapter && V.chapter !== "__none" ? topicSel.value : "", qtype: typ.value.startsWith("style:") ? "" : typ.value, qstyle: typ.value.startsWith("style:") ? typ.value.slice(6) : "", difficulty: dif.value, exam: jeePyq() ? V.pexam : "",
        year: jee && V.pyq === "1" && !paperMode() ? yr.value : "", paper: jee ? "" : paper.value, q: q.value.trim(), pyqpaper: paperMode() ? V.ppaper : "" }).filter(([, v]) => v));
    }
    function drawViewSeg(F) {
      const ec = (F && F.exam_counts) || {};
      examSeg.hidden = !jeePyq();
      examSeg.replaceChildren(...PYQ_EXAMS.map(x => h("button", { type: "button", class: V.pexam === x ? "on" : "", "aria-pressed": String(V.pexam === x), onclick: () => pick("pexam", x) }, x, h("small", {}, ` ${ec[x] || 0}`))));
      viewSeg.hidden = !jeePyq();
      viewSeg.replaceChildren(...[["chapter", "By chapter"], ["paper", "By paper (year-wise)"]].map(([v, t]) =>
        h("button", { type: "button", class: V.view === v ? "on" : "", "aria-pressed": String(V.view === v), onclick: () => pick("view", v) }, t)));
    }
    // ---- the list of papers, year by year
    async function loadPapers() {
      let r; try { r = await GET("/api/past-papers?exam=" + encodeURIComponent(paperExam())); } catch (x) { toast(x.message); return; }
      const F = (await GET("/api/questions?" + new URLSearchParams({ bank: V.bank, pyq: "1", exam: V.pexam, limit: 1 }))).facets;
      drawTabsAndSeg(F);
      filterRow.hidden = true; searchRow.hidden = true; subjBox.hidden = true; paperHead.hidden = true; list.hidden = true; pager.hidden = true; pagerTop.hidden = true;
      papersBox.hidden = false;
      const years = [...new Set(r.papers.map(p => p.year))];
      const subjLine = p => ["Mathematics", "Physics", "Chemistry"].filter(x => p.subjects[x]).map(x => `${nice(x)} ${p.subjects[x]}`)
        .concat(Object.keys(p.subjects).filter(x => !["Mathematics", "Physics", "Chemistry"].includes(x)).map(x => `${nice(x)} ${p.subjects[x]}`)).join(" · ");
      // a year dropdown first (newest year by default), then that year's papers as cards
      years.sort((a, b) => Number(b) - Number(a));
      if (!years.length) { show(papersBox, h("p", { class: "empty" }, `No ${paperExam()} papers in the bank yet. Questions uploaded with an exam, a year and a paper name (for example "22 Jan Shift 1") show here as whole papers.`)); return; }
      if (!years.some(y => String(y) === String(V.pyear))) V.pyear = String(years[0]);
      const y = years.find(x => String(x) === String(V.pyear)), mine = r.papers.filter(p => p.year === y);
      const ysel = h("select", { id: "yp-year", "aria-label": "Year" }, years.map(x => {
        const c = r.papers.filter(p => p.year === x).length;
        return h("option", { value: x, selected: String(x) === String(V.pyear) }, `${x} (${c} paper${c === 1 ? "" : "s"})`);
      }));
      ysel.onchange = () => { V.pyear = ysel.value; loadPapers(); };
      show(papersBox, h("div", { class: "row yp-pick", style: "align-items:center" }, h("label", { for: "yp-year", class: "small" }, "Year"), ysel),
        h("section", { class: "yp-year" }, h("h3", {}, `${paperExam()} ${y}`, h("span", { class: "muted small" }, ` · ${mine.length} paper${mine.length === 1 ? "" : "s"}`)),
          h("div", { class: "yp-grid" }, mine.map(p => h("button", { type: "button", class: "yp-card", onclick: () => pick("ppaper", p.key) },
            h("b", {}, p.paper), h("span", { class: "small" }, `${p.n} questions`), h("span", { class: "small muted" }, subjLine(p)),
            p.fixed ? h("span", { class: "pill warn small" }, `${p.fixed} corrected`) : null)))));
    }
    function drawPaperHead(F) {
      const k = (V.ppaper || "").split("|"), title = `${k[0]} ${k[1]} · ${k.slice(2).join("|")}`;
      paperHead.hidden = false;
      paperHead.replaceChildren(h("button", { class: "btn ghost small", type: "button", onclick: () => pick("ppaper", "") }, "‹ All papers"),
        h("h2", {}, title), h("span", { style: "flex:1" }),
        h("button", { class: "btn ghost small", type: "button", onclick: () => wordBox(matching, (() => { const p = params(); p.set("limit", 300); return p; })(), title) }, "Download Word"),
        h("button", { class: "btn gold small", type: "button", onclick: async () => {
          let r; try { r = await GET("/api/past-papers?exam=" + encodeURIComponent(k[0])); } catch (x) { toast(x.message); return; }
          const p = r.papers.find(x => x.key === V.ppaper);
          if (!p) { toast("This paper has no questions yet."); return; }
          if (!p.sheet) { toast("There is no sheet for this paper's pattern yet, so make the test with a custom pattern and add the questions from the bank."); return; }
          pendingPaper = { key: p.key, title, sheet: p.sheet, n: p.n }; location.hash = "#/tests/new";
        } }, "Make a test from this paper"));
      void F;
    }
    function drawTabsAndSeg(F) {
      tabsBox.replaceChildren(...BANK_TABS.map(([k, t]) => h("button", { type: "button", role: "tab", class: V.bank === k ? "on" : "", "aria-selected": String(V.bank === k), onclick: () => pick("bank", k) },
        h("b", {}, t), h("span", {}, `${(F.banks || {})[k] || 0} questions${BANK_TAB_NOTE[k] ? " · " + BANK_TAB_NOTE[k] : ""}`))),
        h("button", { type: "button", role: "tab", class: "gen-tab", onclick: () => (location.hash = "#/templates") }, h("b", {}, "Question generator"), h("span", {}, "New numbers every time")));
      const jee = V.bank !== "portal", pc = F.pyq_counts || {};
      pyqBox.hidden = !jee;
      pyqBox.replaceChildren(...[["1", "PYQ", pc.pyq], ["0", "Non-PYQ", pc.practice], ...(pc.gen != null ? [["gen", "Generators", pc.gen]] : []), ["", "All questions", (pc.pyq || 0) + (pc.practice || 0)]].map(([v, t, c]) =>
        h("button", { type: "button", class: V.pyq === v ? "on" : "", "aria-pressed": String(V.pyq === v), onclick: () => pick("pyq", v) }, t, h("small", {}, ` ${c || 0}`))));
      drawViewSeg(F);
    }
    function drawLoaded(r, F, n, keepPage) {
      const jee = V.bank !== "portal", pm = paperMode();
      drawTabsAndSeg(F);
      papersBox.hidden = true; filterRow.hidden = false; searchRow.hidden = false; subjBox.hidden = false; list.hidden = false;
      if (pm) drawPaperHead(F); else paperHead.hidden = true;
      const std = BANK_SUBJECTS[V.bank] || [];
      const subs = [...std, ...F.subjects.filter(x => !std.some(y => y.toLowerCase() === x.toLowerCase()))];
      if (!std.length) subs.sort((a, b) => (SUBJ_ORDER.indexOf(a.toLowerCase()) + 1 || 99) - (SUBJ_ORDER.indexOf(b.toLowerCase()) + 1 || 99) || a.localeCompare(b));
      const tot = Object.values(F.subject_counts || {}).reduce((a, b) => a + b, 0);
      subjBox.replaceChildren(...[["", "All subjects", tot], ...subs.map(x => [x, nice(x), Object.entries(F.subject_counts || {}).filter(([k]) => k.toLowerCase() === x.toLowerCase()).reduce((a, [, n]) => a + n, 0)])].map(([v, t, c]) =>
        h("button", { type: "button", class: "sp" + (V.subject.toLowerCase() === v.toLowerCase() ? " on" : "") + (c ? "" : " none"), onclick: () => pick("subject", v) }, t, h("small", {}, c))));
      const sv = V.subject.toLowerCase();
      const syl = (SYL_CACHE && SYL_CACHE.syllabus) || {};
      const chs = F.chapters.filter(c => !sv || c.subject.toLowerCase() === sv).sort((a, b) => sylIndex(syl, a.subject, a.chapter) - sylIndex(syl, b.subject, b.chapter) || a.chapter.localeCompare(b.chapter));
      fill(chap, V.subject ? `All ${nice(V.subject)} chapters` : "All chapters", [...chs.map(c => [c.chapter, `${c.chapter} (${c.n})`]),
        ...((F.untagged || []).some(x => !sv || x.toLowerCase() === sv) ? [["__none", "Not tagged yet"]] : [])], V.chapter);
      // subtopics of the chosen chapter
      const tps = V.chapter && V.chapter !== "__none" ? (F.topics || []).filter(x => x.chapter === V.chapter && (!sv || x.subject.toLowerCase() === sv)) : [];
      const tOrder = t => { const c = sylFind(sylChapters(syl, t.subject), t.chapter); const i = c ? c.topics.indexOf(sylTopic(c.topics, t.topic)) : -1; return i < 0 ? 999 : i; };
      tps.sort((a, b) => tOrder(a) - tOrder(b) || a.topic.localeCompare(b.topic));
      fill(topicSel, "All subtopics", tps.map(x => [x.topic, `${x.topic} (${x.n})`]), topicSel.value); topicSel.hidden = !tps.length;
      fill(paper, "All imported papers", (F.papers || []).map(x => [x, x]), paper.value); paper.hidden = jee || !(F.papers || []).length;
      fill(yr, "Any year", F.years.map(y => [y, y]), yr.value); yr.hidden = !jee || V.pyq !== "1" || pm;
      chap.hidden = pm; if (pm) topicSel.hidden = true;
      matching = r.matching;
      ids.length = 0; ids.push(...r.rows.map(x => x.id));
      count.textContent = matching ? `${matching} question${matching === 1 ? "" : "s"} · showing ${page * n + 1}–${page * n + r.rows.length}` : "";
      const emptyMsg = !((F.banks || {})[V.bank]) ? (V.bank === "neet" ? "No NEET questions yet: Physics and Chemistry questions with the NEET tag, and Botany and Zoology questions, show here." : V.bank === "eapcet" ? "The EAPCET bank is empty for now." : V.bank === "portal" ? "No questions here yet. Questions from papers you import (a test's Questions tab → Import from PDF) and questions you add yourself appear here." : "This bank is empty.") : "No questions match these filters.";
      // the Generators filter: generators page by page (each makes new numbers every time a paper or a practice uses it)
      if (r.gen_mode) {
        const G = r.gens || { rows: [] };
        count.textContent = matching ? `${matching} generator${matching === 1 ? "" : "s"} · showing ${page * n + 1}–${page * n + G.rows.length} · new numbers every time one is used` : "";
        show(list, ...(G.rows.length ? G.rows.map(t => genCard(t)) : [h("p", { class: "empty" }, "No generators match. Make or upload them on the Question generator page.")]));
      } else show(list, ...(r.rows.length ? r.rows.map((x, i) => questionCard(x, pm && x.pqno ? x.pqno : page * n + i + 1, ids, null, r.rows[i - 1])) : [h("p", { class: "empty" }, emptyMsg)]));
      drawPager(pager); drawPager(pagerTop);
      if (keepPage === true) list.scrollIntoView({ block: "start", behavior: "smooth" });
    }
    chap.onchange = () => { V.chapter = chap.value; topicSel.value = ""; load("chap"); };
    [yr, paper, typ, dif, size, topicSel].forEach(x => (x.onchange = () => load(false)));
    let t; q.oninput = () => { clearTimeout(t); t = setTimeout(() => load(false), 300); };
    show(view, h("div", { class: "head" }, h("div", {}, h("h1", {}, "Question bank"), h("p", { class: "sub" }, "Choose a bank, then PYQ or Non-PYQ, subject and chapter.")),
      h("div", { class: "row" }, h("a", { class: "btn ghost", href: "#/syllabus" }, "Chapters & subtopics"),
        h("button", { class: "btn ghost", type: "button", onclick: () => findDuplicates(() => load(true), { params: params(), label: [BANK_TABS.find(b => b[0] === V.bank)[1], V.bank !== "portal" && V.pyq === "1" ? "PYQ" : V.bank !== "portal" && V.pyq === "0" ? "Non-PYQ" : "", jeePyq() ? V.pexam : "", V.subject && nice(V.subject), V.chapter && V.chapter !== "__none" ? V.chapter : "", V.chapter && topicSel.value, yr.value && !paperMode() ? yr.value : "", paperMode() && V.ppaper ? V.ppaper.split("|").slice(1).join(" ") : ""].filter(Boolean).join(" · ") }) }, "Find duplicates"),
        h("a", { class: "btn ghost", href: "#/repeats" }, "Most repeated PYQs"),
        h("button", { class: "btn ghost", type: "button", onclick: () => matchTables(() => load(true)) }, "Match tables"),
        h("button", { class: "btn ghost", type: "button", onclick: () => mathCheck(() => load(true)) }, "Maths check"),
        h("button", { class: "btn ghost", type: "button", onclick: () => wordBox(matching, params(), [BANK_TABS.find(b => b[0] === V.bank)[1], V.subject && nice(V.subject), V.chapter && V.chapter !== "__none" ? V.chapter : ""].filter(Boolean).join(" · ")) }, "Download Word"),
        h("a", { class: "btn ghost", href: `#/bank/bulk` }, "Bulk upload"), h("a", { class: "btn", href: "#/papers", title: "Make a question paper from the bank only to print or download, without giving it to any batch" }, "Make a paper to download"),
        h("a", { class: "btn gold", href: `#/bank/new` }, "Add question"))),
      tabsBox,
      h("div", { class: "card bank-card" }, h("div", { class: "row", style: "align-items:center" }, pyqBox, examSeg, viewSeg, paper), paperHead, subjBox,
        (filterRow.append(chap, topicSel, yr, typ, dif), filterRow), (searchRow.append(q, count, h("span", { class: "shrink" }, size)), searchRow), papersBox, pagerTop, list, pager));
    load(false);
  }, ["central"]);

  // maths check: maths the page can't draw (red code) and LaTeX left outside the $ marks, found across the whole bank;
  // the slips with one safe fix are shown before and after and fixed together; the rest can be fixed by hand from a list
  function mathCheck(after) {
    modal((b, close) => {
      const info = h("p", { class: "small muted", style: "margin:0" }, "Reading the question bank…"), out = h("div", { class: "qlist" });
      const hand = h("textarea", { rows: 6, placeholder: '[{"kind":"question","id":123,"field":"text","find":"…","replace":"…"}]', style: "width:100%;font-family:monospace" });
      const handInfo = h("p", { class: "small muted", style: "margin:0" }), handOut = h("div", { class: "qlist" });
      const node = (x, t) => (x.fmt === "html" ? richNode(t) : plainNode(t));
      let items = [];
      async function scan() {
        items = [];
        for (const kind of ["question", "passage"]) {
          let next = 0, seen = 0;
          while (next != null) {
            const r = await GET(`/api/math-check?kind=${kind}&after=${next}&limit=2000`);
            items.push(...r.items); seen += r.scanned; next = r.next;
            info.textContent = `Reading the question bank… ${seen} ${kind === "passage" ? "paragraphs" : "questions"} read, ${items.length} slips so far.`;
          }
        }
        draw();
      }
      function draw() {
        const ok = items.filter(x => x.fixable), left = items.filter(x => !x.fixable);
        const qs = [...new Set(ok.filter(x => x.kind === "question").map(x => x.id))], ps = [...new Set(ok.filter(x => x.kind === "passage").map(x => x.id))];
        const fixBtn = h("button", { class: "btn gold", type: "button", disabled: !ok.length, onclick: async () => {
          fixBtn.disabled = true; fixBtn.textContent = "Fixing…";
          try {
            let changed = 0, fields = 0;
            for (let i = 0; i < Math.max(qs.length, ps.length); i += 200) {
              const x = await POST("/api/math-check/fix", { questions: qs.slice(i, i + 200), passages: ps.slice(i, i + 200) });
              changed += x.changed; fields += x.fields;
            }
            toast(`${fields} places fixed in ${changed} questions and paragraphs`); after && after(); scan();
          } catch (e) { fixBtn.disabled = false; fixBtn.textContent = "Try again"; info.textContent = e.message; } } }, `Fix these ${ok.length}`);
        info.textContent = items.length ? `${items.length} slips found: ${ok.length} can be fixed now (shown before and after), ${left.length} need a fix by hand.` : "Every question, option, solution and paragraph shows its maths correctly.";
        const one = x => h("div", { class: "qc" }, h("div", { class: "small" }, h("b", {}, `${x.ref} · ${x.field}`), x.subject ? ` · ${x.subject}` : "", ` · id ${x.id}`),
          node(x, x.after), h("details", {}, h("summary", { class: "small" }, "How it is now"), node(x, x.before)));
        show(out, ok.length ? h("div", { class: "row" }, fixBtn) : null, ...ok.slice(0, 200).map(one),
          ok.length > 200 ? h("p", { class: "small muted" }, `…and ${ok.length - 200} more, fixed with the same button.`) : null,
          left.length ? h("details", { class: "card" }, h("summary", {}, `${left.length} slips to fix by hand`),
            h("ul", { class: "small" }, left.map(x => h("li", {}, `${x.ref} · ${x.field} · id ${x.id}: ${x.errors.length ? x.errors[0].error : "code outside the maths marks: " + x.raw.join(" ")}`)))) : null);
      }
      async function handCheck(save) {
        let list;
        try { list = JSON.parse(hand.value || "[]"); } catch (e) { handInfo.textContent = "That is not a valid list."; return; }
        try {
          const r = await POST("/api/math-check/edit", { items: list, save });
          const bad = r.items.filter(x => x.found !== 1);
          handInfo.textContent = save ? `${r.items.length} saved.` : bad.length ? `${bad.length} don't match their text exactly once: ${bad.map(x => `id ${x.id} ${x.field} (${x.found})`).join("; ")}` : `${r.items.length} ready. Problems left after: ${r.items.reduce((s, x) => s + (x.problems_after || 0), 0)}.`;
          show(handOut, !save && !bad.length ? h("div", { class: "row" }, h("button", { class: "btn gold", type: "button", onclick: () => handCheck(true) }, `Save ${r.items.length}`)) : null,
            ...r.items.filter(x => x.after != null).map(x => h("div", { class: "qc" }, h("div", { class: "small" }, h("b", {}, `${x.ref} · ${x.field} · id ${x.id}`), ` · problems ${x.problems_before} → ${x.problems_after}`),
              plainNode(x.after), h("details", {}, h("summary", { class: "small" }, "How it is now"), plainNode(x.before)))));
          if (save) { hand.value = ""; after && after(); scan(); }
        } catch (e) { handInfo.textContent = e.message; }
      }
      b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Maths check"), info, out,
        h("details", { class: "card" }, h("summary", {}, "Fix by hand from a list"),
          h("p", { class: "small muted" }, "Each line: kind (question or passage), id, field (text, option A–D, solution, passage), the exact text to find (once) and what to put instead."),
          hand, h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: () => handCheck(false) }, "Check")), handInfo, handOut),
        h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: close }, "Close"))));
      scan().catch(e => { info.textContent = e.message; });
    });
    const card = $("#modal .modal-card"), m = $("#modal");
    card.classList.add("wide");
    const obs = new MutationObserver(() => { if (m.hidden) { card.classList.remove("wide"); obs.disconnect(); } });
    obs.observe(m, { attributes: true, attributeFilter: ["hidden"] });
  }

  // match the column: questions in the bank whose List-I / List-II are lines or a maths table become typed tables
  // (shown before and after first); questions whose lists were a picture can be typed again from an Excel sheet
  function matchTables(after) {
    modal((b, close) => {
      const out = h("div", { class: "qlist" }), info = h("p", { class: "small muted", style: "margin:0" }, "Reading the question bank…");
      const sheetIn = h("input", { type: "file", accept: ".xlsx,.xls" }), picsIn = h("input", { type: "file", accept: ".zip,image/png,image/jpeg,image/webp", multiple: true });
      const rep = h("div", { class: "qlist" }), repInfo = h("p", { class: "small muted", style: "margin:0" });
      const pics = new Map();
      const one = (ref, sub, before, after, image) => h("div", { class: "qc" }, h("div", { class: "small" }, h("b", {}, ref), sub ? ` · ${sub}` : ""), plainNode(after),
        image ? h("img", { src: image, alt: "Figure", class: "bk-img", style: "max-height:160px" }) : null,
        h("details", {}, h("summary", { class: "small" }, "How it is now"), plainNode(before)));
      async function load() {
        const r = await GET("/api/match-tables");
        const save = h("button", { class: "btn gold", type: "button", disabled: !r.ready.length, onclick: async () => {
          save.disabled = true; save.textContent = "Changing…";
          try { const x = await POST("/api/match-tables", { ids: r.ready.map(q => q.id) }); toast(`${x.changed} questions now show their lists as tables`); after && after(); load(); }
          catch (e) { save.disabled = false; save.textContent = "Try again"; info.textContent = e.message; } } }, `Change these ${r.ready.length}`);
        info.textContent = r.ready.length ? `${r.ready.length} match-the-column question${r.ready.length === 1 ? "" : "s"} can show List-I and List-II as a table. This is how each will look.` : "Every match-the-column question that can be read already shows its lists as a table.";
        show(out, r.ready.length ? h("div", { class: "row" }, save) : null, ...r.ready.map(q => one(q.ref, q.subject, q.before, q.after, q.image)),
          r.left.length ? h("details", { class: "card" }, h("summary", {}, `${r.left.length} match question${r.left.length === 1 ? "" : "s"} left as they are`),
            h("p", { class: "small muted" }, "Their lists are a picture or are not written as two lists. Type them again with the Excel sheet below."),
            h("ul", { class: "small" }, r.left.map(q => h("li", {}, `${q.ref} · ${q.subject}${q.picture ? " · has a picture" : ""}`)))) : null);
      }
      // Excel: Exam, Year, Paper, Q no, Question (with ![](name.png) for drawings in the zip), Remove picture (yes to take the old picture off)
      const CELL_PIC = /!\[([^\]\n]*)\]\(([^)\n]+)\)/g;
      const prevPics = t => String(t || "").replace(CELL_PIC, (m, a, n) => { const f = pics.get(n.trim().toLowerCase()); return f ? `![${a}](${URL.createObjectURL(f)})` : m; });
      let rows = [];
      picsIn.onchange = async () => {
        for (const f of [...picsIn.files]) {
          if (!/\.zip$/i.test(f.name)) { pics.set(f.name.toLowerCase(), f); continue; }
          await need("jszip"); const z = await window.JSZip.loadAsync(f);
          for (const e of Object.values(z.files)) { const ext = (e.name.split(".").pop() || "").toLowerCase(); if (e.dir || !["png", "jpg", "jpeg", "webp"].includes(ext)) continue;
            pics.set(e.name.split("/").pop().toLowerCase(), new File([await e.async("blob")], e.name.split("/").pop(), { type: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg" })); }
        }
        repInfo.textContent = `${pics.size} picture${pics.size === 1 ? "" : "s"} ready.`; if (rows.length) check();
      };
      sheetIn.onchange = async () => {
        const f = sheetIn.files[0]; if (!f) return;
        await need("xlsx"); const wb = window.XLSX.read(await f.arrayBuffer(), { type: "array" });
        const data = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
        const col = (r, ...names) => { for (const k of Object.keys(r)) if (names.includes(k.trim().toLowerCase())) return String(r[k]).trim(); return ""; };
        rows = data.map((r, i) => ({ row: i + 2, exam: col(r, "exam"), year: col(r, "year"), paper: col(r, "paper"), pqno: col(r, "q no", "qno", "question no"), text: col(r, "question"), drop_picture: /^y/i.test(col(r, "remove picture")) })).filter(r => r.text);
        check();
      };
      async function check() {
        const missing = [...new Set(rows.flatMap(r => [...r.text.matchAll(CELL_PIC)].map(m => m[2].trim())).filter(n => !pics.has(n.toLowerCase())))];
        const r = await POST("/api/match-tables/replace", { items: rows });
        const badRows = r.items.filter(x => x.found !== 1);
        const save = h("button", { class: "btn gold", type: "button", disabled: !!(badRows.length || missing.length), onclick: async () => {
          save.disabled = true; save.textContent = "Saving…";
          try {
            const saved = new Map(), items = [];
            for (const x of rows) {
              let t = x.text;
              for (const m of [...t.matchAll(CELL_PIC)]) { const f = pics.get(m[2].trim().toLowerCase()); if (f && !saved.has(f)) saved.set(f, (await POST("/api/images", { data: await shrinkImage(f, 700) })).url); }
              t = t.replace(CELL_PIC, (m, a, n) => { const f = pics.get(n.trim().toLowerCase()); return f && saved.has(f) ? `![${a}](${saved.get(f)})` : m; });
              items.push({ ...x, text: t });
            }
            const s2 = await POST("/api/match-tables/replace", { items, save: true });
            toast(`${s2.items.length} questions typed again`); rows = []; show(rep); repInfo.textContent = "Saved."; after && after(); load();
          } catch (e) { save.disabled = false; save.textContent = "Try again"; repInfo.textContent = e.message; } } }, `Save ${r.items.length}`);
        repInfo.textContent = missing.length ? `Pictures not chosen yet: ${missing.join(", ")}` : badRows.length ? `${badRows.length} row(s) don't match one question: ${badRows.map(x => `row ${x.row} (${x.ref}${x.found ? ", " + x.found + " found" : ", not found"})`).join("; ")}` : "Check each question below, then save.";
        show(rep, h("div", { class: "row" }, save), ...r.items.map((x, i) => one(x.ref + (x.drop_picture ? " · old picture taken off" : ""), "", x.before, prevPics(rows[i].text.includes("|") ? x.after : rows[i].text), x.drop_picture ? "" : x.image)));
      }
      b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Match the column as tables"), info, out,
        h("div", { class: "card", style: "display:grid;gap:8px" }, h("h3", { style: "margin:0" }, "Type a question again from Excel"),
          h("p", { class: "small muted", style: "margin:0" }, "Columns: Exam, Year, Paper, Q no, Question, Remove picture. In Question, write each row of the two lists on its own line as | (P) ... | (1) ... |. A drawing in a cell is ![](P1.png), with the picture in the zip."),
          h("label", { class: "f" }, "Excel sheet", sheetIn), h("label", { class: "f" }, "Pictures (zip or files)", picsIn), repInfo, rep),
        h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: close }, "Close"))));
      load().catch(e => { info.textContent = e.message; });
    });
    const card = $("#modal .modal-card"), m = $("#modal");
    card.classList.add("wide");
    const obs = new MutationObserver(() => { if (m.hidden) { card.classList.remove("wide"); obs.disconnect(); } });
    obs.observe(m, { attributes: true, attributeFilter: ["hidden"] });
  }
  // groups of identical / nearly identical questions, side by side, with delete; the teacher sets how close counts as a match
  function findDuplicates(after, scopeIn) {
    let pct = 80; try { pct = Math.min(100, Math.max(50, Number(localStorage.getItem("tp-dup-pct")) || 80)); } catch (e) { /* default */ }
    // where to look: the whole bank, or only the questions the bank's filters show; numbers can be ignored (same question, new numbers)
    const fp = scopeIn && scopeIn.params ? new URLSearchParams(scopeIn.params) : null;
    const hasFilter = !!(fp && [...fp.keys()].some(k => k !== "bank"));
    const scopeSel = h("select", { "aria-label": "Where to look" }, [["filters", `Only these: ${(scopeIn && scopeIn.label) || "the bank's filters"}`], ["all", "The whole question bank"]].map(([v, t]) => h("option", { value: v }, t)));
    scopeSel.value = hasFilter ? "filters" : "all"; if (!fp) scopeSel.hidden = true;
    const numBox = h("input", { type: "checkbox" }), orderSel = h("select", { "aria-label": "Order of the groups" }, [["match", "Closest match first"], ["size", "Most repeated first"]].map(([v, t]) => h("option", { value: v }, t)));
    const yFrom = h("select", { "aria-label": "From year" }), yTo = h("select", { "aria-label": "To year" });
    const thisYear = new Date().getFullYear();
    for (const [sel, lab] of [[yFrom, "From any year"], [yTo, "To any year"]]) sel.append(h("option", { value: "" }, lab), ...Array.from({ length: thisYear - 2001 }, (_, i) => thisYear - i).map(y => h("option", { value: String(y) }, String(y))));
    const yearRow = h("span", { class: "row", style: "gap:6px" }, yFrom, yTo);
    const syncScope = () => { yearRow.hidden = scopeSel.value !== "filters"; };
    scopeSel.onchange = () => { syncScope(); load(); }; numBox.onchange = () => { if (numBox.checked && orderSel.value === "match") orderSel.value = "size"; load(); }; orderSel.onchange = () => load(); yFrom.onchange = yTo.onchange = () => load();
    syncScope();
    const box = h("div", { class: "picker" }), list = h("div", { class: "qlist" }), info = h("p", { class: "small muted", style: "margin:0" }, "Checking every question…");
    const pctOut = h("b", { class: "dup-pct" }, `${pct}%`);
    const slider = h("input", { type: "range", min: "50", max: "100", step: "5", value: String(pct), "aria-label": "Match percentage" });
    const goBtn = h("button", { class: "btn small", type: "button", onclick: () => load() }, "Search again");
    slider.oninput = () => { pctOut.textContent = `${slider.value}%`; goBtn.classList.add("gold"); };
    slider.onchange = () => { try { localStorage.setItem("tp-dup-pct", slider.value); } catch (e) { /* not kept */ } load(); };
    const controls = h("div", { class: "dup-controls" },
      h("label", { class: "dup-slider" }, h("span", {}, "Match at least"), slider, pctOut), goBtn,
      h("div", { class: "row", style: "flex-basis:100%;gap:8px;align-items:center" }, scopeSel, yearRow,
        h("label", { class: "chk-line small" }, numBox, "Ignore changed numbers (same question asked with new numbers)"), orderSel),
      h("p", { class: "small muted", style: "margin:0;flex-basis:100%" }, "Match % = how many words of the two questions and their options are the same and in the same order. Formatting and maths symbols are ignored. 100% means word for word. Tick Ignore changed numbers to catch the same question asked again with new numbers."));
    let run = 0, shown = 0;
    const letter = k => "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[k] || String(k + 1);
    async function drawGroups(r, from, to) {
      const part = r.groups.slice(from, to);
      const all = await Promise.all(part.map(g => Promise.all(g.ids.map(id => GET(`/api/questions/${id}`).catch(() => null)))));
      list.querySelector(".dup-more")?.remove();
      part.forEach((g, n) => {
        const gi = from + n, m = g.match || g.ids.map((_, k) => ({ pct: k ? g.similarity : 100, with: 0 }));
        list.append(h("div", { class: "dup-group" },
          h("h3", {}, `Group ${gi + 1} · ${g.ids.length} questions · ${(() => { const p = m.slice(1).map(x => x.pct), lo = Math.min(...p), hi = Math.max(...p); return lo >= 100 ? "identical" : lo === hi ? `${lo}% match` : `${lo} to ${hi}% match`; })()}`),
          yearsLine(g.years),
          all[n].map((q, k) => q && questionCard(q, letter(k), [], x => [
            h("span", { class: `pill ${k ? (m[k].pct >= 100 ? "warn" : "navy") : ""}` }, k ? (m[k].pct >= 100 ? `Identical to ${letter(m[k].with)}` : `${m[k].pct}% match with ${letter(m[k].with)}`) : "First of the group"),
            h("a", { class: "btn ghost small", href: `#/bank/${x.id}`, onclick: () => $("#modal").hidden = true }, "Edit"),
            h("button", { class: "btn danger small", type: "button", onclick: async e => {
              e.target.disabled = true;
              try { await DEL(`/api/questions/${x.id}`); toast(`Question ${x.id} deleted`); load(); after(); } catch (err) { toast(err.message); e.target.disabled = false; }
            } }, "Delete")])).filter(Boolean)));
      });
      shown = Math.min(to, r.groups.length);
      if (shown < r.groups.length) list.append(h("button", { class: "btn ghost dup-more", type: "button", onclick: e => { e.target.disabled = true; e.target.textContent = "Loading…"; drawGroups(r, shown, shown + 30); } }, `Show ${Math.min(30, r.groups.length - shown)} more groups`));
      else if (r.total > r.groups.length) list.append(h("p", { class: "small muted" }, `Showing the first ${r.groups.length} groups. Delete some and search again to see the rest.`));
      renderMath(list);
    }
    async function load() {
      const me = ++run; pct = Number(slider.value); goBtn.classList.remove("gold"); goBtn.disabled = true; slider.disabled = true;
      const qp = new URLSearchParams({ min: pct });
      if (numBox.checked) qp.set("numbers", "ignore");
      if (orderSel.value === "size") qp.set("order", "size");
      if (fp && scopeSel.value === "filters") { for (const [k, v] of fp) qp.set(k, v); qp.set("scope", "filters"); if (yFrom.value) qp.set("yfrom", yFrom.value); if (yTo.value) qp.set("yto", yTo.value); }
      info.textContent = scopeSel.value === "filters" && fp ? `Checking the filtered questions at ${pct}% or more…` : `Checking every question at ${pct}% or more…`;
      let r; try { r = await GET(`/api/questions/duplicates?${qp}`); } catch (x) { if (me === run) { info.textContent = x.message; goBtn.disabled = slider.disabled = false; } return; }
      if (me !== run) return;
      goBtn.disabled = slider.disabled = false;
      const skipped = r.pictures ? ` ${r.pictures} question${r.pictures === 1 ? " that is" : "s that are"} only a picture can't be compared and ${r.pictures === 1 ? "is" : "are"} left out.` : "";
      const shortSkip = r.short ? ` ${r.short} question${r.short === 1 ? " is" : "s are"} too short to compare once numbers are ignored.` : "";
      const paraSkip = r.paragraphs ? ` ${r.paragraphs} paragraph question${r.paragraphs === 1 ? " is" : "s are"} left out.` : "";
      info.textContent = (r.total ? `${r.total} group${r.total === 1 ? "" : "s"} of questions that match ${r.min}% or more, among ${r.checked} ${r.filtered ? "filtered questions" : "in the bank"}. Keep one in each group and delete the others. (NTA sometimes repeats a question in a later year; those are real repeats you may want to keep.)`
        : `No questions match ${r.min}% or more among ${r.checked} ${r.filtered ? "filtered questions" : "in the bank"}.${r.min > 50 ? " Lower the match % to look wider." : ""}`) + skipped + paraSkip + shortSkip;
      show(list); shown = 0;
      if (r.groups.length) await drawGroups(r, 0, 30);
    }
    wideModal((b, close) => { b.append(box); show(box, h("div", { class: "qv-head" }, h("b", {}, "Duplicate questions"), h("span", { class: "small" }),
      h("button", { class: "btn ghost small shrink", type: "button", "aria-label": "Close", onclick: close }, "✕")), controls, info, list); load(); });
  }

  // "Asked in 2014, 2021 ×3, Adv 2023": the years of the past-year questions in a group
  function yearsLine(years) {
    const c = new Map(); for (const y of years || []) if (y) c.set(y, (c.get(y) || 0) + 1);
    if (!c.size) return null;
    const keys = [...c.keys()].sort((a, b) => Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, "")) || a.localeCompare(b));
    return h("p", { class: "small", style: "margin:2px 0 8px" }, h("b", {}, "Asked in "), keys.map(k => (c.get(k) > 1 ? `${k} ×${c.get(k)}` : k)).join(", "));
  }

  // ready-made questions keep their options as "(A) …" lines at the end of the text: split them off so they can be clicked
  // a question whose options are kept apart, but whose text also lists them at the end ("(A) 6 (B) 2 (C) 3 (D) 5"):
  // the list is dropped from the text, so the options don't show twice
  function stemOnly(x) {
    const t = String(x.text || ""), opts = Array.isArray(x.options) ? x.options : [];
    const nOpts = opts.filter(o => String(o || "").trim()).length;
    if (!nOpts) return t;
    const html = x.fmt === "html" || /<(p|br|div|li)\b/i.test(t);
    const plain = s => (html ? s.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : s);
    const nz = v => plain(String(v || "")).replace(/\\(?:d?frac|tfrac|text|mathrm|mathbf|rm|left|right|times|cdot|,|;|!|quad)/g, "").replace(/[^0-9a-z\u0080-\uffff]/gi, "").toLowerCase();
    const LAB = /\(\s*([A-Da-d])\s*\)/g;
    const starts = []; let m; while ((m = LAB.exec(t))) if (/[Aa]/.test(m[1])) starts.push(m.index);
    for (let k = starts.length - 1; k >= 0; k--) {
      const tail = plain(t.slice(starts[k]));
      const labs = [...tail.matchAll(/\(\s*([A-Da-d])\s*\)/g)].map(r => r[1].toUpperCase()).join("");
      if (labs !== "ABCD".slice(0, labs.length) || labs.length < Math.min(3, nOpts) || labs.length > 4) continue;
      const parts = tail.split(/\(\s*[A-Da-d]\s*\)/).slice(1);
      if (parts.some(p => p.length > 300)) continue;
      const same = parts.filter((p, i) => { const a = nz(p), b = nz(opts[i]); return a && b && (a === b || a.startsWith(b.slice(0, 24)) || b.startsWith(a.slice(0, 24))); }).length;
      if (same < Math.max(2, parts.length - 1)) continue;
      // cut there, and drop any empty paragraph / line break left open at the end
      let head = t.slice(0, starts[k]);
      head = head.replace(/(?:\s|&nbsp;|<br\s*\/?>|<(?:p|li|ol|ul|div)\b[^>]*>)+$/i, "");
      return head.trimEnd();
    }
    return t;
  }
  function splitOptions(x) {
    if ((x.options || []).some(Boolean) || x.fmt !== "html" || !(x.qtype === "single" || x.qtype === "multi")) return { stem: stemOnly(x), options: x.options || [] };
    const t = x.text || "", at = t.search(/<p>\s*\((A|1)\)/);
    if (at < 0) return { stem: t, options: [] };
    const tail = t.slice(at), re = /<p>\s*\(([A-D1-4])\)\s*([\s\S]*?)<\/p>/g, found = [];
    let m; while ((m = re.exec(tail))) found.push(m[2].trim());
    if (found.length < 2 || found.length > 4 || tail.replace(re, "").trim()) return { stem: t, options: [] };
    return { stem: t.slice(0, at), options: found };
  }
  // options you can click (or a number you can type) to check the answer; "Show answer" reveals it
  function tryIt(x) {
    const box = h("div", { class: "try" }), fb = h("div", { class: "try-fb", "aria-live": "polite" });
    const L = "ABCD", mc = x.qtype === "single" || x.qtype === "multi", ans = String(x.answer || "");
    let done = false;
    const reveal = (msg, good) => { done = true; fb.className = "try-fb " + (good === true ? "ok" : good === false ? "bad" : ""); fb.replaceChildren(msg); again.hidden = false; showBtn.hidden = true; };
    const again = h("button", { class: "link small", type: "button", hidden: true, onclick: () => reset() }, "Try again");
    const showBtn = h("button", { class: "link small", type: "button", onclick: () => mark(null) }, "Show answer");
    let opts = [], input = null, checkBtn = null;
    function mark(picked) {
      if (mc) {
        opts.forEach((b, k) => { b.disabled = true; b.classList.toggle("right", ans.includes(L[k])); b.classList.toggle("wrong", picked != null && picked.includes(L[k]) && !ans.includes(L[k])); });
        if (checkBtn) checkBtn.hidden = true;
      } else if (input) { input.disabled = true; checkBtn.hidden = true; }
      const show = h("span", {}, "Answer: ", h("b", { class: "mono" }, ans.replace(":", " to ")));
      if (picked == null) return reveal(show);
      const good = mc ? [...picked].sort().join("") === ans : (() => { const v = parseFloat(picked); const [lo, hi = lo] = ans.split(":").map(Number); return !isNaN(v) && v >= Math.min(lo, hi) - 1e-9 && v <= Math.max(lo, hi) + 1e-9; })();
      reveal(good ? h("span", {}, "✓ Correct") : h("span", {}, "✗ Not quite. ", show), good);
    }
    function reset() {
      done = false; fb.className = "try-fb"; fb.replaceChildren(); again.hidden = true; showBtn.hidden = false;
      opts.forEach(b => { b.disabled = false; b.classList.remove("right", "wrong", "sel"); b.setAttribute("aria-pressed", "false"); });
      if (input) { input.disabled = false; input.value = ""; checkBtn.hidden = false; }
      if (checkBtn && mc) { checkBtn.hidden = false; checkBtn.disabled = true; }
    }
    const optList = splitOptions(x).options;
    if (mc && optList.some(Boolean)) {
      const multi = x.qtype === "multi";
      if (multi) checkBtn = h("button", { class: "btn small", type: "button", disabled: true, onclick: () => mark(opts.filter(b => b.classList.contains("sel")).map(b => b.dataset.k).join("")) }, "Check");
      opts = optList.map((o, k) => o ? h("button", { type: "button", class: "opt", "data-k": L[k], "aria-pressed": "false", onclick: e => {
        if (done) return; const b = e.currentTarget;
        if (!multi) return mark(L[k]);
        b.classList.toggle("sel"); b.setAttribute("aria-pressed", String(b.classList.contains("sel")));
        checkBtn.disabled = !opts.some(z => z.classList.contains("sel"));
      } }, h("span", { class: "opt-l" }, L[k]), x.fmt === "html" ? richNode(o) : h("span", {}, o)) : null).filter(Boolean);
      opts.forEach(b => renderMath(b));
      box.append(h("div", { class: "opts-i" }, opts), ...(multi ? [h("p", { class: "small muted", style: "margin:0" }, "One or more options may be correct. Pick them, then press Check.")] : []));
    } else if (!mc) {
      input = h("input", { type: "text", inputmode: "decimal", placeholder: x.qtype === "integer" ? "Your answer (integer)" : "Your answer", "aria-label": "Your answer", style: "max-width:200px",
        onkeydown: e => { if (e.key === "Enter") { e.preventDefault(); checkBtn.click(); } } });
      checkBtn = h("button", { class: "btn small", type: "button", onclick: () => input.value.trim() && mark(input.value.trim()) }, "Check");
      box.append(h("div", { class: "row", style: "align-items:center;gap:8px" }, input, checkBtn));
    }
    box.append(h("div", { class: "try-row" }, fb, checkBtn && mc ? checkBtn : null, showBtn, again));
    return box;
  }

  // a question generator shown in the bank list: one entry, a fresh sample each time
  function genCard(t) {
    const sample = h("div", {}, tplSample(t.spec, t.image));
    const card = h("article", { class: "qc gen-qc" },
      h("div", { class: "qc-head" }, h("span", { class: "pill navy" }, "Generator"), h("b", {}, t.title),
        h("span", { class: "small muted qc-meta" }, [t.chapter, t.topic, QT[t.qtype] || (t.qtype === "decimal" ? "Decimal" : "")].filter(Boolean).join(" · ")), lvPill(t.difficulty)),
      sample,
      h("div", { class: "qc-foot" }, h("span", { class: "small muted" }, "Sample numbers. Each paper or practice gets its own."), h("span", { style: "flex:1" }),
        h("button", { class: "btn ghost small", type: "button", onclick: () => { sample.replaceChildren(tplSample(t.spec, t.image)); renderMath(sample); } }, "New numbers"),
        h("a", { class: "btn small", href: `#/templates/${t.id}` }, "Edit")));
    return card;
  }
  // a paragraph (passage) shared by several questions: shown above each of its questions; open on the first of a run
  function psgBox(p, open, label) {
    if (!p) return null;
    const body = h("div", { class: "psg-body" }, p.fmt === "html" ? richNode(p.text) : plainNode(p.text), p.image ? h("img", { src: p.image, alt: "Paragraph figure", class: "bk-img" }) : null);
    if (p.fmt !== "html") renderMath(body);
    return h("details", { class: "psg", open: !!open }, h("summary", {}, h("b", {}, "Paragraph"), h("span", { class: "small muted" }, label || (p.n > 1 ? ` · shared by ${p.n} questions` : ""))), body);
  }
  // one question shown in full in the bank list
  const paperLabel = x => `${x.exam} ${x.year} · ${x.paper}${x.pqno ? ` · Q${x.pqno}` : ""}`;
  function questionCard(x, no, ids, actions, prev) {
    const sameP = x.passage && prev && prev.passage && prev.passage.id === x.passage.id;
    const sol = x.solution ? h("details", { class: "qc-sol" }, h("summary", {}, "Solution")) : null;
    if (sol) sol.addEventListener("toggle", () => { if (sol.open && sol.children.length === 1) { sol.append(x.fmt === "html" ? richNode(x.solution) : plainNode(x.solution)); renderMath(sol); } });
    return h("article", { class: "qc" },
      h("div", { class: "qc-head" }, h("b", { class: "qc-no" }, `${no}.`),
        h("span", { class: "small muted qc-meta" }, [x.chapter, x.topic, x.qstyle === "paragraph" ? "Paragraph" : x.qstyle === "matrix" ? "Match the column" : "", QT[x.qtype]].filter(Boolean).join(" · ")),
        lvPill(x.difficulty), x.neet ? h("span", { class: "pill neet" }, "NEET") : null, x.paper ? h("span", { class: "pill navy" }, paperLabel(x)) : x.source ? h("span", { class: "pill navy" }, x.source) : x.exam ? h("span", { class: "pill" }, x.exam) : null),
      x.pnote ? h("p", { class: "yp-fix small" }, h("b", {}, "Corrected: "), x.pnote) : null,
      psgBox(x.passage, !sameP, sameP ? " · same as the question above" : ""),
      x.fmt === "html" ? richNode(splitOptions(x).stem) : x.text ? plainNode(stemOnly(x)) : null,
      x.image ? h("img", { src: x.image, alt: `Question ${x.id}`, style: "max-width:100%;border-radius:4px" }) : null,
      tryIt(x),
      h("div", { class: "qc-foot" }, sol,
        h("span", { class: "small muted" }, `ID ${x.id}`), h("span", { style: "flex:1" }),
        actions ? actions(x) : [h("button", { class: "btn ghost small", type: "button", onclick: () => viewQuestion(x.id, ids) }, "View"),
          h("a", { class: "btn small", href: `#/bank/${x.id}` }, "Edit")]));
  }

  // read-only pop-up of a bank question; Edit opens the edit screen; arrows step through the list
  function viewQuestion(id, ids) {
    let cur = id, closeFn = null;
    const keys = e => {
      if ($("#modal").hidden) { document.removeEventListener("keydown", keys); return; }
      if (e.key === "Escape") closeFn();
      else if (e.key === "ArrowRight") step(1); else if (e.key === "ArrowLeft") step(-1);
    };
    const step = d => { const i = ids.indexOf(cur) + d; if (i >= 0 && i < ids.length) { cur = ids[i]; draw(); } };
    let bodyEl;
    async function draw() {
      const box = h("div", { class: "qview" }, h("p", { class: "muted small" }, "Loading…"));
      bodyEl.replaceChildren(box);
      let q; try { q = await GET(`/api/questions/${cur}`); } catch (x) { box.replaceChildren(h("p", { class: "err" }, x.message)); return; }
      if (cur !== q.id) return;
      const i = ids.indexOf(cur);
      show(box,
        h("div", { class: "qv-head" }, h("b", {}, `Question ${q.id}`),
          h("span", { class: "small muted" }, i >= 0 ? `${i + 1} of ${ids.length}` : ""),
          h("button", { class: "btn ghost small shrink", type: "button", "aria-label": "Close", onclick: () => closeFn() }, "✕")),
        h("div", { class: "chips" }, [q.paper ? "" : q.exam, q.chapter, q.topic, QT[q.qtype]].filter(Boolean).map(t => h("span", { class: "chip" }, t)),
          lvPill(q.difficulty), q.neet ? h("span", { class: "pill neet" }, "NEET") : null, q.paper ? h("span", { class: "pill navy" }, paperLabel(q)) : q.source ? h("span", { class: "pill navy" }, q.source) : null),
        q.pnote ? h("p", { class: "yp-fix small" }, h("b", {}, "Corrected: "), q.pnote) : null,
        psgBox(q.passage, true),
        q.fmt === "html" ? richNode(splitOptions(q).stem) : q.text ? plainNode(stemOnly(q)) : null,
        q.image ? h("img", { src: q.image, alt: `Question ${q.id}`, style: "max-width:100%;border-radius:4px" }) : null,
        tryIt(q),
        q.solution ? h("details", {}, h("summary", {}, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(q.solution)) : null,
        h("div", { class: "qv-foot" },
          h("button", { class: "btn ghost small", type: "button", disabled: i <= 0, onclick: () => step(-1) }, "‹ Previous"),
          h("button", { class: "btn ghost small", type: "button", disabled: i < 0 || i >= ids.length - 1, onclick: () => step(1) }, "Next ›"),
          h("span", { style: "flex:1" }),
          h("button", { class: "btn small", type: "button", onclick: () => { closeFn(); location.hash = `#/bank/${q.id}`; } }, "Edit")));
      bodyEl.parentElement.scrollTop = 0;
    }
    closeFn = modal((b, close) => { bodyEl = b; closeFn = close; draw(); });
    $("#modal .modal-card").classList.add("wide");
    const m = $("#modal"), obs = new MutationObserver(() => { if (m.hidden) { $("#modal .modal-card").classList.remove("wide"); document.removeEventListener("keydown", keys); obs.disconnect(); } });
    obs.observe(m, { attributes: true, attributeFilter: ["hidden"] });
    document.addEventListener("keydown", keys);
  }

  // ready-made question sets that ship with the portal: one click adds them to the bank
  // chapter and subtopic choosers for one subject, from the chapter list; a name that isn't in the list is kept and marked
  function placePicker(syl, getSubject, ch0, tp0, ids) {
    const chapter = h("select", { id: ids[0] }), topic = h("select", { id: ids[1] });
    let curCh = ch0 || "", curTp = tp0 || "";
    function draw() {
      const chs = sylChapters(syl, getSubject());
      const known = sylFind(chs, curCh);
      if (known) curCh = known.chapter;
      chapter.replaceChildren(h("option", { value: "" }, chs.length ? "Choose a chapter" : "No chapters for this subject yet"),
        ...chs.map(c => h("option", { value: c.chapter, selected: c.chapter === curCh }, c.chapter)),
        curCh && !known ? h("option", { value: curCh, selected: true }, `${curCh} (not in the list)`) : null);
      const tps = known ? known.topics : [];
      const kt = sylTopic(tps, curTp); if (kt) curTp = kt;
      topic.replaceChildren(h("option", { value: "" }, tps.length ? "Choose a subtopic" : "No subtopics"),
        ...tps.map(t => h("option", { value: t, selected: t === curTp }, t)),
        curTp && !kt ? h("option", { value: curTp, selected: true }, `${curTp} (not in the list)`) : null);
    }
    chapter.onchange = () => { curCh = chapter.value; curTp = ""; draw(); };
    topic.onchange = () => { curTp = topic.value; };
    draw();
    return { chapter, topic, draw };
  }
  // a level chooser that keeps one-or-more-correct and paragraph questions at level 4 or 5
  function levelPicker(id, value, getType, getStyle) {
    const sel = h("select", { id }, QLEVELS.map(l => h("option", { value: l, selected: lvOf(value) === l }, lvLabel(l))));
    const note = h("span", { class: "h" });
    const sync = () => {
      const adv = getType() === "multi" || getStyle() === "paragraph";
      [...sel.options].forEach((o, i) => (o.disabled = adv && i < 3));
      if (adv && QLEVELS.indexOf(sel.value) < 3) sel.value = "L4";
      note.textContent = adv ? LV_RULE : QLEVELS.indexOf(sel.value) >= 3 ? "JEE Advanced level" : "JEE Main level";
    };
    sel.addEventListener("change", sync);
    return { sel, note, sync };
  }

  let pendingPsg = null;   // "Add another question to this paragraph": the new question starts with the same paragraph
  route(/^\/bank\/(new|\d+)$/, async (view, id) => {
    const isNew = id === "new";
    const from = isNew ? pendingPsg : null; pendingPsg = null;
    const [qd, S] = await Promise.all([isNew ? Object.assign({ subject: "Physics", chapter: "", topic: "", qtype: "single", difficulty: "L2", exam: "", text: "", image: "", options: ["", "", "", ""], answer: "", solution: "", bank: "main" }, from || {}) : GET(`/api/questions/${id}`), loadSyl(true)]);
    const subject = h("input", { id: "q-subject", value: qd.subject, list: "subj-list", maxlength: 40 });
    const place = placePicker(S.syllabus, () => subject.value, qd.chapter, qd.topic, ["q-chapter", "q-topic"]);
    const chapter = place.chapter, topic = place.topic;
    const qtype = h("select", { id: "q-type" }, Object.entries(QT).map(([k, v]) => h("option", { value: k, selected: qd.qtype === k }, v)));
    const exam = h("input", { id: "q-exam", value: qd.exam || "", list: "exam-list", maxlength: 40, placeholder: "e.g. JEE Main" });
    const qstyle = h("select", { id: "q-style" }, [["", "Normal"], ["paragraph", "Paragraph"], ["matrix", "Match the column"]].map(([k, v]) => h("option", { value: k, selected: (qd.qstyle || "") === k }, v)));
    const lvp = levelPicker("q-diff", qd.difficulty, () => qtype.value, () => qstyle.value), diff = lvp.sel;
    const bank = h("select", { id: "q-bank" }, STORE_TABS.map(([k, t]) => h("option", { value: k, selected: storeOf(qd.bank, qd.subject) === k }, t)));
    const neet = h("input", { id: "q-neet", type: "checkbox", checked: !!Number(qd.neet) });
    const neetBox = h("label", { class: "chk-line" }, neet, " NEET question (also shows in the NEET tab)");
    const syncPlace = () => { place.draw(); neetBox.hidden = !canNeet(subject.value); if (/^(botany|zoology|biology)$/i.test(subject.value.trim())) bank.value = "neet"; else if (bank.value === "neet") bank.value = "main"; };
    subject.addEventListener("input", syncPlace); qstyle.addEventListener("change", () => lvp.sync());
    const text = h("textarea", { id: "q-text", rows: 6 }, qd.text);
    // the paragraph a paragraph question shares with the other questions of the same passage
    const P0 = qd.passage || null;
    const psgText = h("textarea", { id: "q-passage", rows: 5 }, P0 ? P0.text : "");
    let psgImage = P0 ? P0.image || "" : "";
    const psgImgPrev = h("img", { alt: "Paragraph figure", style: "max-width:100%;border-radius:4px" });
    const psgImgIn = h("input", { id: "q-passage-img", type: "file", accept: "image/png,image/jpeg,image/webp" });
    const psgRm = h("button", { class: "btn small ghost", type: "button", onclick: () => { psgImage = ""; showPsgImg(); } }, "Remove picture");
    const showPsgImg = () => { psgImgPrev.hidden = !psgImage; psgRm.hidden = !psgImage; if (psgImage) psgImgPrev.src = psgImage; };
    psgImgIn.onchange = async () => { const f = psgImgIn.files[0]; psgImgIn.value = ""; if (f) { try { psgImage = await shrinkImage(f); showPsgImg(); } catch (e) { toast("That picture could not be read"); } } };
    const psgShared = P0 && P0.n > 1 ? `This paragraph is shared by ${P0.n} questions. A change here changes it for all of them.` : "Questions with the same paragraph share it: it is kept once and shown with each of them.";
    const psgCard = h("fieldset", { class: "psg-edit" }, h("legend", {}, "Paragraph"),
      h("label", { class: "f" }, "Paragraph text", h("span", { class: "h" }, psgShared), psgText),
      h("div", { class: "row" }, field("Paragraph picture (optional)", psgImgIn), psgRm), psgImgPrev,
      !isNew && P0 ? h("button", { class: "btn ghost small", type: "button", onclick: () => {
        pendingPsg = { subject: subject.value, chapter: chapter.value, topic: topic.value, exam: exam.value, bank: bank.value, qstyle: "paragraph", qtype: qtype.value, difficulty: diff.value,
          passage: { id: P0.id, text: psgText.value, image: psgImage, fmt: P0.fmt, n: P0.n + 1 } };
        location.hash = "#/bank/new"; } }, "Add another question to this paragraph") : null);
    const syncPsg = () => { psgCard.hidden = qstyle.value !== "paragraph"; };
    qstyle.addEventListener("change", syncPsg);
    let image = qd.image || "";
    const imgPrev = h("img", { alt: "Question image", style: "max-width:100%;border-radius:4px" });
    const imgIn = h("input", { id: "q-img", type: "file", accept: "image/png,image/jpeg,image/webp" });
    const rmImg = h("button", { class: "btn small ghost", type: "button", onclick: () => { image = ""; showImg(); } }, "Remove diagram");
    const imgSize = h("span", { class: "small muted" });
    const showImg = () => { imgPrev.hidden = !image; rmImg.hidden = !image; if (image) imgPrev.src = image;
      imgSize.textContent = image.startsWith("data:") ? `Diagram ready · ${Math.round(image.length * 0.75 / 1024)} KB` : image ? "Diagram saved" : ""; drawPrev(); };
    const takeImage = async blob => { try { image = await shrinkImage(blob); showImg(); } catch (e) { toast("That picture could not be read"); } };
    imgIn.onchange = () => { const f = imgIn.files[0]; if (f) takeImage(f); imgIn.value = ""; };
    const opts = ["A", "B", "C", "D"].map((L, i) => h("input", { id: `q-opt-${L}`, value: (qd.options || [])[i] || "", placeholder: `Option ${L}` }));
    const optBox = h("div", { style: "display:grid;gap:6px" }, opts.map((o, i) => h("label", { class: "f" }, `Option ${"ABCD"[i]}`, o)));
    const answer = h("input", { id: "q-answer", value: qd.answer, class: "mono", maxlength: 30 });
    const ansHint = h("span", { class: "h" });
    const solution = h("textarea", { id: "q-solution", rows: 4 }, qd.solution || "");
    const err = h("p", { class: "err small" });
    // live preview: exactly what students will see, maths typeset
    const isHtml = qd.fmt === "html";
    const livePrev = h("div", { class: "qprev" });
    let lastField = text, prevT = 0;
    for (const f of [text, solution, ...opts]) f.addEventListener("focus", () => (lastField = f));
    function drawPrev() {
      clearTimeout(prevT);
      prevT = setTimeout(() => {
        const mc = qtype.value === "single" || qtype.value === "multi";
        show(livePrev, h("div", { class: "qprev-h" }, "How students will see it"),
          qstyle.value === "paragraph" && (psgText.value || psgImage) ? psgBox({ text: psgText.value, image: psgImage, fmt: P0 ? P0.fmt : "" }, true, " ") : null,
          text.value ? (isHtml ? richNode(text.value) : plainNode(text.value)) : h("p", { class: "muted small" }, "Type the question to see it here."),
          image ? h("img", { src: image, alt: "Diagram", class: "qprev-img" }) : null,
          mc ? h("div", { class: "qprev-opts" }, opts.map((o, i) => o.value ? h("div", { class: "qprev-opt" }, h("b", {}, `(${"ABCD"[i]}) `), isHtml ? richNode(o.value) : h("span", {}, o.value)) : null)) : null,
          answer.value ? h("p", { class: "small" }, h("b", {}, "Answer: "), answer.value) : null,
          solution.value ? h("details", { open: true }, h("summary", {}, "Solution"), isHtml ? richNode(solution.value) : plainNode(solution.value)) : null);
      }, 250);
    }
    for (const f of [text, solution, answer, ...opts]) f.addEventListener("input", drawPrev);
    // paste a screenshot straight into the form
    const onPaste = e => { const it = [...(e.clipboardData || {}).items || []].find(i => i.type.startsWith("image/")); if (it) { e.preventDefault(); takeImage(it.getAsFile()); toast("Diagram added from clipboard"); } };
    const sync = () => {
      const mc = qtype.value === "single" || qtype.value === "multi";
      optBox.hidden = !mc || (isHtml && !opts.some(o => o.value));
      ansHint.textContent = qtype.value === "single" ? "One letter, e.g. B" : qtype.value === "multi" ? "Letters, e.g. AC" : "A number, e.g. 12 or 4.25, or a range 4.2:4.3";
      lvp.sync(); drawPrev();
    };
    qtype.onchange = sync;
    const preview = qd.source ? h("p", { class: "small" }, h("span", { class: "pill navy" }, qd.source)) : null;
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/bank" }, "‹ Question bank"), h("h1", {}, isNew ? "New question" : `Question ${id}`))), preview,
      h("form", { class: "card", onsubmit: async e => {
        e.preventDefault(); err.textContent = "";
        const psg = qstyle.value === "paragraph" ? { passage_id: P0 ? P0.id : null, passage_text: psgText.value, passage_image: psgImage, passage_fmt: P0 ? P0.fmt || "" : "" } : { passage_text: "", passage_image: "" };
        const body = { ...psg, subject: subject.value, chapter: chapter.value, topic: topic.value, qtype: qtype.value, difficulty: diff.value, text: text.value, image, options: opts.map(o => o.value), answer: answer.value, solution: solution.value, fmt: qd.fmt || "", source: qd.source || "", bank: bank.value, qstyle: qstyle.value, exam: exam.value, neet: canNeet(subject.value) && neet.checked ? 1 : 0 };
        try { if (isNew) { const r = await POST("/api/questions", body); toast("Question saved"); location.hash = `#/bank/${r.id}`; } else { await PUT(`/api/questions/${id}`, body); toast("Saved"); } }
        catch (x) { err.textContent = x.message; }
      } },
        h("datalist", { id: "subj-list" }, ["Physics", "Chemistry", "Mathematics", "Botany", "Zoology"].map(s => h("option", { value: s }))),
        h("div", { class: "row" }, field("Subject", subject), field("Chapter", chapter), field("Subtopic", topic, h("a", { href: "#/syllabus" }, "Change the chapter list"))),
        h("datalist", { id: "exam-list" }, ["JEE Main", "JEE Advanced", "NEET", "EAPCET", "Board"].map(s => h("option", { value: s }))),
        h("div", { class: "row" }, field("Question type", qtype), h("label", { class: "f" }, "Level", lvp.note, diff), field("Exam", exam, "Optional"), field("Bank", bank), field("Style", qstyle, "Paragraph or match the column (JEE Advanced)")),
        neetBox, psgCard,
        h("label", { class: "f" }, "Question", h("span", { class: "h no-math" }, "Type to change words. Tap any maths to change it (it opens like Word's equation editor), or use Insert maths. You can also copy text with equations from Word and paste it here."),
          text),
        h("div", { class: "row" }, field("Diagram (optional)", imgIn, "Choose a picture, or copy a screenshot and press Ctrl+V anywhere on this page. It is made small automatically."), rmImg), imgSize, imgPrev,
        optBox, h("label", { class: "f" }, "Correct answer", ansHint, answer), field("Solution", solution, "Optional. Shown to students after results are published. LaTeX works here too."), livePrev, err,
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save question"),
          !isNew ? h("button", { class: "btn danger", type: "button", onclick: () => confirmBox("Delete this question?", "Delete", async () => { try { await DEL(`/api/questions/${id}`); location.hash = "#/bank"; } catch (x) { toast(x.message); } }) }, "Delete") : null)));
    view.addEventListener("paste", onPaste);
    // imported (HTML) questions: easy editor instead of the raw code
    // (when the options are written inside the question itself, the separate option boxes are not needed)
    const optsInText = isHtml && !opts.some(o => o.value);
    richEditor(text, false, !isHtml); richEditor(solution, false, !isHtml); richEditor(psgText, false, !(P0 && P0.fmt === "html"));
    psgText.addEventListener("input", drawPrev); if (!optsInText) opts.forEach(o => richEditor(o, true, !isHtml));
    sync(); showImg(); syncPlace(); showPsgImg(); syncPsg();
  }, ["central"]);

  // ================================================================ bulk upload of questions
  // Two ways in: text typed or pasted (e.g. from Word) in a simple pattern, or an Excel sheet. Diagrams are picture files
  // matched by file name. Everything is checked and shown before anything is saved.
  const BULK_TYPES = { single: "single", "single correct": "single", scq: "single", mcq: "single", multi: "multi", multiple: "multi", "one or more": "multi", "one or more correct": "multi", "multiple correct": "multi",
    integer: "integer", int: "integer", numerical: "decimal", numeric: "decimal", decimal: "decimal" };
  function bulkAnswer(raw, hasOpts) {
    let a = String(raw == null ? "" : raw).trim().replace(/^\((.*)\)$/, "$1").trim();
    if (hasOpts) { a = a.toUpperCase().replace(/[^A-D1-4]/g, ""); a = a.replace(/[1-4]/g, d => "ABCD"[d - 1]); return [...new Set(a)].sort().join(""); }
    return a.replace(/\s+/g, "").replace(/\s*(to|-)\s*(?=\d)/i, ":");
  }
  function bulkFinish(q, common) {
    const out = Object.assign({ subject: common.subject, chapter: common.chapter, topic: common.topic, difficulty: common.difficulty, exam: common.exam, bank: common.bank, neet: common.neet }, Object.fromEntries(Object.entries(q).filter(([, v]) => v !== "" && v != null)));
    const opts = (q.options || []).map(o => String(o || "").trim());
    const hasOpts = opts.some(Boolean);
    out.options = hasOpts ? [0, 1, 2, 3].map(i => opts[i] || "") : [];
    out.answer = bulkAnswer(q.answer, hasOpts);
    const t = BULK_TYPES[String(q.type || "").trim().toLowerCase()];
    out.qtype = t || (hasOpts ? (out.answer.length > 1 ? "multi" : "single") : /\./.test(out.answer) ? "decimal" : "integer");
    // level: 1-5, L1-L5, a level name, or the older Easy / Medium / Difficult; one-or-more-correct and paragraph go to level 4 at least
    out.difficulty = lvFix(out.difficulty || "L2", out.qtype, out.qstyle);
    // NEET: a "yes" in the NEET column / line, or NEET in the exam; only Physics and Chemistry carry the tag (Botany and Zoology are NEET anyway)
    out.neet = canNeet(out.subject) && (/^(1|y|yes|true|neet)$/i.test(String(out.neet == null ? "" : out.neet).trim()) || /neet/i.test(out.exam || "")) ? 1 : 0;
    out.bank = storeOf(out.bank, out.subject);
    // chapter and subtopic are checked against the chapter list (case and spaces don't matter); a name not in it is a warning
    const warns = [], syl = (SYL_CACHE && SYL_CACHE.syllabus) || null;
    if (syl && out.subject) {
      const chs = sylChapters(syl, out.subject), c = sylFind(chs, out.chapter);
      if (!chs.length) warns.push(`subject "${out.subject}" has no chapter list`);
      else if (!out.chapter) warns.push("no chapter");
      else if (!c) warns.push(`chapter "${out.chapter}" is not in the list`);
      else { out.chapter = c.chapter; const t = sylTopic(c.topics, out.topic);
        if (out.topic && !t) warns.push(`subtopic "${out.topic}" is not in the list`); else if (t) out.topic = t; }
    }
    out.warnings = warns;
    const probs = [];
    if (!String(out.text || "").trim() && !out.diagram) probs.push("no question text");
    if (!out.subject) probs.push("no subject");
    if ((out.qtype === "single" || out.qtype === "multi") && opts.filter(Boolean).length < 2) probs.push("options (A)–(D) missing");
    if (out.qtype === "single" && !/^[A-D]$/.test(out.answer)) probs.push(out.answer ? `answer "${out.answer}" should be one letter A–D` : "no answer");
    if (out.qtype === "multi" && !/^[A-D]{1,4}$/.test(out.answer)) probs.push("answer should be letters like AC");
    if ((out.qtype === "integer" || out.qtype === "decimal") && !/^-?\d+(\.\d+)?(:-?\d+(\.\d+)?)?$/.test(out.answer)) probs.push(out.answer ? `answer "${out.answer}" should be a number` : "no answer");
    // a past-paper question: exam, year, paper and its number in the paper
    if (out.paper) {
      if (!/^(19|20)\d\d$/.test(String(out.year || "").trim())) probs.push("a paper needs its year, like 2026");
      if (!/^\d{1,3}$/.test(String(out.pqno || "").trim())) probs.push("a paper needs the question's number in it");
      if (!out.exam) probs.push("a paper needs its exam (JEE Main or JEE Advanced)");
    }
    if (out.qstyle && !["paragraph", "matrix"].includes(out.qstyle)) delete out.qstyle;
    // a paragraph question: the paragraph text (same text in each of its rows) makes it a paragraph question at level 4 or 5
    if (String(out.passage || "").trim() || String(out.pdiagram || "").trim()) { out.passage = String(out.passage || "").trim(); out.qstyle = "paragraph"; out.difficulty = lvFix(out.difficulty, out.qtype, "paragraph"); }
    out.problems = probs;
    return out;
  }
  // Q1. ... / 1. ... then (A)..(D), Answer:, Solution:, Diagram:, and optional Chapter:/Topic:/Type:/Level:/Subject: lines
  function parseBulkText(src) {
    const lines = String(src || "").replace(/\r/g, "").split("\n");
    const START = /^\s*(?:Q(?:uestion)?\s*\.?\s*(\d+)\s*[.):-]?|(\d+)\s*[.)])\s*(.*)$/i;
    const FIELD = /^\s*(answer|ans|key|solution|sol|explanation|diagram|image|figure|fig|chapter|subtopic|topic|type|level|difficulty|subject|exam|neet|year|paper|note)\s*[:\-–]\s*(.*)$/i;
    const FIELD2 = /^\s*(answer|ans|sol|solution)\s*[.)]?\s+(\S.*)$/i;   // "Ans. (B)", "Sol. Using ..."
    const OPT = /^\s*\(?([A-Da-d])\s*[).]\s*(.*)$/;
    const out = []; let cur = null, where = "text";
    const push = () => { if (cur) out.push(cur); };
    for (const raw of lines) {
      let line = raw.replace(/\s+$/, "");
      const st = START.exec(line);
      if (st && (!cur || where !== "solution" || /^\s*Q/i.test(line))) {
        push(); cur = { no: st[1] || st[2], text: "", options: [], answer: "", solution: "" }; where = "text";
        line = st[3] || ""; if (!line.trim()) continue;   // the rest of the line is read like any other (it may hold the options)
        if (!/\(A\)/.test(line)) { cur.text = line; continue; }
      }
      if (!cur) { if (line.trim()) { cur = { no: "", text: line, options: [], answer: "", solution: "" }; where = "text"; } continue; }
      const fd = FIELD.exec(line) || FIELD2.exec(line);
      if (fd) {
        const k = fd[1].toLowerCase(), v = fd[2].trim();
        if (/^(answer|ans|key)$/.test(k)) { cur.answer = v; where = "answer"; }
        else if (/^(solution|sol|explanation)$/.test(k)) { cur.solution = v; where = "solution"; }
        else if (/^(diagram|image|figure|fig)$/.test(k)) { cur.diagram = v; where = "meta"; }
        else { cur[{ level: "difficulty", subtopic: "topic", note: "pnote" }[k] || k] = v; if (k === "paper" && cur.no) cur.pqno = cur.no; where = "meta"; }
        continue;
      }
      if (where === "solution") { cur.solution += (cur.solution ? "\n" : "") + line; continue; }
      // several options on one line: (A) 2 m (B) 4 m (C) 6 m (D) 8 m
      // ...also at the end of the question line: "Which are vectors? (A) velocity (B) speed (C) force (D) mass"
      const at = line.search(/\(A\)/);
      if (at >= 0 && /\(B\)/.test(line.slice(at)) && (where === "text" || where === "opt")) {
        const pre = line.slice(0, at).trim(), parts = line.slice(at).split(/\(([A-D])\)\s*/).filter((x, i) => i > 0);
        if (pre && where === "text") cur.text += (cur.text ? "\n" : "") + pre;
        for (let i = 0; i < parts.length; i += 2) cur.options["ABCD".indexOf(parts[i])] = (parts[i + 1] || "").trim();
        where = "opt"; cur.lastOpt = parts[parts.length - 2]; continue;
      }
      const op = OPT.exec(line);
      if (op && (where === "text" || where === "opt") && (op[1].toUpperCase() !== "A" || !cur.options.length)) { cur.options["ABCD".indexOf(op[1].toUpperCase())] = op[2].trim(); where = "opt"; cur.lastOpt = op[1].toUpperCase(); continue; }
      if (where === "opt" && line.trim() && cur.lastOpt) { const k = "ABCD".indexOf(cur.lastOpt); cur.options[k] += "\n" + line; continue; }
      if (where === "text") cur.text += (cur.text ? "\n" : "") + line;
    }
    push();
    return out.map(q => Object.assign(q, { text: q.text.trim(), solution: q.solution.trim() }));
  }
  function parseBulkSheet(rows) {
    if (!rows.length) return [];
    const key = k => String(k).toLowerCase().replace(/[^a-z]/g, "");
    const pick = (r, ...names) => { for (const [k, v] of Object.entries(r)) if (names.includes(key(k))) return v == null ? "" : String(v); return ""; };
    return rows.map((r, i) => ({ no: String(i + 2), text: pick(r, "question", "questiontext", "q"), options: ["a", "b", "c", "d"].map(L => pick(r, "option" + L, "opt" + L, L)),
      answer: pick(r, "answer", "ans", "key", "correctanswer"), solution: pick(r, "solution", "sol", "explanation"), diagram: pick(r, "diagram", "image", "figure", "picture"),
      subject: pick(r, "subject"), chapter: pick(r, "chapter"), topic: pick(r, "topic", "subtopic"), type: pick(r, "type", "questiontype"), difficulty: pick(r, "level", "difficulty"), exam: pick(r, "exam"), neet: pick(r, "neet"),
      year: pick(r, "year"), paper: pick(r, "paper", "shift"), pqno: pick(r, "paperqno", "qno", "questionno", "papernumber"), pnote: pick(r, "note", "correction", "correctionnote"), qstyle: pick(r, "style"),
      passage: pick(r, "passage", "paragraph", "comprehension", "passagetext"), pdiagram: pick(r, "passagediagram", "paragraphdiagram", "passagepicture", "paragraphpicture", "passageimage") }))
      .filter(q => q.text || q.options.some(Boolean) || q.answer);
  }
  // ================================================================ question templates
  // A template is one question with blanks ({u}, {theta}), a range for each blank and formulas for the answer and
  // the wrong options. The portal makes a fresh version whenever one is needed; versions used in papers are saved
  // as ordinary Portal-bank questions.
  const TPL_TYPES = [["single", "Single correct (options made automatically)"], ["integer", "Integer answer"], ["decimal", "Decimal answer"]];
  function tplSample(spec, image, form) {
    try {
      const v = window.TPL.make(spec, form == null ? {} : { form });
      return h("div", { class: "tpl-sample" },
        plainNode(v.text), image ? h("img", { src: image, alt: "Diagram", class: "qprev-img" }) : null,
        v.options ? h("div", { class: "qprev-opts" }, v.options.map((o, i) => h("div", { class: "tpl-opt" + ("ABCD"[i] === v.answer ? " right" : "") }, h("b", {}, `(${"ABCD"[i]}) `), o))) : null,
        h("p", { class: "small", style: "margin:6px 0 0" }, h("b", {}, "Answer: "), v.options ? `${v.answer} (${v.exact})` : v.exact || v.answer,
          v.exact && v.answer.includes(":") ? h("span", { class: "muted" }, ` · accepted ${v.answer.replace(":", " to ")}`) : null),
        v.solution ? h("details", {}, h("summary", { class: "small" }, "Solution"), plainNode(v.solution)) : null);
    } catch (e) { return h("p", { class: "err small" }, "⚠ " + e.message); }
  }
  const tplVariety = n => (n >= 1e6 ? "1,000,000+" : n.toLocaleString("en-IN"));
  // "50 number sets × 3 forms = 150" for a generator with forms, else just the number
  const tplCount = (total, sets, forms) => (forms > 1 && sets ? `${tplVariety(sets)} number sets × ${forms} forms = ${tplVariety(total)}` : tplVariety(total));
  const TPL_MIN_VERSIONS = 4;
  const tplCountOf = spec => { const v = window.TPL.varietyInfo(spec); return tplCount(v.total, v.sets, v.forms); };
  // ---- generators written in Word (tables) or as text (pasted): "Label: value" parts
  const GEN_LABELS = { name: "title", title: "title", subject: "subject", chapter: "chapter", topic: "topic", level: "difficulty", difficulty: "difficulty", type: "qtype", questiontype: "qtype",
    question: "text", numbersthatchange: "vars", numbers: "vars", variables: "vars", workedoutvalues: "calcs", workedout: "calcs", calculations: "calcs",
    answerformula: "answer", answer: "answer", unit: "unit", roundto: "decimals", round: "decimals", decimals: "decimals", decimalplaces: "decimals",
    wrongoption: "wrong", wrongoption1: "wrong1", wrongoption2: "wrong2", wrongoption3: "wrong3", wrongoptions: "wrongs", condition: "condition", solution: "solution" };
  const genKey = l => GEN_LABELS[String(l || "").toLowerCase().replace(/[^a-z0-9]/g, "")];
  // Word's own equations come through with escaped braces; turn \{u\} back into {u}
  const unBrace = t => String(t || "").replace(/\\\{\s*(=?[^{}\\]*?)\s*\\\}/g, "{$1}");
  // rows after a "Form 2" (3, 4) heading belong to that form; numbers, worked values and condition stay shared
  const FORM_KEYS = new Set(["text", "answer", "unit", "decimals", "wrong", "wrong1", "wrong2", "wrong3", "wrongs", "solution"]);
  const formHead = l => { const m = /^\s*form\s*([1-4])\b/i.exec(String(l || "")); return m ? Number(m[1]) - 1 : null; };
  function genFromPairs(pairs) {
    const g = {}, fg = [];
    let form = 0;
    for (const [label, value] of pairs) {
      const fh = formHead(label);
      if (fh != null && !genKey(label)) { form = fh; if (form && !fg[form]) fg[form] = {}; continue; }
      const k = genKey(label); if (!k || !String(value || "").trim()) continue;
      const tgt = form && FORM_KEYS.has(k) ? fg[form] : g;
      tgt[k] = (tgt[k] ? tgt[k] + "\n" : "") + String(value).trim();
    }
    if (!g.text && !g.answer && !g.title) return null;
    const num = x => { const v = Number(String(x).trim()); return Number.isFinite(v) ? v : null; };
    const vars = String(g.vars || "").split(/\n|;/).map(l => l.trim()).filter(Boolean).map(l => {
      const m = /^([A-Za-z_]\w*)\s*[:=]\s*(.+)$/.exec(l); if (!m) return { name: l, bad: true };
      const r = /^(-?[\d.]+(?:e[+-]?\d+)?)\s*(?:to|–|—|\.\.)\s*(-?[\d.]+(?:e[+-]?\d+)?)\s*(?:,?\s*(?:step|in steps of|steps? of)\s*(-?[\d.]+(?:e[+-]?\d+)?))?$/i.exec(m[2].trim());
      return r ? { name: m[1], from: num(r[1]), to: num(r[2]), step: r[3] ? num(r[3]) : 1, list: "" } : { name: m[1], list: m[2].replace(/[^\d.,eE+\-\s]/g, "").trim() };
    });
    const calcs = String(g.calcs || "").split(/\n|;/).map(l => l.trim()).filter(Boolean).map(l => { const m = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(l); return m ? { name: m[1], formula: m[2] } : { name: "", formula: l }; });
    const wrongs = [g.wrong1, g.wrong2, g.wrong3, ...String(g.wrong || g.wrongs || "").split("\n")].map(x => String(x || "").trim()).filter(Boolean).slice(0, 3);
    const t = String(g.qtype || "").toLowerCase();
    const qtype = /int|whole/.test(t) ? "integer" : /dec|num/.test(t) ? "decimal" : "single";
    const level = lvOf(g.difficulty || "L2");
    const subj = /chem/i.test(g.subject) ? "Chemistry" : /math/i.test(g.subject) ? "Mathematics" : "Physics";
    return { title: (g.title || "").trim(), subject: subj, chapter: (g.chapter || "").trim(), topic: (g.topic || "").trim(), difficulty: level, image: "",
      qtype, text: unBrace(g.text), solution: unBrace(g.solution), vars, calcs, answer: (g.answer || "").trim(), wrongs, unit: (g.unit || "").trim(),
      decimals: Math.max(0, Math.min(4, parseInt(g.decimals, 10) >= 0 ? parseInt(g.decimals, 10) : 2)), condition: (g.condition || "").trim(),
      forms: fg.slice(1).filter(Boolean).map(f => ({ text: unBrace(f.text || ""), answer: (f.answer || "").trim(), unit: (f.unit || "").trim(), solution: unBrace(f.solution || ""),
        decimals: parseInt(f.decimals, 10) >= 0 ? Math.min(4, parseInt(f.decimals, 10)) : "",
        wrongs: [f.wrong1, f.wrong2, f.wrong3, ...String(f.wrong || f.wrongs || "").split("\n")].map(x => String(x || "").trim()).filter(Boolean).slice(0, 3) }))
        .filter(f => [f.text, f.answer, f.solution, ...f.wrongs].some(Boolean)).slice(0, 3) };
  }
  // text: generators separated by --- lines (or a new "Name:" line); a label starts a part, following lines continue it
  function genFromText(src) {
    const out = []; let pairs = [], cur = null;
    const done = () => { if (cur) pairs.push(cur); cur = null; if (pairs.length) { const g = genFromPairs(pairs); if (g) out.push(g); } pairs = []; };
    for (const raw of String(src || "").replace(/\r/g, "").split("\n")) {
      const line = raw.replace(/^\s*[*#>-]+\s+(?=\S)/, "").replace(/\*\*/g, "");
      if (/^\s*(-{3,}|={3,}|_{3,})\s*$/.test(line)) { done(); continue; }
      if (/^\s*form\s*[1-4]\s*:?\s*$/i.test(line)) { if (cur) pairs.push(cur); cur = null; pairs.push([line.replace(/:/, "").trim(), ""]); continue; }
      const m = /^\s*([A-Za-z][A-Za-z0-9 \-]{1,30}?)\s*:\s*(.*)$/.exec(line);
      if (m && genKey(m[1])) {
        if (genKey(m[1]) === "title" && pairs.length + (cur ? 1 : 0) > 2) done();
        if (cur) pairs.push(cur); cur = [m[1], m[2]]; continue;
      }
      if (cur) cur[1] += "\n" + line;
    }
    done();
    return out;
  }
  // ---- generators use the question bank's own chapter and subtopic names, so their questions sit with the bank's
  let _bankTopics = null;
  async function bankTopics() { if (!_bankTopics) _bankTopics = (await GET("/api/bank-topics")).rows.map(r => Object.assign(r, { n: Number(r.n) })); return _bankTopics; }
  const MSTOP = new Set("and the with of on in for by to from between at into its their an as is are using single body concepts concept miscellaneous mixed general other".split(" "));
  const mwords = t => new Set(String(t || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => (w.length > 2 || ["ap", "gp", "hp", "ph", "ka", "kb"].includes(w)) && !MSTOP.has(w)).map(w => w.replace(/ies$/, "y").replace(/([^s])s$/, "$1")));
  // the bank subtopic that best fits a generator (by its chapter, subtopic and name); null if nothing fits
  // words rare in the bank (atwood, rough, pseudo) count more than common ones (block, force)
  const MSYN = { floor: "horizontal", table: "horizontal", ground: "horizontal", hanging: "connected pulley string", rope: "string", lift: "elevator", maximum: "range time flight", height: "maximum",
    // short names teachers use for chapters
    nlm: "newton law", wpe: "work power energy", com: "center mass", shm: "simple harmonic", ktg: "ktg thermodynamic", emf: "emf", rbd: "rigid body", rotation: "rigid body", rotational: "rigid body",
    atwood: "pulley string tension", pulley: "pulley string tension", projected: "projectile", projectile: "projectile", oblique: "ground", centre: "center",
    progression: "progression", ap: "arithmetic progression", gp: "geometric progression", hp: "harmonic progression", lcd: "limit continuity differentiability", pnc: "permutation combination",
    goc: "general organic", orm: "organic reaction mechanism", iupac: "iupac nomenclature", ph: "acid base weak", ka: "weak acid", kb: "weak base" };
  const msyn = ws => { for (const w of [...ws]) if (MSYN[w]) MSYN[w].split(" ").forEach(x => ws.add(x)); return ws; };
  function bankMatch(g, rows) { const m = bankGuess(g, rows); return m && m.score >= 1.5 ? m.row : null; }
  // the best subtopic with a score, and whether it is clearly ahead of the best one in another chapter
  // g.text (the question itself) counts too, a little less than the name and subtopic
  function bankGuess(g, rows) {
    const subj = String(g.subject || "").toLowerCase(), mine = rows.filter(r => r.listed && r.topic && (r.subject.toLowerCase() === subj || (/^math/.test(subj) && /^math/i.test(r.subject))));
    if (!mine.length) return null;
    const df = new Map(); for (const r of mine) for (const w of new Set([...mwords(r.topic), ...mwords(r.chapter)])) df.set(w, (df.get(w) || 0) + 1);
    const idf = w => Math.log((mine.length + 1) / ((df.get(w) || 0) + 0.5));
    const gt = msyn(mwords(`${g.topic} ${g.title}`)), gc = msyn(mwords(g.chapter)), gx = msyn(mwords(String(g.text || "").replace(/\{[^}]*\}/g, " ").replace(/\\[a-z]+/gi, " ")));
    // the old chapter name sharing most of a chapter's words (Kinematics-2D vs Projectile Motion won't, NLM vs Newton's Laws will)
    const chapFit = new Map(); for (const r of mine) if (!chapFit.has(r.chapter)) { const cw = mwords(r.chapter); chapFit.set(r.chapter, cw.size && [...cw].filter(w => gc.has(w)).length / cw.size >= 0.5 ? 2 : 0); }
    const scored = mine.map(r => {
      const bt = mwords(r.topic), bc = mwords(r.chapter);
      let sc = 0;
      for (const w of new Set([...bt, ...bc])) { if (gt.has(w)) sc += idf(w) * (bt.has(w) ? 1 : 0.8); else if (gc.has(w)) sc += idf(w) * 0.5; else if (gx.has(w)) sc += idf(w) * 0.4; }
      sc = sc / Math.pow(bt.size + 1, 0.3) + (r.chapter === g.chapter ? 2 : chapFit.get(r.chapter)) + (r.topic === g.topic ? 6 : 0) + Math.log10(r.n + 1) * 0.05;
      return { row: r, score: sc };
    }).sort((a, b) => b.score - a.score);
    const top = scored[0], other = scored.find(x => x.row.chapter !== top.row.chapter);
    return { row: top.row, score: top.score, sure: top.score >= 2.5 && (!other || top.score >= other.score * 1.4) };
  }
  const inBank = (g, rows) => rows.some(r => r.listed && (r.subject.toLowerCase() === String(g.subject || "").toLowerCase() || (/^math/i.test(r.subject) && /^math/i.test(g.subject || ""))) && r.chapter === g.chapter && (r.topic || "") === (g.topic || ""));
  // chapter + subtopic dropdowns filled from the chapter list (the same list as the bank). A generator can't add its own:
  // a name not in the list shows as "(not in the list)" until one from the list is chosen.
  function placePick(g, rows, onchange) {
    const subj = String(g.subject || "").toLowerCase(), mine = rows.filter(r => r.listed && (r.subject.toLowerCase() === subj || (/^math/.test(subj) && /^math/i.test(r.subject))));
    const chap = h("select", { "aria-label": "Chapter" }), top = h("select", { "aria-label": "Subtopic" });
    const chs = [...new Set(mine.map(r => r.chapter))];
    const fillTop = () => {
      const ts = mine.filter(r => r.chapter === g.chapter && r.topic).map(r => r.topic);
      const keep = g.topic && !ts.includes(g.topic) ? [h("option", { value: g.topic, selected: true }, `${g.topic} (not in the list)`)] : [];
      top.replaceChildren(h("option", { value: "" }, ts.length ? "— no subtopic —" : "— no subtopics in this chapter —"), ...keep, ...ts.map(t => h("option", { value: t, selected: t === g.topic }, t)));
    };
    const fillChap = () => chap.replaceChildren(...(!g.chapter ? [h("option", { value: "", selected: true }, chs.length ? "— choose chapter —" : "— no chapters for this subject —")] : []),
      ...(g.chapter && !chs.includes(g.chapter) ? [h("option", { value: g.chapter, selected: true }, `${g.chapter} (not in the list)`)] : []),
      ...chs.map(c => h("option", { value: c, selected: c === g.chapter }, c)));
    fillChap(); fillTop();
    chap.onchange = () => { g.chapter = chap.value; g.topic = ""; fillTop(); onchange && onchange(); };
    top.onchange = () => { g.topic = top.value; onchange && onchange(); };
    return h("div", { class: "place-pick" }, chap, top);
  }
  function wordGenBox() {
    wideModal((b, close) => {
      let mode = "word", found = [];
      const seg = h("div", { class: "seg", role: "group", "aria-label": "How" });
      const fileIn = h("input", { type: "file", accept: ".docx", id: "gen-file" }), note = h("p", { class: "small" });
      const ta = h("textarea", { id: "gen-text", rows: 12, class: "mono bk-text", spellcheck: "false", placeholder: "Paste generators here (Name: … Subject: … Question: … ---)" });
      const wordPane = h("div", { style: "display:grid;gap:10px" },
        h("div", { class: "bk-tpl" }, h("div", {}, h("b", {}, "1. "), "Download the Word file. It has short filling rules, two examples and empty tables."),
          h("a", { class: "btn gold small", href: "/generator-template.docx", download: "question-generator.docx" }, "Download Word file")),
        h("p", { class: "small", style: "margin:0" }, h("b", {}, "2. "), "Fill the tables, then choose the file:"), fileIn, note);
      const textPane = h("div", { style: "display:grid;gap:8px", hidden: true },
        h("p", { class: "small", style: "margin:0" }, "Paste generators written as “Label: value” lines (Name:, Subject:, Question:, Numbers that change:, Answer formula: …), the same labels as the Word tables. Several can be pasted at once, separated by ---."), ta);
      const res = h("div", { class: "gen-res" }), err = h("p", { class: "err small" });
      const saveBtn = h("button", { class: "btn gold", type: "button", hidden: true }, "Save");
      const drawSeg = () => { seg.replaceChildren(...[["word", "Word file"], ["text", "Paste text"]].map(([k, l]) => h("button", { type: "button", class: mode === k ? "on" : "", "aria-pressed": String(mode === k), onclick: () => { mode = k; drawSeg(); } }, l)));
        wordPane.hidden = mode !== "word"; textPane.hidden = mode !== "text"; };
      drawSeg();
      let fromWord = [];
      fileIn.onchange = async () => {
        const f = fileIn.files[0]; if (!f) return; note.textContent = "Reading…";
        try {
          await need("jszip", "katex", "docx");
          const r = await window.DocxQ.read(await f.arrayBuffer());
          const tables = r.pairTables.filter(tb => !tb.example);
          // a picture anywhere in a generator's table becomes its diagram (uploaded once, made small)
          const TOK = /\[\[img:(\d+)(?::\d+)?\]\]/g, links = {};
          const want = new Set(tables.flatMap(tb => tb.rows.flatMap(rw => [...String(rw[1] || "").matchAll(TOK)].map(m => +m[1]))));
          let up = 0;
          for (const i of want) {
            const im = r.images[i]; if (!im || !im.ok) continue;
            note.textContent = `Uploading diagrams… ${++up} of ${want.size}`;
            try { links[i] = (await POST("/api/images", { data: await shrinkImage(im.blob) })).url; } catch (e) { /* left without diagram */ }
          }
          fromWord = tables.map(tb => {
            let image = "";
            const rows = tb.rows.map(([l, v]) => [l, String(v || "").replace(TOK, (_, i) => { if (!image && links[+i]) image = links[+i]; return ""; }).replace(/[ \t]+\n/g, "\n").trim()]);
            const g = genFromPairs(rows); if (g) g.image = image; return g;
          }).filter(g => g && (g.text || "").trim());
          const withPic = fromWord.filter(g => g.image).length;
          note.textContent = `${fromWord.length} filled generator${fromWord.length === 1 ? "" : "s"} found${withPic ? `, ${withPic} with a diagram` : ""} (examples and empty tables are skipped).`;
        } catch (e) { fromWord = []; note.textContent = "This Word file could not be read."; }
      };
      async function check() {
        err.textContent = "";
        found = mode === "word" ? fromWord : genFromText(ta.value);
        const rows = await bankTopics().catch(() => []);
        for (const g of found) if (!g._matched) { g._matched = true; g._was = `${g.chapter}${g.topic ? " / " + g.topic : ""}`; if (!inBank(g, rows)) { const m = bankMatch(g, rows); if (m) { g.chapter = m.chapter; g.topic = m.topic; } } }
        if (!found.length) { err.textContent = mode === "word" ? "Choose a filled Word file first." : "Nothing found. Each generator needs at least Name:, Question: and Answer formula: lines."; show(res); saveBtn.hidden = true; return; }
        // the same generator twice (already saved, or repeated in this file) is skipped
        const have = new Map(((await GET("/api/templates").catch(() => ({ rows: [] }))).rows || []).map(r => [window.TPL.key(r.spec), r.title])), seen = new Map();
        const okN = found.filter((g, i) => { g.errs = window.TPL.check(g); if (!g.title) g.errs.unshift("no Name"); if (!g.errs.length) { try { window.TPL.make(g); } catch (e) { g.errs.push(e.message); } }
          if (!g.errs.length) { const n = window.TPL.varietyInfo(g).total; if (n < TPL_MIN_VERSIONS) g.errs.push(`only ${n} different version${n === 1 ? "" : "s"} possible — a generator needs at least ${TPL_MIN_VERSIONS}: widen the number ranges`); }
          const k = window.TPL.key(g); if (have.has(k)) g.errs.push(`already in the portal as “${have.get(k)}” — not saved again`); else if (seen.has(k)) g.errs.push(`same as no. ${seen.get(k)} above — not saved twice`); else seen.set(k, i + 1); return !g.errs.length; }).length;
        show(res, h("p", { class: "small", style: "margin:0" }, h("b", {}, `${okN} of ${found.length} ready.`), okN < found.length ? (found.some(g => g.errs.some(e => !/not saved (again|twice)/.test(e))) ? " The red ones are skipped when saving; fix them in the file (or in the editor after saving the rest)." : " The red ones are duplicates and are skipped.") : " Check the sample numbers and answers, then save."),
          ...found.map((g, i) => h("div", { class: "bk-item" + (g.errs.length ? " bad" : "") },
            h("div", { class: "bk-meta small" }, h("b", {}, `${i + 1}. ${g.title || "(no name)"}`), ` · ${g.subject}${g.chapter ? " · " + g.chapter : ""} · ${TPL_TYPES.find(x => x[0] === g.qtype)[1].replace(/ \(.*/, "")} · ${g.difficulty}`),
            g.errs.length ? h("p", { class: "err small", style: "margin:4px 0" }, "⚠ " + g.errs.join("; ")) : h("div", {},
              h("div", { class: "small place-row" }, h("b", {}, "Bank chapter & subtopic: "), placePick(g, rows), g._was && g._was !== `${g.chapter}${g.topic ? " / " + g.topic : ""}` ? h("span", { class: "muted" }, ` (file said: ${g._was})`) : null),
              h("p", { class: "small muted", style: "margin:2px 0" }, `${tplCountOf(g)} versions possible. One sample${(g.forms || []).length ? " of each form" : ""}:`),
                ...window.TPL.formsOf(g).map((_, k, all) => h("div", {}, all.length > 1 ? h("b", { class: "small" }, `Form ${k + 1}`) : null, tplSample(g, g.image || "", all.length > 1 ? k : null)))))));
        saveBtn.hidden = !okN; saveBtn.textContent = `Save ${okN} generator${okN === 1 ? "" : "s"}`;
      }
      saveBtn.onclick = async () => {
        saveBtn.disabled = true; let saved = 0; const fails = [];
        for (const g of found.filter(x => !x.errs.length)) {
          saveBtn.textContent = `Saving ${saved + 1}…`;
          // during a portal restart, wait and try again (up to ~2 minutes); a generator never saves twice
          for (let wait = 0; ; wait++) {
            try { await POST("/api/templates", Object.assign({}, g, { placeChosen: true })); saved++; break; }
            catch (e) {
              if (e.restart && wait < 24) { saveBtn.textContent = `Portal restarting — waiting… (${saved} saved)`; await new Promise(ok => setTimeout(ok, 5000)); continue; }
              if (/already in the portal/.test(e.message)) { saved++; break; }
              fails.push(`${g.title}: ${e.message}`); break;
            }
          }
        }
        close(); toast(`${saved} generator${saved === 1 ? "" : "s"} saved`);
        if (fails.length) modal((b2, c2) => b2.append(h("h2", {}, "Some were not saved"), h("ul", { class: "err small" }, fails.map(f => h("li", {}, f))), h("button", { class: "btn", type: "button", onclick: c2 }, "OK")));
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      };
      b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Add generators from Word or text"), seg, wordPane, textPane,
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => check() }, "Check"), saveBtn, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel")), err, res));
    });
  }
  // many Word files (or one .zip of them) at once: every chapter in one go. Generators keep the chapter, subtopic and level
  // written in their file. Subtopics that are not in the chapter list yet are shown with a tick box and added first; then the
  // generators are saved 25 at a time (the portal checks each one exactly like a single save). Problems can be downloaded as a list.
  function bulkGenBox() {
    wideModal((b, close) => {
      const fileIn = h("input", { type: "file", accept: ".docx,.zip", multiple: true, id: "bulk-file" });
      const note = h("p", { class: "small" }), res = h("div", { style: "display:grid;gap:10px" }), err = h("p", { class: "err small" });
      const goBtn = h("button", { class: "btn gold", type: "button", hidden: true }, "Save");
      const TOK = /\[\[img:(\d+)(?::\d+)?\]\]/g, CHUNK = 25;
      let gens = [], probs = [], newTops = [], docs = [], busy = false;
      const tick = () => new Promise(ok => setTimeout(ok, 0));
      const probList = () => csv([["file", "table no.", "name", "chapter", "subtopic", "problem"], ...probs.map(p => [p.file, p.table, p.title, p.chapter, p.topic, p.problem])]);
      const probBtn = label => h("button", { class: "btn ghost small", type: "button", onclick: () => download("generator_problems.csv", probList()) }, label);
      async function readAll(files) {
        await need("jszip", "katex", "docx");
        const list = [];
        for (const f of files) {
          if (/\.zip$/i.test(f.name)) {
            const z = await window.JSZip.loadAsync(f);
            for (const e of Object.values(z.files)) if (!e.dir && /\.docx$/i.test(e.name) && !/(^|\/)(~\$|\._|__MACOSX)/.test(e.name)) list.push({ name: e.name.split("/").pop(), buf: () => e.async("arraybuffer") });
          } else if (/\.docx$/i.test(f.name)) list.push({ name: f.name, buf: () => f.arrayBuffer() });
        }
        return list.sort((x, y) => x.name.localeCompare(y.name));
      }
      fileIn.onchange = async () => {
        if (busy || !fileIn.files.length) return;
        busy = true; goBtn.hidden = true; err.textContent = ""; show(res); gens = []; probs = []; newTops = []; docs = [];
        try {
          const list = await readAll([...fileIn.files]);
          if (!list.length) { note.textContent = "No Word files found. Choose .docx files or a .zip of them."; return; }
          const syl = (await loadSyl(true)).syllabus;
          const want = new Map();   // subtopics not in the list yet, per subject and chapter
          for (const [fi, d] of list.entries()) {
            note.textContent = `Reading ${fi + 1} of ${list.length}: ${d.name}…`; await tick();
            let r; try { r = await window.DocxQ.read(await d.buf()); } catch (e) { probs.push({ file: d.name, table: "", title: "", chapter: "", topic: "", problem: "This Word file could not be read." }); continue; }
            docs[fi] = { name: d.name, images: r.images, links: {} };
            const tables = r.pairTables.filter(tb => !tb.example);
            for (const [ti, tb] of tables.entries()) {
              let img = null;
              const rows = tb.rows.map(([l, v]) => [l, String(v || "").replace(TOK, (_, i) => { if (img == null) img = +i; return ""; }).replace(/[ \t]+\n/g, "\n").trim()]);
              const g = genFromPairs(rows); if (!g || !(g.text || "").trim()) continue;
              g._doc = fi; g._img = img; g._table = ti + 1;
              const fail = m => probs.push({ file: d.name, table: ti + 1, title: g.title || "", chapter: g.chapter || "", topic: g.topic || "", problem: m });
              const errs = window.TPL.check(g); if (!g.title) errs.unshift("no Name");
              if ((g.forms || []).length > 3) errs.push("more than 4 forms (the portal allows at most 4)");
              const long = [g.condition, g.answer, ...(g.wrongs || []), ...(g.calcs || []).map(c => c.formula), ...(g.vars || []).map(v => v.list)].some(x => String(x || "").trim().length > 10000);
              if (long) errs.push("a formula or condition is over 10,000 characters (the portal's limit)");
              if (!errs.length) { try { window.TPL.make(g); } catch (e) { errs.push(e.message); } }
              if (!errs.length) { try { const n = window.TPL.varietyInfo(g).total; if (n < TPL_MIN_VERSIONS) errs.push(`only ${n} different version${n === 1 ? "" : "s"} possible (a generator needs at least ${TPL_MIN_VERSIONS})`); } catch (e) { errs.push(e.message); } }
              const sk = sylSubject(syl, g.subject), ch = sk ? sylFind(syl[sk], g.chapter) : null;
              if (!sk) errs.push(`subject “${g.subject || ""}” is not in the chapter list`);
              else if (!ch) errs.push(`chapter “${g.chapter || ""}” is not in the chapter list`);
              if (errs.length) { fail(errs.join("; ")); continue; }
              g.subject = sk; g.chapter = ch.chapter;
              if (g.topic) {
                const hit = ch.topics.find(t => sylNorm(t) === sylNorm(g.topic)) || ch.topics.find(t => sylLoose(t) === sylLoose(g.topic));
                if (hit) g.topic = hit;
                else { const k = `${sk}\u0001${ch.chapter}\u0001${sylNorm(g.topic)}`; if (!want.has(k)) want.set(k, { subject: sk, chapter: ch.chapter, name: g.topic, n: 0, on: true }); want.get(k).n++; g._new = k; }
              }
              gens.push(g);
              if (gens.length % 40 === 0) await tick();
            }
          }
          newTops = [...want.entries()].map(([k, v]) => Object.assign(v, { k }));
          const files = list.length, ready = gens.length;
          note.textContent = "";
          show(res,
            h("p", { style: "margin:0" }, h("b", {}, `${ready} generator${ready === 1 ? "" : "s"} ready from ${files} file${files === 1 ? "" : "s"}.`),
              probs.length ? ` ${probs.length} can't be saved as they are (they are skipped).` : ""),
            probs.length ? h("div", { class: "row" }, probBtn(`Download the ${probs.length} problems`)) : null,
            newTops.length ? h("div", { class: "card", style: "display:grid;gap:6px" },
              h("b", {}, `${newTops.length} new subtopic${newTops.length === 1 ? "" : "s"} will be added to the chapter list:`),
              h("p", { class: "small muted", style: "margin:0" }, "Untick any you don't want; its generators are then skipped."),
              ...newTops.map(t => { const c = h("input", { type: "checkbox", checked: true }); c.onchange = () => { t.on = c.checked; count(); };
                return h("label", { class: "chk-line small" }, c, ` ${t.subject} · ${t.chapter} → `, h("b", {}, t.name), ` (${t.n})`); })) : null);
          count();
        } catch (e) { err.textContent = "The files could not be read: " + e.message; }
        finally { busy = false; }
      };
      const chosen = () => gens.filter(g => !g._new || newTops.find(t => t.k === g._new).on);
      function count() { const n = chosen().length, nt = newTops.filter(t => t.on).length; goBtn.hidden = !n;
        goBtn.textContent = `${nt ? `Add ${nt} subtopic${nt === 1 ? "" : "s"} and save` : "Save"} ${n} generator${n === 1 ? "" : "s"}`; }
      // during a portal restart, wait and try again (up to ~2 minutes)
      async function retry(fn, label) {
        for (let wait = 0; ; wait++) {
          try { return await fn(); }
          catch (e) { if (e.restart && wait < 24) { goBtn.textContent = `Portal restarting — waiting… ${label}`; await new Promise(ok => setTimeout(ok, 5000)); continue; } throw e; }
        }
      }
      goBtn.onclick = async () => {
        if (busy) return; busy = true; goBtn.disabled = true; fileIn.disabled = true; err.textContent = "";
        const todo = chosen(), skipped = gens.length - todo.length;
        let saved = 0, dup = 0; const fails = [];
        const failG = (g, m) => fails.push({ file: docs[g._doc].name, table: g._table, title: g.title, chapter: g.chapter, topic: g.topic, problem: m });
        try {
          for (const t of newTops.filter(x => x.on)) {
            goBtn.textContent = `Adding subtopic: ${t.name}…`;
            try { await retry(() => POST("/api/syllabus", { subject: t.subject, op: "add-topic", chapter: t.chapter, name: t.name }), ""); }
            catch (e) { if (!/already in the list/.test(e.message)) { t.failed = e.message; } }
          }
          SYL_CACHE = null;
          const ok = todo.filter(g => { const t = g._new && newTops.find(x => x.k === g._new); if (t && t.failed) { failG(g, `subtopic “${t.name}” could not be added: ${t.failed}`); return false; } return true; });
          for (let i = 0; i < ok.length; i += CHUNK) {
            const part = ok.slice(i, i + CHUNK);
            goBtn.textContent = `Saving ${Math.min(i + CHUNK, ok.length)} of ${ok.length}… (${saved} saved)`;
            for (const g of part) {   // each diagram is uploaded once, made small
              if (g._img == null) continue;
              const d = docs[g._doc], im = d.images[g._img];
              if (d.links[g._img] === undefined) { d.links[g._img] = ""; if (im && im.ok) { try { d.links[g._img] = (await retry(async () => POST("/api/images", { data: await shrinkImage(im.blob) }), "")).url; } catch (e) { /* saved without diagram */ } } }
              g.image = d.links[g._img] || "";
            }
            const items = part.map(g => { const o = Object.assign({}, g, { placeChosen: true }); for (const k of Object.keys(o)) if (k[0] === "_") delete o[k]; return o; });
            let out;
            try { out = (await retry(() => POST("/api/templates/bulk", { items }), `(${saved} saved)`)).results || []; }
            catch (e) { part.forEach(g => failG(g, e.message)); continue; }
            part.forEach((g, j) => { const r = out[j] || { ok: false, error: "No answer from the portal." }; if (r.ok && r.dup) dup++; else if (r.ok) saved++; else failG(g, r.error); });
          }
        } finally { busy = false; }
        probs = probs.concat(fails);
        const nt = newTops.filter(t => t.on && !t.failed).length;
        show(res, h("div", { class: "card", style: "display:grid;gap:6px" },
          h("b", {}, `${saved} generator${saved === 1 ? "" : "s"} saved.`),
          nt ? h("span", { class: "small" }, `${nt} new subtopic${nt === 1 ? "" : "s"} added to the chapter list.`) : null,
          dup ? h("span", { class: "small" }, `${dup} were already in the portal and were not saved again.`) : null,
          skipped ? h("span", { class: "small" }, `${skipped} skipped because their new subtopic was unticked.`) : null,
          fails.length ? h("span", { class: "err small" }, `${fails.length} could not be saved.`) : null,
          probs.length ? h("div", { class: "row" }, probBtn(`Download all ${probs.length} problems`)) : null));
        goBtn.hidden = true; fileIn.disabled = false; goBtn.disabled = false;
        toast(`${saved} generator${saved === 1 ? "" : "s"} saved`);
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      };
      b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Upload many Word files"),
        h("p", { class: "small", style: "margin:0" }, "Choose several filled Word files, or one .zip of them. Each generator keeps the chapter, subtopic and level written in its table. Nothing is saved until you press Save."),
        fileIn, note, err, res,
        h("div", { class: "row" }, goBtn, h("button", { class: "btn ghost", type: "button", onclick: () => { if (!busy) close(); } }, "Close"))));
    });
  }
  // ================================================================ chapters and subtopics (central team's own list)
  const sylView = { subject: "", open: new Set(), find: "" };
  // ---- most repeated PYQs: the question types JEE asks again and again, counted from the past papers in the bank
  const repView = { subject: "Physics", exam: "", chapter: "", yfrom: "" };
  route(/^\/repeats$/, async view => {
    const nice = s => (/^math/i.test(s) ? "Maths" : s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
    const head = h("div", { class: "head" }, h("div", {}, h("a", { href: "#/bank" }, "‹ Question bank"), h("h1", {}, "Most repeated PYQs"),
      h("p", { class: "sub" }, "The question types JEE asks again and again, counted from the past papers in the bank. Open a type to see its questions.")),
      h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: () => uploadTypes(() => load()) }, "Upload question types")));
    const subjBox = h("div", { class: "seg", role: "group", "aria-label": "Subject" }), examSeg = h("div", { class: "seg", role: "group", "aria-label": "Exam" });
    const chapSel = h("select", { "aria-label": "Chapter" }), yrSel = h("select", { "aria-label": "From year" });
    const info = h("p", { class: "small muted", style: "margin:0" }, "Counting…"), list = h("div", { class: "rep-list" });
    const dupBtn = h("button", { class: "btn ghost small", type: "button" }, "Find duplicates here");
    chapSel.onchange = () => { repView.chapter = chapSel.value; load(); };
    yrSel.onchange = () => { repView.yfrom = yrSel.value; load(); };
    const qs = extra => new URLSearchParams(Object.entries(Object.assign({ subject: repView.subject, exam: repView.exam, chapter: repView.chapter, yfrom: repView.yfrom }, extra || {})).filter(([, v]) => v));
    dupBtn.onclick = () => findDuplicates(() => {}, { params: qs({ pyq: "1", exam: repView.exam || "", yfrom: "" }), label: ["PYQ", repView.exam, repView.subject, repView.chapter].filter(Boolean).join(" · ") });
    async function load() {
      info.textContent = "Counting…";
      let r; try { r = await GET("/api/repeats?" + qs()); } catch (x) { info.textContent = x.message; return; }
      if (r.subjects.length && !r.subjects.some(s => s.toLowerCase() === repView.subject.toLowerCase())) { repView.subject = r.subjects[0]; return load(); }
      subjBox.replaceChildren(...r.subjects.map(s => h("button", { type: "button", class: s.toLowerCase() === repView.subject.toLowerCase() ? "on" : "", onclick: () => { repView.subject = s; repView.chapter = ""; load(); } }, nice(s))));
      examSeg.replaceChildren(...[["", "Main + Advanced"], ["JEE Main", "JEE Main"], ["JEE Advanced", "JEE Advanced"]].map(([v, t]) => h("button", { type: "button", class: repView.exam === v ? "on" : "", onclick: () => { repView.exam = v; load(); } }, t)));
      const syl = (SYL_CACHE && SYL_CACHE.syllabus) || {};
      const chs = r.chapters.slice().sort((a, b) => sylIndex(syl, repView.subject, a.chapter) - sylIndex(syl, repView.subject, b.chapter) || a.chapter.localeCompare(b.chapter));
      chapSel.replaceChildren(h("option", { value: "" }, `All ${nice(repView.subject)} chapters (top 60 types)`), ...chs.map(c => h("option", { value: c.chapter }, `${c.chapter} (${c.n} PYQs${Number(c.tagged) < Number(c.n) ? `, ${c.tagged} with a type` : ""})`)));
      chapSel.value = repView.chapter;
      yrSel.replaceChildren(h("option", { value: "" }, "All years"), ...r.years.slice().reverse().map(y => h("option", { value: String(y) }, `From ${y}`)));
      yrSel.value = repView.yfrom;
      dupBtn.hidden = !repView.chapter;
      const scope = [repView.exam || "JEE Main + Advanced", repView.yfrom ? `from ${repView.yfrom}` : "all years"].join(", ");
      info.textContent = r.tagged ? `${r.tagged} of ${r.total} PYQs (${scope}) have a question type. ${repView.chapter ? `${r.types.length} types in ${repView.chapter}.` : `The ${Math.min(60, r.types.length)} biggest types across ${nice(repView.subject)}.`} "Since ${r.recent_from}" counts the last few years.`
        : r.total ? `None of the ${r.total} PYQs here has a question type yet. Use Upload question types to add them.` : "No past-year questions here.";
      const max = Math.max(1, ...r.types.map(t => t.n));
      show(list, ...r.types.map((t, i) => typeRow(t, i + 1, max, r.recent_from)));
    }
    function typeRow(t, rank, max, recentFrom) {
      const body = h("div", { class: "qlist", hidden: true });
      const yrs = Object.keys(t.years).map(Number).sort((a, b) => a - b);
      const openBtn = h("button", { class: "btn ghost small", type: "button" }, `Show the ${t.n} question${t.n === 1 ? "" : "s"}`);
      const p = () => new URLSearchParams(Object.entries({ pyq: "1", subject: repView.subject, chapter: t.chapter, concept: t.concept, exam: repView.exam, yfrom: repView.yfrom }).filter(([, v]) => v));
      openBtn.onclick = async () => {
        if (!body.hidden) { body.hidden = true; openBtn.textContent = `Show the ${t.n} question${t.n === 1 ? "" : "s"}`; return; }
        body.hidden = false; openBtn.textContent = "Hide the questions";
        if (body.children.length) return;
        show(body, h("p", { class: "small muted" }, "Loading…"));
        try {
          const q = p(); q.set("full", "1"); q.set("limit", "50");
          const r = await GET("/api/questions?" + q);
          const rows = r.rows.slice().sort((a, b) => (b.year || 0) - (a.year || 0));
          show(body, ...rows.map((x, k) => questionCard(x, k + 1, [], y => [h("a", { class: "btn ghost small", href: `#/bank/${y.id}` }, "Edit")])));
          if (r.matching > rows.length) body.append(h("p", { class: "small muted" }, `Showing the latest ${rows.length} of ${r.matching}.`));
          renderMath(body);
        } catch (x) { show(body, h("p", { class: "err small" }, x.message)); }
      };
      return h("div", { class: "card rep-row", style: "padding:12px 14px;margin:0 0 10px" },
        h("div", { style: "display:flex;align-items:baseline;gap:10px;text-align:left" },
          h("b", { style: "flex:none;min-width:2em" }, `${rank}.`), h("b", { style: "flex:1 1 auto;text-align:left" }, t.concept),
          h("span", { class: "pill navy", style: "flex:none;width:auto" }, `${t.n} PYQ${t.n === 1 ? "" : "s"}`)),
        h("div", { style: `height:6px;border-radius:3px;background:var(--gold, #c9a227);width:${Math.max(4, Math.round((100 * t.n) / max))}%;margin:6px 0` }),
        h("p", { class: "small", style: "margin:0" }, [!repView.chapter ? t.chapter : "", `asked in ${t.nyears} year${t.nyears === 1 ? "" : "s"} (${t.first === t.last ? t.first : `${t.first} to ${t.last}`})`,
          `${t.recent} since ${recentFrom}`, t.adv && t.main ? `Main ${t.main}, Advanced ${t.adv}` : t.adv ? "JEE Advanced" : "JEE Main"].filter(Boolean).join(" · ")),
        h("p", { class: "small muted", style: "margin:2px 0 6px" }, yrs.map(y => (t.years[y] > 1 ? `${y} ×${t.years[y]}` : String(y))).join(", ")),
        h("div", { class: "row", style: "gap:6px" }, openBtn, h("button", { class: "btn ghost small", type: "button", onclick: () => wordBox(t.n, p(), `${t.chapter} · ${t.concept}`) }, "Download Word")), body);
    }
    show(view, head, h("div", { class: "card bank-card" }, h("div", { class: "row", style: "align-items:center;gap:8px" }, subjBox, examSeg),
      h("div", { class: "row", style: "align-items:center;gap:8px;margin-top:8px" }, chapSel, yrSel, dupBtn), info), list);
    try { await loadSyl(); } catch (e) { /* chapter order only */ }
    load();
  }, ["central"]);

  // question types from an Excel sheet: Exam, Year, Paper, Q no, Question type. Checked first (how many match a past-paper question), then saved
  function uploadTypes(after) {
    modal((b, close) => {
      const fileIn = h("input", { type: "file", accept: ".xlsx,.xls,.csv" }), err = h("p", { class: "err small" }), out = h("div", {});
      const saveBtn = h("button", { class: "btn gold", type: "button", disabled: true }, "Save question types");
      let rows = null;
      const pick = (o, names) => { for (const k of Object.keys(o)) if (names.includes(k.trim().toLowerCase())) return o[k]; return ""; };
      fileIn.onchange = async () => {
        err.textContent = ""; show(out); saveBtn.disabled = true;
        try {
          await need("xlsx"); const wb = window.XLSX.read(await fileIn.files[0].arrayBuffer(), { type: "array" });
          const data = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
          rows = data.map(o => ({ exam: String(pick(o, ["exam"])).trim(), year: Number(pick(o, ["year"])) || 0, paper: String(pick(o, ["paper"])).trim(), pqno: Number(pick(o, ["q no", "qno", "q. no", "question no"])) || 0, concept: String(pick(o, ["question type", "type", "concept"])).trim() }));
          show(out, h("p", { class: "small" }, `Checking ${rows.length} rows…`));
          const r = await POST("/api/question-types", { rows });
          show(out, h("p", {}, h("b", {}, `${r.matched} of ${r.rows} rows match a past-paper question.`), ` ${r.changed} would change.`),
            r.missing_count ? h("details", {}, h("summary", { class: "small" }, `${r.missing_count} not found in the bank`), h("p", { class: "small muted" }, r.missing.join("; "), r.missing_count > r.missing.length ? " …" : "")) : null);
          saveBtn.disabled = !r.changed;
        } catch (x) { err.textContent = x.message; }
      };
      saveBtn.onclick = async () => {
        saveBtn.disabled = true; saveBtn.textContent = "Saving…";
        try { const r = await POST("/api/question-types", { rows, save: true }); toast(`${r.changed} question types saved`); close(); after(); }
        catch (x) { err.textContent = x.message; saveBtn.disabled = false; saveBtn.textContent = "Save question types"; }
      };
      b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Upload question types"),
        h("p", { class: "small", style: "margin:0" }, "An Excel sheet with the columns Exam, Year, Paper, Q no and Question type. Each row is matched to that past-paper question in the bank. A blank Question type clears it."),
        fileIn, out, err, h("div", { class: "row" }, saveBtn, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
    });
  }

  route(/^\/syllabus$/, async view => {
    const data = await loadSyl(true), syl = data.syllabus, subjects = Object.keys(syl);
    if (!sylView.subject || !subjects.includes(sylView.subject)) sylView.subject = subjects[0] || "";
    const S = sylView.subject, chs = syl[S] || [], sk = sylNorm(S);
    // how many questions and generators sit under each chapter and subtopic
    const cnt = { q: new Map(), g: new Map() };
    const keyOf = (c, t) => `${sylNorm(c)}|${t == null ? "*" : sylNorm(t)}`;
    for (const [kind, rows] of [["q", data.counts || []], ["g", data.gens || []]])
      for (const r of rows) if (sylNorm(r.subject) === sk || (/^math/i.test(r.subject) && /^math/i.test(S))) {
        const m = cnt[kind]; m.set(keyOf(r.chapter, r.topic), (m.get(keyOf(r.chapter, r.topic)) || 0) + r.n); m.set(keyOf(r.chapter), (m.get(keyOf(r.chapter)) || 0) + r.n);
      }
    const n = (kind, c, t) => cnt[kind].get(keyOf(c, t)) || 0;
    const nText = (c, t) => { const q = n("q", c, t), g = n("g", c, t); return [q ? `${q} question${q === 1 ? "" : "s"}` : "", g ? `${g} generator${g === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ") || "empty"; };
    const send = async body => { try { const r = await POST("/api/syllabus", { subject: S, ...body }); SYL_CACHE = null; render(); return r; } catch (x) { toast(x.message); throw x; } };
    function nameBox(title, hint, value, onSave) {
      modal((b, close) => {
        const inp = h("input", { id: "sy-name", value: value || "", maxlength: 120 }), err = h("p", { class: "err small" });
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => { e.preventDefault(); try { await onSave(inp.value.trim()); close(); } catch (x) { err.textContent = x.message; } } },
          h("h2", {}, title), field("Name", inp, hint), err,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    // delete: the questions under it move to another chapter / subtopic, or stay in the bank with no chapter (or subtopic)
    function deleteBox(ch, topic) {
      const isCh = topic == null, q = n("q", ch.chapter, topic), g = n("g", ch.chapter, topic);
      modal((b, close) => {
        const others = isCh ? chs.filter(c => c !== ch) : chs;
        const how = h("select", { id: "sy-how" }, [["move", "Move them to another chapter or subtopic"], ["keep", isCh ? "Keep them in the bank with no chapter" : "Keep them in this chapter with no subtopic"]].map(([v, t]) => h("option", { value: v }, t)));
        const toCh = h("select", { id: "sy-to-ch", "aria-label": "Move to chapter" }, others.map(c => h("option", { value: c.chapter, selected: !isCh && c === ch }, c.chapter)));
        const toTp = h("select", { id: "sy-to-tp", "aria-label": "Move to subtopic" });
        const fillTp = () => { const c = others.find(x => x.chapter === toCh.value); toTp.replaceChildren(h("option", { value: "" }, "(no subtopic)"), ...(c ? c.topics.filter(t => !(c === ch && t === topic)) : []).map(t => h("option", { value: t }, t))); };
        toCh.onchange = fillTp; fillTp();
        const movePart = h("div", { class: "row" }, field("Chapter", toCh), field("Subtopic", toTp));
        const sync = () => { movePart.hidden = how.value !== "move"; }; how.onchange = sync;
        const hasAny = q + g > 0, err = h("p", { class: "err small" });
        if (!hasAny || !others.length) how.value = "keep";
        b.append(h("div", { style: "display:grid;gap:12px" },
          h("h2", {}, isCh ? `Delete the chapter “${ch.chapter}”?` : `Delete the subtopic “${topic}”?`),
          h("p", {}, hasAny ? `It has ${nText(ch.chapter, topic)}. No question is deleted.` : "Nothing in the bank uses it."),
          isCh && ch.topics.length ? h("p", { class: "small muted" }, `Its ${ch.topics.length} subtopic${ch.topics.length === 1 ? "" : "s"} go too.`) : null,
          hasAny ? field("What happens to them", how) : null, hasAny ? movePart : null, err,
          h("div", { class: "row" }, h("button", { class: "btn danger", type: "button", onclick: async () => {
            const body = { op: isCh ? "delete-chapter" : "delete-topic", chapter: ch.chapter, topic: isCh ? undefined : topic };
            if (hasAny && how.value === "move") { if (!toCh.value) { err.textContent = "Choose a chapter."; return; } body.move_to = { chapter: toCh.value, topic: toTp.value }; }
            try { const r = await send(body); close(); toast(r.moved ? `Deleted; ${r.moved} moved` : "Deleted"); } catch (x) { err.textContent = x.message; }
          } }, "Delete"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
        sync();
      });
    }
    const small = (label, onclick, extra) => h("button", { class: "btn small ghost", type: "button", onclick, ...(extra || {}) }, label);
    const find = h("input", { id: "sy-find", type: "search", placeholder: "Find a chapter or subtopic", value: sylView.find, "aria-label": "Find a chapter or subtopic" });
    const listBox = h("div", { class: "sy-list" });
    function drawList() {
      const f = sylNorm(sylView.find);
      const shown = chs.map((c, i) => [c, i]).filter(([c]) => !f || sylNorm(c.chapter).includes(f) || c.topics.some(t => sylNorm(t).includes(f)));
      listBox.replaceChildren(...(shown.length ? shown.map(([c, i]) => {
        const open = sylView.open.has(c.chapter) || (!!f && !sylNorm(c.chapter).includes(f));
        const det = h("details", { class: "sy-ch", open, ontoggle: () => { det.open ? sylView.open.add(c.chapter) : sylView.open.delete(c.chapter); } },
          h("summary", {}, h("span", { class: "sy-no" }, String(i + 1)), h("b", {}, c.chapter), h("span", { class: "small muted" }, ` · ${c.topics.length} subtopic${c.topics.length === 1 ? "" : "s"} · ${nText(c.chapter)}`)),
          h("div", { class: "row sy-tools" },
            small("Add subtopic", () => nameBox(`New subtopic in ${c.chapter}`, "It goes at the end of this chapter.", "", nm => send({ op: "add-topic", chapter: c.chapter, name: nm }).then(() => sylView.open.add(c.chapter)))),
            small("Rename", () => nameBox("Rename chapter", "Questions and generators tagged with the old name move to the new one.", c.chapter, nm => send({ op: "rename-chapter", chapter: c.chapter, name: nm }).then(() => { if (sylView.open.delete(c.chapter)) sylView.open.add(nm); }))),
            small("Move up", () => send({ op: "move-chapter", chapter: c.chapter, dir: "up" }), { disabled: i === 0 }),
            small("Move down", () => send({ op: "move-chapter", chapter: c.chapter, dir: "down" }), { disabled: i === chs.length - 1 }),
            small("Add chapter after this", () => nameBox(`New chapter in ${S}`, `It goes after ${c.chapter}.`, "", nm => send({ op: "add-chapter", after: c.chapter, name: nm }))),
            h("button", { class: "btn small danger", type: "button", onclick: () => deleteBox(c) }, "Delete chapter")),
          c.topics.length ? h("ol", { class: "sy-tp" }, c.topics.map((t, j) => h("li", { class: f && sylNorm(t).includes(f) ? "hit" : "" },
            h("span", {}, t, h("span", { class: "small muted" }, ` · ${nText(c.chapter, t)}`)),
            h("span", { class: "sy-tools" },
              small("Rename", () => nameBox("Rename subtopic", "Questions and generators tagged with the old name move to the new one.", t, nm => send({ op: "rename-topic", chapter: c.chapter, topic: t, name: nm }))),
              small("↑", () => send({ op: "move-topic", chapter: c.chapter, topic: t, dir: "up" }), { disabled: j === 0, "aria-label": "Move up", title: "Move up" }),
              small("↓", () => send({ op: "move-topic", chapter: c.chapter, topic: t, dir: "down" }), { disabled: j === c.topics.length - 1, "aria-label": "Move down", title: "Move down" }),
              small("Delete", () => deleteBox(c, t)))))) : h("p", { class: "small muted" }, "No subtopics yet."));
        return det;
      }) : [h("p", { class: "muted" }, chs.length ? "Nothing matches." : "No chapters yet.")]));
    }
    find.oninput = () => { sylView.find = find.value; drawList(); };
    drawList();
    // names questions use that are not in the list (from uploads before the list, or a different spelling)
    const known = new Set(chs.map(c => sylNorm(c.chapter)));
    const strays = [...new Set((data.counts || []).filter(r => (sylNorm(r.subject) === sk || (/^math/i.test(r.subject) && /^math/i.test(S))) && r.chapter && !known.has(sylNorm(r.chapter))).map(r => r.chapter))];
    const untagged = n("q", "");
    const levels = h("details", { class: "card" }, h("summary", {}, h("b", {}, "The 5 levels")),
      h("div", { class: "tablebox" }, h("table", {}, h("tbody", {}, (data.levels || []).map(l => h("tr", {}, h("td", {}, h("span", { class: "pill " + lvCls(l.id) }, lvLabel(l.id))), h("td", { class: "small" }, l.note)))))),
      h("p", { class: "small muted" }, LV_RULE));
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/bank" }, "‹ Question bank"), h("h1", {}, "Chapters & subtopics"),
        h("p", { class: "sub" }, "The list the question bank, uploads, the paper creator and practice use. Deleting never deletes a question.")),
      h("button", { class: "btn gold", type: "button", onclick: () => nameBox(`New chapter in ${S}`, "It goes at the end of the list.", "", nm => send({ op: "add-chapter", name: nm })) }, "Add chapter")),
      h("div", { class: "tabs" }, subjects.map(s => h("a", { href: "#/syllabus", class: s === S ? "on" : "", onclick: e => { e.preventDefault(); sylView.subject = s; sylView.find = ""; render(); } }, `${s} (${syl[s].length})`)),
        h("a", { href: "#/syllabus", onclick: e => { e.preventDefault(); nameBox("New subject", "For example Botany or Zoology.", "", nm => send({ op: "add-subject", name: nm }).then(() => { sylView.subject = nm; })); } }, "+ Subject")),
      h("div", { class: "card", style: "display:grid;gap:10px" },
        h("div", { class: "row" }, find, h("span", { class: "small muted" }, `${chs.length} chapters · ${chs.reduce((a, c) => a + c.topics.length, 0)} subtopics`),
          small("Open all", () => { chs.forEach(c => sylView.open.add(c.chapter)); drawList(); }), small("Close all", () => { sylView.open.clear(); drawList(); }),
          !chs.length ? small(`Delete ${S}`, () => confirmBox(`Delete the subject ${S}?`, "Delete", () => send({ op: "delete-subject" }))) : null),
        untagged ? h("p", { class: "small" }, h("span", { class: "pill warn" }, `${untagged} with no chapter`), " Open them in the question bank to give each a chapter.") : null,
        strays.length ? h("p", { class: "small" }, h("span", { class: "pill warn" }, "Not in the list"), ` Some questions use ${strays.length === 1 ? "a chapter name" : "chapter names"} not in this list: `,
          strays.slice(0, 12).map((c, i) => h("span", {}, i ? ", " : "", c, " ", h("a", { href: "#/syllabus", onclick: e => { e.preventDefault(); send({ op: "add-chapter", name: c }); } }, "(add)"))), strays.length > 12 ? ` and ${strays.length - 12} more` : "") : null,
        listBox),
      levels);
  }, ["central"]);
  route(/^\/templates$/, async view => {
    await need("tpl");
    const subj = h("select", { id: "tp-subject", "aria-label": "Subject" }, h("option", { value: "" }, "Choose subject"), ["Physics", "Chemistry", "Mathematics"].map(x => h("option", {}, x)));
    const chap = h("select", { id: "tp-chapter", "aria-label": "Chapter" });
    // how many different versions a generator can make: fewer than TPL_MIN_VERSIONS is not really a generator
    const vers = h("select", { id: "tp-versions", "aria-label": "Versions possible" }, h("option", { value: "" }, "Any number of versions"),
      h("option", { value: "few" }, `Fewer than ${TPL_MIN_VERSIONS} versions`), h("option", { value: "mid" }, `${TPL_MIN_VERSIONS}–9 versions`), h("option", { value: "many" }, "10 or more versions"));
    const versOk = t => !vers.value || (vers.value === "few" ? t.variety < TPL_MIN_VERSIONS : vers.value === "mid" ? t.variety >= TPL_MIN_VERSIONS && t.variety < 10 : t.variety >= 10);
    // subtopic (filled from the chosen chapter's generators) and level filters; the count, Download as Word and Delete all shown use what is left
    const tpc = h("select", { id: "tp-topic", "aria-label": "Subtopic", hidden: true });
    const lvl = h("select", { id: "tp-level", "aria-label": "Level" }, h("option", { value: "" }, "Any level"), QLEVELS.map(l => h("option", { value: l }, lvLabel(l))));
    const topicOk = t => !tpc.value || (tpc.value === "-" ? !(t.topic || "").trim() : (t.topic || "").trim() === tpc.value);
    const levelOk = t => !lvl.value || lvOf(t.difficulty) === lvl.value;
    const fillTopics = rows => {
      const cv = tpc.value, n = new Map();
      rows.forEach(t => { const k = (t.topic || "").trim() || "-"; n.set(k, (n.get(k) || 0) + 1); });
      const keys = [...n.keys()].filter(k => k !== "-").sort((a, b) => a.localeCompare(b));
      if (n.has("-")) keys.push("-");
      tpc.replaceChildren(h("option", { value: "" }, `Any subtopic (${rows.length})`), ...keys.map(k => h("option", { value: k }, `${k === "-" ? "No subtopic" : k} (${n.get(k)})`)));
      tpc.value = n.has(cv) ? cv : "";
      tpc.hidden = false;
    };
    const list = h("div", { class: "tpl-list" });
    let all = [], dupOf = new Map();
    const countEl = h("b", { class: "small", "aria-live": "polite" });
    // generators identical to an earlier one (oldest kept as the original)
    const tplDups = rows => { const first = new Map(), out = new Map();
      [...rows].sort((a, b) => a.id - b.id).forEach(t => { const k = window.TPL.key(t.spec); if (first.has(k)) out.set(t.id, first.get(k)); else first.set(k, t.title); }); return out; };
    // the page only loads one chapter's generators (all of them at once got slow); until then, a light list of chapters
    let summary = null;
    const rememberPlace = () => { try { localStorage.setItem("tp-gen-place", JSON.stringify({ s: subj.value, c: chap.value })); } catch (e) { /* not kept */ } };
    const chapterLabel = c => c.chapter || "No chapter";
    async function loadSummary() {
      summary = (await GET("/api/templates?summary=1")).chapters;
      const cv = chap.value;
      const mine = summary.filter(c => !subj.value || c.subject.toLowerCase() === subj.value.toLowerCase());
      chap.replaceChildren(h("option", { value: "" }, subj.value ? "Choose chapter" : "Choose a subject first"), ...mine.map(c => h("option", { value: c.chapter || "-", selected: (c.chapter || "-") === cv }, `${chapterLabel(c)} (${c.n})`)));
      chap.disabled = !subj.value;
    }
    function drawSummary() {
      all = []; show(fixBox, null); tpc.hidden = true; tpc.value = "";
      const mine = summary.filter(c => !subj.value || c.subject.toLowerCase() === subj.value.toLowerCase());
      const n = mine.reduce((a, c) => a + c.n, 0), v = mine.reduce((a, c) => a + c.versions, 0);
      countEl.textContent = `${n} generator${n === 1 ? "" : "s"} = ${v.toLocaleString("en-IN")} question${v === 1 ? "" : "s"} possible`;
      const pick = c => { subj.value = c.subject; loadSummary().then(() => { chap.value = c.chapter || "-"; rememberPlace(); load(); }); };
      show(list, mine.length ? h("div", { class: "card tpl-chapters" },
          h("p", { class: "small muted", style: "margin:0 0 8px" }, subj.value ? "Choose a chapter to see its generators." : "Choose a subject and chapter to see their generators."),
          h("div", { class: "tpl-chap-list" }, mine.map(c => h("button", { type: "button", class: "tpl-chap", onclick: () => pick(c) },
            h("span", { class: "tpl-chap-name" }, chapterLabel(c), subj.value ? null : h("span", { class: "muted small" }, " · " + c.subject)),
            h("span", { class: "small muted" }, `${c.n} generator${c.n === 1 ? "" : "s"} · ${c.versions.toLocaleString("en-IN")} questions`),
            c.few ? h("span", { class: "pill bad", title: `Generators with fewer than ${TPL_MIN_VERSIONS} versions` }, `${c.few} with < ${TPL_MIN_VERSIONS} versions`) : null))))
        : h("div", { class: "card" }, h("p", { class: "empty" }, summary.length ? "No generators for this subject yet." : "No generators yet. A generator is one question whose numbers change every time it is used. Easiest: Upload from Word (download the Word file, fill it, upload it). Or press New generator.")));
    }
    async function load() {
      await loadSummary(); // light, and keeps the chapter counts right after uploads and deletes
      if (!subj.value || !chap.value) { drawSummary(); return; }
      const r = await GET("/api/templates?" + new URLSearchParams({ subject: subj.value, chapter: chap.value }));
      const bt = await bankTopics().catch(() => []);
      fillTopics(r.rows);
      dupOf = tplDups(r.rows); all = r.rows.filter(t => versOk(t) && topicOk(t) && levelOk(t));
      const fewN = r.rows.filter(t => t.variety < TPL_MIN_VERSIONS).length;
      // total questions the shown generators can make (each generator's different versions added up)
      const versTotal = all.reduce((n, t) => n + (Number(t.variety) || 0), 0);
      countEl.textContent = `${vers.value || tpc.value || lvl.value ? `${all.length} of ` : ""}${r.rows.length} generator${r.rows.length === 1 ? "" : "s"} = ${versTotal.toLocaleString("en-IN")} question${versTotal === 1 ? "" : "s"} possible${dupOf.size ? ` · ${dupOf.size} duplicate${dupOf.size === 1 ? "" : "s"}` : ""}${fewN && vers.value !== "few" ? ` · ${fewN} with fewer than ${TPL_MIN_VERSIONS} versions` : ""}`; const off = r.rows.filter(t => !inBank(t, bt));
      show(fixBox, off.length ? h("div", { class: "card fix-card" }, h("div", {}, h("b", {}, `${off.length} generator${off.length === 1 ? " uses" : "s use"} a chapter or subtopic that is not in the chapter list. `),
          h("span", { class: "small" }, "Match them to the list so they show in the question bank, the paper creator, practice and reports.")),
        h("button", { class: "btn gold small", type: "button", onclick: () => matchBox(off, bt) }, "Match to the chapter list")) : null);
      show(list, all.length ? all.map(t => h("article", { class: "card tpl-card" },
          h("div", { class: "tpl-card-h" }, h("div", { style: "min-width:0" }, h("h3", {}, t.title), h("p", { class: "small muted", style: "margin:0" }, [t.subject, t.chapter, t.topic, TPL_TYPES.find(x => x[0] === t.qtype)[1].replace(/ \(.*/, ""), lvLabel(t.difficulty)].filter(Boolean).join(" · "),
              _bankTopics && !inBank(t, _bankTopics) ? h("span", { class: "pill warn", style: "margin-left:6px" }, "not in the chapter list") : null,
              dupOf.has(t.id) ? h("span", { class: "pill warn", style: "margin-left:6px", title: "Same question, numbers and answer as another generator" }, `duplicate of “${dupOf.get(t.id)}”`) : null,
              t.variety < TPL_MIN_VERSIONS ? h("span", { class: "pill bad", style: "margin-left:6px", title: "Too few different versions to be a generator: widen its number ranges, or delete it" }, `only ${t.variety} version${t.variety === 1 ? "" : "s"}`) : null)),
            h("div", { class: "row shrink" }, h("a", { class: "btn small ghost", href: `#/templates/${t.id}` }, "Edit"), h("button", { class: "btn small", type: "button", onclick: () => makeBox(t) }, "Download versions"),
              h("button", { class: "btn small ghost danger-t", type: "button", "aria-label": `Delete ${t.title}`, onclick: () => delBox([t]) }, "Delete"))),
          h("p", { class: "small tpl-stats" }, `${tplCount(t.variety, t.variety_sets, t.variety_forms)} different versions possible · used in ${t.papers} paper${t.papers === 1 ? "" : "s"}`),
          h("div", { class: "tpl-sample-h small muted" }, "A sample version:"), tplSample(t.spec, t.image)))
        : h("div", { class: "card" }, h("p", { class: "empty" }, r.rows.length ? "No generators match these filters." : "No generators in this chapter.")));
    }
    function matchBox(off, bt) {
      wideModal((b, close) => {
        const items = off.map(t => { const g = { subject: t.subject, chapter: t.chapter, topic: t.topic, title: t.title, text: t.spec && t.spec.text }; const m = bankMatch(g, bt); if (m) { g.chapter = m.chapter; g.topic = m.topic; } return { t, g }; });
        const err = h("p", { class: "err small" }), go = h("button", { class: "btn gold", type: "button" }, `Save ${items.length}`);
        go.onclick = async () => {
          go.disabled = true; err.textContent = "";
          const r = await saveMoves(items, (i, n) => (go.textContent = `Saving ${i} of ${n}…`));
          if (r.failed.length) { err.textContent = `${r.done} saved. Not saved: ${r.failed.map(f => `${f.title} (${f.why})`).join("; ")}`; go.disabled = false; go.textContent = "Try again"; load(); return; }
          close(); toast(`${r.done} generator${r.done === 1 ? "" : "s"} moved`); load();
        };
        b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Match generators to the question bank"),
          h("p", { class: "small", style: "margin:0" }, "The closest chapter and subtopic in the bank are chosen for each. Change any that are not right, then save. Questions already made from a generator move along with it."),
          h("div", { class: "match-list" }, items.map(({ t, g }) => h("div", { class: "match-row" }, h("div", {}, h("b", {}, t.title), h("div", { class: "small muted" }, `was: ${t.chapter}${t.topic ? " / " + t.topic : ""}`)), placePick(g, bt)))),
          err, h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    const fixBox = h("div");
    // save new places one by one; a generator still without a chapter from the list is left as it is
    async function saveMoves(items, step) {
      const todo = items.filter(({ t, g }) => g.chapter && (g.chapter !== t.chapter || (g.topic || "") !== (t.topic || "")) && inBank(g, _bankTopics || []));
      let done = 0; const failed = [];
      for (const { t, g } of todo) {
        step && step(done + failed.length + 1, todo.length);
        try { await PUT(`/api/templates/${t.id}`, Object.assign({}, t.spec, { title: t.title, subject: t.subject, chapter: g.chapter, topic: g.topic, difficulty: t.difficulty, image: t.image, placeChosen: true })); done++; }
        catch (x) { failed.push({ title: t.title, why: x.message }); }
      }
      return { done, failed, skipped: items.length - todo.length };
    }
    // every generator at once: the chapter and subtopic each one fits best, to check (or download as Excel) before saving
    async function matchAllBox() {
      let rows, bt;
      try { toast("Reading all generators…"); [rows, bt] = await Promise.all([GET("/api/templates").then(r => r.rows), bankTopics()]); } catch (x) { toast(x.message); return; }
      wideModal((b, close) => {
        const items = rows.map(t => {
          const listed = inBank(t, bt) && !!t.topic, g = { subject: t.subject, chapter: t.chapter, topic: t.topic, title: t.title, text: t.spec && t.spec.text };
          const m = listed ? null : bankGuess(g, bt);
          if (m && m.score >= 1.5) { g.chapter = m.row.chapter; g.topic = m.row.topic; }
          return { t, g, listed, sure: !!(m && m.sure && m.score >= 1.5), found: !!(m && m.score >= 1.5) };
        });
        const off = items.filter(x => !x.listed), err = h("p", { class: "err small" });
        const showAll = h("input", { type: "checkbox", id: "ma-all" });
        const box = h("div", { class: "match-list" });
        const draw = () => box.replaceChildren(...(showAll.checked ? items : off).map(x => h("div", { class: "match-row" },
          h("div", {}, h("b", {}, x.t.title), h("div", { class: "small muted" }, `${x.t.subject} · now: ${x.t.chapter || "no chapter"}${x.t.topic ? " / " + x.t.topic : ""}`),
            x.listed ? h("span", { class: "pill ok" }, "in the list") : !x.found ? h("span", { class: "pill bad" }, "choose by hand") : x.sure ? h("span", { class: "pill ok" }, "good match") : h("span", { class: "pill warn" }, "please check")),
          placePick(x.g, bt))));
        showAll.onchange = draw; draw();
        const go = h("button", { class: "btn gold", type: "button" }, "Save the new places");
        go.onclick = async () => {
          go.disabled = true; err.textContent = "";
          const r = await saveMoves(items, (i, n) => (go.textContent = `Saving ${i} of ${n}…`));
          if (r.failed.length) { err.textContent = `${r.done} saved. Not saved: ${r.failed.map(f => `${f.title} (${f.why})`).join("; ")}`; go.disabled = false; go.textContent = "Try again"; return; }
          close(); toast(`${r.done} generator${r.done === 1 ? "" : "s"} moved${r.skipped ? ` · ${r.skipped} left as they were` : ""}`); loadSummary().then(() => subj.value && chap.value ? load() : drawSummary());
        };
        const xl = h("button", { class: "btn ghost", type: "button", onclick: async () => {
          try { await need("xlsx"); } catch (x) { toast(x.message); return; }
          const ws = XLSX.utils.json_to_sheet(items.map(x => ({ Generator: x.t.title, Subject: x.t.subject, "Chapter now": x.t.chapter || "", "Subtopic now": x.t.topic || "",
            "New chapter": x.g.chapter || "", "New subtopic": x.g.topic || "", Match: x.listed ? "already in the list" : !x.found ? "choose by hand" : x.sure ? "good match" : "please check" })));
          const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Generators"); XLSX.writeFile(wb, "generator-chapters.xlsx");
        } }, "Download as Excel");
        const nSure = off.filter(x => x.sure).length, nCheck = off.filter(x => x.found && !x.sure).length, nHand = off.filter(x => !x.found).length;
        b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Move generators to their chapters"),
          h("p", { class: "small", style: "margin:0" }, off.length
            ? `${off.length} of ${items.length} generators are not under a chapter and subtopic of the list. For each, the best fit is chosen from its name, old chapter and question: ${nSure} good matches, ${nCheck} to check, ${nHand} to choose by hand. Change any that are wrong, then save. Nothing changes until you press Save.`
            : `All ${items.length} generators are already under a chapter and subtopic of the list.`),
          h("label", { class: "chk-line small" }, showAll, "Show all generators (to move ones that are in the wrong chapter)"),
          box, err, h("div", { class: "row" }, go, xl, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    // delete one generator (its own Delete button; there is no delete-all)
    function delBox(ts) {
      modal((b, close) => {
        const ok = h("input", { type: "checkbox", id: "del-ok" }), err = h("p", { class: "err small" });
        const go = h("button", { class: "btn danger-solid", type: "button", disabled: true }, `Delete ${ts.length} generator${ts.length === 1 ? "" : "s"}`);
        ok.onchange = () => (go.disabled = !ok.checked);
        go.onclick = async () => {
          go.disabled = true; err.textContent = "";
          try {
            const r = await POST("/api/templates/delete", { ids: ts.map(t => t.id) });
            close(); toast(`${r.deleted} generator${r.deleted === 1 ? "" : "s"} deleted` + (r.kept_in_papers ? ` · ${r.kept_in_papers} questions stay in their papers` : ""));
            load();
          } catch (x) { err.textContent = x.message; go.disabled = false; }
        };
        const subjects = [...new Set(ts.map(t => t.subject))].join(", ");
        b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, ts.length === 1 ? `Delete “${ts[0].title}”?` : `Delete ${ts.length} generators?`),
          ts.length > 1 ? h("p", { class: "small", style: "margin:0" }, `Subjects: ${subjects}. `, h("span", { class: "muted" }, ts.slice(0, 6).map(t => t.title).join(" · ") + (ts.length > 6 ? ` … and ${ts.length - 6} more` : ""))) : null,
          h("p", { class: "small", style: "margin:0" }, "Versions already used in test papers stay in those papers. Unused versions are deleted with the generator. This can't be undone."),
          h("label", { class: "chk-line small" }, ok, "Yes, delete " + (ts.length === 1 ? "this generator" : "these generators")), err,
          h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    // a Word file of fresh versions (for a worksheet); nothing is kept: the generator itself is the one entry in the bank
    function makeBox(t) {
      modal((b, close) => {
        const n = h("input", { type: "number", min: 1, max: 100, value: 10, id: "mk-n" }), err = h("p", { class: "err small" }), go = h("button", { class: "btn gold", type: "submit" }, "Download Word");
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => {
            e.preventDefault(); err.textContent = ""; go.disabled = true;
            try {
              const r = await POST(`/api/templates/${t.id}/make`, { count: Math.min(100, Number(n.value) || 1), save: false });
              close(); wordBox(r.versions.length, null, t.title, r.versions);
              if (r.made < r.asked) toast(`Only ${r.made} different versions were possible with these number ranges`);
            } catch (x) { err.textContent = x.message; go.disabled = false; }
          } },
          h("h2", {}, `Download versions: ${t.title}`),
          h("p", { class: "small", style: "margin:0" }, "A Word file of different versions, for a worksheet. Nothing is saved: the generator stays one entry in the question bank and makes new numbers each time it is used."),
          h("p", { class: "small muted", style: "margin:0" }, "For a test paper, choose the generator in the test's question picker or the paper creator: it never repeats numbers for the same batch."),
          field("How many (up to 100)", n), err, h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    function chapterWordBox() {
      if (!all.length) { toast("Choose a chapter first"); return; }
      modal((b, close) => {
        const per = h("select", { id: "cw-per" }, [1, 2, 3, 5].map(x => h("option", { value: x }, `${x} version${x === 1 ? "" : "s"} of each`)));
        const err = h("p", { class: "err small" }), go = h("button", { class: "btn gold", type: "submit" }, "Make Word file");
        b.append(h("form", { style: "display:grid;gap:12px", onsubmit: async e => {
            e.preventDefault(); go.disabled = true; err.textContent = "";
            try {
              const qs = [];
              for (let i = 0; i < all.length; i++) {
                go.textContent = `Making ${i + 1} of ${all.length}…`;
                try { qs.push(...(await POST(`/api/templates/${all[i].id}/make`, { count: Number(per.value), save: false })).versions); } catch (x) { /* a broken generator is left out */ }
              }
              close(); wordBox(qs.length, null, `${all[0].chapter || "Generators"} – worksheet`, qs);
            } catch (x) { err.textContent = x.message; go.disabled = false; go.textContent = "Make Word file"; }
          } },
          h("h2", {}, "Download as Word"), h("p", { class: "small", style: "margin:0" }, `New versions from the ${all.length} generator${all.length === 1 ? "" : "s"} shown, as one Word file. Nothing is saved in the bank.`),
          field("Versions", per), err, h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
      });
    }
    subj.onchange = () => { chap.value = ""; tpc.value = ""; rememberPlace(); loadSummary().then(load); }; chap.onchange = () => { tpc.value = ""; rememberPlace(); load(); }; vers.onchange = load; tpc.onchange = load; lvl.onchange = load;
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/bank" }, "‹ Question bank"), h("h1", {}, "Question generator"),
        h("p", { class: "sub" }, "Each generator is one question that gets new numbers every time. Use them in papers from the test's question picker (“Question generator”).")),
        h("div", { class: "row shrink" }, h("button", { class: "btn ghost", type: "button", onclick: matchAllBox }, "Move to chapters"), h("button", { class: "btn ghost", type: "button", onclick: wordGenBox }, "Upload from Word"), h("button", { class: "btn ghost", type: "button", onclick: bulkGenBox }, "Upload many Word files"), h("a", { class: "btn gold", href: "#/templates/new" }, "New generator"))),
      fixBox, h("div", { class: "row", style: "align-items:center" }, subj, chap, tpc, lvl, vers, countEl, h("span", { style: "flex:1" }),
        h("button", { class: "btn small ghost", type: "button", onclick: chapterWordBox }, "Download as Word")), list);
    try { const p = JSON.parse(localStorage.getItem("tp-gen-place") || "null"); if (p && p.s) { subj.value = p.s; await loadSummary(); if (p.c && [...chap.options].some(o => o.value === p.c)) chap.value = p.c; } } catch (e) { /* start fresh */ }
    await load();
  }, ["central"]);

  route(/^\/templates\/(new|\d+)$/, async (view, id) => {
    await need("tpl");
    const isNew = id === "new";
    const t = isNew ? { subject: "Physics", qtype: "single", difficulty: "L2", image: "",
      spec: { vars: [{ name: "u", from: 10, to: 40, step: 5, list: "" }], calcs: [], wrongs: ["", "", ""], decimals: 2, text: "", answer: "", solution: "" } } : await GET(`/api/templates/${id}`);
    const S = t.spec;
    const title = h("input", { id: "tp-title", maxlength: 120, value: t.title || "", placeholder: "e.g. Projectile – maximum height" });
    const subject = h("select", { id: "tp-subj" }, ["Physics", "Chemistry", "Mathematics"].map(x => h("option", { selected: t.subject === x }, x)));
    const placeNote = h("p", { class: "small", style: "margin:-6px 0 0" }), placeBox = h("div", { class: "f" });
    const BT = await bankTopics().catch(() => []);
    const gPlace = { subject: subject.value, chapter: t.chapter || "", topic: t.topic || "" };
    const drawNote = () => {
      const sj = gPlace.subject.toLowerCase(), mine = BT.filter(r => r.listed && (r.subject.toLowerCase() === sj || (/^math/.test(sj) && /^math/i.test(r.subject))));
      const okC = mine.some(r => r.chapter === gPlace.chapter), okT = !gPlace.topic || mine.some(r => r.chapter === gPlace.chapter && r.topic === gPlace.topic);
      placeNote.className = "small " + (okC && okT ? "muted" : "warn-t");
      placeNote.replaceChildren(!gPlace.chapter ? "Pick the chapter and subtopic from the chapter list (the same list as the question bank). " : okC && okT ? "✓ In the chapter list. " : `${okC ? "This subtopic" : "This chapter"} is not in the chapter list: choose one from the list to save. `,
        h("a", { href: "#/syllabus" }, "Change the chapter list"));
    };
    const drawPlace = () => {
      placeBox.replaceChildren(h("span", {}, "Chapter and subtopic"), placePick(gPlace, BT, drawNote)); drawNote();
    };
    subject.addEventListener("change", () => { gPlace.subject = subject.value; gPlace.chapter = ""; gPlace.topic = ""; drawPlace(); });
    const level = h("select", { id: "tp-level" }, QLEVELS.map(d => h("option", { value: d, selected: lvOf(t.difficulty) === d }, lvLabel(d))));
    const qtype = h("select", { id: "tp-type" }, TPL_TYPES.map(([v, l]) => h("option", { value: v, selected: t.qtype === v }, l)));
    const text = h("textarea", { id: "tp-text", rows: 4, placeholder: "A ball is thrown at {u} m/s at {theta}° above the horizontal. Find the maximum height. (g = {g} m/s²)" }, S.text || "");
    const solution = h("textarea", { id: "tp-sol", rows: 4, placeholder: "H = (u sin θ)² / 2g = {=H} m" }, S.solution || "");
    const answer = h("input", { id: "tp-ans", class: "mono", value: S.answer || "", placeholder: "e.g. (u*sin(theta))^2/(2*g)  or  H" });
    const unit = h("input", { id: "tp-unit", value: S.unit || "", maxlength: 30, placeholder: "e.g. m, J, m/s" });
    const decimals = h("select", { id: "tp-dec" }, [0, 1, 2, 3, 4].map(d => h("option", { value: d, selected: (S.decimals ?? 2) === d }, `${d} decimal place${d === 1 ? "" : "s"}`)));
    const condition = h("input", { id: "tp-cond", class: "mono", value: S.condition || "", placeholder: "e.g. v - u" });
    const wrongs = [0, 1, 2].map(i => h("input", { class: "mono", value: (S.wrongs || [])[i] || "", placeholder: ["e.g. u^2/(2*g)   (forgot sin)", "e.g. (u*cos(theta))^2/(2*g)   (used cos)", "e.g. (u*sin(theta))^2/g   (forgot the 2)"][i], "aria-label": `Wrong option ${i + 1}` }));
    let image = t.image || "";
    const vars = (S.vars || []).map(v => Object.assign({}, v)), calcs = (S.calcs || []).map(c => Object.assign({}, c));
    // Forms 2-4: the same concept asked another way. Boxes left blank are taken from Form 1 (the question above).
    const forms = (S.forms || []).map(f => ({ text: f.text || "", answer: f.answer || "", wrongs: [0, 1, 2].map(i => (f.wrongs || [])[i] || ""), unit: f.unit || "", decimals: f.decimals ?? "", solution: f.solution || "" }));
    const formBox = h("div", { class: "tpl-forms" });
    function drawForms() {
      const single = qtype.value === "single";
      const inp = (f, k, ph, cls, i) => { const el = h(k === "text" || k === "solution" ? "textarea" : "input", { class: cls || "", rows: k === "text" ? 3 : 2, placeholder: ph, "aria-label": `Form ${i + 2} ${k}`,
        oninput: e => { f[k] = e.target.value; preview(); } }); el.value = f[k] ?? ""; return el; };
      formBox.replaceChildren(h("div", {}, h("b", {}, "Other ways to ask (forms)"),
          h("p", { class: "small muted", style: "margin:2px 0 6px" }, "Up to 3 more forms of the same concept, e.g. find L from ω and C instead of ω from L and C. They share the numbers, worked-out values and condition above. A box left blank is taken from Form 1 (the question above).")),
        ...forms.map((f, i) => h("div", { class: "tpl-form" },
          h("div", { class: "row", style: "align-items:center" }, h("b", { style: "flex:1" }, `Form ${i + 2}`),
            h("button", { class: "link danger", type: "button", onclick: () => { forms.splice(i, 1); drawForms(); preview(); } }, "Remove form")),
          h("label", { class: "f" }, "Question", inp(f, "text", "e.g. An LC circuit with C = {C} μF oscillates at ω = {=w} rad/s. Find L.", "", i)),
          h("div", { class: "row" }, h("label", { class: "f" }, "Answer formula", inp(f, "answer", "blank = same as Form 1", "mono", i)),
            single ? h("label", { class: "f" }, "Unit", inp(f, "unit", "blank = Form 1's", "", i)) : null,
            h("label", { class: "f" }, "Round to", (() => { const sel = h("select", { "aria-label": `Form ${i + 2} rounding`, onchange: e => { f.decimals = e.target.value; preview(); } },
              h("option", { value: "" }, "Same as Form 1"), [0, 1, 2, 3, 4].map(d => h("option", { value: d }, `${d} decimal place${d === 1 ? "" : "s"}`))); sel.value = String(f.decimals ?? ""); return sel; })())),
          single ? h("div", { style: "display:grid;gap:6px" }, h("span", { class: "small muted" }, "Wrong options (left blank: made automatically for this form's answer)"),
            ...[0, 1, 2].map(k => { const el = h("input", { class: "mono", placeholder: `Wrong ${k + 1}`, "aria-label": `Form ${i + 2} wrong ${k + 1}`, oninput: e => { f.wrongs[k] = e.target.value; preview(); } }); el.value = f.wrongs[k] || ""; return el; })) : null,
          h("label", { class: "f" }, "Solution", inp(f, "solution", "blank = Form 1's solution", "", i)))),
        forms.length < 3 ? h("button", { class: "btn small ghost", type: "button", onclick: () => { forms.push({ text: "", answer: "", wrongs: ["", "", ""], unit: "", decimals: "", solution: "" }); drawForms(); } }, "+ Add another form") : null);
    }
    const varBody = h("tbody"), calcBody = h("tbody");
    const cell = (obj, k, ph, cls) => h("input", { value: obj[k] ?? "", placeholder: ph, class: cls || "", "aria-label": k, oninput: e => { obj[k] = e.target.value; preview(); } });
    function drawVars() {
      varBody.replaceChildren(...vars.map((v, i) => h("tr", {},
        h("td", {}, cell(v, "name", "u", "mono")), h("td", {}, cell(v, "from", "10")), h("td", {}, cell(v, "to", "40")), h("td", {}, cell(v, "step", "5")),
        h("td", {}, cell(v, "list", "or 30, 45, 60")),
        h("td", {}, h("button", { class: "link danger", type: "button", "aria-label": "Remove", onclick: () => { vars.splice(i, 1); drawVars(); preview(); } }, "✕")))));
      calcBody.replaceChildren(...calcs.map((c, i) => h("tr", {},
        h("td", {}, cell(c, "name", "H", "mono")), h("td", {}, cell(c, "formula", "(u*sin(theta))^2/(2*g)", "mono")),
        h("td", {}, h("button", { class: "link danger", type: "button", "aria-label": "Remove", onclick: () => { calcs.splice(i, 1); drawVars(); preview(); } }, "✕")))));
    }
    const imgPrev = h("img", { alt: "Diagram", class: "qprev-img", hidden: true });
    const rmImg = h("button", { class: "btn small ghost", type: "button", hidden: true, onclick: () => { image = ""; showImg(); } }, "Remove diagram");
    const imgIn = h("input", { type: "file", id: "tp-img", accept: "image/png,image/jpeg,image/webp" });
    const showImg = () => { imgPrev.hidden = !image; rmImg.hidden = !image; if (image) imgPrev.src = image; preview(); };
    imgIn.onchange = async () => { const f = imgIn.files[0]; if (f) { image = await shrinkImage(f); showImg(); } imgIn.value = ""; };
    view.addEventListener("paste", async e => {
      const it = [...(e.clipboardData || {}).items || []].find(i => i.type.startsWith("image/"));
      if (it) { e.preventDefault(); image = await shrinkImage(it.getAsFile()); showImg(); toast("Diagram added from clipboard"); }
    });
    const spec = () => ({ qtype: qtype.value, text: text.value, solution: solution.value,
      vars: vars.map(v => ({ name: String(v.name || "").trim(), from: v.from === "" ? null : v.from, to: v.to === "" ? null : v.to, step: v.step || 1, list: v.list || "" })).filter(v => v.name),
      calcs: calcs.filter(c => String(c.name || "").trim() || String(c.formula || "").trim()).map(c => ({ name: String(c.name || "").trim(), formula: c.formula || "" })),
      answer: answer.value, wrongs: wrongs.map(w => w.value), unit: unit.value, decimals: Number(decimals.value), condition: condition.value,
      forms: forms.filter(f => [f.text, f.answer, f.solution, ...f.wrongs].some(x => String(x || "").trim())).map(f => Object.assign({}, f, { wrongs: f.wrongs.slice() })) });
    const prevBox = h("div", { class: "tpl-prev" }), wrongBox = h("div", { style: "display:grid;gap:6px" }), unitField = field("Unit (shown with options)", unit);
    let pt;
    function preview() {
      clearTimeout(pt);
      pt = setTimeout(() => {
        wrongBox.hidden = qtype.value !== "single"; unitField.hidden = qtype.value !== "single";
        const sp = spec(), errs = window.TPL.check(sp);
        if (errs.length) { show(prevBox, h("div", { class: "qprev-h" }, "Sample versions"), h("ul", { class: "err small" }, errs.map(x => h("li", {}, x)))); return; }
        const vi = window.TPL.varietyInfo(sp), n = vi.total, nf = window.TPL.formsOf(sp).length;
        show(prevBox, h("div", { class: "row", style: "align-items:center" }, h("div", { class: "qprev-h", style: "flex:1;margin:0" }, `${nf > 1 ? "A sample of each form" : "3 sample versions"} · about ${tplCount(n, vi.sets, vi.forms)} different versions possible`),
            h("button", { class: "btn small ghost", type: "button", onclick: preview }, "↻ New samples")),
          vi.forms < nf ? h("p", { class: "small warn-t" }, `${nf - vi.forms} form${nf - vi.forms === 1 ? "" : "s"} can't make a question yet; see below.`) : null,
          ...(nf > 1 ? window.TPL.formsOf(sp).map((_, k) => h("div", { class: "tpl-prev-one" }, h("b", { class: "small" }, `Form ${k + 1}`), tplSample(sp, image, k)))
            : [1, 2, 3].map(k => h("div", { class: "tpl-prev-one" }, h("b", { class: "small" }, `Version ${k}`), tplSample(sp, image)))),
          n < 10 ? h("p", { class: "small warn-t" }, "Only a few different versions are possible. Widen the ranges for more variety.") : null);
      }, 300);
    }
    for (const f of [text, solution, answer, unit, condition, ...wrongs]) f.addEventListener("input", preview);
    [decimals, qtype].forEach(f => f.addEventListener("change", preview));
    qtype.addEventListener("change", drawForms);
    let lastField = text;
    [text, solution].forEach(f => f.addEventListener("focus", () => (lastField = f)));
    const err = h("p", { class: "err small" });
    const saveBtn = h("button", { class: "btn gold", type: "submit" }, isNew ? "Save generator" : "Save changes");
    const code = (t, math) => h("code", { class: math ? "" : "no-math" }, t);
    const help = h("details", { class: "tpl-help small" }, h("summary", {}, "How to write formulas"),
      h("ul", {},
        h("li", {}, "Use the names of your numbers: ", code("u^2/(2*g)"), ". ", code("^"), " is power, ", code("*"), " multiply, ", code("/"), " divide. ", code("2u"), " also means 2 × u."),
        h("li", {}, code("sin cos tan"), " take angles in degrees; ", code("asin acos atan"), " give degrees (37° and 53° use the JEE values 3/5 and 4/5). Also ", code("sqrt( )"), ", ", code("abs( )"), ", ", code("ln( )"), ", ", code("log( )"), " (base 10), ", code("exp( )"), ", ", code("pi"), ", and powers of ten like ", code("3e8"), " or ", code("1.6e-19"), "."),
        h("li", {}, "Counting: ", code("n!"), " or ", code("fact(n)"), ", ", code("nCr(n, r)"), ", ", code("nPr(n, r)"), ", ", code("gcd(a, b)"), ", ", code("lcm(a, b)"), ", ", code("mod(a, b)"), ". Your own number may be called ", code("e"), " or ", code("pi"), "; it then means your number, not the constant. ", code("k(n - 1)"), " and ", code("2(n + 1)"), " multiply, as in maths."),
        h("li", {}, "In the question and the solution, ", code("{u}"), " shows a number and ", code("{= u^2/(2*g)}"), " works one out. ", code("{ans}"), " is the answer. LaTeX maths works as usual."),
        h("li", {}, "Wrong options: formulas for common mistakes (forgot the 2, used cos for sin). Any missing are filled in automatically (double, half…).")));
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/templates" }, "‹ Question generator"), h("h1", {}, isNew ? "New question generator" : "Edit generator"))),
      h("form", { onsubmit: async e => {
          e.preventDefault(); err.textContent = ""; saveBtn.disabled = true;
          const body = Object.assign(spec(), { title: title.value, subject: subject.value, chapter: gPlace.chapter, topic: gPlace.topic, difficulty: level.value, image, placeChosen: true });
          try { isNew ? await POST("/api/templates", body) : await PUT(`/api/templates/${id}`, body); toast("Generator saved"); location.hash = "#/templates"; }
          catch (x) { err.textContent = x.message; saveBtn.disabled = false; }
        } },
        h("div", { class: "tpl-cols" },
          h("div", { class: "card", style: "display:grid;gap:12px;min-width:0" },
            field("Generator name", title, "Short, for your list"), field("Subject", subject), placeBox, placeNote,
            h("div", { class: "row" }, field("Question type", qtype), field("Level", level)),
            h("label", { class: "f" }, "Question", h("span", { class: "h no-math" }, "Write {u} where a number should change. LaTeX maths works between \\( and \\)."), texBar(() => lastField), text),
            h("div", { class: "row" }, field("Diagram (optional)", imgIn, "A fixed picture: put the changing numbers in the text"), rmImg), imgPrev,
            h("div", {}, h("b", {}, "Numbers that change"), h("p", { class: "small muted", style: "margin:2px 0 6px" }, "For each blank: a range (from, to, step) or a list of values."),
              h("div", { class: "tablebox" }, h("table", { class: "tpl-t" }, h("thead", {}, h("tr", {}, ["Name", "From", "To", "Step", "Or a list", ""].map(x => h("th", {}, x)))), varBody)),
              h("button", { class: "btn small ghost", type: "button", onclick: () => { vars.push({ name: "", from: "", to: "", step: 1, list: "" }); drawVars(); } }, "+ Add a number")),
            h("div", {}, h("b", {}, "Worked-out values (optional)"), h("p", { class: "small muted", style: "margin:2px 0 6px" }, "For long answers or for the solution: a name and its formula, worked out in order."),
              h("div", { class: "tablebox" }, h("table", { class: "tpl-t" }, h("thead", {}, h("tr", {}, ["Name", "Formula", ""].map(x => h("th", {}, x)))), calcBody)),
              h("button", { class: "btn small ghost", type: "button", onclick: () => { calcs.push({ name: "", formula: "" }); drawVars(); } }, "+ Add a worked-out value")),
            h("div", { class: "row" }, field("Answer formula", answer), unitField, field("Round to", decimals)),
            (wrongBox.append(h("b", {}, "Wrong options: formulas for common mistakes"), ...wrongs), wrongBox),
            field("Condition (optional)", condition, "A version is used only when this works out above 0. E.g. v - u (v bigger than u), or 1 - x (x below 1)."),
            h("label", { class: "f" }, "Solution (optional)", h("span", { class: "h no-math" }, "Use {u} and {= formula} here too."), solution),
            formBox, help, err,
            h("div", { class: "row" }, saveBtn, h("a", { class: "btn ghost", href: "#/templates" }, "Cancel"), isNew ? null : h("span", { style: "flex:1" }),
              isNew ? null : h("button", { class: "link danger-link", type: "button", onclick: e => {
                const btn = e.currentTarget; if (btn.dataset.sure !== "1") { btn.dataset.sure = "1"; btn.textContent = "Press again to delete"; return; }
                DEL(`/api/templates/${id}`).then(() => { toast("Generator deleted"); location.hash = "#/templates"; }).catch(x => toast(x.message)); } }, "Delete generator"))),
          h("div", { class: "card tpl-prev-card" }, prevBox))));
    drawVars(); drawForms(); showImg(); preview(); drawPlace();
  }, ["central"]);

  route(/^\/bank\/bulk$/, async view => {
    const subject = h("select", { id: "bk-subject" }, ["Physics", "Chemistry", "Mathematics", "Botany", "Zoology"].map(x => h("option", {}, x)));
    const chapter = h("input", { id: "bk-chapter", maxlength: 120, placeholder: "e.g. Rigid Body Dynamics" });
    const topic = h("input", { id: "bk-topic", maxlength: 120, placeholder: "Optional" });
    const level = h("select", { id: "bk-level" }, QLEVELS.map(d => h("option", { value: d, selected: d === "L2" }, lvLabel(d))));
    const exam = h("input", { id: "bk-exam", maxlength: 40, list: "exam-list2", placeholder: "e.g. JEE Main" });
    const bank = h("select", { id: "bk-bank" }, STORE_TABS.map(([k, t]) => h("option", { value: k, selected: k === "main" }, t)));
    const neetBox = h("input", { type: "checkbox", id: "bk-neet" });
    const neetRow = h("label", { class: "chk small" }, neetBox, " NEET tag on every question (Physics and Chemistry; they then also show under NEET)");
    const sylList = h("datalist", { id: "bk-ch-list" }), topList = h("datalist", { id: "bk-tp-list" });
    chapter.setAttribute("list", "bk-ch-list"); topic.setAttribute("list", "bk-tp-list");
    const syncCommon = () => {
      neetRow.hidden = !canNeet(subject.value); if (neetRow.hidden) neetBox.checked = false;
      const syl = SYL_CACHE && SYL_CACHE.syllabus, chs = syl ? sylChapters(syl, subject.value) : [];
      sylList.replaceChildren(...chs.map(c => h("option", { value: c.chapter })));
      const c = sylFind(chs, chapter.value);
      topList.replaceChildren(...(c ? c.topics : []).map(t => h("option", { value: t })));
    };
    subject.addEventListener("change", syncCommon); chapter.addEventListener("input", syncCommon);
    loadSyl().then(syncCommon).catch(() => {});
    const pasteBox = h("textarea", { id: "bk-text", rows: 16, class: "mono bk-text", spellcheck: "false", placeholder:
`Q1. A ball is thrown up with speed \\( 20\\,\\text{m/s} \\). Find the maximum height. \\( (g = 10\\,\\text{m/s}^2) \\)
(A) 10 m
(B) 20 m
(C) 30 m
(D) 40 m
Answer: B
Solution: \\( H = \\frac{u^2}{2g} = 20 \\) m

Q2. The figure shows a block on an incline. Find its acceleration in \\( \\text{m/s}^2 \\).
Diagram: incline.png
Answer: 5
Chapter: Newton's Laws of Motion` });
    const sheetIn = h("input", { type: "file", id: "bk-sheet", accept: ".xlsx,.xls,.csv" });
    const picsIn = h("input", { type: "file", id: "bk-pics", accept: "image/png,image/jpeg,image/webp,.zip,application/zip", multiple: true });
    const picsNote = h("span", { class: "small muted" });
    const pics = new Map();
    // a picture can also sit inside the text, for example in a match-the-column cell: ![](P1.png) uses P1.png from the pictures
    const CELL_PIC = /!\[([^\]\n]*)\]\(([^)\n]+)\)/g;
    const cellPicNames = t => [...String(t || "").matchAll(CELL_PIC)].map(m => m[2].trim()).filter(n => !/^(\/qimg\/|blob:)/.test(n));
    const previewPics = t => String(t || "").replace(CELL_PIC, (m, a, n) => { const f = pics.get(n.trim().toLowerCase()); return f ? `![${a}](${URL.createObjectURL(f)})` : m; });
    const savedPics = new Map();
    async function savePics(t) {
      for (const n of cellPicNames(t)) {
        const f = pics.get(n.toLowerCase());
        if (f && !savedPics.has(f)) savedPics.set(f, (await POST("/api/images", { data: await shrinkImage(f, 700) })).url);
      }
      return String(t || "").replace(CELL_PIC, (m, a, n) => { const f = pics.get(n.trim().toLowerCase()); return f && savedPics.has(f) ? `![${a}](${savedPics.get(f)})` : m; });
    }
    // pictures one by one, or one .zip of them (the names inside the zip are what the Diagram column uses)
    const PIC_TYPE = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
    picsIn.onchange = async () => {
      const files = [...picsIn.files]; picsIn.value = "";
      try {
        for (const f of files) {
          if (!/\.zip$/i.test(f.name)) { pics.set(f.name.toLowerCase(), f); continue; }
          picsNote.textContent = "Opening the zip…";
          await need("jszip");
          const z = await window.JSZip.loadAsync(f);
          for (const e of Object.values(z.files)) {
            const nm = e.name.split("/").pop(), m = nm.match(/\.(png|jpe?g|webp)$/i);
            if (e.dir || !m || nm.startsWith(".")) continue;
            pics.set(nm.toLowerCase(), new File([await e.async("blob")], nm, { type: PIC_TYPE[m[1].toLowerCase()] }));
          }
        }
        picsNote.textContent = `${pics.size} picture${pics.size === 1 ? "" : "s"} chosen: ${[...pics.keys()].slice(0, 6).join(", ")}${pics.size > 6 ? "…" : ""}`;
      } catch (x) { picsNote.textContent = "That zip could not be opened. Choose PNG, JPG or WEBP pictures, or a .zip of them."; }
    };
    let mode = "word", sheetRows = null, items = [], picsCard = null;
    // ---- Word file: equations become LaTeX, pictures are uploaded and placed where they were
    const wordIn = h("input", { type: "file", id: "bk-word", accept: ".docx" }), wordNote = h("p", { class: "small" });
    let word = null;
    wordIn.onchange = async () => {
      const f = wordIn.files[0]; if (!f) return; word = null; wordNote.textContent = "Reading the Word file…";
      try {
        await need("jszip", "docx");
        const r = await window.DocxQ.read(await f.arrayBuffer());
        wordNote.textContent = "Uploading pictures…";
        r.links = [];
        for (const im of r.images) {
          if (!im.ok) { r.links.push(null); continue; }
          try { r.links.push((await POST("/api/images", { data: await shrinkImage(im.blob) })).url); } catch (e) { r.links.push(null); }
        }
        word = r;
        const bad = r.links.filter(x => !x).length;
        wordNote.textContent = `Read ${f.name}${r.templateTables ? ` (template: ${r.questions.length} filled question${r.questions.length === 1 ? "" : "s"})` : ""}: ${r.equations} equation${r.equations === 1 ? "" : "s"}, ${r.images.length} picture${r.images.length === 1 ? "" : "s"}` +
          (bad ? ` (${bad} in an old Windows picture format that browsers can't show — see the red questions)` : "") +
          (r.oldEquations ? `. ${r.oldEquations} old-style equation object${r.oldEquations === 1 ? "" : "s"} (MathType / Equation 3.0) found: these come in as pictures, or not at all.` : ".") + " Now press Check questions.";
      } catch (x) { wordNote.textContent = "This Word file could not be read. Save it as .docx (Word 2007 or newer) and try again."; }
    };
    const esc = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const IMG_TOKEN = /\[\[img:(\d+)(?::(\d+))?\]\]/g;
    const wordHtml = (t, inline, probs) => {
      const one = line => esc(line).replace(IMG_TOKEN, (_, i, w) => { const u = word.links[+i]; if (!u) { probs.push(`picture "${word.images[+i].name}" is in a format browsers can't show (save it as PNG in Word)`); return ""; } return `<img class="qf" src="${u}" alt="Figure"${w ? ` style="width:${w}px"` : ""}>`; }).trim();
      const lines = s => String(s || "").split("\n").map(one).filter(Boolean);
      if (inline) return lines(t).join("<br>");
      // a table typed in Word (List-I | List-II) comes in as "| a | b |" rows: kept as a real table
      return plainParts(t).map(p => !p.table ? lines(p.text).map(l => `<p>${l}</p>`).join("\n")
        : `<div class="mcol-wrap"><table class="mcol${p.table.head ? "" : " nohead"}">${p.table.head ? `<thead><tr>${p.table.head.map(c => `<th>${one(c)}</th>`).join("")}</tr></thead>` : ""}<tbody>${p.table.rows.map(r => `<tr>${r.map(c => `<td>${one(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`).join("\n");
    };
    const wordPane = h("div", { hidden: true },
      h("div", { class: "bk-tpl" }, h("div", {}, h("b", {}, "Best way: the Word template. "), "One table per question with boxes for the question, options, answer, solution and chapter. Use Word's equation tool and paste pictures inside the boxes. Nothing can be misread."),
        h("a", { class: "btn gold small", href: "/question-template.docx", download: "question-template.docx" }, "Download Word template")),
      h("p", { class: "small" }, "Or upload your own Word file as it is. Equations made with Word's equation tool (Insert → Equation) are turned into LaTeX, pictures are placed where they are in the file, and Word's own numbering (1. 2. 3. / (a) (b)) is read too."),
      h("div", { class: "bk-help small" }, h("b", {}, "The file should follow the same pattern: "), "each question starting with Q1. or 1., options (A)–(D) (on separate lines, on one line, or in a table), then ", h("code", { class: "no-math" }, "Answer: B"),
        " and optionally ", h("code", { class: "no-math" }, "Solution:"), ", ", h("code", { class: "no-math" }, "Chapter:"), ", ", h("code", { class: "no-math" }, "Level:"), " lines. If the answers are not in the file, add the Answer lines first."),
      field("Word file (.docx)", wordIn), wordNote);
    const tabs = h("div", { class: "seg", role: "group", "aria-label": "How to upload" });
    const textPane = h("div", {}, h("div", { class: "bk-help small" },
      h("b", {}, "Pattern: "), "start each question with ", h("code", { class: "no-math" }, "Q1."), " or ", h("code", { class: "no-math" }, "1."), ", options on lines ", h("code", { class: "no-math" }, "(A) … (D)"),
      ", then ", h("code", { class: "no-math" }, "Answer: B"), ". Optional lines: ", h("code", { class: "no-math" }, "Solution:"), ", ", h("code", { class: "no-math" }, "Diagram: file.png"), ", ", h("code", { class: "no-math" }, "Chapter:"), ", ", h("code", { class: "no-math" }, "Subtopic:"), ", ", h("code", { class: "no-math" }, "Level: 1 to 5"), ", ", h("code", { class: "no-math" }, "NEET: yes"),
      ". Numerical questions have no options; their answer is a number. Maths in LaTeX between ", h("code", { class: "no-math" }, "\\( … \\)"), ". You can write in Word in this pattern and paste it all here."),
      texBar(() => pasteBox), pasteBox);
    const sheetPane = h("div", { hidden: true }, h("p", { class: "small" }, "One question per row. Columns: Subject, Chapter, Subtopic, Type, Level (1 to 5), Exam, NEET (yes or empty), Question, Option A, Option B, Option C, Option D, Answer, Solution, Diagram. Empty cells use the common details above. For a whole past paper add Year, Paper (e.g. 22 Jan Shift 1 or Paper 1), Q no (its number in the paper) and Note (what was corrected, if anything)."),
      h("div", { class: "row" }, h("button", { class: "btn ghost small", type: "button", onclick: async () => {
        try { await need("xlsx"); } catch (x) { toast(x.message); return; }
        const XL = window.XLSX, ws = XL.utils.aoa_to_sheet([["Subject", "Chapter", "Subtopic", "Type", "Level", "Exam", "NEET", "Question", "Option A", "Option B", "Option C", "Option D", "Answer", "Solution", "Diagram"],
          ["Physics", "Projectile Motion", "Projectile motion (ground to ground)", "single", "1", "JEE Main", "yes", "A ball is thrown up with speed \\( 20 \\) m/s. Find the maximum height. \\( (g = 10\\,\\text{m/s}^2) \\)", "10 m", "20 m", "30 m", "40 m", "B", "\\( H = \\frac{u^2}{2g} = 20 \\) m", ""],
          ["Physics", "Newton's Laws of Motion", "", "integer", "2", "", "", "Find the acceleration of the block shown (in \\( \\text{m/s}^2 \\)).", "", "", "", "", "5", "", "incline.png"]]);
        ws["!cols"] = [10, 16, 24, 9, 7, 10, 7, 60, 14, 14, 14, 14, 8, 40, 14].map(w => ({ wch: w }));
        const wb = XL.utils.book_new(); XL.utils.book_append_sheet(wb, ws, "Questions"); XL.writeFile(wb, "question-upload-template.xlsx");
      } }, "Download Excel template")), field("Excel or CSV file", sheetIn));
    sheetIn.onchange = async () => {
      const f = sheetIn.files[0]; if (!f) return;
      try { await need("xlsx"); const wb = window.XLSX.read(await f.arrayBuffer()); sheetRows = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" }); toast(`${sheetRows.length} rows read`); }
      catch (x) { toast("That file could not be read"); sheetRows = null; }
    };
    const drawTabs = () => {
      tabs.replaceChildren(...[["word", "Word file"], ["text", "Type or paste"], ["sheet", "Excel sheet"]].map(([k, t]) => h("button", { type: "button", class: mode === k ? "on" : "", "aria-pressed": String(mode === k), onclick: () => { mode = k; drawTabs(); } }, t)));
      textPane.hidden = mode !== "text"; sheetPane.hidden = mode !== "sheet"; wordPane.hidden = mode !== "word"; if (picsCard) picsCard.hidden = mode === "word";
    };
    drawTabs();
    const result = h("div"), err = h("p", { class: "err small" });
    const common = () => ({ subject: subject.value, chapter: chapter.value.trim(), topic: topic.value.trim(), difficulty: level.value, exam: exam.value.trim(), bank: bank.value, neet: neetBox.checked ? "yes" : "" });
    async function check() {
      err.textContent = "";
      try { await loadSyl(); } catch (e) {}
      if (mode === "word" && !word) { err.textContent = "Choose the Word file first (and wait until it says it has been read)."; show(result); return; }
      const raw = mode === "text" ? parseBulkText(pasteBox.value) : mode === "word" ? (word.templateTables ? word.questions.map(q => Object.assign({ solution: "", answer: "" }, q)) : parseBulkText(word.text)) : sheetRows ? parseBulkSheet(sheetRows) : [];
      if (!raw.length) { err.textContent = mode === "text" ? "Nothing to read yet. Paste questions in the box." : mode === "word" ? (word.templateTables ? "The template's question tables are empty. Fill at least one (the EXAMPLE tables are not uploaded)." : "No questions found in the Word file. Each question should start with Q1. or 1., or use the Word template.") : "Choose the Excel file first."; show(result); return; }
      // match the column: List-I / List-II written as lines become a typed table, the same as the server keeps them
      try { await need("mtable"); for (const q of raw) { const c = window.MTABLE.convert(q.text); if (c) q.text = c; } } catch (e) { /* the server still does it */ }
      items = raw.map(q => {
        if (mode !== "word") return bulkFinish(q, common());
        const probs = [], hasImg = IMG_TOKEN.test(q.text); IMG_TOKEN.lastIndex = 0;
        const out = bulkFinish(Object.assign({}, q, { text: q.text.replace(IMG_TOKEN, "").trim() || (hasImg ? "(see figure)" : ""), options: (q.options || []).map(o => (o || "").replace(IMG_TOKEN, "▣")) }), common());
        out.fmt = "html";
        out.text = wordHtml(q.text, false, probs);
        if (out.options.length) out.options = [0, 1, 2, 3].map(i => wordHtml((q.options || [])[i] || "", true, probs));
        out.solution = wordHtml(q.solution, false, probs);
        out.problems.push(...new Set(probs));
        return out;
      });
      for (const q of items) if (q.diagram && !pics.has(String(q.diagram).trim().toLowerCase())) q.problems.push(`picture "${q.diagram}" not chosen`);
      for (const q of items) if (q.pdiagram && !pics.has(String(q.pdiagram).trim().toLowerCase())) q.problems.push(`paragraph picture "${q.pdiagram}" not chosen`);
      for (const q of items) if (q.fmt !== "html") for (const n of [...cellPicNames(q.text), ...cellPicNames(q.solution)]) if (!pics.has(n.toLowerCase())) q.problems.push(`picture "${n}" in the text not chosen`);
      page = 0;
      drawResult();
    }
    const PAGE = 100;   // the preview shows 100 questions at a time, so a long file stays light; Save still saves them all
    let page = 0;
    const itemNode = (q, i) => h("div", { class: "bk-item" + (q.problems.length ? " bad" : "") },
          h("div", { class: "bk-meta small" }, h("b", {}, mode === "text" ? `Q${q.no || i + 1}` : mode === "word" ? `Question ${i + 1}` : `Row ${q.no}`), ` · ${QT[q.qtype]} · ${q.subject}${q.chapter ? " · " + q.chapter : ""}${q.topic ? " · " + q.topic : ""} · ${lvLabel(q.difficulty)}${q.neet ? " · NEET" : ""}${q.paper ? ` · ${q.exam} ${q.year} ${q.paper} Q${q.pqno}` : ""}`),
          q.pnote ? h("p", { class: "yp-fix small" }, h("b", {}, "Corrected: "), q.pnote) : null,
          q.warnings && q.warnings.length ? h("p", { class: "small", style: "margin:4px 0;color:var(--warn,#b7791f)" }, "Note: " + q.warnings.join("; ") + ". It will still be saved; you can add it to the chapter list later.") : null,
          q.problems.length ? h("p", { class: "err small", style: "margin:4px 0" }, "⚠ " + q.problems.join("; ")) : null,
          q.passage || q.pdiagram ? psgBox({ text: q.passage || "", fmt: "", image: q.pdiagram && pics.has(String(q.pdiagram).trim().toLowerCase()) ? URL.createObjectURL(pics.get(String(q.pdiagram).trim().toLowerCase())) : "" }, i === 0 || items[i - 1].passage !== q.passage, i > 0 && items[i - 1].passage === q.passage ? " · same as the row above" : " ") : null,
          q.text ? (q.fmt === "html" ? richNode(q.text) : plainNode(previewPics(q.text))) : null,
          q.diagram && pics.has(String(q.diagram).trim().toLowerCase()) ? h("img", { class: "bk-img", alt: q.diagram, src: URL.createObjectURL(pics.get(String(q.diagram).trim().toLowerCase())) }) : null,
          q.options.some(Boolean) ? h("div", { class: "bk-opts" }, q.options.map((o, k) => o ? h("div", { class: "qprev-opt" }, h("b", {}, `(${"ABCD"[k]}) `), q.fmt === "html" ? richNode(o) : h("span", { style: "white-space:pre-wrap" }, o)) : null)) : null,
          h("p", { class: "small", style: "margin:6px 0 0" }, h("b", {}, "Answer: "), q.answer || "—"),
          q.solution ? h("details", {}, h("summary", { class: "small" }, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(previewPics(q.solution))) : null);
    function drawResult() {
      const bad = items.filter(q => q.problems.length);
      const pages = Math.max(1, Math.ceil(items.length / PAGE));
      if (page >= pages) page = pages - 1;
      const list = h("div", { class: "bk-list" }), pager = h("div", { class: "row", style: "align-items:center;gap:6px;flex-wrap:wrap;margin:8px 0" });
      const drawPage = () => {
        const from = page * PAGE, to = Math.min(items.length, from + PAGE);
        list.replaceChildren(...items.slice(from, to).map((q, k) => itemNode(q, from + k)));
        pager.replaceChildren(...(pages < 2 ? [] : [
          h("button", { class: "btn ghost small", type: "button", disabled: page === 0, onclick: () => { page--; drawPage(); list.scrollIntoView({ block: "start" }); } }, "‹ Previous"),
          ...Array.from({ length: pages }, (_, n) => h("button", { class: "btn small" + (n === page ? "" : " ghost"), type: "button", "aria-pressed": String(n === page), onclick: () => { page = n; drawPage(); list.scrollIntoView({ block: "start" }); } },
            `${n * PAGE + 1}–${Math.min(items.length, (n + 1) * PAGE)}` + (items.slice(n * PAGE, (n + 1) * PAGE).some(q => q.problems.length) ? " ⚠" : ""))),
          h("button", { class: "btn ghost small", type: "button", disabled: page === pages - 1, onclick: () => { page++; drawPage(); list.scrollIntoView({ block: "start" }); } }, "Next ›")]));
      };
      drawPage();
      const badRows = bad.slice(0, 20).map(q => mode === "text" ? `Q${q.no}` : mode === "word" ? `Question ${items.indexOf(q) + 1}` : `row ${q.no}`).join(", ") + (bad.length > 20 ? ` and ${bad.length - 20} more` : "");
      const save = h("button", { class: "btn gold", type: "button", disabled: !!bad.length, onclick: () => saveAll(save) }, `Save ${items.length} question${items.length === 1 ? "" : "s"}`);
      show(result, h("div", { class: "card" },
        h("div", { class: "head" }, h("div", {}, h("h2", {}, `${items.length} question${items.length === 1 ? "" : "s"} read`),
          h("p", { class: bad.length ? "err small" : "small muted", style: "margin:0" }, bad.length ? `${bad.length} need fixing (marked red): ${badRows}. Fix them and check again.` : "All look fine. Check the maths and pictures below, then save."),
          pages > 1 ? h("p", { class: "small muted", style: "margin:2px 0 0" }, `Showing ${PAGE} at a time. Save saves all ${items.length}.`) : null), save),
        pager, list));
    }
    async function saveAll(btn) {
      btn.disabled = true; err.textContent = "";
      try {
        const done = [], pShrunk = new Map();
        for (let i = 0; i < items.length; i += 25) {
          btn.textContent = `Saving ${Math.min(i + 25, items.length)} of ${items.length}…`;
          const chunk = [];
          for (const q of items.slice(i, i + 25)) {
            const f = q.diagram ? pics.get(String(q.diagram).trim().toLowerCase()) : null;
            const pf = q.pdiagram ? pics.get(String(q.pdiagram).trim().toLowerCase()) : null;
            if (pf && !pShrunk.has(pf)) pShrunk.set(pf, await shrinkImage(pf));   // one paragraph picture, made small once, so its questions share it
            const psg = q.qstyle === "paragraph" && (q.passage || pf) ? { passage_text: q.passage || "", passage_image: pf ? pShrunk.get(pf) : "" } : {};
            chunk.push({ row: q.no, subject: q.subject, chapter: q.chapter, topic: q.topic, qtype: q.qtype, difficulty: q.difficulty, exam: q.exam, bank: q.bank, neet: q.neet ? 1 : 0,
              year: q.year || null, paper: q.paper || "", pqno: q.pqno || null, pnote: q.pnote || "", qstyle: q.qstyle || "",
              text: q.fmt === "html" ? q.text : await savePics(q.text), options: q.options, answer: q.answer, solution: q.fmt === "html" ? q.solution : await savePics(q.solution), fmt: q.fmt || "", image: f ? await shrinkImage(f) : "", ...psg });
          }
          const r = await POST("/api/questions/upload", { questions: chunk });
          if (!r.ok) { err.textContent = `Not saved from here on: ${r.errors.map(e => `${mode === "text" ? "Q" : "row "}${e.row}: ${e.error}`).join("; ")}` + (done.length ? ` (${done.length} were saved before this.)` : ""); btn.textContent = "Save"; return; }
          done.push(...r.ids);
        }
        toast(`${done.length} questions saved`);
        show(result, h("div", { class: "card" }, h("h2", {}, `${done.length} questions saved to the ${(STORE_TABS.find(b => b[0] === bank.value) || ["", "question bank"])[1]}`),
          h("p", { class: "small muted" }, `Question IDs ${done[0]}–${done[done.length - 1]}.`),
          h("div", { class: "row" }, h("a", { class: "btn", href: "#/bank" }, "Open question bank"), h("button", { class: "btn ghost", type: "button", onclick: () => { pasteBox.value = ""; sheetIn.value = ""; sheetRows = null; items = []; show(result); } }, "Upload more"))));
      } catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = "Try saving again"; }
    }
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/bank" }, "‹ Question bank"), h("h1", {}, "Bulk upload questions"),
      h("p", { class: "sub" }, "Add many questions at once with LaTeX maths and diagram pictures. Nothing is saved until you check and confirm."))),
      h("div", { class: "card" }, h("h2", {}, "1. Common details"), h("p", { class: "small muted" }, "Used for every question unless the question gives its own (a Chapter: line or an Excel column)."),
        h("datalist", { id: "exam-list2" }, ["JEE Main", "JEE Advanced", "NEET", "EAPCET", "Board"].map(x => h("option", { value: x }))),
        sylList, topList,
        h("div", { class: "row" }, field("Subject", subject), field("Chapter", chapter), field("Subtopic", topic)),
        h("div", { class: "row" }, field("Level", level, LV_RULE), field("Exam", exam, "Optional"), field("Bank", bank)), neetRow),
      h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "2. Questions"), tabs), wordPane, textPane, sheetPane),
      picsCard = h("div", { class: "card", hidden: mode === "word" }, h("h2", {}, "3. Diagram pictures (if any)"), h("p", { class: "small muted" }, "Choose all the picture files at once, or one .zip of them. A question uses one by its file name (Diagram: incline.png). Pictures are made small automatically before saving."),
        field("Pictures", picsIn), picsNote),
      h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: check }, "Check questions")), err, result);
  }, ["central"]);

  // ================================================================ tests
  route(/^\/tests$/, async view => {
    const [tests] = await Promise.all([GET("/api/tests"), structure()]);
    let kind = "", look = "cards";
    try { look = localStorage.getItem("tests-look") || "cards"; } catch (e) { /* ignore */ }
    const q = h("input", { placeholder: "Search test name or code", "aria-label": "Search tests" });
    const stSel = h("select", { "aria-label": "Status" }, [["", "Any status"], ["live", "Live now"], ["upcoming", "Upcoming"], ["pub", "Published"], ["unpub", "Not published"]].map(([v, t]) => h("option", { value: v }, t)));
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Exam type" });
    const lookBtn = h("button", { class: "btn ghost small", type: "button" });
    const box = h("div", {}), count = h("span", { class: "small muted" });
    function draw() {
      seg.replaceChildren(...[["", "All"], ["online", "Online"], ["omr", "OMR"]].map(([v, t]) => h("button", { type: "button", class: kind === v ? "on" : "", "aria-pressed": String(kind === v), onclick: () => { kind = v; draw(); } },
        t, h("small", {}, ` ${tests.filter(x => !v || (v === "omr" ? !x.mode || x.mode === "omr" : x.mode && x.mode !== "omr")).length}`))));
      lookBtn.textContent = look === "cards" ? "☰ List view" : "▦ Card view";
      const words = q.value.trim().toLowerCase();
      const list = tests.filter(t => (!kind || (kind === "omr" ? !t.mode || t.mode === "omr" : t.mode && t.mode !== "omr"))
        && (!words || (t.name + " " + t.code).toLowerCase().includes(words))
        && (!stSel.value || (stSel.value === "pub" ? t.published : stSel.value === "unpub" ? !t.published : (testStatus(t) || [])[0] === stSel.value)));
      count.textContent = `${list.length} of ${tests.length} tests`;
      show(box, look === "cards" ? (list.length ? h("div", { class: "ecards" }, list.map(examCard)) : h("p", { class: "empty" }, tests.length ? "No tests match." : "No tests yet.")) : testsList(list));
    }
    lookBtn.onclick = () => { look = look === "cards" ? "list" : "cards"; try { localStorage.setItem("tests-look", look); } catch (e) { /* ignore */ } draw(); };
    q.oninput = draw; stSel.onchange = draw;
    show(view, h("div", { class: "head" }, h("div", {}, h("h1", {}, "Exams (Online & OMR)"), h("p", { class: "sub" }, "Create and edit exams, and view results. Click a card to open it.")),
      state.me.role === "central" ? h("a", { class: "btn gold", href: "#/tests/new" }, "New test") : null),
      h("div", { class: "ec-bar" }, seg, q, stSel, count, h("span", { style: "flex:1" }), lookBtn), box);
    draw();
  }, ["central", "zone", "campus"]);

  const SHEETS = [["JM", "JEE Main · full (75)"], ["JM90", "JEE Main 2021-24 · full (90)"], ["JMP", "JEE Main · physics (25)"], ["RJM", "Classic JEE Main (75)"], ["JA", "JEE Advanced · full (51)"], ["JAP", "JEE Advanced · physics (17)"],
    ["NEET", "NEET · full (180)"], ["NEETP", "NEET · physics (45)"], ["R180", "Classic EAPCET (180, options 1–4)"], ["DR30", "Formula drill (30)"]];
  route(/^\/tests\/(new|\d+)\/edit$|^\/tests\/(new)$|^\/papers\/(new)$/, async (view, a, b, c) => {
    const id = a || b || c, isNew = id === "new";
    await structure(true);
    const fromPaper = isNew && !c ? pendingPaper : null; pendingPaper = null;
    const t = isNew ? { code: "", name: fromPaper ? fromPaper.title : "", test_date: new Date().toISOString().slice(0, 10), sheet: fromPaper ? fromPaper.sheet : "JM", batch_ids: [], paper_only: c ? 1 : 0 } : await GET(`/api/tests/${id}`);
    // a paper only to download: no batch, no online settings; questions, answer key and printing work as for a test
    const paperOnly = !!t.paper_only;
    const code = h("input", { id: "t-code", value: t.code, maxlength: 16, class: "mono", placeholder: paperOnly ? "Empty: the portal gives one" : "e.g. WT12" });
    const name = h("input", { id: "t-name", value: t.name, maxlength: 100, placeholder: paperOnly ? "e.g. Physics chapter test: Current Electricity" : "e.g. Weekly Test 12" });
    const date = h("input", { id: "t-date", type: "date", value: t.test_date });
    const isCustom = String(t.sheet).startsWith("C~");
    const advLabel = k => { const L = O.PRESETS[k], n = O.totalQ(L), m = L.sections.reduce((a, x) => a + x.count * x.marks.correct, 0);
      return `JEE Advanced ${L.year} · Paper ${L.paper} (${n} Q · ${m} marks${O.pageCount(L) > 1 ? " · 2-page sheet" : ""})`; };
    const sheet = h("select", { id: "t-sheet" },
      h("optgroup", { label: "Standard sheets" }, SHEETS.map(([k, v]) => h("option", { value: k, selected: t.sheet === k }, v))),
      h("optgroup", { label: "JEE Advanced: actual paper patterns" }, O.ADV_IDS.map(k => h("option", { value: k, selected: t.sheet === k }, advLabel(k)))),
      h("optgroup", { label: "Your own" }, h("option", { value: "custom", selected: isCustom }, "Custom pattern — build your own sections…")));
    // ---- custom pattern builder
    const C_SUBJ = ["PHYSICS", "CHEMISTRY", "MATHEMATICS", "BIOLOGY", "BOTANY", "ZOOLOGY", "GENERAL"];
    const C_TYPES = [["single", "Single correct (A–D)"], ["multi", "One or more correct (partial marks)"], ["integer", "Integer answer (up to 4 digits)"], ["digit", "Single digit 0–9"], ["decimal", "Decimal answer (2 places)"]];
    const C_MARK = { single: [4, -1], multi: [4, -2], integer: [4, 0], digit: [4, 0], decimal: [4, 0] };
    let crows = isCustom ? O.getLayout(t.sheet).sections.map(x => ({ subject: x.subject, qtype: x.qtype === "integer" && x.columns.length === 1 ? "digit" : x.qtype, count: x.count, correct: x.marks.correct, wrong: x.marks.wrong }))
      : [{ subject: "PHYSICS", qtype: "single", count: 20, correct: 4, wrong: -1 }, { subject: "PHYSICS", qtype: "integer", count: 5, correct: 4, wrong: 0 }];
    const cbody = h("tbody"), csum = h("p", { class: "small cp-sum" });
    const customBox = h("div", { class: "cp" });
    const customLayout = () => O.customLayout(crows.filter(x => x.count > 0));
    function drawCustom() {
      cbody.replaceChildren(...crows.map((r, i) => {
        const num = (k, min, max) => h("input", { type: "number", min, max, step: k === "count" ? 1 : 0.5, value: r[k], "aria-label": k, oninput: e => { r[k] = Number(e.target.value); sumCustom(); } });
        return h("tr", {},
          h("td", { class: "num muted" }, i + 1),
          h("td", {}, h("select", { "aria-label": "Subject", onchange: e => { r.subject = e.target.value; sumCustom(); } }, C_SUBJ.map(x => h("option", { value: x, selected: r.subject === x }, x[0] + x.slice(1).toLowerCase())))),
          h("td", {}, h("select", { "aria-label": "Question type", onchange: e => { r.qtype = e.target.value; [r.correct, r.wrong] = C_MARK[r.qtype]; drawCustom(); } }, C_TYPES.map(([v, l]) => h("option", { value: v, selected: r.qtype === v }, l)))),
          h("td", {}, num("count", 1, 200)), h("td", {}, num("correct", 0, 20)), h("td", {}, num("wrong", -10, 0)),
          h("td", {}, h("div", { class: "cp-act" },
            h("button", { class: "link", type: "button", title: "Move up", "aria-label": "Move up", disabled: i === 0, onclick: () => { [crows[i - 1], crows[i]] = [crows[i], crows[i - 1]]; drawCustom(); } }, "↑"),
            h("button", { class: "link danger", type: "button", "aria-label": "Remove section", disabled: crows.length === 1, onclick: () => { crows.splice(i, 1); drawCustom(); } }, "Remove"))));
      }));
      sumCustom();
    }
    function sumCustom() {
      const ok = crows.every(r => r.count >= 1 && r.count <= 200 && r.correct >= 0 && r.wrong <= 0);
      if (!ok) { csum.textContent = "Each section needs 1–200 questions, marks for right ≥ 0 and for wrong ≤ 0."; csum.className = "small cp-sum bad"; return; }
      const L = customLayout(), n = O.totalQ(L), m = crows.reduce((a, r) => a + r.count * r.correct, 0);
      let pages = 0; try { pages = O.pageCount(L); } catch (e) { pages = 0; }
      const subj = [...new Set(crows.map(r => r.subject))].map(x => `${x[0] + x.slice(1).toLowerCase()} ${crows.filter(r => r.subject === x).reduce((a, r) => a + r.count, 0)}`).join(" · ");
      csum.className = "small cp-sum" + (pages ? "" : " bad");
      csum.textContent = pages ? `${n} questions · ${m} marks · ${subj} · OMR: ${pages === 1 ? "fits on one page" : "2 pages per student"}` : `${n} questions — too many for an OMR sheet (two pages). Reduce the questions.`;
    }
    const copyPCM = () => {
      const first = crows[0].subject, base = crows.filter(r => r.subject === first);
      const others = ["PHYSICS", "CHEMISTRY", "MATHEMATICS"].filter(x => x !== first);
      crows = [...base, ...others.flatMap(sub => base.map(r => Object.assign({}, r, { subject: sub })))];
      drawCustom();
    };
    customBox.append(
      h("p", { class: "small" }, "Add the sections in the order they appear in the paper. Questions are numbered 1, 2, 3… straight through. The pattern is saved inside each sheet's QR code."),
      h("div", { class: "tablebox" }, h("table", { class: "cp-t" }, h("thead", {}, h("tr", {}, ["#", "Subject", "Question type", "Questions", "Right", "Wrong", ""].map(x => h("th", {}, x)))), cbody)),
      h("div", { class: "row" }, h("button", { class: "btn small ghost", type: "button", onclick: () => { const l = crows[crows.length - 1]; crows.push(Object.assign({}, l)); drawCustom(); } }, "+ Add section"),
        h("button", { class: "btn small ghost", type: "button", onclick: copyPCM }, "Copy these sections for all 3 subjects (P, C, M)")),
      csum);
    drawCustom();
    // what the chosen pattern contains
    const patInfo = h("div", { class: "small pat-info" });
    function drawPat() {
      customBox.hidden = sheet.value !== "custom";
      patInfo.hidden = sheet.value === "custom";
      const L = O.getLayout(sheet.value); if (!L || patInfo.hidden) return;
      const subs = [...new Set(L.sections.map(x => x.subject))];
      const same = subs.length > 1 && subs.every(sb => JSON.stringify(L.sections.filter(x => x.subject === sb).map(x => [x.qtype, x.count, x.marks, x.columns])) === JSON.stringify(L.sections.filter(x => x.subject === subs[0]).map(x => [x.qtype, x.count, x.marks, x.columns])));
      const shown = same ? L.sections.filter(x => x.subject === subs[0]) : L.sections;
      const line = x => `${x.name.replace(/^[A-Z ]+ - /, "")}: ${x.count} Q, +${x.marks.correct}` + (x.marks.wrong ? ` / ${x.marks.wrong}` : ", no negative") + (x.marks.partial ? ", partial marks" : "");
      patInfo.replaceChildren(h("b", {}, same ? `Each subject (${subs.map(x => x[0] + x.slice(1).toLowerCase()).join(", ")}):` : "Sections:"),
        h("ul", {}, shown.slice(0, 12).map(x => h("li", {}, (same ? "" : x.subject[0] + x.subject.slice(1).toLowerCase() + " · ") + line(x)))),
        O.pageCount(L) > 1 ? h("p", { class: "note" }, "Too many answer grids for one page, so the OMR sheet has 2 pages per student (print double-sided).") : null);
    }
    sheet.addEventListener("change", drawPat); drawPat();
    const chosen = new Set(t.batch_ids);
    const DEF_MIN = { JM: 180, JM90: 180, RJM: 180, JA: 180, NEET: 200, R180: 180, JMP: 60, JAP: 60, NEETP: 60, DR30: 30 };
    const mode = h("select", { id: "t-mode" }, [["omr", "On OMR sheets (paper)"], ["cbt", "Online (computer-based, NTA style)"], ["both", "Both: online and on OMR sheets"]].map(([v, l]) => h("option", { value: v, selected: (t.mode || "omr") === v }, l)));
    const dur = h("input", { id: "t-duration", type: "number", min: 5, max: 600, value: t.duration || DEF_MIN[t.sheet] || 180, style: "max-width:140px" });
    const localDT = ms => { if (!ms) return ""; const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
    const opens = h("input", { id: "t-opens", type: "datetime-local", value: localDT(t.opens_at) }), closes = h("input", { id: "t-closes", type: "datetime-local", value: localDT(t.closes_at) });
    const exitsSel = h("select", { id: "t-exits" }, [[0, "Never — only warn"], [10, "After 10 exits"]].map(([v, l]) => h("option", { value: v, selected: (t.max_exits || 0) === v }, l)));
    const cbtBox = h("div", { class: "row" }, field("Duration (minutes)", dur), field("Auto-submit", exitsSel, "Leaving the test window (another app, tab or window) counts as an exit. Every exit is recorded; from the 5th exit students get a warning."), field("Opens at", opens, "Optional. Students can start from this time."), field("Closes at", closes, "Optional. No one can start after this, and time ends here."));
    const syncMode = () => (cbtBox.hidden = mode.value === "omr");
    const levelFilter = h("select", { id: "t-level", "aria-label": "Select by class" }, h("option", { value: "" }, "Tick all of a class…"), ["11", "12", "Dropper"].map(l => h("option", { value: l }, `All ${LEVEL[l]} batches`)),
      state.s.campuses.some(c => c.online) ? h("option", { value: "online" }, "All online batches") : null);
    const checks = h("div", { class: "checks" });
    const drawChecks = () => checks.replaceChildren(...state.s.batches.map(bt => h("label", {}, h("input", { type: "checkbox", checked: chosen.has(bt.id), onchange: e => { e.target.checked ? chosen.add(bt.id) : chosen.delete(bt.id); } }),
      `${bt.name} · ${LEVEL[bt.level]} · ${campusName(bt.campus_id)}`)));
    const isOnlineB = bt => (state.s.campuses.find(c => c.id === bt.campus_id) || {}).online;
    levelFilter.onchange = () => { state.s.batches.filter(bt => levelFilter.value === "online" ? isOnlineB(bt) : bt.level === levelFilter.value).forEach(bt => chosen.add(bt.id)); levelFilter.value = ""; drawChecks(); };
    drawChecks();
    sheet.addEventListener("change", () => { if (!t.duration) dur.value = DEF_MIN[sheet.value] || 180; });
    mode.onchange = syncMode; syncMode();
    const err = h("p", { class: "err small" });
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: isNew ? (paperOnly ? "#/papers" : "#/tests") : `#/tests/${id}` }, "‹ Back"),
        h("h1", {}, paperOnly ? (isNew ? "New paper to download" : "Edit paper") : isNew ? (fromPaper ? "New test from a past paper" : "New test") : "Edit test"),
        paperOnly ? h("p", { class: "sub" }, "A question paper only to print or download as PDF or Word, with its answer key and solutions. It is not given to any batch and students don't see it.") : null)),
      fromPaper ? h("div", { class: "card yp-note" }, h("b", {}, fromPaper.title), ` · ${fromPaper.n} questions go in, in the paper's order, with the answer key. The paper pattern is set to match; keep it as it is.`) : null,
      h("form", { class: "card", onsubmit: async e => {
        e.preventDefault(); err.textContent = "";
        let sheetId = sheet.value;
        if (sheetId === "custom") {
          if (csum.classList.contains("bad")) { err.textContent = "Fix the custom pattern first: " + csum.textContent; return; }
          sheetId = customLayout().id;
        }
        const body = { code: code.value, name: name.value, test_date: date.value, sheet: sheetId, batch_ids: paperOnly ? [] : [...chosen], paper_only: paperOnly ? 1 : 0,
          mode: paperOnly ? "omr" : mode.value, duration: +dur.value, max_exits: +exitsSel.value, opens_at: opens.value ? new Date(opens.value).getTime() : null, closes_at: closes.value ? new Date(closes.value).getTime() : null };
        try { const r = isNew ? await POST("/api/tests", body) : await PUT(`/api/tests/${id}`, body);
          if (isNew && fromPaper) { try { const f = await PUT(`/api/tests/${r.id}/past-paper`, { paper: fromPaper.key }); toast(`${f.linked} questions of ${fromPaper.title} put in`); } catch (x) { toast(`Test made, but the paper's questions couldn't be put in: ${x.message}`); } }
          location.hash = isNew ? `#/tests/${r.id}/questions` : `#/tests/${id}`; }
        catch (x) { err.textContent = x.message; }
      } }, h("div", { class: "row" }, field(paperOnly ? "Paper code" : "Test code", code, paperOnly ? "Short, printed at the top of the paper" : "Short, printed in the QR of every sheet"), field(paperOnly ? "Paper name" : "Test name", name), field("Date", date, paperOnly ? "Printed on the paper" : undefined)),
        field("Paper pattern", sheet, paperOnly ? "Sets the sections, question types and marking scheme printed on the paper." : "Sets the sections, question types and marking scheme (also the OMR sheet design)."), patInfo, customBox,
        paperOnly ? null : field("How students write it", mode), paperOnly ? null : cbtBox,
        paperOnly ? null : h("div", { class: "row" }, h("h3", { class: "shrink" }, "Batches writing this test"), levelFilter), paperOnly ? null : checks, err,
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, isNew ? (paperOnly ? "Make paper and pick questions" : "Create test") : "Save"),
          !isNew ? h("button", { class: "btn danger", type: "button", onclick: () => confirmBox(paperOnly ? "Delete this paper? The questions stay in the bank." : "Delete this test and all its results?", "Delete", async () => { await DEL(`/api/tests/${id}`); location.hash = paperOnly ? "#/papers" : "#/tests"; }) }, paperOnly ? "Delete paper" : "Delete test") : null)));
  }, ["central"]);

  route(/^\/tests\/(\d+)\/import$/, async (view, id) => {
    await need("pdf", "pdfworker", "importer");
    const t = await GET(`/api/tests/${id}`);
    window.TPImport.page(view, t, O.getLayout(t.sheet), h("a", { href: `#/tests/${id}/questions` }, "‹ Questions"));
  }, ["central"]);
  route(/^\/tests\/(\d+)\/generate$/, async (view, id) => {
    await structure();
    return autoPaperPage(view, await GET(`/api/tests/${id}`));
  }, ["central"]);
  route(/^\/tests\/(\d+)(?:\/(key|sheets|scans|results|questions|toppers|analysis))?$/, async (view, id, tab = "results") => {
    if (tab === "toppers") tab = "analysis";
    await structure();
    const t = await GET(`/api/tests/${id}`);
    const layout = O.getLayout(t.sheet);
    const central = state.me.role === "central";
    if (t.paper_only) return paperPage(view, t, layout, tab === "key" ? "key" : "questions");
    const tabs = [["results", "Results"], ["analysis", "Analysis"], ["discuss", "Paper discussion"], ["sheets", "Print sheets"], ["scans", "Upload scans"], ...(central ? [["questions", "Questions"], ["key", "Answer key"]] : [])];
    const body = h("div", { style: "display:grid;gap:16px" });
    show(view, 
      h("div", { class: "head" }, h("div", {}, h("a", { href: "#/tests" }, "‹ Tests"), h("h1", {}, `${t.name}`),
        h("p", { class: "sub" }, `${t.code} · ${fmtDate(t.test_date)} · ${t.sheet_title} · ${t.questions} questions · ${t.batch_ids.length} batch${t.batch_ids.length === 1 ? "" : "es"}`)),
        h("div", { class: "row" }, t.mode && t.mode !== "omr" ? h("span", { class: "pill navy" }, t.mode === "cbt" ? `Online · ${t.duration} min` : `Online + OMR · ${t.duration} min`) : null,
          h("span", { class: "pill " + (t.published ? "ok" : "warn") }, t.published ? "Published to students" : "Not published yet"),
          h("a", { class: "btn gold small", href: `#/print/${id}` }, "Print paper"),
          central ? h("a", { class: "btn ghost small", href: `#/tests/${id}/edit` }, "Edit") : null)),
      h("div", { class: "tabs" }, tabs.map(([k, v]) => h("a", { href: k === "discuss" ? `#/discuss/${id}` : `#/tests/${id}/${k}`, class: k === tab ? "on" : "" }, v))), body);
    if (tab === "key" && central) return keyTab(body, t, layout);
    if (tab === "analysis") { if (await resultsTab(body, t, layout, "analysis") !== false) await toppersTab(body, t, true); return; }
    if (tab === "questions" && central) return questionsTab(body, t, layout);
    if (tab === "sheets") return sheetsTab(body, t, layout);
    if (tab === "scans") return scansTab(body, t, layout);
    if (t.mode && t.mode !== "omr") body.append(await attemptsCard(t));
    return resultsTab(body, t, layout);
  }, ["central", "zone", "campus"]);
  // a paper only to download: its questions and answer key, and the print page (PDF or Word, with answer key and solutions)
  async function paperPage(view, t, layout, tab) {
    const body = h("div", { style: "display:grid;gap:16px" });
    show(view,
      h("div", { class: "head" }, h("div", {}, h("a", { href: "#/papers" }, "‹ Papers to download"), h("h1", {}, t.name),
        h("p", { class: "sub" }, [t.code, fmtDate(t.test_date), t.sheet_title, `${t.questions} questions`].filter(Boolean).join(" · "))),
        h("div", { class: "row" }, h("span", { class: "pill navy" }, "Only to download · no batch"),
          h("a", { class: "btn gold small", href: `#/print/${t.id}` }, "Download paper"),
          h("a", { class: "btn ghost small", href: `#/tests/${t.id}/edit` }, "Edit"))),
      h("div", { class: "tabs" }, [["questions", "Questions"], ["key", "Answer key"]].map(([k, v]) => h("a", { href: `#/tests/${t.id}/${k}`, class: k === tab ? "on" : "" }, v))), body);
    return tab === "key" ? keyTab(body, t, layout) : questionsTab(body, t, layout);
  }
  // the list of papers made only to download
  route(/^\/papers$/, async view => {
    const rows = await GET("/api/tests?papers=1");
    const q = h("input", { type: "search", placeholder: "Search name or code", "aria-label": "Search papers" });
    const box = h("div");
    const draw = () => {
      const w = q.value.trim().toLowerCase(), list = rows.filter(t => !w || `${t.name} ${t.code}`.toLowerCase().includes(w));
      show(box, !rows.length ? h("p", { class: "empty" }, "No papers yet. Make one with New paper: choose the pattern, pick or generate the questions from the bank, then download it.")
        : !list.length ? h("p", { class: "empty" }, "No papers match.")
        : h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Date", "Code", "Paper", "Pattern", "Questions", ""].map(x => h("th", {}, x)))),
          h("tbody", {}, list.map(t => h("tr", { tabindex: 0, onclick: () => (location.hash = `#/tests/${t.id}/questions`), onkeydown: e => e.key === "Enter" && (location.hash = `#/tests/${t.id}/questions`) },
            h("td", {}, fmtDate(t.test_date)), h("td", { class: "mono" }, t.code), h("td", { class: "wrap" }, t.name), h("td", { class: "wrap small" }, t.sheet_title),
            h("td", {}, h("span", { class: "pill " + (t.linked_count >= t.questions ? "ok" : "warn") }, `${t.linked_count} of ${t.questions} picked`)),
            h("td", { onclick: e => e.stopPropagation() }, t.linked_count ? h("a", { class: "btn ghost small", href: `#/print/${t.id}` }, "Download") : null)))))));
    };
    q.oninput = draw;
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/bank" }, "‹ Question bank"), h("h1", {}, "Papers to download"),
        h("p", { class: "sub" }, "Question papers made from the bank only to print or download as PDF or Word, with the answer key and solutions. They are not given to any batch, and students don't see them.")),
        h("a", { class: "btn gold", href: "#/papers/new" }, "New paper")),
      h("div", { class: "card" }, h("div", { class: "ec-bar" }, q, h("span", { class: "small muted" }, `${rows.length} paper${rows.length === 1 ? "" : "s"}`)), box));
    draw();
  }, ["central"]);
  async function attemptsCard(t) {
    const list = await GET(`/api/tests/${t.id}/attempts`);
    const when = ms => (ms ? new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
    const win = [t.opens_at ? `opens ${when(t.opens_at)}` : "open now", t.closes_at ? `closes ${when(t.closes_at)}` : "no closing time"].join(" · ");
    const done = list.filter(a => a.submitted_at).length;
    const box = h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, "Online test"),
      h("p", { class: "small muted", style: "margin:0" }, `${t.duration} minutes · ${win} · ${list.length} started · ${done} submitted. Submitted answers are marked with the answer key like OMR sheets.`))));
    if (list.length) box.append(h("details", {}, h("summary", {}, "Students who started"), h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Roll", "Name", "Started", "Status", "Left the test", ""].map(x => h("th", {}, x)))),
      h("tbody", {}, list.map(a => h("tr", {}, h("td", { class: "mono" }, a.roll), h("td", {}, a.name), h("td", {}, when(a.started_at)),
        h("td", {}, a.auto_submitted ? h("span", { class: "pill bad" }, "Auto-submitted") : a.submitted_at ? h("span", { class: "pill ok" }, "Submitted") : Date.now() < a.ends_at ? h("span", { class: "pill warn" }, "Writing now") : h("span", { class: "pill" }, "Time over")),
        h("td", {}, a.exits ? h("span", { class: "pill " + (a.exits >= 5 ? "bad" : "warn") }, `${a.exits} time${a.exits === 1 ? "" : "s"}`) : h("span", { class: "muted" }, "0"),
          a.screen_off ? h("div", { class: "small muted" }, `screen went dark ${a.screen_off}× (not counted)`) : null),
        h("td", {}, h("button", { class: "link small", type: "button", onclick: () => confirmBox(`Let ${a.name || a.roll} take the test again? Their online answers for this test will be deleted.`, "Allow retake", async () => {
          try { await DEL(`/api/tests/${t.id}/attempts/${a.student_id}`); toast("They can start again"); render(); } catch (x) { toast(x.message); } }) }, "Allow retake")))))))));
    return box;
  }

  // ---- answer key
  async function keyTab(body, t, layout) {
    const idx = O.questionIndex(layout);
    const inputs = {};
    const grid = h("div", { class: "keygrid" });
    let lastSec = -1;
    for (const { qno, si, sec } of idx) {
      if (si !== lastSec) { grid.append(h("h3", { style: "grid-column:1/-1;margin-top:6px" }, `${sec.name}`)); lastSec = si; }
      const i = h("input", { id: `k-${qno}`, value: t.answer_key[qno] || "", class: "mono", maxlength: 12, "aria-label": `Answer for question ${qno}` });
      inputs[qno] = i;
      grid.append(h("label", {}, h("span", {}, qno), i));
    }
    const paste = h("textarea", { id: "key-paste", rows: 4, class: "mono", placeholder: "Or paste lines like:\n1,B\n2,D\n21,12" });
    paste.oninput = () => { const k = O.parseKey(paste.value)["*"] || {}; for (const q in k) if (inputs[q]) inputs[q].value = k[q]; };
    const msg = h("span", { class: "small muted" });
    const pub = h("button", { class: "btn " + (t.published ? "ghost" : "gold"), type: "button", onclick: async () => { await POST(`/api/tests/${t.id}/publish`, { published: !t.published }); render(); } }, t.published ? "Hide results from students" : "Publish results to students");
    body.append(h("div", { class: "card" }, h("h2", {}, "Answer key"),
      h("p", { class: "small" }, `${layout.sections[0].options === "1234" ? "Options 1–4 (A–D also works)" : "Letters A–D"} for choice questions, AC for one-or-more, numbers for numerical (a range like 4.5:4.6 is allowed). * gives everyone full marks, X drops the question. Changing the key re-marks everyone instantly.`),
      grid, paste, h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: async () => {
        const key = {}; for (const q in inputs) if (inputs[q].value.trim()) key[q] = inputs[q].value.trim();
        try { const r = await PUT(`/api/tests/${t.id}/key`, { key }); msg.textContent = `Saved · ${r.count} of ${idx.length} answers`; toast("Answer key saved"); } catch (x) { toast(x.message); }
      } }, "Save answer key"), msg)),
      t.paper_only ? null : h("div", { class: "card" }, h("h2", {}, "Publish"), h("p", { class: "small" }, "Students see their marks, ranks and question-wise review only after you publish. You can keep reading more sheets after publishing; new results appear straight away."), h("div", {}, pub)),
      h("div", { class: "card" }, h("p", { class: "small", style: "margin:0" }, `${t.linked.length} of ${idx.length} questions are picked from the question bank; their answers are filled in above automatically. `,
        h("a", { href: `#/tests/${t.id}/questions` }, "Pick questions"))));
  }


  // ================================================================ analysis dashboard
  const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
  const SERIES_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
  const seriesColor = i => (matchMedia("(prefers-color-scheme: dark)").matches ? SERIES_DARK : SERIES)[i % 8];
  const svgEl = (tag, attrs, text) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  // line chart of percentages across tests, with crosshair tooltip and legend
  function lineChart({ labels, sub, series, height = 300, title }) {
    const W = 860, H = height, L = 44, R = 110, T = 14, B = 44;
    const n = labels.length;
    const x = i => (n === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (n - 1));
    const vals = series.flatMap(s => s.values.filter(v => v != null));
    const lo = Math.max(0, Math.floor((Math.min(...vals, 100) - 5) / 10) * 10), hi = Math.min(100, Math.ceil((Math.max(...vals, 0) + 5) / 10) * 10);
    const y = v => T + ((hi - v) * (H - T - B)) / (hi - lo || 1);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "dash-chart", role: "img", "aria-label": title || "Trend of average percentage across tests" });
    for (let v = lo; v <= hi; v += hi - lo > 40 ? 20 : 10) svg.append(svgEl("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }), svgEl("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end", class: "axis" }, `${v}%`));
    const every = Math.ceil(n / 12);
    labels.forEach((lab, i) => { if (i % every === 0 || i === n - 1) { svg.append(svgEl("text", { x: x(i), y: H - 24, "text-anchor": "middle", class: "axis" }, lab)); if (sub && sub[i]) svg.append(svgEl("text", { x: x(i), y: H - 10, "text-anchor": "middle", class: "axis small" }, sub[i])); } });
    const ends = [];
    series.forEach(s => {
      if (s.hidden) return;
      let d = "", pen = false;
      s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i)},${y(v)} `; pen = true; });
      svg.append(svgEl("path", { d, class: "ln" + (s.dashed ? " dashed" : ""), stroke: s.color }));
      s.values.forEach((v, i) => { if (v != null) svg.append(svgEl("circle", { cx: x(i), cy: y(v), r: 4, fill: s.color, class: "pt" })); });
      const li = s.values.map((v, i) => (v != null ? i : -1)).filter(i => i >= 0).pop();
      if (li != null && li >= 0) ends.push({ s, yv: y(s.values[li]), x: x(li) });
    });
    if (series.filter(s => !s.hidden).length <= 4) { // direct labels at line ends, nudged apart
      ends.sort((a, b) => a.yv - b.yv);
      for (let i = 1; i < ends.length; i++) if (ends[i].yv - ends[i - 1].yv < 14) ends[i].yv = ends[i - 1].yv + 14;
      ends.forEach(e => svg.append(svgEl("text", { x: W - R + 8, y: e.yv + 4, class: "endlab" }, e.s.name.length > 14 ? e.s.name.slice(0, 13) + "…" : e.s.name)));
    }
    const cross = svgEl("line", { y1: T, y2: H - B, class: "cross", visibility: "hidden" });
    const hit = svgEl("rect", { x: L - 10, y: 0, width: W - L - R + 20, height: H, fill: "transparent" });
    svg.append(cross, hit);
    const tip = h("div", { class: "dash-tip", hidden: true });
    const box = h("div", { class: "dash-chartbox" }, svg, tip);
    hit.addEventListener("mousemove", e => {
      const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(n === 1 ? 0 : ((px - L) / (W - L - R)) * (n - 1))));
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      const rows = series.filter(s => !s.hidden && s.values[i] != null).sort((a, b) => b.values[i] - a.values[i]);
      show(tip, h("b", {}, labels[i] + (sub && sub[i] ? ` · ${sub[i]}` : "")), rows.map(s => h("div", { class: "tr" }, h("i", { style: `background:${s.color}` }), h("span", {}, s.name), h("b", {}, `${s.values[i]}%`))));
      tip.hidden = !rows.length;
      const left = (x(i) / W) * r.width;
      tip.style.left = Math.min(r.width - 220, Math.max(0, left + 12)) + "px";
    });
    hit.addEventListener("mouseleave", () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
    return box;
  }

  route(/^\/dashboard$/, async view => {
    let st = {}; try { st = JSON.parse(sessionStorage.getItem("tp-dash") || "{}"); } catch (e) { /* off */ }
    st = Object.assign({ by: state.me.role === "central" ? "zone" : state.me.role === "zone" ? "campus" : "batch", zone_id: "", campus_id: "", level: "", sheet: "", last: "10", published: "" }, st);
    const save = () => { try { sessionStorage.setItem("tp-dash", JSON.stringify(st)); } catch (e) { /* off */ } };
    const body = h("div", { style: "display:grid;gap:16px" });
    async function draw() {
      save();
      const p = new URLSearchParams(Object.entries(st).filter(([, v]) => v));
      const r = await GET("/api/dashboard?" + p);
      const o = r.options;
      const seg = h("div", { class: "seg-row", role: "group", "aria-label": "Compare" }, [["all", "Whole institute"], ...(r.role === "central" ? [["zone", `${LB.Zones}`]] : []), ...(r.role !== "campus" ? [["campus", `${LB.Campuses}`]] : []), ["batch", "Batches"]]
        .map(([v, t]) => h("button", { type: "button", class: "btn small " + (st.by === v ? "" : "ghost"), onclick: () => { st.by = v; draw(); } }, t)));
      const sel = (id, label, first, items, k, after) => h("select", { id, "aria-label": label, onchange: e => { st[k] = e.target.value; if (after) after(); draw(); } },
        h("option", { value: "" }, first), items.map(([v, t]) => h("option", { value: v, selected: String(st[k]) === String(v) }, t)));
      const zs = o.zones.length ? sel("d-zone", `${LB.Zone}`, `All ${LB.zones}`, o.zones.map(z => [z.id, z.name]), "zone_id", () => (st.campus_id = "")) : null;
      const cs = r.role !== "campus" ? sel("d-campus", `${LB.Campus}`, `All ${LB.campuses}`, o.campuses.filter(c => !st.zone_id || c.zone_id === +st.zone_id).map(c => [c.id, c.name]), "campus_id") : null;
      const ls = sel("d-level", "Class", "All classes", o.levels.map(l => [l, /^\d+$/.test(l) ? `Class ${l}` : l]), "level");
      const ps = sel("d-sheet", "Pattern", "All patterns", o.sheets.map(s => [s.id, s.title]), "sheet");
      const lt = h("select", { id: "d-last", "aria-label": "Tests shown", onchange: e => { st.last = e.target.value; draw(); } }, [["10", "Last 10 tests"], ["20", "Last 20 tests"], ["", "All tests"]].map(([v, t]) => h("option", { value: v, selected: st.last === v }, t)));
      const pub = h("label", { class: "pp-opt" }, h("input", { type: "checkbox", checked: st.published === "1", onchange: e => { st.published = e.target.checked ? "1" : ""; draw(); } }), "Published tests only");
      const filters = h("div", { class: "card" }, h("div", { class: "row", style: "align-items:center" }, h("b", { class: "shrink" }, "Compare"), seg),
        h("div", { class: "filters" }, zs, cs, ls, ps, lt, pub));
      if (!r.tests.length) { show(body, filters, h("div", { class: "card" }, h("p", { class: "empty" }, "No marks yet for this selection. Results appear here once sheets are read or online tests are submitted."))); return; }
      const T = r.tests, labels = T.map(t => t.code), sub = T.map(t => (t.test_date ? fmtDate(t.test_date).replace(/ \d{4}$/, "") : ""));
      const lastT = T[T.length - 1], prevT = T[T.length - 2];
      const delta = prevT ? +(lastT.avg_pct - prevT.avg_pct).toFixed(1) : null;
      // groups: change from first to last test each group wrote
      const gl = r.groups.map(g => { const pts = T.map(t => g.points[t.id]).filter(Boolean); const first = pts[0], last = pts[pts.length - 1];
        const prev = pts[pts.length - 2]; return { ...g, change: pts.length > 1 ? +(last.avg_pct - first.avg_pct).toFixed(1) : null, recent: prev ? +(last.avg_pct - prev.avg_pct).toFixed(1) : null, latest: last.avg_pct }; });
      const best = r.by !== "all" && gl.length > 1 ? gl.filter(g => g.change != null).sort((a, b) => b.change - a.change)[0] : null;
      const arrow = v => (v > 0 ? "▲ " : v < 0 ? "▼ " : "");
      const kpis = h("div", { class: "stats" },
        h("div", { class: "stat" }, h("b", {}, T.length), h("span", {}, "Tests in this view")),
        h("div", { class: "stat gold" }, h("b", {}, `${lastT.avg_pct}%`), h("span", {}, `Average in latest test (${lastT.code}, ${lastT.n} students)`)),
        delta != null ? h("div", { class: "stat " + (delta >= 0 ? "ok" : "warn") }, h("b", {}, `${arrow(delta)}${delta > 0 ? "+" : ""}${delta}`), h("span", {}, `Points vs previous test (${prevT.code})`)) : null,
        T.length > 1 ? (() => { const c = +(lastT.avg_pct - T[0].avg_pct).toFixed(1); return h("div", { class: "stat " + (c >= 0 ? "ok" : "warn") }, h("b", {}, `${arrow(c)}${c > 0 ? "+" : ""}${c}`), h("span", {}, `Points since ${T[0].code}`)); })() : null,
        best && best.change > 0 ? h("div", { class: "stat ok" }, h("b", { style: "font-size:20px" }, best.name), h("span", {}, `Most improved: +${best.change} points`)) : null);
      // chart series (8 max, in a fixed order; the rest are in the table)
      const shownG = gl.slice(0, 8);
      const series = r.by === "all" ? [{ name: "All students", color: seriesColor(0), values: T.map(t => t.avg_pct) }]
        : [...shownG.map((g, i) => ({ name: g.name, color: seriesColor(i), values: T.map(t => (g.points[t.id] ? g.points[t.id].avg_pct : null)) })),
          ...(gl.length > 1 ? [{ name: "Overall", color: "var(--fg)", dashed: true, values: T.map(t => t.avg_pct) }] : [])];
      const legend = h("div", { class: "dash-legend" }, series.map(s => h("label", {}, h("input", { type: "checkbox", checked: true, onchange: e => { s.hidden = !e.target.checked; chartBox.replaceChildren(lineChart({ labels, sub, series })); } }),
        h("i", { class: s.dashed ? "dash" : "", style: `background:${s.color}` }), s.name)));
      const chartBox = h("div", {}, lineChart({ labels, sub, series }));
      const what = { all: "the whole institute", zone: `each ${LB.zone}`, campus: `each ${LB.campus}`, batch: "each batch" }[r.by];
      const chartCard = h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, `Average % in each test — ${what}`),
        h("span", { class: "small muted" }, "Marks as % of the test's maximum, so different tests can be compared")), legend, chartBox,
        gl.length > 8 ? h("p", { class: "small muted", style: "margin:0" }, `The chart shows the first 8 of ${gl.length}. All are in the table below.`) : null);
      // table: groups x tests
      const drill = g => { if (r.by === "zone") { st.by = "campus"; st.zone_id = String(g.id); st.campus_id = ""; draw(); } else if (r.by === "campus") { st.by = "batch"; st.campus_id = String(g.id); draw(); } };
      const cell = v => (v ? h("td", { class: "num" }, `${v.avg_pct}%`, h("div", { class: "small muted" }, `${v.n} st.`)) : h("td", { class: "num muted" }, "—"));
      const chg = v => h("td", { class: "num" }, v == null ? "—" : h("span", { class: "pill " + (v >= 0 ? "ok" : "bad") }, `${arrow(v)}${v > 0 ? "+" : ""}${v}`));
      const rowsT = (r.by === "all" ? [{ name: "All students", points: Object.fromEntries(T.map(t => [t.id, { avg_pct: t.avg_pct, n: t.n }])), change: T.length > 1 ? +(lastT.avg_pct - T[0].avg_pct).toFixed(1) : null, recent: delta }] : gl);
      const table = h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Test by test"), r.by === "zone" || r.by === "campus" ? h("span", { class: "small muted" }, `Click a ${r.by} to see its ${r.by === "zone" ? "campuses" : "batches"}`) : null),
        h("div", { class: "tablebox" }, h("table", { class: "dash-table" },
          h("thead", {}, h("tr", {}, h("th", {}, { all: "", zone: `${LB.Zone}`, campus: `${LB.Campus}`, batch: "Batch" }[r.by]), T.map((t, i) => h("th", { class: "num", title: t.name }, t.code, h("div", { class: "small" }, sub[i]))), h("th", { class: "num" }, "Since first"), h("th", { class: "num" }, "Vs previous"))),
          h("tbody", {}, rowsT.map(g => h("tr", { tabindex: r.by === "zone" || r.by === "campus" ? 0 : null, onclick: () => drill(g), onkeydown: e => e.key === "Enter" && drill(g) },
            h("td", {}, h("b", {}, g.name)), T.map(t => cell(g.points[t.id])), chg(g.change), chg(g.recent)))))));
      // subjects
      const subjCard = r.subjects.length > 1 ? h("div", { class: "card" }, h("h2", {}, "Subjects — average % (this selection)"),
        lineChart({ labels, sub, height: 240, title: "Subject averages across tests", series: r.subjects.map((k, i) => ({ name: k.charAt(0) + k.slice(1).toLowerCase(), color: seriesColor(i), values: T.map(t => (t.subjects[k] != null ? t.subjects[k] : null)) })) })) : null;
      // tests list
      const testsCard = h("div", { class: "card" }, h("h2", {}, "Tests"), h("div", { class: "tablebox" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Test", "Date", "Students", "Average", "Top score", "60% or more"].map(x => h("th", {}, x)))),
        h("tbody", {}, [...T].reverse().map(t => h("tr", { tabindex: 0, onclick: () => (location.hash = `#/tests/${t.id}`), onkeydown: e => e.key === "Enter" && (location.hash = `#/tests/${t.id}`) },
          h("td", {}, h("b", {}, t.code), " ", t.name), h("td", {}, fmtDate(t.test_date)), h("td", { class: "num" }, t.n), h("td", { class: "num" }, `${t.avg_pct}% (${t.avg_marks}/${t.max})`), h("td", { class: "num" }, `${t.top_pct}%`), h("td", { class: "num" }, `${t.above60}% of students`)))))));
      const crumbs = [];
      if (st.zone_id) crumbs.push(h("button", { class: "link", type: "button", onclick: () => { st.zone_id = ""; st.campus_id = ""; st.by = r.role === "central" ? "zone" : st.by; draw(); } }, `All ${LB.zones}`), " › ", (o.zones.find(z => z.id === +st.zone_id) || {}).name || "");
      if (st.campus_id) crumbs.push(" › ", (o.campuses.find(c => c.id === +st.campus_id) || {}).name || "");
      show(body, filters, crumbs.length ? h("p", { class: "small", style: "margin:0" }, crumbs) : null, kpis, chartCard, table, subjCard, testsCard);
    }
    show(view, anaTabs("#/dashboard"), h("div", { class: "head" }, h("div", {}, h("h1", {}, "Analysis"), h("p", { class: "sub" }, `How marks are moving from test to test, for the whole institute, each ${LB.zone}, ${LB.campus} or batch.`))), body);
    await draw();
  }, ["central", "zone", "campus"]);

  // ================================================================ printed papers
  // heading used on every printed paper: logo, institute name, a second line, default instructions
  route(/^\/settings\/paper$/, async view => {
    const st = await GET("/api/settings/paper");
    let logo = st.logo || "";
    const inst = h("input", { id: "ps-inst", value: st.institute, maxlength: 120, placeholder: "Institute name, as it should appear on papers" });
    const tag = h("input", { id: "ps-tag", value: st.tagline, maxlength: 160, placeholder: "e.g. Madhapur, Hyderabad · Ph. 98xxxxxx · www.example.com" });
    const ins = h("textarea", { id: "ps-inst-text", rows: 5, placeholder: "Optional extra instructions, one per line. Marking rules for each section are added automatically." }, st.instructions || "");
    const prev = h("img", { alt: "Logo", style: "max-height:70px;max-width:220px" });
    const rm = h("button", { class: "btn ghost small", type: "button", onclick: () => { logo = ""; draw(); } }, "Remove logo");
    const file = h("input", { id: "ps-logo", type: "file", accept: "image/png,image/jpeg,image/webp" });
    const draw = () => { prev.hidden = !logo; rm.hidden = !logo; if (logo) prev.src = logo; };
    file.onchange = () => {
      const f = file.files[0]; if (!f) return;
      const img = new Image(), url = URL.createObjectURL(f);
      img.onload = () => { // shrink to a sharp but small image so papers stay light
        const scale = Math.min(1, 600 / img.width, 240 / img.height), c = document.createElement("canvas");
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        logo = c.toDataURL("image/png"); if (logo.length > 380000) logo = c.toDataURL("image/jpeg", 0.85);
        URL.revokeObjectURL(url); draw();
      };
      img.src = url;
    };
    const err = h("p", { class: "err small" });
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "javascript:history.back()" }, "‹ Back"), h("h1", {}, "Paper heading"),
      h("p", { class: "sub" }, "Shown at the top of every printed question paper, answer key and solutions sheet."))),
      h("form", { class: "card", onsubmit: async e => {
        e.preventDefault(); err.textContent = "";
        try { await PUT("/api/settings/paper", { institute: inst.value.trim(), tagline: tag.value.trim(), instructions: ins.value, logo }); toast("Paper heading saved"); }
        catch (x) { err.textContent = x.message; }
      } }, field("Institute name", inst), field("Second line", tag, `Optional: ${LB.campus}, address, phone or website`),
        h("div", { class: "row", style: "align-items:center" }, field("Logo", file, "PNG or JPG. A logo on a white background prints best."), h("span", { class: "shrink" }, prev), rm),
        field("Extra instructions", ins), err, h("div", {}, h("button", { class: "btn", type: "submit" }, "Save heading"))));
    draw();
  }, ["central"]);

  // ================================================================ paper discussion report: most skipped, most wrong, easy ones missed, with names
  route(/^\/discuss\/(\d+)$/, async (view, id) => {
    await structure();
    const [t, brand] = await Promise.all([GET(`/api/tests/${id}`), GET("/api/brand").catch(() => ({}))]);
    const me = state.me, s = state.s;
    const pref = (() => { try { return JSON.parse(localStorage.getItem("tp-discuss") || "{}"); } catch (e) { return {}; } })();
    const opt = Object.assign({ subject: "", top: "10", showQ: true, names: true, campus: "", batch: "" }, pref);
    const keep = () => { try { localStorage.setItem("tp-discuss", JSON.stringify(opt)); } catch (e) { /* off */ } };
    const testBatches = s.batches.filter(b => t.batch_ids.includes(b.id));
    const campuses = s.campuses.filter(c => testBatches.some(b => b.campus_id === c.id));
    if (me.role === "campus") opt.campus = String(me.campus_id || (campuses[0] || {}).id || "");
    if (opt.campus && !campuses.some(c => String(c.id) === String(opt.campus))) opt.campus = campuses.length === 1 ? String(campuses[0].id) : "";
    const out = h("div", { class: "pp-out dq-out" }), note = h("span", { class: "small muted" });
    const nice = x => (x ? x[0] + x.slice(1).toLowerCase() : "");
    const ans = (q, a) => (!a ? "—" : q.opts === "1234" && /^[A-D]+$/.test(a) ? [...a].map(c => "ABCD".indexOf(c) + 1).join(", ") : (q.qtype === "multi" ? [...a].join(", ") : a));
    const pc = (k, n) => (n ? Math.round((k / n) * 100) : 0);
    let data = null;
    async function load() {
      note.textContent = "Loading…";
      const p = new URLSearchParams(Object.entries({ campus: opt.campus, batch: opt.batch }).filter(([, v]) => v));
      try { data = await GET(`/api/tests/${id}/discussion?${p}`); note.textContent = ""; draw(); } catch (e) { note.textContent = e.message; }
    }
    const people = (label, list, withAns, q) => {
      if (!list.length) return null;
      // when most of the room is on the list, name the few who are not
      if (!withAns && list.length >= 8 && list.length > q.n * 0.7) {
        const on = new Set(list.map(p => String(p.roll))), rest = data.roster.filter(p => !on.has(String(p.roll)));
        return h("div", { class: "dq-names" }, h("b", {}, `${label} (${list.length}): `), rest.length ? h("span", {}, `everyone except ${rest.length}: `, rest.flatMap((p, i) => [h("span", { class: "dq-p" }, `${p.roll} ${p.name}${i < rest.length - 1 ? "," : ""}`), " "])) : h("span", {}, "every student"));
      }
      return h("div", { class: "dq-names" }, h("b", {}, `${label} (${list.length}): `),
      h("span", {}, list.flatMap((p, i) => [h("span", { class: "dq-p" }, `${p.roll} ${p.name}${withAns ? ` (${ans(q, p.answer)})` : ""}${i < list.length - 1 ? "," : ""}`), " "])));
    };
    function block(q, focus) {
      const missed = q.skipped.length + q.wrong.length;
      return h("article", { class: "dq" },
        h("div", { class: "dq-h" }, h("span", { class: "dq-no" }, `Q${q.qno}`),
          h("span", { class: "dq-stat" + (focus === "skip" ? " hot" : "") }, `Skipped ${q.skipped.length} (${pc(q.skipped.length, q.n)}%)`),
          h("span", { class: "dq-stat" + (focus === "wrong" ? " hot" : "") }, `Wrong ${q.wrong.length} (${pc(q.wrong.length, q.n)}%)`),
          h("span", { class: "dq-stat" }, `Right ${q.right} (${pc(q.right, q.n)}%)`),
          h("span", { class: "dq-stat" }, `All ${LB.campuses}: ${q.all_right_pct}% right`),
          h("span", { class: "dq-key" }, `Answer: ${ans(q, q.key)}`)),
        q.question && (q.question.chapter || q.question.level) ? h("div", { class: "dq-tags" }, [q.question.chapter, q.question.topic].filter(Boolean).join(" · "), q.question.level ? h("span", { class: "dq-lv" }, lvLabel(q.question.level)) : null) : null,
        q.common_wrong && q.wrong.length > 1 ? h("div", { class: "dq-common" }, `Most common wrong answer: ${ans(q, q.common_wrong.answer)} (${q.common_wrong.count} student${q.common_wrong.count === 1 ? "" : "s"})`) : null,
        opt.showQ && q.question ? h("div", { class: "dq-body" }, q.question.fmt === "html" ? richNode(q.question.text) : plainNode(q.question.text), q.question.image ? h("img", { src: q.question.image, alt: "" }) : null) : null,
        opt.names ? h("div", { class: "dq-people" }, focus === "wrong" ? [people("Wrong", q.wrong, true, q), people("Skipped", q.skipped, false, q)] : [people("Skipped", q.skipped, false, q), people("Wrong", q.wrong, true, q)], people("Partly right", q.partial, true, q)) : null,
        focus === "easy" && !missed ? null : null);
    }
    function subjectDoc(subj, first) {
      const qs = data.questions.filter(q => q.subject === subj), top = opt.top === "all" ? 999 : Number(opt.top);
      const skipped = qs.filter(q => q.skipped.length).sort((a, b) => b.skipped.length - a.skipped.length || b.wrong.length - a.wrong.length || a.qno - b.qno).slice(0, top);
      const wrong = qs.filter(q => q.wrong.length).sort((a, b) => b.wrong.length - a.wrong.length || b.skipped.length - a.skipped.length || a.qno - b.qno).slice(0, top);
      const easy = qs.filter(q => ((q.question && q.question.level && QLEVELS.indexOf(lvOf(q.question.level)) <= 1) || q.all_right_pct >= 60) && q.skipped.length + q.wrong.length)
        .sort((a, b) => b.skipped.length + b.wrong.length - (a.skipped.length + a.wrong.length) || a.qno - b.qno).slice(0, top);
      const avgRight = qs.length ? Math.round(qs.reduce((x, q) => x + pc(q.right, q.n), 0) / qs.length) : 0;
      const part = (title, hint, list, focus) => h("section", { class: "dq-part" }, h("h3", {}, title, h("span", {}, ` · ${hint}`)),
        list.length ? list.map(q => block(q, focus)) : h("p", { class: "muted" }, "None."));
      return h("section", { class: "pp-page dq-page" + (first ? "" : " pp-break") },
        h("header", { class: "pp-head" }, brand.logo ? h("img", { class: "pp-logo", src: brand.logo, alt: "" }) : null,
          h("div", { class: "pp-inst-name" }, h("div", { class: "pp-org" }, brand.institute || "Paper discussion"), brand.tagline ? h("div", { class: "pp-tag" }, brand.tagline) : null),
          h("div", { class: "pp-test" }, h("b", {}, data.test.name), h("div", {}, `${data.test.code}${data.test.test_date ? " · " + fmtDate(data.test.test_date) : ""}`), h("div", { class: "pp-doc" }, `Paper discussion · ${nice(subj)}`))),
        h("div", { class: "dq-sum" }, h("span", {}, h("b", {}, data.campus || `All ${LB.campuses}`), data.batch ? ` · ${data.batch}` : ""),
          h("span", {}, `Students: ${data.appeared}`), h("span", {}, `${qs.length} questions`), h("span", {}, `Average right per question: ${avgRight}%`)),
        part("1. Most skipped", "discuss first: many students did not even try these", skipped, "skip"),
        part("2. Most wrong", "students tried but got these wrong", wrong, "wrong"),
        part("3. Easy questions missed", "level 1 or 2, or 60% or more of all students got them right", easy, "easy"));
    }
    function draw() {
      if (!data) return;
      if (!data.appeared) { show(out, h("p", { class: "empty" }, "No results for this choice yet. Upload scans first.")); return; }
      const subs = opt.subject ? data.subjects.filter(x => x === opt.subject) : data.subjects;
      show(out, ...subs.map((x, i) => subjectDoc(x, i === 0)));
    }
    const cSel = h("select", { id: "dq-campus", "aria-label": `${LB.Campus}`, disabled: me.role === "campus" },
      me.role === "campus" ? null : h("option", { value: "" }, `All ${LB.campuses}`), campuses.map(c => h("option", { value: c.id, selected: String(c.id) === String(opt.campus) }, c.name)));
    const bSel = h("select", { id: "dq-batch", "aria-label": "Batch" });
    const fillB = () => { const list = testBatches.filter(b => !cSel.value || String(b.campus_id) === cSel.value);
      bSel.replaceChildren(h("option", { value: "" }, "All batches"), ...list.map(b => h("option", { value: b.id, selected: String(b.id) === String(opt.batch) }, b.name + (cSel.value ? "" : ` · ${campusName(b.campus_id)}`))));
      if (!list.some(b => String(b.id) === String(opt.batch))) { opt.batch = ""; bSel.value = ""; } };
    fillB();
    cSel.onchange = () => { opt.campus = cSel.value; opt.batch = ""; fillB(); keep(); load(); };
    bSel.onchange = () => { opt.batch = bSel.value; keep(); load(); };
    const subj = h("select", { id: "dq-subject", "aria-label": "Subject", onchange: e => { opt.subject = e.target.value; keep(); draw(); } },
      h("option", { value: "" }, "All subjects"), [...new Set(O.getLayout(t.sheet).sections.map(x => x.subject))].map(x => h("option", { value: x, selected: opt.subject === x }, nice(x))));
    const topSel = h("select", { id: "dq-top", "aria-label": "How many per list", onchange: e => { opt.top = e.target.value; keep(); draw(); } },
      [["5", "Top 5 per list"], ["10", "Top 10 per list"], ["15", "Top 15 per list"], ["all", "Every question"]].map(([v, l]) => h("option", { value: v, selected: opt.top === v }, l)));
    const chk = (k, label) => h("label", { class: "pp-opt" }, h("input", { type: "checkbox", checked: !!opt[k], onchange: e => { opt[k] = e.target.checked; keep(); draw(); } }), label);
    document.body.classList.add("print-mode");
    const leave = () => { document.body.classList.remove("print-mode"); window.removeEventListener("hashchange", leave); };
    window.addEventListener("hashchange", leave);
    show(view, h("div", { class: "pp-toolbar no-print" }, h("a", { href: `#/tests/${id}` }, "‹ Back to test"),
        h("h1", { style: "margin:0;font-size:22px" }, "Paper discussion report"),
        h("div", { class: "pp-tools" }, h("label", { class: "pp-opt" }, `${LB.Campus}`, cSel), h("label", { class: "pp-opt" }, "Batch", bSel), h("label", { class: "pp-opt" }, "Subject", subj),
          h("label", { class: "pp-opt" }, "Show", topSel), chk("showQ", "Show questions"), chk("names", "Show student names"),
          h("button", { class: "btn gold", type: "button", onclick: () => window.print() }, "Print / Save as PDF")),
        h("p", { class: "small muted", style: "margin:0" }, "Each subject prints on its own pages. Use it for paper discussion right after the exam.", " ", note)),
      h("style", {}, `@page { size: A4; margin: 11mm 10mm 13mm; @top-center { content: ""; } @bottom-center { content: "${t.code.replace(/"/g, "")} · Paper discussion · Page " counter(page) " of " counter(pages); font: 8pt Arial, sans-serif; color: #444; } }`),
      out);
    await load();
  }, ["central", "zone", "campus"]);

  // the printed paper: a test, one sheet of material (DPP, revision DPP, PYQ booklet) or several sheets printed together
  const qRange = (a, b) => a === b ? `Q${a}` : `Q${a}–Q${b}`;
function drawPrint(view, papers, S, back) {
    const pref = (() => { try { return JSON.parse(localStorage.getItem("tp-print") || "{}"); } catch (e) { return {}; } })();
    const opt = Object.assign({ cols: "2", size: "10.5", paper: true, key: false, sol: false, tags: false }, pref);
    const keep = () => { try { localStorage.setItem("tp-print", JSON.stringify(opt)); } catch (e) { /* off */ } };
    const TYPE = { single: "Single correct", multi: "One or more correct", integer: "Integer answer", decimal: "Numerical answer" };
    // put the four options of a question side by side when they are short
    function tidyOptions(box) {
      const ps = [...box.children];
      for (let i = 0; i + 3 < ps.length; i++) {
        const four = ps.slice(i, i + 4);
        if (!four.every((p, k) => p.tagName === "P" && p.textContent.trim().startsWith(`(${"ABCD"[k]})`))) continue;
        const short = four.every(p => p.textContent.trim().length <= 34 && !p.querySelector("img,.katex-display"));
        const tiny = four.every(p => p.textContent.trim().length <= 16 && !p.querySelector("img,.katex-display"));
        const grid = h("div", { class: "pp-opts " + (tiny ? "c4" : short ? "c2" : "c1") });
        four[0].before(grid); grid.append(...four);
        break;
      }
    }
    // everything one paper needs: its pages and its Word file
    function one(P) {
      const T = P.test, mat = !!P.kind, pyq = P.kind === "pyq";
      const byNo = Object.fromEntries(P.questions.map(q => [q.qno, q]));
      const total = P.sections.reduce((n, s) => n + s.count, 0);
      const maxMarks = mat ? 0 : P.sections.reduce((n, s) => n + s.count * s.marks.correct, 0);
      const missing = total - P.questions.filter(q => !q.missing).length;
      const hours = !T.duration ? "" : T.duration % 60 ? `${T.duration} minutes` : `${T.duration / 60} hour${T.duration === 60 ? "" : "s"}`;
      const qtOf = (s, n) => (byNo[n] && byNo[n].qtype) || s.qtype;
      const ans = (s, a, n) => { const qt = qtOf(s, n); return a == null || a === "" ? "—" : s.options === "1234" && /^[A-D]+$/.test(a) ? [...a].map(c => "ABCD".indexOf(c) + 1).join(", ") : qt === "multi" ? [...a].join(", ") : String(a).replace(":", " to "); };
      const markLine = s => mat ? (TYPE[s.qtype] || "") : `${TYPE[s.qtype] || "Numerical answer"} · +${s.marks.correct} correct${s.marks.wrong ? `, −${Math.abs(s.marks.wrong)} wrong` : ", no negative marks"}${s.attempt ? ` · answer any ${s.attempt} of ${s.count}` : ""}`;
      const sub = T.date_label || (T.test_date ? fmtDate(T.test_date) : "");
      const head = title => h("header", { class: "pp-head" },
        S.logo ? h("img", { class: "pp-logo", src: S.logo, alt: "" }) : null,
        h("div", { class: "pp-inst-name" }, h("div", { class: "pp-org" }, S.institute || "Your institute name"), S.tagline ? h("div", { class: "pp-tag" }, S.tagline) : null),
        h("div", { class: "pp-test" }, h("b", {}, T.name), h("div", {}, `${T.code}${sub ? " · " + sub : ""}`), title ? h("div", { class: "pp-doc" }, title) : null));
      const idx = []; let q0 = 1; P.sections.forEach(s => { idx.push([s, q0, q0 + s.count - 1]); q0 += s.count; });
      const tagOf = qq => (opt.tags || pyq || P.kind === "module") && qq.source ? h("span", { class: "pp-src" }, `[${qq.source}]`) : null;
      // coaching material: the chapter's theory first (read when printed, so theory uploaded later is included), then the exercises from a new page
      const theory = P.kind === "module" && String(P.theory || "").trim() ? P.theory : "";
      const secHead = s => mat && idx.length === 1 && P.kind !== "module" ? false : true;
      function paperDoc() {
        const extra = mat ? [] : (S.instructions || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        const doc = h("section", { class: "pp-page pp-break" }, head(""),
          h("div", { class: "pp-meta" }, hours ? h("span", {}, h("b", {}, "Time: "), hours) : null, mat ? null : h("span", {}, h("b", {}, "Maximum marks: "), maxMarks), h("span", {}, h("b", {}, "Questions: "), total)),
          h("div", { class: "pp-cand" }, h("span", {}, "Name: ", h("i", {})), h("span", {}, mat ? "Batch: " : "Roll No.: ", h("i", { class: "short" }))),
          mat ? (P.topics ? h("div", { class: "pp-topics" }, h("b", {}, "Topics: "), P.topics) : null)
            : h("div", { class: "pp-instr" }, h("b", {}, "Instructions"), h("ol", {},
              ...idx.map(([s, a, b]) => h("li", {}, `${qRange(a, b)} (${s.name}): ${markLine(s)}.`)),
              ...extra.map(x => h("li", {}, x)))));
        // each section is its own two-column block under its heading (a heading spanning the columns makes Chrome leave whole pages empty)
        const blocks = [];
        if (theory) blocks.push(h("h3", { class: "pp-sec" }, "Theory"), h("div", { class: "pp-cols" }, h("div", { class: "pp-body pp-theory" }, richNode(thHtml(theory)))));
        idx.forEach(([s, a, b], k) => {
          const ml = markLine(s);
          if (secHead(s)) blocks.push(h("h3", { class: "pp-sec" + (theory && !k ? " pp-newpage" : "") }, `${s.name}`, h("span", {}, ` · ${qRange(a, b)}${ml && !s.name.includes(ml) ? " · " + ml : ""}`)));
          const cols = h("div", { class: "pp-cols" }); blocks.push(cols);
          for (let n = a; n <= b; n++) {
            const qq = byNo[n];
            if (!qq || qq.missing) { cols.append(h("div", { class: "pp-q missing" }, h("b", { class: "pp-no" }, `${n}.`), mat ? " This question was removed from the bank." : " Question not picked yet.")); continue; }
            const body = qq.fmt === "html" ? richNode(stemOnly(qq)) : plainNode(stemOnly(qq) || "");
            if (qq.fmt === "html") tidyOptions(body);
            cols.append(h("div", { class: "pp-q" }, h("b", { class: "pp-no" }, `${n}.`), h("div", { class: "pp-body" },
              tagOf(qq), body,
              qq.image ? h("img", { src: qq.image, alt: "", class: "pp-img" }) : null,
              (qq.qtype === "single" || qq.qtype === "multi") && (qq.options || []).some(Boolean) ? h("div", { class: "pp-opts c2" }, qq.options.map((o, k) => h("p", {}, `(${s.options === "1234" ? k + 1 : "ABCD"[k]}) ${o}`))) : null)));
          }
        });
        doc.append(...blocks, h("p", { class: "pp-end" }, mat ? "— End —" : "— End of question paper —"));
        return doc;
      }
      function keyDoc() {
        const cells = []; let q = 1;
        P.sections.forEach(s => { for (let i = 0; i < s.count; i++, q++) cells.push(h("div", { class: "pp-kc" }, h("b", {}, q), h("span", {}, String(ans(s, T.answer_key[q], q)).replace(" to ", "–\u200b")))); });
        return h("section", { class: "pp-page pp-break" }, head("Answer key"), h("div", { class: "pp-key" }, cells));
      }
      function solDoc() {
        const blocks = []; let q = 1;
        P.sections.forEach(s => {
          if (secHead(s)) blocks.push(h("h3", { class: "pp-sec" }, s.name));
          const cols = h("div", { class: "pp-cols" }); blocks.push(cols);
          for (let i = 0; i < s.count; i++, q++) {
            const qq = byNo[q];
            cols.append(h("div", { class: "pp-q" }, h("b", { class: "pp-no" }, `${q}.`), h("div", { class: "pp-body" }, h("div", { class: "pp-ans" }, `Answer: ${ans(s, T.answer_key[q], q)}`),
              qq && qq.solution ? (qq.fmt === "html" ? richNode(qq.solution) : plainNode(qq.solution)) : h("p", { class: "muted" }, "No solution in the bank."))));
          }
        });
        return h("section", { class: "pp-page pp-break" }, head("Solutions"), ...blocks);
      }
      // the same paper as an editable Word file: what is ticked above (paper, answer key, solutions)
      async function word(btn) {
        if (!opt.paper && !opt.key && !opt.sol) { toast("Tick what to include first"); return; }
        const label = btn.textContent; btn.disabled = true; btn.textContent = "Making Word file…";
        try {
          const W = await wordTools();
          const top = () => { W.heading(S.institute || "Question paper", 30, true); if (S.tagline) W.line(S.tagline, { color: "555555" }, '<w:jc w:val="center"/>');
            W.line(`${T.name}  ·  ${T.code}${sub ? "  ·  " + sub : ""}`, { b: true }, '<w:jc w:val="center"/>'); };
          let started = false;
          if (opt.paper) {
            top(); started = true;
            W.line([hours ? `Time: ${hours}` : "", mat ? "" : `Maximum marks: ${maxMarks}`, `Questions: ${total}`].filter(Boolean).join("     "), {}, '<w:jc w:val="center"/>');
            W.line(`Name: ______________________________     ${mat ? "Batch" : "Roll No."}: ______________`, {}, '<w:spacing w:before="160" w:after="160"/>');
            if (mat) { if (P.topics) W.line(`Topics: ${P.topics}`, { sz: 20 }); }
            else {
              W.line("Instructions", { b: true });
              idx.forEach(([s, a, b], i) => W.line(`${i + 1}. ${qRange(a, b)} (${s.name}): ${markLine(s)}.`, { sz: 20 }));
              (S.instructions || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean).forEach((x, i) => W.line(`${idx.length + i + 1}. ${x}`, { sz: 20 }));
            }
            W.rule();
            if (theory) {
              btn.textContent = "Writing theory…";
              W.line("Theory", { b: true, sz: 24 }, '<w:shd w:val="clear" w:color="auto" w:fill="EEF1F6"/><w:spacing w:before="200" w:after="120"/>');
              await W.content(thHtml(theory).replace(/<p class="th-h\d">([\s\S]*?)<\/p>/g, "<p><b>$1</b></p>"), "html");
              W.pageBreak();
            }
            for (const [s, a, b] of idx) {
              const ml = markLine(s);
              if (secHead(s)) W.line(`${s.name}  ·  ${qRange(a, b)}${ml && !s.name.includes(ml) ? "  ·  " + ml : ""}`, { b: true, sz: 24 }, '<w:shd w:val="clear" w:color="auto" w:fill="EEF1F6"/><w:spacing w:before="200" w:after="120"/>');
              for (let n = a; n <= b; n++) {
                btn.textContent = `Writing question ${n} of ${total}…`;
                const qq = byNo[n];
                if (!qq || qq.missing) { W.line(`${n}. Question not available.`, { i: true, color: "999999" }); continue; }
                if ((opt.tags || pyq || P.kind === "module") && qq.source) W.line(`[${qq.source}]`, { i: true, sz: 18, color: "444444" });
                await writeQuestion(W, qq, String(n), { letters: s.options === "1234" ? "1234" : "ABCD" });
              }
            }
            W.line(mat ? "— End —" : "— End of question paper —", { i: true, color: "666666" }, '<w:jc w:val="center"/>');
          }
          if (opt.key) {
            if (started) W.pageBreak(); top(); started = true; W.heading("Answer key", 28, true);
            const cells = []; let q = 1;
            P.sections.forEach(s => { for (let i = 0; i < s.count; i++, q++) cells.push({ t: String(q), b: true }, ans(s, T.answer_key[q], q)); });
            const rows = []; for (let i = 0; i < cells.length; i += 10) rows.push(cells.slice(i, i + 10));
            W.table(rows);
          }
          if (opt.sol) {
            if (started) W.pageBreak(); top(); W.heading("Solutions", 28, true);
            let q = 1;
            for (const s of P.sections) {
              if (secHead(s)) W.line(s.name, { b: true, sz: 24 }, '<w:spacing w:before="200"/>');
              for (let i = 0; i < s.count; i++, q++) {
                btn.textContent = `Writing solution ${q} of ${total}…`;
                const qq = byNo[q];
                W.runs(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${q}.  Answer: ${String(ans(s, T.answer_key[q], q)).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:r>`);
                if (qq && qq.solution) await W.content(qq.solution, qq.fmt); else W.line("No solution in the bank.", { i: true, color: "999999" });
                W.gap();
              }
            }
          }
          btn.textContent = "Saving…";
          download(`${fileSafe(T.code + " " + T.name)}.docx`, await W.save(`${T.code}`));
          toast("Word file downloaded");
        } catch (x) { toast(x.message || "The Word file could not be made."); }
        btn.disabled = false; btn.textContent = label;
      }
      return { P, T, missing, word, docs: () => [opt.paper ? paperDoc() : null, opt.key ? keyDoc() : null, opt.sol ? solDoc() : null].filter(Boolean) };
    }
    const all = papers.map(one);
    const single = all.length === 1 ? all[0] : null;
    const missing = all.reduce((n, x) => n + x.missing, 0);
    const out = h("div", { class: "pp-out" });
    const pageStyle = h("style", {});
    const foot = single ? single.T.code.replace(/["\\]/g, "") + "  ·  Page \" counter(page) \" of \" counter(pages) \"" : "Page \" counter(page) \"";
    function draw() {
      out.className = `pp-out cols${opt.cols}`; out.style.fontSize = opt.size + "pt";
      const docs = all.flatMap(x => x.docs());
      if (docs[0]) docs[0].classList.remove("pp-break");
      out.replaceChildren(...(docs.length ? docs : [h("p", { class: "empty" }, "Tick what to print above.")]));
      const n = ++draw.n;
      renderMath(out).then(() => { if (n === draw.n) fitWide(out); });
      out.querySelectorAll("img").forEach(im => { if (!im.complete) im.addEventListener("load", () => { if (n === draw.n) fitWide(out); }, { once: true }); });
      pageStyle.textContent = `@page { size: A4; margin: 11mm 10mm 13mm; @top-center { content: ""; } @bottom-center { content: "${foot}"; font: 8pt Arial, sans-serif; color: #444; } }`;
    }
    draw.n = 0;
    // Wide tables, structures and long maths would run into the next column: shrink each to its own column's width,
    // measured at the printed page's size. Options side by side that would get too small go one to a row first.
    async function fitWide(root) {
      try { await document.fonts.ready; } catch (e) { /* measure with what is loaded */ }
      const MIN = 0.66;
      const natural = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().width; };
      const WIDE = ".pp-body .katex-display, .pp-body table:not(.mcol), .pp-body .katex:not(.katex-display .katex)";
      const roomOf = el => el.classList.contains("katex-display") || el.parentElement.closest(".pp-opts") === el.parentElement ? el.clientWidth
        : (el.parentElement.closest("p, li, td, div") || el.parentElement).clientWidth;
      const targets = () => [...root.querySelectorAll(WIDE + ", .pp-opts > *")];
      // shrinking is done with the font size (maths and tables are sized in em), which page breaks handle well
      const isInline = el => el.classList.contains("katex") && !el.parentElement.closest(".katex-display");
      const setScale = (el, z) => { el.style.fontSize = z == null ? "" : `${(isInline(el) ? 1.05 : 1) * z}em`; el.dataset.fit = z == null ? "" : z; };
      root.classList.add("pp-measure");
      try {
        targets().forEach(el => { if (el.dataset.fit) setScale(el, null); });
        // options side by side that would get too small go one or two to a row first
        for (const g of root.querySelectorAll(".pp-opts.c2, .pp-opts.c4")) {
          const tight = () => [...g.children].some(c => c.clientWidth > 0 && c.clientWidth / natural(c) < MIN);
          if (g.classList.contains("c4") && tight()) g.className = "pp-opts c2";
          if (tight()) g.className = "pp-opts c1";
        }
        // then shrink what still overflows, innermost first so an option holding a structure is measured after the structure fits
        for (const sel of [WIDE, ".pp-opts > *"]) {
          for (const el of root.querySelectorAll(sel)) {
            let z = 1;
            for (let i = 0; i < 4; i++) {
              const room = roomOf(el), w = natural(el);
              if (!(room > 0 && w > room + 1)) break;
              z = Math.max(0.5, Math.floor(z * room / w * 1000) / 1000 - 0.005); setScale(el, z);
            }
          }
        }
      } finally { root.classList.remove("pp-measure"); }
    }
    const sel = (id, label, vals, k) => h("label", { class: "pp-opt" }, label, h("select", { id, onchange: e => { opt[k] = e.target.value; keep(); draw(); } }, vals.map(([v, t]) => h("option", { value: v, selected: opt[k] === v }, t))));
    const chk = (id, label, k) => h("label", { class: "pp-opt" }, h("input", { id, type: "checkbox", checked: !!opt[k], onchange: e => { opt[k] = e.target.checked; keep(); draw(); } }), label);
    const mat = papers.some(p => p.kind), allPyq = papers.every(p => p.kind === "pyq");
    const bar = h("div", { class: "pp-toolbar no-print" },
      h("a", { href: back[0] }, "‹ " + back[1]),
      h("div", { class: "pp-tools" },
        chk("pp-paper", mat ? "Questions" : "Question paper", "paper"), chk("pp-key", "Answer key", "key"), chk("pp-sol", "Solutions", "sol"),
        sel("pp-cols", "Layout", [["2", "2 columns (saves paper)"], ["1", "1 column"]], "cols"),
        sel("pp-size", "Text size", [["10", "Small"], ["10.5", "Medium"], ["11.5", "Large"]], "size"),
        allPyq ? null : chk("pp-tags", "Show exam & year with questions", "tags"),
        h("button", { class: "btn gold", type: "button", onclick: () => window.print() }, "Print / Save as PDF"),
        single ? h("button", { class: "btn", type: "button", onclick: e => single.word(e.currentTarget) }, "Download Word") : null),
      h("p", { class: "small muted", style: "margin:0" }, missing ? h("span", { class: "err" }, mat ? `${missing} question${missing === 1 ? " was" : "s were"} removed from the bank since this was made. ` : `${missing} question${missing === 1 ? " is" : "s are"} not picked yet. `) : null,
        papers.length > 1 ? `${papers.length} sheets, each on new pages. ` : "",
        papers.some(p => p.kind === "module" && !String(p.theory || "").trim()) ? h("span", {}, "This chapter's theory isn't uploaded yet, so it prints without theory. ",
          state.me.role === "central" ? h("a", { href: `#/material/theory?${new URLSearchParams({ subject: (papers.find(p => p.kind === "module").chapter || {}).subject || "", chapter: (papers.find(p => p.kind === "module").chapter || {}).chapter || "" })}` }, "Upload theory") : null, " ") : null,
        "In the print window choose A4, print on both sides, and turn off “Headers and footers”. ",
        state.me.role === "central" ? h("a", { href: "#/settings/paper" }, S.institute || S.logo ? "Change logo and heading" : "Add your logo and institute name") : null));
    document.body.classList.add("print-mode");
    // the saved PDF is named after the sheet, not the portal
    const oldTitle = document.title;
    document.title = single ? `${single.T.code} ${single.T.name}`.trim() : `${papers.length} sheets`;
    const leave = () => { document.body.classList.remove("print-mode"); document.title = oldTitle; window.removeEventListener("hashchange", leave); };
    window.addEventListener("hashchange", leave);
    show(view, pageStyle, bar, out);
    draw();
  }
  route(/^\/print\/(\d+)$/, async (view, id) => {
    const P = await GET(`/api/tests/${id}/paper`);
    drawPrint(view, [P], P.settings, P.test && P.test.paper_only ? [`#/tests/${id}/questions`, "Back to paper"] : [`#/tests/${id}`, "Back to test"]);
  }, ["central", "zone", "campus"]);

  // ================================================================ material & DPP: print-ready DPPs, revision DPPs and past-year booklets
  // Every sheet is saved, so any campus can print it again. Bank questions are kept by their id (a correction in the bank shows on
  // the next print); generator questions are kept whole with their numbers.
  const MT_KIND = { dpp: "DPP", revision: "Revision DPP", pyq: "PYQ booklet", module: "Coaching material" };
  const MT_TYPES = [["single", "Single correct"], ["multi", "One or more correct"], ["numerical", "Numerical answer"], ["paragraph", "Paragraph (whole passages)"]];
  const MT_MIXES = [["foundation", "Foundation (mostly L1–L3)"], ["main", "JEE Main"], ["mainadv", "JEE Main + Advanced"], ["adv", "JEE Advanced (mostly L4–L5)"]];
  const mtKindPill = k => h("span", { class: "pill " + (k === "pyq" ? "navy" : k === "revision" ? "gold-p" : k === "module" ? "cm" : "ok") }, MT_KIND[k] || k);
  const mtQuery = s => new URLSearchParams(s || "");
  const mtNum = (v, max) => h("input", { type: "number", min: 0, max, step: 1, value: v, inputmode: "numeric", class: "mt-num" });

  // ---- a chapter's theory, kept as simple typed text: "# Heading", "## Smaller heading", "- Bullet", "| a | b |" table rows, **bold**,
  // [[picture:/qimg/…]] pictures, maths in \( \) or $ $; a blank line starts a new paragraph. Shown as HTML (cleaned again by richNode).
  const thEsc = x => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const thInline = x => thEsc(x).replace(/\[\[picture:(\/qimg\/[0-9a-f]+\.(?:webp|jpg|png))(?::(\d+))?\]\]/g, (_, u, w) => `<img src="${u}"${w ? ` style="width:${w}px"` : ""} alt="Figure">`)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  function thHtml(text) {
    const out = []; let para = [], list = [], table = [];
    const fP = () => { if (para.length) out.push(`<p>${para.map(thInline).join("<br>")}</p>`); para = []; };
    const fL = () => { if (list.length) out.push(`<ul>${list.map(x => `<li>${thInline(x)}</li>`).join("")}</ul>`); list = []; };
    const fT = () => { if (table.length) out.push(`<table class="th-table">${table.map(r => `<tr>${r.map(c => `<td>${thInline(c)}</td>`).join("")}</tr>`).join("")}</table>`); table = []; };
    for (const raw of String(text || "").replace(/\r/g, "").split("\n")) {
      const l = raw.trim(); let m;
      if (!l) { fP(); fL(); fT(); continue; }
      if ((m = /^(#{1,3})\s+(.*)$/.exec(l))) { fP(); fL(); fT(); out.push(`<p class="th-h${m[1].length === 1 ? 1 : 2}">${thInline(m[2])}</p>`); continue; }
      if ((m = /^[-•]\s+(.*)$/.exec(l))) { fP(); fT(); list.push(m[1]); continue; }
      if (/^\|.*\|$/.test(l) && l.length > 1) { fP(); fL(); table.push(l.slice(1, -1).split("|").map(c => c.trim())); continue; }
      fL(); fT(); para.push(l);
    }
    fP(); fL(); fT();
    return out.join("");
  }
  // a Word file's theory as that typed text: headings, paragraphs, bullets, tables, pictures (uploaded once, made small) and Word equations
  async function thFromWord(file, say) {
    await need("jszip", "katex", "docx");
    const r = await window.DocxQ.read(await file.arrayBuffer(), { outline: true });
    const TOK = /\[\[img:(\d+)(?::(\d+))?\]\]/g, links = {};
    const all = r.outline.flatMap(b => (b.kind === "table" ? b.rows.flat() : [b.text]));
    const want = [...new Set(all.flatMap(t => [...String(t || "").matchAll(TOK)].map(m => +m[1])))];
    let up = 0, failed = 0;
    for (const i of want) {
      const im = r.images[i]; if (!im || !im.ok) { failed++; continue; }
      say(`Uploading pictures… ${++up} of ${want.length}`);
      try { links[i] = (await POST("/api/images", { data: await shrinkImage(im.blob) })).url; } catch (e) { failed++; }
    }
    const fix = t => String(t || "").replace(TOK, (_, i, px) => (links[+i] ? ` [[picture:${links[+i]}${px ? ":" + px : ""}]] ` : "")).replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
    const parts = [];
    for (const b of r.outline) {
      if (b.kind === "table") {
        const rows = b.rows.map(row => `| ${row.map(c => fix(c).replace(/\n+/g, " ").replace(/\|/g, "/")).join(" | ")} |`).filter(x => x.replace(/[|\s]/g, ""));
        if (rows.length) parts.push({ k: "t", s: rows.join("\n") });
        continue;
      }
      const t = fix(b.text); if (!t) continue;
      if (b.kind === "h1" || b.kind === "h2") parts.push({ k: "h", s: `${b.kind === "h1" ? "#" : "##"} ${t.replace(/\n+/g, " ")}` });
      else if (b.kind === "li") parts.push({ k: "li", s: `- ${t.replace(/\n+/g, " ")}` });
      // a plain paragraph that starts like a typed mark keeps its text as it is
      else parts.push({ k: "p", s: t.replace(/\n{2,}/g, "\n").replace(/^(#{1,3}\s|[-•]\s|\|)/gm, "\u200b$1") });
    }
    let text = "";
    parts.forEach((x, i) => { text += (i ? (x.k === "li" && parts[i - 1].k === "li" ? "\n" : "\n\n") : "") + x.s; });
    return { text, pictures: Object.keys(links).length, failed, oldEquations: r.oldEquations, equations: r.equations };
  }
  // ---- the Year plan's day-by-day subtopics (the same rules as the Year plan page) for picking a day's DPP topics
  function mtDayMap(P, syl) {
    const PRACTICE = "Practice and doubts";
    const hol = new Set(); (P.events || []).filter(e => e.kind === "holiday").forEach(e => { for (let d = e.from; d <= e.to; d = plAdd(d, 1)) hol.add(d); });
    const isOff = d => (P.off_days || []).includes(plDay(d).getDay());
    const topicsOf = c => ((syl[c.s] || []).find(x => x.chapter === c.c) || {}).topics || [];
    function autoDays(c, m) {
      const t = topicsOf(c), n = t.length, out = [];
      if (!m) return out;
      if (!n) { for (let j = 0; j < m; j++) out.push(j ? `${c.c} (continued)` : c.c); return out; }
      if (m >= n) {
        const k = m >= n + 2 ? m - 1 : m;
        for (let j = 0; j < k; j++) { const i = Math.floor(j * n / k); out.push(j && Math.floor((j - 1) * n / k) === i ? `${t[i]} (continued)` : t[i]); }
        if (k < m) out.push(PRACTICE);
      } else for (let j = 0; j < m; j++) out.push(t.slice(Math.floor(j * n / m), Math.floor((j + 1) * n / m)).join(", "));
      return out;
    }
    const m = new Map();
    for (const c of P.chapters || []) {
      const ds = []; for (let d = c.from; d <= c.to; d = plAdd(d, 1)) if (!isOff(d) && !hol.has(d)) ds.push(d);
      const auto = autoDays(c, ds.length), own = c.days;
      ds.forEach((d, j) => {
        const t = own ? (j === ds.length - 1 && own.length > ds.length ? own.slice(j).filter(Boolean).join(", ") : own[j] || PRACTICE) : auto[j];
        if (!m.has(d)) m.set(d, []); m.get(d).push({ c, t, j });
      });
    }
    // the subtopics a day's text names (names can hold commas, so known names are matched whole)
    const named = (c, text) => {
      const parts = []; let rest = String(text || "");
      const names = topicsOf(c).slice().sort((x, y) => y.length - x.length);
      while (rest) {
        const hit = names.find(x => rest === x || rest.startsWith(x + ", ") || rest.startsWith(x + " (continued)"));
        if (hit) { parts.push(hit); rest = rest.slice(hit.length); if (rest.startsWith(" (continued)")) rest = rest.slice(12); }
        else { const k = rest.indexOf(", "); rest = k < 0 ? "" : rest.slice(k); }
        if (rest.startsWith(", ")) rest = rest.slice(2);
      }
      return [...new Set(parts)];
    };
    // one day of one chapter: the subtopics it covers; a practice day covers what the chapter has taught so far
    function dayTopics(row) {
      const own = named(row.c, row.t);
      if (own.length) return { topics: own, practice: false };
      if (topicsOf(row.c).length) {
        const sofar = new Set();
        for (const [d, rows] of m) if (d >= row.c.from && rows) rows.forEach(r => { if (r.c === row.c && r.j < row.j) named(r.c, r.t).forEach(x => sofar.add(x)); });
        return { topics: [...sofar], practice: true };
      }
      return { topics: [], practice: !row.t.startsWith(row.c.c) };
    }
    return { m, dayTopics, topicsOf };
  }
  const mtWeekStart = d => { const x = plDay(d), k = (x.getDay() + 6) % 7; return plAdd(d, -k); };   // Monday

  // ---- the list
  route(/^\/material$/, async view => {
    const D = await GET("/api/materials"), central = D.can_edit;
    const keepF = (() => { try { return JSON.parse(sessionStorage.getItem("mt-filter") || "{}"); } catch (e) { return {}; } })();
    const picked = new Set();
    const opt = (pairs, v) => pairs.map(([k, t]) => h("option", { value: k, selected: k === v }, t));
    const kindSel = h("select", { "aria-label": "Kind" }, opt([["", "All kinds"], ["module", "Coaching material"], ["dpp", "DPPs"], ["revision", "Revision DPPs"], ["pyq", "PYQ booklets"]], keepF.kind || ""));
    const planSel = h("select", { "aria-label": "Batch" }, opt([["", "All batches"], ...D.plans.filter(p => D.rows.some(r => r.plan_key === p.key)).map(p => [p.key, p.code]), ["-", "Not for a batch"]], keepF.plan || ""));
    const subs = [...new Set(D.rows.map(r => r.subject).filter(Boolean))].sort();
    const subjSel = h("select", { "aria-label": "Subject" }, opt([["", "All subjects"], ...subs.map(s => [s, s])], keepF.subj || ""));
    const q = h("input", { type: "search", placeholder: "Search title, code or topic", "aria-label": "Search material", value: keepF.q || "" });
    const box = h("div"), count = h("span", { class: "small muted" });
    const printBtn = h("a", { class: "btn gold", href: "#/material" });
    const list = () => {
      const w = q.value.trim().toLowerCase();
      return D.rows.filter(r => (!kindSel.value || r.kind === kindSel.value) && (!planSel.value || (planSel.value === "-" ? !r.plan_key : r.plan_key === planSel.value))
        && (!subjSel.value || r.subject === subjSel.value) && (!w || `${r.title} ${r.code} ${r.topics}`.toLowerCase().includes(w)));
    };
    function syncPrint() {
      printBtn.textContent = picked.size ? `Print ${picked.size} ticked` : "Tick sheets to print together";
      printBtn.classList.toggle("off", !picked.size);
      printBtn.href = picked.size ? `#/material/print?ids=${[...picked].join(",")}` : "#/material";
      printBtn.onclick = e => { if (!picked.size) { e.preventDefault(); toast("Tick the sheets to print first"); } };
    }
    function draw() {
      try { sessionStorage.setItem("mt-filter", JSON.stringify({ kind: kindSel.value, plan: planSel.value, subj: subjSel.value, q: q.value })); } catch (e) { /* off */ }
      const rows = list();
      count.textContent = `${rows.length} of ${D.rows.length} sheets`;
      const all = h("input", { type: "checkbox", "aria-label": "Tick all shown", checked: rows.length > 0 && rows.every(r => picked.has(r.id)),
        onchange: e => { rows.forEach(r => (e.target.checked ? picked.add(r.id) : picked.delete(r.id))); draw(); } });
      show(box, !D.rows.length ? h("p", { class: "empty" }, central ? "No material yet. Make your first coaching material or DPP above." : "No material yet. The central team makes DPPs and booklets here.")
        : !rows.length ? h("p", { class: "empty" }, "Nothing matches.")
        : h("div", { class: "tablebox" }, h("table", { class: "mt-table" }, h("thead", {}, h("tr", {}, h("th", {}, all), ...["Code", "Title", "Batch", "Date", "Qs", ""].map(t => h("th", {}, t)))),
          h("tbody", {}, rows.map(r => {
            const tick = h("input", { type: "checkbox", "aria-label": `Tick ${r.title}`, checked: picked.has(r.id), onclick: e => e.stopPropagation(),
              onchange: e => { e.target.checked ? picked.add(r.id) : picked.delete(r.id); all.checked = rows.every(x => picked.has(x.id)); syncPrint(); } });
            const open = () => (location.hash = `#/material/${r.id}`);
            return h("tr", { tabindex: 0, onclick: open, onkeydown: e => e.key === "Enter" && open() },
              h("td", { onclick: e => e.stopPropagation() }, tick), h("td", { class: "mono" }, r.code),
              h("td", { class: "wrap" }, h("div", { class: "mt-title" }, h("b", {}, r.title), mtKindPill(r.kind)), r.topics ? h("div", { class: "small muted mt-tops" }, r.topics) : null),
              h("td", {}, r.plan || "—"), h("td", {}, r.for_date ? fmtDate(r.for_date) : "—"), h("td", { class: "num" }, r.count),
              h("td", { onclick: e => e.stopPropagation() }, h("a", { class: "btn ghost small", href: `#/material/${r.id}/print` }, "Print")));
          })))));
      syncPrint();
    }
    [kindSel, planSel, subjSel].forEach(s => (s.onchange = draw)); q.oninput = draw;
    const act = (href, title, note, cls) => h("a", { class: "mt-act" + (cls ? " " + cls : ""), href }, h("b", {}, title), h("span", { class: "small muted" }, note));
    show(view, h("div", { class: "head" }, h("div", {}, h("h1", {}, "Material & DPP"),
        h("p", { class: "sub" }, "Print-ready coaching material, DPPs, revision DPPs and past-year booklets with your institute's name and logo, answer key and solutions."))),
      central ? h("div", { class: "mt-acts" },
        act("#/material/module", "Make coaching material", "A chapter's complete booklet: theory, three exercises by level, JEE Main and Advanced past-year questions, answer key and solutions.", "main"),
        act("#/material/theory", "Chapter theory", "Upload or type the theory of a chapter. Coaching material prints it before the exercises."),
        act("#/material/new?kind=dpp", "New DPP", "Pick chapters or subtopics, how many questions and the level mix."),
        act("#/material/plan", "DPPs from the Year plan", "One DPP for each teaching day of a week, plus a weekly revision DPP."),
        act("#/material/new?kind=revision", "Revision DPP", "Mixed questions from the chapters taught so far."),
        act("#/material/pyq", "PYQ booklet", "A chapter's JEE past-year questions, by year or by subtopic.")) : null,
      h("div", { class: "card" }, h("div", { class: "ec-bar" }, kindSel, planSel, subs.length > 1 ? subjSel : null, q, count, h("span", { style: "flex:1" }), printBtn), box));
    draw();
  }, ["central", "zone", "campus"]);

  // ---- a new DPP or revision DPP: chapters, counts, level mix, where questions come from, batch and date
  route(/^\/material\/new(?:\?(.*))?$/, async (view, qs) => {
    const Q = mtQuery(qs);
    const [pool, list] = await Promise.all([GET("/api/materials/pool"), GET("/api/materials")]);
    const st = { kind: Q.get("kind") === "revision" ? "revision" : "dpp", plan_key: Q.get("key") || "", for_date: Q.get("date") || "", title: "", minutes: "",
      counts: Q.get("kind") === "revision" ? { single: 15, multi: 0, numerical: 5, paragraph: 0 } : { single: 10, multi: 0, numerical: 5, paragraph: 0 },
      mix: Q.get("kind") === "revision" ? "mainadv" : "main", source: "mix", gen_share: 30, bank: "", pyq: "" };
    const chosen = new Map(), opened = new Set(), ck = (s, c) => `${s}\u0001${c}`;
    let plan = null;
    // the chapters that have questions, per subject, with counts per subtopic
    const subjOrder = Object.keys(pool.syllabus);
    function groups() {
      const by = new Map();
      const add = (r, k) => {
        const s = subjOrder.find(x => x.toLowerCase() === String(r.subject).toLowerCase()) || r.subject;
        if (!by.has(s)) by.set(s, new Map());
        const ch = by.get(s);
        const c = ch.get(r.chapter) || { chapter: r.chapter, b: 0, g: 0, p: 0, topics: new Map() }; ch.set(r.chapter, c);
        c[k] += r.n;
        if (r.topic) { const t = c.topics.get(r.topic) || { topic: r.topic, b: 0, g: 0, p: 0 }; t[k] += r.n; c.topics.set(r.topic, t); }
      };
      pool.bank.forEach(r => add(r, r.qstyle === "paragraph" ? "p" : "b"));
      if (st.source !== "bank") pool.gen.forEach(r => add(r, "g"));
      const order = s => { const i = subjOrder.indexOf(s); return i < 0 ? 99 : i; };
      return [...by.entries()].sort((a, b) => order(a[0]) - order(b[0])).map(([s, ch]) => {
        const syl = pool.syllabus[s] || [], pos = c => { const i = syl.findIndex(x => x.chapter === c); return i < 0 ? 999 : i; };
        return { name: s, chapters: [...ch.values()].sort((a, b) => pos(a.chapter) - pos(b.chapter) || a.chapter.localeCompare(b.chapter)) };
      });
    }
    let G = groups();
    const cnt = x => h("span", { class: "mt-cnt small muted" }, `${x.b + x.p} in bank${x.g ? ` · ${x.g} generators` : ""}`);
    const chapCard = h("div", { class: "card" }), setCard = h("div", { class: "card" }), planCard = h("div", { class: "card" }), foot = h("div", { class: "card ap-foot" });
    function scopes() {
      const out = [];
      for (const g of G) for (const c of g.chapters) {
        const v = chosen.get(ck(g.name, c.chapter)); if (!v) continue;
        if (v === "all") out.push({ subject: g.name, chapter: c.chapter, topic: "" }); else v.forEach(t => out.push({ subject: g.name, chapter: c.chapter, topic: t }));
      }
      return out;
    }
    const finds = {};
    function drawChapters() {
      const y = window.scrollY, scrolls = [...chapCard.querySelectorAll(".ap-chaps")].map(x => x.scrollTop);
      const nOn = scopes().length;
      show(chapCard, h("div", { class: "head" }, h("div", {}, h("h2", {}, st.kind === "revision" ? "2. Chapters to revise" : "2. Chapters and subtopics"),
          h("p", { class: "small muted", style: "margin:0" }, "Tick a chapter for all of it, or open it and tick only the subtopics taught.")),
        nOn ? h("button", { class: "btn ghost small", type: "button", onclick: () => { chosen.clear(); drawChapters(); drawFoot(); } }, "Clear all") : null),
        G.length ? G.map(subjectBox) : h("p", { class: "empty" }, "The question bank has no chapters yet."));
      chapCard.querySelectorAll(".ap-chaps").forEach((x, i) => (x.scrollTop = scrolls[i] || 0));
      if (scrolls.length) window.scrollTo(0, y);
    }
    function subjectBox(g) {
      const list = h("div", { class: "ap-chaps" });
      const find = h("input", { type: "search", placeholder: `Find a ${g.name} chapter`, "aria-label": `Find a ${g.name} chapter`, value: finds[g.name] || "" });
      const draw = () => { const f = (finds[g.name] = find.value.trim().toLowerCase());
        show(list, g.chapters.filter(c => !f || c.chapter.toLowerCase().includes(f) || [...c.topics.keys()].some(x => x.toLowerCase().includes(f))).map(c => chapterRow(g, c))); };
      find.oninput = draw; draw();
      const nOn = g.chapters.filter(c => chosen.has(ck(g.name, c.chapter))).length;
      return h("div", { class: "ap-subj" }, h("div", { class: "row", style: "align-items:center" }, h("b", {}, g.name),
        h("span", { class: "pill " + (nOn ? "ok" : "") }, nOn ? `${nOn} chapter${nOn === 1 ? "" : "s"} chosen` : "none chosen"), h("span", { style: "flex:1" }), find), list);
    }
    function chapterRow(g, c) {
      const k = ck(g.name, c.chapter), v = chosen.get(k), tops = [...c.topics.values()];
      const syl = ((pool.syllabus[g.name] || []).find(x => x.chapter === c.chapter) || {}).topics || [];
      tops.sort((a, b) => { const i = syl.indexOf(a.topic), j = syl.indexOf(b.topic); return (i < 0 ? 999 : i) - (j < 0 ? 999 : j) || a.topic.localeCompare(b.topic); });
      const box = h("input", { type: "checkbox", checked: v === "all", "aria-label": c.chapter });
      box.indeterminate = v instanceof Set;
      box.onclick = e => e.stopPropagation();
      box.onchange = () => { if (box.checked) chosen.set(k, "all"); else chosen.delete(k); drawChapters(); drawFoot(); };
      const det = h("details", { class: "ap-chap" + (v ? " on" : ""), open: opened.has(k) || v instanceof Set || undefined, ontoggle: () => (det.open ? opened.add(k) : opened.delete(k)) },
        h("summary", {}, box, h("span", { class: "ap-name" }, c.chapter), v instanceof Set ? h("span", { class: "pill navy" }, `${v.size} of ${tops.length} subtopics`) : null, cnt(c)),
        tops.length ? h("div", { class: "ap-tops" }, tops.map(tp => {
          const tb = h("input", { type: "checkbox", checked: v === "all" || (v instanceof Set && v.has(tp.topic)), onchange: () => {
            let s = chosen.get(k); s = s === "all" ? new Set(tops.map(x => x.topic)) : s instanceof Set ? s : new Set();
            if (tb.checked) s.add(tp.topic); else s.delete(tp.topic);
            if (!s.size) chosen.delete(k); else if (s.size === tops.length) chosen.set(k, "all"); else chosen.set(k, s);
            drawChapters(); drawFoot(); } });
          return h("label", { class: "ap-top" }, tb, h("span", { class: "ap-name" }, tp.topic), cnt(tp));
        })) : h("p", { class: "small muted", style: "margin:4px 0 0 28px" }, "No subtopics recorded for this chapter."));
      return det;
    }
    // tick what the Year plan has: a day's subtopics (DPP) or every chapter started up to a date (revision)
    function tickFromPlan() {
      if (!plan || !plan.plan) return toast("This batch has no Year plan yet");
      const day = st.for_date || attDay(new Date());
      chosen.clear();
      if (st.kind === "revision") {
        for (const c of plan.plan.chapters) if (c.from <= day) chosen.set(ck(c.s, c.c), "all");
      } else {
        const DM = mtDayMap(plan.plan, plan.syllabus), rows = DM.m.get(day) || [];
        if (!rows.length) { drawChapters(); drawFoot(); return toast(`Nothing is planned on ${plLong(day)}`); }
        for (const r of rows) { const x = DM.dayTopics(r); chosen.set(ck(r.c.s, r.c.c), x.topics.length ? new Set(x.topics) : "all"); }
      }
      // names in the plan match the bank's list; a chapter with no questions can't be shown, so it is left out
      for (const k of [...chosen.keys()]) { const [s, c] = k.split("\u0001"); if (!G.some(g => g.name === s && g.chapters.some(x => x.chapter === c))) chosen.delete(k); }
      for (const [k, v] of chosen) if (v instanceof Set) { const [s, c] = k.split("\u0001"); const ch = G.find(g => g.name === s).chapters.find(x => x.chapter === c);
        const have = new Set([...v].filter(t => ch.topics.has(t))); if (!have.size) chosen.set(k, "all"); else chosen.set(k, have); }
      drawChapters(); drawFoot();
      toast(chosen.size ? "Ticked from the Year plan. Check, then make it." : "The plan's chapters have no questions in the bank yet");
    }
    function drawPlan() {
      const plans = list.plans.filter(p => p.has_plan);
      const sel = h("select", { "aria-label": "Batch", onchange: async e => { st.plan_key = e.target.value; await loadPlan(); drawPlan(); } },
        h("option", { value: "" }, "Not for one batch"), plans.map(p => h("option", { value: p.key, selected: p.key === st.plan_key }, `${p.code}${p.name ? " · " + p.name : ""}`)));
      const date = h("input", { type: "date", value: st.for_date, "aria-label": "Date", onchange: e => { st.for_date = e.target.value; drawPlan(); } });
      show(planCard, h("h2", {}, "1. Batch and date"),
        h("div", { class: "row" }, field("Batch (optional)", sel, st.plan_key ? "Its students get this DPP on their planner from its date. Questions they already had in other DPPs are left out" : "Choose a batch to send the DPP to its students' planner"), field(st.kind === "revision" ? "Revision up to" : "Date", date)),
        st.plan_key && plan && plan.plan ? h("div", { class: "row", style: "align-items:center" },
          h("button", { class: "btn small", type: "button", onclick: tickFromPlan }, st.kind === "revision" ? "Tick chapters taught up to this date" : "Tick this day's subtopics from the Year plan"),
          h("span", { class: "small muted" }, st.for_date ? plLong(st.for_date) : "today")) : st.plan_key ? h("p", { class: "small muted", style: "margin:0" }, "This batch has no Year plan yet.") : null);
    }
    async function loadPlan() { plan = null; if (st.plan_key) { try { plan = await GET(`/api/plans/${st.plan_key}`); } catch (e) { toast(e.message); } } }
    function drawSettings() {
      const seg = (items, val, set) => h("div", { class: "seg", role: "group" }, items.map(([k, l]) => h("button", { type: "button", class: val === k ? "on" : "", "aria-pressed": String(val === k), onclick: () => set(k) }, l)));
      const nums = MT_TYPES.map(([k, l]) => { const n = mtNum(st.counts[k], 60); n.oninput = () => { st.counts[k] = Math.max(0, Math.min(60, Math.round(Number(n.value) || 0))); drawFoot(); }; return h("label", { class: "mt-type" }, h("span", {}, l), n); });
      const mix = h("select", { "aria-label": "Level mix", onchange: e => { st.mix = e.target.value; drawMix(); } }, MT_MIXES.map(([k, l]) => h("option", { value: k, selected: k === st.mix }, l)));
      const mixLine = h("div", { class: "mt-mix" });
      const drawMix = () => show(mixLine, (pool.mixes[st.mix] || []).map((p, i) => p ? h("span", { class: "pill lv" + (i + 1) }, `L${i + 1} ${p}%`) : null));
      drawMix();
      const share = h("select", { "aria-label": "Generator share", onchange: e => (st.gen_share = Number(e.target.value)) }, [10, 20, 30, 40, 50, 60, 70].map(v => h("option", { value: v, selected: v === st.gen_share }, `${v}% from generators`)));
      const bankSel = h("select", { "aria-label": "Question bank", onchange: e => (st.bank = e.target.value) },
        [["", "All banks"], ["main", "JEE Main + Adv"], ["eapcet", "EAPCET"], ["neet", "NEET"], ["portal", "Portal bank"]].map(([v, l]) => h("option", { value: v, selected: v === st.bank }, l)));
      const pyqSel = h("select", { "aria-label": "Past-year questions", onchange: e => (st.pyq = e.target.value) },
        [["", "Past-year and practice"], ["1", "Past-year only"], ["0", "Practice only"]].map(([v, l]) => h("option", { value: v, selected: v === st.pyq }, l)));
      show(setCard, h("h2", {}, "3. Questions"),
        h("div", { class: "mt-types" }, nums),
        h("div", { class: "row", style: "align-items:center" }, field("Level mix", mix), mixLine),
        h("div", { class: "row", style: "align-items:center" }, seg([["mix", "Bank + generators"], ["bank", "Bank only"], ["gen", "Generators first"]], st.source, k => { st.source = k; G = groups(); drawSettings(); drawChapters(); }),
          st.source === "mix" ? share : null),
        h("div", { class: "row" }, bankSel, pyqSel),
        h("p", { class: "small muted", style: "margin:0" }, "Generator questions get fresh numbers. Paragraph questions come with their whole passage. Where the chosen chapters run short, a nearby level is used and you're told."));
    }
    const title = h("input", { placeholder: "Leave empty for “Physics DPP 4”", maxlength: 150, "aria-label": "Title" });
    const mins = h("input", { type: "number", min: 0, max: 600, placeholder: "about 3 per question", "aria-label": "Time in minutes", class: "mt-num" });
    const goErr = h("span", { class: "err small" }), goBtn = h("button", { class: "btn gold", type: "button" });
    function drawFoot() {
      const n = MT_TYPES.reduce((a, [k]) => a + st.counts[k], 0), sc = scopes();
      goBtn.textContent = `Make ${MT_KIND[st.kind]} (${n} questions)`;
      goBtn.disabled = !sc.length || !n;
      goErr.textContent = !sc.length ? "Tick at least one chapter." : !n ? "Ask for at least one question." : n > 120 ? "At most 120 questions in one sheet." : "";
    }
    goBtn.onclick = async () => {
      goBtn.disabled = true; goBtn.textContent = "Picking questions…";
      try {
        const r = await POST("/api/materials", { kind: st.kind, plan_key: st.plan_key, for_date: st.for_date, title: title.value.trim(), minutes: mins.value,
          opts: { scopes: scopes(), counts: st.counts, mix: st.mix, source: st.source, gen_share: st.gen_share, bank: st.bank, pyq: st.pyq } });
        if (r.notes && r.notes.length) sessionStorage.setItem("mt-notes-" + r.id, JSON.stringify(r.notes));
        toast(`${r.code} made with ${r.count} questions`);
        location.hash = `#/material/${r.id}`;
      } catch (e) { goErr.textContent = e.message; toast(e.message); drawFoot(); }
    };
    await loadPlan();
    drawPlan(); drawSettings(); drawChapters(); drawFoot();
    show(foot, h("div", { class: "row", style: "align-items:flex-end" }, field("Title", title), field("Time (minutes)", mins), h("span", { style: "flex:1" }), h("div", { class: "mt-go" }, goErr, goBtn)));
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/material", class: "small" }, "‹ Material & DPP"), h("h1", {}, st.kind === "revision" ? "New revision DPP" : "New DPP"),
        h("p", { class: "sub" }, st.kind === "revision" ? "Mixed questions from the chapters taught so far, harder on average than a daily DPP." : "A practice sheet on what was taught. You can swap any question afterwards."))),
      h("div", { style: "display:grid;gap:16px" }, planCard, chapCard, setCard, foot));
  }, ["central"]);

  // ---- one sheet: its questions, Swap, rename and delete
  route(/^\/material\/(\d+)$/, async (view, id) => {
    let M = await GET(`/api/materials/${id}`);
    const notes = (() => { try { return JSON.parse(sessionStorage.getItem("mt-notes-" + id) || "[]"); } catch (e) { return []; } })();
    sessionStorage.removeItem("mt-notes-" + id);
    const QTN = { single: "Single correct", multi: "One or more correct", integer: "Integer", decimal: "Numerical" };
    const body = h("div", { class: "mt-qs" });
    function itemCard(it, n, prev) {
      const x = it.q;
      if (!x) return h("article", { class: "qc ap-q" }, h("div", { class: "qc-head" }, h("b", { class: "qc-no" }, `Q${n}`), h("span", { class: "err small" }, "This question was removed from the bank.")),
        M.can_edit && M.kind !== "pyq" && !it.p ? h("div", { class: "qc-foot" }, swapBtn(it)) : null);
      const sp = x.fmt === "html" ? splitOptions(x) : { stem: x.text, options: [] };
      const opts = sp.options.length ? sp.options : x.options || [];
      const sameP = x.passage && prev && prev.passage && prev.passage.id === x.passage.id;
      const ansTxt = x.qtype === "single" || x.qtype === "multi" ? null : String(x.answer || "").replace(":", " to ");
      const sol = x.solution ? h("details", { class: "qc-sol" }, h("summary", {}, "Solution")) : null;
      if (sol) sol.addEventListener("toggle", () => { if (sol.open && sol.children.length === 1) { sol.append(x.fmt === "html" ? richNode(x.solution) : plainNode(x.solution)); renderMath(sol); } });
      return h("article", { class: "qc ap-q" },
        h("div", { class: "qc-head" }, h("b", { class: "qc-no" }, `Q${n}`), h("span", { class: "small muted qc-meta" }, [x.chapter, x.topic, QTN[x.qtype]].filter(Boolean).join(" · ")),
          lvPill(x.difficulty || it.lv), it.k === "g" ? h("span", { class: "pill gold-p", title: it.title }, "Generator") : h("span", { class: "pill navy" }, x.exam ? `${x.exam}${x.year ? " " + x.year : ""}${(M.kind === "pyq" || M.kind === "module") && x.paper ? " · " + x.paper : ""}` : "Bank"),
          M.can_edit && M.kind !== "pyq" && !it.p ? swapBtn(it) : null),
        x.passage ? psgBox(x.passage, !sameP, sameP ? " · same as the question above" : "") : null,
        x.fmt === "html" ? richNode(sp.stem) : plainNode(stemOnly(x) || ""),
        x.image ? h("img", { src: x.image, alt: `Question ${n} figure`, class: "qprev-img" }) : null,
        opts.length && (x.qtype === "single" || x.qtype === "multi") ? h("div", { class: "qprev-opts" }, opts.map((o, i) => h("div", { class: "tpl-opt" + (String(x.answer).includes("ABCD"[i]) ? " right" : "") }, h("b", {}, `(${"ABCD"[i]}) `), x.fmt === "html" ? richNode(o) : o))) : null,
        ansTxt ? h("p", { class: "small" }, h("b", {}, "Answer: "), ansTxt) : null,
        sol ? h("div", { class: "qc-foot" }, sol) : null);
    }
    function swapBtn(it) {
      const b = h("button", { class: "btn ghost small", type: "button", title: "Put another question of the same chapter and level here" }, "Swap");
      b.onclick = async () => {
        b.disabled = true; b.textContent = "Finding…";
        try { await POST(`/api/materials/${id}/swap`, { index: it.i }); const y = window.scrollY; M = await GET(`/api/materials/${id}`); drawQs(); window.scrollTo(0, y); toast("Swapped"); }
        catch (e) { toast(e.message); b.disabled = false; b.textContent = "Swap"; }
      };
      return b;
    }
    function drawQs() {
      const out = []; let n = 0, prev = null;
      const bySec = new Map(); M.items.forEach(it => { if (!bySec.has(it.si)) bySec.set(it.si, []); bySec.get(it.si).push(it); });
      for (const [si, items] of [...bySec.entries()].sort((a, b) => a[0] - b[0])) {
        if (M.sections.length > 1) out.push(h("h3", { class: "mt-sec" }, `${M.sections[si] || "Questions"} · ${items.length}`));
        for (const it of items) { n++; out.push(itemCard(it, n, prev)); prev = it.q; }
      }
      show(body, out.length ? out : h("p", { class: "empty" }, "No questions in this sheet."));
    }
    function editBox() {
      modal((b, close) => {
        const t = h("input", { value: M.title, maxlength: 150 }), d = h("input", { type: "date", value: M.for_date || "" });
        const m = h("input", { type: "number", min: 0, max: 600, value: M.minutes || "" }), tp = h("textarea", { rows: 3, maxlength: 2000 }, M.topics || "");
        const err = h("p", { class: "err small" });
        b.append(h("h2", {}, "Sheet details"), field("Title", t), h("div", { class: "row" }, field("Date", d), field("Time (minutes)", m)), field("Topics line", tp, "Printed under the heading"), err,
          h("div", { class: "row" }, h("button", { class: "btn gold", type: "button", onclick: async () => {
            try { await PUT(`/api/materials/${id}`, { title: t.value.trim(), for_date: d.value, minutes: m.value === "" ? 0 : Number(m.value), topics: tp.value.trim() }); close(); M = await GET(`/api/materials/${id}`); draw(); toast("Saved"); }
            catch (e) { err.textContent = e.message; } } }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel")));
      });
    }
    // a DPP made for a batch's Year plan reaches its students' planner by itself: who has answered it online
    function onlineBox() {
      if (!["dpp", "revision"].includes(M.kind)) return null;
      if (!M.online) return h("p", { class: "small muted" }, "Made without a batch, so students don't see it online. DPPs made for a batch (from its Year plan, or with a batch chosen) go to that batch's students.");
      const o = M.online, today = attDay(), when = o.from && o.from > today ? `from ${fmtDate(o.from)}` : "now";
      return h("details", { class: "card", style: "padding:10px 14px" }, h("summary", {}, h("b", {}, `Sent to students of ${M.plan || "this batch"} (${when})`), ` · ${o.done.length} answered online`),
        o.done.length ? h("div", { class: "results-list", style: "margin-top:8px" }, o.done.map(r => h("div", { class: "result-row", style: "grid-template-columns:minmax(0,1fr) auto" },
          h("div", { class: "rr-main" }, h("b", {}, r.name), h("span", { class: "small muted" }, [r.roll ? `Roll ${r.roll}` : "", r.batch, `${r.right} right · ${r.wrong} wrong`].filter(Boolean).join(" · "))), h("b", {}, `${r.score} / ${r.max}`))))
          : h("p", { class: "small muted", style: "margin:8px 0 0" }, "No student has submitted it yet."));
    }
    function draw() {
      const facts = [M.code, M.plan ? `Batch ${M.plan}` : "", M.for_date ? fmtDate(M.for_date) : "", `${M.items.length} questions`, M.minutes ? `${M.minutes} minutes` : ""].filter(Boolean).join(" · ");
      show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/material", class: "small" }, "‹ Material & DPP"),
          h("h1", {}, M.title, " ", mtKindPill(M.kind)), h("p", { class: "sub" }, facts)),
        h("div", { class: "row shrink" }, h("a", { class: "btn gold", href: `#/material/${id}/print` }, "Print"),
          M.can_edit ? h("button", { class: "btn ghost", type: "button", onclick: editBox }, "Edit details") : null)),
        notes.length ? h("div", { class: "card mt-notes" }, notes.map(x => h("p", { class: "small", style: "margin:0" }, x))) : null,
        M.topics ? h("p", { class: "small" }, h("b", {}, "Topics: "), M.topics) : null,
        onlineBox(),
        M.kind === "module" ? h("p", { class: "small" }, h("b", {}, "Theory: "), M.theory ? "uploaded. It prints first, before the exercises. " : "not uploaded yet, so the booklet prints without it for now. Theory uploaded later prints by itself. ",
          M.can_edit && M.opts.chapter ? h("a", { href: `#/material/theory?${new URLSearchParams({ subject: M.opts.subject || "", chapter: M.opts.chapter })}` }, M.theory ? "Change theory" : "Upload theory") : null) : null,
        body,
        M.can_edit ? h("div", { class: "row", style: "margin-top:12px" }, h("button", { class: "link danger-link small", type: "button",
          onclick: () => confirmBox(`Delete ${M.code} “${M.title}”? Printed copies are not affected; it just leaves this list.`, "Delete", async () => {
            try { await DEL(`/api/materials/${id}`); toast("Deleted"); location.hash = "#/material"; } catch (e) { toast(e.message); } }) }, "Delete this sheet")) : null);
      drawQs();
    }
    draw();
  }, ["central", "zone", "campus"]);

  // ---- printing: one sheet, or several ticked sheets together
  route(/^\/material\/(\d+)\/print$/, async (view, id) => {
    const P = await GET(`/api/materials/${id}/paper`);
    drawPrint(view, [P], P.settings, [`#/material/${id}`, "Back to the sheet"]);
  }, ["central", "zone", "campus"]);
  route(/^\/material\/print\?ids=([\d,]+)$/, async (view, ids) => {
    const R = await GET(`/api/material-print?ids=${ids}`);
    if (!R.papers.length) throw new Error("None of these sheets can be found.");
    drawPrint(view, R.papers, R.settings, ["#/material", "Back to Material & DPP"]);
  }, ["central", "zone", "campus"]);

  // ---- a chapter's past-year questions as one booklet
  route(/^\/material\/pyq$/, async view => {
    const chs = await GET("/api/materials/pyq-chapters");
    const subjects = [...new Set(chs.map(c => c.subject))];
    const st = { subject: subjects[0] || "", chapter: "", exam: "", y1: "", y2: "", order: "year", topics: null };
    let info = null;
    const card = h("div", { class: "card" }), pick = h("div", { class: "card" });
    const goErr = h("span", { class: "err small" }), goBtn = h("button", { class: "btn gold", type: "button" });
    const title = h("input", { maxlength: 150, placeholder: "Leave empty for “Chapter: JEE past-year questions”", "aria-label": "Title" });
    function drawChoose() {
      const sSel = h("select", { "aria-label": "Subject", onchange: e => { st.subject = e.target.value; st.chapter = ""; info = null; drawChoose(); drawPick(); } }, subjects.map(s => h("option", { value: s, selected: s === st.subject }, s)));
      const cSel = h("select", { "aria-label": "Chapter", onchange: async e => { st.chapter = e.target.value; await loadInfo(); drawPick(); } },
        h("option", { value: "" }, "Choose a chapter…"), chs.filter(c => c.subject === st.subject).map(c => h("option", { value: c.chapter, selected: c.chapter === st.chapter }, `${c.chapter} (${c.n})`)));
      show(card, h("h2", {}, "1. Chapter"), h("div", { class: "row" }, field("Subject", sSel), field("Chapter", cSel)));
    }
    async function loadInfo() {
      info = null; st.topics = null; st.y1 = st.y2 = ""; st.exam = "";
      if (st.chapter) { try { info = await GET(`/api/materials/pyq-info?${new URLSearchParams({ subject: st.subject, chapter: st.chapter })}`); } catch (e) { toast(e.message); } }
    }
    const rowsNow = () => (info ? info.rows.filter(r => (!st.exam || r.exam === st.exam) && (!st.y1 || (r.year || 0) >= Number(st.y1)) && (!st.y2 || (r.year || 0) <= Number(st.y2))) : []);
    function drawPick() {
      if (!info) { show(pick, h("p", { class: "empty" }, st.chapter ? "Loading…" : "Choose a chapter to see its past-year questions.")); drawGo(); return; }
      const exams = [...new Set(info.rows.map(r => r.exam).filter(Boolean))].sort();
      const years = [...new Set(info.rows.map(r => r.year).filter(Boolean))].sort((a, b) => b - a);
      const rows = rowsNow();
      const tops = new Map(); rows.forEach(r => tops.set(r.topic || "", (tops.get(r.topic || "") || 0) + r.n));
      const syl = ((pool.syllabus[st.subject] || []).find(c => c.chapter === st.chapter) || {}).topics || [];
      const tList = [...tops.entries()].sort((a, b) => { const i = syl.indexOf(a[0]), j = syl.indexOf(b[0]); return (i < 0 ? 999 : i) - (j < 0 ? 999 : j) || a[0].localeCompare(b[0]); });
      const on = t => !st.topics || st.topics.has(t);
      const eSel = h("select", { "aria-label": "Exam", onchange: e => { st.exam = e.target.value; drawPick(); } }, h("option", { value: "" }, "JEE Main and Advanced"), exams.map(x => h("option", { value: x, selected: x === st.exam }, x)));
      const yr = (v, k, lbl) => h("select", { "aria-label": lbl, onchange: e => { st[k] = e.target.value; drawPick(); } }, h("option", { value: "" }, k === "y1" ? "Oldest" : "Newest"), years.map(y => h("option", { value: y, selected: String(y) === String(v) }, y)));
      const seg = h("div", { class: "seg", role: "group" }, [["year", "By year, newest first"], ["topic", "By subtopic"]].map(([k, l]) => h("button", { type: "button", class: st.order === k ? "on" : "", "aria-pressed": String(st.order === k), onclick: () => { st.order = k; drawPick(); } }, l)));
      show(pick, h("h2", {}, "2. Which questions"),
        h("div", { class: "row" }, field("Exam", eSel), field("From year", yr(st.y1, "y1", "From year")), field("To year", yr(st.y2, "y2", "To year"))),
        field("Order", seg),
        h("div", { class: "row", style: "align-items:center" }, h("b", { class: "small" }, "Subtopics"), h("span", { style: "flex:1" }),
          h("button", { class: "btn ghost small", type: "button", onclick: () => { st.topics = null; drawPick(); } }, "All"),
          h("button", { class: "btn ghost small", type: "button", onclick: () => { st.topics = new Set(); drawPick(); } }, "None")),
        h("div", { class: "ap-tops mt-ptops" }, tList.map(([t, n]) => h("label", { class: "ap-top" }, h("input", { type: "checkbox", checked: on(t), onchange: e => {
          if (!st.topics) st.topics = new Set(tList.map(x => x[0]));
          e.target.checked ? st.topics.add(t) : st.topics.delete(t); drawPick(); } }), h("span", { class: "ap-name" }, t || "No subtopic"), h("span", { class: "small muted" }, n)))));
      drawGo();
    }
    function drawGo() {
      const n = rowsNow().filter(r => !st.topics || st.topics.has(r.topic || "")).reduce((a, r) => a + r.n, 0);
      goBtn.textContent = n ? `Make booklet (${n} questions)` : "Make booklet"; goBtn.disabled = !n || n > 600;
      goErr.textContent = !st.chapter ? "Choose a chapter." : !n ? "No questions match." : n > 600 ? "At most 600 questions in one booklet." : "";
    }
    goBtn.onclick = async () => {
      goBtn.disabled = true; goBtn.textContent = "Making…";
      try {
        const r = await POST("/api/materials", { kind: "pyq", subject: st.subject, chapter: st.chapter, exam: st.exam, year_from: st.y1, year_to: st.y2, order: st.order,
          topics: st.topics ? [...st.topics] : [], title: title.value.trim() });
        toast(`Booklet made with ${r.count} questions`); location.hash = `#/material/${r.id}`;
      } catch (e) { goErr.textContent = e.message; toast(e.message); drawGo(); }
    };
    const pool = await GET("/api/materials/pool").catch(() => ({ syllabus: {} }));
    drawChoose(); drawPick();
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/material", class: "small" }, "‹ Material & DPP"), h("h1", {}, "PYQ booklet"),
        h("p", { class: "sub" }, "Every JEE past-year question of a chapter, with the exam and year printed beside each one."))),
      chs.length ? h("div", { style: "display:grid;gap:16px" }, card, pick, h("div", { class: "card ap-foot" }, h("div", { class: "row", style: "align-items:flex-end" }, field("Title", title), h("span", { style: "flex:1" }), h("div", { class: "mt-go" }, goErr, goBtn))))
        : h("p", { class: "empty" }, "The bank has no past-year questions yet."));
  }, ["central"]);

  // ---- coaching material: one chapter's complete booklet (theory, three exercises by level, past-year questions, answer key, solutions)
  route(/^\/material\/module(?:\?(.*))?$/, async (view, qs) => {
    const Q = mtQuery(qs);
    const [pool, TL, pyqCh] = await Promise.all([GET("/api/materials/pool?pyq=0"), GET("/api/theory"), GET("/api/materials/pyq-chapters")]);
    const lc = x => String(x || "").toLowerCase();
    const subjects = Object.keys(pool.syllabus).filter(x => (pool.syllabus[x] || []).length);
    const findSubj = x => subjects.find(y => lc(y) === lc(x));
    const st = { subject: findSubj(Q.get("subject")) || subjects[0] || "", chapter: Q.get("chapter") || "", topics: null, ex: { foundation: 30, main: 30, adv: 20 },
      exams: new Set(["JEE Main", "JEE Advanced"]), pyqMax: "0", source: "mix" };
    let info = null;
    const thOf = (sj, ch) => TL.rows.find(r => r.subject === lc(sj) && r.chapter === ch);
    const pyqN = (sj, ch) => (pyqCh.find(r => lc(r.subject) === lc(sj) && r.chapter === ch) || {}).n || 0;
    const inCh = (r, topics) => lc(r.subject) === lc(st.subject) && r.chapter === st.chapter && (!topics || topics.has(r.topic || ""));
    const practiceN = (sj, ch) => pool.bank.filter(r => lc(r.subject) === lc(sj) && r.chapter === ch && r.qstyle !== "paragraph").reduce((a, r) => a + r.n, 0);
    const genN = (sj, ch) => pool.gen.filter(r => lc(r.subject) === lc(sj) && r.chapter === ch).reduce((a, r) => a + r.n, 0);
    const card1 = h("div", { class: "card" }), card2 = h("div", { class: "card" });
    const goErr = h("span", { class: "err small" }), goBtn = h("button", { class: "btn gold", type: "button" });
    const title = h("input", { maxlength: 150, placeholder: "Leave empty for “Chapter: coaching material”", "aria-label": "Title" });
    const chapters = () => (pool.syllabus[st.subject] || []).map(c => c.chapter);
    function drawChoose() {
      const sSel = h("select", { "aria-label": "Subject", onchange: async e => { st.subject = e.target.value; st.chapter = ""; st.topics = null; await loadInfo(); drawChoose(); drawWhat(); } }, subjects.map(x => h("option", { value: x, selected: x === st.subject }, x)));
      const cSel = h("select", { "aria-label": "Chapter", onchange: async e => { st.chapter = e.target.value; st.topics = null; await loadInfo(); drawChoose(); drawWhat(); } },
        h("option", { value: "" }, "Choose a chapter…"), chapters().map(ch => {
          const n = practiceN(st.subject, ch), g = genN(st.subject, ch), p = pyqN(st.subject, ch);
          return h("option", { value: ch, selected: ch === st.chapter }, `${ch} (${n} bank${g ? `, ${g} generators` : ""}${p ? `, ${p} past-year` : ""}${thOf(st.subject, ch) ? ", theory ✓" : ""})`);
        }));
      const tops = ((pool.syllabus[st.subject] || []).find(c => c.chapter === st.chapter) || {}).topics || [];
      const on = t => !st.topics || st.topics.has(t);
      show(card1, h("h2", {}, "1. Chapter"), h("div", { class: "row" }, field("Subject", sSel), field("Chapter", cSel)),
        st.chapter && tops.length ? h("div", {},
          h("div", { class: "row", style: "align-items:center" }, h("b", { class: "small" }, st.topics ? `Subtopics: ${st.topics.size} of ${tops.length}` : "Subtopics: the whole chapter"), h("span", { style: "flex:1" }),
            h("button", { class: "btn ghost small", type: "button", onclick: () => { st.topics = null; drawChoose(); drawWhat(); } }, "Whole chapter"),
            h("button", { class: "btn ghost small", type: "button", onclick: () => { st.topics = new Set(); drawChoose(); drawWhat(); } }, "None")),
          h("div", { class: "ap-tops mt-ptops" }, tops.map(t => h("label", { class: "ap-top" }, h("input", { type: "checkbox", checked: on(t), onchange: e => {
            if (!st.topics) st.topics = new Set(tops);
            e.target.checked ? st.topics.add(t) : st.topics.delete(t);
            if (st.topics.size === tops.length) st.topics = null;
            drawChoose(); drawWhat(); } }), h("span", { class: "ap-name" }, t))))) : null);
    }
    async function loadInfo() {
      info = null;
      if (st.chapter) { try { info = await GET(`/api/materials/pyq-info?${new URLSearchParams({ subject: st.subject, chapter: st.chapter })}`); } catch (e) { toast(e.message); } }
    }
    const EX = [["foundation", "Exercise 1: Foundation", "Levels 1 and 2. Single correct and numerical.", ["L1", "L2"]],
      ["main", "Exercise 2: JEE Main level", "Mostly level 3, some level 2. Single correct and numerical.", ["L2", "L3"]],
      ["adv", "Exercise 3: JEE Advanced level", "Levels 4 and 5. Single correct, one or more correct, numerical.", ["L4", "L5"]]];
    const pyqCount = exam => {
      const n = info ? info.rows.filter(r => r.exam === exam && (!st.topics || st.topics.has(r.topic || ""))).reduce((a, r) => a + r.n, 0) : 0;
      return st.pyqMax !== "0" ? Math.min(n, Number(st.pyqMax)) : n;
    };
    function drawWhat() {
      if (!st.chapter) { show(card2, h("p", { class: "empty" }, "Choose a chapter to see what its booklet can have.")); drawGo(); return; }
      const th = thOf(st.subject, st.chapter), thLink = `#/material/theory?${new URLSearchParams({ subject: st.subject, chapter: st.chapter })}`;
      const lvN = (lvs, src) => (src === "gen" ? pool.gen : pool.bank.filter(r => r.qstyle !== "paragraph")).filter(r => inCh(r, st.topics) && lvs.includes(r.difficulty)).reduce((a, r) => a + r.n, 0);
      const exRow = ([k, name, note, lvs]) => {
        const inp = mtNum(st.ex[k], 80); inp.oninput = () => { st.ex[k] = Math.max(0, Math.min(80, Math.round(Number(inp.value) || 0))); drawGo(); };
        const b = lvN(lvs, "bank"), g = lvN(lvs, "gen");
        return h("div", { class: "cm-ex" }, h("div", {}, h("b", {}, name), h("div", { class: "small muted" }, note, " ", `This chapter has ${b} bank question${b === 1 ? "" : "s"}${g ? ` and ${g} generator${g === 1 ? "" : "s"}` : ""} at these levels.`)), inp);
      };
      const exams = ["JEE Main", "JEE Advanced"].map(x => {
        const n = info ? info.rows.filter(r => r.exam === x && (!st.topics || st.topics.has(r.topic || ""))).reduce((a, r) => a + r.n, 0) : 0;
        return h("label", { class: "ap-top" }, h("input", { type: "checkbox", checked: st.exams.has(x) && n > 0, disabled: !n, onchange: e => { e.target.checked ? st.exams.add(x) : st.exams.delete(x); drawGo(); } }),
          h("span", { class: "ap-name" }, `${x} past-year questions`), h("span", { class: "small muted" }, n ? `${n} in this chapter` : "none in this chapter yet"));
      });
      const maxSel = h("select", { "aria-label": "How many past-year questions", onchange: e => { st.pyqMax = e.target.value; drawGo(); } },
        [["0", "All of them"], ["20", "Newest 20 of each exam"], ["40", "Newest 40 of each exam"], ["60", "Newest 60 of each exam"], ["100", "Newest 100 of each exam"]].map(([v, t]) => h("option", { value: v, selected: v === st.pyqMax }, t)));
      const srcSel = h("select", { "aria-label": "Where exercise questions come from", onchange: e => { st.source = e.target.value; } },
        [["mix", "Bank and generators"], ["bank", "Bank only"], ["gen", "Generators only"]].map(([v, t]) => h("option", { value: v, selected: v === st.source }, t)));
      show(card2, h("h2", {}, "2. What goes in"),
        h("div", { class: "cm-th " + (th ? "ok" : "no") }, h("b", {}, "Theory: "), th ? `uploaded ${fmtDate(new Date(th.updated_at).toISOString().slice(0, 10))}. It prints first, before the exercises. ` : "not uploaded for this chapter yet. The booklet prints without it for now; once you upload it, every print of this booklet includes it. ",
          h("a", { href: thLink }, th ? "Change theory" : "Upload theory")),
        h("h3", { class: "cm-h" }, "Practice exercises (number of questions)"),
        h("div", { class: "cm-exs" }, EX.map(exRow)),
        h("p", { class: "small muted" }, "No question is repeated across the exercises. Past-year questions are kept out of the exercises, so they appear only in their own part."),
        field("Exercise questions come from", srcSel),
        h("h3", { class: "cm-h" }, "Past-year questions"),
        h("div", { class: "ap-tops", style: "padding-left:0" }, exams),
        field("How many", maxSel, "Newest first. A paragraph's questions are always kept together."),
        h("p", { class: "small muted" }, "Answer key and solutions are added when you print: tick them on the print page."));
      drawGo();
    }
    function total() { return EX.reduce((a, [k]) => a + st.ex[k], 0) + [...st.exams].reduce((a, x) => a + pyqCount(x), 0); }
    function drawGo() {
      const n = st.chapter ? total() : 0;
      goBtn.textContent = n ? `Make coaching material (about ${n} questions)` : "Make coaching material"; goBtn.disabled = !n;
      goErr.textContent = !st.chapter ? "Choose a chapter." : st.topics && !st.topics.size ? "Tick at least one subtopic, or choose the whole chapter." : !n ? "Give how many questions." : "";
      if (st.topics && !st.topics.size) goBtn.disabled = true;
    }
    goBtn.onclick = async () => {
      goBtn.disabled = true; goBtn.textContent = "Making… this can take a minute";
      try {
        const r = await POST("/api/materials", { kind: "module", subject: st.subject, chapter: st.chapter, topics: st.topics ? [...st.topics] : [], ex: st.ex,
          pyq_exams: [...st.exams], pyq_max: Number(st.pyqMax), source: st.source, title: title.value.trim() });
        if (r.notes && r.notes.length) sessionStorage.setItem("mt-notes-" + r.id, JSON.stringify(r.notes));
        toast(`Coaching material made with ${r.count} questions`); location.hash = `#/material/${r.id}`;
      } catch (e) { goErr.textContent = e.message; toast(e.message); drawGo(); }
    };
    if (st.chapter && !chapters().includes(st.chapter)) st.chapter = "";
    await loadInfo();
    drawChoose(); drawWhat();
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/material", class: "small" }, "‹ Material & DPP"), h("h1", {}, "Make coaching material"),
        h("p", { class: "sub" }, "A chapter's complete booklet with your institute's name and logo: theory, three practice exercises by level, JEE Main and Advanced past-year questions, answer key and solutions."))),
      subjects.length ? h("div", { style: "display:grid;gap:16px" }, card1, card2, h("div", { class: "card ap-foot" }, h("div", { class: "row", style: "align-items:flex-end" }, field("Title", title), h("span", { style: "flex:1" }), h("div", { class: "mt-go" }, goErr, goBtn))))
        : h("p", { class: "empty" }, "Add chapters to the syllabus first."));
  }, ["central"]);

  // ---- a chapter's theory for its coaching material: upload a Word file or type it; the preview shows how it prints
  route(/^\/material\/theory(?:\?(.*))?$/, async (view, qs) => {
    const Q = mtQuery(qs);
    const [pool, TL0] = await Promise.all([GET("/api/materials/pool"), GET("/api/theory")]);
    let TL = TL0;
    const lc = x => String(x || "").toLowerCase();
    const subjects = Object.keys(pool.syllabus).filter(x => (pool.syllabus[x] || []).length);
    const st = { subject: subjects.find(y => lc(y) === lc(Q.get("subject"))) || subjects[0] || "", chapter: Q.get("chapter") || "" };
    if (st.chapter && !((pool.syllabus[st.subject] || []).some(c => c.chapter === st.chapter))) st.chapter = "";
    let saved = "", dirty = false, tmr = null;
    const thOf = (sj, ch) => TL.rows.find(r => r.subject === lc(sj) && r.chapter === ch);
    const ta = h("textarea", { rows: 16, class: "th-text no-math", "aria-label": "Theory text", spellcheck: "true",
      placeholder: "# Heading\nA paragraph of theory. Maths goes between \\( and \\), for example \\( v = u + at \\).\n\n## Smaller heading\n- A bullet point\n| Quantity | Unit |\n| Force | newton |" });
    const prev = h("div", { class: "th-prev" }), note = h("p", { class: "small muted", "aria-live": "polite" }), err = h("p", { class: "err small" });
    const fileIn = h("input", { type: "file", accept: ".docx", hidden: true });
    const pick = h("div", { class: "card" }), edit = h("div", { class: "card" }), listCard = h("div", { class: "card" });
    ta.oninput = () => { dirty = ta.value !== saved; clearTimeout(tmr); tmr = setTimeout(drawPrev, 300); };
    function drawPrev() { const t = ta.value.trim(); show(prev, t ? h("div", { class: "pp-theory th-look" }, richNode(thHtml(t))) : h("p", { class: "empty" }, "The preview shows here.")); }
    const leave = go => { if (!dirty) return go(); confirmBox("Leave without saving the changes to this theory?", "Leave", go); };
    function drawPick() {
      const sSel = h("select", { "aria-label": "Subject", onchange: e => { const v = e.target.value; e.target.value = st.subject; leave(async () => { st.subject = v; st.chapter = ""; await load(); }); } }, subjects.map(x => h("option", { value: x, selected: x === st.subject }, x)));
      const cSel = h("select", { "aria-label": "Chapter", onchange: e => { const v = e.target.value; e.target.value = st.chapter; leave(async () => { st.chapter = v; await load(); }); } },
        h("option", { value: "" }, "Choose a chapter…"), (pool.syllabus[st.subject] || []).map(c => h("option", { value: c.chapter, selected: c.chapter === st.chapter }, `${c.chapter}${thOf(st.subject, c.chapter) ? " (theory ✓)" : ""}`)));
      show(pick, h("h2", {}, "1. Chapter"), h("div", { class: "row" }, field("Subject", sSel), field("Chapter", cSel)));
    }
    async function load() {
      saved = ""; dirty = false; err.textContent = ""; note.textContent = "";
      if (st.chapter) { try { saved = (await GET(`/api/theory?${new URLSearchParams({ subject: st.subject, chapter: st.chapter })}`)).body || ""; } catch (e) { toast(e.message); } }
      ta.value = saved; drawPick(); drawEdit(); drawPrev();
      history.replaceState(null, "", `#/material/theory${st.chapter ? "?" + new URLSearchParams({ subject: st.subject, chapter: st.chapter }) : ""}`);
    }
    fileIn.onchange = async () => {
      const f = fileIn.files[0]; fileIn.value = ""; if (!f) return;
      const run = async () => {
        err.textContent = ""; note.textContent = "Reading the Word file…";
        try {
          const r = await thFromWord(f, t => (note.textContent = t));
          if (!r.text.trim()) { note.textContent = ""; err.textContent = "This Word file has no text."; return; }
          ta.value = r.text; dirty = ta.value !== saved; drawPrev();
          note.textContent = `Read ${f.name}: ${r.equations} equation${r.equations === 1 ? "" : "s"}, ${r.pictures} picture${r.pictures === 1 ? "" : "s"}.${r.failed ? ` ${r.failed} picture${r.failed === 1 ? "" : "s"} could not be read and ${r.failed === 1 ? "is" : "are"} left out.` : ""}${r.oldEquations ? ` ${r.oldEquations} old-style equation${r.oldEquations === 1 ? "" : "s"} (Equation 3.0) came in as pictures where Word kept one.` : ""} Check the preview below, then press Save.`;
        } catch (e) { note.textContent = ""; err.textContent = "This Word file could not be read. Save it as .docx in Word and try again."; }
      };
      if (ta.value.trim()) confirmBox("Replace the theory below with this Word file?", "Replace", run); else run();
    };
    function drawEdit() {
      if (!st.chapter) { show(edit, h("p", { class: "empty" }, "Choose a chapter to upload or type its theory.")); return; }
      const th = thOf(st.subject, st.chapter);
      const save = h("button", { class: "btn gold", type: "button" }, "Save theory");
      save.onclick = async () => {
        err.textContent = ""; save.disabled = true; save.textContent = "Saving…";
        try {
          await PUT("/api/theory", { subject: st.subject, chapter: st.chapter, body: ta.value });
          saved = ta.value; dirty = false; TL = await GET("/api/theory"); drawPick(); drawEdit(); drawList();
          toast("Theory saved. Coaching material of this chapter prints it from now on.");
        } catch (e) { err.textContent = e.message; save.disabled = false; save.textContent = "Save theory"; }
      };
      show(edit, h("h2", {}, `2. Theory of ${st.chapter}`),
        h("p", { class: "small" }, th ? `Saved ${fmtDate(new Date(th.updated_at).toISOString().slice(0, 10))}. Every coaching material of this chapter prints this theory, also booklets made before it was saved.` : "No theory saved for this chapter yet."),
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => fileIn.click() }, "Upload Word file (.docx)"), fileIn, h("span", { style: "flex:1" }),
          th ? h("button", { class: "link danger-link small", type: "button", onclick: () => confirmBox(`Remove the theory of ${st.chapter}? Its coaching material then prints without theory.`, "Remove", async () => {
            try { await DEL(`/api/theory?${new URLSearchParams({ subject: st.subject, chapter: st.chapter })}`); TL = await GET("/api/theory"); toast("Theory removed"); await load(); drawList(); } catch (e) { toast(e.message); } }) }, "Remove theory") : null),
        note,
        h("details", { class: "th-help" }, h("summary", {}, "What format it takes"),
          h("p", { class: "small" }, "A Word file (.docx): headings (Word's Heading 1 and Heading 2 styles), paragraphs, bullet lists, tables, pictures and Word equations all come across. Make it with Word or Google Docs (Download as .docx)."),
          h("p", { class: "small" }, "Or type or paste in the box:"),
          h("pre", { class: "th-fmt no-math" }, "# Heading\n## Smaller heading\nA paragraph. A blank line starts the next one.\n- A bullet point\n| Quantity | SI unit |   (one table row per line)\n**bold words**\nMaths between \\( and \\), or between $ and $\nA picture from a Word upload shows as [[picture:…]]")),
        field("Theory", ta), err,
        h("div", { class: "row" }, save, h("span", { class: "small muted" }, "Preview as it prints:")), prev);
    }
    function drawList() {
      const rows = TL.rows;
      show(listCard, h("h2", {}, `Chapters with theory · ${rows.length}`),
        rows.length ? h("div", { class: "mt-rows" }, rows.map(r => h("a", { class: "mt-row", href: `#/material/theory?${new URLSearchParams({ subject: r.subject, chapter: r.chapter })}`,
          onclick: e => { e.preventDefault(); leave(async () => { st.subject = subjects.find(y => lc(y) === r.subject) || st.subject; st.chapter = r.chapter; await load(); window.scrollTo(0, 0); }); } },
          h("span", {}, r.subject.charAt(0).toUpperCase() + r.subject.slice(1)), h("span", {}, r.chapter, " · ", h("span", { class: "small muted" }, `${Math.max(1, Math.round(r.size / 1024))} KB · ${fmtDate(new Date(r.updated_at).toISOString().slice(0, 10))}`)))))
          : h("p", { class: "empty" }, "No chapter has theory yet."));
    }
    drawList();
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/material", class: "small" }, "‹ Material & DPP"), h("h1", {}, "Chapter theory"),
        h("p", { class: "sub" }, "The theory part of each chapter's coaching material. It prints first, before the exercises, with your institute's name and logo."))),
      h("div", { style: "display:grid;gap:16px" }, pick, edit, listCard));
    await load();
  }, ["central"]);

  // ---- a week of DPPs from a batch's Year plan: one per teaching day and subject, plus a revision DPP per subject
  route(/^\/material\/plan(?:\?(.*))?$/, async (view, qs) => {
    const Q = mtQuery(qs);
    const L = await GET("/api/materials");
    const plans = L.plans.filter(p => p.has_plan);
    let key = Q.get("key") && plans.some(p => p.key === Q.get("key")) ? Q.get("key") : (plans[0] || {}).key || "";
    let week = mtWeekStart(/^\d{4}-\d{2}-\d{2}$/.test(Q.get("week") || "") ? Q.get("week") : attDay(new Date()));
    const st = { daily: { single: 10, multi: 0, numerical: 5, paragraph: 0 }, rev: { single: 15, multi: 0, numerical: 5, paragraph: 0 }, mix: "main", revMix: "mainadv", source: "mix", withRev: true };
    let D = null, rows = [], made = null;
    const card = h("div", { class: "card" }), listCard = h("div", { class: "card" }), setCard = h("div", { class: "card" }), foot = h("div", { class: "card ap-foot" });
    async function load() {
      D = null; rows = []; made = null;
      if (!key) return;
      try { D = await GET(`/api/plans/${key}`); } catch (e) { toast(e.message); return; }
      if (!D.plan) return;
      const DM = mtDayMap(D.plan, D.syllabus), end = plAdd(week, 6);
      const have = L.rows.filter(r => r.plan_key === key);
      for (let d = week; d <= end; d = plAdd(d, 1)) for (const r of DM.m.get(d) || []) {
        const x = DM.dayTopics(r), dup = have.find(m => m.kind === "dpp" && m.for_date === d && m.subject.toLowerCase() === r.c.s.toLowerCase() && m.topics.startsWith(r.c.c));
        rows.push({ kind: "dpp", d, s: r.c.s, c: r.c.c, t: r.t, topics: x.topics, practice: x.practice, on: !dup, dup });
      }
      // a revision DPP per subject over the chapters started by the week's last teaching day
      const last = rows.length ? rows[rows.length - 1].d : end;
      for (const s of [...new Set(rows.map(r => r.s))]) {
        const chs = D.plan.chapters.filter(c => c.s === s && c.from <= last);
        const dup = have.find(m => m.kind === "revision" && m.for_date === last && m.subject.toLowerCase() === s.toLowerCase());
        rows.push({ kind: "revision", d: last, s, chapters: chs.map(c => c.c), on: !dup, dup });
      }
    }
    function drawTop() {
      const sel = h("select", { "aria-label": "Batch", onchange: async e => { key = e.target.value; await load(); drawAll(); } },
        plans.map(p => h("option", { value: p.key, selected: p.key === key }, `${p.code}${p.name ? " · " + p.name : ""}`)));
      const step = async n => { week = plAdd(week, n * 7); await load(); drawAll(); };
      show(card, h("h2", {}, "1. Batch and week"), plans.length ? h("div", { class: "row", style: "align-items:flex-end" }, field("Batch", sel),
        h("div", { class: "row shrink mt-week" }, h("button", { class: "btn ghost small", type: "button", "aria-label": "Week before", onclick: () => step(-1) }, "‹"),
          h("b", {}, `${plNice(week)} – ${plNice(plAdd(week, 6), { day: "numeric", month: "short", year: "numeric" })}`),
          h("button", { class: "btn ghost small", type: "button", "aria-label": "Next week", onclick: () => step(1) }, "›"),
          h("button", { class: "btn ghost small", type: "button", onclick: async () => { week = mtWeekStart(attDay(new Date())); await load(); drawAll(); } }, "This week")))
        : h("p", { class: "empty" }, "No batch has a Year plan yet. Make one on the Year plan page first."));
    }
    const scopeOf = r => r.kind === "revision" ? r.chapters.map(c => ({ subject: r.s, chapter: c, topic: "" }))
      : r.topics.length ? r.topics.map(t => ({ subject: r.s, chapter: r.c, topic: t })) : [{ subject: r.s, chapter: r.c, topic: "" }];
    function drawList() {
      if (!key) { show(listCard); return; }
      if (!D || !D.plan) { show(listCard, h("p", { class: "empty" }, "This batch has no Year plan yet.")); return; }
      if (!rows.length) { show(listCard, h("h2", {}, "2. Sheets"), h("p", { class: "empty" }, "Nothing is taught this week (holidays, revision weeks or outside the plan).")); return; }
      const line = r => {
        const box = h("input", { type: "checkbox", checked: r.on, "aria-label": "Make this sheet", onchange: e => { r.on = e.target.checked; drawFoot(); } });
        const what = r.kind === "revision" ? h("span", {}, h("b", {}, `${r.s} revision DPP`), h("span", { class: "small muted" }, ` · ${r.chapters.length} chapter${r.chapters.length === 1 ? "" : "s"} taught so far: ${r.chapters.join(", ")}`))
          : h("span", {}, h("b", {}, `${r.s}`), ` · ${r.c}: `, r.practice ? h("i", {}, r.topics.length ? `practice on ${r.topics.join(", ")}` : "practice on the whole chapter") : r.topics.length ? r.topics.join(", ") : r.t);
        return h("label", { class: "mt-row" + (r.kind === "revision" ? " rev" : "") }, box, h("span", { class: "mt-day" }, plNice(r.d, { weekday: "short", day: "numeric", month: "short" })), what,
          r.dup ? h("span", { class: "pill warn", title: r.dup.title }, `already made: ${r.dup.code}`) : null);
      };
      const daily = rows.filter(r => r.kind === "dpp"), revs = rows.filter(r => r.kind === "revision");
      show(listCard, h("div", { class: "head" }, h("h2", {}, "2. Sheets for this week"),
          h("div", { class: "row shrink" }, h("button", { class: "btn ghost small", type: "button", onclick: () => { rows.forEach(r => (r.on = true)); drawList(); drawFoot(); } }, "All"),
            h("button", { class: "btn ghost small", type: "button", onclick: () => { rows.forEach(r => (r.on = false)); drawList(); drawFoot(); } }, "None"))),
        h("p", { class: "small muted", style: "margin:0" }, "Subtopics come from the Year plan's day-by-day list. On a practice day the DPP covers the chapter's subtopics taught so far."),
        h("div", { class: "mt-rows" }, daily.map(line)),
        revs.length ? h("div", { class: "mt-rows" }, revs.map(line)) : null);
    }
    function drawSettings() {
      const nums = (o, k2) => h("div", { class: "mt-types" }, MT_TYPES.map(([k, l]) => { const n = mtNum(o[k], 60); n.oninput = () => { o[k] = Math.max(0, Math.min(60, Math.round(Number(n.value) || 0))); drawFoot(); }; return h("label", { class: "mt-type" }, h("span", {}, l), n); }));
      const mixSel = k => h("select", { "aria-label": "Level mix", onchange: e => (st[k] = e.target.value) }, MT_MIXES.map(([v, l]) => h("option", { value: v, selected: v === st[k] }, l)));
      const src = h("select", { "aria-label": "Where questions come from", onchange: e => (st.source = e.target.value) }, [["mix", "Bank + generators"], ["bank", "Bank only"], ["gen", "Generators first"]].map(([v, l]) => h("option", { value: v, selected: v === st.source }, l)));
      show(setCard, h("h2", {}, "3. Questions in each sheet"),
        h("b", { class: "small" }, "Daily DPP"), nums(st.daily), h("div", { class: "row" }, field("Level mix", mixSel("mix")), field("Questions from", src)),
        h("b", { class: "small" }, "Revision DPP"), nums(st.rev), h("div", { class: "row" }, field("Level mix", mixSel("revMix"))),
        h("p", { class: "small muted", style: "margin:0" }, "Questions this batch already had in its other DPPs are left out, so no question repeats across the year."));
    }
    const goErr = h("span", { class: "err small" }), goBtn = h("button", { class: "btn gold", type: "button" }), result = h("div");
    function drawFoot() {
      const n = rows.filter(r => r.on).length;
      const nd = MT_TYPES.reduce((a, [k]) => a + st.daily[k], 0), nr = MT_TYPES.reduce((a, [k]) => a + st.rev[k], 0);
      goBtn.textContent = n ? `Make ${n} sheet${n === 1 ? "" : "s"}` : "Make sheets"; goBtn.disabled = !n || !nd && rows.some(r => r.on && r.kind === "dpp") || !nr && rows.some(r => r.on && r.kind === "revision");
      goErr.textContent = !n ? "Tick at least one sheet." : n > 60 ? "At most 60 sheets at a time." : "";
    }
    goBtn.onclick = async () => {
      const pick = rows.filter(r => r.on);
      goBtn.disabled = true; goBtn.textContent = `Making ${pick.length} sheets…`;
      try {
        const R = await POST("/api/materials/many", { list: pick.map(r => ({ kind: r.kind, plan_key: key, for_date: r.d, widen: r.kind === "dpp",
          opts: { scopes: scopeOf(r), counts: r.kind === "revision" ? st.rev : st.daily, mix: r.kind === "revision" ? st.revMix : st.mix, source: st.source, gen_share: 30 } })) });
        made = R.made.map((m, i) => ({ ...m, row: pick[i] }));
        const ok = made.filter(m => m.ok);
        ok.forEach(m => { m.row.on = false; m.row.dup = { code: m.code, title: m.title }; });
        drawList(); drawResult();
        toast(`${ok.length} sheet${ok.length === 1 ? "" : "s"} made`);
      } catch (e) { goErr.textContent = e.message; toast(e.message); }
      drawFoot();
    };
    function drawResult() {
      if (!made) { show(result); return; }
      const ok = made.filter(m => m.ok), bad = made.filter(m => !m.ok);
      show(result, h("div", { class: "card mt-done" }, h("div", { class: "head" }, h("h2", {}, `${ok.length} sheet${ok.length === 1 ? "" : "s"} made`),
          ok.length ? h("a", { class: "btn gold", href: `#/material/print?ids=${ok.map(m => m.id).join(",")}` }, `Print all ${ok.length}`) : null),
        h("div", { class: "mt-rows" }, ok.map(m => h("a", { class: "mt-row", href: `#/material/${m.id}` }, h("span", { class: "mono" }, m.code), h("span", {}, m.title, " · ", h("span", { class: "small muted" }, `${plNice(m.row.d, { weekday: "short", day: "numeric", month: "short" })} · ${m.count} questions`)),
          m.notes && m.notes.length ? h("span", { class: "pill warn", title: m.notes.join(" ") }, "some levels nearby") : null))),
        bad.length ? h("div", {}, h("b", { class: "small err" }, `${bad.length} could not be made:`), bad.map(m => h("p", { class: "small", style: "margin:2px 0" }, `${m.row.s} ${plNice(m.row.d)}: ${m.error}`))) : null));
      result.scrollIntoView({ behavior: calm() ? "auto" : "smooth", block: "start" });
    }
    function drawAll() { drawTop(); drawList(); drawSettings(); drawFoot(); show(result); }
    await load();
    show(foot, h("div", { class: "row", style: "align-items:center" }, h("span", { style: "flex:1" }), h("div", { class: "mt-go" }, goErr, goBtn)));
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/material", class: "small" }, "‹ Material & DPP"), h("h1", {}, "DPPs from the Year plan"),
        h("p", { class: "sub" }, "One DPP for each subject on each teaching day of the week, and a revision DPP per subject at the week's end. Each is saved, numbered and ready to print."))),
      h("div", { style: "display:grid;gap:16px" }, card, listCard, setCard, foot, result));
    drawAll();
  }, ["central"]);


  // ---- toppers: institute / zone / campus rank lists, best zone & campus, presence in top N
  async function toppersTab(body, t, embedded) {
    const R = await GET(`/api/tests/${t.id}/toppers`);
    if (!R.students.length) { if (embedded) return; body.append(h("div", { class: "card" }, h("p", { class: "empty" }, "No marks yet. Toppers appear once sheets are read or online tests are submitted."))); return; }
    const role = state.me.role;
    const subj = R.subjects.length > 1 ? R.subjects : [];
    const nice = s => s.charAt(0) + s.slice(1).toLowerCase();
    let topN = 20, within = role === "central" ? "institute" : role === "zone" ? "zone" : "campus";
    const minN = 5; // groups smaller than this are not called "best"
    const bestBy = list => list.filter(x => x.n >= minN).sort((a, b) => b.avg_pct - a.avg_pct)[0] || list.slice().sort((a, b) => b.avg_pct - a.avg_pct)[0];
    const mostIn = (list, c) => list.slice().sort((a, b) => (b.top[c] || 0) - (a.top[c] || 0) || b.avg_pct - a.avg_pct)[0];
    const bz = R.zones.length ? bestBy(R.zones) : null, bc = R.campuses.length ? bestBy(R.campuses) : null, mc = R.campuses.length ? mostIn(R.campuses, 100) : null;
    const tiles = h("div", { class: "stats" },
      h("div", { class: "stat gold" }, h("b", {}, R.students[0].name || R.students[0].roll), h("span", {}, `Rank 1 · ${R.students[0].total}/${R.max} · ${R.students[0].campus}`)),
      h("div", { class: "stat" }, h("b", {}, R.appeared), h("span", {}, "Students ranked in this test")),
      bz ? h("div", { class: "stat ok" }, h("b", { style: "font-size:20px" }, bz.name), h("span", {}, `Top ${LB.zone} · average ${bz.avg_pct}%`)) : null,
      bc ? h("div", { class: "stat ok" }, h("b", { style: "font-size:20px" }, bc.name), h("span", {}, `Top ${LB.campus} · average ${bc.avg_pct}%`)) : null,
      mc && (mc.top[100] || 0) ? h("div", { class: "stat" }, h("b", { style: "font-size:20px" }, mc.name), h("span", {}, `Most students in top 100 (${mc.top[100]})`)) : null);
    // presence tables
    const presence = (title, list, isCampus) => {
      let sortKey = 100;
      const tb = h("tbody");
      const draw = () => {
        const rows = list.slice().sort((a, b) => sortKey === "avg" ? b.avg_pct - a.avg_pct : (b.top[sortKey] || 0) - (a.top[sortKey] || 0) || b.avg_pct - a.avg_pct);
        show(tb, rows.map((x, i) => h("tr", {}, h("td", { class: "num" }, i + 1), h("td", {}, h("b", {}, x.name), isCampus && x.zone ? h("div", { class: "small muted" }, x.zone) : null),
          h("td", { class: "num" }, x.n), ...R.cuts.map(c => h("td", { class: "num" }, x.top[c] ? h("b", {}, x.top[c]) : h("span", { class: "muted" }, "0"))),
          h("td", { class: "num" }, `${x.avg_pct}%`), ...(R.subjects.length > 1 ? R.subjects.map(k => h("td", { class: "num" }, (x.subjects || {})[k] ?? "—")) : []), h("td", { class: "small" }, x.best ? `#${x.best.rank} ${x.best.name || x.best.roll}` : ""))));
        head.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.k === String(sortKey)));
      };
      const sortBtn = (label, k) => h("button", { class: "link", type: "button", "data-k": k, onclick: () => { sortKey = k; draw(); } }, label);
      const head = h("tr", {}, h("th", { class: "num" }, "#"), h("th", {}, isCampus ? `${LB.Campus}` : `${LB.Zone}`), h("th", { class: "num" }, "Students"),
        ...R.cuts.map(c => h("th", { class: "num" }, sortBtn(`Top ${c}`, c))), h("th", { class: "num" }, sortBtn("Average", "avg")),
        ...(R.subjects.length > 1 ? R.subjects.map(k => h("th", { class: "num" }, `${k[0] + k.slice(1).toLowerCase()} avg`)) : []), h("th", {}, "Best rank"));
      draw();
      return h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, title), h("span", { class: "small muted" }, "How many of each one's students are in the institute's top 20 / 50 / 100 / 500. Click a heading to sort.")),
        h("div", { class: "tablebox" }, h("table", { class: "top-table" }, h("thead", {}, head), tb)));
    };
    // rank lists
    const listBox = h("div", { class: "card" });
    const rowsFor = (list, rankKey) => list.map(s => h("tr", { class: s.rank <= 3 && rankKey === "rank" ? "podium" : "" }, h("td", { class: "num" }, h("b", {}, s[rankKey])),
      rankKey !== "rank" ? h("td", { class: "num muted" }, s.rank) : null, h("td", { class: "mono" }, s.roll), h("td", {}, s.name),
      h("td", {}, s.campus, h("div", { class: "small muted" }, [s.batch, role === "central" ? s.zone : ""].filter(Boolean).join(" · "))),
      ...subj.map(k => h("td", { class: "num" }, (s.subjects || {})[k] ?? "")), h("td", { class: "num" }, h("b", {}, s.total)), h("td", { class: "num" }, `${s.pct}%`)));
    const thead = rankKey => h("thead", {}, h("tr", {}, h("th", { class: "num" }, rankKey === "rank" ? "Rank" : within === "zone" ? `${LB.Zone} rank` : `${LB.Campus} rank`),
      rankKey !== "rank" ? h("th", { class: "num" }, "Institute rank") : null, h("th", {}, "Roll"), h("th", {}, "Name"), h("th", {}, `${LB.Campus}`),
      ...subj.map(k => h("th", { class: "num" }, nice(k))), h("th", { class: "num" }, `Marks /${R.max}`), h("th", { class: "num" }, "%")));
    const groupsOf = key => { const m = new Map(); for (const s of R.students) { const k = s[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(s); } return [...m.values()]; };
    const withLocalRank = list => { let prev = null, r = 0; return list.map((s, i) => { if (!prev || s.total !== prev.total) r = i + 1; prev = s; return { ...s, local: r }; }); };
    let current = [];
    function drawList() {
      const nSel = h("select", { id: "top-n", "aria-label": "How many" }, [20, 50, 100, 500, 0].map(n => h("option", { value: n, selected: n === topN }, n ? `Top ${n}` : "Everyone")));
      nSel.onchange = () => { topN = +nSel.value; drawList(); };
      const wSel = h("select", { id: "top-within", "aria-label": "List" }, [...(role === "central" ? [["institute", "Whole institute"], ["zone", `Each ${LB.zone}`]] : role === "zone" ? [["institute", `Institute ranks (my ${LB.zone})`], ["zone", `My ${LB.zone}`]] : [["institute", `Institute ranks (my ${LB.campus})`]]),
        ...(role !== "campus" ? [["campus", `Each ${LB.campus}`]] : [["campus", `My ${LB.campus}`]])].map(([v, l]) => h("option", { value: v, selected: v === within }, l)));
      wSel.onchange = () => { within = wSel.value; drawList(); };
      const blocks = [];
      current = [];
      if (within === "institute") {
        const list = R.students.filter(s => !topN || s.rank <= topN);
        current = list.map(s => ({ ...s, list: "Institute" }));
        blocks.push(h("div", { class: "tablebox" }, h("table", { class: "top-table" }, thead("rank"), h("tbody", {}, rowsFor(list, "rank")))));
        if (!list.length) blocks.push(h("p", { class: "empty" }, "None of your students are in this list."));
      } else {
        const key = within === "zone" ? "zone_id" : "campus_id";
        for (const g of groupsOf(key).sort((a, b) => (within === "zone" ? a[0].zone : a[0].campus).localeCompare(within === "zone" ? b[0].zone : b[0].campus))) {
          const ranked = withLocalRank(g).filter(s => !topN || s.local <= topN);
          const label = within === "zone" ? g[0].zone : g[0].campus;
          current.push(...ranked.map(s => ({ ...s, list: label })));
          blocks.push(h("h3", { class: "top-h" }, !topN || g.length <= topN ? `${label} · all ${g.length} students` : `${label} · top ${topN} of ${g.length}`),
            h("div", { class: "tablebox" }, h("table", { class: "top-table" }, thead("local"), h("tbody", {}, rowsFor(ranked, "local")))));
        }
      }
      show(listBox, h("div", { class: "head" }, h("h2", {}, "Rank list"), h("div", { class: "row", style: "align-items:center" }, nSel, wSel,
        h("button", { class: "btn ghost small shrink", type: "button", onclick: download }, "Download Excel"))),
        h("p", { class: "small muted", style: "margin:0" }, "Students with equal marks share a rank. Ranks are among everyone who wrote this test."), blocks);
    }
    async function download() {
      await need("xlsx");
      const rows = current.map(s => ({ List: s.list, Rank: s.local ?? s.rank, "Institute rank": s.rank, Roll: s.roll, Name: s.name, Zone: s.zone, Campus: s.campus, Batch: s.batch,
        ...Object.fromEntries(subj.map(k => [nice(k), (s.subjects || {})[k] ?? ""])), Marks: s.total, "Out of": R.max, Percent: s.pct, Correct: s.correct, Wrong: s.wrong }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Rank list");
      const pres = list => list.map(x => ({ Name: x.name, ...(x.zone ? { Zone: x.zone } : {}), Students: x.n, ...Object.fromEntries(R.cuts.map(c => [`Top ${c}`, x.top[c] || 0])), "Average %": x.avg_pct, ...Object.fromEntries((R.subjects.length > 1 ? R.subjects : []).map(k => [`${k} avg`, (x.subjects || {})[k] ?? ""])), "Best rank": x.best ? x.best.rank : "" }));
      if (R.campuses.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pres(R.campuses)), `${LB.Campuses}`);
      if (R.zones.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pres(R.zones)), `${LB.Zones}`);
      XLSX.writeFile(wb, `${R.test.code}-toppers.xlsx`);
    }
    drawList();
    body.append(...[tiles, R.zones.length > 1 ? presence(`${LB.Zones} in the top lists`, R.zones, false) : null, R.campuses.length > 1 ? presence(`${LB.Campuses} in the top lists`, R.campuses, true) : null, listBox].filter(Boolean));
  }

  // ---- questions: pick from the bank, section by section
  const SEC_QTYPE = { single: "single", multi: "multi", integer: "integer", decimal: "decimal|integer" };
  const nOf = (n, w) => `${n} ${n === 1 ? w : w + "s"}`;
  const titleCase = s => s.charAt(0) + s.slice(1).toLowerCase();
  function wideModal(build) {
    const close = modal(build);
    const card = $("#modal .modal-card"), m = $("#modal");
    card.classList.add("wide");
    const obs = new MutationObserver(() => { if (m.hidden) { card.classList.remove("wide"); obs.disconnect(); } });
    obs.observe(m, { attributes: true, attributeFilter: ["hidden"] });
    return close;
  }
  async function questionsTab(body, t, layout) {
    const idx = O.questionIndex(layout);
    let links = {}, info = {};
    const setLinked = linked => { links = {}; info = {}; linked.forEach(l => { links[l.qno] = l.id; info[l.id] = l; }); };
    setLinked(t.linked);
    const secs = layout.sections.map((sec, si) => ({ sec, si, qnos: idx.filter(x => x.si === si).map(x => x.qno) }));
    const summary = h("div", { class: "card" }), wrap = h("div", { style: "display:grid;gap:16px" });
    async function save(next) {
      await PUT(`/api/tests/${t.id}/questions`, { links: next });
      const fresh = await GET(`/api/tests/${t.id}`); t.linked = fresh.linked; t.answer_key = fresh.answer_key; setLinked(fresh.linked);
      draw();
    }
    const used = () => Object.values(links);
    function draw() {
      const n = Object.keys(links).length;
      show(summary, h("div", { class: "head" }, h("div", {}, h("h2", {}, t.paper_only ? "Questions for this paper" : "Questions for this test"),
        h("p", { class: "small muted", style: "margin:0" }, t.paper_only ? "Pick questions for each section from the question bank, or generate the whole paper. Their answers go into the answer key automatically. Then download the paper with its answer key and solutions."
          : "Pick questions for each section from the question bank. Their answers go into the answer key automatically, and students see each question with its solution in their results.")),
        h("div", { class: "row" }, h("span", { class: "pill " + (n === idx.length ? "ok" : "warn") }, `${n} of ${idx.length} picked`),
          h("a", { class: "btn gold small", href: `#/tests/${t.id}/generate` }, "Generate paper"),
          h("a", { class: "btn ghost small", href: `#/tests/${t.id}/import` }, "Import paper from PDF"), n ? h("a", { class: (t.paper_only ? "btn gold small" : "btn ghost small"), href: `#/print/${t.id}` }, t.paper_only ? "Download paper" : "Print paper") : null)),
        !n ? h("div", { class: "ap-hint" }, h("div", {}, h("b", {}, "Make this paper in one go"), h("p", { class: "small", style: "margin:2px 0 0" }, "Choose chapters or subtopics for each subject and how many questions of each level (1 to 5). The portal picks from the bank and makes fresh generator versions, and you check every question before saving.")),
          h("a", { class: "btn gold", href: `#/tests/${t.id}/generate` }, "Generate paper")) : null,
        t.mode && t.mode !== "omr" && n < idx.length ? h("p", { class: "err small", style: "margin:0" }, "This is an online test: students can start it only after every question number has a question.") : null);
      show(wrap, secs.map(s => sectionCard(s)));
    }
    function sectionCard(s) {
      const picked = s.qnos.filter(q => links[q]).length;
      const rows = [];
      let gap = [];
      const flush = () => { if (gap.length) { rows.push(h("div", { class: "slot empty" }, gap.length === 1 ? `Q${gap[0]} not picked yet` : `Q${gap[0]}–Q${gap[gap.length - 1]} not picked yet`)); gap = []; } };
      for (const qno of s.qnos) {
        const id = links[qno];
        if (!id) { gap.push(qno); continue; }
        flush();
        const q = info[id] || {};
        rows.push(h("div", { class: "slot" }, h("b", { class: "mono" }, `Q${qno}`),
          h("div", { class: "slot-main" }, h("div", { class: "slot-text" }, q.fmt === "html" ? plainText(q.text, 150) : (q.text || "").slice(0, 150)), h("div", { class: "small muted" }, [q.chapter, `Answer ${q.answer}`, `ID ${id}`].filter(Boolean).join(" · "))),
          h("button", { class: "btn ghost small shrink", type: "button", onclick: () => viewQuestion(id, s.qnos.map(x => links[x]).filter(Boolean)) }, "View"),
          h("button", { class: "btn danger small shrink", type: "button", onclick: async () => { const next = { ...links }; delete next[qno]; try { await save(next); toast(`Removed from Q${qno}`); } catch (x) { toast(x.message); } } }, "Remove")));
      }
      flush();
      const full = picked === s.qnos.length;
      return h("div", { class: "card" },
        h("div", { class: "head" }, h("div", {}, h("h2", {}, s.sec.name), h("p", { class: "small muted", style: "margin:0" }, `Q${s.qnos[0]}–Q${s.qnos[s.qnos.length - 1]} · ${picked} of ${s.qnos.length} picked`)),
          h("div", { class: "row" }, picked ? h("button", { class: "btn ghost small", type: "button", onclick: () => confirmBox(`Remove all ${picked} questions from ${s.sec.name}?`, "Remove all", async () => {
            const next = { ...links }; s.qnos.forEach(q => delete next[q]); try { await save(next); } catch (x) { toast(x.message); } }) }, "Clear section") : null,
            h("button", { class: "btn gold small", type: "button", disabled: full, onclick: () => picker(s) }, full ? "Section full" : "Pick from bank"))),
        h("div", { class: "slots" }, rows));
    }
    // the bank, filtered to this section's subject and question type, with Add buttons
    function picker(s) {
      const subject = s.sec.subject.toLowerCase(), qtype = SEC_QTYPE[s.sec.qtype];
      const chap = h("select", { "aria-label": "Chapter", id: "pk-chapter" }), yr = h("select", { "aria-label": "Year", id: "pk-year" });
      const ptopic = h("select", { "aria-label": "Subtopic", id: "pk-topic", hidden: true });
      const dif = h("select", { "aria-label": "Level", id: "pk-level" }, h("option", { value: "" }, "Any level"), QLEVELS.map(d => h("option", {}, d)));
      const pyq = h("select", { "aria-label": "Past-year questions", id: "pk-pyq" }, h("option", { value: "" }, "All questions"), h("option", { value: "1" }, "Past-year only"), h("option", { value: "0" }, "Practice only"));
      const q = h("input", { placeholder: "Search words or exam (e.g. 2023)", "aria-label": "Search", id: "pk-q" });
      const list = h("div", { class: "qlist" }), pager = h("div", { class: "pager" }), status = h("span", { class: "pill warn shrink" }), count = h("span", { class: "small muted" });
      let page = 0, matching = 0, mode = "bank", usedMap = {}, repeatRows = null;
      const free = () => s.qnos.filter(qn => !links[qn]);
      // questions these batches already had in other papers are hidden unless the switch is turned off
      const hideUsed = h("input", { type: "checkbox", id: "pk-hide-used", checked: true });
      const usedNote = h("span", {});
      const params = () => { const p = new URLSearchParams(Object.entries({ subject, qtype, chapter: chap.value, topic: chap.value ? ptopic.value : "", difficulty: dif.value, year: yr.value, pyq: pyq.value, q: q.value.trim(), unused_for: hideUsed.checked ? t.id : "" }).filter(([, v]) => v)); return p; };
      GET(`/api/tests/${t.id}/used`).then(r => { usedMap = r.used || {}; const n = Object.keys(usedMap).length;
        usedNote.textContent = r.papers ? `Hide questions these batches already had (${n} in ${nOf(r.papers, "earlier paper")})` : "Hide questions these batches already had (no earlier papers yet)"; }).catch(() => {});
      hideUsed.onchange = () => load(false);
      // second view: repeat questions from earlier papers that many of these students got wrong or skipped
      const repSort = h("select", { "aria-label": "Sort", id: "pk-rep-sort" }, [["both", "Most wrong + skipped"], ["wrong", "Most wrong"], ["blank", "Most skipped"]].map(([v, l]) => h("option", { value: v }, l)));
      const repMin = h("select", { "aria-label": "At least", id: "pk-rep-min" }, [[0, "Any"], [30, "30% or more missed"], [50, "50% or more missed"], [70, "70% or more missed"]].map(([v, l]) => h("option", { value: v }, l)));
      // a question written by only one or two students says little; by default only those written by 5 or more count
      const repN = h("select", { "aria-label": "Students", id: "pk-rep-n" }, [[5, "Written by 5+ students"], [20, "Written by 20+ students"], [1, "Any number of students"]].map(([v, l]) => h("option", { value: v }, l)));
      repSort.onchange = repMin.onchange = repN.onchange = () => drawRepeat();
      const bankBar = h("div", { style: "display:grid;gap:10px" }), repBar = h("div", { class: "row", hidden: true }, repSort, repMin, repN);
      const modeSeg = h("div", { class: "seg", role: "group", "aria-label": "Where to pick from" });
      const drawMode = () => {
        modeSeg.replaceChildren(...[["bank", "Question bank"], ["repeat", "Repeat from earlier papers"], ["tpl", "Question generator"]].map(([k, l]) => h("button", { type: "button", class: mode === k ? "on" : "", "aria-pressed": String(mode === k), onclick: () => { mode = k; drawMode(); mode === "bank" ? load(false) : mode === "repeat" ? loadRepeat() : loadTpl(); } }, l)));
        bankBar.hidden = mode !== "bank"; repBar.hidden = mode !== "repeat"; tplBar.hidden = mode !== "tpl"; pager.hidden = mode !== "bank" || pager.hidden; fillBtn.hidden = mode !== "bank";
      };
      // third view: generators for this subject and question type, 10 to a page, narrowed by chapter, subtopic, level and words;
      // each Add makes a version with numbers these batches have not had
      const tChap = h("select", { "aria-label": "Generator chapter", id: "pk-tpl-chapter" }), tTopic = h("select", { "aria-label": "Generator subtopic", id: "pk-tpl-topic", hidden: true });
      const tDif = h("select", { "aria-label": "Generator level", id: "pk-tpl-level" }, h("option", { value: "" }, "Any level"), QLEVELS.map(d => h("option", {}, d)));
      const tq = h("input", { placeholder: "Search generator names or words", "aria-label": "Search generators", id: "pk-tpl-q" });
      const tplBar = h("div", { style: "display:grid;gap:10px", hidden: true }, h("div", { class: "row" }, tChap, tTopic, tDif), tq);
      let tplPage = 0, tplSeq = 0;
      [tDif, tTopic].forEach(x => (x.onchange = () => { tplPage = 0; loadTpl(); }));
      tChap.onchange = () => { tTopic.value = ""; tplPage = 0; loadTpl(); };
      let ttm; tq.oninput = () => { clearTimeout(ttm); ttm = setTimeout(() => { tplPage = 0; loadTpl(); }, 300); };
      async function loadTpl() {
        const seq = ++tplSeq;
        show(list, h("p", { class: "muted small" }, "Loading generators…")); count.textContent = ""; pager.hidden = true;
        try {
          await need("tpl");
          const p = Object.entries({ subject, qtype, chapter: tChap.value, topic: tChap.value ? tTopic.value : "", difficulty: tDif.value, q: tq.value.trim() }).filter(([, v]) => v);
          const r = await GET("/api/templates?" + new URLSearchParams([...p, ["limit", 10], ["offset", tplPage * 10]]));
          if (seq !== tplSeq || mode !== "tpl") return; // a newer choice or another view took over
          const fill = (sel, first, vals) => { const v = sel.value; sel.replaceChildren(h("option", { value: "" }, first), ...vals.map(([val, label]) => h("option", { value: val, selected: val === v }, label))); };
          fill(tChap, "All chapters", r.facets.chapters.map(c => [c.chapter, `${c.chapter} (${c.n})`]));
          fill(tTopic, "All subtopics", r.facets.topics.map(x => [x.topic || "-", `${x.topic || "No subtopic"} (${x.n})`]));
          tTopic.hidden = !tChap.value || !r.facets.topics.length;
          const shown = r.rows.length ? `showing ${tplPage * 10 + 1}–${tplPage * 10 + r.rows.length}` : "";
          count.textContent = r.matching ? `${r.matching} generator${r.matching === 1 ? "" : "s"} · ${shown}` : "";
          show(list, r.rows.length ? r.rows.map(tp => {
            const b = h("button", { class: "btn gold small", type: "button" }, "Add a version");
            b.onclick = async () => {
              const slot = free()[0]; if (!slot) { toast("This section is full."); return; }
              b.disabled = true; b.textContent = "Making…";
              try { const m = await POST(`/api/templates/${tp.id}/make`, { count: 1, test_id: t.id }); await save({ ...links, [slot]: m.ids[0] }); syncStatus();
                b.disabled = false; b.textContent = `Added as Q${slot} · add another`; }
              catch (e) { toast(e.message); b.disabled = false; b.textContent = "Add a version"; }
            };
            return h("article", { class: "qc" }, h("div", { class: "qc-head" }, h("b", {}, tp.title), h("span", { class: "small muted qc-meta" }, [tp.chapter, tp.topic, tp.difficulty].filter(Boolean).join(" · "))),
              h("p", { class: "small muted", style: "margin:0" }, `${tplCount(tp.variety, tp.variety_sets, tp.variety_forms)} versions possible · used in ${tp.papers} paper${tp.papers === 1 ? "" : "s"}. A sample (the added one gets its own numbers):`),
              tplSample(tp.spec, tp.image), h("div", { class: "qc-foot" }, h("span", { style: "flex:1" }), b));
          }) : r.facets.chapters.length ? h("p", { class: "empty" }, "No generators match these filters.")
            : h("p", { class: "empty" }, h("span", {}, `No ${titleCase(s.sec.subject)} generators of this question type yet. `), h("a", { href: "#/templates" }, "Add some")));
          const pages = Math.max(1, Math.ceil((r.matching || 0) / 10));
          show(pager, h("button", { class: "btn ghost small", type: "button", disabled: tplPage === 0, onclick: () => { tplPage--; loadTpl(); } }, "‹ Previous"),
            h("span", { class: "small" }, `Page ${tplPage + 1} of ${pages}`),
            h("button", { class: "btn ghost small", type: "button", disabled: tplPage >= pages - 1, onclick: () => { tplPage++; loadTpl(); } }, "Next ›"));
          pager.hidden = pages < 2;
          list.closest(".modal-card") && (list.closest(".modal-card").scrollTop = 0);
        } catch (e) { if (seq === tplSeq) show(list, h("p", { class: "err" }, e.message)); }
      }
      async function loadRepeat() {
        show(list, h("p", { class: "muted small" }, "Collecting earlier papers…")); count.textContent = "";
        try { const r = await GET(`/api/tests/${t.id}/repeat?` + new URLSearchParams({ subject, qtype })); repeatRows = r; drawRepeat(); }
        catch (e) { show(list, h("p", { class: "err" }, e.message)); }
      }
      function drawRepeat() {
        if (!repeatRows) return;
        const key = { both: x => x.stats.wrong_pct + x.stats.blank_pct, wrong: x => x.stats.wrong_pct, blank: x => x.stats.blank_pct }[repSort.value];
        const rows = repeatRows.rows.filter(x => x.stats.n >= Number(repN.value) && x.stats.wrong_pct + x.stats.blank_pct >= Number(repMin.value)).sort((a, b) => key(b) - key(a) || b.stats.n - a.stats.n);
        count.textContent = rows.length ? `${rows.length} question${rows.length === 1 ? "" : "s"} from ${nOf(repeatRows.papers.length, "earlier paper")}` : "";
        pager.hidden = true;
        show(list, rows.length ? rows.slice(0, 100).map((x, i) => h("div", { class: "rep-item" },
            h("div", { class: "rep-stats small" },
              h("span", { class: "rep-bar", title: `${x.stats.right} right · ${x.stats.wrong} wrong · ${x.stats.blank} skipped${x.stats.partial ? ` · ${x.stats.partial} partly right` : ""}` },
                h("i", { class: "r", style: `width:${Math.round(x.stats.right / x.stats.n * 100)}%` }), h("i", { class: "p", style: `width:${Math.round(x.stats.partial / x.stats.n * 100)}%` }),
                h("i", { class: "w", style: `width:${x.stats.wrong_pct}%` }), h("i", { class: "b", style: `width:${x.stats.blank_pct}%` })),
              h("b", { class: "bad-t" }, `${x.stats.wrong_pct}% wrong`), " · ", h("b", { class: "warn-t" }, `${x.stats.blank_pct}% skipped`),
              ` · ${nOf(x.stats.n, "student")} · was ${x.stats.papers.join(", ")}`),
            questionCard(x, i + 1, [], actions)))
          : h("p", { class: "empty" }, repeatRows.papers.length ? `No ${titleCase(s.sec.subject)} ${QT[s.sec.qtype].toLowerCase()} questions from earlier papers with these choices (try "Any number of students"). Earlier papers count here only if their questions were picked from the bank and results are uploaded.`
            : "These batches have no earlier papers yet."));
      }
      const syncStatus = () => { const f = free().length; status.textContent = f ? `${s.qnos.length - f} of ${s.qnos.length} picked · ${f} to go` : `All ${s.qnos.length} picked`; status.className = "pill shrink " + (f ? "warn" : "ok"); fillBtn.disabled = !f; fillBtn.textContent = f ? `Fill the remaining ${f} at random` : "Section full"; };
      async function add(x, btn) {
        const slot = free()[0]; if (!slot) { toast("This section is full."); return; }
        btn.disabled = true; btn.textContent = "Adding…";
        try { await save({ ...links, [slot]: x.id }); btn.textContent = `Added as Q${slot}`; btn.className = "btn ghost small"; syncStatus(); }
        catch (e) { toast(e.message); btn.disabled = false; btn.textContent = "Add"; }
      }
      const actions = x => {
        const at = Object.entries(links).find(([, id]) => id === x.id);
        if (at) return h("span", { class: "pill ok" }, `In this test as Q${at[0]}`);
        const b = h("button", { class: "btn gold small", type: "button" }, "Add");
        b.onclick = () => add(x, b);
        const was = usedMap[x.id];
        return was && mode === "bank" ? h("span", { class: "row shrink", style: "gap:8px;align-items:center" }, h("span", { class: "pill warn", title: "These batches already had this question" }, `Used in ${was.join(", ")}`), b) : b;
      };
      async function load(keep) {
        if (!keep) page = 0;
        const p = params(); p.set("full", "1"); p.set("limit", 10); p.set("offset", page * 10);
        const r = await GET("/api/questions?" + p);
        const fill = (sel, first, vals) => { const v = sel.value; sel.replaceChildren(h("option", { value: "" }, first), ...vals.map(x => h("option", { value: x, selected: String(x) === v }, x))); };
        fill(chap, "All chapters", [...new Set(r.facets.chapters.filter(c => c.subject.toLowerCase() === subject).map(c => c.chapter))]);
        const tps = chap.value ? [...new Set((r.facets.topics || []).filter(x => x.chapter === chap.value && x.subject.toLowerCase() === subject).map(x => x.topic))] : [];
        fill(ptopic, "All subtopics", tps); ptopic.hidden = !tps.length;
        fill(yr, "Any year", r.facets.years);
        matching = r.matching;
        count.textContent = matching ? `${matching} matching · showing ${page * 10 + 1}–${page * 10 + r.rows.length}` : "";
        show(list, r.rows.length ? r.rows.map((x, i) => questionCard(x, page * 10 + i + 1, [], actions))
          : h("p", { class: "empty" }, r.total ? `No ${titleCase(s.sec.subject)} ${QT[s.sec.qtype].toLowerCase()} questions match these filters.` : "The question bank is empty."));
        const pages = Math.max(1, Math.ceil(matching / 10));
        show(pager, h("button", { class: "btn ghost small", type: "button", disabled: page === 0, onclick: () => { page--; load(true); } }, "‹ Previous"),
          h("span", { class: "small" }, `Page ${page + 1} of ${pages}`),
          h("button", { class: "btn ghost small", type: "button", disabled: page >= pages - 1, onclick: () => { page++; load(true); } }, "Next ›"));
        pager.hidden = pages < 2;
        list.parentElement && (list.closest(".modal-card").scrollTop = 0);
      }
      const fillBtn = h("button", { class: "btn ghost small", type: "button", onclick: async () => {
        const slots = free(); if (!slots.length) return;
        const p = params(); p.set("order", "random"); p.set("limit", slots.length); p.set("unused_for", t.id); if (used().length) p.set("exclude", used().join(","));
        fillBtn.disabled = true;
        try {
          const r = await GET("/api/questions?" + p);
          if (!r.rows.length) { toast("No more questions match these filters."); syncStatus(); return; }
          const next = { ...links }; r.rows.forEach((x, i) => (next[slots[i]] = x.id));
          await save(next); toast(`Added ${r.rows.length} question${r.rows.length === 1 ? "" : "s"}`); syncStatus(); load(true);
        } catch (x) { toast(x.message); syncStatus(); }
      } });
      [dif, yr, pyq, ptopic].forEach(x => (x.onchange = () => load(false)));
      chap.onchange = () => { ptopic.value = ""; load(false); };
      let tm; q.oninput = () => { clearTimeout(tm); tm = setTimeout(() => load(false), 300); };
      wideModal((b, close) => {
        b.append(h("div", { class: "picker" },
          h("div", { class: "qv-head" }, h("b", {}, `Pick for ${s.sec.name}`), h("span", { class: "small" }), h("button", { class: "btn ghost small shrink", type: "button", "aria-label": "Close", onclick: close }, "✕")),
          h("p", { class: "small muted", style: "margin:0" }, `Showing ${titleCase(s.sec.subject)} questions of type “${QT[s.sec.qtype]}”${s.sec.qtype === "decimal" ? " (and integer)" : ""}. Each Add fills the next free question number.`),
          modeSeg,
          (bankBar.append(h("div", { class: "row" }, chap, ptopic, dif, yr, pyq), q, h("label", { class: "chk-line small" }, hideUsed, usedNote)), bankBar), repBar, tplBar,
          h("div", { class: "row", style: "align-items:center" }, status, count, h("span", { class: "shrink" }, fillBtn)),
          list, pager, h("div", { class: "qv-foot" }, h("span", { style: "flex:1" }), h("button", { class: "btn small", type: "button", onclick: close }, "Done"))));
        drawMode(); syncStatus(); load(false);
      });
    }
    draw();
    body.append(summary, wrap);
  }

  // ---- paper creator: choose chapters or subtopics per subject and a count for each of the 5 levels per section; the portal fills the paper
  const AP_TYPES = { single: ["single"], multi: ["multi"], integer: ["integer"], decimal: ["decimal", "integer"] };
  const AP_GTYPES = { single: ["single"], multi: [], integer: ["integer"], decimal: ["decimal", "integer"] };
  // percentages for levels 1 to 5
  const AP_SPLITS = [["JEE Main", [20, 50, 30, 0, 0]], ["JEE Main, harder", [10, 40, 50, 0, 0]], ["Mixed Main and Advanced", [10, 30, 30, 20, 10]], ["JEE Advanced", [0, 10, 30, 40, 20]], ["JEE Advanced, harder", [0, 0, 20, 50, 30]], ["Foundation practice", [50, 40, 10, 0, 0]]];
  const apZero = () => Object.fromEntries(QLEVELS.map(l => [l, 0]));
  // round each level, then give what is left over to the largest share so the total is exact
  const apSplit = (n, p) => { const o = apZero(); QLEVELS.forEach((l, i) => (o[l] = Math.floor(n * p[i] / 100))); let left = n - QLEVELS.reduce((a, l) => a + o[l], 0);
    const order = QLEVELS.map((l, i) => [l, n * p[i] / 100 - o[l], p[i]]).sort((a, b) => b[1] - a[1] || b[2] - a[2]); for (let i = 0; left > 0; i = (i + 1) % order.length) if (order[i][2] > 0) { o[order[i][0]]++; left--; } return o; };
  const LV_SHORT = Object.fromEntries(QLEVELS.map((l, i) => [l, "L" + (i + 1)]));
  async function autoPaperPage(view, t) {
    const layout = O.getLayout(t.sheet);
    const head = h("div", { class: "head" }, h("div", {}, h("a", { href: `#/tests/${t.id}/questions` }, "‹ Questions"), h("h1", {}, "Generate paper"),
      h("p", { class: "sub" }, `${t.name} · ${t.code} · ${t.sheet_title} · ${t.questions} questions`)));
    const body = h("div", { style: "display:grid;gap:16px" });
    show(view, head, body);
    show(body, skeleton());
    const q = { bank: "", pyq: "" };
    let info = await GET(`/api/tests/${t.id}/autopaper`);
    const picked = info.sections.reduce((a, s) => a + s.picked, 0);
    // ---- choices
    const bp = info.blueprint || {};
    const st = { source: bp.source || "mix", gen_share: bp.gen_share != null ? bp.gen_share : 30, bank: bp.bank || "", pyq: bp.pyq || "", skip_used: bp.skip_used !== false,
      mode: picked && picked < t.questions ? (bp.mode || "fill") : "replace", order: bp.order || "mixed", split: 0, levels: {} };
    q.bank = st.bank; q.pyq = st.pyq;
    // chosen: "subject\u0001chapter" -> "all" | Set of subtopics
    const chosen = new Map();
    const ck = (s, c) => `${s.toLowerCase()}\u0001${c}`;
    function loadScopes(list) {
      chosen.clear();
      for (const c of list || []) { const k = ck(c.subject, c.chapter); if (!c.topic) chosen.set(k, "all"); else if (chosen.get(k) !== "all") { const s = chosen.get(k) || new Set(); s.add(c.topic); chosen.set(k, s); } }
    }
    loadScopes(bp.scopes);
    const target = s => (st.mode === "fill" ? s.qnos.length - s.picked : s.qnos.length);
    const resetLevels = () => info.sections.forEach(s => (st.levels[s.si] = apSplit(target(s), AP_SPLITS[st.split][1])));
    resetLevels();
    if (bp.levels) info.sections.forEach(s => { const l = bp.levels[s.si]; if (l && QLEVELS.reduce((a, x) => a + (l[x] || 0), 0) === target(s)) st.levels[s.si] = { ...l }; });
    // subjects: a section's own subject when the bank has it; a mixed section (EAPCET) offers every subject
    const SUBJ = { maths: "mathematics", math: "mathematics", botany: "biology", zoology: "biology" }, STANDARD = new Set(["physics", "chemistry", "mathematics", "biology"]);
    const sk = s => { const k = String(s || "").trim().toLowerCase(); return SUBJ[k] || k; };
    const known = new Set(info.subjects.map(sk));
    // a section's own subject, or null for a mixed section (EAPCET) that takes every subject chosen
    const secSubj = s => (known.has(sk(s.subject)) || STANDARD.has(sk(s.subject)) ? sk(s.subject) : null);
    const mixed = info.sections.some(s => !secSubj(s));
    function subjectGroups() {
      const names = new Map();
      for (const r of [...info.bank, ...info.gen]) if (!names.has(sk(r.subject))) names.set(sk(r.subject), r.subject);
      const wanted = mixed ? [...names.keys()] : [...new Set(info.sections.map(secSubj))].filter(s => names.has(s));
      return wanted.map(s => {
        const secs = info.sections.filter(x => !secSubj(x) || secSubj(x) === s);
        const bt = new Set(secs.flatMap(x => AP_TYPES[x.qtype] || [])), gt = new Set(secs.flatMap(x => (x.style ? [] : AP_GTYPES[x.qtype] || [])));
        const ch = new Map();
        const add = (r, kind) => {
          const c = ch.get(r.chapter) || { chapter: r.chapter, b: apZero(), g: apZero(), topics: new Map() };
          const tp = c.topics.get(r.topic) || { topic: r.topic, b: apZero(), g: apZero() };
          const lv = lvOf(r.difficulty);
          c[kind][lv] += r.n; tp[kind][lv] += r.n; if (r.topic) c.topics.set(r.topic, tp); ch.set(r.chapter, c);
        };
        info.bank.forEach(r => sk(r.subject) === s && bt.has(r.qtype) && r.qstyle !== "paragraph" && add(r, "b"));
        info.gen.forEach(r => sk(r.subject) === s && gt.has(r.qtype) && add(r, "g"));
        return { key: s, name: names.get(s), chapters: [...ch.values()].sort((a, b) => a.chapter.localeCompare(b.chapter)) };
      });
    }
    let groups = subjectGroups();
    const sum = o => QLEVELS.reduce((a, l) => a + (Number(o[l]) || 0), 0);
    const countLine = (b, g) => h("span", { class: "ap-counts small" },
      QLEVELS.map(l => h("span", { class: "ap-c lv" + (QLEVELS.indexOf(l) + 1), title: `${lvLabel(l)}: ${b[l]} in the bank${g[l] ? ` + ${g[l]} generators` : ""}` }, `${LV_SHORT[l]} ${b[l]}${g[l] ? `+${g[l]}g` : ""}`)));
    // ---- the page parts
    const srcCard = h("div", { class: "card" }), chapCard = h("div", { class: "card" }), secCard = h("div", { class: "card" }), foot = h("div", { class: "card ap-foot" });
    function drawSource() {
      const seg = (items, val, set) => h("div", { class: "seg", role: "group" }, items.map(([k, l]) => h("button", { type: "button", class: val === k ? "on" : "", "aria-pressed": String(val === k), onclick: () => set(k) }, l)));
      const share = h("select", { "aria-label": "Generator share", onchange: e => { st.gen_share = Number(e.target.value); } },
        [10, 20, 30, 40, 50, 60, 70, 80, 90].map(v => h("option", { value: v, selected: v === st.gen_share }, `${v}% from generators`)));
      const bankSel = h("select", { "aria-label": "Question bank", onchange: async e => { st.bank = e.target.value; await refetch(); } },
        [["", "All banks"], ["main", "JEE Main + Adv"], ["adv", "JEE Advanced (level 4 and 5)"], ["eapcet", "EAPCET"], ["neet", "NEET"], ["portal", "Portal bank"]].map(([v, l]) => h("option", { value: v, selected: v === st.bank }, l)));
      const pyqSel = h("select", { "aria-label": "Past-year questions", onchange: async e => { st.pyq = e.target.value; await refetch(); } },
        [["", "Past-year and practice"], ["1", "Past-year only"], ["0", "Practice only"]].map(([v, l]) => h("option", { value: v, selected: v === st.pyq }, l)));
      const skip = h("input", { type: "checkbox", checked: st.skip_used, onchange: e => (st.skip_used = e.target.checked) });
      const others = info.others.length ? h("select", { "aria-label": "Use choices from another test", onchange: e => { const o = info.others.find(x => String(x.id) === e.target.value); if (o) useBlueprint(o.blueprint); } },
        h("option", { value: "" }, "Start from another test's choices…"), info.others.map(o => h("option", { value: o.id }, `${o.code} · ${o.name}`))) : null;
      show(srcCard, h("div", { class: "head" }, h("h2", {}, "1. Where questions come from"), others),
        h("div", { class: "row", style: "align-items:center" }, seg([["mix", "Bank + generators"], ["bank", "Bank only"], ["gen", "Generators only"]], st.source, k => { st.source = k; drawSource(); drawChapters(); }),
          st.source === "mix" ? share : null),
        h("p", { class: "small muted", style: "margin:0" }, st.source === "bank" ? "Only ready-made questions from the bank." : st.source === "gen" ? "Every question is a fresh generator version. Where no generator fits, a bank question is used and you're told."
          : "Generator versions get numbers these batches haven't had. Where no generator fits, a bank question is used."),
        h("div", { class: "row" }, bankSel, pyqSel),
        h("label", { class: "chk-line small" }, skip, "Skip questions these batches already had in earlier papers"),
        picked ? h("div", { class: "row", style: "align-items:center" }, h("span", { class: "small" }, `${picked} of ${t.questions} already picked:`),
          seg([["fill", "Fill the empty numbers only"], ["replace", "Replace the whole paper"]], st.mode, k => { st.mode = k; resetLevels(); drawSource(); drawSections(); })) : null,
        h("div", { class: "row", style: "align-items:center" }, h("span", { class: "small" }, "Order within a section:"),
          seg([["mixed", "Levels mixed"], ["easyfirst", "Level 1 to level 5"]], st.order, k => { st.order = k; drawSource(); })));
    }
    async function refetch() {
      try { info = await GET(`/api/tests/${t.id}/autopaper?` + new URLSearchParams(Object.entries({ bank: st.bank, pyq: st.pyq }).filter(([, v]) => v))); groups = subjectGroups(); drawChapters(); drawSections(); }
      catch (e) { toast(e.message); }
    }
    function useBlueprint(b) {
      Object.assign(st, { source: b.source || st.source, gen_share: b.gen_share != null ? b.gen_share : st.gen_share, bank: b.bank || "", pyq: b.pyq || "", skip_used: b.skip_used !== false, order: b.order || "mixed" });
      loadScopes(b.scopes);
      if (b.levels) info.sections.forEach(s => { const l = b.levels[s.si]; if (l && QLEVELS.some(x => x in l) && sum(l) === target(s)) st.levels[s.si] = { ...apZero(), ...l }; });
      drawSource(); refetch(); toast("Choices copied. Check them, then Generate.");
    }
    const filters = {}, opened = new Set();
    function drawChapters() {
      const nChosen = chosen.size;
      const scrolls = [...chapCard.querySelectorAll(".ap-chaps")].map(x => x.scrollTop), y = window.scrollY;
      show(chapCard, h("div", { class: "head" }, h("div", {}, h("h2", {}, "2. Chapters and subtopics"),
          h("p", { class: "small muted", style: "margin:0" }, "Tick a chapter for all of it, or open it and tick only some subtopics. L1 to L5 are the levels of the questions in the bank (L4 and L5 are JEE Advanced); “g” are generators.")),
        nChosen ? h("button", { class: "btn ghost small", type: "button", onclick: () => { chosen.clear(); drawChapters(); drawSections(); } }, "Clear all") : null),
        groups.length ? groups.map(g => subjectBox(g)) : h("p", { class: "empty" }, "The question bank has no chapters for this paper's subjects yet."));
      chapCard.querySelectorAll(".ap-chaps").forEach((x, i) => (x.scrollTop = scrolls[i] || 0));
      if (scrolls.length) window.scrollTo(0, y);
    }
    function subjectBox(g) {
      const list = h("div", { class: "ap-chaps" });
      const find = h("input", { placeholder: `Find a ${g.name} chapter`, "aria-label": `Find a ${g.name} chapter`, value: filters[g.key] || "" });
      const nOn = g.chapters.filter(c => chosen.has(ck(g.name, c.chapter))).length;
      const draw = () => {
        const f = (filters[g.key] = find.value.trim().toLowerCase());
        show(list, g.chapters.filter(c => !f || c.chapter.toLowerCase().includes(f) || [...c.topics.keys()].some(x => x.toLowerCase().includes(f))).map(c => chapterRow(g, c)));
      };
      find.oninput = draw; draw();
      return h("div", { class: "ap-subj" }, h("div", { class: "row", style: "align-items:center" }, h("b", {}, g.name), h("span", { class: "pill " + (nOn ? "ok" : "warn") }, nOn ? `${nOn} chapter${nOn === 1 ? "" : "s"} chosen` : "none chosen"),
        h("span", { style: "flex:1" }), find,
        h("button", { class: "btn ghost small", type: "button", onclick: () => { g.chapters.forEach(c => chosen.set(ck(g.name, c.chapter), "all")); drawChapters(); drawSections(); } }, "All"),
        nOn ? h("button", { class: "btn ghost small", type: "button", onclick: () => { g.chapters.forEach(c => chosen.delete(ck(g.name, c.chapter))); drawChapters(); drawSections(); } }, "None") : null), list);
    }
    function chapterRow(g, c) {
      const k = ck(g.name, c.chapter), v = chosen.get(k), tops = [...c.topics.values()].sort((a, b) => a.topic.localeCompare(b.topic));
      const box = h("input", { type: "checkbox", checked: v === "all" || (v instanceof Set && v.size === tops.length && tops.length > 0), "aria-label": c.chapter });
      box.indeterminate = v instanceof Set && v.size > 0 && v.size < tops.length;
      box.onclick = e => e.stopPropagation();
      box.onchange = () => { if (box.checked) chosen.set(k, "all"); else chosen.delete(k); drawChapters(); drawSections(); };
      const det = h("details", { class: "ap-chap" + (v ? " on" : ""), open: opened.has(k) || v instanceof Set || undefined, ontoggle: () => (det.open ? opened.add(k) : opened.delete(k)) },
        h("summary", {}, box, h("span", { class: "ap-name" }, c.chapter), v instanceof Set ? h("span", { class: "pill navy" }, `${v.size} of ${tops.length} subtopics`) : null, countLine(c.b, c.g)),
        tops.length ? h("div", { class: "ap-tops" }, tops.map(tp => {
          const on = v === "all" || (v instanceof Set && v.has(tp.topic));
          const tb = h("input", { type: "checkbox", checked: on, onchange: () => {
            let s = chosen.get(k); s = s === "all" ? new Set(tops.map(x => x.topic)) : s instanceof Set ? s : new Set();
            if (tb.checked) s.add(tp.topic); else s.delete(tp.topic);
            if (!s.size) chosen.delete(k); else if (s.size === tops.length) chosen.set(k, "all"); else chosen.set(k, s);
            drawChapters(); drawSections(); } });
          return h("label", { class: "ap-top" }, tb, h("span", { class: "ap-name" }, tp.topic), countLine(tp.b, tp.g));
        })) : h("p", { class: "small muted", style: "margin:4px 0 0 28px" }, "No subtopics recorded for this chapter."));
      return det;
    }
    function scopes() {
      const out = [];
      for (const g of groups) for (const c of g.chapters) {
        const v = chosen.get(ck(g.name, c.chapter)); if (!v) continue;
        if (v === "all") out.push({ subject: g.name, chapter: c.chapter, topic: "" }); else v.forEach(tp => out.push({ subject: g.name, chapter: c.chapter, topic: tp }));
      }
      return out;
    }
    // how many questions the chosen chapters hold for one section, by level
    function available(s) {
      const own = secSubj(s);
      const out = { b: apZero(), g: apZero() };
      const types = AP_TYPES[s.qtype] || [], gtypes = s.style ? [] : AP_GTYPES[s.qtype] || [];
      const sc = scopes().filter(c => !own || sk(c.subject) === own);
      const has = r => sc.some(c => c.subject.toLowerCase() === r.subject.toLowerCase() && c.chapter === r.chapter && (!c.topic || c.topic === r.topic));
      info.bank.forEach(r => { if (types.includes(r.qtype) && (s.style === "paragraph" ? r.qstyle === "paragraph" : r.qstyle !== "paragraph") && has(r)) out.b[lvOf(r.difficulty)] += r.n; });
      info.gen.forEach(r => { if (gtypes.includes(r.qtype) && has(r)) out.g[lvOf(r.difficulty)] += r.n; });
      return { ...out, any: sc.length > 0 };
    }
    function drawSections() {
      const splitSel = h("select", { "aria-label": "How to spread the levels", onchange: e => { st.split = Number(e.target.value); resetLevels(); drawSections(); } },
        AP_SPLITS.map(([l, p], i) => h("option", { value: i, selected: i === st.split }, `${l}: ${p.join("/")} %`)));
      const rows = info.sections.map(s => {
        const n = target(s), L = st.levels[s.si], a = available(s), tot = sum(L), ok = tot === n;
        const inp = lv => h("input", { type: "number", min: 0, max: n, value: L[lv], class: "ap-num", "aria-label": `${s.name} ${lvLabel(lv)}`, oninput: e => { L[lv] = Math.max(0, Math.round(Number(e.target.value) || 0)); upd(); } });
        const msg = h("span", { class: "small" });
        const upd = () => { const tt = sum(L); msg.className = "small " + (tt === n ? "muted" : "err"); msg.textContent = tt === n ? "" : `adds up to ${tt}, needs ${n}`; checkGo(); };
        const short = QLEVELS.filter(lv => L[lv] > a.b[lv] + (st.source === "bank" ? 0 : a.g[lv] * 50));
        upd();
        return h("tr", { class: n ? "" : "muted" }, h("td", {}, h("b", {}, s.name), h("div", { class: "small muted" }, `Q${s.qnos[0]}–Q${s.qnos[s.qnos.length - 1]}`)), h("td", { class: "num" }, String(n)),
          ...QLEVELS.map(lv => h("td", {}, n ? inp(lv) : "–")),
          h("td", { class: "small" }, !n ? "Already full" : !a.any ? h("span", { class: "err" }, "No chapter chosen for this subject, so it stays as it is") :
            h("span", {}, countLine(a.b, a.g), short.length ? h("div", { class: "warn-t" }, `Few ${short.map(lvLabel).join(", ")} questions here: the paper will borrow from nearby levels.`) : null), msg));
      });
      show(secCard, h("div", { class: "head" }, h("div", {}, h("h2", {}, "3. How many of each level in each section"),
          h("p", { class: "small muted", style: "margin:0" }, "The right-hand column shows what your chosen chapters hold for each section.")), splitSel),
        h("div", { class: "tablebox" }, h("table", { class: "ap-table" }, h("thead", {}, h("tr", {}, h("th", {}, "Section"), h("th", {}, "Questions"), ...QLEVELS.map(l => h("th", { title: lvLabel(l) }, lvLabel(l))), h("th", {}, "In your chapters"))),
          h("tbody", {}, rows))));
      checkGo();
    }
    const goErr = h("span", { class: "err small" });
    const goBtn = h("button", { class: "btn gold", type: "button", onclick: () => generate() }, "Generate paper");
    function checkGo() {
      const sc = scopes();
      const bad = !sc.length ? "Choose at least one chapter." : info.sections.filter(s => target(s) && sum(st.levels[s.si]) !== target(s)).map(s => `${s.name} doesn't add up.`)[0] || "";
      goErr.textContent = bad; goBtn.disabled = !!bad;
    }
    show(foot, h("div", { class: "row", style: "align-items:center" }, goErr, h("span", { style: "flex:1" }), goBtn));
    const choices = h("div", { style: "display:grid;gap:16px" }, srcCard, chapCard, secCard, foot);
    drawSource(); drawChapters(); drawSections();
    show(body, choices);
    // ---- preview
    let draft = null;
    const payload = () => ({ scopes: scopes(), levels: Object.fromEntries(info.sections.map(s => [s.si, st.levels[s.si]])), source: st.source, gen_share: st.gen_share,
      bank: st.bank, pyq: st.pyq, skip_used: st.skip_used, mode: st.mode, order: st.order });
    async function generate() {
      goBtn.disabled = true; goBtn.textContent = "Generating…";
      try { draft = await POST(`/api/tests/${t.id}/autopaper/preview`, payload()); drawPreview(); window.scrollTo(0, 0); return true; }
      catch (e) { goErr.textContent = e.message; toast(e.message); return false; }
      finally { goBtn.textContent = "Generate paper"; checkGo(); }
    }
    function itemCard(it) {
      const x = it.q, sp = splitOptions(x);
      const opts = sp.options.length ? sp.options : x.options || [];
      const swapBtn = h("button", { class: "btn ghost small", type: "button" }, "Swap");
      swapBtn.onclick = async () => {
        swapBtn.disabled = true; swapBtn.textContent = "Finding…";
        try { const n = await POST(`/api/tests/${t.id}/autopaper/swap`, { token: draft.token, qno: it.qno }); Object.assign(it, n); card.replaceWith(itemCard(it)); drawSummary(); }
        catch (e) { toast(e.message); swapBtn.disabled = false; swapBtn.textContent = "Swap"; }
      };
      const moved = it.wanted && it.wanted.level !== it.level;
      const card = h("article", { class: "qc ap-q" },
        h("div", { class: "qc-head" }, h("b", { class: "qc-no" }, `Q${it.qno}`), h("span", { class: "small muted qc-meta" }, [x.chapter, x.topic].filter(Boolean).join(" · ")),
          lvPill(it.level, moved ? " *" : "", moved ? `${lvLabel(it.wanted.level)} was wanted; the chosen chapters ran short` : ""),
          it.kind === "gen" ? h("span", { class: "pill gold-p", title: it.tpl_title }, "Generator") : h("span", { class: "pill navy" }, x.exam ? `${x.exam}${x.year ? " " + x.year : ""}` : "Bank"), swapBtn),
        x.fmt === "html" ? richNode(sp.stem) : plainNode(stemOnly(x) || ""),
        x.image ? h("img", { src: x.image, alt: `Question ${it.qno} figure`, class: "qprev-img" }) : null,
        opts.length ? h("div", { class: "qprev-opts" }, opts.map((o, i) => h("div", { class: "tpl-opt" + (String(x.answer).includes("ABCD"[i]) ? " right" : "") }, h("b", {}, `(${"ABCD"[i]}) `), x.fmt === "html" ? richNode(o) : o))) : null,
        h("div", { class: "small" }, h("b", {}, "Answer: "), String(x.answer).replace(":", " to "), it.kind === "gen" ? h("span", { class: "muted" }, ` · from “${it.tpl_title}”`) : h("span", { class: "muted" }, ` · ID ${it.id}`)),
        x.solution ? (() => { const d = h("details", { class: "qc-sol" }, h("summary", {}, "Solution")); d.addEventListener("toggle", () => { if (d.open && d.children.length === 1) { d.append(x.fmt === "html" ? richNode(x.solution) : plainNode(x.solution)); renderMath(d); } }); return d; })() : null);
      return card;
    }
    const sumBox = h("div", { class: "stats" });
    function drawSummary() {
      const s = draft.slots, c = k => s.filter(k).length;
      show(sumBox, [["Questions", s.length], ["From the bank", c(x => x.kind === "bank")], ["New generator versions", c(x => x.kind === "gen")],
        ...QLEVELS.map(l => [lvLabel(l), c(x => lvOf(x.level) === l)])].map(([l, n]) => h("div", { class: "stat" }, h("b", {}, String(n)), h("span", {}, l))));
    }
    function drawPreview() {
      const bySec = info.sections.map(s => ({ s, items: draft.slots.filter(x => x.si === s.si).sort((a, b) => a.qno - b.qno) })).filter(x => x.items.length);
      const saveBtn = h("button", { class: "btn gold", type: "button" }, "Save to test");
      saveBtn.onclick = async () => {
        saveBtn.disabled = true; saveBtn.textContent = "Saving…";
        try { const r = await POST(`/api/tests/${t.id}/autopaper/save`, { token: draft.token }); toast(`Saved: ${r.linked} questions in the paper${r.generated ? `, ${r.generated} new generator versions` : ""}.`); location.hash = `#/tests/${t.id}/questions`; }
        catch (e) { toast(e.message); saveBtn.disabled = false; saveBtn.textContent = "Save to test"; }
      };
      const back = h("button", { class: "btn ghost", type: "button", onclick: () => { show(body, choices); window.scrollTo(0, 0); } }, "‹ Change choices");
      const again = h("button", { class: "btn ghost", type: "button", onclick: async () => { again.disabled = true; again.textContent = "Generating…"; if (!(await generate())) { again.disabled = false; again.textContent = "Generate again"; } } }, "Generate again");
      drawSummary();
      show(body, h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, "Check the paper"),
          h("p", { class: "small muted", style: "margin:0" }, "Nothing is saved yet. Swap any question for another of the same chapter and level. Save puts the questions into the test and fills the answer key.")),
          h("div", { class: "row" }, back, again, saveBtn)), sumBox,
          draft.notes.length ? h("div", { class: "ap-notes" }, h("b", {}, "Good to know"), h("ul", {}, draft.notes.map(n => h("li", {}, n)))) : null,
          draft.kept.length ? h("p", { class: "small muted", style: "margin:0" }, `${draft.kept.length} question${draft.kept.length === 1 ? "" : "s"} you picked earlier stay as they are.`) : null),
        bySec.map(({ s, items }) => h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, s.name), h("span", { class: "small muted" }, `${items.length} question${items.length === 1 ? "" : "s"}`)),
          h("div", { class: "ap-list" }, items.map(itemCard)))),
        h("div", { class: "card ap-foot" }, h("div", { class: "row" }, back.cloneNode(true), h("span", { style: "flex:1" }), (() => { const b2 = h("button", { class: "btn gold", type: "button", onclick: () => saveBtn.click() }, "Save to test"); return b2; })())));
      // the cloned back button needs its handler again
      body.querySelectorAll(".ap-foot .btn.ghost").forEach(b => (b.onclick = () => { show(body, choices); window.scrollTo(0, 0); }));
    }
  }

  // ---- print sheets
  async function sheetsTab(body, t, layout) {
    const [roster] = await Promise.all([GET(`/api/tests/${t.id}/roster`), need("qrcode", "jspdf")]);
    const byBatch = {};
    roster.forEach(s => (byBatch[s.batch_id] = byBatch[s.batch_id] || []).push(s));
    const rows = Object.entries(byBatch).map(([bid, list]) => h("tr", {},
      h("td", {}, batchFull(Number(bid))), h("td", {}, LEVEL[(batchOf(Number(bid)) || {}).level] || ""), h("td", { class: "num" }, list.length),
      h("td", {}, h("button", { class: "btn small", type: "button", onclick: e => makePdf(e.target, list, `OMR_${t.code}_${(batchOf(Number(bid)) || {}).name || bid}.pdf`) }, "Download PDF"))));
    const blank = h("input", { id: "blank-n", type: "number", min: 1, max: 2000, value: 20, style: "max-width:120px" });
    async function makePdf(btn, list, name) {
      const old = btn.textContent; btn.disabled = true; btn.textContent = "Making PDF…";
      await new Promise(r => setTimeout(r, 30));
      try {
        const doc = SH.sheetsPdf(layout, { code: t.code, name: t.name }, list.map(s => ({ roll: s.roll, name: s.name, paper: "" })));
        download(name, doc.output("blob"));
      } catch (x) { toast(x.message); }
      btn.disabled = false; btn.textContent = old;
    }
    const nPages = O.pageCount(layout);
    const prev = h("div", { class: "sheet-prev", html: SH.sheetSvg(layout, { code: t.code, name: t.name }, roster[0] || {}) });
    [...prev.children].forEach(sv => sv.setAttribute("style", "width:100%;height:auto;display:block;aspect-ratio:210/297;background:#fff;border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,.15)"));
    const twoNote = nPages > 1 ? h("p", { class: "note small" }, h("b", {}, `This paper needs ${nPages} pages per student. `), "Print both sides (double-sided) or staple the pages. When scanning, scan every page — the portal matches the pages of each student by the QR code.") : null;
    body.append(h("div", { class: "grid2" },
      h("div", { class: "card" }, h("h2", {}, "Personalised sheets"),
        h("p", { class: "small" }, "One sheet per student with name, roll number and a QR code, in roll-number order. Print at Actual size on A4."), twoNote,
        roster.length ? h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Batch", "Class", "Students", ""].map(x => h("th", {}, x)))), h("tbody", {}, rows)))
          : h("p", { class: "empty" }, "No students in this test's batches yet."),
        roster.length ? h("div", {}, h("button", { class: "btn gold", type: "button", onclick: e => makePdf(e.target, roster, `OMR_${t.code}_all.pdf`) }, `All ${roster.length} sheets in one PDF`)) : null,
        h("h2", {}, "Blank sheets"), h("p", { class: "small" }, "For students without a printed sheet. They write and bubble their roll number."),
        h("div", { class: "row" }, field("How many", blank), h("button", { class: "btn ghost", type: "button", onclick: e => makePdf(e.target, Array.from({ length: Math.min(2000, +blank.value || 0) }, () => ({})), `OMR_${t.code}_blank.pdf`) }, "Download blank PDF"))),
      h("div", { class: "card" }, h("h3", {}, nPages > 1 ? `Preview (${nPages} pages)` : "Preview"), prev)));
  }

  // ---- upload scans (reads in the browser, then saves answers to the server)
  async function scansTab(body, t, layout) {
    const [roster] = await Promise.all([GET(`/api/tests/${t.id}/roster`), need("jsqr", "jszip", "pdf", "pdfworker")]);
    const rosterRoll = new Map(roster.map(s => [s.roll.replace(/^0+/, ""), s]));
    const st = { pages: [], rows: [], failed: [], reading: false, sel: null, filter: "all" };
    const fileIn = h("input", { id: "scan-files", type: "file", multiple: true, accept: ".zip,.pdf,image/*" });
    const drop = h("div", { class: "drop" }, h("b", {}, "Drop scans here: one ZIP, scanner PDFs or photos"),
      h("p", { class: "small muted" }, "Sheets are read on this computer. Only the answers are sent to the portal when you press Save."),
      h("span", { class: "btn filepick" }, "Choose files", fileIn));
    const track = h("div", { class: "track" }, h("i")), ptext = h("span", { class: "small muted" });
    const prog = h("div", { style: "display:grid;gap:4px", hidden: true }, track, ptext);
    const stats = h("div", { class: "stats" });
    const tb = h("tbody");
    const filters = h("div", { class: "row" });
    const saveBtn = h("button", { class: "btn gold", type: "button" }, "Save to portal");
    const saveMsg = h("div", { class: "small" });
    const review = h("div", { class: "card", hidden: true });
    const split = h("div", { class: "split" }, h("div", { class: "card" }, filters, h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Roll no.", "Student", "Answered", "Status", ""].map(x => h("th", {}, x)))), tb)),
      h("div", { class: "row" }, saveBtn, saveMsg)), review);
    const resultsArea = h("div", { style: "display:grid;gap:16px", hidden: true }, stats, split);
    body.append(h("div", { class: "card" }, drop, prog), resultsArea);
    fileIn.onchange = () => { readFiles(fileIn.files); fileIn.value = ""; };
    ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", e => readFiles(e.dataTransfer.files));

    const IMG = /\.(jpe?g|png|webp|bmp)$/i, PDF = /\.pdf$/i, ZIP = /\.zip$/i;
    const pdfDocs = new Map();
    function grayFromCanvas(cv) {
      const im = cv.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, cv.width, cv.height).data, d = new Uint8Array(cv.width * cv.height);
      for (let i = 0, j = 0; j < d.length; i += 4, j++) d[j] = (im[i] * 77 + im[i + 1] * 150 + im[i + 2] * 29) >> 8;
      return { w: cv.width, h: cv.height, d };
    }
    async function imgGray(blob) {
      const bmp = await createImageBitmap(blob), sc = Math.min(1, 2600 / Math.max(bmp.width, bmp.height));
      const cv = h("canvas"); cv.width = Math.round(bmp.width * sc); cv.height = Math.round(bmp.height * sc);
      const c = cv.getContext("2d", { willReadFrequently: true }); c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height); c.drawImage(bmp, 0, 0, cv.width, cv.height);
      bmp.close && bmp.close(); return grayFromCanvas(cv);
    }
    async function openPdf(file) { if (!pdfDocs.has(file)) pdfDocs.set(file, pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise); return pdfDocs.get(file); }
    async function pdfGray(file, n) {
      const page = await (await openPdf(file)).getPage(n), vp = page.getViewport({ scale: 150 / 72 });
      const cv = h("canvas"); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const c = cv.getContext("2d", { willReadFrequently: true }); c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: c, viewport: vp }).promise; page.cleanup(); return grayFromCanvas(cv);
    }
    const MIME = n => (/png$/i.test(n) ? "image/png" : /webp$/i.test(n) ? "image/webp" : "image/jpeg");
    const loadGray = async s => s.kind === "pdf" ? pdfGray(s.file, s.page) : s.kind === "zip" ? imgGray(new Blob([await s.entry.async("arraybuffer")], { type: MIME(s.entry.name) })) : imgGray(s.file);
    const opts = () => ({ jsQR: window.jsQR, getLayout: O.getLayout, fallbackLayout: t.sheet });

    async function readFiles(list) {
      if (st.reading) return;
      const files = [...list].filter(f => ZIP.test(f.name) || PDF.test(f.name) || IMG.test(f.name) || /^image\//.test(f.type));
      if (!files.length) { toast("Choose a ZIP, PDF, JPG or PNG file"); return; }
      st.reading = true; prog.hidden = false; track.firstChild.style.width = "0%";
      const srcs = [];
      const addPdf = async (f, label) => { try { const p = await openPdf(f); for (let i = 1; i <= p.numPages; i++) srcs.push({ kind: "pdf", file: f, page: i, label: `${label} p${i}` }); } catch (e) { st.pages.push({ ok: false, error: "PDF could not be opened", source: label }); } };
      for (const f of files) {
        if (ZIP.test(f.name)) {
          ptext.textContent = `Opening ${f.name}…`;
          try {
            const z = await JSZip.loadAsync(f);
            const ents = Object.values(z.files).filter(e => !e.dir && !/(^|\/)(__MACOSX|\.)/.test(e.name) && (IMG.test(e.name) || PDF.test(e.name))).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
            for (const e of ents) PDF.test(e.name) ? await addPdf(new File([await e.async("arraybuffer")], e.name.split("/").pop()), `${f.name} › ${e.name}`) : srcs.push({ kind: "zip", entry: e, label: `${f.name} › ${e.name}` });
          } catch (e) { st.pages.push({ ok: false, error: "ZIP could not be opened", source: f.name }); }
        } else if (PDF.test(f.name)) await addPdf(f, f.name);
        else srcs.push({ kind: "img", file: f, label: f.name });
      }
      const t0 = performance.now();
      for (let i = 0; i < srcs.length; i++) {
        let r;
        try { r = O.readPage(await loadGray(srcs[i]), opts()); } catch (e) { r = { ok: false, error: "page could not be read" }; }
        delete r.map; delete r.marks; r.source = srcs[i].label; r.src = srcs[i];
        if (r.ok && r.test && r.test !== t.code) { r.ok = false; r.error = `This sheet belongs to test ${r.test}, not ${t.code}.`; }
        st.pages.push(r);
        if (i % 3 === 0 || i === srcs.length - 1) {
          const el = (performance.now() - t0) / 1000, left = el / (i + 1) * (srcs.length - i - 1);
          track.firstChild.style.width = Math.round((i + 1) / srcs.length * 100) + "%";
          ptext.textContent = `Reading page ${i + 1} of ${srcs.length}` + (i > 4 ? ` · about ${left < 60 ? Math.ceil(left) + " s" : Math.ceil(left / 60) + " min"} left` : "");
          await new Promise(res => setTimeout(res, 0));
        }
      }
      st.reading = false; prog.hidden = true;
      rebuild();
    }
    function rebuild() {
      const prev = new Map(st.rows.map(r => [r.source, r]));
      const { rows, failed } = O.combine(st.pages, O.getLayout);
      for (const r of rows) {
        r.issues = r.issues.map(([q, msg]) => ({ q, msg, done: false }));
        if (!rosterRoll.has(String(r.roll).replace(/^0+/, ""))) r.issues.push({ q: "roll", msg: `no student with this roll number in this test's batches (for your ${LB.campus})`, done: false });
        const old = prev.get(r.source);
        if (old) { r.answers = old.answers; r.roll = old.roll; r.saved = old.saved; r.issues.forEach(i => { const o = old.issues.find(x => x.q === i.q && x.msg === i.msg); if (o) i.done = o.done; }); }
        r.status = r.issues.some(i => !i.done) ? "REVIEW" : "OK";
      }
      st.rows = rows; st.failed = failed;
      draw();
    }
    function draw() {
      resultsArea.hidden = !(st.rows.length + st.failed.length);
      const ok = st.rows.filter(r => r.status === "OK").length;
      stats.replaceChildren(h("div", { class: "stat" }, h("b", {}, st.rows.length), h("span", {}, "Sheets read")), h("div", { class: "stat ok" }, h("b", {}, ok), h("span", {}, "Clean")),
        h("div", { class: "stat warn" }, h("b", {}, st.rows.length - ok), h("span", {}, "To check")), h("div", { class: "stat" }, h("b", {}, st.failed.length), h("span", {}, "Pages to re-scan")),
        h("div", { class: "stat gold" }, h("b", {}, `${new Set(st.rows.map(r => r.roll.replace(/^0+/, ""))).size} / ${roster.length}`), h("span", {}, "Students covered")));
      filters.replaceChildren(...[["all", "All"], ["review", "To check"], ["ok", "Clean"], ["failed", "Re-scan"]].map(([k, v]) => h("button", { class: "btn small " + (st.filter === k ? "" : "ghost"), type: "button", onclick: () => { st.filter = k; draw(); } }, v)));
      tb.replaceChildren();
      if (st.filter === "failed") {
        st.failed.forEach(p => tb.append(h("tr", {}, h("td", { class: "mono", colspan: 2 }, p.source), h("td", { colspan: 3, class: "wrap" }, p.error))));
        if (!st.failed.length) tb.append(h("tr", {}, h("td", { colspan: 5, class: "empty" }, "Every page was read.")));
      } else {
        const list = st.rows.filter(r => st.filter === "all" || (st.filter === "review" ? r.status === "REVIEW" : r.status === "OK"));
        list.slice(0, 600).forEach(r => {
          const s = rosterRoll.get(String(r.roll).replace(/^0+/, ""));
          const open = r.issues.filter(i => !i.done).length;
          tb.append(h("tr", { tabindex: 0, class: st.sel === r ? "sel" : "", onclick: () => openReview(r), onkeydown: e => e.key === "Enter" && openReview(r) },
            h("td", { class: "mono" }, r.roll), h("td", {}, s ? s.name : "—"), h("td", { class: "num" }, `${Object.values(r.answers).filter(Boolean).length}/${O.totalQ(layout)}`),
            h("td", {}, r.saved ? h("span", { class: "pill navy" }, "Saved") : h("span", { class: "pill " + (r.status === "OK" ? "ok" : "warn") }, r.status === "OK" ? "OK" : `Check ${open}`)),
            h("td", { class: "small" }, "Open ›")));
        });
        if (!list.length) tb.append(h("tr", {}, h("td", { colspan: 5, class: "empty" }, "Nothing here.")));
      }
      const ready = st.rows.filter(r => r.status === "OK" && !r.saved);
      saveBtn.disabled = !ready.length;
      saveBtn.textContent = ready.length ? `Save ${ready.length} checked sheet${ready.length === 1 ? "" : "s"} to portal` : "Save to portal";
    }
    saveBtn.onclick = async () => {
      const ready = st.rows.filter(r => r.status === "OK" && !r.saved);
      saveBtn.disabled = true; saveMsg.textContent = "Saving…";
      try {
        let saved = 0; const rejected = [];
        for (let i = 0; i < ready.length; i += 300) {
          const chunk = ready.slice(i, i + 300);
          const res = await POST(`/api/tests/${t.id}/results`, { rows: chunk.map(r => ({ roll: r.roll, answers: r.answers, source: r.source })) });
          saved += res.saved; rejected.push(...res.rejected);
          const bad = new Set(res.rejected.map(x => String(x.roll)));
          chunk.forEach(r => { if (!bad.has(String(r.roll))) r.saved = true; });
        }
        saveMsg.replaceChildren(h("span", {}, `${saved} saved.`), rejected.length ? h("span", { class: "err" }, ` ${rejected.length} not saved: ${rejected.slice(0, 5).map(x => `${x.roll} (${x.error})`).join("; ")}`) : "");
        toast(`${saved} sheets saved`);
      } catch (x) { saveMsg.textContent = x.message; }
      draw();
    };
    async function openReview(r) {
      st.sel = r; draw(); review.hidden = false; split.classList.add("open");
      const qtypes = {}; O.questionIndex(layout).forEach(x => (qtypes[x.qno] = x.sec));
      const s = rosterRoll.get(String(r.roll).replace(/^0+/, ""));
      const pagesOf = (r.pages && r.pages.length ? r.pages : [r.page]);
      const cvs = pagesOf.map(() => h("canvas", { class: "sheet", width: 672, height: 950 }));
      const list = h("div");
      const drawIssues = () => {
        list.replaceChildren(...(r.issues.length ? r.issues.map((iss, k) => {
          let input = null;
          if (typeof iss.q === "number") input = h("input", { id: `fix-${k}`, class: "mono", value: r.answers[iss.q] || "", "aria-label": `Answer for Q${iss.q}` });
          else if (iss.q === "roll") input = h("input", { id: `fix-${k}`, class: "mono", value: r.roll.startsWith("UNKNOWN") ? "" : r.roll, inputmode: "numeric", "aria-label": "Roll number" });
          const save = () => {
            if (input) {
              const v = input.value.trim().toUpperCase();
              if (iss.q === "roll") {
                if (!rosterRoll.has(v.replace(/^0+/, ""))) { toast("No student with that roll number in this test"); return; }
                r.roll = v; r.issues.filter(i => i.q === "roll").forEach(i => (i.done = true));
              } else {
                const sec = qtypes[iss.q], numeric = sec.qtype === "integer" || sec.qtype === "decimal";
                if (v && numeric && !/^-?\d+(\.\d+)?$/.test(v)) { toast("Type a number"); return; }
                if (v && !numeric && ![...v].every(c => sec.options.includes(c))) { toast(`Use ${[...sec.options].join(", ")}`); return; }
                if (v && sec.qtype === "single" && v.length > 1) { toast("Only one option for this question (or leave empty if two were marked)"); return; }
                r.answers[iss.q] = v;
              }
            }
            iss.done = true; r.status = r.issues.some(i => !i.done) ? "REVIEW" : "OK"; r.saved = false; drawIssues(); draw();
          };
          return h("div", { class: "issue" + (iss.done ? " done" : "") }, h("b", {}, typeof iss.q === "number" ? `Q${iss.q}` : iss.q === "roll" ? "Roll" : "Sheet"),
            h("label", { for: `fix-${k}`, class: "small" }, iss.msg), h("div", { class: "act" }, input, h("button", { class: "btn small", type: "button", onclick: save }, iss.done ? "Saved" : input ? "Save" : "OK")));
        }) : [h("p", { class: "muted small" }, "Every mark on this sheet was clear.")]));
      };
      drawIssues();
      const next = st.rows.find(x => x !== r && x.status === "REVIEW");
      show(review, h("div", { class: "head" }, h("div", {}, h("h2", {}, `Roll ${r.roll}`), h("p", { class: "sub small" }, `${s ? s.name : "Unknown student"} · ${r.source}`)),
        h("button", { class: "btn small ghost", type: "button", onclick: () => { review.hidden = true; split.classList.remove("open"); st.sel = null; draw(); } }, "Close")),
        h("p", { class: "small muted" }, "Green: read as marked. Orange: doubtful. Grey dotted: faint trace, ignored. Red box: question to check."), ...cvs, list,
        next ? h("div", {}, h("button", { class: "btn small", type: "button", onclick: () => openReview(next) }, "Next sheet to check ›")) : null);
      for (let pi = 0; pi < pagesOf.length; pi++) try {
        const cv = cvs[pi];
        const g = await loadGray(pagesOf[pi].src), res = O.readPage(g, opts());
        if (st.sel !== r) return;
        if (!res.ok) continue;
        const ppm = 3.2, W = Math.round(O.PAGE_W * ppm), H = Math.round(O.PAGE_H * ppm), ctx = cv.getContext("2d");
        cv.width = W; cv.height = H;
        const img = ctx.createImageData(W, H);
        for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
          const [u, v] = res.map(i / ppm, j / ppm); let val = 255;
          if (u >= 0 && v >= 0 && u < g.w - 1 && v < g.h - 1) val = g.d[(v | 0) * g.w + (u | 0)];
          const o = (j * W + i) * 4; img.data[o] = img.data[o + 1] = img.data[o + 2] = val; img.data[o + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        const flagged = new Set(r.issues.filter(i => typeof i.q === "number").map(i => i.q));
        for (const f of O.buildGeometry(layout).fields) {
          if ((f.page || 0) !== (res.page || 1) - 1) continue;
          const hot = f.kind === "roll" ? r.issues.some(i => i.q === "roll") : flagged.has(f.qno);
          for (const col of f.columns) for (const b of col) {
            const m = res.marks.find(mm => mm[0] === b.x && mm[1] === b.y);
            if (!m || m[3] === "off") continue;
            ctx.lineWidth = 2; ctx.setLineDash(m[3] === "faint" ? [3, 3] : []);
            ctx.strokeStyle = m[3] === "faint" ? "rgba(120,120,120,.8)" : m[3] === "doubt" ? "#e8780c" : hot ? "#c0392b" : "rgba(30,140,70,.85)";
            ctx.beginPath(); ctx.arc(b.x * ppm, b.y * ppm, b.r * ppm + 2.5, 0, Math.PI * 2); ctx.stroke();
          }
          if (hot) {
            const all = f.columns.flat(), xs = all.map(b => b.x), ys = all.map(b => b.y);
            ctx.strokeStyle = "#c0392b"; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
            ctx.strokeRect((Math.min(...xs) - 3.2) * ppm, (Math.min(...ys) - 3) * ppm, (Math.max(...xs) - Math.min(...xs) + 6.4) * ppm, (Math.max(...ys) - Math.min(...ys) + 6) * ppm);
            ctx.setLineDash([]);
          }
        }
      } catch (e) { /* preview only */ }
    }
  }

  // ---- results & analysis
  async function resultsTab(body, t, layout, part = "results") {
    const a = await GET(`/api/tests/${t.id}/analysis`);
    const me = state.me;
    if (!a.students.length) {
      body.append(h("div", { class: "card empty" }, h("h2", {}, part === "analysis" ? "No marks yet" : "No sheets read yet"),
        h("p", {}, part === "analysis" ? "Analysis appears once OMR sheets are read or online tests are submitted." : "Print sheets for the batches, then upload the scans in Upload scans.")));
      return false;
    }
    const avg = a.students.reduce((x, s) => x + s.total, 0) / a.students.length;
    const sorted = a.students.slice().sort((x, y) => y.total - x.total);
    const fb = placeFilters(drawTable, {});
    const tbody = h("tbody");
    function drawTable() {
      const f = fb.get();
      const list = sorted.filter(s => (!f.zone || String(s.zone_id) === f.zone) && (!f.campus || String(s.campus_id) === f.campus) && (!f.batch || String(s.batch_id) === f.batch));
      tbody.replaceChildren(...list.slice(0, 2000).map(s => h("tr", { tabindex: 0, onclick: () => (location.hash = `#/report/${t.id}/${s.student_id}`), onkeydown: e => e.key === "Enter" && (location.hash = `#/report/${t.id}/${s.student_id}`) },
        h("td", { class: "num" }, s.rank_all), h("td", { class: "mono" }, s.roll), h("td", {}, s.name), h("td", {}, batchFull(s.batch_id)),
        h("td", { class: "num" }, h("b", {}, s.total)), a.subjects.map(sub => h("td", { class: "num" }, s.subjects[sub] ?? 0)),
        h("td", { class: "num" }, s.correct), h("td", { class: "num" }, s.wrong), h("td", { class: "num" }, s.blank),
        h("td", { class: "num" }, s.rank_campus), h("td", { class: "num" }, s.rank_batch))));
    }
    const multi = a.subjects.length > 1, cap = x => x[0] + x.slice(1).toLowerCase();
    const groupTable = (title, rows) => rows.length > 1 || (rows.length && title !== "Batches") ? h("div", { class: "card" }, h("h2", {}, title), h("div", { class: "tablebox" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Name", "Students", "Average", ...(multi ? a.subjects.map(x => `${cap(x)} avg`) : []), "Top"].map(x => h("th", {}, x)))),
      h("tbody", {}, rows.sort((x, y) => y.avg - x.avg).map(r => h("tr", {}, h("td", {}, title === "Batches" ? batchFull(r.id) : r.name), h("td", { class: "num" }, r.n), h("td", { class: "num" }, h("b", {}, r.avg)),
        ...(multi ? a.subjects.map(x => h("td", { class: "num" }, (r.subjects || {})[x] ?? "—")) : []), h("td", { class: "num" }, r.top))))))) : null;
    const subTop = sub => sorted.reduce((b, s) => ((s.subjects[sub] ?? 0) > (b.subjects[sub] ?? 0) ? s : b), sorted[0]);
    const subjectCard = multi && a.subject_avg ? h("div", { class: "card" }, h("h2", {}, "Subject-wise summary"), h("div", { class: "tablebox" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Subject", "Out of", "Average", "Average %", "Highest", "Topper"].map(x => h("th", {}, x)))),
      h("tbody", {}, a.subjects.map(sub => { const tp = subTop(sub), mx = (a.subject_max || {})[sub] || 0;
        return h("tr", {}, h("td", {}, h("b", {}, cap(sub))), h("td", { class: "num" }, mx), h("td", { class: "num" }, a.subject_avg[sub]), h("td", { class: "num" }, mx ? `${Math.round((a.subject_avg[sub] / mx) * 100)}%` : "—"),
          h("td", { class: "num" }, h("b", {}, tp.subjects[sub] ?? 0)), h("td", {}, tp.name || tp.roll)); }))))) : null;
    // online tests: which subject each student started with, from when they first answered a question in each subject
    const fmtMin = sec => (sec == null ? "—" : sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s` : `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}m`);
    const O = a.order;
    const orderCard = O ? h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, "Which subject students started with"),
        h("p", { class: "small muted", style: "margin:2px 0 0" }, O.recorded
          ? `From the moment each student first answered a question in each subject. Recorded for ${O.recorded} of ${a.students.length} students.`
          : "Recorded for online tests taken from now on. Students who wrote this test before the update have no order saved."))),
      O.recorded ? h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Started with", "Students", "Average total", ...O.subjects.map(x => `${cap(x)} avg`)].map((x, i) => h("th", { class: i ? "num" : "" }, x)))),
        h("tbody", {}, O.groups.slice().sort((x, y) => y.n - x.n).map(g => h("tr", {}, h("td", {}, h("b", {}, cap(g.start))),
          h("td", { class: "num" }, `${g.n} (${Math.round((g.n / O.recorded) * 100)}%)`), h("td", { class: "num" }, h("b", {}, g.avg_total)),
          ...O.subjects.map(x => h("td", { class: "num" }, g.avg_subjects[x] ?? "—"))))))) : null,
      O.recorded ? h("details", { style: "margin-top:12px" }, h("summary", {}, h("b", {}, "Each student's order"), h("span", { class: "small muted" }, ` · ${O.recorded} students, highest marks first`)),
        h("div", { class: "tablebox", style: "margin-top:10px" }, h("table", {}, h("thead", {}, h("tr", {}, ["Name", "Roll", "Order", "Switches", "Total", ...O.subjects.map(x => `${cap(x).slice(0, 4)}. time`)].map((x, i) => h("th", { class: i >= 3 ? "num" : "" }, x)))),
          h("tbody", {}, sorted.filter(st => O.students[st.student_id]).map(st => { const o = O.students[st.student_id];
            return h("tr", { tabindex: 0, onclick: () => (location.hash = `#/report/${t.id}/${st.student_id}`) }, h("td", {}, st.name), h("td", { class: "mono" }, st.roll),
              h("td", {}, o.seq.map(cap).join(" → ")), h("td", { class: "num", title: "How often the student moved between subjects while answering" }, o.switches), h("td", { class: "num" }, h("b", {}, st.total)),
              ...O.subjects.map(x => h("td", { class: "num" }, fmtMin(o.time[x])))); }))))) : null) : null;
    const hardest = a.questions.slice().sort((x, y) => x.right / x.n - y.right / y.n).slice(0, 10);
    if (a.keyCount < a.total_questions) body.append(h("p", { class: "pill warn", style: "padding:8px 12px;border-radius:6px;white-space:normal" }, `The answer key has ${a.keyCount} of ${a.total_questions} answers. Marks count only keyed questions.`));
    const statsRow = h("div", { class: "stats" }, h("div", { class: "stat" }, h("b", {}, `${a.students.length} / ${a.expected}`), h("span", {}, "Sheets read")),
        h("div", { class: "stat gold" }, h("b", {}, avg.toFixed(1)), h("span", {}, `Average of ${a.max}`)),
        h("div", { class: "stat ok" }, h("b", {}, sorted[0].total), h("span", {}, `Top · ${sorted[0].name || sorted[0].roll}`)),
        h("div", { class: "stat" }, h("b", {}, sorted[Math.floor(sorted.length / 2)].total), h("span", {}, "Median")));
    if (part === "analysis") {
      body.append(statsRow,
      ...(subjectCard ? [subjectCard] : []), ...(orderCard ? [orderCard] : []),
      h("div", { class: multi ? "stack" : "grid3" }, groupTable(`${LB.Zones}`, a.by_zone), groupTable(`${LB.Campuses}`, a.by_campus), groupTable("Batches", a.by_batch)),
      h("div", { class: "card" }, h("h2", {}, "Questions with the fewest right answers"), h("div", { class: "bars" }, hardest.map(q => {
        const pct = Math.round(q.right / q.n * 100);
        return h("div", { class: "barrow" }, h("span", { class: "mono" }, `Q${q.q}`), h("div", { class: "meter" }, h("i", { style: `width:${Math.max(1, pct)}%` })), h("span", { class: "num" }, `${pct}% right`));
      }))));
      return;
    }
    body.append(statsRow,
      h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Students"), h("div", { class: "row" }, h("button", { class: "btn small ghost", type: "button", onclick: () => {
        download(`results_${t.code}.csv`, csv([["rank", "roll", "name", "zone", "campus", "batch", "total", ...a.subjects, "correct", "wrong", "blank", `${LB.campus} rank`, "batch rank"],
          ...sorted.map(s => [s.rank_all, s.roll, s.name, zoneName(s.zone_id), campusName(s.campus_id), (batchOf(s.batch_id) || {}).name, s.total, ...a.subjects.map(x => s.subjects[x] ?? 0), s.correct, s.wrong, s.blank, s.rank_campus, s.rank_batch])]));
      } }, "Download CSV"))),
        h("div", { class: "row" }, fb.els),
        h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Rank", "Roll", "Name", "Batch", "Total", ...a.subjects.map(s => s[0] + s.slice(1).toLowerCase()), "Right", "Wrong", "Blank", `${LB.Campus} rank`, "Batch rank"].map(x => h("th", {}, x)))), tbody))));
    drawTable();
  }

  // ================================================================ student report (admin view + student view share this)
  function reportView(view, rep, back) {
    const cap = x => (x ? x[0] + x.slice(1).toLowerCase() : "");
    const pct = rep.max ? Math.round((rep.total / rep.max) * 100) : 0;
    const RES = { correct: ["Right", "ok"], bonus: ["Bonus", "ok"], partial: ["Partly right", "warn"], wrong: ["Wrong", "bad"], blank: ["Not answered", ""], dropped: ["Dropped", ""], extra: ["Not counted (over the limit)", ""], nokey: ["No key", ""], badkey: ["—", ""] };
    const D = rep.detail;
    const isRight = d => d.result === "correct" || d.result === "bonus";
    const missed = d => d.result === "wrong" || d.result === "blank" || d.result === "partial";
    const fmtT = s => (s == null ? "—" : s < 60 ? `${s}s` : s >= 3600 ? `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);
    const hasTime = !!rep.attempt && D.some(d => d.time);
    const ch = d => (d.question && d.question.chapter) || "";
    const lv = d => (d.question && d.question.level ? lvOf(d.question.level) : "");
    const when = ms => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

    // ---- one question in a pop-up, with your answer, the key, how others did, and the solution
    function openQ(list, i) {
      let cur = i, bodyEl, closeFn;
      const keys = e => { if ($("#modal").hidden) { document.removeEventListener("keydown", keys); return; }
        if (e.key === "ArrowRight") step(1); else if (e.key === "ArrowLeft") step(-1); else if (e.key === "Escape") closeFn(); };
      const step = k => { if (cur + k >= 0 && cur + k < list.length) { cur += k; draw(); } };
      function draw() {
        const d = list[cur], q = d.question, [label, tone] = RES[d.result] || [d.result, ""];
        show(bodyEl,
          h("div", { class: "qv-head" }, h("b", {}, `Question ${d.q}`), h("span", { class: "pill " + tone }, label), h("span", { class: "small muted" }, `${cur + 1} of ${list.length}`),
            h("button", { class: "btn ghost small shrink", type: "button", "aria-label": "Close", onclick: () => closeFn() }, "✕")),
          h("div", { class: "chips" }, [cap(d.subject), q && q.chapter, q && q.topic].filter(Boolean).map(t => h("span", { class: "chip" }, t)), q && q.level ? lvPill(q.level) : null),
          q ? (q.fmt === "html" ? richNode(stemOnly(q)) : q.text ? plainNode(stemOnly(q)) : null) : h("p", { class: "muted small" }, "The question text is not linked to this test."),
          q && q.image ? h("img", { src: q.image, alt: `Question ${d.q}`, style: "max-width:100%;border-radius:4px" }) : null,
          q && q.options && q.options.some(Boolean) ? h("div", { class: "opts" }, q.options.map((o, k) => o ? h("div", {}, `(${"ABCD"[k]}) ${o}`) : null)) : null,
          h("div", { class: "ra-facts" },
            h("div", {}, h("span", {}, "Your answer"), h("b", { class: "mono" }, d.marked || "—")),
            h("div", {}, h("span", {}, "Correct answer"), h("b", { class: "mono" }, d.key || "—")),
            h("div", {}, h("span", {}, "Marks"), h("b", {}, `${d.marks > 0 ? "+" : ""}${d.marks}`)),
            h("div", {}, h("span", {}, "Got it right"), h("b", {}, `${d.right_pct}% of students`)),
            d.time != null ? h("div", {}, h("span", {}, "Your time"), h("b", {}, fmtT(d.time)), h("span", { class: "small muted" }, `average ${fmtT(d.avg_time)}`)) : null),
          q && q.solution ? h("details", { open: !isRight(d) }, h("summary", {}, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(q.solution)) : null,
          h("div", { class: "qv-foot" },
            h("button", { class: "btn ghost small", type: "button", disabled: cur <= 0, onclick: () => step(-1) }, "‹ Previous"),
            h("button", { class: "btn ghost small", type: "button", disabled: cur >= list.length - 1, onclick: () => step(1) }, "Next ›")));
        bodyEl.parentElement.scrollTop = 0;
      }
      closeFn = wideModal((b, close) => { bodyEl = b; closeFn = close; draw(); });
      const mo = new MutationObserver(() => { if ($("#modal").hidden) { mo.disconnect(); drawList(); } });
      mo.observe($("#modal"), { attributes: true, attributeFilter: ["hidden"] });
      document.addEventListener("keydown", keys);
    }
    const qChip = (d, list) => h("button", { type: "button", class: "qchip " + ((RES[d.result] || [])[1] || ""), onclick: () => openQ(list, list.indexOf(d)) }, `Q${d.q}`);

    // ---- stacked right / partly / wrong / blank bar
    const LEG = [["ok", "Right"], ["warn", "Partly right"], ["bad", "Wrong"], ["blank", "Not answered"]];
    const legend = () => h("div", { class: "ra-legend small" }, LEG.map(([c, l]) => h("span", {}, h("i", { class: "sw " + c }), l)));
    const split = list => ({ ok: list.filter(isRight).length, warn: list.filter(d => d.result === "partial").length, bad: list.filter(d => d.result === "wrong").length, blank: list.filter(d => d.result === "blank").length });
    const stack = list => { const c = split(list), n = list.length || 1;
      return h("div", { class: "stackbar", role: "img", "aria-label": `${c.ok} right, ${c.warn} partly right, ${c.bad} wrong, ${c.blank} not answered` },
        ...LEG.map(([k]) => c[k] ? h("i", { class: k, style: `flex:${c[k] / n}`, title: `${c[k]} ${LEG.find(x => x[0] === k)[1].toLowerCase()}` }) : null).filter(Boolean)); };
    const marksOf = list => list.reduce((a, d) => a + (d.marks || 0), 0), fullOf = list => list.reduce((a, d) => a + (d.full || 0), 0);
    function breakdown(title, note, groups) {
      return h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, title), note ? h("p", { class: "small muted", style: "margin:2px 0 0" }, note) : null), legend()),
        h("div", { class: "tablebox" }, h("table", { class: "ra-break" }, h("thead", {}, h("tr", {}, ["", "Qs", "Right · Wrong · Blank", "Marks", "Score"].map((x, i) => h("th", { class: i === 1 || i > 2 ? "num" : "" }, x)))),
          h("tbody", {}, groups.map((g, gi) => { const m = marksOf(g.list), f = fullOf(g.list), sc = f ? Math.round((m / f) * 100) : 0, c = split(g.list);
            return h("tr", { tabindex: 0, hidden: gi >= 8, onclick: () => openQ(g.list, 0), onkeydown: e => e.key === "Enter" && openQ(g.list, 0) },
              h("td", {}, h("b", {}, g.name), g.sub ? h("div", { class: "small muted" }, g.sub) : null), h("td", { class: "num" }, g.list.length),
              h("td", { style: "min-width:160px" }, stack(g.list), h("div", { class: "small muted" }, `${c.ok + c.warn} · ${c.bad} · ${c.blank}`)),
              h("td", { class: "num" }, `${m} / ${f}`), h("td", { class: "num" }, h("b", { class: sc < 35 ? "t-bad" : sc >= 70 ? "t-ok" : "" }, `${sc}%`))); })))),
        groups.length > 8 ? h("button", { class: "link", type: "button", onclick: e => { e.target.closest(".card").querySelectorAll("tr[hidden]").forEach(r => (r.hidden = false)); e.target.remove(); } }, `Show all ${groups.length}`) : null);
    }

    // ---- where the marks went
    const easyMiss = D.filter(d => missed(d) && d.right_pct >= 60);
    const neg = D.filter(d => d.marks < 0), negSum = -marksOf(neg);
    const tough = D.filter(d => missed(d) && d.right_pct < 30);
    const gain = easyMiss.reduce((a, d) => a + (d.full - d.marks), 0);
    const attempted = D.filter(d => ["correct", "wrong", "partial", "bonus"].includes(d.result));
    const accuracy = attempted.length ? Math.round((attempted.filter(isRight).length / attempted.length) * 100) : 0;
    const insight = h("div", { class: "card" }, h("h2", {}, "Where your marks went"),
      h("div", { class: "stats" },
        h("div", { class: "stat" }, h("b", {}, `${accuracy}%`), h("span", {}, `Accuracy · ${attempted.filter(isRight).length} right of ${attempted.length} attempted`)),
        h("div", { class: "stat warn" }, h("b", {}, `−${negSum}`), h("span", {}, `Lost to negative marking (${neg.length} wrong)`)),
        h("div", { class: "stat gold" }, h("b", {}, `${rep.total + gain}`), h("span", {}, `Your score if you had got the ${easyMiss.length} easier ones right`))),
      easyMiss.length ? h("div", { class: "ra-group" }, h("p", {}, h("b", {}, "Missed but most students got right"), h("span", { class: "small muted" }, " — 60% or more of students got these. Revise these first.")), h("div", { class: "qchips" }, easyMiss.map(d => qChip(d, easyMiss)))) : null,
      tough.length ? h("div", { class: "ra-group" }, h("p", {}, h("b", {}, "Tough questions"), h("span", { class: "small muted" }, " — fewer than 30% of students got these. Don't worry too much about them.")), h("div", { class: "qchips" }, tough.map(d => qChip(d, tough)))) : null);

    // ---- chapter and difficulty breakdowns
    const groupBy = (keyFn, subFn) => { const m = new Map(); for (const d of D) { const k = keyFn(d); if (!k) continue; if (!m.has(k)) m.set(k, { name: k.split("|").pop(), sub: subFn ? subFn(d) : "", list: [] }); m.get(k).list.push(d); } return [...m.values()]; };
    const chapters = groupBy(d => ch(d) && `${d.subject}|${ch(d)}`, d => cap(d.subject))
      .sort((a, b) => marksOf(a.list) / (fullOf(a.list) || 1) - marksOf(b.list) / (fullOf(b.list) || 1));
    const levels = groupBy(lv).sort((a, b) => QLEVELS.indexOf(a.name) - QLEVELS.indexOf(b.name)).map(g => Object.assign(g, { name: lvLabel(g.name) }));

    // ---- time analysis (online tests)
    let timeCard = null;
    if (hasTime) {
      const used = Math.max(Math.round((rep.attempt.submitted_at - rep.attempt.started_at) / 1000), D.reduce((a, d) => a + (d.time || 0), 0));
      const tsum = list => list.reduce((a, d) => a + (d.time || 0), 0);
      const slow = D.filter(d => !isRight(d) && d.time > 120 && d.time > 1.5 * (d.avg_time || 0)).sort((a, b) => b.time - a.time).slice(0, 12);
      const W = 900, H = 200, L = 40, R = 8, T = 10, B = 26, n = D.length, bw = (W - L - R) / n;
      const maxT = Math.max(60, ...D.map(d => Math.max(d.time || 0, d.avg_time || 0)));
      const step = maxT > 600 ? 300 : maxT > 240 ? 120 : 60, top = Math.ceil(maxT / step) * step;
      const y = v => T + (H - T - B) * (1 - v / top);
      const NS = "http://www.w3.org/2000/svg", s = (tag, a, txt) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; return e; };
      const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "ra-time", role: "img", "aria-label": "Time you spent on each question, coloured by result" });
      for (let v = 0; v <= top; v += step) svg.append(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }), s("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", class: "axis" }, `${v / 60}m`));
      const tip = h("div", { class: "ra-tip", hidden: true });
      D.forEach((d, i) => {
        const x = L + i * bw, tone = { correct: "ok", bonus: "ok", partial: "warn", wrong: "bad" }[d.result] || "blank";
        if (i > 0 && D[i - 1].subject !== d.subject) svg.append(s("line", { x1: x, x2: x, y1: T, y2: H - B, class: "divider" }), s("text", { x: x + 4, y: T + 10, class: "axis" }, cap(d.subject)));
        if (i === 0) svg.append(s("text", { x: x + 4, y: T + 10, class: "axis" }, cap(d.subject)));
        const hgt = Math.max(1.5, (H - T - B) - (y(d.time || 0) - T));
        svg.append(s("rect", { x: x + bw * 0.15, width: Math.max(1, bw * 0.7), y: H - B - hgt, height: hgt, rx: Math.min(2, bw * 0.3), class: "b " + tone }));
        if (d.avg_time) svg.append(s("line", { x1: x + bw * 0.05, x2: x + bw * 0.95, y1: y(d.avg_time), y2: y(d.avg_time), class: "avg" }));
        if (i % 5 === 0 || n <= 30) svg.append(s("text", { x: x + bw / 2, y: H - 8, "text-anchor": "middle", class: "axis" }, d.q));
        const hit = s("rect", { x, width: bw, y: T, height: H - T - B, class: "hit" });
        hit.addEventListener("mouseenter", () => { tip.hidden = false; show(tip, h("b", {}, `Q${d.q} · ${(RES[d.result] || [d.result])[0]}`), h("div", {}, `Your time ${fmtT(d.time)}`), h("div", { class: "muted" }, `Average ${fmtT(d.avg_time)}`));
          const r = svg.getBoundingClientRect(), px = ((x + bw / 2) / W) * r.width; tip.style.left = `${Math.min(Math.max(px, 70), r.width - 70)}px`; });
        hit.addEventListener("mouseleave", () => (tip.hidden = true));
        hit.addEventListener("click", () => openQ(D, i));
        svg.append(hit);
      });
      const bySub = rep.subjects.map(k => { const l = D.filter(d => d.subject === k), at = l.filter(d => d.result !== "blank");
        return h("tr", {}, h("td", {}, h("b", {}, cap(k))), h("td", { class: "num" }, fmtT(tsum(l))), h("td", { class: "num" }, at.length), h("td", { class: "num" }, at.length ? fmtT(Math.round(tsum(l) / at.length)) : "—"), h("td", { class: "num" }, fmtT(tsum(l.filter(isRight)))), h("td", { class: "num" }, fmtT(tsum(l.filter(d => d.result === "wrong"))))); });
      timeCard = h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, "Time analysis"), h("p", { class: "small muted", style: "margin:2px 0 0" }, `Started ${when(rep.attempt.started_at)} · submitted ${when(rep.attempt.submitted_at)}`)),
          h("div", { class: "ra-legend small" }, LEG.map(([c, l]) => h("span", {}, h("i", { class: "sw " + c }), l)), h("span", {}, h("i", { class: "sw avgline" }), "Average of all students"))),
        h("div", { class: "stats" },
          h("div", { class: "stat" }, h("b", {}, fmtT(used)), h("span", {}, `Time used${rep.attempt.duration ? ` of ${rep.attempt.duration} min` : ""}`)),
          h("div", { class: "stat ok" }, h("b", {}, fmtT(tsum(D.filter(isRight)))), h("span", {}, "On right answers")),
          h("div", { class: "stat warn" }, h("b", {}, fmtT(tsum(D.filter(d => d.result === "wrong")))), h("span", {}, "On wrong answers")),
          h("div", { class: "stat" }, h("b", {}, fmtT(tsum(D.filter(d => d.result === "blank")))), h("span", {}, "On questions left blank"))),
        h("div", { class: "ra-chart" }, svg, tip),
        h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Subject", "Time", "Attempted", "Per attempt", "On right", "On wrong"].map((x, i) => h("th", { class: i ? "num" : "" }, x)))), h("tbody", {}, bySub))),
        slow.length ? h("div", { class: "ra-group" }, h("p", {}, h("b", {}, "Too long, still not right"), h("span", { class: "small muted" }, " — over 2 minutes and much longer than average. Next time, move on sooner.")), h("div", { class: "qchips" }, slow.map(d => qChip(d, slow)))) : null);
    }

    // ---- accuracy at a glance: a flowchart of where the questions went, and accuracy donuts (Apache ECharts)
    const glanceSubs = rep.subjects.map(k => ({ k, list: D.filter(d => d.subject === k) })).filter(x => x.list.length);
    const flowBox = h("div", { class: "ra-flow", role: "img" }), donutBox = h("div", { class: "ra-donut", role: "img" });
    const subDonuts = glanceSubs.length > 1 ? glanceSubs.map(x => ({ ...x, el: h("div", { class: "ra-donut sm", role: "img" }) })) : [];
    const accOf = list => { const at = list.filter(d => ["correct", "wrong", "partial", "bonus"].includes(d.result)); return at.length ? Math.round((at.filter(isRight).length / at.length) * 100) : null; };
    const glance = h("div", { class: "card ra-glance" },
      h("div", { class: "head" }, h("div", {}, h("h2", {}, "Accuracy at a glance"), h("p", { class: "small muted", style: "margin:2px 0 0" }, "Accuracy = right answers out of the questions you attempted.")), legend()),
      h("div", { class: "ra-glance-top" }, donutBox, subDonuts.length ? h("div", { class: "ra-donuts" }, subDonuts.map(x => x.el)) : null),
      h("h3", { class: "ra-flow-title" }, "Where your questions went"), flowBox);
    async function drawGlance() {
      try { await need("charts"); } catch (e) { glance.remove(); return; }
      if (!glance.isConnected) return;
      const css = getComputedStyle(document.documentElement), v = n => css.getPropertyValue(n).trim();
      const C = { ok: v("--ok"), warn: v("--warn"), bad: v("--bad"), blank: v("--line"), fg: v("--fg"), muted: v("--muted"), surface: v("--surface") };
      const SUBC = [v("--navy"), v("--gold"), "#3f8fa6", "#8a5cc2"];
      const font = v("--font") || "system-ui";
      const parts = list => { const c = split(list); return [["Right", c.ok, C.ok], ["Partly right", c.warn, C.warn], ["Wrong", c.bad, C.bad], ["Not answered", c.blank, C.blank]].filter(x => x[1]); };
      const charts = [];
      const donut = (el, list, title, big) => {
        const acc = accOf(list), ch = echarts.init(el, null, { renderer: "svg" });
        el.setAttribute("aria-label", `${title}: accuracy ${acc == null ? "not attempted" : acc + "%"}; ` + parts(list).map(p => `${p[1]} ${p[0].toLowerCase()}`).join(", "));
        ch.setOption({ textStyle: { fontFamily: font },
          title: [{ text: acc == null ? "—" : acc + "%", subtext: "accuracy", left: "center", top: big ? "38%" : "34%", textStyle: { fontSize: big ? 30 : el.clientWidth < 150 ? 16 : 20, fontWeight: 700, color: C.fg }, subtextStyle: { fontSize: big ? 13 : el.clientWidth < 150 ? 9.5 : 11, color: C.muted }, itemGap: 2 },
            { text: title, left: "center", bottom: 0, textStyle: { fontSize: big ? 14 : 13, fontWeight: 600, color: C.fg } }],
          tooltip: { trigger: "item", formatter: p => `${p.name}: <b>${p.value}</b> (${p.percent}%)` },
          series: [{ type: "pie", radius: big ? ["56%", "80%"] : ["64%", "84%"], center: ["50%", big ? "45%" : "42%"], avoidLabelOverlap: false, label: { show: false },
            itemStyle: { borderColor: C.surface, borderWidth: 2, borderRadius: 4 }, emphasis: { scale: true, scaleSize: 4 },
            data: parts(list).map(([name, value, color]) => ({ name, value, itemStyle: { color } })) }] });
        charts.push(ch);
      };
      donut(donutBox, D, "Whole paper", true);
      subDonuts.forEach(x => donut(x.el, x.list, cap(x.k), false));
      // flowchart: all questions -> each subject -> right / partly right / wrong / not answered
      const R = [["Right", C.ok, isRight], ["Partly right", C.warn, d => d.result === "partial"], ["Wrong", C.bad, d => d.result === "wrong"], ["Not answered", C.blank, d => d.result === "blank"]];
      const counted = D.filter(d => R.some(r => r[2](d))), top = `All questions (${counted.length})`;
      const nodes = [{ name: top, itemStyle: { color: C.muted } }], links = [];
      glanceSubs.forEach((x, i) => { const l = x.list.filter(d => R.some(r => r[2](d))); if (!l.length) return; const nm = `${cap(x.k)} (${l.length})`;
        nodes.push({ name: nm, itemStyle: { color: SUBC[i % SUBC.length] } }); links.push({ source: top, target: nm, value: l.length });
        R.forEach(([rn, , f]) => { const n = l.filter(f).length; if (n) links.push({ source: nm, target: rn, value: n }); }); });
      R.forEach(([rn, color, f]) => { const n = counted.filter(f).length; if (n) nodes.push({ name: rn, itemStyle: { color }, label: { formatter: `${rn} (${n})` } }); });
      flowBox.setAttribute("aria-label", "Flowchart: " + links.map(l => `${l.source} to ${l.target}: ${l.value}`).join("; "));
      const fc = echarts.init(flowBox, null, { renderer: "svg" });
      fc.setOption({ textStyle: { fontFamily: font }, tooltip: { trigger: "item", formatter: p => p.dataType === "edge" ? `${p.data.source.replace(/ \(\d+\)$/, "")} → ${p.data.target}: <b>${p.data.value}</b>` : p.name } ,
        series: [{ type: "sankey", left: 4, right: 4, top: 8, bottom: 8, nodeWidth: 14, nodeGap: 12, draggable: false, layoutIterations: 0, emphasis: { focus: "adjacency" },
          lineStyle: { color: "gradient", opacity: 0.35, curveness: 0.5 }, label: { color: C.fg, fontSize: 12, fontWeight: 600 },
          levels: [{ depth: 0, label: { position: "right" } }, { depth: 1, label: { position: "right" } }, { depth: 2, label: { position: "left" } }],
          data: nodes, links }] });
      charts.push(fc);
      const ro = new ResizeObserver(() => { if (!glance.isConnected) { ro.disconnect(); charts.forEach(c => c.dispose()); return; } charts.forEach(c => c.resize()); });
      ro.observe(glance);
    }

    // ---- micro analysis: every question
    const sel = (id, label, opts) => h("select", { id, "aria-label": label }, h("option", { value: "" }, label), opts.map(([v, t]) => h("option", { value: v }, t)));
    const fRes = sel("ra-res", "All results", [["right", "Right"], ["wrong", "Wrong"], ["blank", "Not answered"], ["partial", "Partly right"]]);
    const fSub = rep.subjects.length > 1 ? sel("ra-sub", "All subjects", rep.subjects.map(k => [k, cap(k)])) : null;
    const chs = [...new Set(D.map(ch).filter(Boolean))].sort();
    const fCh = chs.length ? sel("ra-ch", "All chapters", chs.map(c => [c, c])) : null;
    const lvs = QLEVELS.filter(l => D.some(d => lv(d) === l));
    const fLv = lvs.length ? sel("ra-lv", "All levels", lvs.map(l => [l, lvLabel(l)])) : null;
    const tb = h("tbody"), count = h("span", { class: "small muted" });
    const drawTable = () => {
      const list = D.filter(d => (!fRes.value || (fRes.value === "right" ? isRight(d) : d.result === fRes.value)) && (!fSub || !fSub.value || d.subject === fSub.value)
        && (!fCh || !fCh.value || ch(d) === fCh.value) && (!fLv || !fLv.value || lv(d) === fLv.value));
      count.textContent = `${list.length} question${list.length === 1 ? "" : "s"} · tap one to see it with the solution`;
      tb.replaceChildren(...list.map((d, i) => { const [label, tone] = RES[d.result] || [d.result, ""], q = d.question;
        return h("tr", { tabindex: 0, class: "ra-row " + tone, onclick: () => openQ(list, i), onkeydown: e => e.key === "Enter" && openQ(list, i) },
          h("td", {}, h("span", { class: "qdot " + tone }, d.q)), h("td", {}, cap(d.subject)),
          h("td", { class: "ra-topic" }, q && q.chapter ? h("b", {}, q.chapter) : h("span", { class: "muted" }, "—"), q && q.topic ? h("div", { class: "small muted" }, q.topic) : null),
          h("td", {}, q && q.level ? lvPill(q.level) : "—"),
          h("td", { class: "mono" }, `${d.marked || "–"} / ${d.key || "–"}`), h("td", {}, h("span", { class: "pill " + tone }, label)),
          h("td", { class: "num" }, `${d.marks > 0 ? "+" : ""}${d.marks}`), hasTime ? h("td", { class: "num" }, fmtT(d.time)) : null, h("td", { class: "num" }, `${d.right_pct}%`)); }));
    };
    [fRes, fSub, fCh, fLv].filter(Boolean).forEach(f => (f.onchange = drawTable));

    // the student's OMR sheet, redrawn from what the scanner read
    async function openSheet() {
      let svg;
      try { await need("qrcode"); svg = SH.sheetSvg(O.getLayout(rep.test.sheet), { code: rep.test.code, name: rep.test.name }, { roll: (rep.student || {}).roll, name: (rep.student || {}).name }, rep.detail); }
      catch (e) { toast("This sheet could not be drawn."); return; }
      const online = false;
      wideModal((b, close) => b.append(
        h("div", { class: "qv-head" }, h("b", {}, online ? "Your answers on an OMR sheet" : "Your OMR sheet"), h("span", { style: "flex:1" }),
          h("button", { class: "btn ghost small shrink", type: "button", "aria-label": "Close", onclick: close }, "✕")),
        h("div", { class: "ra-legend small" }, h("span", {}, h("i", { class: "sw ok" }), "Your mark, right"), h("span", {}, h("i", { class: "sw bad" }), "Your mark, wrong"),
          h("span", {}, h("i", { class: "sw warn" }), "Partly right"), h("span", {}, h("i", { class: "sw ring" }), "Correct answer you did not mark")),
        h("div", { class: "omr-view", html: svg }),
        h("p", { class: "small muted", style: "margin:0" }, online ? "Drawn from the answers you submitted in the online test."
          : `Drawn from what the scanner read on your sheet. If you think a bubble was read wrongly, tell your ${LB.campus} office: they keep your paper sheet and can check it.`)));
    }
    show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, rep.test.name), h("p", { class: "sub" }, `${rep.test.code} · ${fmtDate(rep.test.test_date)} · ${rep.test.sheet_title}`)),
        rep.test.sheet && !/online/i.test(rep.source || "") ? h("button", { class: "btn ghost small", type: "button", onclick: openSheet }, "View OMR sheet") : null),
      h("div", { class: "stats" }, h("div", { class: "stat gold" }, h("b", {}, `${rep.total} / ${rep.max}`), h("span", {}, `${pct}% of full marks`)),
        h("div", { class: "stat" }, h("b", {}, `${rep.rank_batch} / ${rep.rank_batch_of}`), h("span", {}, "Rank in batch")),
        h("div", { class: "stat" }, h("b", {}, `${rep.rank_campus} / ${rep.rank_campus_of}`), h("span", {}, `Rank in ${LB.campus}`)),
        h("div", { class: "stat" }, h("b", {}, `${rep.rank_all} / ${rep.rank_all_of}`), h("span", {}, "Overall rank")),
        h("div", { class: "stat ok" }, h("b", {}, rep.correct), h("span", {}, "Right")), h("div", { class: "stat warn" }, h("b", {}, rep.wrong), h("span", {}, "Wrong")), h("div", { class: "stat" }, h("b", {}, rep.blank), h("span", {}, "Not answered"))),
      h("div", { class: "card" }, h("h2", {}, "Subject-wise"), h("div", { class: "bars" }, rep.subjects.map(s => {
        const got = rep.by_subject[s] || 0, out = rep.subject_max[s] || 1;
        return h("div", { class: "barrow", style: "grid-template-columns:110px minmax(0,1fr) 80px" }, h("span", {}, cap(s)),
          h("div", { class: "meter" }, h("i", { style: `width:${Math.max(0, Math.min(100, (got / out) * 100))}%` })), h("span", { class: "num" }, `${got} / ${out}`));
      })),
        rep.subject_detail ? h("div", { class: "tablebox", style: "margin-top:12px" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Subject", "Marks", "Right", "Wrong", "Blank", "Accuracy", "Batch avg", "Institute avg", "Highest", "Rank in batch", "Overall rank"].map(x => h("th", {}, x)))),
          h("tbody", {}, rep.subject_detail.map(d => h("tr", {}, h("td", {}, h("b", {}, cap(d.subject))),
            h("td", { class: "num" }, h("b", {}, `${d.marks} / ${rep.subject_max[d.subject] || 0}`)), h("td", { class: "num" }, d.right + (d.partial ? ` (+${d.partial} part)` : "")), h("td", { class: "num" }, d.wrong), h("td", { class: "num" }, d.blank),
            h("td", { class: "num" }, d.accuracy == null ? "—" : `${d.accuracy}%`), h("td", { class: "num" }, d.batch_avg), h("td", { class: "num" }, d.all_avg), h("td", { class: "num" }, d.top),
            h("td", { class: "num" }, `${d.rank_batch.rank} / ${d.rank_batch.of}`), h("td", { class: "num" }, `${d.rank_all.rank} / ${d.rank_all.of}`))),
            rep.subject_detail.length > 1 ? h("tr", { class: "totalrow" }, h("td", {}, h("b", {}, "Total")), h("td", { class: "num" }, h("b", {}, `${rep.total} / ${rep.max}`)), h("td", { class: "num" }, rep.correct), h("td", { class: "num" }, rep.wrong), h("td", { class: "num" }, rep.blank),
              h("td", {}, ""), h("td", { class: "num" }, rep.batch_avg), h("td", { class: "num" }, rep.all_avg), h("td", { class: "num" }, rep.top_total), h("td", { class: "num" }, `${rep.rank_batch} / ${rep.rank_batch_of}`), h("td", { class: "num" }, `${rep.rank_all} / ${rep.rank_all_of}`)) : null))) : null),
      glance,
      insight,
      timeCard,
      chapters.length ? breakdown("Chapter-wise", "Weakest chapters first. Tap a chapter to go through its questions.", chapters) : null,
      levels.length ? breakdown("By difficulty", "", levels) : null,
      h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, "Micro analysis"), count), h("div", { class: "row ra-filters" }, [fRes, fSub, fCh, fLv].filter(Boolean))),
        h("div", { class: "tablebox" }, h("table", { class: "ra-micro" }, h("thead", {}, h("tr", {}, ["Q", "Subject", "Chapter · topic", "Level", "Yours / key", "Result", "Marks", hasTime ? "Time" : null, "Class right"].filter(Boolean).map(x => h("th", {}, x)))), tb))));
    drawTable();
    drawGlance();
  }
  route(/^\/report\/(\d+)\/(\d+)$/, async (view, tid, sid) => {
    await structure();
    reportView(view, await GET(`/api/tests/${tid}/student/${sid}`), h("a", { href: `#/tests/${tid}` }, "‹ Test results"));
  }, ["central", "zone", "campus"]);

  // ================================================================ student side
  function greeting() { const hr = new Date().getHours(); return hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening"; }
  // a ring that fills to a percentage
  const ring = (pc, label) => h("div", { class: "ring", style: `--p:${Math.max(0, Math.min(100, pc))}`, role: "img", "aria-label": label }, h("b", {}, `${Math.round(pc)}%`));
  route(/^\/my$/, async view => {
    const tests = await GET("/api/my/tests");
    const me = state.me;
    const last = tests[0], prev = tests[1], pc = t => (t && t.max ? (t.total / t.max) * 100 : 0);
    const delta = last && prev ? Math.round((pc(last) - pc(prev)) * 10) / 10 : null;
    show(view, h("section", { class: "hero" },
        h("div", { class: "hero-id" }, h("span", { class: "hero-av" }, initials(me.name || me.username)),
          h("div", {}, h("p", { class: "hero-hi" }, greeting()), h("h1", {}, me.name || me.username),
            h("p", { class: "hero-sub" }, [`Roll ${me.roll}`, me.batch ? me.batch.name : "", me.campus || ""].filter(Boolean).join(" · ")))),
        last ? h("a", { class: "hero-score", href: `#/my/${last.id}` }, ring(pc(last), `Latest test score ${Math.round(pc(last))} percent`),
          h("div", {}, h("span", { class: "hero-lbl" }, "Latest test"), h("b", {}, last.name), h("span", { class: "hero-sub" }, `${last.total} / ${last.max} · rank ${last.rank_batch} of ${last.rank_batch_of} in batch`),
            delta != null ? h("span", { class: "hero-chip " + (delta >= 0 ? "up" : "down") }, `${delta >= 0 ? "▲" : "▼"} ${Math.abs(delta)} points from the test before`) : null)) : null),
      installHint(),
      await todayCard(),
      await onlineTestsCard(),
      await reportSummaryCard(),
      await attendanceCard(),
      tests.length ? progressView(tests) : null,
      h("h2", { class: "tc-title" }, "My tests"),
      tests.length ? h("div", { class: "tcards" }, tests.map(testCard)) : h("div", { class: "card" }, h("p", { class: "empty" }, "No results yet. Your marks appear here once your institute publishes them.")));
    if (last && delta > 0) cheer(view.querySelector(".hero .ring"), `${me.username}:${last.id}`);
  }, ["student"]);
  // a small gold burst from the score ring, once per test, when the latest score went up
  function cheer(from, key) {
    try {
      if (!from || calm() || typeof from.animate !== "function") return;
      const k = "tp-cheer", seen = JSON.parse(localStorage.getItem(k) || "[]");
      if (seen.includes(key)) return;
      localStorage.setItem(k, JSON.stringify([key, ...seen].slice(0, 30)));
      setTimeout(() => {
        if (!from.isConnected) return;
        const r = from.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        const box = h("div", { "aria-hidden": "true" });
        document.body.append(box);
        for (let i = 0; i < 18; i++) {
          const p = h("i", { class: "spark", style: `left:${x}px;top:${y}px` }), a = (i / 18) * Math.PI * 2 + Math.random() * .3, d = 46 + Math.random() * 46;
          box.append(p);
          p.animate([{ transform: "translate(-50%,-50%) scale(1)", opacity: 1 },
            { transform: `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d + 18}px)) rotate(${Math.random() * 300}deg) scale(.5)`, opacity: 0 }],
            { duration: 700 + Math.random() * 300, easing: "cubic-bezier(.16,1,.3,1)", fill: "forwards" });
        }
        setTimeout(() => box.remove(), 1200);
      }, 650);
    } catch (e) { /* only decoration */ }
  }

  // one result card per test: name, size, timing, total and subject scores, Analytics button
  function testCard(t) {
    const cap = x => x[0] + x.slice(1).toLowerCase();
    const when = ms => new Date(ms).toLocaleString("en-IN", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short", year: "numeric" });
    const pct = t.max ? Math.round((t.total / t.max) * 100) : 0;
    const subs = (t.subjects || Object.keys(t.by_subject || {}));
    return h("article", { class: "tcard" },
      h("header", {}, h("b", {}, t.name), h("span", { class: "tc-code" }, t.code)),
      h("div", { class: "tc-body" },
        h("div", { class: "tc-chips" }, h("span", { class: "tc-chip q" }, `${t.questions} Questions`), t.duration ? h("span", { class: "tc-chip m" }, `${t.duration} Mins`) : null, h("span", { class: "tc-chip k" }, `${t.max} Marks`)),
        h("dl", { class: "tc-when" }, ...(t.attempt ? [h("dt", {}, "Started at"), h("dd", {}, when(t.attempt.started_at)), h("dt", {}, "Submitted at"), h("dd", {}, when(t.attempt.submitted_at))]
          : [h("dt", {}, "Test date"), h("dd", {}, fmtDate(t.test_date)), h("dt", {}, "Written on"), h("dd", {}, "OMR sheet")])),
        h("div", { class: "tc-scores" }, h("div", { class: "tc-total" }, h("span", {}, "Total"), h("b", {}, `${t.total} / ${t.max}`), h("span", { class: "muted" }, `${pct}%`)),
          subs.length ? h("div", { class: "tc-subs" }, subs.map(k => { const got = (t.by_subject || {})[k] || 0, out = (t.subject_max || {})[k] || 0;
            return h("div", {}, h("span", {}, cap(k)), h("div", { class: "meter" }, h("i", { style: `width:${out ? Math.max(0, Math.min(100, (got / out) * 100)) : 0}%` })), h("b", {}, `${got} / ${out}`)); })) : null),
        h("div", { class: "tc-ranks small" }, h("span", {}, "Batch rank ", h("b", {}, `${t.rank_batch}/${t.rank_batch_of}`)), h("span", {}, "Overall ", h("b", {}, `${t.rank_all}/${t.rank_all_of}`)),
          h("span", {}, h("b", { class: "t-ok" }, t.correct), " right · ", h("b", { class: "t-bad" }, t.wrong), " wrong")),
        h("a", { class: "btn tc-go", href: `#/my/${t.id}` }, "Analytics ›")));
  }

  // ---- report card: strengths and weaknesses from every answer (tests, practice, mock tests, PYQ)
  const RC_SRC = { test: "Institute tests", practice: "Practice", mock: "Mock tests", pyq: "PYQ papers" };
  const rcChip = (c, tone) => h("a", { class: "rc-chip " + tone, href: "#/my/report" }, h("b", {}, c.chapter), h("span", {}, `${c.pct}%`));
  const fixWeakBtn = (cls) => h("button", { class: "btn " + (cls || "gold"), type: "button", onclick: async e => { const b = e.currentTarget; b.disabled = true;
    try { const x = await POST("/api/my/fix-weak", {}); location.hash = `#/practice/${x.id}`; } catch (er) { toast(er.message); b.disabled = false; } } }, "Fix my weak spots");
  async function reportSummaryCard() {
    let r; try { r = await GET("/api/my/report"); } catch (e) { return null; }
    if (!r.overall.n) return null;
    const o = r.overall;
    return h("section", { class: "card rc-sum" },
      h("div", { class: "head" }, h("div", {}, h("h2", {}, "My report card"), h("p", { class: "small muted", style: "margin:2px 0 0" }, `From ${o.n} questions in tests, practice, mock tests and PYQ papers`)),
        h("a", { class: "btn small ghost", href: "#/my/report" }, "Full report ›")),
      h("div", { class: "rc-nums" }, h("div", {}, h("b", {}, `${o.pct}%`), h("span", {}, "right")), h("div", { class: "t-ok" }, h("b", {}, o.right), h("span", {}, "right")),
        h("div", { class: "t-bad" }, h("b", {}, o.wrong), h("span", {}, "wrong")), h("div", {}, h("b", {}, o.skipped), h("span", {}, "skipped"))),
      r.strengths.length ? h("div", { class: "rc-row" }, h("span", { class: "small muted" }, "Strong in"), ...r.strengths.slice(0, 3).map(c => rcChip(c, "ok"))) : null,
      r.weaknesses.length ? h("div", { class: "rc-row" }, h("span", { class: "small muted" }, "Weak in"), ...r.weaknesses.slice(0, 3).map(c => rcChip(c, "bad"))) : null,
      r.weaknesses.length || r.main_not_adv.length ? h("div", {}, fixWeakBtn()) : null,
      !r.strengths.length && !r.weaknesses.length ? h("p", { class: "small muted", style: "margin:0" }, "Answer a few more questions in each chapter to see your strengths and weaknesses.") : null);
  }
  route(/^\/my\/report$/, async view => renderReport(view, await GET("/api/my/report"), { mine: true }), ["student"]);
  route(/^\/student-report\/(\d+)$/, async (view, id) => renderReport(view, await GET(`/api/students/${id}/report`), { mine: false }), ["central", "zone", "campus"]);
  function renderReport(view, r, opt) {
    const o = r.overall, mine = opt.mine, who = r.student;
    const bar = (t, label) => t && t.n ? h("div", { class: "rc-bar" }, h("span", { class: "small" }, label), h("div", { class: "rc-stack", role: "img", "aria-label": `${t.right} right, ${t.wrong} wrong, ${t.skipped} skipped of ${t.n}` },
        t.right ? h("i", { class: "r", style: `flex:${t.right}` }) : null, t.wrong ? h("i", { class: "w", style: `flex:${t.wrong}` }) : null, t.skipped ? h("i", { class: "s", style: `flex:${t.skipped}` }) : null),
      h("b", { class: "small" }, `${t.pct}%`), h("span", { class: "small muted" }, `of ${t.n}`)) : null;
    const chRow = (c, why) => h("div", { class: "rc-ch" }, h("div", { class: "rc-ch-h" }, h("div", { class: "pc-t" }, h("b", {}, c.chapter), h("span", { class: "small muted" }, `${capW(c.subject)} · ${c.n} answered · ${c.pct}% right`)),
        h("span", { class: "rc-pct " + (c.pct >= 75 ? "ok" : c.pct >= 45 ? "warn" : "bad") }, `${c.pct}%`)),
      why ? h("div", { class: "small" }, why) : null);
    const lvl = c => [c.main ? `JEE Main-level questions ${c.main.pct}% (of ${c.main.n})` : "", c.adv ? `Advanced-level ${c.adv.pct}% (of ${c.adv.n})` : ""].filter(Boolean).join(" · ");
    const tps = (L, word) => L && L.length ? `${word}: ${L.map(t => `${t.topic} (${t.pct}%)`).join(", ")}` : "";
    const sec = (title, sub, items) => items.length ? h("section", { class: "card" }, h("h2", {}, title), sub ? h("p", { class: "small muted", style: "margin:-4px 0 4px" }, sub) : null, h("div", { class: "rc-list" }, items)) : null;
    show(view, h("div", { class: "head" }, h("div", {}, mine ? h("a", { href: "#/my" }, "‹ Results") : h("a", { href: "#/weak-areas" }, "‹ Weak areas"),
        h("h1", {}, mine ? "My report card" : `Report card · ${who.name}`),
        h("p", { class: "sub" }, (!mine ? `Roll ${who.roll}${who.batch ? " · " + who.batch : ""}. ` : "") + (o.n ? `Built from ${o.n} questions answered in tests, practice, mock tests and PYQ papers.` : "The report card fills in as questions are answered in tests, practice, mock tests and PYQ papers.")))),
      o.n ? h("section", { class: "card" }, h("div", { class: "rc-nums" }, h("div", {}, h("b", {}, `${o.pct}%`), h("span", {}, "right overall")), h("div", { class: "t-ok" }, h("b", {}, o.right), h("span", {}, "right")),
        h("div", { class: "t-bad" }, h("b", {}, o.wrong), h("span", {}, "wrong")), h("div", {}, h("b", {}, o.skipped), h("span", {}, "skipped")))) : null,
      r.subjects.length ? h("section", { class: "card" }, h("h2", {}, "By subject"), h("div", { class: "rc-legend small" }, h("span", {}, h("i", { class: "r" }), "Right"), h("span", {}, h("i", { class: "w" }), "Wrong"), h("span", {}, h("i", { class: "s" }), "Skipped")),
        h("div", { class: "rc-list" }, r.subjects.map(sj => h("div", { class: "rc-sub" }, h("b", {}, capW(sj.subject)), bar(sj, "All questions"), bar(sj.main, "JEE Main level"), bar(sj.adv, "JEE Advanced level"))))) : null,
      Object.keys(r.by_source).length > 1 ? h("section", { class: "card" }, h("h2", {}, "Where you answered"), h("div", { class: "rc-list" }, Object.entries(r.by_source).map(([k, t]) => bar(t, RC_SRC[k])))) : null,
      sec("Strengths", "Chapters where you get 75% or more right.", r.strengths.map(c => chRow(c, [tps(c.strong_topics, "Best at"), lvl(c)].filter(Boolean).join(" · ")))),
      mine && (r.weaknesses.length || r.main_not_adv.length) ? h("section", { class: "card rc-fix" }, h("div", {}, h("h2", {}, "Strengthen your weak areas"),
        h("p", { class: "small muted", style: "margin:2px 0 0" }, "15 questions like the ones you got wrong in your weakest chapters, easier ones first. Get two right in a row and that mistake is marked Clarified.")), fixWeakBtn()) : null,
      sec("Weaknesses", mine ? "Chapters where you get less than 45% right. Work on these first." : "Chapters with less than 45% right.", r.weaknesses.map(c => chRow(c, [tps(c.weak_topics, "Weakest in"), lvl(c)].filter(Boolean).join(" · ")))),
      sec("Good at JEE Main level, struggling at Advanced", "You handle the easier questions; the harder ones need practice.", r.main_not_adv.map(c => chRow(c, lvl(c)))),
      sec("Getting there", "Between 45% and 75% right.", r.getting_there.map(c => chRow(c, tps(c.weak_topics, "Still weak in")))),
      sec("Chapters you skip most", "Questions left blank count as lost marks. Try at least the ones you half-know.", r.skips.map(c => h("div", { class: "rc-ch" }, h("div", { class: "rc-ch-h" }, h("div", { class: "pc-t" }, h("b", {}, c.chapter), h("span", { class: "small muted" }, capW(c.subject))),
        h("span", { class: "rc-pct warn" }, `${c.skipped} of ${c.n} skipped`))))),
      o.n && !r.chapters ? h("div", { class: "card" }, h("p", { class: "empty" }, "Answer at least 4 questions in a chapter to see it here.")) : null,
      mine && o.n ? h("div", {}, h("a", { class: "btn ghost", href: "#/practice/mistakes" }, "Go to my mistakes")) : null);
  }

  async function errorBankCard() {
    let r; try { r = await GET("/api/my/retries"); } catch (e) { return null; }
    if (!r.due) return null;
    return h("div", { class: "card", style: "border-left:4px solid var(--gold)" }, h("div", { class: "head" },
      h("div", {}, h("h2", {}, `${r.due} question${r.due === 1 ? "" : "s"} to retry today`),
        h("p", { class: "small muted", style: "margin:2px 0 0" }, "Concepts you got wrong, back with new numbers. Get each right twice in a row to clear it.")),
      h("button", { class: "btn gold", type: "button", onclick: startRetry }, "Start retry")));
  }
  async function startRetry() {
    try { const r = await POST("/api/my/retries/practice", {}); location.hash = `#/practice/${r.id}`; } catch (e) { toast(e.message); }
  }

  async function onlineTestsCard() {
    let r; try { r = await GET("/api/my/cbt"); } catch (e) { return null; }
    if (!r.tests.length) return null;
    const off = Date.now() - r.now;
    const when = ms => new Date(ms + off).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const rows = r.tests.filter(t => t.status !== "submitted" || !t.published).map(t => {
      const act = t.status === "open" ? h("a", { class: "btn gold small", href: `#/exam/${t.id}` }, "Start")
        : t.status === "in_progress" ? h("a", { class: "btn small", href: `#/exam/${t.id}` }, "Resume")
        : t.status === "submitted" ? h("span", { class: "pill ok" }, "Submitted")
        : t.status === "not_open" ? h("span", { class: "pill" }, `Opens ${when(t.opens_at)}`) : h("span", { class: "pill" }, "Closed");
      return h("div", { class: "result-row", style: "grid-template-columns:minmax(0,1fr) auto" },
        h("div", { class: "rr-main" }, h("b", {}, t.name), h("span", { class: "small muted" }, `${t.questions} questions · ${t.duration} minutes${t.closes_at && t.status === "open" ? ` · closes ${when(t.closes_at)}` : ""}`)), act);
    });
    return rows.length ? h("div", { class: "card" }, h("h2", {}, "Online tests"), h("div", { class: "results-list" }, rows)) : null;
  }

  route(/^\/exam\/(\d+)$/, async (view, id) => {
    await need("exam");
    const r = await GET("/api/my/cbt");
    const t = r.tests.find(x => x.id === +id);
    if (!t) throw new Error("This online test is not available to you.");
    if (t.status === "in_progress") return window.TPExam.exam(view, id);
    if (t.status !== "open") throw new Error(t.status === "submitted" ? "You have already submitted this test." : t.status === "not_open" ? "This test has not opened yet." : "This test is closed.");
    window.TPExam.instructions(view, t, () => window.TPExam.exam(view, id));
  }, ["student"]);

  // progress across tests: score trend, change from last test, subject strengths
  function progressView(tests) {
    const chron = tests.slice().reverse().slice(-10);
    const pct = t => (t.max ? Math.round((t.total / t.max) * 1000) / 10 : 0);
    const last = chron[chron.length - 1], prev = chron[chron.length - 2];
    const delta = prev ? Math.round((pct(last) - pct(prev)) * 10) / 10 : null;
    const W = 320, H = 150, L = 30, R = 10, T = 18, B = 26;
    const lo = Math.min(0, ...chron.map(pct)), hi = 100;
    const x = i => (chron.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (chron.length - 1));
    const y = v => T + ((hi - v) * (H - T - B)) / (hi - lo);
    const svgNS = "http://www.w3.org/2000/svg";
    const s = (tag, attrs, text) => { const e = document.createElementNS(svgNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
    const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "trend", role: "img", "aria-label": `Marks in your last ${chron.length} tests, as a percentage of full marks` });
    for (const v of [0, 50, 100]) svg.append(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }), s("text", { x: L - 6, y: y(v) + 3, "text-anchor": "end", class: "axis" }, `${v}%`));
    if (lo < 0) svg.append(s("line", { x1: L, x2: W - R, y1: y(lo), y2: y(lo), class: "grid" }));
    const pts = chron.map((t, i) => `${x(i)},${y(pct(t))}`).join(" ");
    if (chron.length > 1) svg.append(s("polygon", { points: `${x(0)},${y(lo)} ${pts} ${x(chron.length - 1)},${y(lo)}`, class: "area" }), s("polyline", { points: pts, class: "line" }));
    chron.forEach((t, i) => {
      const end = i === chron.length - 1;
      svg.append(s("circle", { cx: x(i), cy: y(pct(t)), r: end ? 4.5 : 3, class: end ? "dot end" : "dot" }));
      if (end || chron.length <= 6) svg.append(s("text", { x: x(i), y: y(pct(t)) - 8, "text-anchor": "middle", class: end ? "val end" : "val" }, `${Math.round(pct(t))}%`));
      if (chron.length <= 6 || i % 2 === (chron.length - 1) % 2) svg.append(s("text", { x: x(i), y: H - 8, "text-anchor": "middle", class: "axis" }, t.code));
    });
    const subj = {};
    for (const t of tests) for (const k in t.by_subject || {}) {
      const m = (t.subject_max || {})[k]; if (!m) continue;
      (subj[k] = subj[k] || []).push((t.by_subject[k] / m) * 100);
    }
    const rows = Object.entries(subj).map(([k, arr]) => ({ k, v: Math.round(arr.reduce((p, q) => p + q, 0) / arr.length) })).sort((p, q) => q.v - p.v);
    const weakest = rows.length > 1 ? rows[rows.length - 1] : null;
    const title = k => k[0] + k.slice(1).toLowerCase();
    return h("div", { class: "card" },
      h("div", { class: "head" }, h("h2", {}, "My progress"), h("span", { class: "small muted" }, `Last ${chron.length} test${chron.length === 1 ? "" : "s"}`)),
      h("div", { class: "stats" },
        h("div", { class: "stat gold" }, h("b", {}, `${Math.round(pct(last))}%`), h("span", {}, "Latest test")),
        delta != null ? h("div", { class: "stat " + (delta >= 0 ? "ok" : "warn") }, h("b", {}, `${delta >= 0 ? "+" : ""}${delta}%`), h("span", {}, "Change from the test before")) : null,
        h("div", { class: "stat" }, h("b", {}, `${last.rank_batch} / ${last.rank_batch_of}`), h("span", {}, "Latest batch rank"))),
      chron.length > 1 ? svg : null,
      rows.length ? h("div", { style: "display:grid;gap:6px" }, h("h3", {}, "Subjects, average across tests"), h("div", { class: "bars" }, rows.map(r =>
        h("div", { class: "barrow", style: "grid-template-columns:96px minmax(0,1fr) 44px" }, h("span", {}, title(r.k)),
          h("div", { class: "meter" }, h("i", { style: `width:${Math.max(0, Math.min(100, r.v))}%` + (weakest && r.k === weakest.k ? ";background:var(--warn)" : "") })),
          h("span", { class: "num" }, `${r.v}%`))))) : null,
      weakest ? h("p", { class: "small", style: "margin:0" }, "Focus area: ", h("b", {}, title(weakest.k)), ". Open a test and choose \"Wrong only\" to review those questions.") : null,
      subjectMarksTable(tests));
  }
  // every test as a row, each subject's marks as a column (newest first); tap a row to open the test
  function subjectMarksTable(tests) {
    const order = ["PHYSICS", "CHEMISTRY", "MATHEMATICS", "BIOLOGY", "BOTANY", "ZOOLOGY"];
    const keys = [...new Set(tests.flatMap(t => t.subjects || Object.keys(t.by_subject || {})))]
      .sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
    if (!keys.length) return null;
    const cap = k => k[0] + k.slice(1).toLowerCase();
    const open = t => (location.hash = `#/my/${t.id}`);
    const cell = (got, out) => out ? h("td", { class: "num" }, h("b", { class: got < 0 ? "t-bad" : "" }, got), h("span", { class: "muted small" }, ` / ${out}`),
      h("div", { class: "sm-bar" }, h("i", { style: `width:${Math.max(0, Math.min(100, (got / out) * 100))}%` }))) : h("td", { class: "num muted" }, "—");
    return h("div", { style: "display:grid;gap:6px" }, h("h3", {}, "Subject marks in each test"),
      h("div", { class: "tablebox" }, h("table", { class: "sm-table" },
        h("thead", {}, h("tr", {}, h("th", {}, "Test"), ...keys.map(k => h("th", { class: "num" }, cap(k))), h("th", { class: "num" }, "Total"), h("th", { class: "num" }, "Batch rank"))),
        h("tbody", {}, tests.map(t => h("tr", { tabindex: 0, onclick: () => open(t), onkeydown: e => e.key === "Enter" && open(t) },
          h("td", {}, h("b", {}, t.name), h("div", { class: "small muted" }, `${t.code} · ${fmtDate(t.test_date)}`)),
          ...keys.map(k => cell((t.by_subject || {})[k] ?? 0, (t.subject_max || {})[k] || 0)),
          cell(t.total, t.max), h("td", { class: "num" }, `${t.rank_batch} / ${t.rank_batch_of}`)))))));
  }
  route(/^\/my\/(\d+)$/, async (view, id) => reportView(view, await GET(`/api/my/tests/${id}`), h("a", { href: "#/my" }, "‹ My results")), ["student"]);

  // ================================================================ practice: chapter strength report and short practice tests from the bank
  const capS = x => (x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : "");
  async function startPractice(chapters, opts = {}) {
    try {
      const r = await POST("/api/my/practice", { chapters, count: opts.count || 10, level: opts.level || "", retry: opts.retry !== false, mode: opts.mode === "fixed" ? "fixed" : "adaptive" });
      location.hash = `#/practice/${r.id}`;
    } catch (e) { toast(e.message); }
  }
  // ---- adaptive practice: one question at a time; the next one is picked from the answers so far
  const AD_LV = l => lvPill(l);
  const adSecs = s => (s == null ? "—" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);
  const adBody = q => [q.fmt === "html" ? richNode(stemOnly(q)) : plainNode(stemOnly(q)), q.image ? h("img", { src: q.image, alt: "", style: "max-width:100%" }) : null,
    q.options && q.options.some(Boolean) ? h("div", { class: "opts" }, q.options.map((o, j) => (o ? h("div", {}, `(${"ABCD"[j]}) `, q.fmt === "html" ? richNode(o) : o) : null))) : null];
  const adSol = (q, open) => q.solution ? h("details", { open }, h("summary", {}, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(q.solution)) : null;
  const adTopic = q => q.topic || q.chapter;
  async function adaptiveView(view, P) {
    const back = h("a", { href: "#/practice" }, "‹ Practice");
    if (P.submitted_at) return adSummary(view, P, back);
    if (!P.current) { P = await GET(`/api/my/practice/${P.id}/next`); if (P.submitted_at) return adSummary(view, P, back); }
    const q = P.current;
    let ans = "";
    const head = h("div", { class: "head" }, h("div", {}, back, h("h1", {}, P.title),
        h("p", { class: "sub" }, `Adaptive practice · question ${q.no} of ${P.target}`)),
      h("button", { class: "btn ghost", type: "button", disabled: !P.answered, title: P.answered ? "" : "Answer a question first",
        onclick: () => modal((b, close) => b.append(h("h2", {}, "Stop here?"), h("p", {}, `You've answered ${P.answered} of ${P.target}. Your score and levels so far are kept.`),
          h("div", { class: "row" }, h("button", { class: "btn gold", type: "button", onclick: async () => { close(); try { await POST(`/api/my/practice/${P.id}/finish`, {}); render(); } catch (e) { toast(e.message); } } }, "Stop and see summary"),
            h("button", { class: "btn ghost", type: "button", onclick: close }, "Keep going")))) }, "Stop here"));
    const track = h("div", { class: "ad-track", "aria-label": "Answers so far" }, Array.from({ length: P.target }, (_, i) => {
      const it = P.items[i]; return h("i", { class: it ? (it.result === "correct" ? "ok" : it.result === "wrong" ? "bad" : "skip") : i === q.no - 1 ? "cur" : "", title: it ? `Q${i + 1}: ${it.result === "correct" ? "right" : it.result === "wrong" ? "wrong" : "skipped"}` : "" }); }));
    const checkBtn = h("button", { class: "btn gold", type: "button", disabled: true }, "Check answer");
    const skipBtn = h("button", { class: "btn ghost", type: "button" }, "I don't know");
    const answer = q.qtype === "single"
      ? h("div", { class: "pr-opts" + (prHasOpts(q) ? " list" : ""), role: "radiogroup", "aria-label": "Your answer" }, ["A", "B", "C", "D"].map((o, i) => h("button", { type: "button", role: "radio", "aria-checked": "false", class: "pr-opt", "data-o": o,
          onclick: e => { ans = ans === o ? "" : o; [...e.currentTarget.parentNode.children].forEach(x => { const on = x.dataset.o === ans; x.classList.toggle("on", on); x.setAttribute("aria-checked", String(on)); }); checkBtn.disabled = !ans; } },
          h("span", { class: "pr-ol" }, `(${o})`), prOptText(q, i))))
      : h("label", { class: "f", style: "max-width:220px" }, "Your answer (number)", h("input", { id: "ad-num", inputmode: "decimal", autocomplete: "off",
          oninput: e => { ans = e.target.value.replace(/[^0-9.\-]/g, "").slice(0, 12); e.target.value = ans; checkBtn.disabled = !ans; },
          onkeydown: e => { if (e.key === "Enter" && ans) checkBtn.click(); } }));
    const fb = h("div");
    const card = h("div", { class: "card pr-q" },
      h("div", { class: "qv-head" }, h("b", {}, `Question ${q.no}`), h("span", { class: "small muted" }, [capS(q.subject), q.chapter, q.topic].filter(Boolean).join(" · ")), AD_LV(q.level),
        q.retry ? h("span", { class: "pill warn" }, "Back with new numbers") : null),
      ...adBody(q), answer, h("div", { class: "row" }, checkBtn, skipBtn), fb);
    async function send(skip) {
      checkBtn.disabled = skipBtn.disabled = true;
      card.querySelectorAll(".pr-opt, #ad-num").forEach(x => (x.disabled = true));
      let r; try { r = await POST(`/api/my/practice/${P.id}/answer`, { qid: q.id, answer: ans, skip }); }
      catch (e) { toast(e.message); checkBtn.disabled = !ans; skipBtn.disabled = false; card.querySelectorAll(".pr-opt, #ad-num").forEach(x => (x.disabled = false)); return; }
      const right = r.result === "correct";
      const lvLine = r.move === "up" ? `Two right in a row on ${r.topic}. Moving up to ${r.level}.`
        : r.move === "down" ? `${r.topic} moves down to ${r.level}, to build it up again.` : null;
      const next = h("button", { class: "btn gold", type: "button", onclick: () => render() }, r.finished ? "See summary" : "Next question ›");
      checkBtn.remove(); skipBtn.remove();
      show(fb, h("div", { class: "ad-fb " + (right ? "ok" : "bad") },
        h("div", { class: "ad-fb-h" }, h("b", {}, right ? "Right" : r.result === "blank" ? "Skipped" : "Not right"),
          h("span", { class: "small" }, `Your answer: `, h("b", { class: "mono" }, r.given || "—"), ` · Correct answer: `, h("b", { class: "mono" }, r.answer || "—"))),
        lvLine ? h("p", { class: "ad-move " + r.move }, r.move === "up" ? "▲ " : "▼ ", lvLine) : null,
        r.comeback ? h("p", { class: "small", style: "margin:0" }, "A question like this comes back in a little while, with new numbers.") : null,
        r.clarified ? h("p", { class: "small t-ok", style: "margin:0" }, "Two right in a row: that mistake is now marked Clarified in My mistakes.") : null,
        adSol({ solution: r.solution, fmt: r.fmt }, !right), h("div", { class: "row" }, next)));
      next.focus();
    }
    checkBtn.onclick = () => ans && send(false);
    skipBtn.onclick = () => send(true);
    show(view, head, track, card);
  }
  function adSummary(view, P, back) {
    const n = P.items.length, right = P.items.filter(i => i.result === "correct").length, wrong = P.items.filter(i => i.result === "wrong").length;
    const secs = P.items.map(i => i.secs).filter(x => x != null), avg = secs.length ? Math.round(secs.reduce((a, b) => a + b, 0) / secs.length) : null;
    const topics = P.topics.slice().sort((a, b) => QLEVELS.indexOf(a.level) - QLEVELS.indexOf(b.level) || b.wrong - a.wrong);
    const arrow = t => QLEVELS.indexOf(t.level) > QLEVELS.indexOf(t.start) ? h("span", { class: "ad-move up" }, "▲ up from " + lvOf(t.start))
      : QLEVELS.indexOf(t.level) < QLEVELS.indexOf(t.start) ? h("span", { class: "ad-move down" }, "▼ down from " + lvOf(t.start)) : h("span", { class: "small muted" }, "same level");
    const work = topics.filter(t => t.wrong && (QLEVELS.indexOf(lvOf(t.level)) <= 1 || t.wrong >= t.right));
    show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, P.title),
        h("p", { class: "sub" }, `Adaptive practice · ${n} question${n === 1 ? "" : "s"}${P.submitted_at ? ` · ${new Date(P.submitted_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : ""}`)),
        h("button", { class: "btn gold", type: "button", onclick: () => startPractice(P.scopes, { count: P.target, mode: "adaptive" }) }, "Practise again")),
      P.ran_out ? h("div", { class: "card" }, h("p", { style: "margin:0" }, "These chapters ran out of new questions for you, so this practice ended early.")) : null,
      h("div", { class: "stats" }, h("div", { class: "stat gold" }, h("b", {}, `${P.score} / ${P.max}`), h("span", {}, "Score (+4 right, −1 wrong single-choice)")),
        h("div", { class: "stat ok" }, h("b", {}, right), h("span", {}, "Right")), h("div", { class: "stat warn" }, h("b", {}, wrong), h("span", {}, "Wrong")),
        h("div", { class: "stat" }, h("b", {}, n - right - wrong), h("span", {}, "Skipped")), h("div", { class: "stat" }, h("b", {}, adSecs(avg)), h("span", {}, "Average time"))),
      h("div", { class: "card" }, h("h2", {}, "Level reached"),
        h("p", { class: "small muted", style: "margin:2px 0 10px" }, "Your next practice on these chapters starts each subtopic at this level."),
        h("div", { class: "cr-list" }, topics.map(t => h("div", { class: "cr-row" }, AD_LV(t.level),
          h("div", {}, h("b", {}, t.topic || t.chapter), h("div", { class: "small muted" }, `${t.chapter} · ${t.right} of ${t.n} right`)), arrow(t)))),
        work.length ? h("p", { class: "small", style: "margin:12px 0 0" }, h("b", {}, "Work on next: "), work.map(t => t.topic || t.chapter).join(", ")) : null),
      h("details", { class: "card" }, h("summary", {}, h("b", {}, "Every question"), h("span", { class: "small muted" }, ` · ${n}`)),
        h("div", { style: "display:grid;gap:12px;margin-top:12px" }, P.items.map(q => { const tone = q.result === "correct" ? "ok" : q.result === "wrong" ? "bad" : "";
          return h("div", { class: "pr-review " + tone, style: "padding:10px 12px" }, h("div", { class: "qv-head" }, h("b", {}, `Q${q.no}`),
              h("span", { class: "pill " + tone }, q.result === "correct" ? "Right" : q.result === "wrong" ? "Wrong" : "Skipped"), AD_LV(q.level),
              h("span", { class: "small muted" }, [adTopic(q), adSecs(q.secs)].join(" · ")), q.move ? h("span", { class: "ad-move " + q.move }, q.move === "up" ? "▲ level up" : "▼ level down") : null),
            ...adBody(q), h("div", { class: "ra-facts" }, h("div", {}, h("span", {}, "Your answer"), h("b", { class: "mono" }, q.given || "—")), h("div", {}, h("span", {}, "Correct answer"), h("b", { class: "mono" }, q.answer || "—"))),
            adSol(q, q.result !== "correct")); }))));
  }
  // ================================================================ year plan: each batch type's calendar, teaching plan, exams and syllabus
  // One plan per batch type (all JB batches share it) or per batch made without a type. The central team makes and changes it;
  // every admin sees their own batches' plans and ticks the chapters their batches have finished.
  const PL_EXAM = { weekly: "Weekly test", cumulative: "Cumulative test", grand: "Grand test", board: "Board exam", jee: "JEE / NEET", other: "Other exam" };
  const PL_EVENT = { holiday: "Holiday", revision: "Revision", event: "Event", ptm: "Parents' meeting" };
  const PL_WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const PL_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const plTone = s => ({ Physics: "sp", Chemistry: "sc", Mathematics: "sm", Maths: "sm", Botany: "sb", Zoology: "sz" })[s] || "sx";
  const plDay = s => new Date(s + "T12:00:00");
  const plNice = (s, o) => plDay(s).toLocaleDateString("en-IN", o || { day: "numeric", month: "short" });
  const plLong = s => plNice(s, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const plAdd = (s, n) => { const d = plDay(s); d.setDate(d.getDate() + n); return attDay(d); };
  const plSpan = (a, b) => a === b ? plNice(a) : `${plNice(a)} – ${plNice(b)}`;
  const plDays = (a, b) => Math.round((plDay(b) - plDay(a)) / 864e5);
  const plPick = { get: () => { try { return JSON.parse(localStorage.getItem("tp-plan") || "{}"); } catch (e) { return {}; } },
    set: v => { try { localStorage.setItem("tp-plan", JSON.stringify({ ...plPick.get(), ...v })); } catch (e) { /* off */ } } };
  const plId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // the syllabus of an exam, one line per subject
  const plSylLines = syl => { const by = {}; for (const [s, c] of syl || []) (by[s] = by[s] || []).push(c); return Object.entries(by); };
  const plSylNode = (syl, max) => {
    const lines = plSylLines(syl);
    if (!lines.length) return h("span", { class: "muted small" }, "Syllabus not set yet");
    return h("div", { class: "pl-syl" }, lines.map(([s, cs]) => h("div", {}, h("b", { class: "pl-subj " + plTone(s) }, s), " ",
      max && cs.length > max ? [cs.slice(0, max).join(", "), " ", h("button", { class: "link small", type: "button", onclick: e => { e.target.replaceWith(", " + cs.slice(max).join(", ")); } }, `and ${cs.length - max} more`)] : cs.join(", "))));
  };

  route(/^\/plan$/, async view => {
    await structure();
    const targets = await GET("/api/plans");
    const keep = plPick.get(), today = attDay();
    const head = h("div", { class: "head" }, h("div", {}, h("h1", {}, "Year plan"),
      h("p", { class: "sub" }, "The year for each batch: what is taught when, every exam with its syllabus, and holidays.")));
    if (!targets.length) { show(view, head, h("div", { class: "card" }, h("p", { class: "empty" }, `No batches yet. Make batches on the ${LB.Zones} & batches page first.`))); return; }
    let key = targets.some(t => t.key === keep.key) ? keep.key : (targets.find(t => t.has_plan) || targets[0]).key;
    let tab = ["overview", "daily", "calendar", "teach", "exams", "events"].includes(keep.tab) ? keep.tab : "overview";
    let D = null, P = null, draft = false, batch = 0;
    const chips = h("div", { class: "att-chips", role: "group", "aria-label": "Batch types" }), body = h("div", { class: "pl-body" });
    const drawChips = () => show(chips, ...targets.map(t => h("button", { type: "button", class: "att-chip" + (t.key === key ? " on" : "") + (t.has_plan ? " done" : ""), "aria-pressed": String(t.key === key),
      onclick: () => { if (t.key === key) return; if (draft && !confirm("This new plan isn't saved. Leave it?")) return; key = t.key; plPick.set({ key, batch: 0 }); drawChips(); load(); } },
      h("b", {}, `${t.code} · ${LEVEL[t.level] || t.level}`), h("span", {}, `${t.batches.length} batch${t.batches.length === 1 ? "" : "es"} · ${t.has_plan ? "plan ready" : "no plan yet"}`))));

    async function load() {
      show(body, h("div", { class: "card" }, h("p", { class: "muted" }, "Opening…")));
      D = await GET(`/api/plans/${key}`); P = D.plan; draft = false;
      const kb = Number(plPick.get().batch) || 0;
      batch = D.target.batches.length === 1 ? D.target.batches[0].id : D.target.batches.some(b => b.id === kb) ? kb : 0;
      draw();
    }
    async function save(plan, log) {
      try {
        const r = await PUT(`/api/plans/${key}`, { plan, base: draft ? undefined : D.updated_at || 0, log });
        P = D.plan = r.plan; D.updated_at = r.updated_at; D.updated_by = state.me.name || state.me.username;
        const wasDraft = draft; draft = false;
        const t = targets.find(x => x.key === key); if (t) t.has_plan = true; drawChips();
        toast(wasDraft ? "Plan saved" : "Saved"); draw(); return true;
      } catch (e) { toast(e.message); return false; }
    }
    const change = (fn, log) => { const next = JSON.parse(JSON.stringify(P)); fn(next); if (draft) { P = next; draw(); return Promise.resolve(true); } return save(next, log); };

    // ---------- no plan yet: the starting-plan form
    function drawEmpty() {
      const t = D.target;
      if (!D.can_edit) { show(body, h("div", { class: "card" }, h("h2", {}, `No year plan for ${t.code} yet`), h("p", { class: "muted" }, "The central team hasn't made this plan yet."))); return; }
      const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0);
      const start = h("input", { type: "date", value: `${y}-04-01` }), end = h("input", { type: "date", value: `${y + 1}-03-31` });
      const teach = h("input", { type: "date", value: t.level === "11" ? `${y + 1}-02-28` : t.level === "12" ? `${y}-11-30` : `${y}-12-15` });
      const offs = PL_WEEK.map((d, i) => h("label", {}, h("input", { type: "checkbox", value: i, checked: i === 0 }), d));
      const testDay = h("select", {}, PL_WEEK.map((d, i) => h("option", { value: i, selected: i === 0 }, d)));
      const every = h("select", {}, h("option", { value: "1" }, "Every week"), h("option", { value: "2" }, "Every two weeks"), h("option", { value: "0" }, "No regular tests"));
      const monthly = h("input", { type: "checkbox", checked: true }), grand = h("input", { type: "checkbox", checked: true });
      const subs = Object.keys(D.syllabus).map(s => h("label", {}, h("input", { type: "checkbox", value: s, checked: ["Physics", "Chemistry", "Mathematics"].includes(s), onchange: () => drawRanges() }), s));
      // which chapters of each subject go in: a first and a last chapter from the question bank's chapter list
      const rng = {};
      Object.keys(D.syllabus).forEach(s => {
        const names = D.syllabus[s].map(c => c.chapter), pk = (D.picks || {})[s] || names;
        const opts = v => names.map((n, i) => h("option", { value: i, selected: i === v }, n));
        const a = Math.max(0, names.indexOf(pk[0])), z = Math.max(a, names.indexOf(pk[pk.length - 1]));
        const from = h("select", {}, opts(a)), to = h("select", {}, opts(z)), info = h("p", { class: "small muted", style: "margin:0" });
        const tell = () => { const i = Number(from.value), j = Number(to.value);
          info.textContent = j < i ? "The last chapter comes before the first one in the list." : `${j - i + 1} chapter${j === i ? "" : "s"}, with all their subtopics, in this order: ${names.slice(i, j + 1).join(", ")}`; };
        from.onchange = to.onchange = tell; tell();
        rng[s] = { from, to, names, box: h("div", { class: "pl-rng" }, h("b", { class: "pl-subj " + plTone(s) }, s), h("div", { class: "row" }, field("From chapter", from), field("To chapter", to)), info) };
      });
      const ranges = h("div", { class: "pl-rngs" });
      const drawRanges = () => show(ranges, subs.map(l => l.firstChild).filter(c => c.checked).map(c => rng[c.value].box));
      drawRanges();
      const err = h("p", { class: "err small", role: "alert" });
      const go = h("button", { class: "btn gold", type: "submit" }, "Make the plan");
      show(body, h("form", { class: "card", onsubmit: async e => {
        e.preventDefault(); err.textContent = ""; go.disabled = true; go.textContent = "Making…";
        try {
          const picked = subs.map(l => l.firstChild).filter(c => c.checked).map(c => c.value), chapters = {};
          for (const sj of picked) { const r = rng[sj], i = Number(r.from.value), j = Number(r.to.value);
            if (j < i) throw new Error(`In ${sj}, the last chapter comes before the first one.`); chapters[sj] = r.names.slice(i, j + 1); }
          const r = await POST(`/api/plans/${key}/draft`, { chapters, start: start.value, end: end.value, teach_end: teach.value,
            off_days: offs.map(l => l.firstChild).filter(c => c.checked).map(c => Number(c.value)), test_day: Number(testDay.value), test_every: Number(every.value),
            monthly: monthly.checked, grand: grand.checked, subjects: subs.map(l => l.firstChild).filter(c => c.checked).map(c => c.value) });
          P = r.plan; draft = true; tab = "overview"; draw();
        } catch (x) { err.textContent = x.message; go.disabled = false; go.textContent = "Make the plan"; }
      } },
        h("div", {}, h("h2", {}, `Make the year plan for ${t.code} (${LEVEL[t.level] || t.level})`),
          h("p", { class: "small muted", style: "margin:4px 0 0" }, `I spread the chapters you choose below, from your question bank's chapter list, over the teaching days, bigger chapters getting more days, and put tests on the test day with their syllabus filled in. You see it before anything is saved, and you can change every date afterwards.`)),
        h("div", { class: "row" }, field("Year starts", start), field("Teaching ends by", teach, "Revision and full-syllabus tests after this"), field("Year ends", end)),
        field("Weekly day off", h("div", { class: "checks pl-inline" }, offs)),
        h("div", { class: "row" }, field("Test day", testDay), field("Regular tests", every)),
        h("label", { class: "small chk-line" }, monthly, "Last test of each month covers everything taught so far (cumulative test)"),
        h("label", { class: "small chk-line" }, grand, "Full-syllabus grand test every week in the revision weeks"),
        field("Subjects", h("div", { class: "checks pl-inline" }, subs)),
        field("Chapters from the question bank", ranges, "The lists are your question bank's chapters, in the same order"),
        h("p", { class: "small muted", style: "margin:0" }, "Republic Day, Independence Day and Gandhi Jayanti are added as holidays. Add festivals, JEE and board exam dates once you see the plan."),
        err, h("div", { class: "row" }, go, D.plan ? h("button", { class: "btn ghost", type: "button", onclick: () => { P = D.plan; draft = false; draw(); } }, "Back to the saved plan") : null)));
    }

    // ---------- where the plan stands today (for the chosen batch, or planned only)
    const done = (c, b) => b && D.progress[b] ? D.progress[b][c.s + "|" + c.c] : null;
    function status(c, b) {
      const f = done(c, b);
      if (f) return { t: `Finished ${plNice(f)}`, cls: "ok", k: "done" };
      if (c.to < today) return b ? { t: "Behind plan", cls: "bad", k: "behind" } : { t: "Should be done", cls: "", k: "past" };
      if (c.from <= today) return { t: "Being taught", cls: "navy", k: "now" };
      return { t: "Coming", cls: "", k: "next" };
    }
    const subjects = () => [...new Set([...(P.subjects || []), ...P.chapters.map(c => c.s)])];
    const bySubject = s => P.chapters.filter(c => c.s === s).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    const batchName = id => (D.target.batches.find(b => b.id === id) || {}).name || "";
    const portalOn = d => D.tests.filter(t => t.test_date === d);
    // ---------- day by day: the subtopics taught on each teaching day of a chapter. The central team can write a chapter's days
    // themselves; otherwise its subtopics (from the chapter list) are spread over its teaching days in order.
    const PL_PRACTICE = "Practice and doubts";
    const holidaySet = () => { const set = new Set(); P.events.filter(e => e.kind === "holiday").forEach(e => { for (let d = e.from; d <= e.to; d = plAdd(d, 1)) set.add(d); }); return set; };
    const isOff = d => (P.off_days || []).includes(plDay(d).getDay());
    const teachDays = (c, hol) => { const out = []; for (let d = c.from; d <= c.to; d = plAdd(d, 1)) if (!isOff(d) && !hol.has(d)) out.push(d); return out; };
    const topicsOf = c => ((D.syllabus[c.s] || []).find(x => x.chapter === c.c) || {}).topics || [];
    function autoDays(c, m) {
      const t = topicsOf(c), n = t.length, out = [];
      if (!m) return out;
      if (!n) { for (let j = 0; j < m; j++) out.push(j ? `${c.c} (continued)` : c.c); return out; }
      if (m >= n) {
        const k = m >= n + 2 ? m - 1 : m; // a spare day at the end goes to practice
        for (let j = 0; j < k; j++) { const i = Math.floor(j * n / k); out.push(j && Math.floor((j - 1) * n / k) === i ? `${t[i]} (continued)` : t[i]); }
        if (k < m) out.push(PL_PRACTICE);
      } else for (let j = 0; j < m; j++) out.push(t.slice(Math.floor(j * n / m), Math.floor((j + 1) * n / m)).join(", "));
      return out;
    }
    function dayPlan(c, hol) {
      const ds = teachDays(c, hol || holidaySet()), auto = autoDays(c, ds.length), own = c.days;
      return ds.map((d, j) => ({ d, t: own ? (j === ds.length - 1 && own.length > ds.length ? own.slice(j).filter(Boolean).join(", ") : own[j] || PL_PRACTICE) : auto[j] }));
    }
    function dayMap() {
      const hol = holidaySet(), m = new Map(), order = subjects();
      for (const c of P.chapters) { const dp = dayPlan(c, hol); dp.forEach((x, i) => { if (!m.has(x.d)) m.set(x.d, []); m.get(x.d).push({ c, t: x.t, j: i + 1, n: dp.length }); }); }
      for (const v of m.values()) v.sort((a, b) => order.indexOf(a.c.s) - order.indexOf(b.c.s));
      return { m, hol };
    }
    // one day: its subtopics per subject, with any exam, holiday or event on it
    function dayRow(d, DM) {
      const x = DM.m.get(d) || [], ex = P.exams.filter(e => e.date === d), ev = P.events.filter(e => e.from <= d && e.to >= d), off = isOff(d);
      const tags = [...ex.map(e => h("span", { class: "pill warn" }, e.name)), ...ev.map(e => h("span", { class: "pill" + (e.kind === "holiday" ? " bad" : "") }, e.name))];
      return h("div", { class: "pl-dd" + (d === today ? " today" : "") + (off || DM.hol.has(d) ? " rest" : "") },
        h("div", { class: "pl-dd-d" }, h("b", {}, plNice(d, { weekday: "short", day: "numeric", month: "short" })), d === today ? h("span", { class: "small" }, "Today") : null),
        h("div", { class: "pl-dd-s" }, tags.length ? h("div", { class: "pl-dd-x" }, tags) : null,
          x.length ? x.map(r => h("div", { class: "pl-dd-i" }, h("b", { class: "pl-subj " + plTone(r.c.s) }, r.c.s),
            h("div", {}, D.can_edit ? h("button", { class: "pl-dd-t pl-dd-btn", type: "button", title: "Change this day's subtopics", onclick: () => oneDayBox(r.c, r.j - 1, d) }, r.t) : h("span", { class: "pl-dd-t" }, r.t), h("div", { class: "small muted" }, `${r.c.c} · day ${r.j} of ${r.n}`))))
            : tags.length ? null : h("span", { class: "muted small" }, off ? "Weekly day off" : DM.hol.has(d) ? "Holiday" : d > P.teach_end ? "Revision" : "No class planned")));
    }

    function draw() {
      if (!P) return drawEmpty();
      const t = D.target, inYear = today >= P.start && today <= P.end;
      const week = inYear ? Math.floor(plDays(P.start, today) / 7) + 1 : null, weeks = Math.ceil((plDays(P.start, P.end) + 1) / 7);
      const nextExam = P.exams.find(e => e.date >= today);
      const due = P.chapters.filter(c => c.to < today);
      const fin = batch ? P.chapters.filter(c => done(c, batch)).length : null;
      const behind = batch ? due.filter(c => !done(c, batch)).length : null;
      const tiles = h("div", { class: "stats" },
        h("div", { class: "stat" }, h("b", {}, inYear ? `Week ${week}` : today < P.start ? "Not started" : "Year over"), h("span", {}, `${plNice(P.start, { day: "numeric", month: "short", year: "numeric" })} to ${plNice(P.end, { day: "numeric", month: "short", year: "numeric" })} · ${weeks} weeks`)),
        h("div", { class: "stat gold" }, h("b", { class: "pl-tile-t" }, nextExam ? plNice(nextExam.date, { weekday: "short", day: "numeric", month: "short" }) : "None"), h("span", {}, nextExam ? `Next exam: ${nextExam.name}` : "No more exams in this plan")),
        batch ? h("div", { class: "stat " + (behind ? "warn" : "ok") }, h("b", {}, `${fin} of ${P.chapters.length}`), h("span", {}, behind ? `chapters finished · ${behind} behind plan` : "chapters finished · on track"))
          : h("div", { class: "stat ok" }, h("b", {}, `${due.length} of ${P.chapters.length}`), h("span", {}, "chapters planned to be done by today")),
        h("div", { class: "stat" }, h("b", {}, P.exams.length), h("span", {}, `exams · ${P.events.filter(e => e.kind === "holiday").length} holidays`)));
      const bsel = t.batches.length > 1 ? h("label", { class: "f pl-bsel" }, "Show progress for",
        h("select", { onchange: e => { batch = Number(e.target.value); plPick.set({ batch }); draw(); } },
          h("option", { value: 0, selected: !batch }, "All batches (plan only)"), t.batches.map(b => h("option", { value: b.id, selected: b.id === batch }, state.s.campuses.length > 1 ? `${b.name} · ${b.campus}` : b.name)))) : null;
      const TABS = [["overview", "This week"], ["daily", "Day by day"], ["calendar", "Calendar"], ["teach", "Teaching plan"], ["exams", "Exams & syllabus"], ["events", "Holidays & events"]];
      const tabs = h("div", { class: "tabs pl-tabs", role: "tablist" }, TABS.map(([k, l]) => h("a", { href: "#/plan", role: "tab", "aria-selected": String(k === tab), class: k === tab ? "on" : "",
        onclick: e => { e.preventDefault(); tab = k; plPick.set({ tab }); draw(); } }, l)));
      const pane = { overview: paneOverview, daily: paneDaily, calendar: paneCalendar, teach: paneTeach, exams: paneExams, events: paneEvents }[tab]();
      const bar = draft ? h("div", { class: "card pl-draft" }, h("div", {}, h("b", {}, "This is a new plan, not saved yet."), h("p", { class: "small muted", style: "margin:2px 0 0" }, "Look through it, change anything, then save. Nobody else sees it until you save.")),
        h("div", { class: "row shrink" }, h("button", { class: "btn gold", type: "button", onclick: () => save(P, "") }, "Save plan"), h("button", { class: "btn ghost", type: "button", onclick: () => { P = null; draft = false; draw(); } }, "Start again"), D.plan ? h("button", { class: "btn ghost", type: "button", onclick: () => { P = D.plan; draft = false; draw(); } }, "Keep the saved plan") : null)) : null;
      const foot = h("div", { class: "row pl-tools" },
        h("button", { class: "btn ghost small", type: "button", onclick: excel }, "Download Excel"),
        D.can_edit && !draft ? h("a", { class: "btn small gold", href: `#/material/plan?key=${key}` }, "Make this week's DPPs") : null,
        D.can_edit && !draft ? h("button", { class: "btn ghost small", type: "button", onclick: shiftBox }, "Move dates") : null,
        D.can_edit && !draft ? h("button", { class: "btn ghost small", type: "button", onclick: () => confirmBox(`Make a new plan for ${t.code}? This plan is replaced when you save the new one.`, "Make a new plan", async () => { P = null; draw(); }) }, "Make a new plan") : null,
        D.can_edit && !draft ? h("button", { class: "link danger-link small", type: "button", onclick: () => confirmBox(`Remove the year plan for ${t.code}? Chapter ticks for its batches stay.`, "Remove plan", async () => {
          try { await DEL(`/api/plans/${key}`); const x = targets.find(z => z.key === key); if (x) x.has_plan = false; drawChips(); D.plan = P = null; D.updated_at = null; draw(); toast("Plan removed"); } catch (e) { toast(e.message); } }) }, "Remove plan") : null,
        !draft && D.updated_at ? h("span", { class: "small muted" }, `Last changed ${new Date(D.updated_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}${D.updated_by ? " by " + D.updated_by : ""}`) : null);
      show(body, bar, h("div", { class: "pl-top" }, tiles, bsel), tabs, pane, foot);
    }

    // ---------- this week
    function paneOverview() {
      const wkEnd = plAdd(today, 6), ahead = plAdd(today, 30);
      const rows = subjects().map(s => {
        const list = bySubject(s), now = list.filter(c => c.from <= wkEnd && c.to >= today), next = list.find(c => c.from > wkEnd);
        return h("div", { class: "pl-now " + plTone(s) }, h("b", { class: "pl-subj " + plTone(s) }, s),
          now.length ? now.map(c => h("div", {}, h("span", { class: "pl-ch" }, c.c), h("span", { class: "small muted" }, ` ${plSpan(c.from, c.to)}`))) : h("div", { class: "muted small" }, today < P.start ? "Teaching hasn't started" : today > P.teach_end ? "Teaching finished: revision" : "No chapter this week"),
          next ? h("div", { class: "small muted" }, "Next: ", h("b", {}, next.c), ` from ${plNice(next.from)}`) : null);
      });
      const exams = P.exams.filter(e => e.date >= today && e.date <= ahead);
      const evs = P.events.filter(e => e.to >= today && e.from <= ahead);
      let progress = null;
      if (D.target.batches.length) {
        const due = P.chapters.filter(c => c.to < today);
        progress = h("div", { class: "card" }, h("h2", {}, "Batches against the plan"),
          h("p", { class: "small muted", style: "margin:0" }, "Each batch ticks the chapters it has finished, on the Teaching plan tab. Behind means the plan says it should be done and it isn't ticked."),
          h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Batch"), h("th", { class: "num" }, "Done"), h("th", { class: "num" }, "Due now"), h("th", { class: "num" }, "Behind"))),
            h("tbody", {}, D.target.batches.map(b => { const f = P.chapters.filter(c => done(c, b.id)).length, bh = due.filter(c => !done(c, b.id)).length;
              return h("tr", { tabindex: 0, onclick: () => { batch = b.id; plPick.set({ batch }); tab = "teach"; plPick.set({ tab }); draw(); } },
                h("td", {}, h("b", {}, b.name), state.s.campuses.length > 1 ? h("div", { class: "small muted" }, b.campus) : null), h("td", { class: "num" }, f), h("td", { class: "num" }, due.length),
                h("td", { class: "num" }, h("span", { class: "pill " + (bh ? "bad" : "ok") }, bh ? bh : "On track"))); })))));
      }
      const DM = dayMap(), week = []; for (let d = today; d <= wkEnd; d = plAdd(d, 1)) if (d >= P.start && d <= P.end) week.push(d);
      const daily = week.length ? h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Day by day this week"),
        h("button", { class: "link small", type: "button", onclick: () => { tab = "daily"; plPick.set({ tab }); draw(); } }, "Whole month")),
        h("div", { class: "pl-ddlist" }, week.map(d => dayRow(d, DM)))) : null;
      return h("div", {}, daily, h("div", { class: "grid2" },
        h("div", { class: "card" }, h("h2", {}, `Chapters this week · ${plNice(today)} to ${plNice(wkEnd)}`), rows),
        h("div", { class: "card" }, h("h2", {}, "Next 30 days"),
          exams.length || evs.length ? h("ul", { class: "pl-list" },
            [...exams.map(e => ({ d: e.date, n: h("li", { class: "pl-li exam" }, h("span", { class: "pl-date" }, plNice(e.date, { weekday: "short", day: "numeric", month: "short" })),
              h("div", {}, h("b", {}, e.name), " ", h("span", { class: "pill warn" }, PL_EXAM[e.kind] || "Exam"), plSylNode(e.syllabus, 6))) })),
            ...evs.map(e => ({ d: e.from, n: h("li", { class: "pl-li ev-" + e.kind }, h("span", { class: "pl-date" }, plSpan(e.from, e.to)), h("div", {}, h("b", {}, e.name), " ", h("span", { class: "pill" }, PL_EVENT[e.kind]))) }))]
              .sort((a, b) => a.d.localeCompare(b.d)).map(x => x.n)) : h("p", { class: "muted" }, "Nothing planned in the next 30 days.")),
        progress));
    }

    // ---------- day by day: a month at a time
    let ddMonth = null;
    function paneDaily() {
      if (!ddMonth || ddMonth < P.start.slice(0, 7) || ddMonth > P.end.slice(0, 7)) ddMonth = (today >= P.start && today <= P.end ? today : P.start).slice(0, 7);
      const f = plDay(ddMonth + "-01"), first = attDay(f), last = attDay(new Date(f.getFullYear(), f.getMonth() + 1, 0, 12));
      const DM = dayMap(), days = []; for (let d = first; d <= last; d = plAdd(d, 1)) if (d >= P.start && d <= P.end) days.push(d);
      const step = n => { const x = plDay(first); x.setMonth(x.getMonth() + n); ddMonth = attDay(x).slice(0, 7); draw(); };
      const nav = () => h("div", { class: "pl-dd-nav" }, h("button", { class: "btn small ghost", type: "button", disabled: first <= P.start, onclick: () => step(-1) }, "‹ Previous"),
        h("b", {}, `${PL_MON[f.getMonth()]} ${f.getFullYear()}`), h("button", { class: "btn small ghost", type: "button", disabled: last >= P.end, onclick: () => step(1) }, "Next ›"));
      return h("div", { class: "card" }, h("h2", {}, "Day by day"),
        h("p", { class: "small muted", style: "margin:0 0 10px" }, "Each chapter's subtopics are spread over its teaching days, in the order of your chapter list. Days off and holidays are skipped.",
          D.can_edit ? " Tap a subtopic to change it: the drop-down lists that chapter's subtopics from your question bank." : ""),
        nav(), h("div", { class: "pl-ddlist" }, days.map(d => dayRow(d, DM))), days.length > 10 ? nav() : null);
    }

    // ---------- calendar: the whole year, month by month; tap a day for what's on it
    function dayInfo(d) {
      return { teach: P.chapters.filter(c => c.from <= d && c.to >= d), exams: P.exams.filter(e => e.date === d), events: P.events.filter(e => e.from <= d && e.to >= d), portal: portalOn(d) };
    }
    function dayBox(d) {
      const x = dayInfo(d);
      modal((b, close) => b.append(h("h2", {}, plLong(d)),
        (P.off_days || []).includes(plDay(d).getDay()) ? h("p", { class: "muted small", style: "margin:0" }, "Weekly day off") : null,
        x.events.map(e => h("p", { style: "margin:0" }, h("span", { class: "pill" + (e.kind === "holiday" ? " bad" : "") }, PL_EVENT[e.kind]), " ", h("b", {}, e.name))),
        x.exams.map(e => h("div", { class: "pl-daycard" }, h("b", {}, e.name), " ", h("span", { class: "pill warn" }, PL_EXAM[e.kind]), plSylNode(e.syllabus),
          D.can_edit ? h("button", { class: "link small", type: "button", onclick: () => { close(); examBox(e); } }, "Change this exam") : null)),
        x.portal.map(t => h("p", { class: "small", style: "margin:0" }, "In the portal: ", h("a", { href: `#/tests/${t.id}` }, `${t.code} · ${t.name}`))),
        (() => { const DM = dayMap(), r = DM.m.get(d) || [];
          return r.length ? h("div", {}, h("h3", {}, "Taught on this day"), r.map(z => h("div", { class: "pl-dd-i" }, h("b", { class: "pl-subj " + plTone(z.c.s) }, z.c.s),
            h("div", {}, h("span", { class: "pl-dd-t" }, z.t), h("div", { class: "small muted" }, `${z.c.c} · day ${z.j} of ${z.n}`))))) : null; })(),
        h("div", { class: "row" }, D.can_edit ? h("button", { class: "btn small", type: "button", onclick: () => { close(); examBox({ date: d }); } }, "+ Exam on this day") : null,
          D.can_edit ? h("button", { class: "btn small ghost", type: "button", onclick: () => { close(); eventBox({ from: d, to: d, kind: "holiday" }); } }, "+ Holiday or event") : null,
          h("button", { class: "btn small ghost", type: "button", onclick: close }, "Close"))));
    }
    function paneCalendar() {
      const months = [];
      for (let m = P.start.slice(0, 7) + "-01"; m <= P.end; m = (() => { const d = plDay(m); d.setMonth(d.getMonth() + 1); return attDay(d); })()) months.push(m);
      const exams = new Map(), evs = new Map(), portal = new Set(D.tests.map(t => t.test_date));
      P.exams.forEach(e => exams.set(e.date, e));
      P.events.forEach(e => { for (let d = e.from; d <= e.to; d = plAdd(d, 1)) if (!evs.has(d) || e.kind === "holiday") evs.set(d, e); });
      const grid = h("div", { class: "pl-cal" }, months.map(m => {
        const d0 = plDay(m), first = d0.getDay(), n = new Date(d0.getFullYear(), d0.getMonth() + 1, 0).getDate();
        const cells = [];
        for (let i = 0; i < first; i++) cells.push(h("span", { class: "pl-c blank" }));
        for (let i = 1; i <= n; i++) {
          const d = m.slice(0, 8) + String(i).padStart(2, "0"), e = exams.get(d), v = evs.get(d);
          const out = d < P.start || d > P.end, off = (P.off_days || []).includes((first + i - 1) % 7);
          const cls = ["pl-c", out ? "out" : "", off ? "off" : "", v ? "ev-" + v.kind : "", e ? "ex-" + e.kind : "", portal.has(d) && !e ? "ex-portal" : "", d === today ? "today" : ""].filter(Boolean).join(" ");
          cells.push(out ? h("span", { class: cls }, i) : h("button", { type: "button", class: cls, title: [e && e.name, v && v.name].filter(Boolean).join(" · ") || null, "aria-label": `${plLong(d)}${e ? ", " + e.name : ""}${v ? ", " + v.name : ""}`, onclick: () => dayBox(d) }, i));
        }
        return h("div", { class: "pl-month" }, h("b", {}, `${PL_MON[d0.getMonth()]} ${d0.getFullYear()}`), h("div", { class: "pl-wk" }, ["S", "M", "T", "W", "T", "F", "S"].map(x => h("span", {}, x))), h("div", { class: "pl-days" }, cells));
      }));
      const key = h("div", { class: "pl-key small" }, [["ex-weekly", "Weekly test"], ["ex-cumulative", "Cumulative test"], ["ex-grand", "Grand test"], ["ex-jee", "JEE / board / other exam"], ["ex-portal", "Test in the portal"], ["ev-holiday", "Holiday"], ["ev-revision", "Revision"], ["ev-event", "Event or meeting"], ["off", "Weekly day off"]]
        .map(([c, l]) => h("span", {}, h("i", { class: "pl-c " + c }), l)));
      return h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "The year at a glance"), h("span", { class: "small muted" }, "Tap a day to see what's on it")), key, grid);
    }

    // ---------- teaching plan: chapters of each subject with dates, and each batch's ticks
    function chapterBox(c, isNew) {
      const subjSel = h("select", {}, Object.keys(D.syllabus).map(s => h("option", { value: s, selected: s === (c.s || subjects()[0]) }, s)));
      const after = isNew && !c.from ? (bySubject(c.s || subjects()[0]).map(x => x.to).sort().pop() || "") : "", f0 = c.from || (after ? plAdd(after, 1) : today);
      const chSel = h("select"), from = h("input", { type: "date", value: f0, required: true }), to = h("input", { type: "date", value: c.to || f0, required: true });
      const note = h("input", { type: "text", value: c.note || "", maxlength: 200, placeholder: "For example: faculty, book chapter, DPP numbers" });
      const fillCh = () => { const used = new Set(P.chapters.filter(x => x.s === subjSel.value).map(x => x.c));
        show(chSel, (D.syllabus[subjSel.value] || []).map(x => h("option", { value: x.chapter, disabled: used.has(x.chapter), selected: isNew && x.chapter === c.c }, x.chapter + (used.has(x.chapter) ? " (in the plan)" : "")))); };
      subjSel.onchange = fillCh; fillCh();
      modal((b, close) => b.append(h("form", { style: "display:grid;gap:10px", onsubmit: async e => {
        e.preventDefault(); if (to.value < from.value) { toast("The end date is before the start date."); return; }
        const ok = await change(p => {
          if (isNew) p.chapters.push({ s: subjSel.value, c: chSel.value, from: from.value, to: to.value, note: note.value.trim() });
          else { const x = p.chapters.find(y => y.s === c.s && y.c === c.c); if (x) Object.assign(x, { from: from.value, to: to.value, note: note.value.trim() }); }
        }, `${isNew ? "added" : "changed"} ${isNew ? chSel.value : c.c}`);
        if (ok) close(); } },
        h("h2", {}, isNew ? "Add a chapter" : c.c), isNew ? h("div", { class: "row" }, field("Subject", subjSel), field("Chapter", chSel)) : h("p", { class: "muted small", style: "margin:0" }, c.s),
        h("div", { class: "row" }, field("Starts", from), field("Ends", to)), field("Note", note),
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"),
          !isNew ? h("button", { class: "link danger-link", type: "button", onclick: async () => { if (await change(p => { p.chapters = p.chapters.filter(y => !(y.s === c.s && y.c === c.c)); }, `removed ${c.c}`)) close(); } }, "Take out of the plan") : null))));
    }
    // ---------- choosing a day's subtopics: drop-downs with the chapter's subtopics from the question bank
    const PL_OTHER = [PL_PRACTICE, "Revision", "Test and discussion"], PL_CONT = " (continued)", PL_OWN = "__own";
    const baseOf = v => String(v || "").endsWith(PL_CONT) ? v.slice(0, -PL_CONT.length) : String(v || "");
    // split a day's text back into the choices it was made of (subtopic names can hold commas, so known names are matched first)
    function splitDay(c, v) {
      const cands = [...topicsOf(c), ...PL_OTHER, c.c].sort((a, b) => b.length - a.length), out = [];
      let rest = String(v || "").trim();
      while (rest) {
        const hit = cands.find(x => rest === x || rest === x + PL_CONT || rest.startsWith(x + ", ") || rest.startsWith(x + PL_CONT + ", "));
        if (hit) { out.push(hit); rest = rest.slice(hit.length); if (rest.startsWith(PL_CONT)) rest = rest.slice(PL_CONT.length); }
        else { const k = rest.indexOf(", "); out.push({ own: k < 0 ? rest : rest.slice(0, k) }); rest = k < 0 ? "" : rest.slice(k); }
        if (rest.startsWith(", ")) rest = rest.slice(2);
      }
      return out.length ? out : [""];
    }
    // one drop-down (and a box to type in when "Write my own" is picked)
    function topicSel(c, v) {
      const t = topicsOf(c), own = typeof v === "object" ? v.own : "";
      const sel = h("select", { "aria-label": "Subtopic" },
        h("option", { value: "" }, "Choose…"),
        t.length ? h("optgroup", { label: `Subtopics of ${c.c}` }, t.map(x => h("option", { value: x, selected: x === v }, x))) : null,
        h("optgroup", { label: "Other" }, [...PL_OTHER, ...(t.length ? [] : [c.c])].map(x => h("option", { value: x, selected: x === v }, x)),
          h("option", { value: PL_OWN, selected: !!own }, "Write my own…")));
      const txt = h("input", { type: "text", value: own, maxlength: 200, placeholder: "What is taught", style: own ? "" : "display:none" });
      sel.onchange = () => { txt.style.display = sel.value === PL_OWN ? "" : "none"; if (sel.value === PL_OWN) txt.focus(); };
      return { el: h("div", { class: "pl-tsel" }, sel, txt), get: () => sel.value === PL_OWN ? txt.value.trim().replace(/,\s*/g, " ") : sel.value };
    }
    // a day's editor: one drop-down per subtopic, with "+ Another subtopic"
    function dayPicker(c, v) {
      const list = [], wrap = h("div", { class: "pl-dpick" }), add = h("button", { class: "link small", type: "button" }, "+ Another subtopic");
      const put = x => { const p = topicSel(c, x), row = h("div", { class: "pl-dprow" }, p.el);
        const item = { p, row }; list.push(item);
        if (list.length > 1) row.append(h("button", { class: "link small danger-link", type: "button", "aria-label": "Remove", onclick: () => { list.splice(list.indexOf(item), 1); row.remove(); } }, "Remove"));
        wrap.insertBefore(row, add); };
      wrap.append(add); add.onclick = () => put(""); splitDay(c, v).forEach(put);
      return { el: wrap, get: () => [...new Set(list.map(x => x.p.get()).filter(Boolean))].join(", ") };
    }
    // the same subtopic on the next day reads "(continued)", as when the days are spread out by themselves
    const withCont = vals => vals.map((v, j) => (j && v && v === vals[j - 1] ? v + PL_CONT : v));
    const sameCh = (p, x) => p.s === x.s && p.c === x.c;
    async function saveDays(c, base, log) {
      const vals = withCont(base.map(v => v || PL_PRACTICE)), auto = autoDays(c, vals.length), mine = vals.some((v, i) => v !== auto[i]);
      return change(p => { const x = p.chapters.find(y => sameCh(y, c)); if (x) { if (mine) x.days = vals; else delete x.days; } }, log);
    }
    function daysBox(c) {
      const dp = dayPlan(c), edit = D.can_edit;
      const picks = edit ? dp.map(x => dayPicker(c, baseOf(x.t))) : [];
      modal((b, close) => b.append(h("form", { style: "display:grid;gap:10px", onsubmit: async e => {
        e.preventDefault();
        if (await saveDays(c, picks.map(p => p.get()), `changed the days of ${c.c}`)) { close(); toast("Days saved"); } } },
        h("h2", {}, c.c), h("p", { class: "small muted", style: "margin:0" }, `${c.s} · ${dp.length} teaching day${dp.length === 1 ? "" : "s"}, ${plSpan(c.from, c.to)}. `,
          c.days ? "These days were chosen by hand." : "The subtopics are spread out by themselves, in the order of your question bank's chapter list."),
        dp.length ? h("div", { class: "pl-daysed" }, dp.map((x, i) => h("div", { class: "pl-dayed" }, h("span", { class: "small" }, plNice(x.d, { weekday: "short", day: "numeric", month: "short" })), edit ? picks[i].el : h("span", {}, x.t))))
          : h("p", { class: "muted" }, "This chapter has no teaching days: its dates fall on days off or holidays. Change its dates first."),
        edit && dp.length ? h("p", { class: "small muted", style: "margin:0" }, "Pick each day's subtopics from the drop-downs. A day left on Choose… becomes Practice and doubts. If the chapter's dates change later, the days keep this order.") : null,
        h("div", { class: "row" }, edit && dp.length ? h("button", { class: "btn", type: "submit" }, "Save days") : null,
          edit && c.days ? h("button", { class: "btn ghost", type: "button", onclick: async () => { if (await change(p => { const x = p.chapters.find(y => sameCh(y, c)); if (x) delete x.days; }, `spread ${c.c} out by itself again`)) { close(); toast("Spread out again"); } } }, "Spread out by itself again") : null,
          h("button", { class: "btn ghost", type: "button", onclick: close }, edit ? "Cancel" : "Close")))));
    }
    // change one day of a chapter, from the day-by-day list
    function oneDayBox(c, j, d) {
      const dp = dayPlan(c), pick = dayPicker(c, baseOf((dp[j] || {}).t));
      modal((b, close) => b.append(h("form", { style: "display:grid;gap:10px", onsubmit: async e => {
        e.preventDefault(); const base = dp.map(x => baseOf(x.t)); base[j] = pick.get();
        if (await saveDays(c, base, `changed ${plNice(d)} of ${c.c}`)) { close(); toast("Day saved"); } } },
        h("h2", {}, plLong(d)), h("p", { class: "small muted", style: "margin:0" }, `${c.s} · ${c.c} · day ${j + 1} of ${dp.length}`),
        field("Subtopics on this day", pick.el),
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "link small", type: "button", onclick: () => { close(); daysBox(c); } }, "All days of this chapter"),
          h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel")))));
    }
    function tickBox(c) {
      const when = h("input", { type: "date", value: done(c, batch) || today, max: today });
      const put = async v => { try { await PUT("/api/plan-progress", { batch_id: batch, subject: c.s, chapter: c.c, done_on: v });
        (D.progress[batch] = D.progress[batch] || {}); if (v) D.progress[batch][c.s + "|" + c.c] = v; else delete D.progress[batch][c.s + "|" + c.c]; draw(); toast(v ? "Ticked" : "Tick taken back"); } catch (e) { toast(e.message); } };
      modal((b, close) => b.append(h("h2", {}, `${batchName(batch)} finished ${c.c}?`), field("Finished on", when),
        h("div", { class: "row" }, h("button", { class: "btn gold", type: "button", onclick: () => { close(); put(when.value || today); } }, "Tick as finished"),
          done(c, batch) ? h("button", { class: "btn ghost", type: "button", onclick: () => { close(); put(null); } }, "Not finished") : null, h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"))));
    }
    function paneTeach() {
      const span = Math.max(1, plDays(P.start, P.end) + 1), pos = d => Math.max(0, Math.min(100, plDays(P.start, d) / span * 100));
      const months = []; for (let d = P.start.slice(0, 7) + "-01"; d <= P.end; d = (() => { const x = plDay(d); x.setMonth(x.getMonth() + 1); return attDay(x); })()) if (d >= P.start || d.slice(0, 7) === P.start.slice(0, 7)) months.push(d);
      const ruler = h("div", { class: "pl-ruler" }, months.map(m => h("span", { style: `left:${pos(m < P.start ? P.start : m)}%` }, PL_MON[plDay(m).getMonth()])),
        today >= P.start && today <= P.end ? h("i", { class: "pl-today", style: `left:${pos(today)}%`, title: "Today" }) : null);
      const cards = subjects().map(s => {
        const list = bySubject(s);
        const strip = h("div", { class: "pl-strip" }, list.map((c, i) => h("span", { class: "pl-seg " + plTone(s) + (i % 2 ? " alt" : "") + (status(c, batch).k === "behind" ? " behind" : ""), style: `left:${pos(c.from)}%;width:${Math.max(.6, pos(plAdd(c.to, 1)) - pos(c.from))}%`, title: `${c.c}: ${plSpan(c.from, c.to)}` })),
          today >= P.start && today <= P.end ? h("i", { class: "pl-today", style: `left:${pos(today)}%` }) : null);
        return h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, h("span", { class: "pl-subj " + plTone(s) }, s), ` · ${list.length} chapters`),
          D.can_edit ? h("button", { class: "btn small ghost", type: "button", onclick: () => chapterBox({ s }, true) }, "+ Chapter") : null),
          h("div", { class: "pl-gantt" }, ruler, strip),
          (() => { const inPlan = new Set(list.map(c => c.c)), miss = ((D.picks || {})[s] || []).filter(n => !inPlan.has(n));
            return D.can_edit && miss.length ? h("p", { class: "small pl-miss" }, `${miss.length} chapter${miss.length === 1 ? "" : "s"} from your question bank's ${LEVEL[D.target.level] || ""} list ${miss.length === 1 ? "is" : "are"} not in this plan yet. Tap one to add it: `,
              miss.map((n, i) => [i ? ", " : "", h("button", { class: "link small", type: "button", title: "Add to the plan", onclick: () => chapterBox({ s, c: n }, true) }, n)])) : null; })(),
          h("div", { class: "tablebox" }, h("table", { class: "pl-table" }, h("thead", {}, h("tr", {}, h("th", {}, "#"), h("th", {}, "Chapter"), h("th", {}, "Dates"), h("th", { class: "num" }, "Days"), h("th", {}, batch ? `${batchName(batch)}` : "Status"), h("th", {}, ""))),
            h("tbody", {}, list.map((c, i) => { const st = status(c, batch), nb = !batch && D.target.batches.length > 1 ? D.target.batches.filter(b => done(c, b.id)).length : null;
              return h("tr", { class: st.k === "now" ? "pl-row-now" : "" }, h("td", { class: "muted" }, i + 1), h("td", { class: "wrap" }, h("b", {}, c.c), c.note ? h("div", { class: "small muted" }, c.note) : null),
                h("td", {}, plSpan(c.from, c.to)), h("td", { class: "num" }, plDays(c.from, c.to) + 1),
                h("td", {}, h("span", { class: "pill " + st.cls }, st.t), nb != null && nb ? h("span", { class: "small muted" }, ` ${nb}/${D.target.batches.length} batches done`) : null),
                h("td", { class: "pl-act" }, batch ? h("button", { class: "btn small " + (done(c, batch) ? "ghost" : ""), type: "button", onclick: () => tickBox(c) }, done(c, batch) ? "Change" : "Tick") : null,
                  h("button", { class: "link small", type: "button", onclick: () => daysBox(c) }, "Days"),
                  D.can_edit ? h("button", { class: "link small", type: "button", onclick: () => chapterBox(c, false) }, "Edit") : null)); })))));
      });
      return h("div", { class: "pl-teach" }, h("p", { class: "small muted", style: "margin:0" }, batch ? `Ticks are for ${batchName(batch)}. Choose another batch at the top.` : D.target.batches.length > 1 ? "Choose a batch at the top to tick the chapters it has finished." : ""),
        P.teach_end < P.end ? h("p", { class: "small", style: "margin:0" }, `Teaching ends ${plLong(P.teach_end)}. After that: revision and full-syllabus tests until ${plLong(P.end)}.`) : null, cards);
    }

    // ---------- exams and their syllabus
    function examBox(e) {
      const isNew = !e.id;
      const date = h("input", { type: "date", value: e.date || today, required: true }), name = h("input", { type: "text", value: e.name || "", maxlength: 100, required: true, placeholder: "For example: Weekly test 12, JEE Main Session 1" });
      const kind = h("select", {}, Object.entries(PL_EXAM).map(([k, l]) => h("option", { value: k, selected: k === (e.kind || "weekly") }, l)));
      const note = h("input", { type: "text", value: e.note || "", maxlength: 300, placeholder: "For example: paper pattern, venue, timing" });
      const picked = new Set((e.syllabus || []).map(([s, c]) => s + "|" + c));
      const boxes = h("div", { class: "pl-sylpick" });
      const drawBoxes = () => show(boxes, subjects().map(s => h("div", {}, h("b", { class: "pl-subj " + plTone(s) }, s),
        h("div", { class: "checks" }, bySubject(s).map(c => h("label", {}, h("input", { type: "checkbox", checked: picked.has(s + "|" + c.c), onchange: ev => { ev.target.checked ? picked.add(s + "|" + c.c) : picked.delete(s + "|" + c.c); } }), c.c))))));
      drawBoxes();
      const fill = mode => { const d = date.value || today, prev = P.exams.filter(x => x.date < d && x.id !== e.id && ["weekly", "cumulative"].includes(x.kind)).map(x => x.date).sort().pop() || P.start;
        picked.clear();
        P.chapters.filter(c => mode === "all" ? true : mode === "sofar" ? c.from < d : c.from < d && c.to >= prev).forEach(c => picked.add(c.s + "|" + c.c)); drawBoxes(); };
      modal((b, close) => b.append(h("form", { style: "display:grid;gap:10px", onsubmit: async ev => {
        ev.preventDefault();
        const syl = []; subjects().forEach(s => bySubject(s).forEach(c => { if (picked.has(s + "|" + c.c)) syl.push([s, c.c]); }));
        (e.syllabus || []).forEach(([s, c]) => { if (picked.has(s + "|" + c) && !syl.some(x => x[0] === s && x[1] === c)) syl.push([s, c]); });   // chapters no longer in the teaching plan stay
        const ok = await change(p => {
          const row = { id: e.id || plId(), date: date.value, name: name.value.trim(), kind: kind.value, syllabus: syl, note: note.value.trim() };
          if (isNew) p.exams.push(row); else { const i = p.exams.findIndex(x => x.id === e.id); if (i >= 0) p.exams[i] = row; }
          p.exams.sort((a, b2) => a.date.localeCompare(b2.date));
        }, `${isNew ? "added" : "changed"} exam ${name.value.trim()}`);
        if (ok) close(); } },
        h("h2", {}, isNew ? "Add an exam" : "Change exam"), h("div", { class: "row" }, field("Date", date), field("Type", kind)), field("Name", name), field("Note", note),
        h("div", {}, h("h3", {}, "Syllabus"), h("div", { class: "row shrink", style: "margin:6px 0" },
          h("button", { class: "btn small ghost", type: "button", onclick: () => fill("since") }, "Taught since the last test"),
          h("button", { class: "btn small ghost", type: "button", onclick: () => fill("sofar") }, "Everything taught so far"),
          h("button", { class: "btn small ghost", type: "button", onclick: () => fill("all") }, "Full syllabus"),
          h("button", { class: "btn small ghost", type: "button", onclick: () => { picked.clear(); drawBoxes(); } }, "Clear"))),
        boxes,
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"),
          !isNew ? h("button", { class: "link danger-link", type: "button", onclick: async () => { if (await change(p => { p.exams = p.exams.filter(x => x.id !== e.id); }, `removed exam ${e.name}`)) close(); } }, "Delete exam") : null))));
    }
    function paneExams() {
      const planned = new Set(P.exams.map(e => e.date));
      const extra = D.tests.filter(t => !planned.has(t.test_date) && t.test_date >= P.start && t.test_date <= P.end);
      const rows = [...P.exams.map(e => ({ d: e.date, e })), ...extra.map(t => ({ d: t.test_date, t }))].sort((a, b) => a.d.localeCompare(b.d));
      const nextId = (P.exams.find(e => e.date >= today) || {}).id;
      let lastM = "";
      const list = h("div", { class: "pl-exams" }, rows.map(r => {
        const m = r.d.slice(0, 7), mh = m !== lastM ? h("h3", { class: "pl-mh" }, plNice(r.d, { month: "long", year: "numeric" })) : null; lastM = m;
        if (r.t) return [mh, h("div", { class: "pl-exam portal" + (r.d < today ? " past" : "") }, h("span", { class: "pl-date" }, plNice(r.d, { weekday: "short", day: "numeric", month: "short" })),
          h("div", {}, h("a", { href: `#/tests/${r.t.id}` }, h("b", {}, r.t.name)), " ", h("span", { class: "pill navy" }, "Test in the portal"), " ", h("span", { class: "small muted" }, r.t.code),
            r.t.chapters.length ? h("div", { class: "small" }, "Paper covers: ", plSylNode(r.t.chapters, 8)) : h("div", { class: "small muted" }, "Not in the year plan. Its questions aren't linked, so its chapters aren't known."),
            D.can_edit ? h("button", { class: "link small", type: "button", onclick: () => examBox({ date: r.t.test_date, name: r.t.name, kind: "weekly", syllabus: r.t.chapters }) }, "Add to the year plan") : null))];
        const e = r.e, linked = portalOn(e.date);
        return [mh, h("div", { class: "pl-exam k-" + e.kind + (r.d < today ? " past" : "") + (e.id === nextId ? " next" : "") },
          h("span", { class: "pl-date" }, plNice(e.date, { weekday: "short", day: "numeric", month: "short" })),
          h("div", {}, h("b", {}, e.name), " ", h("span", { class: "pill warn" }, PL_EXAM[e.kind]), e.note ? h("span", { class: "small muted" }, " · " + e.note) : null,
            plSylNode(e.syllabus, 10),
            linked.length ? h("div", { class: "small" }, "In the portal: ", linked.map((t, i) => [i ? ", " : "", h("a", { href: `#/tests/${t.id}` }, `${t.code} · ${t.name}`)])) : r.d >= today ? h("div", { class: "small muted" }, "No test made in the portal for this day yet") : null),
          D.can_edit ? h("button", { class: "link small pl-edit", type: "button", onclick: () => examBox(e) }, "Edit") : null)];
      }));
      return h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, "Exams and their syllabus"), h("p", { class: "small muted", style: "margin:2px 0 0" }, `${P.exams.length} in the plan${extra.length ? `, ${extra.length} more made in the portal for these batches` : ""}. A test made in the portal for the same day shows beside the planned exam.`)),
        D.can_edit ? h("button", { class: "btn small", type: "button", onclick: () => examBox({}) }, "+ Exam") : null),
        rows.length ? list : h("p", { class: "muted" }, "No exams yet."));
    }

    // ---------- holidays and events
    function eventBox(e) {
      const isNew = !e.id;
      const from = h("input", { type: "date", value: e.from || today, required: true }), to = h("input", { type: "date", value: e.to || e.from || today, required: true });
      const name = h("input", { type: "text", value: e.name || "", maxlength: 100, required: true, placeholder: "For example: Sankranti, Diwali, Parents' meeting" });
      const kind = h("select", {}, Object.entries(PL_EVENT).map(([k, l]) => h("option", { value: k, selected: k === (e.kind || "holiday") }, l)));
      modal((b, close) => b.append(h("form", { style: "display:grid;gap:10px", onsubmit: async ev => {
        ev.preventDefault(); if (to.value < from.value) { toast("The end date is before the start date."); return; }
        const ok = await change(p => { const row = { id: e.id || plId(), from: from.value, to: to.value, name: name.value.trim(), kind: kind.value };
          if (isNew) p.events.push(row); else { const i = p.events.findIndex(x => x.id === e.id); if (i >= 0) p.events[i] = row; } p.events.sort((a, b2) => a.from.localeCompare(b2.from)); }, `${isNew ? "added" : "changed"} ${name.value.trim()}`);
        if (ok) { close(); if (isNew && kind.value === "holiday") toast("Holiday added. Use Move dates if chapters should move for it."); } } },
        h("h2", {}, isNew ? "Add a holiday or event" : "Change"), h("div", { class: "row" }, field("From", from), field("To", to)), h("div", { class: "row" }, field("Name", name), field("Type", kind)),
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel"),
          !isNew ? h("button", { class: "link danger-link", type: "button", onclick: async () => { if (await change(p => { p.events = p.events.filter(x => x.id !== e.id); }, `removed ${e.name}`)) close(); } }, "Delete") : null))));
    }
    function paneEvents() {
      return h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Holidays and events"), D.can_edit ? h("button", { class: "btn small", type: "button", onclick: () => eventBox({}) }, "+ Holiday or event") : null),
        h("p", { class: "small muted", style: "margin:0" }, `Weekly day off: ${(P.off_days || []).length ? P.off_days.map(i => PL_WEEK[i]).join(", ") : "none"}.`),
        P.events.length ? h("ul", { class: "pl-list" }, P.events.map(e => h("li", { class: "pl-li ev-" + e.kind + (e.to < today ? " past" : "") }, h("span", { class: "pl-date" }, plSpan(e.from, e.to)),
          h("div", {}, h("b", {}, e.name), " ", h("span", { class: "pill" + (e.kind === "holiday" ? " bad" : "") }, PL_EVENT[e.kind]), e.to > e.from ? h("span", { class: "small muted" }, ` · ${plDays(e.from, e.to) + 1} days`) : null),
          D.can_edit ? h("button", { class: "link small pl-edit", type: "button", onclick: () => eventBox(e) }, "Edit") : null))) : h("p", { class: "muted" }, "None yet."));
    }

    // ---------- move dates (an unplanned holiday, a late start) and Excel
    function shiftBox() {
      const from = h("input", { type: "date", value: today, required: true }), days = h("input", { type: "number", value: 1, min: -120, max: 120, step: 1, required: true });
      modal((b, close) => b.append(h("form", { style: "display:grid;gap:10px", onsubmit: async e => {
        e.preventDefault();
        try { const r = await POST(`/api/plans/${key}/shift`, { from: from.value, days: Number(days.value), base: D.updated_at || 0 }); P = D.plan = r.plan; D.updated_at = r.updated_at; close(); toast("Dates moved"); draw(); }
        catch (x) { toast(x.message); } } },
        h("h2", {}, "Move dates"), h("p", { class: "small muted", style: "margin:0" }, "Every chapter, exam and event from this date on moves by the number of days. Holidays stay on their own dates. Use a minus number to move earlier."),
        h("div", { class: "row" }, field("From", from), field("Days to move", days)),
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Move"), h("button", { class: "btn ghost", type: "button", onclick: close }, "Cancel")))));
    }
    async function excel() {
      try { await need("xlsx"); } catch (e) { toast(e.message); return; }
      const t = D.target, wb = XLSX.utils.book_new(), nice = d => plDay(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
      const teach = [["Subject", "Chapter", "Starts", "Ends", "Days", "Note", ...t.batches.map(b => `${b.name} finished`)]];
      subjects().forEach(s => bySubject(s).forEach(c => teach.push([s, c.c, nice(c.from), nice(c.to), plDays(c.from, c.to) + 1, c.note || "", ...t.batches.map(b => done(c, b.id) ? nice(done(c, b.id)) : "")])));
      const ex = [["Date", "Day", "Exam", "Type", ...subjects().map(s => `${s} syllabus`), "Note"]];
      P.exams.forEach(e => { const by = Object.fromEntries(plSylLines(e.syllabus)); ex.push([nice(e.date), PL_WEEK[plDay(e.date).getDay()], e.name, PL_EXAM[e.kind], ...subjects().map(s => (by[s] || []).join(", ")), e.note || ""]); });
      const ev = [["From", "To", "Name", "Type"]]; P.events.forEach(e => ev.push([nice(e.from), nice(e.to), e.name, PL_EVENT[e.kind]]));
      const DM = dayMap(), dd = [["Date", "Day", ...subjects(), "Exam", "Holiday or event"]];
      for (let d = P.start; d <= P.end; d = plAdd(d, 1)) {
        const r = DM.m.get(d) || [], exs = P.exams.filter(e => e.date === d).map(e => e.name).join(", "), evs = P.events.filter(e => e.from <= d && e.to >= d).map(e => e.name).join(", ");
        if (!r.length && !exs && !evs) continue;
        dd.push([nice(d), PL_WEEK[plDay(d).getDay()], ...subjects().map(s => r.filter(z => z.c.s === s).map(z => `${z.t} (${z.c.c})`).join("; ")), exs, evs]);
      }
      const add = (rows, name, w) => { const ws = XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = w.map(x => ({ wch: x })); XLSX.utils.book_append_sheet(wb, ws, name); };
      add(dd, "Day by day", [13, 11, ...subjects().map(() => 48), 24, 24]); add(teach, "Teaching plan", [14, 40, 13, 13, 6, 30, ...t.batches.map(() => 16)]); add(ex, "Exams", [13, 11, 30, 16, ...subjects().map(() => 50), 30]); add(ev, "Holidays and events", [13, 13, 34, 16]);
      download(`Year_plan_${t.code}.xlsx`, new Blob([XLSX.write(wb, { type: "array", bookType: "xlsx" })], { type: "application/octet-stream" }));
    }

    show(view, head, chips, body);
    drawChips(); load();
  }, ["central", "zone", "campus"]);

  // ================================================================ attendance: everyone starts present, tap the absent ones, save
  const attDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const attShift = (day, n) => { const d = new Date(day + "T12:00:00"); d.setDate(d.getDate() + n); return attDay(d); };
  const attNice = day => new Date(day + "T12:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  const attPick = { get: () => { try { return JSON.parse(localStorage.getItem("tp-att") || "{}"); } catch (e) { return {}; } },
    set: v => { try { localStorage.setItem("tp-att", JSON.stringify(v)); } catch (e) { /* off */ } } };
  route(/^\/attendance$/, async view => {
    await structure();
    const keep = attPick.get();
    let day = attDay(), batchId = Number(keep.batch) || 0;
    const head = h("div", { class: "head" }, h("div", {}, h("h1", {}, "Attendance"), h("p", { class: "sub" }, "Everyone starts as present. Tap the students who are absent, then save.")),
      h("a", { class: "btn ghost", href: "#/attendance/report" }, "Monthly report"));
    const chips = h("div", { class: "att-chips", role: "group", "aria-label": "Batches" }), body = h("div");
    async function drawChips() {
      const t = await GET(`/api/attendance/today?day=${day}`);
      if (!t.batches.length) { show(chips); show(body, h("div", { class: "card" }, h("p", { class: "empty" }, "No batches with students yet."))); return false; }
      if (!t.batches.some(b => b.id === batchId)) batchId = t.batches[0].id;
      show(chips, ...t.batches.map(b => h("button", { type: "button", class: "att-chip" + (b.id === batchId ? " on" : "") + (b.taken ? " done" : ""), "aria-pressed": String(b.id === batchId),
        onclick: () => { batchId = b.id; attPick.set({ batch: b.id }); drawChips(); drawBatch(); } },
        h("b", {}, state.s.campuses.length > 1 ? batchFull(b.id) : b.name), h("span", {}, b.taken ? `✓ ${b.present}/${b.students}` : `${b.students} · not taken`))));
      return true;
    }
    async function drawBatch() {
      const r = await GET(`/api/attendance?batch_id=${batchId}&day=${day}`);
      const absent = new Set(r.record ? r.record.absent : []);
      let dirty = false;
      const q = h("input", { type: "search", placeholder: "Find a student", "aria-label": "Find a student", class: "att-q" });
      const list = h("ul", { class: "att-list" }), bar = h("div", { class: "att-bar" });
      const saveBtn = h("button", { class: "btn gold", type: "button" }, r.record ? "Save changes" : "Save attendance");
      const counts = h("div", { class: "att-counts", "aria-live": "polite" });
      const drawCounts = () => { const a = r.students.filter(x => absent.has(x.id)).length;
        show(counts, h("span", { class: "ok-t" }, h("b", {}, r.students.length - a), " present"), h("span", { class: a ? "bad-t" : "" }, h("b", {}, a), " absent"));
        saveBtn.textContent = r.record && !dirty ? "Saved ✓" : r.record ? "Save changes" : "Save attendance"; saveBtn.disabled = !!r.record && !dirty; };
      const drawList = () => { const f = q.value.trim().toLowerCase();
        show(list, ...r.students.filter(x => !f || (x.name || "").toLowerCase().includes(f) || String(x.roll || "").includes(f)).map(x => {
          const ab = absent.has(x.id);
          return h("li", {}, h("button", { type: "button", class: "att-row" + (ab ? " ab" : ""), "aria-pressed": String(ab), "aria-label": `${x.name}, ${ab ? "absent" : "present"}. Tap to change.`,
            onclick: () => { ab ? absent.delete(x.id) : absent.add(x.id); dirty = true; drawList(); drawCounts(); } },
            h("span", { class: "att-roll" }, x.roll || ""), h("span", { class: "att-name" }, x.name || x.roll), h("span", { class: "att-st" }, ab ? "Absent" : "Present"))); })); };
      q.oninput = drawList;
      saveBtn.onclick = async () => {
        saveBtn.disabled = true; saveBtn.textContent = "Saving…";
        try { const x = await PUT("/api/attendance", { batch_id: batchId, day, absent: [...absent] }); toast(`Saved: ${x.present} present, ${x.absent} absent`);
          r.record = { absent: [...absent], who: state.me.name || state.me.username, at: Date.now() }; dirty = false; drawCounts(); drawChips(); }
        catch (e) { toast(e.message); saveBtn.disabled = false; drawCounts(); }
      };
      const future = day > r.today;
      show(body, h("div", { class: "card att-card" },
        h("div", { class: "att-top" }, h("div", {}, h("h2", {}, batchFull(batchId) || r.batch.name), h("p", { class: "small muted", style: "margin:2px 0 0" },
            r.record ? `Taken by ${r.record.who || "someone"} at ${new Date(r.record.at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}. Tap to change, then save.` : "Not taken yet for this day.")),
          h("div", { class: "row", style: "gap:6px" }, h("button", { class: "btn small ghost", type: "button", onclick: () => { absent.clear(); dirty = true; drawList(); drawCounts(); } }, "All present"))),
        r.students.length > 12 ? q : null, list),
        future ? h("p", { class: "err small" }, "This date is in the future.") : h("div", { class: "att-bar" }, counts, saveBtn));
      drawList(); drawCounts();
    }
    const dayLbl = h("b", { class: "att-day" });
    const dateIn = h("input", { type: "date", "aria-label": "Date", max: attDay(), onchange: e => { if (e.target.value) setDay(e.target.value); } });
    const next = h("button", { class: "btn small ghost", type: "button", "aria-label": "Next day", onclick: () => setDay(attShift(day, 1)) }, "›");
    async function setDay(d) { day = d > attDay() ? attDay() : d; dateIn.value = day; dayLbl.textContent = day === attDay() ? `Today, ${attNice(day)}` : attNice(day); next.disabled = day >= attDay();
      if (await drawChips()) drawBatch(); }
    show(view, head, h("div", { class: "att-date" }, h("button", { class: "btn small ghost", type: "button", "aria-label": "Previous day", onclick: () => setDay(attShift(day, -1)) }, "‹"), dayLbl, next, dateIn), chips, body);
    setDay(day);
  }, ["central", "zone", "campus"]);

  route(/^\/attendance\/report$/, async view => {
    await structure();
    const t = await GET("/api/attendance/today");
    if (!t.batches.length) { show(view, h("h1", {}, "Attendance report"), h("div", { class: "card" }, h("p", { class: "empty" }, "No batches with students yet."))); return; }
    const keep = attPick.get();
    const bSel = h("select", { "aria-label": "Batch" }, t.batches.map(b => h("option", { value: b.id }, batchFull(b.id) || b.name)));
    bSel.value = String(t.batches.some(b => b.id === Number(keep.batch)) ? keep.batch : t.batches[0].id);
    const mIn = h("input", { type: "month", "aria-label": "Month", value: attDay().slice(0, 7), max: attDay().slice(0, 7) });
    const out = h("div"); let last = null;
    async function load() {
      const r = last = await GET(`/api/attendance/report?batch_id=${bSel.value}&month=${mIn.value}`);
      if (!r.days.length) { show(out, h("div", { class: "card" }, h("p", { class: "empty" }, "No attendance taken in this month."))); return; }
      const low = r.students.filter(x => x.pct != null && x.pct < 75);
      const avg = Math.round(r.days.reduce((a, d) => a + d.present / (d.present + d.absent || 1), 0) / r.days.length * 100);
      show(out, h("div", { class: "stats" }, h("div", { class: "stat" }, h("b", {}, r.days.length), h("span", {}, "Days taken")),
          h("div", { class: "stat ok" }, h("b", {}, `${avg}%`), h("span", {}, "Average attendance")),
          h("div", { class: "stat " + (low.length ? "warn" : "") }, h("b", {}, low.length), h("span", {}, "Students below 75%"))),
        h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Students"), h("button", { class: "btn small ghost", type: "button", onclick: xl }, "Download Excel")),
          h("div", { class: "tablebox" }, h("table", { class: "att-rep" }, h("thead", {}, h("tr", {}, h("th", {}, "Roll"), h("th", {}, "Name"), h("th", { class: "num" }, "Present"), h("th", { class: "num" }, "%"),
              ...r.days.map(d => h("th", { class: "att-d", title: attNice(d.day) }, d.day.slice(8))))),
            h("tbody", {}, r.students.map(x => h("tr", { class: x.pct != null && x.pct < 75 ? "att-low" : "" }, h("td", { class: "mono" }, x.roll || ""), h("td", {}, x.name, x.left ? h("span", { class: "small muted" }, " (left)") : null),
              h("td", { class: "num" }, x.days ? `${x.days - x.absent.length}/${x.days}` : "—"), h("td", { class: "num" }, h("b", {}, x.pct == null ? "—" : `${x.pct}%`)),
              ...r.days.map(d => { const ab = x.absent.includes(d.day); return h("td", { class: "att-d" + (ab ? " a" : "") }, ab ? "A" : "·"); }))))))));
    }
    async function xl() {
      await need("xlsx"); const r = last;
      const rows = r.students.map(x => Object.assign({ Roll: x.roll, Name: x.name, Present: x.days - x.absent.length, Days: x.days, "Attendance %": x.pct },
        Object.fromEntries(r.days.map(d => [d.day, x.absent.includes(d.day) ? "A" : "P"]))));
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Attendance"); XLSX.writeFile(wb, `attendance-${r.batch.name}-${r.month}.xlsx`);
    }
    bSel.onchange = () => { attPick.set({ batch: Number(bSel.value) }); load(); }; mIn.onchange = load;
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/attendance" }, "‹ Attendance"), h("h1", {}, "Attendance report"),
        h("p", { class: "sub" }, "A month of one batch. A = absent. Students below 75% are marked."))),
      h("div", { class: "card" }, h("div", { class: "row filters" }, bSel, mIn)), out);
    load();
  }, ["central", "zone", "campus"]);

  // students: a small card on their home page
  async function attendanceCard() {
    let r; try { r = await GET("/api/my/attendance"); } catch (e) { return null; }
    if (!r.days) return null;
    const low = r.pct < 75;
    return h("div", { class: "card att-mine" + (low ? " low" : "") }, h("div", { class: "head" },
      h("div", {}, h("h2", {}, `Attendance this month: ${r.pct}%`),
        h("p", { class: "small muted", style: "margin:2px 0 0" }, `${r.days - r.absent.length} of ${r.days} days present` + (r.absent.length ? ` · absent on ${r.absent.map(d => new Date(d + "T12:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" })).join(", ")}` : " · no absences") + (low ? ". Below 75%." : ""))))); }

  // ================================================================ enquiries (admission leads)
  const ENQ_ST = [["new", "New", "navy"], ["contacted", "Contacted", ""], ["visit", "Visit / demo fixed", "warn"], ["visited", "Visited", ""],
    ["admitted", "Admitted", "ok"], ["not_interested", "Not interested", "bad"], ["lost", "Joined elsewhere", "bad"]];
  const ENQ_OPEN = ["new", "contacted", "visit", "visited"];
  const enqSt = k => ENQ_ST.find(s => s[0] === k) || ENQ_ST[0];
  const enqPill = k => h("span", { class: "pill " + enqSt(k)[2] }, enqSt(k)[1]);
  const ENQ_CLASS = ["Class 6", "Class 7", "Class 8", "Class 9", "Class 10", "Class 11", "Class 12", "12th passed (long term)", "Other"];
  const ENQ_BOARD = ["CBSE", "State Board", "ICSE", "IB / IGCSE", "Other"];
  const ENQ_COURSE = ["JEE (Main + Advanced)", "JEE Main", "NEET", "EAPCET", "Foundation (Class 6–10)", "Olympiads", "Not decided"];
  const ENQ_SOURCE = ["Friend / relative", "Our student", "School seminar", "Banner / hoarding", "Newspaper", "Instagram / Facebook / YouTube", "Google search", "Walked in", "Phone call", "Other"];
  const ymd = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
  const ago = t => { const d = Math.floor((new Date(ymd()) - new Date(ymd(new Date(Number(t))))) / 864e5);
    return d <= 0 ? "Today" : d === 1 ? "Yesterday" : d < 7 ? `${d} days ago` : new Date(Number(t)).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: d > 300 ? "numeric" : undefined }); };
  const waLink = m => `https://wa.me/91${m}`;
  // the form boxes, shared by the public form and staff "Add enquiry"
  function enqFields(v, campuses, opts = {}) {
    v = v || {};
    const inp = (name, attrs) => h("input", Object.assign({ id: "enq-" + name, name, value: v[name] || "", autocomplete: "off" }, attrs));
    const sel = (name, list, ph, attrs) => { const s = h("select", Object.assign({ id: "enq-" + name, name }, attrs), h("option", { value: "" }, ph), list.map(x => h("option", { value: x }, x)));
      if (v[name] && !list.includes(v[name])) s.append(h("option", { value: v[name] }, v[name])); s.value = v[name] || ""; return s; };
    const els = {
      student: inp("student", { required: true, maxlength: 80, autocapitalize: "words" }),
      father: inp("father", { required: true, maxlength: 80, autocapitalize: "words" }),
      mother: inp("mother", { maxlength: 80, autocapitalize: "words" }),
      mobile: inp("mobile", { required: true, type: "tel", inputmode: "numeric", maxlength: 14, pattern: "[0-9 +]{10,14}", autocomplete: "tel" }),
      mobile2: inp("mobile2", { type: "tel", inputmode: "numeric", maxlength: 14 }),
      email: inp("email", { type: "email", maxlength: 120, autocomplete: "email" }),
      klass: sel("klass", ENQ_CLASS, "Choose class", { required: true }),
      board: sel("board", ENQ_BOARD, "Choose board"),
      school: inp("school", { required: true, maxlength: 160 }),
      course: sel("course", ENQ_COURSE, "Choose course"),
      area: inp("area", { maxlength: 120 }),
      source: sel("source", ENQ_SOURCE, "Choose one"),
      message: h("textarea", { id: "enq-message", name: "message", rows: 3, maxlength: 1000 }, v.message || "")
    };
    let campus = null;
    if (campuses.length > 1 && !opts.fixedCampus) {
      campus = h("select", { id: "enq-campus", required: true }, h("option", { value: "" }, `Choose ${LB.campus}`), campuses.map(c => h("option", { value: c.id }, c.name)));
      campus.value = v.campus_id ? String(v.campus_id) : "";
    }
    const el = h("div", { class: "enq-grid" },
      h("h3", { class: "enq-sec" }, "Student"),
      field("Student's name *", els.student), field("Present class *", els.klass),
      field("School / college *", els.school), field("Board", els.board),
      field("Course interested in", els.course), campus ? field(`${LB.Campus} *`, campus) : null,
      h("h3", { class: "enq-sec" }, "Parents and contact"),
      field("Father's / guardian's name *", els.father), field("Mother's name", els.mother),
      field("Mobile number *", els.mobile, "10 digits. We'll call or WhatsApp on this."), field("Other mobile number", els.mobile2),
      field("Email", els.email), field("Area / locality", els.area),
      opts.noSource ? null : field("How did you hear about us?", els.source),
      opts.noMessage ? null : h("label", { class: "f enq-wide" }, "Any question or message", els.message));
    const read = () => { const o = {}; for (const [k, e] of Object.entries(els)) o[k] = e.value.trim(); if (campus) o.campus_id = campus.value; return o; };
    return { el, read, els };
  }
  // ---- the public form (no login): #/enquiry or #/enquiry/<campus code>
  async function enquiryPublic(view, code) {
    const F = await GET("/api/enquiry-form");
    await GET("/api/brand").then(b => b.labels && setLabels(b.labels.zone, b.labels.campus)).catch(() => {});
    const pre = code ? F.campuses.find(c => (c.code && c.code.toUpperCase() === code.toUpperCase()) || String(c.id) === code) : null;
    const brand = h("div", { class: "enq-brand" }, F.logo ? h("img", { src: F.logo, alt: F.institute || "Logo" }) : null,
      h("div", {}, h("div", { class: "enq-org" }, F.institute || "Admissions"), pre ? h("div", { class: "small" }, pre.name + ` ${LB.campus}`) : F.tagline ? h("div", { class: "small" }, F.tagline) : null));
    const draw = () => {
      const f = enqFields(pre ? { campus_id: pre.id } : {}, F.campuses, { fixedCampus: !!pre });
      const consent = h("input", { type: "checkbox", id: "enq-consent", required: true });
      const trap = h("input", { name: "website", tabindex: "-1", autocomplete: "off", "aria-hidden": "true", class: "enq-trap" });
      const err = h("p", { class: "err", role: "alert" }), go = h("button", { class: "btn gold enq-go", type: "submit" }, "Send enquiry");
      const form = h("form", { class: "card enq-card", novalidate: true, onsubmit: async e => {
        e.preventDefault(); err.textContent = "";
        const v = f.read(), miss = [["student", "the student's name"], ["klass", "the present class"], ["school", "the school"], ["father", "the father's / guardian's name"], ["mobile", "the mobile number"]].find(([k]) => !v[k]);
        if (miss) { err.textContent = `Please fill ${miss[1]}.`; f.els[miss[0]].focus(); return; }
        if (!/^[6-9]\d{9}$/.test(v.mobile.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, ""))) { err.textContent = "Please enter a valid 10-digit mobile number."; f.els.mobile.focus(); return; }
        if (F.campuses.length > 1 && !pre && !v.campus_id) { err.textContent = `Please choose the ${LB.campus}.`; $("#enq-campus").focus(); return; }
        if (!consent.checked) { err.textContent = "Please tick the box to agree to be contacted."; consent.focus(); return; }
        go.disabled = true; go.textContent = "Sending…";
        try { await POST("/api/enquiry-form", Object.assign(v, { campus_id: pre ? pre.id : v.campus_id, consent: true, website: trap.value })); done(v); }
        catch (x) { err.textContent = x.message; go.disabled = false; go.textContent = "Send enquiry"; }
      } }, brand, h("h1", {}, "Admission enquiry"), h("p", { class: "sub" }, "Please fill in the student's details. Our counsellor will contact you soon."),
        f.el, trap, h("label", { class: "chk-line enq-consent" }, consent, "I agree to be contacted by the institute by phone, SMS or WhatsApp about admissions."), err, go);
      show(view, form); window.scrollTo(0, 0);
    };
    const done = v => {
      let n = 30;
      const left = h("span", {}, String(n));
      const again = h("button", { class: "btn gold", type: "button", onclick: () => { clearInterval(tk); draw(); } }, "Fill another enquiry");
      show(view, h("div", { class: "card enq-card enq-done" }, brand, h("div", { class: "enq-tick", "aria-hidden": "true" }, "✓"),
        h("h1", {}, "Thank you!"), h("p", {}, `We have received the enquiry for `, h("b", {}, v.student), `. Our team will contact you on `, h("b", {}, v.mobile.replace(/\D/g, "").slice(-10)), "."),
        again, h("p", { class: "small muted" }, "A fresh form opens in ", left, " seconds.")));
      const tk = setInterval(() => { n--; left.textContent = String(n); if (n <= 0 || !left.isConnected) { clearInterval(tk); if (left.isConnected) draw(); } }, 1000);
      window.scrollTo(0, 0);
    };
    draw();
  }
  // ---- staff: the tracker
  const enqFilter = { q: "", st: "open", campus: "", klass: "", when: "" };
  route(/^\/enquiries$/, async view => {
    const r = await GET("/api/enquiries"), rows = r.rows, today = ymd();
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
    const due = rows.filter(e => ENQ_OPEN.includes(e.status) && e.follow_up && e.follow_up <= today);
    const thisMonth = rows.filter(e => Number(e.created_at) >= monthStart.getTime());
    const admittedM = thisMonth.filter(e => e.status === "admitted").length;
    const tile = (n, label, tone, onclick) => h("button", { type: "button", class: "stat enq-stat " + (tone || ""), onclick }, h("b", {}, n), h("span", {}, label));
    const f = enqFilter;
    const q = h("input", { type: "search", placeholder: "Search name, mobile, school…", value: f.q, "aria-label": "Search", oninput: () => { f.q = q.value; draw(); } });
    const mk = (key, first, list) => { const s = h("select", { "aria-label": first, onchange: () => { f[key] = s.value; draw(); } }, h("option", { value: "" }, first), list.map(([v, t]) => h("option", { value: v }, t))); s.value = f[key]; return s; };
    const stSel = mk("st", "All statuses", [["open", "Open (not closed)"], ["due", "Follow-up due"], ...ENQ_ST.map(s => [s[0], s[1]])]);
    const cSel = r.campuses.length > 1 ? mk("campus", `All ${LB.campuses}`, r.campuses.map(c => [String(c.id), c.name])) : null;
    const kSel = mk("klass", "All classes", ENQ_CLASS.map(c => [c, c]));
    const wSel = mk("when", "Any date", [["0", "Today"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["month", "This month"]]);
    const setSt = v => () => { f.st = v; stSel.value = v; draw(); };
    const list = h("div", { class: "enq-list" }), count = h("p", { class: "small muted", style: "margin:0" });
    let shown = [];
    function draw() {
      const s = f.q.toLowerCase().replace(/\s+/g, " ").trim(), digits = s.replace(/\D/g, "");
      const since = f.when === "month" ? monthStart.getTime() : f.when !== "" ? new Date(addDays(-Number(f.when)) + "T00:00").getTime() : 0;
      shown = rows.filter(e => (f.st === "" || (f.st === "open" ? ENQ_OPEN.includes(e.status) : f.st === "due" ? due.includes(e) : e.status === f.st))
        && (!f.campus || String(e.campus_id) === f.campus) && (!f.klass || e.klass === f.klass) && Number(e.created_at) >= since
        && (!s || [e.student, e.father, e.mother, e.school, e.area].some(x => String(x || "").toLowerCase().includes(s)) || (digits.length >= 3 && (e.mobile.includes(digits) || e.mobile2.includes(digits)))));
      count.textContent = `${shown.length} enquir${shown.length === 1 ? "y" : "ies"} shown`;
      show(list, shown.length ? shown.map(e => {
        const late = ENQ_OPEN.includes(e.status) && e.follow_up && e.follow_up <= today;
        return h("article", { class: "card enq-row" + (late ? " late" : "") },
          h("a", { class: "enq-main", href: `#/enquiries/${e.id}` },
            h("div", { class: "enq-name" }, h("b", {}, e.student), " ", enqPill(e.status), e.visits > 1 ? h("span", { class: "pill warn" }, `came ${e.visits}×`) : null),
            h("div", { class: "small muted" }, [e.father ? "Father: " + e.father : "", e.klass, e.school, e.course].filter(Boolean).join(" · ")),
            h("div", { class: "small" }, ago(e.created_at), r.campuses.length > 1 && e.campus ? ` · ${e.campus}` : "",
              e.follow_up && ENQ_OPEN.includes(e.status) ? h("span", { class: late ? "enq-late" : "" }, ` · Follow-up ${e.follow_up === today ? "today" : fmtDate(e.follow_up)}`) : null),
            e.last_note ? h("div", { class: "small muted enq-note1" }, "“", e.last_note, "”") : null),
          h("div", { class: "enq-acts" }, h("a", { class: "btn small", href: `tel:${e.mobile}` }, "Call ", e.mobile),
            h("a", { class: "btn small ghost", href: waLink(e.mobile), target: "_blank", rel: "noopener" }, "WhatsApp")));
      }) : h("div", { class: "card" }, h("p", { class: "empty" }, rows.length ? "No enquiries match these filters." : "No enquiries yet. Open the reception form (button above) on a tablet at the front desk, or print its QR code poster.")));
    }
    const xl = async () => {
      if (!shown.length) return toast("Nothing to download");
      await need("xlsx");
      const data = shown.map(e => ({ Date: new Date(Number(e.created_at)).toLocaleDateString("en-IN"), Student: e.student, "Father / guardian": e.father, Mother: e.mother, Mobile: e.mobile, "Other mobile": e.mobile2, Email: e.email,
        Class: e.klass, Board: e.board, School: e.school, Course: e.course, Campus: e.campus || "", Area: e.area, "Heard from": e.source, Message: e.message, Status: enqSt(e.status)[1], "Follow-up": e.follow_up, "Times enquired": e.visits, "Last note": e.last_note || "" }));
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), "Enquiries"); XLSX.writeFile(wb, `enquiries-${ymd()}.xlsx`);
    };
    show(view, h("div", { class: "head" }, h("div", {}, h("h1", {}, "Enquiries"), h("p", { class: "sub" }, "Admission enquiries from the reception form and phone calls. Open one to update its status, plan a follow-up and add notes.")),
        h("div", { class: "row shrink" }, h("button", { class: "btn ghost", type: "button", onclick: () => receptionBox(r.campuses) }, "Reception form & QR"),
          h("a", { class: "btn gold", href: "#/enquiries/new" }, "+ Add enquiry"))),
      h("div", { class: "stats" }, tile(rows.filter(e => e.status === "new").length, "New — not yet called", "t-blue", setSt("new")),
        tile(due.length, "Follow-ups due today or missed", due.length ? "warn" : "", setSt("due")),
        tile(thisMonth.length, "Enquiries this month", "", () => { f.when = "month"; f.st = ""; wSel.value = "month"; stSel.value = ""; draw(); }),
        tile(admittedM, `Admitted from this month's (${thisMonth.length ? Math.round(admittedM * 100 / thisMonth.length) : 0}%)`, "ok", setSt("admitted"))),
      h("div", { class: "row enq-filters" }, q, stSel, cSel, kSel, wSel, h("span", { style: "flex:1" }), h("button", { class: "btn small ghost", type: "button", onclick: xl }, "Download Excel")),
      count, list);
    draw();
  }, ["central", "zone", "campus"]);
  // reception: the form's link and QR code for each campus
  async function receptionBox(campuses) {
    await need("qrcode");
    const all = campuses.length ? campuses : [{ id: "", name: "" }];
    const one = campuses.length === 1;
    const pick = h("select", { "aria-label": `${LB.Campus}` }, all.map(c => h("option", { value: c.id }, c.name || `All ${LB.campuses}`)));
    const box = h("div", { class: "enq-qr" });
    const drawQ = async () => {
      const c = all.find(x => String(x.id) === pick.value) || all[0];
      let code = "";
      if (c.id) { const s = await structure(); const cc = s.campuses.find(x => x.id === c.id); code = (cc && cc.code) || String(c.id); }
      const url = `${location.origin}/#/enquiry${code ? "/" + code : ""}`;
      const qr = qrcode(0, "M"); qr.addData(url); qr.make();
      show(box, h("div", { class: "enq-qr-img", html: qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true, alt: "QR code for the enquiry form" }) }),
        h("div", { class: "enq-qr-txt" }, h("p", { class: "small", style: "margin:0" }, h("b", {}, c.name ? c.name + ` ${LB.campus}` : "Enquiry form")),
          h("input", { readonly: true, value: url, "aria-label": "Form link", onclick: e => e.target.select() }),
          h("div", { class: "row" }, h("button", { class: "btn small", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch (e) { toast("Select the link and copy it"); } } }, "Copy link"),
            h("a", { class: "btn small ghost", href: url, target: "_blank", rel: "noopener" }, "Open the form"),
            h("a", { class: "btn small gold", href: `#/enquiries/poster/${encodeURIComponent(code || "all")}` }, "Print QR poster"))));
    };
    pick.onchange = drawQ;
    modal((b, close) => {
      b.append(h("div", { style: "display:grid;gap:12px" }, h("h2", {}, "Reception form"),
        h("p", { class: "small", style: "margin:0" }, "Parents fill this form themselves — no login needed. Keep it open on a tablet at the front desk (it clears itself 30 seconds after each enquiry), or print the QR poster so parents can fill it on their own phones. Every enquiry lands here."),
        one ? null : field(`${LB.Campus}`, pick), box, h("button", { class: "btn ghost", type: "button", onclick: close }, "Close")));
      drawQ();
    });
  }
  route(/^\/enquiries\/poster\/([\w-]+)$/, async (view, code) => {
    await need("qrcode");
    const F = await GET("/api/enquiry-form");
    await GET("/api/brand").then(b => b.labels && setLabels(b.labels.zone, b.labels.campus)).catch(() => {});
    const c = code === "all" ? null : F.campuses.find(x => (x.code && x.code.toUpperCase() === code.toUpperCase()) || String(x.id) === code);
    const url = `${location.origin}/#/enquiry${c ? "/" + (c.code || c.id) : ""}`;
    const qr = qrcode(0, "M"); qr.addData(url); qr.make();
    document.body.classList.add("print-mode");
    const leave = () => { document.body.classList.remove("print-mode"); window.removeEventListener("hashchange", leave); };
    window.addEventListener("hashchange", leave);
    show(view, h("div", { class: "no-print row", style: "margin-bottom:12px" }, h("a", { href: "#/enquiries" }, "‹ Enquiries"), h("span", { style: "flex:1" }),
        h("button", { class: "btn gold", type: "button", onclick: () => window.print() }, "Print / Save as PDF")),
      h("div", { class: "enq-poster" }, F.logo ? h("img", { src: F.logo, alt: F.institute || "Logo" }) : null,
        h("div", { class: "enq-p-org" }, F.institute || ""), c ? h("div", { class: "enq-p-campus" }, c.name + ` ${LB.campus}`) : null,
        h("h1", {}, "Admission enquiry"), h("p", { class: "enq-p-sub" }, "Scan with your phone camera and fill in the student's details. Our counsellor will call you."),
        h("div", { class: "enq-p-qr", html: qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true, alt: "QR code" }) }),
        h("p", { class: "enq-p-url" }, url)));
  }, ["central", "zone", "campus"]);
  // ---- staff: add an enquiry (phone call or walk-in typed by staff)
  route(/^\/enquiries\/new$/, async view => {
    const r = await GET("/api/enquiries");
    const f = enqFields({ source: "Phone call" }, r.campuses, { fixedCampus: r.campuses.length === 1 });
    const err = h("p", { class: "err" }), go = h("button", { class: "btn gold", type: "submit" }, "Save enquiry");
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/enquiries" }, "‹ Enquiries"), h("h1", {}, "Add enquiry"), h("p", { class: "sub" }, "For phone calls, or when the front desk fills it for the parent."))),
      h("form", { class: "card", onsubmit: async e => {
        e.preventDefault(); err.textContent = ""; go.disabled = true;
        try { const v = f.read(); if (r.campuses.length === 1) v.campus_id = r.campuses[0].id;
          const x = await POST("/api/enquiries", v); toast(x.again ? "Already enquired before — added to that enquiry" : "Enquiry saved"); location.hash = `#/enquiries/${x.id}`; }
        catch (x) { err.textContent = x.message; go.disabled = false; }
      } }, f.el, err, h("div", { class: "row" }, go, h("a", { class: "btn ghost", href: "#/enquiries" }, "Cancel"))));
  }, ["central", "zone", "campus"]);
  // ---- staff: one enquiry — status, follow-up, notes, details
  route(/^\/enquiries\/(\d+)$/, async (view, id) => {
    const [d, all] = await Promise.all([GET(`/api/enquiries/${id}`), GET("/api/enquiries")]);
    const e = d.enquiry, today = ymd();
    const status = h("select", { id: "enq-status", "aria-label": "Status" }, ENQ_ST.map(s => h("option", { value: s[0] }, s[1]))); status.value = e.status;
    const fu = h("input", { type: "date", id: "enq-fu", value: e.follow_up || "", "aria-label": "Next follow-up" });
    const note = h("textarea", { id: "enq-note", rows: 3, maxlength: 2000, placeholder: "What happened? e.g. Called, father will visit Saturday with the student." });
    const quick = [["Tomorrow", 1], ["In 3 days", 3], ["In a week", 7]].map(([t, n]) => h("button", { class: "chip-btn", type: "button", onclick: () => { fu.value = addDays(n); } }, t));
    const err = h("p", { class: "err small" });
    const save = h("button", { class: "btn gold", type: "button", onclick: async () => {
      err.textContent = ""; save.disabled = true;
      try { await PUT(`/api/enquiries/${id}`, { status: status.value, follow_up: fu.value, note: note.value }); toast("Saved"); render(); }
      catch (x) { err.textContent = x.message; save.disabled = false; }
    } }, "Save update");
    const f = enqFields(e, all.campuses, { fixedCampus: all.campuses.length === 1, noMessage: true });
    const derr = h("p", { class: "err small" });
    const details = h("details", { class: "card enq-edit" }, h("summary", {}, h("b", {}, "Edit details")),
      h("form", { onsubmit: async ev => { ev.preventDefault(); derr.textContent = "";
        try { const v = f.read(); await PUT(`/api/enquiries/${id}`, v); toast("Details saved"); render(); } catch (x) { derr.textContent = x.message; } } },
        f.el, derr, h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Save details"), h("span", { style: "flex:1" }),
          h("button", { class: "link danger-link", type: "button", onclick: ev => { const b = ev.currentTarget; if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Press again to delete this enquiry"; return; }
            DEL(`/api/enquiries/${id}`).then(() => { toast("Enquiry deleted"); location.hash = "#/enquiries"; }).catch(x => toast(x.message)); } }, "Delete enquiry"))));
    const late = ENQ_OPEN.includes(e.status) && e.follow_up && e.follow_up <= today;
    const info = (k, v) => v ? h("div", { class: "enq-kv" }, h("span", {}, k), h("b", {}, v)) : null;
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/enquiries" }, "‹ Enquiries"), h("h1", {}, e.student, " ", enqPill(e.status)),
        h("p", { class: "sub" }, `Enquired ${ago(e.created_at).toLowerCase()}${e.visits > 1 ? ` · came ${e.visits} times` : ""}${e.campus ? ` · ${e.campus}` : ""}`)),
        h("div", { class: "row shrink" }, h("a", { class: "btn gold", href: `tel:${e.mobile}` }, "Call ", e.mobile), h("a", { class: "btn ghost", href: waLink(e.mobile), target: "_blank", rel: "noopener" }, "WhatsApp"))),
      late ? h("div", { class: "card enq-due" }, h("b", {}, e.follow_up === today ? "Follow-up is due today." : `Follow-up was due on ${fmtDate(e.follow_up)}.`), " Call, then save what happened below.") : null,
      h("div", { class: "enq-two" },
        h("div", { class: "card enq-info" }, h("h2", {}, "Details"),
          info("Father / guardian", e.father), info("Mother", e.mother), info("Mobile", e.mobile), info("Other mobile", e.mobile2), info("Email", e.email),
          info("Class", e.klass), info("Board", e.board), info("School", e.school), info("Course", e.course), info("Area", e.area), info("Heard from", e.source),
          e.message ? h("div", { class: "enq-msg" }, h("span", { class: "small muted" }, "Their message"), h("p", {}, e.message)) : null,
          d.same_mobile.length ? h("div", { class: "enq-msg" }, h("span", { class: "small muted" }, "Other enquiries from this mobile"),
            d.same_mobile.map(x => h("div", {}, h("a", { href: `#/enquiries/${x.id}` }, x.student), ` · ${x.klass} · `, enqPill(x.status)))) : null),
        h("div", { class: "card enq-upd" }, h("h2", {}, "Update"), field("Status", status),
          h("label", { class: "f" }, "Next follow-up", fu, h("div", { class: "enq-chips" }, quick, h("button", { class: "chip-btn", type: "button", onclick: () => { fu.value = ""; } }, "None"))),
          h("label", { class: "f" }, "Note", note), err, save,
          h("h3", { style: "margin:8px 0 0" }, "History"),
          d.notes.length ? h("ol", { class: "enq-tl" }, d.notes.map(n => h("li", {}, h("div", { class: "small muted" }, `${new Date(Number(n.created_at)).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · ${n.who}`), h("div", {}, n.text))))
            : h("p", { class: "small muted", style: "margin:0" }, "Nothing yet. Notes and status changes appear here."))),
      details);
  }, ["central", "zone", "campus"]);

  // ---- one Practice page: today's retries (error bank), my chapters (test accuracy + concepts), mistakes from tests, own practice tests, history
  const pdDay = ms => { const d = Math.round((new Date(new Date(ms).toDateString()) - new Date(new Date().toDateString())) / 864e5);
    return d <= 0 ? "today" : d === 1 ? "tomorrow" : new Date(ms).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }); };
  const ebState = i => i.state === "cleared" ? h("span", { class: "pill ok" }, "Cleared") : i.state === "due" ? h("span", { class: "pill bad" }, i.streak ? "1 more right to clear" : "Retry due")
    : h("span", { class: "pill" }, `Retry ${pdDay(i.due_at)}`);
  // ---- student Practice: "ways to practise" tiles, then practice by chapter, then recent practice
  const PW_IC = {
    mistakes: '<path d="M4 5h3M4 9h3M4 13h3M4 17h3"/><path d="M6 3h11a2 2 0 0 1 2 2v4"/><path d="M6 3v18h7"/><path d="M20.5 11.5a2.1 2.1 0 0 1 3 3L17 21l-4 1 1-4z"/>',
    pyq: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6M9 9h2"/>',
    mock: '<circle cx="12" cy="14" r="7.5"/><path d="M12 14l2.5-2.5M10 2.5h4M12 2.5v4"/>',
    custom: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><path d="M15 5v4M9 10v4M17 15v4"/>',
  };
  const pwIcon = k => h("span", { class: "pw-ic", "aria-hidden": "true", html: `<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${PW_IC[k]}</svg>` });
  const pwTile = (k, href, title, text, badge) => h("a", { class: "pw-tile", href },
    h("div", { class: "pw-top" }, pwIcon(k), badge ? h("span", { class: "pill bad" }, badge) : null), h("b", {}, title), h("p", {}, text));
  // concepts you got wrong, back with new numbers (the error bank)
  function retryCard(rt) {
    if (!rt.items.length) return null;
    const next = rt.items.filter(i => i.state === "later").sort((x, y) => x.due_at - y.due_at)[0];
    return h("div", { class: "card pr-today" + (rt.due ? " due" : "") },
      h("div", { class: "head" }, h("div", {}, h("h2", {}, rt.due ? `${rt.due} question${rt.due === 1 ? "" : "s"} to retry today` : "Nothing to retry today"),
          h("p", { class: "small muted", style: "margin:2px 0 0" }, rt.due ? "Concepts you got wrong, back with new numbers. Get each right twice in a row to clear it."
            : next ? `Next retry ${pdDay(next.due_at)}. ${rt.cleared} cleared so far.` : `All ${rt.cleared} cleared. Well done!`)),
        rt.due ? h("button", { class: "btn gold", type: "button", onclick: startRetry }, `Start retry (${Math.min(20, rt.due)})`) : null),
      h("details", { class: "pr-eb" }, h("summary", { class: "small" }, `What's in it: ${[rt.due && `${rt.due} due`, rt.later && `${rt.later} later`, rt.cleared && `${rt.cleared} cleared`].filter(Boolean).join(" · ")}`),
        h("div", { class: "cr-list" }, ["due", "later", "cleared"].flatMap(st => rt.items.filter(i => i.state === st)).map(i =>
          h("div", { class: "cr-row" }, h("span", { class: "cr-dot", style: `background:${i.state === "cleared" ? "var(--ok)" : i.state === "due" ? "var(--bad)" : "var(--gold)"}` }),
            h("div", {}, h("b", {}, i.name), h("div", { class: "small muted" }, [i.chapter, i.topic].filter(Boolean).join(" · "), ` · wrong ${i.misses}×`)), ebState(i))))));
  }
  const SUBJ_RANK = ["physics", "chemistry", "mathematics", "maths", "biology", "botany", "zoology"];
  const subjRank = x => (SUBJ_RANK.indexOf(String(x).toLowerCase()) + 1) || 99;

  route(/^\/practice(?:\/(custom|chapters|mock))?$/, async (view, sub) => {
    const none = { chapters: [], untouched: [] };
    const [rep, avail, past, rd, rt] = await Promise.all([GET("/api/my/chapters"), GET("/api/my/practice/chapters"), GET("/api/my/practice"),
      GET("/api/my/readiness").catch(() => none), GET("/api/my/retries").catch(() => ({ items: [], due: 0, later: 0, cleared: 0 }))]);
    const has = new Set(avail.map(a => `${a.subject}|${a.chapter}`));
    const practiseBtn = (subject, chapter, cls) => has.has(`${subject}|${chapter}`)
      ? h("button", { class: cls || "btn small", type: "button", onclick: e => { e.preventDefault(); e.stopPropagation(); startPractice([{ subject, chapter }]); } }, "Practise") : null;
    const byTpl = new Map(rt.items.map(i => [i.tpl_id, i]));
    const back = h("a", { href: "#/practice" }, "‹ Practice");

    // my chapters: how I did in tests, and (for chapters with generators) each concept: how I did in tests, and (for chapters with generators) each concept
    const chs = new Map();
    const ch = (subject, chapter) => { const k = `${subject}|${chapter}`; if (!chs.has(k)) chs.set(k, { subject, chapter, test: null, cc: null }); return chs.get(k); };
    for (const c of rep.chapters) ch(c.subject, c.chapter).test = c;
    for (const c of rd.chapters) ch(c.subject, c.chapter).cc = c;
    const score = c => (c.cc ? c.cc.readiness : c.test ? c.test.accuracy : 100);
    const rows = [...chs.values()].sort((x, y) => score(x) - score(y) || x.chapter.localeCompare(y.chapter));
    const accBar = pc => h("div", { class: "meter pr-meter" }, h("i", { style: `width:${Math.max(2, pc)}%;background:${pc < 40 ? "var(--bad)" : pc < 60 ? "var(--warn)" : "var(--ok)"}` }));
    const chRow = c => {
      const t = c.test, cc = c.cc, pc = score(c);
      const facts = [capS(c.subject), cc ? `${cc.mastered} of ${cc.total} concepts mastered${cc.weak ? ` · ${cc.weak} weak` : ""}` : null,
        t ? `${t.right} of ${t.n} right in tests` : null].filter(Boolean).join(" · ");
      const concepts = cc ? cc.concepts.slice().sort((x, y) => ["weak", "learning", "new", "mastered"].indexOf(x.status) - ["weak", "learning", "new", "mastered"].indexOf(y.status)) : [];
      return h("details", { class: "pr-chrow" + (pc < 40 ? " low" : pc < 60 ? " mid" : "") },
        h("summary", {}, h("div", { class: "pr-ch-h" },
          h("div", { class: "pr-ch-pc", title: cc ? "Readiness: mastered concepts count fully, learning ones half" : "Accuracy in tests" }, h("b", {}, `${pc}%`), h("span", {}, cc ? "ready" : "right")),
          h("div", { class: "cr-ht" }, h("b", {}, c.chapter), h("span", { class: "small muted" }, facts), cc ? stackBar(cc) : accBar(pc)),
          practiseBtn(c.subject, c.chapter, "btn small ghost"))),
        h("div", { class: "pr-ch-body" },
          concepts.length ? h("div", { class: "cr-list" }, concepts.map(x => { const eb = byTpl.get(x.id);
            return h("div", { class: "cr-row" }, h("span", { class: "cr-dot", style: `background:${CST[x.status][2]}` }),
              h("div", {}, h("b", {}, x.name), x.topic ? h("span", { class: "small muted" }, ` · ${x.topic}`) : null, x.tries ? h("div", { class: "small muted" }, `${x.right} of ${x.tries} right`) : null),
              eb && eb.state !== "cleared" ? ebState(eb) : cstPill(x.status)); })) : null,
          t ? h("p", { class: "small muted", style: "margin:8px 0 0" }, `In tests: ${t.right} right, ${t.wrong} wrong, ${t.blank + t.partial} skipped or partly right · ${t.lost} marks lost.`) : null));
    };
    const chaptersCard = h("div", { class: "card" }, h("div", { class: "head" }, h("div", {}, h("h2", {}, "My chapters"),
        h("p", { class: "small muted", style: "margin:2px 0 0" }, rows.length ? "Weakest first. Tap a chapter to see its concepts; Practise gives questions one at a time that adjust to your answers." : "")), rows.length ? crLegend() : null),
      rows.length ? h("div", { class: "pr-chlist" }, rows.map(chRow))
        : h("p", { class: "empty" }, "Your chapters appear here after your first results are published (for tests made from the question bank)."));

    // ---- Make my own practice (Custom practice)
    if (sub === "custom") {
    const picked = new Map(rep.weak.map(w => [`${w.subject}|${w.chapter}`, { subject: w.subject, chapter: w.chapter }]));
    const chipsBox = h("div", { class: "qchips" }), startBtn = h("button", { class: "btn gold", type: "button" }, "Start practice");
    const count = h("select", { id: "pr-count", "aria-label": "Number of questions" }, [10, 15, 20, 25].map(n => h("option", { value: n }, `${n} questions`)));
    const level = h("select", { id: "pr-level", "aria-label": "Level" }, h("option", { value: "" }, "Any level"), QLEVELS.map(l => h("option", { value: l }, lvLabel(l))));
    const retry = h("input", { type: "checkbox", id: "pr-retry", checked: true });
    const mode = h("select", { id: "pr-mode", "aria-label": "Kind of practice" }, h("option", { value: "adaptive" }, "Adaptive: one at a time, adjusts to my answers"), h("option", { value: "fixed" }, "Fixed test: answer all, then submit"));
    const retryBox = h("label", { class: "imp-check" }, retry, h("span", {}, "Include questions I got wrong in tests"));
    mode.onchange = () => { const fixed = mode.value === "fixed"; level.hidden = !fixed; retryBox.hidden = !fixed; };
    const subs = [...new Set(avail.map(a => a.subject))];
    const addSub = h("select", { id: "pr-sub", "aria-label": "Subject" }, subs.map(x => h("option", { value: x }, capS(x))));
    const addCh = h("select", { id: "pr-ch", "aria-label": "Chapter to add" });
    const fillCh = () => addCh.replaceChildren(h("option", { value: "" }, "Add a chapter…"), ...avail.filter(a => a.subject === addSub.value).map(a => h("option", { value: a.chapter }, a.chapter)));
    addSub.onchange = fillCh; fillCh();
    addCh.onchange = () => { if (addCh.value) { picked.set(`${addSub.value}|${addCh.value}`, { subject: addSub.value, chapter: addCh.value }); addCh.value = ""; drawPicked(); } };
    // each chosen chapter: all its subtopics, or only the ones ticked
    const topicsOf = c => (avail.find(a => a.subject === c.subject && a.chapter === c.chapter) || {}).topics || [];
    const openTopics = new Set();
    function pickedCard(k, c) {
      const all = topicsOf(c), sel = c.topics || (c.topics = new Set());
      const label = !sel.size ? "All subtopics" : sel.size === 1 ? [...sel][0] : `${sel.size} subtopics`;
      const open = openTopics.has(k);
      const toggle = all.length ? h("button", { type: "button", class: "btn small ghost pr-tbtn", "aria-expanded": String(open), onclick: () => { open ? openTopics.delete(k) : openTopics.add(k); drawPicked(); } }, `${label} ${open ? "▴" : "▾"}`) : null;
      const chip = (text, on, fn) => h("button", { type: "button", class: "pyq-chip" + (on ? " on" : ""), "aria-pressed": String(on), onclick: fn }, text);
      const list = open && all.length ? h("div", { class: "pr-topics" },
        chip("All subtopics", !sel.size, () => { sel.clear(); drawPicked(); }),
        all.map(t => chip(t, sel.has(t), () => { sel.has(t) ? sel.delete(t) : sel.add(t); if (sel.size === all.length) sel.clear(); drawPicked(); }))) : null;
      return h("div", { class: "pr-pick" }, h("div", { class: "pr-pick-h" }, h("div", {}, h("b", {}, c.chapter), h("div", { class: "muted small" }, capS(c.subject))),
          h("div", { class: "row", style: "gap:6px;flex-wrap:nowrap" }, toggle, h("button", { type: "button", class: "btn small ghost", "aria-label": `Remove ${c.chapter}`, onclick: () => { picked.delete(k); openTopics.delete(k); drawPicked(); } }, "✕"))),
        list);
    }
    function drawPicked() {
      show(chipsBox, ...(picked.size ? [...picked].map(([k, c]) => pickedCard(k, c)) : [h("span", { class: "small muted" }, "No chapters chosen yet. Add one below.")]));
      startBtn.disabled = !picked.size;
    }
    startBtn.onclick = () => startPractice([...picked.values()].filter(c => has.has(`${c.subject}|${c.chapter}`))
      .map(c => ({ subject: c.subject, chapter: c.chapter, topics: [...(c.topics || [])] })), { count: +count.value, level: level.value, retry: retry.checked, mode: mode.value });
    drawPicked(); mode.onchange();
    const ownCard = h("div", { class: "card" }, h("h2", {}, "Choose chapters and subtopics"),
      h("div", { style: "display:grid;gap:12px" }, chipsBox, h("div", { class: "row filters" }, addSub, addCh),
        h("div", { class: "row filters" }, mode, count, level, retryBox), h("div", { class: "row" }, startBtn)));

      return show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, "Custom practice"),
        h("p", { class: "sub" }, "Pick chapters (and subtopics if you like), how many questions and how you want to practise."))), ownCard);
    }
    // ---- every chapter, with concepts
    if (sub === "chapters") {
      const seen = new Set(rows.map(c => `${c.subject}|${c.chapter}`));
      const fresh = avail.filter(a => !seen.has(`${a.subject}|${a.chapter}`)).sort((x, y) => subjRank(x.subject) - subjRank(y.subject) || x.chapter.localeCompare(y.chapter));
      return show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, "Practice by chapter"),
          h("p", { class: "sub" }, "Weakest first. Tap a chapter to see its concepts. Practise gives questions one at a time that adjust to your answers."))),
        rows.length ? h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Chapters you have started"), crLegend()), h("div", { class: "pr-chlist" }, rows.map(chRow))) : null,
        fresh.length ? h("div", { class: "card" }, h("h2", {}, rows.length ? "Not started yet" : "Chapters"),
          h("div", { class: "pc-grid" }, fresh.map(a => chapterTile(a.subject, a.chapter, null)))) : null,
        !rows.length && !fresh.length ? h("div", { class: "card" }, h("p", { class: "empty" }, "No chapters to practise yet.")) : null);
    }
    // ---- mock tests: the institute's online tests, and a full mock from past questions
    if (sub === "mock") {
      const online = await onlineTestsCard();
      const pick = h("div", { class: "pw-grid two" });
      const make = async (exam, btn) => {
        btn.disabled = true;
        try { const x = await POST("/api/my/mock", { exam }); location.hash = `#/pyq/${x.id}`; } catch (e) { toast(e.message); } finally { btn.disabled = false; }
      };
      for (const [exam, text] of [["JEE Main", "75 questions · 3 hours"], ["JEE Advanced", "54 questions · 3 hours"]]) {
        const btn = h("button", { class: "btn gold pt-go", type: "button" }, "Start");
        btn.onclick = () => make(exam, btn);
        pick.append(h("div", { class: "pw-tile static" }, h("div", { class: "pw-top" }, pwIcon("mock")), h("b", {}, exam), h("p", {}, text), btn));
      }
      const mocks = (await Promise.all(["JEE Main", "JEE Advanced"].map(x => GET("/api/my/pyq?exam=" + encodeURIComponent(x)).then(r => r.mine).catch(() => []))))
        .flat().filter((m, i, A) => m.kind === "mock" && A.findIndex(y => y.id === m.id) === i).sort((x, y) => y.created_at - x.created_at);
      const mineMock = mocks.length ? h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "My mock tests"))),
        h("div", { class: "pt-grid" }, mocks.slice(0, 12).map(m => h("a", { class: "pt-tile mine", href: `#/pyq/${m.id}` },
          h("div", { class: "pw-top" }, h("span", { class: "pt-k" }, new Date(m.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })),
            m.status === "submitted" ? h("span", { class: "pt-best" }, h("b", {}, `${m.score}/${m.max}`), h("span", {}, "score")) : h("span", { class: "pill warn" }, m.status === "in_progress" ? "In progress" : "Not started")),
          h("b", { class: "pt-t" }, m.title), h("span", { class: "pt-m" }, `${m.questions} questions · ${m.duration} min`))))) : null;
      return show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, "Mock tests"),
          h("p", { class: "sub" }, "Full tests with a timer, on the exam screen. Score and solutions right after."))),
        online, h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "Full mock test"), h("p", {}, "A new paper every time."))), pick), mineMock);
    }

    // ---- the Practice home
    const pastCard = past.length ? h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "Recent practice"))),
      h("div", { class: "card pr-past" }, past.slice(0, 8).map(p => h("a", { class: "pr-row", href: `#/practice/${p.id}` },
        h("div", { class: "pr-row-t" }, h("b", {}, p.kind === "retry" ? "Retry with new numbers" : p.title, p.kind === "adaptive" ? h("span", { class: "pill gold", style: "margin-left:6px" }, "Adaptive") : null),
          h("span", { class: "small muted" }, `${new Date(p.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} · ${p.kind === "adaptive" && !p.submitted_at ? `${p.answered} of ${p.target} answered` : `${p.count} questions`}`)),
        p.submitted_at ? h("span", { class: "pr-score" }, h("b", {}, `${p.score} / ${p.max}`), h("span", { class: "small muted" }, `${p.n_right} right · ${p.n_wrong} wrong`)) : h("span", { class: "pill warn" }, "Continue"),
        h("span", { class: "rr-go", "aria-hidden": "true" }, "›"))))) : null;

    function chapterTile(subject, chapter, c) {
      const pc = c ? score(c) : null;
      return h("div", { class: "pc-tile" + (pc == null ? "" : pc < 40 ? " low" : pc < 60 ? " mid" : " good") },
        h("div", { class: "pc-t" }, h("b", {}, chapter),
          pc == null ? h("span", { class: "small muted" }, `${capS(subject)} · Not started`)
            : h("div", { class: "pc-pc" }, h("div", { class: "meter" }, h("i", { style: `width:${Math.max(3, pc)}%` })), h("span", { class: "small" }, `${pc}% ${c.cc ? "ready" : "right"}`))),
        practiseBtn(subject, chapter, "btn small ghost"));
    }
    // chapters for the home: the weakest ones you have started, then ones you can start
    const started = new Map(rows.map(c => [`${c.subject}|${c.chapter}`, c]));
    const all = [...rows.filter(c => has.has(`${c.subject}|${c.chapter}`)),
      ...avail.filter(a => !started.has(`${a.subject}|${a.chapter}`)).sort((x, y) => subjRank(x.subject) - subjRank(y.subject) || x.chapter.localeCompare(y.chapter))];
    const subjects = [...new Set(all.map(c => c.subject))].sort((x, y) => subjRank(x) - subjRank(y));
    let subj = ""; try { subj = localStorage.getItem("tp-pr-subj") || ""; } catch (e) { /* default */ }
    if (!subjects.includes(subj)) subj = subjects[0] || "";
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Subject" }), grid = h("div", { class: "pc-grid" });
    const drawChapters = () => {
      seg.replaceChildren(...subjects.map(x => h("button", { type: "button", class: x === subj ? "on" : "", "aria-pressed": String(x === subj),
        onclick: () => { subj = x; try { localStorage.setItem("tp-pr-subj", x); } catch (e) { /* not kept */ } drawChapters(); } }, capS(x))));
      const list = all.filter(c => c.subject === subj).slice(0, 6);
      show(grid, ...(list.length ? list.map(c => chapterTile(c.subject, c.chapter, started.get(`${c.subject}|${c.chapter}`))) : [h("p", { class: "empty" }, "No chapters to practise yet.")]));
    };
    drawChapters();
    const mkDue = rt.due ? `${rt.due} to retry` : null;
    show(view, h("div", { class: "head" }, h("div", {}, h("h1", {}, "Practice"), h("p", { class: "sub" }, "Practise a little every day. Your weak spots come back until you have mastered them."))),
      h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "Ways to practise"), h("p", {}, "Choose what you want to solve."))),
        h("div", { class: "pw-grid" },
          pwTile("mistakes", "#/practice/mistakes", "My mistakes", "Solve the questions you got wrong again."),
          pwTile("pyq", "#/pyq", "PYQ papers", "Solve papers from previous years."),
          pwTile("mock", "#/practice/mock", "Mock tests", "Take a full test with a timer."),
          pwTile("custom", "#/practice/custom", "Custom practice", "Make your own set from any chapter."))),
      h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "Most repeated PYQs"), h("p", {}, "The kinds of questions JEE asks again and again, chapter by chapter."))),
        h("div", { class: "pw-grid two" }, pwTile("pyq", "#/pyq/top", "Most repeated PYQs", "See which questions come back every year, try them and see the solutions."))),
      null);
  }, ["student"]);
  // ================================================================ PYQ tests: a whole past paper, or a paper made from many past papers
  const pyqWhen = t => new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const pyqStatus = m => m.status === "submitted" ? h("span", { class: "pr-score" }, h("b", {}, `${m.score} / ${m.max}`), h("span", { class: "small muted" }, pyqWhen(m.submitted_at)))
    : m.status === "in_progress" ? h("span", { class: "pill warn" }, "Continue") : h("span", { class: "pill" }, "Not started");
  // ---- PYQ: choose the exam, then past papers or make your own test
  const PYQ_EX = { main: "JEE Main", adv: "JEE Advanced" };
  const capW = x => (x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : "");
  const pyqGo = async (b, btn) => { if (btn) btn.disabled = true;
    try { const x = await POST("/api/my/pyq", b); location.hash = `#/pyq/${x.id}`; } catch (e) { toast(e.message); } finally { if (btn) btn.disabled = false; } };
  // my PYQ tests for one exam, as tiles
  const pyqMine = (mine, exam) => { const L = mine.filter(m => m.exam === exam && m.kind !== "mock"); return L.length ? h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "My PYQ tests"))),
    h("div", { class: "pt-grid" }, L.slice(0, 12).map(m => h("a", { class: "pt-tile mine", href: `#/pyq/${m.id}` },
      h("div", { class: "pw-top" }, h("span", { class: "pt-k" }, new Date(m.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(new Date(m.created_at).getFullYear() === new Date().getFullYear() ? {} : { year: "2-digit" }) })),
        m.status === "submitted" ? h("span", { class: "pt-best" }, h("b", {}, `${m.score}/${m.max}`), h("span", {}, "score")) : h("span", { class: "pill warn" }, m.status === "in_progress" ? "In progress" : "Not started")),
      h("b", { class: "pt-t" }, m.title), h("span", { class: "pt-m" }, `${m.questions} questions · ${m.duration} min`))))) : null; };

  route(/^\/pyq$/, async view => {
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/practice" }, "‹ Practice"), h("h1", {}, "Past papers (PYQ)"),
        h("p", { class: "sub" }, "Questions from real JEE papers, on the same screen as the exam. Score and solutions right after you submit."))),
      h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "Choose your exam"))),
        h("div", { class: "pw-grid two" },
          pwTile("pyq", "#/pyq/main", "JEE Main", "Past papers and tests from JEE Main. +4 / −1 marking."),
          pwTile("mock", "#/pyq/adv", "JEE Advanced", "Past papers and tests from JEE Advanced, with each year's marking."))),
      h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "Most repeated PYQs"), h("p", {}, "The kinds of questions JEE asks again and again, chapter by chapter."))),
        h("div", { class: "pw-grid two" }, pwTile("pyq", "#/pyq/top", "Most repeated PYQs", "See which questions come back every year, try them and see the solutions."))));
  }, ["student"]);

  // ---- Most repeated PYQs for a student: the question types JEE asks again and again, with the questions to try and their solutions
  const topView = { subject: "", exam: "", chapter: "", yfrom: "" };
  function studyCard(x, no, prev) {
    const sameP = x.passage && prev && prev.passage && prev.passage.id === x.passage.id;
    const sol = x.solution ? h("details", { class: "qc-sol" }, h("summary", {}, "Solution")) : null;
    if (sol) sol.addEventListener("toggle", () => { if (sol.open && sol.children.length === 1) { sol.append(x.fmt === "html" ? richNode(x.solution) : plainNode(x.solution)); renderMath(sol); } });
    return h("article", { class: "qc" },
      h("div", { class: "qc-head" }, h("b", { class: "qc-no" }, `${no}.`),
        h("span", { class: "small muted qc-meta" }, [x.topic, x.qstyle === "paragraph" ? "Paragraph" : x.qstyle === "matrix" ? "Match the column" : "", QT[x.qtype]].filter(Boolean).join(" · ")),
        x.paper ? h("span", { class: "pill navy" }, paperLabel(x)) : null),
      psgBox(x.passage, !sameP, sameP ? " · same as the question above" : ""),
      x.fmt === "html" ? richNode(splitOptions(x).stem) : x.text ? plainNode(stemOnly(x)) : null,
      x.image ? h("img", { src: x.image, alt: "Figure", style: "max-width:100%;border-radius:4px" }) : null,
      tryIt(x), sol ? h("div", { class: "qc-foot" }, sol) : null);
  }
  route(/^\/pyq\/top$/, async view => {
    const nice = s => (/^math/i.test(s) ? "Maths" : s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
    const subjBox = h("div", { class: "seg", role: "group", "aria-label": "Subject" }), examSeg = h("div", { class: "seg", role: "group", "aria-label": "Exam" });
    const chapSel = h("select", { "aria-label": "Chapter" }), yrSel = h("select", { "aria-label": "From year" });
    const info = h("p", { class: "small muted", style: "margin:0" }, "Counting…"), list = h("div", { class: "rep-list" });
    chapSel.onchange = () => { topView.chapter = chapSel.value; load(); };
    yrSel.onchange = () => { topView.yfrom = yrSel.value; load(); };
    const qs = extra => new URLSearchParams(Object.entries(Object.assign({ subject: topView.subject, exam: topView.exam, chapter: topView.chapter, yfrom: topView.yfrom }, extra || {})).filter(([, v]) => v));
    async function load() {
      info.textContent = "Counting…";
      let r; try { r = await GET("/api/my/repeats?" + qs()); } catch (x) { info.textContent = x.message; return; }
      if (r.subjects.length && !r.subjects.some(s => s.toLowerCase() === topView.subject.toLowerCase())) {
        let keep = ""; try { keep = localStorage.getItem("tp-top-subj") || ""; } catch (e) { /* default */ }
        topView.subject = r.subjects.find(s => s.toLowerCase() === keep.toLowerCase()) || r.subjects.find(s => /^phys/i.test(s)) || r.subjects[0]; return load();
      }
      subjBox.replaceChildren(...r.subjects.map(s => h("button", { type: "button", class: s.toLowerCase() === topView.subject.toLowerCase() ? "on" : "", "aria-pressed": String(s.toLowerCase() === topView.subject.toLowerCase()),
        onclick: () => { topView.subject = s; topView.chapter = ""; try { localStorage.setItem("tp-top-subj", s); } catch (e) { /* not kept */ } load(); } }, nice(s))));
      examSeg.replaceChildren(...[["", "Main + Advanced"], ["JEE Main", "JEE Main"], ["JEE Advanced", "JEE Advanced"]].map(([v, t]) => h("button", { type: "button", class: topView.exam === v ? "on" : "", "aria-pressed": String(topView.exam === v), onclick: () => { topView.exam = v; load(); } }, t)));
      const syl = (SYL_CACHE && SYL_CACHE.syllabus) || {};
      const chs = r.chapters.filter(c => Number(c.tagged)).sort((a, b) => sylIndex(syl, topView.subject, a.chapter) - sylIndex(syl, topView.subject, b.chapter) || a.chapter.localeCompare(b.chapter));
      chapSel.replaceChildren(h("option", { value: "" }, `All ${nice(topView.subject)} chapters (top 60)`), ...chs.map(c => h("option", { value: c.chapter }, `${c.chapter} (${c.tagged} PYQs)`)));
      chapSel.value = topView.chapter;
      yrSel.replaceChildren(h("option", { value: "" }, "All years"), ...r.years.slice().reverse().map(y => h("option", { value: String(y) }, `From ${y}`)));
      yrSel.value = topView.yfrom;
      info.textContent = !r.types.length ? "No question types here yet."
        : topView.chapter ? `${r.types.length} question types in ${topView.chapter}, most asked first.` : `The ${Math.min(60, r.types.length)} question types JEE asks most in ${nice(topView.subject)}.`;
      const max = Math.max(1, ...r.types.map(t => t.n));
      show(list, ...r.types.map((t, i) => typeRow(t, i + 1, max, r.recent_from)));
    }
    function typeRow(t, rank, max, recentFrom) {
      const body = h("div", { class: "qlist", hidden: true });
      const yrs = Object.keys(t.years).map(Number).sort((a, b) => a - b);
      const label = `See the ${t.n} question${t.n === 1 ? "" : "s"}`;
      const openBtn = h("button", { class: "btn ghost small", type: "button" }, label);
      openBtn.onclick = async () => {
        if (!body.hidden) { body.hidden = true; openBtn.textContent = label; return; }
        body.hidden = false; openBtn.textContent = "Hide the questions";
        if (body.children.length) return;
        show(body, h("p", { class: "small muted" }, "Loading…"));
        try {
          const r = await GET("/api/my/repeats/questions?" + qs({ chapter: t.chapter, concept: t.concept }));
          show(body, ...r.rows.map((x, k) => studyCard(x, k + 1, r.rows[k - 1])));
          if (!r.rows.length) show(body, h("p", { class: "small muted" }, "These questions can't be shown right now."));
          renderMath(body);
        } catch (x) { show(body, h("p", { class: "err small" }, x.message)); }
      };
      // a test of this type's questions, marked like the exam (JEE Main unless the type is only asked in Advanced)
      const exam = topView.exam || (t.main ? "JEE Main" : "JEE Advanced"), nIn = exam === "JEE Advanced" ? t.adv : t.main;
      const testBtn = nIn >= 3 ? h("button", { class: "btn gold small", type: "button", onclick: e => pyqGo({ kind: "custom", exam, concept: t.concept, chapters: [{ subject: topView.subject, chapter: t.chapter }],
        from: Number(topView.yfrom) || 2000, to: 2100, count: 30 }, e.currentTarget) }, `Write as a test (${exam === "JEE Advanced" ? "Advanced" : "Main"})`) : null;
      return h("div", { class: "card rep-row", style: "padding:12px 14px;margin:0 0 10px" },
        h("div", { style: "display:flex;align-items:baseline;gap:10px;text-align:left" },
          h("b", { style: "flex:none;min-width:2em" }, `${rank}.`), h("b", { style: "flex:1 1 auto;text-align:left" }, t.concept),
          h("span", { class: "pill navy", style: "flex:none;width:auto" }, `${t.n}×`)),
        h("div", { style: `height:6px;border-radius:3px;background:var(--gold, #c9a227);width:${Math.max(4, Math.round((100 * t.n) / max))}%;margin:6px 0` }),
        h("p", { class: "small", style: "margin:0" }, [!topView.chapter ? t.chapter : "", `asked in ${t.nyears} year${t.nyears === 1 ? "" : "s"} (${t.first === t.last ? t.first : `${t.first} to ${t.last}`})`,
          `${t.recent} since ${recentFrom}`, t.adv && t.main ? `Main ${t.main}, Advanced ${t.adv}` : t.adv ? "JEE Advanced" : "JEE Main"].filter(Boolean).join(" · ")),
        h("p", { class: "small muted", style: "margin:2px 0 6px" }, yrs.map(y => (t.years[y] > 1 ? `${y} ×${t.years[y]}` : String(y))).join(", ")),
        h("div", { class: "row", style: "gap:6px" }, openBtn, testBtn), body);
    }
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/practice" }, "‹ Practice"), h("h1", {}, "Most repeated PYQs"),
        h("p", { class: "sub" }, "The kinds of questions JEE asks again and again, counted from past papers. Start with the top ones in each chapter."))),
      h("div", { class: "card bank-card" }, h("div", { class: "row", style: "align-items:center;gap:8px" }, subjBox, examSeg),
        h("div", { class: "row", style: "align-items:center;gap:8px;margin-top:8px" }, chapSel, yrSel), info), list);
    try { await loadSyl(); } catch (e) { /* chapter order only */ }
    load();
  }, ["student"]);

  route(/^\/pyq\/(main|adv)(?:\/(papers|own))?$/, async (view, ek, sub) => {
    const exam = PYQ_EX[ek], r = await GET("/api/my/pyq?exam=" + encodeURIComponent(exam));
    const back = sub ? h("a", { href: `#/pyq/${ek}` }, `‹ ${exam}`) : h("a", { href: "#/pyq" }, "‹ Past papers");
    // ---- the exam: past papers or make your own test
    if (!sub) {
      const nP = r.papers.filter(p => p.ready).length;
      return show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, exam), h("p", { class: "sub" }, "Write a real past paper, or make your own test from past questions."))),
        h("div", { class: "pw-grid two" },
          pwTile("pyq", `#/pyq/${ek}/papers`, "Past papers", nP ? "Full slots exactly as they were set, with a 3-hour timer." : "No full papers are ready yet."),
          pwTile("custom", `#/pyq/${ek}/own`, "Make your own test", "All three subjects together, or one chapter at a time.")),
        pyqMine(r.mine, exam));
    }
    // ---- past papers: year chips, a tile per paper
    if (sub === "papers") {
      const years = [...new Set(r.papers.map(p => p.year))];
      let year = years[0];
      const yrChips = h("div", { class: "pyq-chips", role: "group", "aria-label": "Year" }), grid = h("div", { class: "pt-grid" });
      const paperTile = p => h("div", { class: "pt-tile" + (p.ready ? "" : " off") + (p.open ? " open" : "") },
        h("div", { class: "pw-top" }, pwIcon("pyq"), p.best ? h("a", { class: "pt-best", href: `#/pyq/${p.best.id}`, title: "Your best score" }, h("b", {}, `${p.best.score}/${p.best.max}`), h("span", {}, "best"))
          : p.open ? h("span", { class: "pill warn" }, "In progress") : null),
        h("span", { class: "pt-k" }, `${exam} ${p.year}`), h("b", { class: "pt-t" }, p.paper),
        h("span", { class: "pt-m" }, p.ready ? `3 hours · ${p.n} questions${p.tries ? ` · written ${p.tries}×` : ""}` : p.why),
        !p.ready ? null : p.open ? h("a", { class: "btn gold pt-go", href: `#/pyq/${p.open}` }, "Continue")
          : h("button", { class: "btn pt-go" + (p.tries ? " ghost" : " gold"), type: "button", onclick: e => pyqGo({ kind: "paper", paper: p.key }, e.currentTarget) }, p.tries ? "Write again" : "Start"));
      const drawYear = () => {
        yrChips.replaceChildren(...years.map(y => h("button", { type: "button", class: "pyq-chip" + (y === year ? " on" : ""), "aria-pressed": String(y === year), onclick: () => { year = y; drawYear(); } }, String(y))));
        show(grid, ...r.papers.filter(p => p.year === year).map(paperTile));
      };
      if (years.length) drawYear();
      return show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, "Past papers"),
          h("p", { class: "sub" }, `${exam}: one slot exactly as it was set. Same questions, same order, ${ek === "main" ? "+4 / −1" : "that year's"} marking, 3-hour timer.`))),
        years.length ? h("div", { style: "display:grid;gap:14px" }, yrChips, grid) : h("div", { class: "card" }, h("p", { class: "empty" }, `No ${exam} papers are in the bank yet.`)));
    }
    // ---- make your own test: all three subjects, or one chapter
    if (!r.chapters.length) return show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, "Make your own test"))),
      h("div", { class: "card" }, h("p", { class: "empty" }, `No ${exam} past-paper questions with answers are in the bank yet.`)));
    const subs = [...new Set(r.chapters.map(c => c.subject))].sort((x, y) => subjRank(x) - subjRank(y));
    const yrs = [Math.min(...r.chapters.map(c => c.y0)), Math.max(...r.chapters.map(c => c.y1))];
    const yrOpts = v => { const out = []; for (let y = yrs[1]; y >= yrs[0]; y--) out.push(h("option", { value: y, selected: y === v }, y)); return out; };
    const from = h("select", { id: "pyq-from", "aria-label": "From year" }, yrOpts(yrs[0])), to = h("select", { id: "pyq-to", "aria-label": "To year" }, yrOpts(yrs[1]));
    const kinds = h("select", { id: "pyq-kinds", "aria-label": "Kinds of questions" }, [["", "All kinds of questions"], ["single", "Only single correct"], ...(ek === "adv" ? [["multi", "Only one or more correct"]] : []), ["integer", "Only numerical"]]
      .map(([v, t]) => h("option", { value: v }, t)));
    const ask = (chapters, count, btn, mock) => pyqGo({ kind: "custom", exam, chapters, from: Math.min(+from.value, +to.value), to: Math.max(+from.value, +to.value), count, types: kinds.value ? [kinds.value] : [], mock: !!mock }, btn);
    // all three subjects
    const fullN = ek === "main" ? 75 : 54;
    const allCount = h("select", { id: "pyq-all-count", "aria-label": "Number of questions" }, [30, 45, 60, fullN, 90].filter((x, i, a) => a.indexOf(x) === i).sort((a, b) => a - b)
      .map(n => h("option", { value: n, selected: n === fullN }, n === fullN ? `${n} questions (full paper)` : `${n} questions`)));
    const allBtn = h("button", { class: "btn gold pt-go", type: "button" }, "Start test");
    allBtn.onclick = () => ask(subs.map(subject => ({ subject, chapter: "" })), +allCount.value, allBtn, true);
    const allCard = h("div", { class: "pt-own" }, h("div", { class: "pt-own-h" }, pwIcon("mock"), h("div", {}, h("b", {}, subs.map(capW).join(" + ")), h("span", { class: "pt-m" }, "All chapters of every subject, sections in exam order."))),
      h("div", { class: "pt-fields" }, allCount), allBtn);
    // one chapter (or one whole subject)
    let subj = subs[0];
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Subject" }), grid = h("div", { class: "pc-grid" });
    const chCount = h("select", { id: "pyq-ch-count", "aria-label": "Questions per chapter test" }, [10, 15, 20, 25, 30].map(n => h("option", { value: n, selected: n === 20 }, `${n} questions`)));
    const chTile = (c, label) => { const btn = h("button", { class: "btn small gold", type: "button" }, "Start");
      btn.onclick = () => ask([{ subject: c.subject, chapter: c.chapter }], +chCount.value, btn);
      return h("div", { class: "pc-tile" }, h("div", { class: "pc-t" }, h("b", {}, label || c.chapter), h("span", { class: "small muted" }, `${capW(c.subject)} · ${c.y0 === c.y1 ? c.y0 : `${c.y0}–${c.y1}`}`)), btn); };
    const drawSub = () => {
      seg.replaceChildren(...subs.map(x => h("button", { type: "button", class: x === subj ? "on" : "", "aria-pressed": String(x === subj), onclick: () => { subj = x; drawSub(); } }, capW(x))));
      const L = r.chapters.filter(c => c.subject === subj).sort((x, y) => x.chapter.localeCompare(y.chapter));
      show(grid, chTile({ subject: subj, chapter: "", y0: Math.min(...L.map(c => c.y0)), y1: Math.max(...L.map(c => c.y1)) }, `All ${capW(subj)} chapters`), ...L.map(c => chTile(c)));
    };
    drawSub();
    show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, "Make your own test"),
        h("p", { class: "sub" }, `${exam} past questions. Questions you have already had come last; a paragraph's questions stay together.`))),
      h("div", { class: "pt-opts" }, h("label", { class: "pyq-yr small" }, "Years ", from), h("label", { class: "pyq-yr small" }, "to ", to), kinds),
      h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "All three subjects"), h("p", {}, "A full test across the syllabus."))), allCard),
      h("section", { class: "pw-sec" }, h("div", { class: "pw-h" }, h("div", {}, h("h2", {}, "Chapter test"), h("p", {}, "One chapter at a time."))),
        h("div", { class: "pt-opts" }, subs.length > 1 ? seg : null, chCount), grid));
  }, ["student"]);
  route(/^\/pyq\/(\d+)$/, async (view, id) => {
    const T = await GET(`/api/my/pyq/${id}`);
    const examOpts = { base: `/api/my/pyq/${id}`, self: true, after: `#/pyq/${id}`, afterLabel: "See my score and solutions" };
    if (T.status !== "submitted") {
      await need("exam");
      if (T.status === "in_progress") return window.TPExam.exam(view, id, examOpts);
      return window.TPExam.instructions(view, { name: T.title, code: "PYQ", questions: T.questions, duration: T.duration, max_exits: 0 }, () => window.TPExam.exam(view, id, examOpts), { self: true, back: `#/pyq/${T.exam === "JEE Advanced" ? "adv" : "main"}` });
    }
    // the result
    const D = T.detail, R = T.result || {}, cap = x => (x ? x[0] + x.slice(1).toLowerCase() : "");
    const tried = (R.correct || 0) + (R.wrong || 0) + (R.partial || 0), acc = tried ? Math.round(((R.correct || 0) / tried) * 100) : 0;
    const used = Math.min(T.duration * 60000, (T.submitted_at || 0) - (T.started_at || 0)), mins = Math.round(used / 60000);
    const subjects = [...new Set(D.map(d => d.subject))];
    const subTable = h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Subject", "Marks", "Right", "Wrong", "Skipped", "Accuracy"].map(x => h("th", {}, x)))),
      h("tbody", {}, subjects.map(sj => { const L = D.filter(d => d.subject === sj), c = k => L.filter(d => d.result === k).length, t = c("correct") + c("wrong") + c("partial");
        return h("tr", {}, h("td", {}, cap(sj)), h("td", {}, h("b", {}, `${(R.subjects || {})[sj] || 0}`), ` / ${T.subject_max[sj] || 0}`), h("td", {}, c("correct") + c("partial")), h("td", {}, c("wrong")), h("td", {}, c("blank") + c("extra")),
          h("td", {}, t ? `${Math.round((c("correct") / t) * 100)}%` : "—")); }))));
    const RES = { correct: ["Right", "ok"], partial: ["Partly right", "warn"], wrong: ["Wrong", "bad"], blank: ["Skipped", ""], extra: ["Not counted (over the limit)", ""], badkey: ["Bonus", "ok"] };
    const filt = h("select", { id: "pyq-filter", "aria-label": "Show" }, [["", "All questions"], ["wrong", "Wrong"], ["blank", "Skipped"], ["correct", "Right"]].map(([v, t]) => h("option", { value: v }, t)));
    const fsub = h("select", { id: "pyq-fsub", "aria-label": "Subject" }, h("option", { value: "" }, "All subjects"), subjects.map(sj => h("option", { value: sj }, cap(sj))));
    const list = h("div", { style: "display:grid;gap:12px" });
    const node = (t, fmt) => (fmt === "html" ? richNode(t || "") : plainNode(t || ""));
    const draw = () => show(list, ...D.filter(d => (!filt.value || d.result === filt.value || (filt.value === "blank" && d.result === "extra") || (filt.value === "correct" && d.result === "partial")) && (!fsub.value || d.subject === fsub.value))
      .map(d => { const [label, tone] = RES[d.result] || [d.result, ""], opts = (d.options || []).filter(Boolean);
        return h("div", { class: "card pr-review " + tone }, h("div", { class: "qv-head" }, h("b", {}, `Q${d.qno}`), h("span", { class: "pill " + tone }, label),
            h("span", { class: "small muted" }, [cap(d.subject), d.chapter].filter(Boolean).join(" · ")), d.ref ? h("span", { class: "small muted" }, ` · ${d.ref}`) : null),
          node(d.text, d.fmt), d.image ? h("img", { src: d.image, alt: "Figure", style: "max-width:100%" }) : null,
          opts.length ? h("div", { class: "pyq-opts" }, (d.options || []).map((o, k) => o ? h("div", { class: "pyq-opt" + (String(d.key).includes("ABCD"[k]) ? " key" : "") + (String(d.marked).includes("ABCD"[k]) && !String(d.key).includes("ABCD"[k]) ? " mine" : "") },
            h("b", {}, `(${"ABCD"[k]}) `), node(o, d.fmt)) : null)) : null,
          h("div", { class: "ra-facts" }, h("div", {}, h("span", {}, "Your answer"), h("b", { class: "mono" }, d.marked || "—")), h("div", {}, h("span", {}, "Correct answer"), h("b", { class: "mono" }, String(d.key).replace(":", " to ") || "—")),
            h("div", {}, h("span", {}, "Marks"), h("b", {}, `${d.marks > 0 ? "+" : ""}${d.marks}`)), h("div", {}, h("span", {}, "Time"), h("b", {}, d.time >= 60 ? `${Math.floor(d.time / 60)}m ${d.time % 60}s` : `${d.time}s`))),
          d.solution ? h("details", { open: d.result === "wrong" }, h("summary", {}, "Solution"), node(d.solution, d.fmt)) : null); }));
    filt.onchange = draw; fsub.onchange = draw;
    const again = T.kind === "paper" ? h("button", { class: "btn gold", type: "button", onclick: async e => { e.target.disabled = true;
        try { const x = await POST("/api/my/pyq", { kind: "paper", paper: T.paper_key }); location.hash = `#/pyq/${x.id}`; } catch (x) { toast(x.message); e.target.disabled = false; } } }, "Write this paper again")
      : h("a", { class: "btn gold", href: `#/pyq/${T.exam === "JEE Advanced" ? "adv" : "main"}/own` }, "Make another test");
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: `#/pyq/${T.exam === "JEE Advanced" ? "adv" : "main"}` }, `‹ ${T.exam || "Past papers"}`), h("h1", {}, T.title),
        h("p", { class: "sub" }, `${T.questions} questions · submitted ${new Date(T.submitted_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · ${mins} of ${T.duration} minutes used`)), again),
      h("div", { class: "stats" }, h("div", { class: "stat gold" }, h("b", {}, `${T.score} / ${T.max}`), h("span", {}, "Score")),
        h("div", { class: "stat ok" }, h("b", {}, (R.correct || 0) + (R.partial || 0)), h("span", {}, "Right")), h("div", { class: "stat warn" }, h("b", {}, R.wrong || 0), h("span", {}, "Wrong")),
        h("div", { class: "stat" }, h("b", {}, R.blank || 0), h("span", {}, "Skipped")), h("div", { class: "stat" }, h("b", {}, `${acc}%`), h("span", {}, "Accuracy"))),
      h("div", { class: "card" }, h("h2", {}, "Subject-wise"), subTable),
      h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Questions and solutions"), h("div", { class: "row filters" }, filt, fsub))), list);
    draw();
  }, ["student"]);

  // older links (bookmarks, notifications) land on the one Practice page
  route(/^\/(concepts|errorbank)$/, () => { location.replace("#/practice"); }, ["student"]);

  // the text of option i of a practice question (questions keep their options apart from the question text)
  const prHasOpts = q => Array.isArray(q.options) && q.options.some(x => String(x || "").trim());
  const prOptText = (q, i) => { const t = Array.isArray(q.options) ? String(q.options[i] || "") : ""; if (!t.trim()) return null;
    const n = q.fmt === "html" ? richNode(t) : plainNode(t); n.classList.add("pr-ot"); return n; };
  route(/^\/practice\/(\d+)$/, async (view, id) => {
    const P = await GET(`/api/my/practice/${id}`);
    if (P.kind === "adaptive") return adaptiveView(view, P);
    const back = h("a", { href: "#/practice" }, "‹ Practice");
    const Q = P.questions, A = { ...P.answers };
    const body = q => (q.fmt === "html" ? richNode(stemOnly(q)) : plainNode(stemOnly(q)));
    const RES = { correct: ["Right", "ok"], wrong: ["Wrong", "bad"], blank: ["Skipped", ""] };
    if (P.submitted_at) {
      const acc = P.n_right + P.n_wrong ? Math.round((P.n_right / (P.n_right + P.n_wrong)) * 100) : 0;
      const chapters = [...new Map(Q.map(q => [`${q.subject}|${q.chapter}`, { subject: q.subject, chapter: q.chapter }])).values()];
      show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, P.title), h("p", { class: "sub" }, `Practice · ${Q.length} questions · submitted ${new Date(P.submitted_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`)),
          P.kind === "retry" ? h("a", { class: "btn gold", href: "#/practice" }, "Back to practice")
            : h("button", { class: "btn gold", type: "button", onclick: () => startPractice(chapters, { count: Q.length, mode: "fixed" }) }, "Practise again")),
        h("div", { class: "stats" }, h("div", { class: "stat gold" }, h("b", {}, `${P.score} / ${P.max}`), h("span", {}, "Score (+4 right, −1 wrong single-choice)")),
          h("div", { class: "stat ok" }, h("b", {}, P.n_right), h("span", {}, "Right")), h("div", { class: "stat warn" }, h("b", {}, P.n_wrong), h("span", {}, "Wrong")),
          h("div", { class: "stat" }, h("b", {}, Q.length - P.n_right - P.n_wrong), h("span", {}, "Skipped")), h("div", { class: "stat" }, h("b", {}, `${acc}%`), h("span", {}, "Accuracy"))),
        ...Q.map((q, i) => { const [label, tone] = RES[q.result] || ["", ""];
          return h("div", { class: "card pr-review " + tone }, h("div", { class: "qv-head" }, h("b", {}, `Q${i + 1}`), h("span", { class: "pill " + tone }, label),
              h("span", { class: "small muted" }, [q.chapter, q.topic].filter(Boolean).join(" · ")), q.level ? lvPill(q.level) : null),
            body(q), prHasOpts(q) ? h("div", { class: "pr-opts list review" }, ["A", "B", "C", "D"].map((o, i) => h("div", { class: "pr-opt" + (String(q.answer || "").includes(o) ? " right" : A[q.id] === o ? " wrong" : "") },
              h("span", { class: "pr-ol" }, `(${o})`), prOptText(q, i)))) : null, h("div", { class: "ra-facts" }, h("div", {}, h("span", {}, "Your answer"), h("b", { class: "mono" }, A[q.id] || "—")), h("div", {}, h("span", {}, "Correct answer"), h("b", { class: "mono" }, q.answer || "—"))),
            q.solution ? h("details", { open: q.result !== "correct" }, h("summary", {}, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(q.solution)) : null); }));
      return;
    }
    let cur = Math.max(0, Q.findIndex(q => !A[q.id])), saveT = 0;
    if (cur < 0) cur = 0;
    const save = () => { clearTimeout(saveT); saveT = setTimeout(() => PUT(`/api/my/practice/${id}`, { answers: A }).catch(() => {}), 800); };
    const pal = h("div", { class: "pr-pal" }), card = h("div", { class: "card pr-q" }), count = h("span", { class: "small muted" });
    function draw() {
      const q = Q[cur];
      count.textContent = `${Object.keys(A).filter(k => A[k]).length} of ${Q.length} answered`;
      show(pal, ...Q.map((x, i) => h("button", { type: "button", class: "pr-dot" + (A[x.id] ? " done" : "") + (i === cur ? " cur" : ""), "aria-label": `Question ${i + 1}${A[x.id] ? ", answered" : ""}`, onclick: () => { cur = i; draw(); } }, i + 1)));
      const answer = q.qtype === "single"
        ? h("div", { class: "pr-opts" + (prHasOpts(q) ? " list" : ""), role: "radiogroup", "aria-label": "Your answer" }, ["A", "B", "C", "D"].map((o, i) => h("button", { type: "button", role: "radio", "aria-checked": String(A[q.id] === o), class: "pr-opt" + (A[q.id] === o ? " on" : ""),
            onclick: () => { A[q.id] = A[q.id] === o ? "" : o; save(); draw(); } }, h("span", { class: "pr-ol" }, `(${o})`), prOptText(q, i))))
        : h("label", { class: "f", style: "max-width:220px" }, "Your answer (number)", h("input", { id: "pr-num", inputmode: "decimal", value: A[q.id] || "", autocomplete: "off",
            oninput: e => { A[q.id] = e.target.value.replace(/[^0-9.\-]/g, "").slice(0, 12); save(); count.textContent = `${Object.keys(A).filter(k => A[k]).length} of ${Q.length} answered`; } }));
      show(card, h("div", { class: "qv-head" }, h("b", {}, `Question ${cur + 1} of ${Q.length}`), h("span", { class: "small muted" }, [capS(q.subject), q.chapter].filter(Boolean).join(" · ")),
          q.level ? lvPill(q.level) : null),
        body(q), q.image ? h("img", { src: q.image, alt: "", style: "max-width:100%" }) : null, answer,
        h("div", { class: "qv-foot" }, h("button", { class: "btn ghost small", type: "button", disabled: cur === 0, onclick: () => { cur--; draw(); } }, "‹ Previous"),
          h("button", { class: "btn ghost small", type: "button", disabled: cur === Q.length - 1, onclick: () => { cur++; draw(); } }, "Next ›")));
    }
    const submit = h("button", { class: "btn gold", type: "button", onclick: () => {
      const left = Q.filter(q => !A[q.id]).length;
      modal((b, close) => b.append(h("h2", {}, "Submit this practice?"), h("p", {}, left ? `${left} question${left === 1 ? " is" : "s are"} not answered yet.` : "All questions are answered."),
        h("div", { class: "row" }, h("button", { class: "btn gold", type: "button", onclick: async () => { close(); clearTimeout(saveT);
            try { await POST(`/api/my/practice/${id}/submit`, { answers: A }); render(); } catch (e) { toast(e.message); } } }, "Submit"),
          h("button", { class: "btn ghost", type: "button", onclick: close }, "Keep going"))));
    } }, "Submit");
    show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, P.title), h("p", { class: "sub" }, count)), submit), pal, card);
    draw();
  }, ["student"]);

  // ================================================================ my planner (students): the batch's Year plan, the DPPs sent to it, upcoming tests
  const MY_TABS = [["today", "Today"], ["week", "Schedule"], ["dpps", "DPPs"], ["tests", "Upcoming tests"], ["teach", "Teaching plan"]];
  const myTab = { get: () => { try { return sessionStorage.getItem("my-plan-tab") || "today"; } catch (e) { return "today"; } }, set: v => { try { sessionStorage.setItem("my-plan-tab", v); } catch (e) { /* off */ } } };
  const dppAct = d => d.status === "done" ? h("a", { class: "btn small ghost", href: `#/dpp/${d.id}` }, `${d.score} / ${d.max} · Review`)
    : h("a", { class: "btn small gold", href: `#/dpp/${d.id}` }, d.status === "started" ? "Resume" : "Start");
  const dppRow = d => h("div", { class: "result-row", style: "grid-template-columns:minmax(0,1fr) auto" },
    h("div", { class: "rr-main" }, h("b", {}, `${d.code ? d.code + " · " : ""}${d.title}`),
      h("span", { class: "small muted" }, [d.for_date ? plNice(d.for_date, { weekday: "short", day: "numeric", month: "short" }) : "", `${d.count} questions`, d.minutes ? `${d.minutes} minutes` : "", d.topics].filter(Boolean).join(" · "))), dppAct(d));
  // the tests to come: the institute's own tests for the batch and the exams in its Year plan (one row when both fall on the same day)
  function myUpcoming(D) {
    const today = D.today, out = [];
    const planEx = ((D.plan || {}).exams || []).filter(e => e.date >= today);
    const used = new Set();
    for (const t of D.tests) {
      const e = planEx.find(x => x.date === t.test_date && !used.has(x.id));
      if (e) used.add(e.id);
      out.push({ date: t.test_date, name: t.name, code: t.code, how: t.mode === "cbt" ? "Online test" : t.mode === "both" ? "Online or OMR sheet" : "OMR sheet", syllabus: e && e.syllabus.length ? e.syllabus : t.chapters, also: e ? e.name : "" });
    }
    for (const e of planEx) if (!used.has(e.id)) out.push({ date: e.date, name: e.name, code: "", how: "", syllabus: e.syllabus, also: "" });
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }
  const sylText = syl => { const by = new Map(); for (const [s, c] of syl || []) { if (!by.has(s)) by.set(s, []); by.get(s).push(c); } return [...by.entries()].map(([s, cs]) => h("div", { class: "small" }, h("b", { class: "pl-subj " + plTone(s) }, s), " ", cs.join(", "))); };
  function myDayRow(D, d, dpps) {
    const P = D.plan, x = D.days[d] || [], ex = (P.exams || []).filter(e => e.date === d), ev = (P.events || []).filter(e => e.from <= d && e.to >= d);
    const off = (P.off_days || []).includes(plDay(d).getDay()), hol = D.holidays.includes(d), tests = D.tests.filter(t => t.test_date === d && !ex.some(e => e.date === d));
    const tags = [...ex.map(e => h("span", { class: "pill warn" }, e.name)), ...tests.map(t => h("span", { class: "pill warn" }, t.name)), ...ev.map(e => h("span", { class: "pill" + (e.kind === "holiday" ? " bad" : "") }, e.name))];
    const mine = (dpps || []).filter(p => p.day === d);
    return h("div", { class: "pl-dd" + (d === D.today ? " today" : "") + (off || hol ? " rest" : "") },
      h("div", { class: "pl-dd-d" }, h("b", {}, plNice(d, { weekday: "short", day: "numeric", month: "short" })), d === D.today ? h("span", { class: "small" }, "Today") : null),
      h("div", { class: "pl-dd-s" }, tags.length ? h("div", { class: "pl-dd-x" }, tags) : null,
        x.map(r => h("div", { class: "pl-dd-i" }, h("b", { class: "pl-subj " + plTone(r.s) }, r.s), h("div", {}, h("span", { class: "pl-dd-t" }, r.t), h("div", { class: "small muted" }, `${r.c} · day ${r.j} of ${r.n}`)))),
        mine.map(p => h("div", { class: "pl-dd-i" }, h("b", { class: "pill gold-p" }, "DPP"), h("div", { class: "row shrink", style: "gap:8px;align-items:center" }, h("span", {}, `${p.code ? p.code + " · " : ""}${p.title}`), dppAct(p)))),
        !x.length && !tags.length && !mine.length ? h("span", { class: "muted small" }, off ? "Weekly day off" : hol ? "Holiday" : d > P.teach_end && d <= P.end ? "Revision" : "No class planned") : null));
  }
  route(/^\/planner$/, async view => {
    const D = await GET("/api/my/planner"), P = D.plan, today = D.today;
    let tab = MY_TABS.some(t => t[0] === myTab.get()) ? myTab.get() : "today", week = mtWeekStart(today);
    const todo = D.dpps.filter(d => d.status !== "done"), next = myUpcoming(D)[0];
    const head = h("div", { class: "head" }, h("div", {}, h("h1", {}, "My planner"),
      h("p", { class: "sub" }, D.batch ? `${D.batch.name}${D.batch.campus ? " · " + D.batch.campus : ""}: what is taught each day, your DPPs and your coming tests` : "Your DPPs and coming tests")));
    const tiles = h("div", { class: "stats" },
      h("div", { class: "stat gold" }, h("b", { class: "pl-tile-t" }, next ? plNice(next.date, { weekday: "short", day: "numeric", month: "short" }) : "None"), h("span", {}, next ? `Next test: ${next.name}` : "No tests planned yet")),
      h("div", { class: "stat " + (todo.length ? "warn" : "ok") }, h("b", {}, todo.length), h("span", {}, todo.length === 1 ? "DPP to do" : "DPPs to do")),
      P ? h("div", { class: "stat" }, h("b", {}, `${P.chapters.filter(c => c.done_on).length} of ${P.chapters.length}`), h("span", {}, "chapters finished")) : null);
    const body = h("div", {});
    const tabs = h("div", { class: "tabs pl-tabs", role: "tablist" });
    const noPlan = () => h("div", { class: "card" }, h("p", { class: "empty" }, "Your institute hasn't shared a year plan for your batch yet. Your DPPs and tests still show here."));
    function paneToday() {
      const mine = D.dpps.filter(d => d.day === today);
      return [P ? h("div", { class: "card" }, h("h2", {}, "Today's classes"), h("div", { class: "pl-ddlist" }, myDayRow(D, today, []), myDayRow(D, plAdd(today, 1), []))) : noPlan(),
        h("div", { class: "card" }, h("h2", {}, "Today's DPPs"), mine.length ? h("div", { class: "results-list" }, mine.map(dppRow))
          : h("p", { class: "empty" }, todo.length ? `No new DPP today. ${todo.length} earlier DPP${todo.length === 1 ? " is" : "s are"} still to do in the DPPs tab.` : "No DPP today.")),
        next ? h("div", { class: "card" }, h("h2", {}, "Next test"), upRow(next)) : null];
    }
    function paneWeek() {
      if (!P) return [noPlan()];
      const ds = [...Array(7)].map((_, i) => plAdd(week, i));
      return [h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, `${plNice(ds[0], { day: "numeric", month: "short" })} to ${plNice(ds[6], { day: "numeric", month: "short", year: "numeric" })}`),
          h("div", { class: "row shrink" }, h("button", { class: "btn ghost small", type: "button", onclick: () => { week = plAdd(week, -7); draw(); } }, "‹ Previous week"),
            h("button", { class: "btn ghost small", type: "button", disabled: week === mtWeekStart(today), onclick: () => { week = mtWeekStart(today); draw(); } }, "This week"),
            h("button", { class: "btn ghost small", type: "button", onclick: () => { week = plAdd(week, 7); draw(); } }, "Next week ›"))),
        h("div", { class: "pl-ddlist" }, ds.map(d => myDayRow(D, d, D.dpps))))];
    }
    function paneDpps() {
      const done = D.dpps.filter(d => d.status === "done");
      if (!D.dpps.length) return [h("div", { class: "card" }, h("p", { class: "empty" }, "No DPPs yet. Each DPP your institute makes for your batch appears here on its day."))];
      return [h("div", { class: "card" }, h("h2", {}, `To do (${todo.length})`), todo.length ? h("div", { class: "results-list" }, todo.map(dppRow)) : h("p", { class: "empty" }, "All done. Well done!")),
        done.length ? h("div", { class: "card" }, h("h2", {}, `Done (${done.length})`), h("div", { class: "results-list" }, done.map(dppRow))) : null];
    }
    function upRow(u) {
      return h("div", { class: "pl-dd" }, h("div", { class: "pl-dd-d" }, h("b", {}, plNice(u.date, { weekday: "short", day: "numeric", month: "short" })), u.date === today ? h("span", { class: "small" }, "Today") : null),
        h("div", { class: "pl-dd-s" }, h("div", {}, h("b", {}, u.name), u.code ? h("span", { class: "small muted" }, ` · ${u.code}`) : null),
          u.how || u.also ? h("div", { class: "small muted" }, [u.how, u.also && u.also !== u.name ? u.also : ""].filter(Boolean).join(" · ")) : null,
          u.syllabus && u.syllabus.length ? h("div", { class: "pl-syl" }, sylText(u.syllabus)) : null));
    }
    function paneTests() {
      const up = myUpcoming(D);
      return [h("div", { class: "card" }, h("h2", {}, "Upcoming tests"), up.length ? h("div", { class: "pl-ddlist" }, up.map(upRow)) : h("p", { class: "empty" }, "No tests planned yet."))];
    }
    function paneTeach() {
      if (!P) return [noPlan()];
      const subs = [...new Set([...(P.subjects || []), ...P.chapters.map(c => c.s)])];
      const st = c => c.done_on ? h("span", { class: "pill ok" }, `Finished ${plNice(c.done_on)}`) : c.from <= today && c.to >= today ? h("span", { class: "pill navy" }, "Being taught")
        : c.to < today ? h("span", { class: "pill" }, "Taught") : h("span", { class: "pill" }, "Coming");
      return subs.map(s => h("div", { class: "card" }, h("h2", {}, h("span", { class: "pl-subj " + plTone(s) }, s)),
        h("div", { class: "results-list" }, P.chapters.filter(c => c.s === s).sort((a, b) => a.from.localeCompare(b.from)).map(c => h("div", { class: "result-row", style: "grid-template-columns:minmax(0,1fr) auto" },
          h("div", { class: "rr-main" }, h("b", {}, c.c), h("span", { class: "small muted" }, `${plNice(c.from)} to ${plNice(c.to, { day: "numeric", month: "short", year: "numeric" })}`)), st(c))))));
    }
    function draw() {
      show(tabs, MY_TABS.map(([k, l]) => h("a", { href: "#/planner", role: "tab", "aria-selected": String(k === tab), class: k === tab ? "on" : "", onclick: e => { e.preventDefault(); tab = k; myTab.set(k); draw(); } },
        k === "dpps" && todo.length ? `${l} (${todo.length})` : l)));
      show(body, ...({ today: paneToday, week: paneWeek, dpps: paneDpps, tests: paneTests, teach: paneTeach }[tab])());
    }
    show(view, head, tiles, tabs, body);
    draw();
  }, ["student"]);
  // today's card on the student's home page: today's classes, today's DPPs and the next test
  async function todayCard() {
    let D; try { D = await GET("/api/my/planner"); } catch (e) { return null; }
    const mine = D.dpps.filter(d => d.day === D.today || d.status !== "done").slice(0, 4), next = myUpcoming(D)[0], cls = D.plan ? D.days[D.today] || [] : [];
    if (!mine.length && !next && !cls.length) return null;
    return h("section", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Today"), h("a", { class: "btn small ghost", href: "#/planner" }, "My planner ›")),
      cls.length ? h("div", { class: "pl-ddlist", style: "margin-bottom:10px" }, myDayRow(D, D.today, [])) : null,
      mine.length ? h("div", { class: "results-list" }, mine.map(dppRow)) : null,
      next ? h("p", { class: "small", style: "margin:10px 0 0" }, h("b", {}, "Next test: "), `${next.name}, ${plNice(next.date, { weekday: "long", day: "numeric", month: "short" })}`) : null);
  }
  // one DPP answered online: questions one at a time, saved as they go; after submitting, the score, answers and solutions
  route(/^\/dpp\/(\d+)$/, async (view, id) => {
    const P = await GET(`/api/my/dpp/${id}`);
    const back = h("a", { href: "#/planner" }, "‹ My planner");
    const Q = P.questions.filter(q => !q.missing), A = { ...P.answers };
    const body = q => (q.fmt === "html" ? richNode(stemOnly(q)) : plainNode(stemOnly(q)));
    const RES = { correct: ["Right", "ok"], wrong: ["Wrong", "bad"], blank: ["Skipped", ""] };
    const sub = [P.code, P.for_date ? plNice(P.for_date, { weekday: "short", day: "numeric", month: "short" }) : "", `${Q.length} questions`, P.minutes ? `${P.minutes} minutes` : ""].filter(Boolean).join(" · ");
    if (P.submitted_at) {
      const acc = P.n_right + P.n_wrong ? Math.round((P.n_right / (P.n_right + P.n_wrong)) * 100) : 0;
      show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, P.title), h("p", { class: "sub" }, `${sub} · submitted ${new Date(P.submitted_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`))),
        h("div", { class: "stats" }, h("div", { class: "stat gold" }, h("b", {}, `${P.score} / ${P.max}`), h("span", {}, "Score (+4 right, −1 wrong option; no minus for numerical)")),
          h("div", { class: "stat ok" }, h("b", {}, P.n_right), h("span", {}, "Right")), h("div", { class: "stat warn" }, h("b", {}, P.n_wrong), h("span", {}, "Wrong")),
          h("div", { class: "stat" }, h("b", {}, Q.length - P.n_right - P.n_wrong), h("span", {}, "Skipped")), h("div", { class: "stat" }, h("b", {}, `${acc}%`), h("span", {}, "Accuracy"))),
        ...Q.map(q => { const [label, tone] = RES[q.result] || ["", ""], mine = A[q.no] || "";
          return h("div", { class: "card pr-review " + tone }, h("div", { class: "qv-head" }, h("b", {}, `Q${q.no}`), h("span", { class: "pill " + tone }, label),
              h("span", { class: "small muted" }, [q.chapter, q.topic].filter(Boolean).join(" · ")), q.level ? lvPill(q.level) : null),
            body(q), q.image ? h("img", { src: q.image, alt: "", style: "max-width:100%" }) : null,
            (q.qtype === "single" || q.qtype === "multi") && prHasOpts(q) ? h("div", { class: "pr-opts list review" }, ["A", "B", "C", "D"].map((o, i) => h("div", { class: "pr-opt" + (q.answer.toUpperCase().includes(o) ? " right" : mine.includes(o) ? " wrong" : "") },
              h("span", { class: "pr-ol" }, `(${o})`), prOptText(q, i)))) : null,
            h("div", { class: "ra-facts" }, h("div", {}, h("span", {}, "Your answer"), h("b", { class: "mono" }, mine || "—")), h("div", {}, h("span", {}, "Correct answer"), h("b", { class: "mono" }, String(q.answer || "—").replace(":", " to ")))),
            q.solution ? h("details", { open: q.result !== "correct" }, h("summary", {}, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(q.solution)) : null); }));
      return;
    }
    if (!Q.length) { show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, P.title))), h("div", { class: "card" }, h("p", { class: "empty" }, "This DPP has no questions to answer online. Please ask your teacher."))); return; }
    let cur = Math.max(0, Q.findIndex(q => !A[q.no])), saveT = 0;
    const answered = () => Q.filter(q => A[q.no]).length;
    const save = () => { clearTimeout(saveT); saveT = setTimeout(() => PUT(`/api/my/dpp/${id}`, { answers: A }).catch(() => {}), 800); };
    const pal = h("div", { class: "pr-pal" }), card = h("div", { class: "card pr-q" }), count = h("span", { class: "small muted" });
    const QTN = { single: "Single correct", multi: "One or more correct", integer: "Numerical answer", decimal: "Numerical answer" };
    function draw() {
      const q = Q[cur], a = A[q.no] || "";
      count.textContent = `${sub} · ${answered()} of ${Q.length} answered`;
      show(pal, ...Q.map((x, i) => h("button", { type: "button", class: "pr-dot" + (A[x.no] ? " done" : "") + (i === cur ? " cur" : ""), "aria-label": `Question ${x.no}${A[x.no] ? ", answered" : ""}`, onclick: () => { cur = i; draw(); } }, x.no)));
      const pick = o => { if (q.qtype === "multi") { const s = new Set(a.split("")); s.has(o) ? s.delete(o) : s.add(o); A[q.no] = [...s].sort().join(""); } else A[q.no] = a === o ? "" : o; save(); draw(); };
      const answer = q.qtype === "single" || q.qtype === "multi"
        ? h("div", { class: "pr-opts" + (prHasOpts(q) ? " list" : ""), role: q.qtype === "single" ? "radiogroup" : "group", "aria-label": "Your answer" }, ["A", "B", "C", "D"].map((o, i) =>
            h("button", { type: "button", role: q.qtype === "single" ? "radio" : "checkbox", "aria-checked": String(a.includes(o)), class: "pr-opt" + (a.includes(o) ? " on" : ""), onclick: () => pick(o) }, h("span", { class: "pr-ol" }, `(${o})`), prOptText(q, i))))
        : h("label", { class: "f", style: "max-width:220px" }, "Your answer (number)", h("input", { inputmode: "decimal", value: a, autocomplete: "off",
            oninput: e => { A[q.no] = e.target.value.replace(/[^0-9.\-]/g, "").slice(0, 12); save(); count.textContent = `${sub} · ${answered()} of ${Q.length} answered`; } }));
      show(card, h("div", { class: "qv-head" }, h("b", {}, `Question ${q.no} of ${Q[Q.length - 1].no}`), h("span", { class: "small muted" }, [q.section || QTN[q.qtype], q.chapter].filter(Boolean).join(" · ")), q.level ? lvPill(q.level) : null),
        body(q), q.image ? h("img", { src: q.image, alt: "", style: "max-width:100%" }) : null,
        q.qtype === "multi" ? h("p", { class: "small muted", style: "margin:6px 0" }, "Choose every correct option.") : null, answer,
        h("div", { class: "qv-foot" }, h("button", { class: "btn ghost small", type: "button", disabled: cur === 0, onclick: () => { cur--; draw(); } }, "‹ Previous"),
          h("button", { class: "btn ghost small", type: "button", disabled: cur === Q.length - 1, onclick: () => { cur++; draw(); } }, "Next ›")));
    }
    const submit = h("button", { class: "btn gold", type: "button", onclick: () => {
      const left = Q.length - answered();
      modal((b, close) => b.append(h("h2", {}, "Submit this DPP?"), h("p", {}, left ? `${left} question${left === 1 ? " is" : "s are"} not answered yet. You can't change answers after submitting.` : "All questions are answered. You can't change answers after submitting."),
        h("div", { class: "row" }, h("button", { class: "btn gold", type: "button", onclick: async () => { close(); clearTimeout(saveT);
            try { await POST(`/api/my/dpp/${id}/submit`, { answers: A }); render(); } catch (e) { toast(e.message); } } }, "Submit"),
          h("button", { class: "btn ghost", type: "button", onclick: close }, "Keep going"))));
    } }, "Submit");
    show(view, h("div", { class: "head" }, h("div", {}, back, h("h1", {}, P.title), h("p", { class: "sub" }, count)), submit), pal, card);
    draw();
  }, ["student"]);

  // ================================================================ my mistakes: every wrong / skipped question till date, by subject → chapter → topic
  route(/^\/(?:practice\/)?mistakes$/, async view => {
    const r = await GET("/api/my/mistakes-all");
    r.items.forEach(i => (i.date = i.at ? new Date(i.at).toISOString().slice(0, 10) : ""));
    const SRC = [["", "All"], ["test", "Tests"], ["practice", "Practice"], ["mock", "Mock tests"], ["pyq", "PYQ"]];
    const SRC_NAME = { test: "Test", practice: "Practice", mock: "Mock test", pyq: "PYQ" };
    const cap = x => (x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : "");
    const RES = { wrong: ["Wrong", "bad"], blank: ["Skipped", ""], partial: ["Partly right", "warn"] };
    let pref = {}; try { pref = JSON.parse(localStorage.getItem("tp-mistakes") || "{}"); } catch (e) { pref = {}; }
    let src = SRC.some(([k]) => k === pref.src) ? pref.src : "", tab = "list", mk = ["", "none", "revisit", "clarified"].includes(pref.mk) ? pref.mk : "";
    const MARK = { clarified: ["Clarified", "ok"], revisit: ["Revisit", "warn"] };
    const markOf = i => i.mark || "none";
    const setMark = async (m, status) => { const was = m.mark; m.mark = m.mark === status ? "" : status;
      try { await PUT("/api/my/mistake-mark", { key: m.mkey, status: m.mark }); } catch (e) { m.mark = was; toast(e.message); } };
    const markBox = h("div", { class: "pyq-chips", role: "group", "aria-label": "Clarified or not" });
    const drawMarks = inSrc => markBox.replaceChildren(...[["", "Any status"], ["none", "Not clarified"], ["revisit", "Revisit"], ["clarified", "Clarified"]].map(([k, t]) =>
      h("button", { type: "button", class: "pyq-chip" + (k === mk ? " on" : ""), "aria-pressed": String(k === mk), onclick: () => { mk = k; draw(); } }, t,
        h("small", { style: "font-weight:500;opacity:.75" }, ` ${k ? inSrc.filter(i => markOf(i) === k).length : inSrc.length}`))));
    const keep = () => { try { localStorage.setItem("tp-mistakes", JSON.stringify({ type: fType.value, sub: fSub.value, ch: fCh.value, tp: fTp.value, src, tab, mk, sort: fSort.value, hide: fHide.checked })); } catch (e) { /* ignore */ } };
    const sel = (id, label, opts, v) => h("select", { id, "aria-label": label }, opts.map(([k, t]) => h("option", { value: k, selected: v === k }, t)));
    const SUBJ_ORDER = ["physics", "chemistry", "mathematics", "maths", "biology", "botany", "zoology"];
    const subjects = [...new Set(r.items.map(i => cap(i.subject)))].sort((a, b) => ((SUBJ_ORDER.indexOf(a.toLowerCase()) + 1 || 99) - (SUBJ_ORDER.indexOf(b.toLowerCase()) + 1 || 99)) || a.localeCompare(b));
    const fType = sel("mk-type", "Which questions", [["", "Wrong and skipped"], ["wrong", "Wrong only"], ["blank", "Skipped only"], ["partial", "Partly right only"]], pref.type || "");
    const fSub = sel("mk-sub", "Subject", [["", "All subjects"], ...subjects.map(s => [s, s])], pref.sub || "");
    const srcBox = h("div", { class: "pyq-chips", role: "group", "aria-label": "Where the mistakes are from" });
    const drawSrc = () => srcBox.replaceChildren(...SRC.map(([k, t]) => h("button", { type: "button", class: "pyq-chip" + (k === src ? " on" : ""), "aria-pressed": String(k === src),
      onclick: () => { src = k; drawSrc(); draw(); } }, t, h("small", { style: "font-weight:500;opacity:.75" }, ` ${(k ? r.counts[k] : r.counts.all) || 0}`))));
    const fHide = h("input", { type: "checkbox", id: "mk-hide", checked: pref.hide === true });
    // chapter and subtopic lists follow the subject (and chapter) chosen
    const fCh = h("select", { id: "mk-ch", "aria-label": "Chapter" }), fTp = h("select", { id: "mk-tp", "aria-label": "Subtopic" });
    const NONE = "__none", val = el => (el.value === NONE ? "" : el.value), any = el => el.disabled || el.value === "";
    const fill = (el, first, vals, want) => { el.replaceChildren(h("option", { value: "" }, first), ...vals.map(v => h("option", { value: v || NONE }, v || "Not tagged")));
      el.value = [...el.options].some(o => o.value === want) ? want : ""; };
    const syncLists = (wantCh, wantTp) => {
      const inSub = r.items.filter(i => !fSub.value || cap(i.subject) === fSub.value);
      fill(fCh, "All chapters", [...new Set(inSub.map(i => i.chapter))].sort((a, b) => (!a - !b) || a.localeCompare(b)), wantCh);
      const inCh = inSub.filter(i => any(fCh) || i.chapter === val(fCh));
      fill(fTp, "All subtopics", [...new Set(inCh.map(i => i.topic))].sort((a, b) => (!a - !b) || a.localeCompare(b)), wantTp);
      fTp.disabled = !fCh.value;
    };
    const fSort = sel("mk-sort", "Sort chapters", [["az", "Chapters A–Z"], ["most", "Most mistakes first"], ["recent", "Latest first"]], pref.sort || "az");
    const box = h("div", { style: "display:grid;gap:16px" }), tiles = h("div", { class: "stats" });
    const qCache = new Map();

    const markBtns = (m, extra) => { const box = h("div", { class: "mk-marks" });
      const drawB = () => box.replaceChildren(...(extra ? [extra] : []), h("span", { class: "small muted" }, "Mark this question:"),
        ...[["clarified", "✓ Clarified"], ["revisit", "↻ Revisit"]].map(([k, t]) => h("button", { type: "button", class: "btn small " + (m.mark === k ? (k === "clarified" ? "ok" : "gold") : "ghost"), "aria-pressed": String(m.mark === k),
          onclick: async () => { await setMark(m, k); drawB(); if (!$("#modal").hidden) return; const y = scrollY; draw(true); scrollTo(0, y); } }, t)));
      drawB(); return box; };
    function popup(list, i) {
      let cur = i, bodyEl, closeFn;
      const keys = e => { if ($("#modal").hidden) { document.removeEventListener("keydown", keys); return; }
        if (e.key === "ArrowRight") step(1); else if (e.key === "ArrowLeft") step(-1); else if (e.key === "Escape") closeFn(); };
      const step = k => { if (cur + k >= 0 && cur + k < list.length) { cur += k; draw(); } };
      async function draw() {
        const m = list[cur], [label, tone] = RES[m.result] || [m.result, ""], k = m.qid ? `q${m.qid}` : `${m.test_id}:${m.qno}`;
        const body = h("div", { class: "small muted" }, "Loading…");
        const reveal = h("div", { class: "ra-facts" },
          h("div", {}, h("span", {}, "Your answer"), h("b", { class: "mono" }, m.marked || "—")),
          h("div", {}, h("span", {}, "Correct answer"), h("b", { class: "mono" }, m.key || "—")),
          h("div", {}, h("span", {}, "From"), h("b", {}, `${SRC_NAME[m.src] || ""} · ${m.ref || ""}`)),
          m.times > 1 ? h("div", {}, h("span", {}, "Got it wrong"), h("b", {}, `${m.times} times`)) : null);
        const solBox = h("div");
        const hidden = fHide.checked;
        const showBtn = h("button", { class: "btn small", type: "button", onclick: () => { showBtn.remove(); reveal.hidden = false; solBox.hidden = false; } }, "Show answer and solution");
        reveal.hidden = hidden; solBox.hidden = hidden;
        show(bodyEl,
          h("div", { class: "qv-head" }, h("b", {}, m.qno && m.src !== "practice" ? `${m.ref} · Q${m.qno}` : m.ref || "Question"), h("span", { class: "pill " + tone }, label), h("span", { class: "small muted" }, `${cur + 1} of ${list.length}`),
            h("button", { class: "btn ghost small shrink", type: "button", "aria-label": "Close", onclick: () => closeFn() }, "✕")),
          h("div", { class: "chips" }, [cap(m.subject), m.chapter, m.topic].filter(Boolean).map(t => h("span", { class: "chip" }, t)), m.level ? lvPill(m.level) : null),
          body, hidden ? h("div", { class: "row" }, h("span", { class: "small muted" }, `Your answer: ${m.marked || "skipped"}`), showBtn) : null, reveal, solBox, markBtns(m),
          h("div", { class: "qv-foot" },
            h("button", { class: "btn ghost small", type: "button", disabled: cur <= 0, onclick: () => step(-1) }, "‹ Previous"),
            h("button", { class: "btn ghost small", type: "button", disabled: cur >= list.length - 1, onclick: () => step(1) }, "Next ›")));
        bodyEl.parentElement.scrollTop = 0;
        let q = qCache.get(k);
        if (!q) { try { q = await GET(m.qid ? `/api/my/question/${m.qid}` : `/api/my/mistakes/${m.test_id}/${m.qno}`); qCache.set(k, q); } catch (e) { body.textContent = e.message; return; } }
        if (list[cur] !== m) return;
        show(body, q.fmt === "html" ? richNode(stemOnly(q)) : q.text ? plainNode(stemOnly(q)) : null,
          q.image ? h("img", { src: q.image, alt: `Question ${m.qno}`, style: "max-width:100%;border-radius:4px" }) : null,
          q.options && q.options.some(Boolean) ? h("div", { class: "opts" }, q.options.map((o, j) => o ? h("div", {}, `(${"ABCD"[j]}) ${o}`) : null)) : null);
        show(solBox, q.solution ? h("details", { open: true }, h("summary", {}, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(q.solution)) : h("p", { class: "small muted" }, "No solution for this question."));
      }
      closeFn = wideModal((b, close) => { bodyEl = b; closeFn = close; draw(); });
      const mo = new MutationObserver(() => { if ($("#modal").hidden) { mo.disconnect(); drawList(); } });
      mo.observe($("#modal"), { attributes: true, attributeFilter: ["hidden"] });
      document.addEventListener("keydown", keys);
    }

    function draw() {
      keep();
      if (tab === "profile") return drawProfile();
      if (arguments[0] !== true) lim = 15;
      const inSrc = r.items.filter(i => !src || i.srcs.includes(src));
      drawMarks(inSrc);
      const list = inSrc.filter(i => (!mk || markOf(i) === mk) && (!fType.value || i.result === fType.value) && (!fSub.value || cap(i.subject) === fSub.value)
        && (any(fCh) || i.chapter === val(fCh)) && (any(fTp) || i.topic === val(fTp)));
      // status bar: clarified / revisit / not clarified, of the mistakes in this view
      const N = inSrc.length, nc = inSrc.filter(i => i.mark === "clarified").length, nr = inSrc.filter(i => i.mark === "revisit").length, nn = N - nc - nr;
      const seg = (n, cls) => (n ? h("i", { class: cls, style: `flex:${n}` }) : null);
      show(tiles, N ? h("div", { class: "mkb" }, h("div", { class: "mkb-h" }, h("b", {}, `${nc} of ${N} clarified`), h("span", { class: "small muted" }, `${Math.round((nc / N) * 100)}%`)),
        h("div", { class: "mkb-bar", role: "img", "aria-label": `${nc} clarified, ${nr} to revisit, ${nn} not clarified` }, seg(nc, "c"), seg(nr, "r"), seg(nn, "n")),
        h("div", { class: "mkb-l small" }, h("span", {}, h("i", { class: "c" }), `Clarified ${nc}`), h("span", {}, h("i", { class: "r" }), `Revisit ${nr}`), h("span", {}, h("i", { class: "n" }), `Not clarified ${nn}`))) : null);
      if (!list.length) { show(box, h("div", { class: "card" }, h("p", { class: "empty" }, r.items.length ? "Nothing matches these choices." : "No mistakes yet. Every question you get wrong or skip, in tests, practice, mock tests and PYQ papers, shows up here."))); return; }
      // order: subject → chapter → topic → newest test first
      const ord = list.slice().sort((a, b) => ((SUBJ_ORDER.indexOf(a.subject.toLowerCase()) + 1 || 99) - (SUBJ_ORDER.indexOf(b.subject.toLowerCase()) + 1 || 99)) || cap(a.subject).localeCompare(cap(b.subject))
        || (!a.chapter - !b.chapter) || a.chapter.localeCompare(b.chapter) || (!a.topic - !b.topic) || a.topic.localeCompare(b.topic) || String(b.date).localeCompare(String(a.date)) || a.qno - b.qno);
      const bySub = new Map();
      for (const m of ord) { const s = cap(m.subject), c = m.chapter || "", t = m.topic || "";
        if (!bySub.has(s)) bySub.set(s, new Map()); const chs = bySub.get(s); if (!chs.has(c)) chs.set(c, new Map()); const tps = chs.get(c); if (!tps.has(t)) tps.set(t, []); tps.get(t).push(m); }
      // chapter order inside each subject
      for (const [s, chs] of bySub) {
        const meta = [...chs].map(([c, tps]) => { const all = [...tps.values()].flat(); return [c, tps, all.length, all.reduce((m, x) => (String(x.date) > m ? String(x.date) : m), "")]; });
        meta.sort((a, b) => (!a[0] - !b[0]) || (fSort.value === "most" ? b[2] - a[2] : fSort.value === "recent" ? b[3].localeCompare(a[3]) : 0) || a[0].localeCompare(b[0]));
        bySub.set(s, new Map(meta.map(([c, tps]) => [c, tps])));
      }
      ord.splice(0, ord.length, ...[...bySub.values()].flatMap(chs => [...chs.values()].flatMap(tps => [...tps.values()].flat())));
      // full cards, a page at a time: question, options, your answer, the correct answer, solution, Clarified / Revisit
      const shown = ord.slice(0, lim), want = [];
      const card = m => { const [label, tone] = RES[m.result] || [m.result, ""], k = m.qid ? `q${m.qid}` : `${m.test_id}:${m.qno}`;
        const body = h("div", { class: "mkc-body" }, h("span", { class: "small muted" }, "Loading the question…"));
        const el = h("article", { class: "mkc" + (m.mark ? " " + m.mark : "") },
          h("div", { class: "mkc-h" }, h("div", { class: "mkc-src" }, h("b", {}, m.ref || SRC_NAME[m.src]), h("span", { class: "small muted" }, [SRC_NAME[m.src], m.qno && m.src !== "practice" ? `Q${m.qno}` : "", m.date ? fmtDate(m.date) : ""].filter(Boolean).join(" · "))),
            h("div", { class: "mkc-pills" }, h("span", { class: "pill " + tone }, label), m.times > 1 ? h("span", { class: "pill bad" }, `${m.times}× wrong`) : null, m.level ? h("span", { class: "pill " + lvCls(m.level) }, lvLabel(m.level)) : null)),
          body);
        if (qCache.has(k)) fillCard(body, m, qCache.get(k)); else want.push([m, k, body]);
        return el; };
      show(box, ...[...bySub].map(([s, chs]) => {
        const inS = [...chs.values()].flatMap(tps => [...tps.values()].flat()).filter(m => shown.includes(m));
        if (!inS.length) return null;
        return h("div", { class: "mk-sub" }, h("div", { class: "head" }, h("h2", {}, s), h("span", { class: "pill" }, `${[...chs.values()].reduce((a, tps) => a + [...tps.values()].reduce((x, l) => x + l.length, 0), 0)} questions`)),
          ...[...chs].map(([c, tps]) => { const L = [...tps.values()].flat().filter(m => shown.includes(m)); if (!L.length) return null;
            return h("section", { class: "mk-ch2" }, h("h3", {}, c || "Chapter not tagged", h("span", { class: "small muted", style: "font-weight:500" }, ` · ${[...tps.values()].flat().length}`)),
              ...[...tps].map(([t, l]) => { const LL = l.filter(m => shown.includes(m)); return LL.length ? h("div", { class: "mk-topic" }, t ? h("div", { class: "mk-th small" }, t) : null, ...LL.map(card)) : null; })); }));
      }),
      ord.length > lim ? h("button", { class: "btn ghost", type: "button", style: "justify-self:center", onclick: () => { lim += 15; draw(true); } }, `Show more (${ord.length - lim} left)`) : null);
      loadCards(want);
    }
    let lim = 15;
    async function loadCards(want) {
      const ids = [...new Set(want.filter(([m]) => m.qid).map(([m]) => m.qid))];
      for (let i = 0; i < ids.length; i += 50) {
        try { const r2 = await GET("/api/my/questions?ids=" + ids.slice(i, i + 50).join(",")); for (const [id, q] of Object.entries(r2.rows)) qCache.set(`q${id}`, q); } catch (e) { /* shown per card */ }
      }
      for (const [m, k, body] of want) {
        if (!qCache.has(k) && !m.qid) { try { qCache.set(k, await GET(`/api/my/mistakes/${m.test_id}/${m.qno}`)); } catch (e) { /* below */ } }
        if (qCache.has(k)) fillCard(body, m, qCache.get(k)); else body.replaceChildren(h("span", { class: "small muted" }, "This question can't be shown."));
      }
    }
    function fillCard(body, m, q) {
      const key = String(m.key || q.answer || "").toUpperCase().replace(/\s/g, ""), mine = String(m.marked || "").toUpperCase().replace(/\s/g, "");
      const hasOpts = Array.isArray(q.options) && q.options.some(x => String(x || "").trim());
      const ansBox = h("div", { class: "mkc-ans" });
      const opts = hasOpts ? h("div", { class: "pr-opts list review" }, ["A", "B", "C", "D"].map((L, j) => {
        const isKey = key.includes(L), isMine = mine.includes(L);
        return h("div", { class: "pr-opt" + (isMine && !isKey ? " wrong" : "") + (isKey ? " right key" : "") + (isMine ? " mine" : "") },
          h("span", { class: "pr-ol" }, `(${L})`), prOptText(q, j), isMine ? h("span", { class: "mkc-tag" }, "Your answer") : null, isKey ? h("span", { class: "mkc-tag ok" }, "Correct") : null); })) : null;
      ansBox.append(h("div", { class: "ra-facts" }, h("div", {}, h("span", {}, "Your answer"), h("b", { class: "mono" }, m.marked || "Skipped")),
        h("div", { class: "mkc-key" }, h("span", {}, "Correct answer"), h("b", { class: "mono" }, m.key || q.answer || "—"))));
      const sol = q.solution ? h("details", { class: "mkc-sol" }, h("summary", {}, "Solution"), q.fmt === "html" ? richNode(q.solution) : plainNode(q.solution)) : null;
      const hide = fHide.checked, wrap = h("div", { class: "mkc-reveal" + (hide ? " hidden-ans" : "") });
      const showBtn = hide ? h("button", { class: "btn small", type: "button", onclick: () => { wrap.classList.remove("hidden-ans"); showBtn.remove(); } }, "Show answer and solution") : null;
      const simBtn = m.qid ? h("button", { class: "btn small gold", type: "button", onclick: async e => { const b = e.currentTarget; b.disabled = true;
        try { const x = await POST("/api/my/similar", { qid: m.qid, mkey: m.mkey }); location.hash = `#/practice/${x.id}`; } catch (er) { toast(er.message); b.disabled = false; } } }, "Practise similar") : null;
      body.replaceChildren(...[q.fmt === "html" ? richNode(stemOnly(q)) : plainNode(stemOnly(q)),
        q.image ? h("img", { src: q.image, alt: "Question figure", style: "max-width:100%;border-radius:6px" }) : null,
        h("div", { class: "mkc-reveal-wrap" }), markBtns(m, simBtn)].filter(Boolean));
      wrap.append(opts || "", ansBox, sol || "");
      body.children[body.children.length - 2].replaceWith(...[wrap, showBtn].filter(Boolean));
      renderMath(body);
    }
    [fType, fSort, fHide].forEach(f => (f.onchange = draw));
    function drawList() { draw(); }
    // ---- strengths and weaknesses: chapter by chapter, with JEE Main-level and Advanced-level questions apart
    const TONE = { good: "ok", bad: "bad", mid: "warn", new: "" };
    function drawProfile() {
      const P = r.profile.filter(c => !pSub.value || cap(c.subject) === pSub.value);
      show(tiles,
        h("div", { class: "stat ok" }, h("b", {}, P.filter(c => c.tone === "good").length), h("span", {}, "Strong chapters")),
        h("div", { class: "stat warn" }, h("b", {}, P.filter(c => c.tone === "mid").length), h("span", {}, "Getting there")),
        h("div", { class: "stat bad" }, h("b", {}, P.filter(c => c.tone === "bad").length), h("span", {}, "Weak chapters")));
      if (!P.length) { show(box, h("div", { class: "card" }, h("p", { class: "empty" }, "Your profile builds up as you answer questions in tests, practice, mock tests and PYQ papers."))); return; }
      const band = (name, b) => b ? h("div", { class: "mp-band" }, h("span", { class: "small" }, name), h("div", { class: "meter" }, h("i", { style: `width:${Math.max(3, b.pct)}%;background:${b.pct >= 75 ? "var(--ok)" : b.pct >= 45 ? "var(--warn)" : "var(--bad)"}` })),
        h("span", { class: "small" }, `${b.pct}%`), h("span", { class: "small muted" }, `of ${b.n}`)) : null;
      show(box, h("div", { class: "mp-grid" }, P.map(c => h("div", { class: "mp-card " + c.tone },
        h("div", { class: "mp-h" }, h("div", { class: "pc-t" }, h("b", {}, c.chapter), h("span", { class: "small muted" }, `${cap(c.subject)} · ${c.n} answered · ${c.pct}% right`)),
          h("span", { class: "pill " + TONE[c.tone] }, c.verdict)),
        band("JEE Main level", c.main), band("JEE Advanced level", c.adv),
        c.weak_topics.length ? h("div", { class: "mp-tp" }, h("span", { class: "small muted" }, "Weak in "), ...c.weak_topics.map(t => h("span", { class: "chip bad" }, `${t.topic} · ${t.pct}%`))) : null,
        c.strong_topics.length ? h("div", { class: "mp-tp" }, h("span", { class: "small muted" }, "Good at "), ...c.strong_topics.map(t => h("span", { class: "chip ok" }, `${t.topic} · ${t.pct}%`))) : null,
        c.tone === "new" ? null : h("button", { class: "link small", type: "button", style: "justify-self:start", onclick: () => { tab = "list"; drawTab(); fSub.value = cap(c.subject); syncLists(c.chapter, ""); draw(); } }, "See my mistakes in this chapter ›")))));
    }
    const tabSeg = h("div", { class: "seg", role: "group", "aria-label": "View" }), listFilters = h("div", { class: "card" });
    const pSubjects = [...new Set(r.profile.map(c => cap(c.subject)))].sort((a, b) => ((SUBJ_ORDER.indexOf(a.toLowerCase()) + 1 || 99) - (SUBJ_ORDER.indexOf(b.toLowerCase()) + 1 || 99)));
    const pSub = sel("mk-psub", "Subject", [["", "All subjects"], ...pSubjects.map(x => [x, x])], ""), profFilters = h("div", { class: "pt-opts" }, pSub);
    pSub.onchange = draw;
    const drawTab = () => { tabSeg.replaceChildren(...[["list", "My mistakes"], ["profile", "Strengths & weaknesses"]].map(([k, t]) => h("button", { type: "button", class: k === tab ? "on" : "", "aria-pressed": String(k === tab), onclick: () => { tab = k; drawTab(); draw(); } }, t)));
      listFilters.hidden = tab !== "list"; srcBox.hidden = tab !== "list"; profFilters.hidden = tab !== "profile" || pSubjects.length < 2; };
    fSub.onchange = () => { syncLists("", ""); draw(); };
    fCh.onchange = () => { syncLists(fCh.value, ""); draw(); };
    fTp.onchange = draw;
    syncLists(pref.ch || "", pref.tp || "");
    listFilters.append(h("div", { class: "row filters" }, fType, fSub, fCh, fTp, fSort, h("label", { class: "imp-check" }, fHide, h("span", {}, "Hide the answer until I tap Show"))));
    drawSrc(); drawTab();
    show(view, h("div", { class: "head" }, h("div", {}, h("a", { href: "#/practice" }, "‹ Practice"), h("h1", {}, "My mistakes"), h("p", { class: "sub" }, "Every question you got wrong or skipped: in tests, practice, mock tests and PYQ papers. Mark each one Clarified or Revisit."))),
      srcBox, markBox, tiles, listFilters, box);
    draw();
  }, ["student"]);

  // ================================================================ concepts: every generator is one concept; status from the student's answers on its versions
  const CST = { mastered: ["Mastered", "ok", "var(--ok)"], learning: ["Learning", "gold", "var(--gold)"], weak: ["Weak", "bad", "var(--bad)"], new: ["Not tried", "", "var(--line)"] };
  const CST_BY = { m: "mastered", l: "learning", w: "weak", n: "new" };
  const stackBar = c => { const t = c.mastered + c.learning + c.weak + c.new || 1;
    return h("div", { class: "cr-stack", role: "img", "aria-label": `${c.mastered} mastered, ${c.learning} learning, ${c.weak} weak, ${c.new} not tried` },
      ["mastered", "learning", "weak", "new"].map(k => c[k] ? h("i", { style: `width:${(c[k] / t) * 100}%;background:${CST[k][2]}` }) : null)); };
  const cstPill = st => h("span", { class: "pill " + CST[st][1] }, CST[st][0]);
  const crLegend = () => h("div", { class: "cr-legend small" }, ["mastered", "learning", "weak", "new"].map(k => h("span", {}, h("i", { style: `background:${CST[k][2]}` }), CST[k][0])));

  // Analysis has two tabs: marks across tests, and concept readiness
  const anaTabs = cur => h("nav", { class: "seg ana-tabs", "aria-label": "Analysis" }, [["#/dashboard", "Marks"], ["#/readiness", "Concepts"], ["#/practice-analysis", "Practice"], ["#/weak-areas", "Weak areas"]].map(([href, t]) =>
    h("a", { href, class: cur === href ? "on" : "", "aria-current": cur === href ? "page" : null }, t)));
  // ---- teachers: concept readiness of a batch
  const crPick = { batch: "", chapter: "" };
  route(/^\/readiness$/, async view => {
    const st = await GET("/api/structure");
    const campus = new Map(st.campuses.map(c => [c.id, c.name]));
    const bSel = h("select", { id: "cr-batch", "aria-label": "Batch" }, h("option", { value: "" }, "Choose a batch"),
      st.batches.filter(b => b.students).map(b => h("option", { value: b.id }, `${b.name}${st.campuses.length > 1 ? " · " + (campus.get(b.campus_id) || "") : ""} (${b.students})`)));
    bSel.value = crPick.batch;
    const out = h("div", { style: "display:grid;gap:16px" });
    async function load() {
      crPick.batch = bSel.value;
      if (!bSel.value) { show(out, h("div", { class: "card" }, h("p", { class: "empty" }, "Choose a batch to see how well its students know each concept."))); return; }
      show(out, h("p", { class: "small muted" }, "Loading…"));
      try { crPick.chapter ? await chapterView() : await batchView(); } catch (e) { show(out, h("div", { class: "card" }, h("p", { class: "err" }, e.message))); }
    }
    async function batchView() {
      const r = await GET(`/api/readiness?batch_id=${bSel.value}`);
      const open = c => { crPick.chapter = `${c.subject}|${c.chapter}`; load(); };
      show(out, h("div", { class: "card" }, h("h2", {}, `${r.batch.name} · chapters`),
        h("p", { class: "small muted", style: "margin:0 0 10px" }, `${r.students} students. Readiness counts mastered concepts fully and learning ones as half. Open a chapter to see each concept and each student.`),
        r.chapters.length ? h("div", { class: "tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Chapter", "Concepts", "Students tried", "Average readiness", "Weak (student × concept)", ""].map((x, i) => h("th", { class: i && i < 5 ? "num" : "" }, x)))),
          h("tbody", {}, r.chapters.map(c => h("tr", { tabindex: 0, class: c.answers ? "" : "muted", onclick: () => open(c), onkeydown: e => e.key === "Enter" && open(c) },
            h("td", {}, h("b", {}, c.chapter), h("span", { class: "small muted" }, ` · ${capS(c.subject)}`)), h("td", { class: "num" }, c.concepts), h("td", { class: "num" }, `${c.students_tried} / ${r.students}`),
            h("td", { class: "num" }, c.students_tried ? h("div", { class: "pr-acc-cell" }, h("div", { class: "meter pr-meter" }, h("i", { style: `width:${Math.max(2, c.avg_readiness)}%` })), h("span", {}, `${c.avg_readiness}%`)) : "—"),
            h("td", { class: "num" }, c.weak || "—"), h("td", {}, h("span", { class: "rr-go" }, "›")))))))
          : h("p", { class: "empty" }, "No generators in the portal yet.")));
    }
    async function chapterView() {
      const [subject, chapter] = crPick.chapter.split("|");
      const r = await GET(`/api/readiness?batch_id=${bSel.value}&subject=${encodeURIComponent(subject)}&chapter=${encodeURIComponent(chapter)}`);
      const back = h("button", { class: "link", type: "button", onclick: () => { crPick.chapter = ""; load(); } }, "‹ All chapters");
      const n = r.students.length || 1;
      const conceptCard = h("div", { class: "card" }, h("h2", {}, "Concepts, weakest first"),
        h("div", { class: "cr-list" }, r.concepts.map((c, i) => ({ ...c, no: i + 1 })).sort((a, b) => b.weak / n - a.weak / n || a.mastered - b.mastered).map(c =>
          h("div", { class: "cr-row cr-trow" }, h("span", { class: "qdot" }, c.no), h("div", {}, h("b", {}, c.name), c.topic ? h("span", { class: "small muted" }, ` · ${c.topic}`) : null, stackBar(c)),
            h("span", { class: "small" }, h("b", { class: "t-bad" }, c.weak), " weak · ", h("b", { class: "t-ok" }, c.mastered), " mastered")))));
      const sorted = r.students.slice().sort((a, b) => a.readiness - b.readiness || b.weak - a.weak);
      const grid = h("div", { class: "card" }, h("h2", {}, "Students, lowest readiness first"),
        h("p", { class: "small muted", style: "margin:0 0 8px" }, "Each square is one concept, numbered as in the list above."),
        h("div", { class: "tablebox" }, h("table", { class: "cr-grid" }, h("thead", {}, h("tr", {}, h("th", {}, "Student"), h("th", { class: "num" }, "Readiness"), r.concepts.map((c, i) => h("th", { class: "cr-cn", title: c.name }, i + 1)))),
          h("tbody", {}, sorted.map(s => h("tr", {}, h("td", {}, h("b", {}, s.name), h("span", { class: "small muted" }, ` · ${s.roll}`)), h("td", { class: "num" }, `${s.readiness}%`),
            [...s.cells].map((ch, i) => { const k = CST_BY[ch]; return h("td", { class: "cr-cell", title: `${r.concepts[i].name}: ${CST[k][0]}` }, h("i", { style: `background:${CST[k][2]}` })); })))))));
      const wk = n => r.students.filter(s => s.readiness < n).length;
      show(out, h("div", { class: "head" }, h("div", {}, back, h("h2", { style: "margin:4px 0 0" }, `${chapter} · ${r.batch.name}`))),
        h("div", { class: "stats" }, h("div", { class: "stat" }, h("b", {}, r.concepts.length), h("span", {}, "Concepts")),
          h("div", { class: "stat gold" }, h("b", {}, r.students.length ? Math.round(r.students.reduce((a, s) => a + s.readiness, 0) / r.students.length) + "%" : "—"), h("span", {}, "Average readiness")),
          h("div", { class: "stat warn" }, h("b", {}, wk(40)), h("span", {}, "Students below 40%"))),
        crLegend(), conceptCard, grid);
    }
    bSel.onchange = () => { crPick.chapter = ""; load(); };
    show(view, anaTabs("#/readiness"), h("div", { class: "head" }, h("div", {}, h("h1", {}, "Analysis · Concepts"),
        h("p", { class: "sub" }, "Every question generator is one concept. This shows, from tests and practice, which concepts each student has mastered and which are weak."))),
      h("div", { class: "card" }, h("div", { class: "row filters" }, bSel)), out);
    load();
  }, ["central", "zone", "campus"]);

  // ---- teachers: practice of a batch (questions done, accuracy, time, level reached per chapter)
  const paPick = { batch: "", days: "30" };
  // ---- weak areas of a batch: for each chapter, the students weak in it (from tests, practice, mock tests and PYQ papers)
  const waPick = { batch: "" };
  route(/^\/weak-areas$/, async view => {
    const st = await GET("/api/structure"), campus = new Map(st.campuses.map(c => [c.id, c.name]));
    const bSel = h("select", { id: "wa-batch", "aria-label": "Batch" }, h("option", { value: "" }, "Choose a batch"),
      st.batches.filter(b => b.students).map(b => h("option", { value: b.id }, `${b.name}${st.campuses.length > 1 ? " · " + (campus.get(b.campus_id) || "") : ""} (${b.students})`)));
    bSel.value = waPick.batch;
    const out = h("div", { style: "display:grid;gap:14px" });
    async function load(fresh) {
      waPick.batch = bSel.value;
      if (!bSel.value) { show(out, h("div", { class: "card" }, h("p", { class: "empty" }, "Choose a batch to see the chapters its students are weak in."))); return; }
      show(out, h("p", { class: "small muted" }, "Working it out for every student… this can take a little while for a big batch."));
      let r; try { r = await GET(`/api/weak-areas?batch_id=${bSel.value}${fresh ? "&fresh=1" : ""}`); } catch (e) { show(out, h("div", { class: "card" }, h("p", { class: "err" }, e.message))); return; }
      if (!r.rows.length) { show(out, h("div", { class: "card" }, h("p", { class: "empty" }, `${r.with_data} of ${r.students} students have answered enough questions yet (4 in a chapter).`))); return; }
      const capS2 = x => (x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : "");
      show(out, h("p", { class: "small muted" }, `${r.batch}: ${r.with_data} of ${r.students} students have enough answers to judge. Chapters with the most weak students first. Revise these in class.`),
        h("div", { class: "mp-grid" }, r.rows.map(c => h("div", { class: "mp-card " + (c.weak.length >= Math.max(3, c.students / 3) ? "bad" : c.weak.length ? "mid" : "good") },
          h("div", { class: "mp-h" }, h("div", { class: "pc-t" }, h("b", {}, c.chapter), h("span", { class: "small muted" }, `${capS2(c.subject)} · ${c.students} students · average ${c.avg}% right`)),
            h("span", { class: "pill " + (c.weak.length ? "bad" : "ok") }, `${c.weak.length} weak`)),
          c.weak_topics.length ? h("div", { class: "mp-tp" }, h("span", { class: "small muted" }, "Weak subtopics "), ...c.weak_topics.map(t => h("span", { class: "chip bad" }, `${t.topic} · ${t.n}`))) : null,
          c.weak.length ? h("details", {}, h("summary", { class: "small" }, "Students weak here"),
            h("div", { class: "wa-st" }, c.weak.map(w => h("a", { href: `#/student-report/${w.id}` }, h("span", {}, `${w.roll} · ${w.name}`), h("span", { class: "small " + (w.adv_only ? "t-warn" : "t-bad") }, w.adv_only ? "Advanced level only" : `${w.pct}% of ${w.n}`))))) : null))),
        h("div", {}, h("button", { class: "btn small ghost", type: "button", onclick: () => load(true) }, "Work it out again")));
    }
    bSel.onchange = () => load();
    show(view, anaTabs("#/weak-areas"), h("div", { class: "head" }, h("div", {}, h("h1", {}, "Analysis · Weak areas"),
        h("p", { class: "sub" }, "Chapters each batch is weak in, from every answer its students gave in tests, practice, mock tests and PYQ papers. Tap a student for their report card."))),
      h("div", { class: "card" }, h("div", { class: "row filters" }, bSel)), out);
    load();
  }, ["central", "zone", "campus"]);

  route(/^\/practice-analysis$/, async view => {
    const st = await GET("/api/structure");
    const campus = new Map(st.campuses.map(c => [c.id, c.name]));
    const bSel = h("select", { id: "pa-batch", "aria-label": "Batch" }, h("option", { value: "" }, "Choose a batch"),
      st.batches.filter(b => b.students).map(b => h("option", { value: b.id }, `${b.name}${st.campuses.length > 1 ? " · " + (campus.get(b.campus_id) || "") : ""} (${b.students})`)));
    const dSel = h("select", { id: "pa-days", "aria-label": "Period" }, [["7", "Last 7 days"], ["30", "Last 30 days"], ["0", "All time"]].map(([v, t]) => h("option", { value: v }, t)));
    bSel.value = paPick.batch; dSel.value = paPick.days;
    const out = h("div", { style: "display:grid;gap:16px" });
    const lvPill = l => h("span", { class: "pill lv" + (QLEVELS.indexOf(l) + 1) }, l);
    async function load() {
      paPick.batch = bSel.value; paPick.days = dSel.value;
      if (!bSel.value) { show(out, h("div", { class: "card" }, h("p", { class: "empty" }, "Choose a batch to see each student's practice."))); return; }
      show(out, h("p", { class: "small muted" }, "Loading…"));
      let r; try { r = await GET(`/api/practice-report?batch_id=${bSel.value}&days=${dSel.value}`); } catch (e) { show(out, h("div", { class: "card" }, h("p", { class: "err" }, e.message))); return; }
      const rows = r.rows.slice().sort((a, b) => (b.answered > 0) - (a.answered > 0) || (a.accuracy ?? 101) - (b.accuracy ?? 101) || String(a.roll).localeCompare(String(b.roll), undefined, { numeric: true }));
      const none = rows.filter(s => !s.answered);
      const detail = s => h("div", { class: "pa-detail" }, s.chapters.length ? s.chapters.map(c => h("div", { class: "pa-ch" },
          h("div", { class: "pa-ch-h" }, lvPill(c.level), h("b", {}, c.chapter), h("span", { class: "small muted" }, ` · ${capS(c.subject)} · ${c.right} of ${c.n} right`)),
          h("div", { class: "pa-tp" }, c.topics.sort((x, y) => QLEVELS.indexOf(x.level) - QLEVELS.indexOf(y.level)).map(t => h("span", { class: "pa-t", title: `Started at ${lvLabel(t.start)}` },
            h("i", { class: lvCls(t.level) }), `${t.topic || "General"} · ${lvLabel(t.level)}${t.level !== t.start ? (QLEVELS.indexOf(t.level) > QLEVELS.indexOf(t.start) ? " ▲" : " ▼") : ""} (${t.right}/${t.n})`)))))
        : h("p", { class: "small muted", style: "margin:0" }, "No adaptive practice yet, so no levels."));
      show(out,
        h("div", { class: "stats" }, h("div", { class: "stat" }, h("b", {}, `${r.practised} / ${r.students}`), h("span", {}, "Students who practised")),
          h("div", { class: "stat gold" }, h("b", {}, r.answered), h("span", {}, "Questions answered")),
          h("div", { class: "stat" }, h("b", {}, r.accuracy == null ? "—" : `${r.accuracy}%`), h("span", {}, "Right"))),
        h("div", { class: "card" }, h("h2", {}, `${r.batch.name} · students`),
          h("p", { class: "small muted", style: "margin:0 0 10px" }, "Lowest accuracy first. Tap a student to see the level they reached in each chapter and subtopic. Levels come from adaptive practice; time is measured there too."),
          h("div", { class: "tablebox" }, h("table", { class: "pa-table" }, h("thead", {}, h("tr", {}, ["Student", "Practice sessions", "Questions", "Right", "Average time", "Chapter levels", "Last practised"].map((x, i) => h("th", { class: i && i < 5 ? "num" : "" }, x)))),
            h("tbody", {}, rows.filter(s => s.answered).flatMap(s => {
              const more = h("tr", { class: "pa-more", hidden: true }, h("td", { colspan: 7 }, detail(s)));
              const tog = () => { more.hidden = !more.hidden; };
              return [h("tr", { tabindex: 0, onclick: tog, onkeydown: e => e.key === "Enter" && tog() },
                h("td", {}, h("b", {}, s.name), h("span", { class: "small muted" }, ` · ${s.roll}`)), h("td", { class: "num" }, s.sessions), h("td", { class: "num" }, s.answered),
                h("td", { class: "num" }, h("div", { class: "pr-acc-cell" }, h("div", { class: "meter pr-meter" }, h("i", { style: `width:${Math.max(2, s.accuracy)}%;background:${s.accuracy < 40 ? "var(--bad)" : s.accuracy < 60 ? "var(--warn)" : "var(--ok)"}` })), h("span", {}, `${s.accuracy}%`))),
                h("td", { class: "num" }, adSecs(s.avg_secs)),
                h("td", {}, s.chapters.length ? h("div", { class: "pa-lvs" }, s.chapters.slice(0, 4).map(c => h("span", { class: "pa-lv", title: c.chapter }, h("i", { class: lvCls(c.level) }), c.chapter)),
                  s.chapters.length > 4 ? h("span", { class: "small muted" }, `+${s.chapters.length - 4}`) : null) : h("span", { class: "small muted" }, "—")),
                h("td", {}, s.last ? new Date(s.last).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—")), more];
            })))),
          none.length ? h("p", { class: "small muted", style: "margin:10px 0 0" }, `No practice${dSel.value === "0" ? "" : " in this period"}: ${none.map(s => s.name).join(", ")}.`) : null));
    }
    bSel.onchange = load; dSel.onchange = load;
    show(view, anaTabs("#/practice-analysis"), h("div", { class: "head" }, h("div", {}, h("h1", {}, "Analysis · Practice"),
        h("p", { class: "sub" }, "What each student practised, how they did, and the level adaptive practice has reached for them in each chapter."))),
      h("div", { class: "card" }, h("div", { class: "row filters" }, bSel, dSel)), out);
    load();
  }, ["central", "zone", "campus"]);

  // central team picks what the two levels are called (Region / Centre, Zone / Campus, Branch …)
  function levelNamesCard() {
    const z = h("input", { id: "lb-zone", value: LB.Zone, maxlength: 24, placeholder: "Region" });
    const c = h("input", { id: "lb-campus", value: LB.Campus, maxlength: 24, placeholder: "Centre" });
    const msg = h("p", { class: "small" });
    return h("form", { class: "card", style: "max-width:460px", onsubmit: async e => {
      e.preventDefault();
      try {
        const r = await PUT("/api/settings/labels", { zone: z.value.trim(), campus: c.value.trim() });
        setLabels(r.zone, r.campus); state.me.labels = r; toast("Names saved"); location.reload();
      } catch (x) { msg.className = "small err"; msg.textContent = x.message; }
    } }, h("h2", {}, "Names for your branches"),
      h("p", { class: "small" }, "What your institute calls its groups of branches and each branch. Every branch has its own admin login that sees only that branch; the central team sees and controls all of them."),
      field("Group of branches", z, "e.g. Region, Zone, City, State"), field("One branch", c, "e.g. Centre, Campus, Branch, School"), msg,
      h("div", {}, h("button", { class: "btn", type: "submit" }, "Save names")));
  }

  // ================================================================ account
  route(/^\/account$/, async view => {
    const cur = h("input", { id: "pw-cur", type: "password", autocomplete: "current-password" });
    const nx = h("input", { id: "pw-new", type: "password", autocomplete: "new-password" });
    const msg = h("p", { class: "small" });
    show(view, h("h1", {}, "Account"), h("form", { class: "card", style: "max-width:460px", onsubmit: async e => {
      e.preventDefault();
      try { await POST("/api/me/password", { current: cur.value, next: nx.value }); msg.className = "small"; msg.textContent = "Password changed."; cur.value = nx.value = ""; }
      catch (x) { msg.className = "small err"; msg.textContent = x.message; }
    } }, h("h2", {}, "Change password"), field("Current password", cur), field("New password", nx, "At least 6 characters"), msg, h("div", {}, h("button", { class: "btn", type: "submit" }, "Change password"))),
      state.me.role === "central" ? h("div", { class: "card", style: "max-width:460px" }, h("h2", {}, "Logo and institute name"),
        h("p", { class: "small" }, "Shown at the top of the portal, on the login page, on the app installed on phones and on printed papers."),
        h("div", {}, h("a", { class: "btn ghost", href: "#/settings/paper" }, "Change logo and name"))) : null,
      state.me.role === "central" ? levelNamesCard() : null,
      state.me.role === "central" ? h("div", { class: "card", style: "max-width:460px" }, h("h2", {}, "Backup"),
        h("p", { class: "small" }, `Downloads one file with everything: ${LB.zones}, students, question bank, tests and marks. Keep a copy every week, for example in Google Drive. If anything ever goes wrong, the portal can be restored from it.`),
        h("div", {}, h("a", { class: "btn", href: "/api/backup", download: "" }, "Download backup"))) : null,
      state.me.role === "central" ? bankCopyCard() : null);
  });

  // copying the question bank to another copy of the portal: download the file here, load it there
  function bankCopyCard() {
    const msg = h("div", { class: "small" }), pick = h("input", { type: "file", accept: ".tpbank,.ndjson,.json", id: "bank-file-in" });
    const go = h("div", {});
    const lines = async function* (file) {
      const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
      let rest = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        rest += value; const parts = rest.split("\n"); rest = parts.pop();
        for (const l of parts) if (l.trim()) yield JSON.parse(l);
      }
      if (rest.trim()) yield JSON.parse(rest);
    };
    const nf = x => Number(x || 0).toLocaleString("en-IN");
    const nw = (x, w) => `${nf(x)} ${w}${Number(x) === 1 ? "" : "s"}`;
    async function load(file, meta, again) {
      go.replaceChildren(); pick.disabled = true;
      const map = { passages: {}, generators: {} }, total = { questions: 0, passages: 0, generators: 0, pictures: 0, notes: 0 }, notes = new Set(), want = meta.counts || {};
      let batch = [], size = 0, sawEnd = false;
      const send = async () => {
        if (!batch.length) return;
        const r = await POST("/api/bank-file", { items: batch, file: meta.id, again: !!again });
        Object.assign(map.passages, r.passages); Object.assign(map.generators, r.generators);
        for (const k in total) total[k] += r.added[k] || 0;
        (r.notes || []).forEach(n => notes.add(n));
        batch = []; size = 0;
        msg.className = "small"; msg.textContent = `Loading… ${nf(total.pictures)} of ${nf(want.pictures)} pictures, ${nf(total.questions)} of ${nf(want.questions)} questions. Keep this page open.`;
      };
      try {
        for await (const it of lines(file)) {
          // paragraphs and generators must be in before the questions that point to them
          if (it.t === "question" && batch.some(b => b.t !== "question")) await send();
          if (it.t === "question" && it.row) {
            if (it.row.passage_id != null) it.row.passage_id = map.passages[it.row.passage_id] ?? null;
            if (it.row.tpl_id != null) it.row.tpl_id = map.generators[it.row.tpl_id] ?? null;
          }
          if (it.t === "end") { await send(); sawEnd = true; }
          const len = JSON.stringify(it).length;
          if (size + len > 6e6 || batch.length >= 300) await send();
          batch.push(it); size += len;
        }
        await send();
        msg.className = sawEnd ? "small ok" : "small err";
        msg.replaceChildren(h("b", {}, sawEnd ? "Question bank loaded." : "The file ended early: it may be cut off. What was in it was loaded."),
          ` Added ${nw(total.questions, "question")}, ${nw(total.passages, "paragraph")}, ${nw(total.generators, "generator")}, ${nw(total.pictures, "new picture")} and ${nw(total.notes, "chapter note")}.`,
          ...[...notes].map(n => h("div", {}, n)));
      } catch (x) {
        msg.className = "small err";
        const some = Object.values(total).some(Boolean);
        msg.textContent = some ? `Stopped: ${x.message} ${nw(total.questions, "question")} had been added by then. Check the bank before loading this file again, or questions will be added twice.` : x.message;
      }
      pick.disabled = false; pick.value = "";
    }
    pick.onchange = async () => {
      const file = pick.files[0]; go.replaceChildren(); msg.textContent = "";
      if (!file) return;
      let meta = null;
      try { for await (const it of lines(file.slice(0, 64 * 1024).size < file.size ? new File([file.slice(0, 64 * 1024)], "x") : file)) { meta = it; break; } } catch (e) { /* shown below */ }
      if (!meta || meta.format !== "test-portal-question-bank") { msg.className = "small err"; msg.textContent = "This is not a question bank file from the portal. Download one with the button above, on the portal you copy from."; return; }
      const c = meta.counts || {};
      msg.className = "small";
      msg.textContent = `This file${meta.from ? " from " + meta.from : ""} (made ${String(meta.made_at || "").slice(0, 10)}) has ${nw(c.questions, "question")}, ${nw(c.passages, "paragraph")}, ${nw(c.generators, "generator")} and ${nw(c.pictures, "picture")}. They will be added to this portal's bank; nothing here is removed.`;
      go.replaceChildren(h("button", { class: "btn", type: "button", onclick: () => load(file, meta, false) }, "Load into this portal"));
    };
    return h("div", { class: "card", style: "max-width:460px" }, h("h2", {}, "Copy the question bank"),
      h("p", { class: "small" }, "For another copy of the portal (your own, or another institute's). The file holds only the question bank: questions, paragraphs, generators, pictures and chapter notes. No students, tests or marks."),
      h("div", {}, h("a", { class: "btn ghost", href: "/api/bank-file", download: "" }, "Download question bank file")),
      h("p", { class: "small", style: "margin-top:14px" }, "On the new portal, load the file here:"), pick, msg, go);
  }

  // a page left open keeps the old screens and tools (e.g. the Word reader) until it is reloaded,
  // so when a new version goes live, say so (never reload by itself: someone may be typing or in a test)
  let appVersion = null, lastVersionCheck = 0, updateBar = null;
  async function checkVersion() {
    if (updateBar || Date.now() - lastVersionCheck < 60e3) return; lastVersionCheck = Date.now();
    try {
      const v = (await (await fetch("/api/version", { cache: "no-store" })).json()).version;
      if (!v) return; if (appVersion == null) { appVersion = v; return; }
      if (v !== appVersion && !/^#\/exam\//.test(location.hash)) {
        updateBar = h("div", { class: "update-bar", role: "status" }, h("span", {}, "The portal has been updated."),
          h("button", { class: "btn gold", type: "button", onclick: () => location.reload() }, "Reload"));
        document.body.append(updateBar);
      }
    } catch (e) { /* offline or restarting: try again later */ }
  }
  checkVersion();
  window.addEventListener("hashchange", checkVersion);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });
  setInterval(checkVersion, 5 * 60e3);

  (window.__portalReady || Promise.resolve()).then(render, e => { $("#view").textContent = "Could not start: " + e.message; });
})();
