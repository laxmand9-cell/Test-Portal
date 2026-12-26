// A question whose options are kept apart but whose text also lists them at the end ("(A) 6 (B) 2 (C) 3 (D) 5"):
// returns the text without that list, or the text unchanged when the list isn't clearly the options.
// The same rule is in public/app.js (stemOnly).
function stemOnly(x) {
  const t = String(x.text || ""), opts = Array.isArray(x.options) ? x.options : [];
  if (!opts.some(o => String(o || "").trim())) return t;
  if (x.fmt === "html") {
    const at = t.search(/<p>\s*\((A|a|1)\)/); if (at < 0) return t;
    const tail = t.slice(at), re = /<p>\s*\(([A-Da-d1-4])\)\s*([\s\S]*?)<\/p>/g, n = (tail.match(re) || []).length;
    return n >= 2 && n <= 4 && !tail.replace(re, "").trim() ? t.slice(0, at) : t;
  }
  const m = t.match(/\s*\(\s*[Aa1]\s*\)[^]*?\(\s*[Bb2]\s*\)[^]*?\(\s*[Cc3]\s*\)(?:[^]*?\(\s*[Dd4]\s*\))?[^]*$/);
  if (!m) return t;
  const parts = m[0].split(/\(\s*[A-Da-d1-4]\s*\)/).slice(1);
  if (parts.length < 3 || parts.length > 4 || parts.some(p => p.length > 260)) return t;
  const nz = v => String(v || "").replace(/<[^>]+>|[\s$\\{}.,;:]/g, "").toLowerCase();
  const same = parts.filter((p, i) => { const a = nz(p), b = nz(opts[i]); return a && b && (a === b || a.startsWith(b.slice(0, 24)) || b.startsWith(a.slice(0, 24))); }).length;
  return same >= Math.max(2, parts.length - 1) ? t.slice(0, m.index).trimEnd() : t;
}
module.exports = { stemOnly };
