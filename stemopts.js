// A question whose options are kept apart but whose text also lists them at the end ("(A) 6 (B) 2 (C) 3 (D) 5"):
// returns the text without that list, or the text unchanged when the list isn't clearly the options.
// The same rule is in public/app.js (stemOnly).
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
module.exports = { stemOnly };
