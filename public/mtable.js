/* Match the column: the two lists of a match-the-column question written as plain lines
   ("List-I (P) ... (Q) ... List-II (1) ... (2) ...", on separate lines or on one line) or as a
   maths table ($$\begin{array}...$$) are turned into typed table rows:
     | List-I | List-II |
     | (P) ... | (1) ... |
   which the portal shows as two columns side by side. Used by the server for every plain-text question
   that is saved or uploaded, and for changing questions already in the bank. */
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make(); else root.MTABLE = make();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  // ---- reading the text outside maths: positions inside $...$, $$...$$, \( \), \[ \] are skipped
  function mathMask(s) {
    const m = new Uint8Array(s.length); let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === "\\" && (s[i + 1] === "(" || s[i + 1] === "[")) { const end = s.indexOf(s[i + 1] === "(" ? "\\)" : "\\]", i + 2); const e = end < 0 ? s.length : end + 2; m.fill(1, i, e); i = e; continue; }
      if (c === "\\") { i += 2; continue; }
      if (c === "$") { const dbl = s[i + 1] === "$"; const end = s.indexOf(dbl ? "$$" : "$", i + (dbl ? 2 : 1)); const e = end < 0 ? s.length : end + (dbl ? 2 : 1); m.fill(1, i, e); i = e; continue; }
      i++;
    }
    return m;
  }
  const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii"];
  // the kind of a label, and its place in its own sequence (A B C D, P Q R S T, 1 2 3, I II III, a b c, i ii iii)
  function labelKey(core) {
    if (/^\d$/.test(core)) return { kind: "num", n: +core };
    if (/^(i|ii|iii|iv|v|vi|vii|viii)$/.test(core)) return { kind: "roman", n: ROMAN.indexOf(core) + 1 };
    if (/^(I|II|III|IV|V|VI|VII|VIII)$/.test(core)) return { kind: "ROMAN", n: ROMAN.indexOf(core.toLowerCase()) + 1 };
    if (/^[a-h]$/.test(core)) return { kind: "abc", n: core.charCodeAt(0) - 96 };
    if (/^[A-H]$/.test(core)) return { kind: "ABC", n: core.charCodeAt(0) - 64 };
    if (/^[P-W]$/.test(core)) return { kind: "PQR", n: core.charCodeAt(0) - 79 };
    return null;
  }
  // labels like "(A)", "A.", "A)", "(1)", "1.", "(iii)", "III." at the start of the text or after a space / comma / semicolon
  const LABEL = /(^|[\s,;])(\(\s*([A-Za-z]|\d|[ivx]{1,4}|[IVX]{1,4})\s*\)|(?:([A-Z]|\d|[ivx]{1,4}|[IVX]{1,4})[.)]))(?=\s)/g;
  function labelsIn(s, from, to, mask) {
    const out = []; LABEL.lastIndex = from; let m;
    while ((m = LABEL.exec(s)) && m.index < to) {
      const at = m.index + m[1].length;
      if (mask[at]) continue;
      const core = (m[3] || m[4]).trim();
      const k = labelKey(core);
      if (k) out.push({ at, end: at + m[2].length, token: m[2].trim(), key: k });
    }
    return out;
  }
  // the longest run of labels of one kind in order 1, 2, 3, ... starting at the first label
  function runOf(labels) {
    if (!labels.length || labels[0].key.n !== 1 && !(labels[0].key.kind === "PQR" && labels[0].key.n === 1)) return [];
    const kind = labels[0].key.kind, run = [labels[0]];
    for (const l of labels.slice(1)) { if (l.key.kind === kind && l.key.n === run.length + 1) run.push(l); else if (l.key.kind === kind && l.key.n > run.length + 1) break; }
    return run;
  }
  // a list heading: "List-I", "List - II", "LIST I", "Column I", "Column-II" with an optional "(what it lists)" and ":"
  const HEAD = /(?<=^|[\s.:;])()((?:List|LIST|Column|COLUMN)\s*[-–—]?\s*(I{1,2}|1|2)\b(?:[ \t]*\((?!\s*(?:[A-Za-z]|\d|[ivxIVX]{1,4})\s*\))(?:[^()\n]|\([^()\n]{0,30}\)){1,80}\))?(?:[ \t]*\[[^\]\n]{1,60}\])?)[ \t]*:?/g;
  function headsIn(s, mask) {
    const out = []; HEAD.lastIndex = 0; let m;
    while ((m = HEAD.exec(s))) { const at = m.index + m[1].length; if (mask[at]) continue; out.push({ at, end: m.index + m[0].length, text: m[2].trim(), two: /^(II|2)$/.test(m[3]) }); }
    return out;
  }
  const STOP = /\n\s*(choose|select|the correct|which|codes?\b|options?\b|code\s*:|mark\b|identify|answer)/i;
  const tidyItem = t => t.replace(/\s+/g, " ").replace(/[,;]\s*$/, "").replace(/\s+and\s*$/, "").trim();
  function items(s, run, end) { return run.map((l, k) => `${l.token} ${tidyItem(s.slice(l.end, k + 1 < run.length ? run[k + 1].at : end))}`.trim()); }
  const pipeSafe = t => { const mk = mathMask(t); for (let i = 0; i < t.length; i++) if (t[i] === "|" && !mk[i]) return false; return true; };
  const row = cells => `| ${cells.join(" | ")} |`;
  function tableText(h1, h2, left, right) {
    const n = Math.max(left.length, right.length), rows = [row([h1, h2])];
    for (let i = 0; i < n; i++) rows.push(row([left[i] || "", right[i] || ""]));
    return rows.join("\n");
  }
  // lists written as lines or inline -> table rows; null when the text does not hold two clear lists
  function fromLines(s) {
    const mask = mathMask(s), heads = headsIn(s, mask);
    for (let a = 0; a < heads.length; a++) {
      const h1 = heads[a]; if (h1.two) continue;
      const h2 = heads.slice(a + 1).find(h => h.two); if (!h2) continue;
      // list I: labels right after its heading, up to list II's heading
      const l1 = labelsIn(s, h1.end, h2.at, mask);
      if (!l1.length || s.slice(h1.end, l1[0].at).trim()) continue;
      const r1 = runOf(l1); if (r1.length < 2) continue;
      // list II: labels right after its heading, up to the next instruction line or a blank line after the last item
      const stop = (() => { const m = STOP.exec(s.slice(h2.end)); return m ? h2.end + m.index : s.length; })();
      let l2 = labelsIn(s, h2.end, stop, mask);
      if (!l2.length || s.slice(h2.end, l2[0].at).trim()) continue;
      const r2 = runOf(l2); if (r2.length < 2) continue;
      // list II ends at its last item's line end (or at a blank line), never inside another paragraph
      const lastStart = r2[r2.length - 1].end, nl = s.indexOf("\n", lastStart);
      let end = nl < 0 || nl > stop ? stop : nl;
      const tail = s.slice(end, stop);
      if (tail.trim() && !/^\n\s*\n/.test(tail) && nl >= 0 && nl < stop) {
        // the last item may run over several lines: up to a blank line or the stop
        const bl = s.slice(nl).search(/\n\s*\n/); end = bl < 0 ? stop : Math.min(stop, nl + bl);
      }
      if (s.slice(h1.end, h2.at).slice(r1[r1.length - 1].end - h1.end).includes("\n\n\n")) continue;
      const left = items(s, r1, h2.at), right = items(s, r2, end);
      if (![...left, ...right].every(pipeSafe) || left.some(t => t.length < 3) || right.some(t => t.length < 3)) continue;
      const strip = t => t.replace(/\s*:\s*$/, "");
      const before = s.slice(0, h1.at).replace(/\s+$/, ""), after = s.slice(end).replace(/^\s+/, "");
      return (before ? before + "\n\n" : "") + tableText(strip(h1.text), strip(h2.text), left, right) + (after ? "\n\n" + after : "");
    }
    return null;
  }
  // a maths table ($$\begin{array}...\end{array}$$) whose first row names the lists -> table rows
  function cellText(c) {
    let out = "", math = "", i = 0;
    const flush = () => { const m = math.replace(/\\(quad|qquad|;|,|:|!| )/g, " ").trim(); if (m) out += `$${math.trim()}$`; else if (math) out += " "; math = ""; };
    while (i < c.length) {
      const t = /^\\(text|textbf|textrm|mathrm)\s*\{/.exec(c.slice(i));
      if (t && t[1] !== "mathrm") {
        let d = 1, j = i + t[0].length; for (; j < c.length && d; j++) { if (c[j] === "{") d++; else if (c[j] === "}") d--; }
        flush(); out += c.slice(i + t[0].length, j - 1).replace(/\\ /g, " ").replace(/~/g, " "); i = j; continue;
      }
      math += c[i]; i++;
    }
    flush();
    return out.replace(/\s+/g, " ").trim();
  }
  function splitTop(s, sep) {
    const out = []; let d = 0, cur = "";
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "{") d++; else if (s[i] === "}") d--;
      if (!d && s.startsWith(sep, i) && s[i - 1] !== "\\" ) { out.push(cur); cur = ""; i += sep.length - 1; continue; }
      cur += s[i];
    }
    out.push(cur); return out;
  }
  function fromArray(s) {
    const re = /\${1,2}\s*\\begin\{array\}\{[^}]*\}([\s\S]*?)\\end\{array\}\s*\${1,2}/g; let m, out = s, changed = false;
    while ((m = re.exec(s))) {
      let rows = splitTop(m[1].replace(/\\hline/g, ""), "\\\\").map(r => r.trim()).filter(Boolean).map(r => splitTop(r, "&").map(cellText));
      const lab0 = c => !c || /^\(?([A-H]|[P-T]|\d|[ivx]{1,4}|[IVX]{1,4})[.)]?$/.test(c);
      // four columns "A. | item | I. | item": each label joins its item
      if (rows.length > 2 && rows.every(r => r.length === 4) && rows.slice(1).every(r => lab0(r[0]) && lab0(r[2]))) rows = rows.map(r => [`${r[0]} ${r[1]}`.trim(), `${r[2]} ${r[3]}`.trim()]);
      const lab = c => /^\(?([A-H]|[P-T]|\d|[ivx]{1,4}|[IVX]{1,4})[.)]/.test(c || "");
      if (rows.length < 3 || !(rows[0].some(c => /^(list|column)/i.test(c)) || rows[0].length === 2 && rows.slice(1).every(r => lab(r[0]) && (!r[1] || lab(r[1]))))) continue;
      const n = Math.max(...rows.map(r => r.length));
      if (n < 2 || ![].concat(...rows).every(pipeSafe)) continue;
      const text = rows.map(r => row(r.concat(Array(n - r.length).fill("")))).join("\n");
      out = out.replace(m[0], "\n\n" + text + "\n\n"); changed = true;
    }
    return changed ? out.replace(/\n{3,}/g, "\n\n").trim() : null;
  }
  const hasTable = s => /(^|\n)\s*\|.*\|\s*\n\s*\|.*\|/.test(s);
  // the question text with its lists as a typed table, or null when nothing changes
  // rows already written with a bar between the lists ("List I (Complex ion) | List II (...)" then "(A) ... | (I) ..."): the outer bars are added
  function fromBars(s) {
    const lines = s.split("\n"), barCells = l => { const t = "|" + l.trim() + "|"; const mk = mathMask(t); let n = 0; for (let i = 0; i < t.length; i++) if (t[i] === "|" && !mk[i]) n++; return n - 1; };
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*(list|column)\b/i.test(lines[i]) || barCells(lines[i]) !== 2 || lines[i].trim().startsWith("|")) continue;
      let j = i + 1; while (j < lines.length && barCells(lines[j]) === 2 && !lines[j].trim().startsWith("|")) j++;
      if (j - i < 3) continue;
      const rows = lines.slice(i, j).map(l => `| ${l.trim().replace(/\s*:\s*\|/, " |")} |`);
      const before = lines.slice(0, i).join("\n").replace(/\s+$/, ""), after = lines.slice(j).join("\n").replace(/^\s+/, "");
      return (before ? before + "\n\n" : "") + rows.join("\n") + (after ? "\n\n" + after : "");
    }
    return null;
  }
  function convert(text) {
    const s = String(text || "");
    if (!/list|column/i.test(s) || hasTable(s)) return null;
    return fromArray(s) || fromBars(s) || fromLines(s);
  }
  return { convert, hasTable };
});
