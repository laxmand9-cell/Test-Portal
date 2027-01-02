/*
  Test Portal server
  - Node.js 22+, Express
  - Data: PostgreSQL when DATABASE_URL is set (e.g. free Neon database), otherwise a SQLite file in DATA_DIR
  - Roles: central (everything), zone (one zone), campus (one campus), student (own results)
  Run:  node server.js        (first run creates the central admin from ADMIN_USER / ADMIN_PASSWORD)
*/
"use strict";
const express = require("express");
const compression = require("compression");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { openDatabase, tableColumns } = require("./db");
const BANKTOOLS = require("./bank-tools");
const DUPES = require("./dupes");
const { stemOnly } = require("./stemopts");
const OMR = require("./public/vendor/omr_core.js");
const TPL = require("./public/vendor/tpl_core.js");

const PORT = process.env.PORT || 3000;
let db, q1, qa, run, insert, tx, TEMP_STORAGE = false, DATA_DIR = null;

// ------------------------------------------------------------------ helpers
// Password hashes record their own cost, so older hashes (cost 16384) keep working.
const SCRYPT_N = 4096;
const scrypt = (pw, salt, N) => new Promise((res, rej) =>
  crypto.scrypt(String(pw), salt, 32, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${SCRYPT_N}$${salt.toString("hex")}$${(await scrypt(pw, salt, SCRYPT_N)).toString("hex")}`;
}
async function checkPassword(pw, stored) {
  const p = String(stored).split("$");
  const [N, s, h] = p.length === 4 ? [Number(p[1]), p[2], p[3]] : [16384, p[1], p[2]];
  if (!s || !h || !(N > 0)) return false;
  const calc = await scrypt(pw, Buffer.from(s, "hex"), N);
  return crypto.timingSafeEqual(calc, Buffer.from(h, "hex"));
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => { throw new HttpError(400, msg); };
const forbid = (msg = "You don't have access to this.") => { throw new HttpError(403, msg); };
const str = (v, max = 200) => String(v == null ? "" : v).trim().slice(0, max);

// ------------------------------------------------------------------ app
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(compression());
app.use(["/api/login", "/api/enquiry-form"], express.json({ limit: "50kb" }));
app.use(express.json({ limit: "25mb" }));
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "same-origin");
  res.set("X-Frame-Options", "DENY");   // other sites can't show the portal inside a frame to trick clicks
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  next();
});
// every question picture is kept only in the database (images table, on the disk), so backups include them.
// Names are content hashes, so phones can keep them for a long time.
// recently sent pictures stay in memory (up to about 40 MB), so a class opening the same paper doesn't ask the database again and again
const IMG_CACHE = new Map(), IMG_CACHE_MAX = 40 * 1024 * 1024;
let imgCacheBytes = 0;
function cacheImage(id, type, buf) {
  if (buf.length > 2 * 1024 * 1024) return;
  IMG_CACHE.set(id, { type, buf }); imgCacheBytes += buf.length;
  for (const [k, v] of IMG_CACHE) { if (imgCacheBytes <= IMG_CACHE_MAX) break; IMG_CACHE.delete(k); imgCacheBytes -= v.buf.length; }
}
app.get("/qimg/:f", async (req, res, next) => {
  const m = /^([0-9a-f]{16,40})\.(webp|jpg|png)$/.exec(req.params.f);
  if (!m || !q1) return next();
  try {
    let hit = IMG_CACHE.get(m[1]);
    if (hit) { IMG_CACHE.delete(m[1]); IMG_CACHE.set(m[1], hit); }   // most recently used goes to the end
    else {
      const r = await q1("SELECT type, data FROM images WHERE id=?", m[1]);
      if (!r) return res.status(404).end();
      hit = { type: r.type, buf: Buffer.from(r.data, "base64") };
      cacheImage(m[1], hit.type, hit.buf);
    }
    res.set("Cache-Control", "public, max-age=2592000, immutable").type(hit.type).send(hit.buf);
  } catch (e) { next(e); }
});
const IMG_EXT = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };
async function saveImage(dataUrl) {
  const m = /^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!m) bad("A picture could not be read.");
  if (m[2].length > 4e6) bad("A picture is too large.");
  const id = crypto.createHash("sha1").update(m[2]).digest("hex").slice(0, 24);
  await run("INSERT INTO images (id, type, data) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING", id, m[1], m[2]);
  return `/qimg/${id}.${IMG_EXT[m[1]]}`;
}
// the app installed on phones carries this institute's name (each institute runs its own copy of the portal)
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, "public", "manifest.webmanifest"), "utf8"));
app.get("/manifest.webmanifest", async (req, res) => {
  let name = "";
  try { if (q1) name = ((await q1("SELECT value FROM settings WHERE key='paper.institute'")) || {}).value || ""; } catch (e) { /* default name */ }
  name = String(name).trim();
  const short = name ? name.split(/[,(]/)[0].trim().slice(0, 24) : MANIFEST.short_name;
  res.set("Cache-Control", "no-cache").type("application/manifest+json").send(JSON.stringify({ ...MANIFEST, name: name ? `${name} Test Portal` : MANIFEST.name, short_name: short }));
});
app.use(express.static(path.join(__dirname, "public"), {
  index: "index.html", maxAge: "1h",
  // the app-update file must always be checked fresh, so phones pick up new versions
  setHeaders: (res, file) => { if (/(sw\.js|index\.html|manifest\.webmanifest|[\\/]app\.js|[\\/]exam\.js|style\.css|import\.js|docx\.js|tpl_core\.js|sheet_render\.js|omr_core\.js)$/.test(file)) res.set("Cache-Control", "no-cache"); },
}));

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
async function auth(req, res, next) {
  try {
    const t = cookies(req).sid;
    const s = t && await q1("SELECT s.user_id, s.expires FROM sessions s WHERE s.token=?", t);
    if (!s || Number(s.expires) < Date.now()) return res.status(401).json({ error: "Please log in." });
    const u = await q1("SELECT id, username, role, name, zone_id, campus_id, batch_id, roll, active FROM users WHERE id=?", s.user_id);
    if (!u || !u.active) return res.status(401).json({ error: "Account is not active." });
    req.user = u;
    next();
  } catch (e) { console.error(e); res.status(503).json({ error: "The database is waking up or unreachable. Try again in a moment." }); }
}
const admin = (req, res, next) => (req.user.role === "student" ? res.status(403).json({ error: "Admins only." }) : next());
const central = (req, res, next) => (req.user.role !== "central" ? res.status(403).json({ error: "Central team only." }) : next());
const wrap = fn => async (req, res) => {
  try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); }
  catch (e) {
    // part of a long answer was already sent (a reply sent in pieces): it can only be cut off
    if (res.headersSent) { console.error(e); return res.destroy(); }
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    const m = String(e && e.message);
    if (/UNIQUE constraint failed: users.username/.test(m)) return res.status(400).json({ error: "That username is already taken." });
    if (/UNIQUE constraint failed: users.roll/.test(m)) return res.status(400).json({ error: "That roll number already belongs to another student." });
    if (/UNIQUE constraint failed: tests.code/.test(m)) return res.status(400).json({ error: "A test with that code already exists." });
    if (/UNIQUE constraint/.test(m)) return res.status(400).json({ error: "That name is already used here." });
    if (/FOREIGN KEY/.test(m)) return res.status(400).json({ error: "This is still in use, so it can't be removed." });
    console.error(e);
    res.status(500).json({ error: "Something went wrong on the server." });
  }
};

// scope: which campuses a user may see (null = all)
async function campusScope(u) {
  if (u.role === "central") return null;
  if (u.role === "zone") return (await qa("SELECT id FROM campuses WHERE zone_id=?", u.zone_id)).map(r => r.id);
  if (u.role === "campus") return [u.campus_id];
  return [];
}
const inScope = (scope, campusId) => scope === null || scope.includes(Number(campusId));
function inList(col, ids) { return ids === null ? "1=1" : ids.length ? `${col} IN (${ids.map(Number).join(",")})` : "0=1"; }

// ------------------------------------------------------------------ auth
// simple protection against password guessing: 10 failed tries per username+IP per 15 minutes
const failures = new Map();
app.post("/api/login", wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const fk = `${String(username).toLowerCase()}|${req.ip}`, now = Date.now();
  const f = failures.get(fk);
  if (f && f.n >= 10 && now - f.t < 15 * 60e3) throw new HttpError(429, "Too many wrong tries. Wait 15 minutes and try again.");
  const u = await q1("SELECT * FROM users WHERE lower(username)=lower(?)", str(username, 80));
  if (!u || !u.active || !(await checkPassword(password || "", u.pass))) {
    const cur = f && now - f.t < 15 * 60e3 ? f : { n: 0, t: now };
    failures.set(fk, { n: cur.n + 1, t: cur.t });
    throw new HttpError(401, "Wrong username or password.");
  }
  failures.delete(fk);
  const token = crypto.randomBytes(32).toString("hex");
  const days = 14;
  await run("INSERT INTO sessions (token, user_id, expires) VALUES (?,?,?)", token, u.id, Date.now() + days * 864e5);
  await run("DELETE FROM sessions WHERE expires < ?", Date.now());
  const secure = req.secure || req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.set("Set-Cookie", `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${days * 86400}${secure}`);
  return { ok: true };
}));
app.post("/api/logout", wrap(async (req, res) => {
  const t = cookies(req).sid;
  if (t) await run("DELETE FROM sessions WHERE token=?", t);
  res.set("Set-Cookie", "sid=; Path=/; Max-Age=0");
  return { ok: true };
}));
app.get("/api/me", auth, wrap(async req => {
  const u = req.user;
  const extra = {};
  if (u.zone_id) extra.zone = (await q1("SELECT name FROM zones WHERE id=?", u.zone_id))?.name;
  if (u.campus_id) extra.campus = (await q1("SELECT name FROM campuses WHERE id=?", u.campus_id))?.name;
  if (u.batch_id) extra.batch = await q1("SELECT name, level FROM batches WHERE id=?", u.batch_id);
  return { ...u, ...extra, labels: labelCache };
}));
app.post("/api/me/password", auth, wrap(async req => {
  const { current, next } = req.body || {};
  const u = await q1("SELECT pass FROM users WHERE id=?", req.user.id);
  if (!(await checkPassword(current || "", u.pass))) bad("Current password is wrong.");
  if (String(next || "").length < 6) bad("New password must be at least 6 characters.");
  await run("UPDATE users SET pass=? WHERE id=?", await hashPassword(next), req.user.id);
  return { ok: true };
}));

// ------------------------------------------------------------------ structure
app.get("/api/structure", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user);
  const campuses = await qa(`SELECT c.id, c.name, COALESCE(c.code,'') AS code, c.zone_id, COALESCE(c.online,0) AS online, (SELECT COUNT(*) FROM users u WHERE u.campus_id=c.id AND u.role='student' AND u.active=1) AS students
                       FROM campuses c WHERE ${inList("c.id", scope)} ORDER BY c.name`);
  const zoneIds = [...new Set(campuses.map(c => c.zone_id))];
  const zones = req.user.role === "central" ? await qa("SELECT id, name, COALESCE(online,0) AS online FROM zones ORDER BY name")
    : await qa(`SELECT id, name, COALESCE(online,0) AS online FROM zones WHERE ${inList("id", req.user.role === "zone" ? [req.user.zone_id] : zoneIds)} ORDER BY name`);
  const batches = await qa(`SELECT b.id, b.name, b.level, b.year, b.campus_id, b.type_id, b.section,
                      (SELECT COUNT(*) FROM users u WHERE u.batch_id=b.id AND u.role='student' AND u.active=1) AS students
                      FROM batches b WHERE ${inList("b.campus_id", scope)} ORDER BY b.level, b.name`);
  const types = await qa("SELECT id, code, name, level, next_id FROM batch_types ORDER BY code");
  return { zones, campuses, batches, types };
}));
// a log of changes to zones, campuses and batches: who did what, when
async function audit(req, action, detail) {
  try { await run("INSERT INTO audit (at, user_id, who, action, detail) VALUES (?,?,?,?,?)", Date.now(), req.user.id, req.user.name || req.user.username, action, String(detail).slice(0, 300)); } catch (e) { /* never block the change */ }
}
// pictures kept in the database: how many, how big, and any picture something links to that isn't there
async function pictureTotals() {
  const r = await q1("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(data)),0) AS b FROM images");
  return { pictures: Number(r.n) || 0, bytes: Math.round((Number(r.b) || 0) * 3 / 4) };
}
app.get("/api/pictures/status", auth, central, wrap(async () => {
  const needed = await BANKTOOLS.neededPictures(db);
  const have = new Set((await qa("SELECT id FROM images")).map(r => r.id));
  const missing = [...needed.keys()].filter(id => !have.has(id));
  const last = await q1("SELECT value FROM settings WHERE key='migr.qimg-disk-only-1'");
  return { ...(await pictureTotals()), linked: needed.size, missing: missing.length, missing_sample: missing.slice(0, 10), cleanup: last ? JSON.parse(last.value) : null };
}));
app.get("/api/structure/log", auth, central, wrap(async () => qa("SELECT at, who, action, detail FROM audit ORDER BY id DESC LIMIT 30")));
const NAMED = {
  zone: { table: "zones", label: "zone", name: id => q1("SELECT name FROM zones WHERE id=?", id) },
  campus: { table: "campuses", label: "campus", name: id => q1("SELECT name FROM campuses WHERE id=?", id) },
  batch: { table: "batches", label: "batch", name: id => q1("SELECT b.name || ' (' || c.name || ')' AS name FROM batches b JOIN campuses c ON c.id=b.campus_id WHERE b.id=?", id) },
};
// what still depends on a zone / campus / batch: it can be removed only when this list is empty
async function blockers(kind, id) {
  const n = async (sql, ...a) => (await q1(sql, ...a)).n, out = [], plural = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
  if (kind === "zone") {
    const c = await n("SELECT COUNT(*) AS n FROM campuses WHERE zone_id=?", id); if (c) out.push(`It still has ${plural(c, "campus").replace("campuss", "campuses")}. Remove those campuses first.`);
    const a = await n("SELECT COUNT(*) AS n FROM users WHERE zone_id=? AND role<>'student' AND campus_id IS NULL", id); if (a) out.push(`${plural(a, "admin account")} belong to this zone. Move or remove them on the Admins page first.`);
  } else if (kind === "campus") {
    const b = await n("SELECT COUNT(*) AS n FROM batches WHERE campus_id=?", id); if (b) out.push(`It still has ${plural(b, "batch").replace("batchs", "batches")}. Remove them first.`);
    const s = await n("SELECT COUNT(*) AS n FROM users WHERE campus_id=? AND role='student'", id); if (s) out.push(`${plural(s, "student")} belong to this campus.`);
    const a = await n("SELECT COUNT(*) AS n FROM users WHERE campus_id=? AND role<>'student'", id); if (a) out.push(`${plural(a, "admin account")} belong to this campus. Move or remove them on the Admins page first.`);
  } else {
    const s = await n("SELECT COUNT(*) AS n FROM users WHERE batch_id=? AND role='student'", id); if (s) out.push(`${plural(s, "student")} are in this batch (including inactive ones). Move them to another batch on the Students page first.`);
    const t = await n("SELECT COUNT(*) AS n FROM test_batches WHERE batch_id=?", id); if (t) out.push(`${plural(t, "test")} ${t === 1 ? "is" : "are"} given to this batch. Its results stay safe only while the batch exists.`);
  }
  return out;
}
app.get("/api/structure/:kind/:id/check", auth, central, wrap(async req => {
  const K = NAMED[req.params.kind] || bad("Unknown item."), id = Number(req.params.id), row = (await K.name(id)) || bad("Not found.");
  return { name: row.name, blockers: await blockers(req.params.kind, id) };
}));
// removing needs: nothing depending on it, its exact name typed, and the admin's own password
app.post("/api/structure/:kind/:id/remove", auth, central, wrap(async req => {
  const K = NAMED[req.params.kind] || bad("Unknown item."), id = Number(req.params.id), row = (await K.name(id)) || bad("Not found.");
  const typed = String((req.body || {}).confirm || "").trim().toLowerCase(), want = (req.params.kind === "batch" ? row.name.replace(/ \(.*\)$/, "") : row.name).trim().toLowerCase();
  if (typed !== want) bad(`Type the name exactly as shown to confirm.`);
  const me = await q1("SELECT pass FROM users WHERE id=?", req.user.id);
  if (!(await checkPassword(String((req.body || {}).password || ""), me.pass))) bad("Your password is not correct.");
  const why = await blockers(req.params.kind, id); if (why.length) bad(why[0]);
  await run(`DELETE FROM ${K.table} WHERE id=?`, id);
  await audit(req, `Removed ${K.label}`, row.name);
  return { ok: true };
}));
// ---- online batches: they sit straight under the central team, with no region or centre of their own.
// Behind the scenes they live in one built-in region + centre marked online, so tests, results, DPPs and the planner
// treat them like any other batch. Only central admins can see or run them (no region or centre admin can be given them).
const isOnlineZone = async id => !!(await q1("SELECT id FROM zones WHERE id=? AND online=1", id));
const isOnlineCampus = async id => !!(await q1("SELECT id FROM campuses WHERE id=? AND online=1", id));
const ONLINE_ONLY_CENTRAL = "Online batches are run by the central team only, so they have no region or centre admin.";
async function onlineCampus(create) {
  const have = await q1("SELECT id, name, COALESCE(code,'') AS code, zone_id FROM campuses WHERE online=1 ORDER BY id LIMIT 1");
  if (have || !create) return have || null;
  return tx(async () => {
    let z = await q1("SELECT id FROM zones WHERE online=1 ORDER BY id LIMIT 1");
    if (!z) {
      let name = "Online"; for (let i = 2; await q1("SELECT id FROM zones WHERE lower(name)=lower(?)", name); i++) name = `Online ${i}`;
      z = { id: await insert("INSERT INTO zones (name, online) VALUES (?,1)", name) };
    }
    // batch codes of online batches start with this: ON + JB + 1 = ONJB1 (the central team can change it)
    let code = null;
    for (const c of ["ON", "ONL", "OL", "OB", "ONLN", "OX"]) { if (!(await q1("SELECT id FROM campuses WHERE UPPER(COALESCE(code,''))=?", c))) { code = c; break; } }
    for (let i = 1; !code; i++) if (!(await q1("SELECT id FROM campuses WHERE UPPER(COALESCE(code,''))=?", `ON${i}`))) code = `ON${i}`;
    const id = await insert("INSERT INTO campuses (zone_id, name, code, online) VALUES (?,?,?,1)", z.id, "Online", code);
    return { id, name: "Online", code, zone_id: z.id };
  });
}
app.post("/api/online", auth, central, wrap(async req => {
  const had = await onlineCampus(false), c = await onlineCampus(true);
  if (!had) await audit(req, "Turned on online batches", `batch codes start with ${c.code}`);
  return c;
}));
app.post("/api/zones", auth, central, wrap(async req => { const name = str(req.body.name, 80) || bad(`${LBS().Zone} name is needed.`);
  const id = await insert("INSERT INTO zones (name) VALUES (?)", name); await audit(req, "Added zone", name); return { id }; }));
app.patch("/api/zones/:id", auth, central, wrap(async req => { if (await isOnlineZone(req.params.id)) bad("The online section can't be renamed."); const old = await q1("SELECT name FROM zones WHERE id=?", req.params.id), name = str(req.body.name, 80) || bad("Name is needed.");
  await run("UPDATE zones SET name=? WHERE id=?", name, req.params.id); await audit(req, "Renamed zone", `${old ? old.name : "?"} → ${name}`); return { ok: true }; }));
app.delete("/api/zones/:id", auth, central, wrap(async () => bad(`Use Remove on the ${LBS().Zones} & batches page.`)));
// short codes: capital letters and digits, used to build batch codes such as MB + JB + 1 = MBJB1
const shortCode = (v, what) => { const c = String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (c.length < 1 || c.length > 6) bad(`${what} must be 1 to 6 letters or digits.`); return c; };
async function campusCodeFree(code, exceptId) {
  const hit = await q1("SELECT name FROM campuses WHERE UPPER(COALESCE(code,''))=? AND id<>?", code, exceptId || 0);
  if (hit) bad(`${LBS().Campus} code ${code} is already used by ${hit.name}.`);
}
// batches made from a batch type follow the campus code: MB + JB + 1
const batchCode = (campus, type, n) => `${campus.code}${type.code}${n}`;
app.post("/api/campuses", auth, central, wrap(async req => {
  const z = (await q1("SELECT id, name, COALESCE(online,0) AS online FROM zones WHERE id=?", req.body.zone_id)) || bad(`Choose a ${LBS().zone}.`);
  if (z.online) bad(`Online batches need no ${LBS().campus}. Add them under Online batches.`);
  const name = str(req.body.name, 80) || bad(`${LBS().Campus} name is needed.`);
  const code = shortCode(req.body.code, "Campus code"); await campusCodeFree(code);
  const id = await insert("INSERT INTO campuses (zone_id, name, code) VALUES (?,?,?)", z.id, name, code); await audit(req, "Added campus", `${name} [${code}] (${z.name})`); return { id };
}));
app.patch("/api/campuses/:id", auth, central, wrap(async req => {
  const old = (await q1("SELECT id, name, COALESCE(code,'') AS code, COALESCE(online,0) AS online FROM campuses WHERE id=?", req.params.id)) || bad("Not found.");
  const name = old.online ? old.name : str(req.body.name, 80) || bad("Name is needed.");
  const code = req.body.code === undefined ? old.code : shortCode(req.body.code, "Campus code");
  if (code !== old.code) await campusCodeFree(code, old.id);
  return tx(async () => {
    await run("UPDATE campuses SET name=?, code=? WHERE id=?", name, code, old.id);
    let renamed = 0;
    if (code !== old.code) {
      for (const b of await qa("SELECT b.id, b.section, t.code FROM batches b JOIN batch_types t ON t.id=b.type_id WHERE b.campus_id=? AND b.section IS NOT NULL", old.id)) {
        await run("UPDATE batches SET name=? WHERE id=?", batchCode({ code }, b, b.section), b.id); renamed++;
      }
    }
    if (old.name !== name) await audit(req, "Renamed campus", `${old.name} → ${name}`);
    if (old.code !== code) await audit(req, "Changed campus code", `${old.name}: ${old.code || "none"} → ${code}` + (renamed ? ` (${renamed} batch codes updated)` : ""));
    return { ok: true, renamed };
  });
}));
// batch types: the institute-wide groups (JB = 11th, JP = 12th, ...) that campuses make batches from
app.post("/api/batch-types", auth, central, wrap(async req => {
  const code = shortCode(req.body.code, "Batch type code"), level = LEVELS.includes(req.body.level) ? req.body.level : bad("Choose 11, 12 or Dropper.");
  if (await q1("SELECT id FROM batch_types WHERE code=?", code)) bad(`Batch type ${code} already exists.`);
  const id = await insert("INSERT INTO batch_types (code, name, level) VALUES (?,?,?)", code, str(req.body.name, 60), level);
  await audit(req, "Added batch type", `${code} (${level === "Dropper" ? "Dropper" : level + "th"})`); return { id };
}));
app.patch("/api/batch-types/:id", auth, central, wrap(async req => {
  const t = (await q1("SELECT * FROM batch_types WHERE id=?", req.params.id)) || bad("Not found.");
  const level = LEVELS.includes(req.body.level) ? req.body.level : bad("Choose 11, 12 or Dropper.");
  let next = req.body.next_id ? Number(req.body.next_id) : null;
  if (next) {
    if (next === t.id || !(await q1("SELECT id FROM batch_types WHERE id=?", next))) bad("Choose a different batch type for next year.");
    // no loops: JB -> JP -> JB would never end
    for (let k = next, hops = 0; k; hops++) { if (k === t.id || hops > 20) bad("That makes a loop. Next year's type can't lead back here."); k = ((await q1("SELECT next_id FROM batch_types WHERE id=?", k)) || {}).next_id; }
  }
  await run("UPDATE batch_types SET name=?, level=?, next_id=? WHERE id=?", str(req.body.name, 60), level, next, t.id);
  await audit(req, "Changed batch type", `${t.code}: ${str(req.body.name, 60) || "-"} (${level})`); return { ok: true };
}));
app.delete("/api/batch-types/:id", auth, central, wrap(async req => {
  const t = (await q1("SELECT * FROM batch_types WHERE id=?", req.params.id)) || bad("Not found.");
  const n = (await q1("SELECT COUNT(*) AS n FROM batches WHERE type_id=?", t.id)).n;
  if (n) bad(`${n} batch${n === 1 ? "" : "es"} use ${t.code}. Remove those batches first.`);
  await run("UPDATE batch_types SET next_id=NULL WHERE next_id=?", t.id);
  await run("DELETE FROM batch_types WHERE id=?", t.id); await audit(req, "Removed batch type", t.code); return { ok: true };
}));
// ---- new academic year: JB batches become JP batches (MBJB1 -> MBJP1) in one go.
// Batches whose type has no "next year" (e.g. JP) are kept as passed-out batches first (MBJP1 -> MBJP1-2026),
// so their codes are free and every mark and account stays as it is.
async function yearPlan(tag) {
  const types = new Map((await qa("SELECT * FROM batch_types")).map(t => [t.id, t]));
  const rows = await qa("SELECT b.id, b.name, b.campus_id, b.type_id, b.section, COALESCE(c.code,'') AS ccode, c.name AS campus FROM batches b JOIN campuses c ON c.id=b.campus_id WHERE b.type_id IS NOT NULL AND b.section IS NOT NULL");
  const out = [], promote = [], problems = [];
  for (const b of rows) {
    const t = types.get(b.type_id); if (!t) continue;
    if (!t.next_id) out.push({ id: b.id, from: b.name, to: `${b.name}-${tag}`, campus: b.campus });
    else { const n = types.get(t.next_id); promote.push({ id: b.id, from: b.name, to: batchCode({ code: b.ccode }, n, b.section), campus: b.campus, campus_id: b.campus_id, type: n, section: b.section }); }
  }
  // a promoted code must be free once the passing-out batches are renamed (and not taken by another promotion)
  const leaving = new Set(out.map(o => o.id)), moving = new Set(promote.map(p => p.id)), taken = new Set();
  const all = await qa("SELECT id, campus_id, name FROM batches");
  for (const p of promote) {
    const k = `${p.campus_id}|${p.to}`;
    const clash = all.find(b => b.campus_id === p.campus_id && b.name === p.to && !leaving.has(b.id) && !moving.has(b.id));
    if (clash || taken.has(k)) { problems.push(`${p.from} (${p.campus}) can't become ${p.to}: that code is already used by another batch.`); p.skip = true; }
    taken.add(k);
  }
  const outNames = new Set(all.filter(b => !leaving.has(b.id)).map(b => `${b.campus_id}|${b.name}`));
  for (const o of out) { const b = all.find(x => x.id === o.id); if (outNames.has(`${b.campus_id}|${o.to}`)) { problems.push(`${o.from} (${o.campus}) can't be renamed to ${o.to}: that name exists.`); o.skip = true; } }
  return { out, promote, problems, tag };
}
const yearTag = () => String(new Date().getFullYear());
app.get("/api/year-end", auth, central, wrap(async () => {
  const p = await yearPlan(yearTag());
  return { tag: p.tag, problems: p.problems, out: p.out.map(({ from, to, campus, skip }) => ({ from, to, campus, skip: !!skip })), promote: p.promote.map(({ from, to, campus, skip }) => ({ from, to, campus, skip: !!skip })) };
}));
app.post("/api/year-end", auth, central, wrap(async req => {
  const me = await q1("SELECT pass FROM users WHERE id=?", req.user.id);
  if (!(await checkPassword(String((req.body || {}).password || ""), me.pass))) bad("Your password is not correct.");
  const p = await yearPlan(yearTag());
  if (!p.out.length && !p.promote.length) bad("There are no batches to move.");
  return tx(async () => {
    let moved = 0, kept = 0;
    for (const o of p.out) if (!o.skip) { await run("UPDATE batches SET name=?, type_id=NULL, section=NULL, year=? WHERE id=?", o.to, `Passed out ${p.tag}`, o.id); kept++; }
    // two steps, so chains such as A -> B -> C never collide on a name half-way
    for (const m of p.promote) if (!m.skip) await run("UPDATE batches SET name=? WHERE id=?", `~moving-${m.id}`, m.id);
    for (const m of p.promote) if (!m.skip) { await run("UPDATE batches SET name=?, type_id=?, level=? WHERE id=?", m.to, m.type.id, m.type.level, m.id); moved++; }
    await audit(req, "New academic year", `${moved} batches moved up, ${kept} kept as passed out` + (p.problems.length ? `, ${p.problems.length} skipped` : ""));
    return { moved, kept, skipped: p.problems.length };
  });
}));
// make several batches of one type in a campus at once: JB 1, 2, 3 -> MBJB1, MBJB2, MBJB3
app.post("/api/batches/many", auth, central, wrap(async req => {
  const c = (await q1("SELECT id, name, COALESCE(code,'') AS code FROM campuses WHERE id=?", req.body.campus_id)) || bad(`Choose a ${LBS().campus}.`);
  if (!c.code) bad(`Give this ${LBS().campus} a code first (Edit ${LBS().campus}).`);
  const t = (await q1("SELECT * FROM batch_types WHERE id=?", req.body.type_id)) || bad("Choose a batch type.");
  const nums = [...new Set((Array.isArray(req.body.sections) ? req.body.sections : []).map(Number))].filter(n => Number.isInteger(n) && n >= 1 && n <= 99).sort((a, b) => a - b);
  if (!nums.length) bad("Tick at least one batch number.");
  return tx(async () => {
    const made = [], skipped = [];
    for (const n of nums) {
      const name = batchCode(c, t, n);
      if (await q1("SELECT id FROM batches WHERE campus_id=? AND (name=? OR (type_id=? AND section=?))", c.id, name, t.id, n)) { skipped.push(name); continue; }
      await insert("INSERT INTO batches (campus_id, name, level, year, type_id, section) VALUES (?,?,?,?,?,?)", c.id, name, t.level, str(req.body.year, 20), t.id, n);
      made.push(name);
    }
    if (made.length) await audit(req, "Added batches", `${made.join(", ")} (${c.name})`);
    return { made, skipped };
  });
}));
app.delete("/api/campuses/:id", auth, central, wrap(async () => bad(`Use Remove on the ${LBS().Zones} & batches page.`)));
const LEVELS = ["11", "12", "Dropper"];
app.post("/api/batches", auth, central, wrap(async req => {
  if (!(await q1("SELECT id FROM campuses WHERE id=?", req.body.campus_id))) bad(`Choose a ${LBS().campus}.`);
  const level = LEVELS.includes(req.body.level) ? req.body.level : bad("Choose 11, 12 or Dropper.");
  const name = str(req.body.name, 60) || bad("Batch name is needed."), c = await q1("SELECT name FROM campuses WHERE id=?", req.body.campus_id);
  const id = await insert("INSERT INTO batches (campus_id, name, level, year) VALUES (?,?,?,?)", req.body.campus_id, name, level, str(req.body.year, 20));
  await audit(req, "Added batch", `${name} (${c.name})`); return { id };
}));
app.patch("/api/batches/:id", auth, central, wrap(async req => {
  const level = LEVELS.includes(req.body.level) ? req.body.level : bad("Choose 11, 12 or Dropper.");
  const old = await q1("SELECT name, level FROM batches WHERE id=?", req.params.id), name = str(req.body.name, 60) || bad("Name is needed.");
  await run("UPDATE batches SET name=?, level=?, year=? WHERE id=?", name, level, str(req.body.year, 20), req.params.id);
  if (old && (old.name !== name || old.level !== level)) await audit(req, "Changed batch", `${old.name} → ${name} (${level === "Dropper" ? "Dropper" : level + "th"})`);
  return { ok: true };
}));
app.delete("/api/batches/:id", auth, central, wrap(async () => bad(`Use Remove on the ${LBS().Zones} & batches page.`)));

// ------------------------------------------------------------------ people
async function placeFor(batchId, campusId, zoneId) {
  if (batchId) {
    const b = (await q1("SELECT b.id, b.campus_id, c.zone_id FROM batches b JOIN campuses c ON c.id=b.campus_id WHERE b.id=?", batchId)) || bad("Unknown batch.");
    return { batch_id: b.id, campus_id: b.campus_id, zone_id: b.zone_id };
  }
  if (campusId) {
    const c = (await q1("SELECT id, zone_id FROM campuses WHERE id=?", campusId)) || bad(`Unknown ${LBS().campus}.`);
    return { batch_id: null, campus_id: c.id, zone_id: c.zone_id };
  }
  if (zoneId) { (await q1("SELECT id FROM zones WHERE id=?", zoneId)) || bad(`Unknown ${LBS().zone}.`); return { batch_id: null, campus_id: null, zone_id: Number(zoneId) }; }
  return { batch_id: null, campus_id: null, zone_id: null };
}
const cleanRoll = r => { const s = str(r, 20).replace(/\s/g, ""); if (s && !/^\d{1,8}$/.test(s)) bad(`Roll number "${s}" must be digits only (up to 8).`); return s || null; };
const cleanUser = u => { const s = str(u, 40); if (!/^[A-Za-z0-9._@-]{3,40}$/.test(s)) bad(`Username "${s}" must be 3-40 letters, digits, dot, dash or underscore.`); return s; };

app.get("/api/students", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user);
  const where = [inList("u.campus_id", scope), "u.role='student'"];
  const args = [];
  if (req.query.batch) { where.push("u.batch_id=?"); args.push(Number(req.query.batch)); }
  if (req.query.campus) { where.push("u.campus_id=?"); args.push(Number(req.query.campus)); }
  if (req.query.zone) { where.push("u.zone_id=?"); args.push(Number(req.query.zone)); }
  if (req.query.q) { where.push("(u.name LIKE ? OR u.roll LIKE ? OR u.username LIKE ?)"); const like = `%${str(req.query.q, 40)}%`; args.push(like, like, like); }
  const cols = "SELECT u.id, u.username, u.name, u.roll, u.active, u.batch_id, u.campus_id, u.zone_id FROM users u";
  // with ?limit= the list comes one page at a time (the Students page); without it, the old full list for other callers
  if (req.query.limit === undefined) return qa(`${cols} WHERE ${where.join(" AND ")} ORDER BY u.roll, u.name LIMIT 5000`, ...args);
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500), offset = Math.max(Number(req.query.offset) || 0, 0);
  const total = Number((await q1(`SELECT COUNT(*) AS n FROM users u WHERE ${where.join(" AND ")}`, ...args)).n);
  const rows = await qa(`${cols} WHERE ${where.join(" AND ")} ORDER BY u.roll, u.name, u.id LIMIT ${limit} OFFSET ${offset}`, ...args);
  return { rows, total, offset, limit };
}));
app.post("/api/students", auth, central, wrap(async req => {
  const b = req.body || {};
  const place = await placeFor(b.batch_id || bad("Choose a batch."));
  const roll = cleanRoll(b.roll) || bad("Roll number is needed.");
  const username = b.username ? cleanUser(b.username) : roll;
  if (String(b.password || "").length < 6) bad("Password must be at least 6 characters.");
  return { id: await insert(`INSERT INTO users (username, pass, role, name, zone_id, campus_id, batch_id, roll) VALUES (?,?,?,?,?,?,?,?)`,
    username, await hashPassword(b.password), "student", str(b.name, 80), place.zone_id, place.campus_id, place.batch_id, roll) };
}));
// bulk import: rows of {roll, name, username?, password?, batch_id}. All rows are checked first; nothing is saved if any row is wrong.
app.post("/api/students/bulk", auth, central, wrap(async req => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows : bad("No rows.");
  if (rows.length > 10000) bad("At most 10,000 students at a time.");
  const existing = await qa("SELECT roll, lower(username) AS un FROM users");
  const takenRoll = new Set(existing.map(r => r.roll).filter(Boolean)), takenUser = new Set(existing.map(r => r.un));
  const places = new Map((await qa("SELECT b.id, b.campus_id, c.zone_id FROM batches b JOIN campuses c ON c.id=b.campus_id")).map(b => [b.id, b]));
  const errors = [], created = [];
  const seenRoll = new Set(), seenUser = new Set();
  rows.forEach((r, i) => {
    try {
      const roll = cleanRoll(r.roll) || bad("roll number missing");
      const username = r.username ? cleanUser(r.username) : roll;
      if (seenRoll.has(roll)) bad("roll number repeated in the file");
      if (seenUser.has(username.toLowerCase())) bad("username repeated in the file");
      seenRoll.add(roll); seenUser.add(username.toLowerCase());
      if (takenRoll.has(roll)) bad("roll number already exists");
      if (takenUser.has(username.toLowerCase())) bad("username already exists");
      const p = places.get(Number(r.batch_id)) || bad("batch not found");
      const pw = r.password ? String(r.password) : null;
      if (pw && pw.length < 6) bad("password shorter than 6 characters");
      created.push({ roll, username, name: str(r.name, 80), place: p, password: pw });
    } catch (e) { errors.push({ row: r.row || i + 2, error: e.message }); }
  });
  if (errors.length) return { ok: false, errors };
  const out = [], values = [];
  for (let i = 0; i < created.length; i += 16) {
    const chunk = created.slice(i, i + 16);
    const hashes = await Promise.all(chunk.map(c => {
      c.password = c.password || crypto.randomBytes(6).toString("base64").replace(/[^A-Za-z0-9]/g, "x").slice(0, 8);
      return hashPassword(c.password);
    }));
    chunk.forEach((c, k) => {
      values.push([c.username, hashes[k], "student", c.name, c.place.zone_id, c.place.campus_id, c.place.id, c.roll]);
      out.push({ roll: c.roll, name: c.name, username: c.username, password: c.password });
    });
  }
  await tx(async () => {
    for (let i = 0; i < values.length; i += 200) {
      const chunk = values.slice(i, i + 200);
      await run(`INSERT INTO users (username, pass, role, name, zone_id, campus_id, batch_id, roll) VALUES ${chunk.map(() => "(?,?,?,?,?,?,?,?)").join(",")}`, ...chunk.flat());
    }
  });
  return { ok: true, created: out };
}));
app.patch("/api/users/:id", auth, central, wrap(async req => {
  const u = (await q1("SELECT * FROM users WHERE id=?", req.params.id)) || bad("Unknown user.");
  const b = req.body || {};
  if (b.name !== undefined) await run("UPDATE users SET name=? WHERE id=?", str(b.name, 80), u.id);
  if (b.active !== undefined) {
    if (u.id === req.user.id) bad("You can't deactivate your own account.");
    await run("UPDATE users SET active=? WHERE id=?", b.active ? 1 : 0, u.id);
    if (!b.active) await run("DELETE FROM sessions WHERE user_id=?", u.id);
  }
  if (b.username !== undefined) await run("UPDATE users SET username=? WHERE id=?", cleanUser(b.username), u.id);
  if (u.role === "student") {
    if (b.roll !== undefined) await run("UPDATE users SET roll=? WHERE id=?", cleanRoll(b.roll) || bad("Roll number is needed."), u.id);
    if (b.batch_id !== undefined) { const p = await placeFor(b.batch_id); await run("UPDATE users SET batch_id=?, campus_id=?, zone_id=? WHERE id=?", p.batch_id, p.campus_id, p.zone_id, u.id); }
  }
  if (b.password !== undefined) {
    if (String(b.password).length < 6) bad("Password must be at least 6 characters.");
    await run("UPDATE users SET pass=? WHERE id=?", await hashPassword(b.password), u.id);
    await run("DELETE FROM sessions WHERE user_id=?", u.id);
  }
  return { ok: true };
}));
app.get("/api/admins", auth, central, wrap(() =>
  qa(`SELECT u.id, u.username, u.name, u.role, u.active, u.zone_id, u.campus_id FROM users u WHERE u.role IN ('central','zone','campus') ORDER BY u.role, u.name`)));
app.post("/api/admins", auth, central, wrap(async req => {
  const b = req.body || {};
  const role = ["central", "zone", "campus"].includes(b.role) ? b.role : bad("Choose a level.");
  if (String(b.password || "").length < 6) bad("Password must be at least 6 characters.");
  const place = role === "zone" ? await placeFor(null, null, b.zone_id || bad(`Choose a ${LBS().zone}.`)) : role === "campus" ? await placeFor(null, b.campus_id || bad(`Choose a ${LBS().campus}.`)) : await placeFor();
  if ((role === "zone" && await isOnlineZone(place.zone_id)) || (role === "campus" && await isOnlineCampus(place.campus_id))) bad(ONLINE_ONLY_CENTRAL);
  return { id: await insert("INSERT INTO users (username, pass, role, name, zone_id, campus_id) VALUES (?,?,?,?,?,?)",
    cleanUser(b.username), await hashPassword(b.password), role, str(b.name, 80), place.zone_id, place.campus_id) };
}));

// ------------------------------------------------------------------ question bank
const QTYPES = ["single", "multi", "integer", "decimal"];
// five levels L1 to L5 (1-3 JEE Main, 4-5 JEE Advanced); older names (Easy, Medium, Difficult...) are read as levels too
const SYL = require("./syllabus");
const QLEVELS = SYL.LEVELS;
const levelOf = SYL.levelOf;
const yes = v => v === true || v === 1 || /^(1|y|yes|true|neet)$/i.test(String(v == null ? "" : v).trim());
// Botany, Zoology and Biology questions live in the NEET bank; Physics and Chemistry questions can carry a NEET tag instead
const isBio = s => /^(botany|zoology|biology)$/i.test(String(s || "").trim());
// match the column: List-I / List-II written as lines (or as a maths table) are kept as typed table rows, every time a question is saved
const MTABLE = require("./public/mtable.js");
const asTable = (text, fmt) => (fmt === "html" ? text : MTABLE.convert(text) || text);
// broken maths in what is uploaded or saved (like 27\,^\circ C shown as red code): the same safe fixes as the Maths check
const MFIX = require("./mathcheck");
const fixMaths = (text, fmt) => { const f = text ? MFIX.fix(text, fmt) : null; return f == null ? text : f; };
function cleanQuestion(b) {
  const qtype = QTYPES.includes(b.qtype) ? b.qtype : bad("Choose a question type.");
  const fm = b.fmt === "html" ? "html" : "";
  let options = Array.isArray(b.options) ? b.options.map(o => fixMaths(str(o, 4000), fm)) : [];
  let answer = str(b.answer, 40).toUpperCase().replace(/[\s,]/g, "");
  if (qtype === "single" && !/^[A-D]$/.test(answer)) bad("Answer must be one of A, B, C, D.");
  if (qtype === "multi") { if (!/^[A-D]{1,4}$/.test(answer)) bad("Answer must be letters like AC."); answer = [...new Set(answer)].sort().join(""); }
  if ((qtype === "integer" || qtype === "decimal") && !/^-?\d+(\.\d+)?(:-?\d+(\.\d+)?)?$/.test(answer)) bad("Answer must be a number like 12 or a range like 4.5:4.6.");
  if (qtype === "single" || qtype === "multi") options = options.slice(0, 4); else options = [];
  const image = str(b.image, 3_000_000);
  if (image && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(image) && !/^\/qimg\/[0-9a-f]+\.(webp|jpg|png)$/.test(image)) bad("Image must be PNG, JPG or WEBP.");
  if (!str(b.text, 60000) && !image) bad("Add the question text or an image.");
  const subject = str(b.subject, 40) || bad("Subject is needed.");
  const psg = passageOf(b);
  const qstyle = psg && psg.text != null && (psg.text || psg.image) ? "paragraph" : ["paragraph", "matrix"].includes(b.qstyle) ? b.qstyle : "";
  const bank = bankFor(b.bank, subject);
  // a NEET tag: ticked, chosen as the NEET bank, or the exam says NEET; Biology is NEET anyway
  const neet = isBio(subject) || yes(b.neet) || b.bank === "neet" || /neet/i.test(String(b.exam || "")) ? 1 : 0;
  return {
    subject, chapter: str(b.chapter, 120), topic: str(b.topic, 120), qtype,
    difficulty: SYL.fixLevel(b.difficulty, qtype, qstyle), exam: str(b.exam, 40),
    text: fixMaths(asTable(str(b.text, 60000), fm), fm), image, options: JSON.stringify(options), answer, solution: fixMaths(str(b.solution, 60000), fm),
    fmt: b.fmt === "html" ? "html" : "", source: str(b.source, 120), bank, qstyle, neet, ...paperOf(b), passage_id: null, _psg: psg,
  };
}
// a paragraph question's passage, as sent: passage_text (and passage_image, passage_fmt), and passage_id when it is an
// existing passage being edited. Not sent at all (an older form) = keep the question's passage as it is.
function passageOf(b) {
  if (!("passage_text" in b) && !("passage_image" in b) && !("passage_id" in b)) return null;
  const text = fixMaths(str(b.passage_text, 60000), b.passage_fmt === "html" ? "html" : ""), image = str(b.passage_image, 3_000_000);
  if (image && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(image) && !/^\/qimg\/[0-9a-f]+\.(webp|jpg|png)$/.test(image)) bad("The paragraph's picture must be PNG, JPG or WEBP.");
  const id = Number(b.passage_id);
  return { id: Number.isInteger(id) && id > 0 ? id : null, text, image, fmt: b.passage_fmt === "html" ? "html" : "" };
}
// saves a question's passage and sets q.passage_id: an existing passage (by its id) is changed for every question that
// shares it; a new one is matched to a passage with the same text and picture, so the questions of one paragraph share it
async function placePassage(q, keepId) {
  const p = q._psg; delete q._psg;
  if (!p) { q.passage_id = keepId || null; return q; }
  if (!p.text && !p.image) { q.passage_id = null; return q; }
  if (/^data:image\//.test(p.image)) p.image = await saveImage(p.image);
  if (p.id && await q1("SELECT id FROM passages WHERE id=?", p.id)) {
    await run("UPDATE passages SET text=?, image=?, fmt=? WHERE id=?", p.text, p.image, p.fmt, p.id);
    q.passage_id = p.id; return q;
  }
  const same = await q1("SELECT id FROM passages WHERE text=? AND image=? AND fmt=? ORDER BY id LIMIT 1", p.text, p.image, p.fmt);
  q.passage_id = same ? same.id : await insert("INSERT INTO passages (text, image, fmt) VALUES (?,?,?)", p.text, p.image, p.fmt);
  return q;
}
// passages for a list of question rows: each row with passage_id gets passage {id, text, image, fmt, n} (n = questions sharing it)
async function withPassages(rows, cut) {
  const ids = [...new Set(rows.map(r => Number(r.passage_id)).filter(Boolean))];
  if (!ids.length) return rows;
  const ps = new Map((await qa(`SELECT p.id, ${cut ? `substr(p.text,1,${cut}) AS text` : "p.text"}, p.image, p.fmt, (SELECT COUNT(*) FROM questions q WHERE q.passage_id=p.id AND COALESCE(q.hidden,0)<>2) AS n FROM passages p WHERE ${inList("p.id", ids)}`)).map(p => [Number(p.id), p]));
  for (const r of rows) { const p = ps.get(Number(r.passage_id)); if (p) r.passage = { id: Number(p.id), text: p.text, image: p.image, fmt: p.fmt, n: Number(p.n) }; }
  return rows;
}
// for papers, online tests and reports: the passage is put in front of the question itself, so every screen shows it.
// sameAs: on a printed paper, the next question of the same paragraph only points back to it
const escHtml = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// plain text as HTML (the same rules as the screen's plainNode): "| a | b |" rows become a table, "![](/qimg/...)" a picture
const PIC_LINK = /!\[[^\]\n]*\]\((\/qimg\/[0-9a-f]+\.(?:webp|jpg|png))\)/g;
function rowCells(line) {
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
const picHtml = t => escHtml(t).replace(PIC_LINK, (m, src) => `<img class="in-img" src="${src}" alt="Figure">`);
function preHtml(text) {
  if (!text) return "";
  const s = String(text);
  if (!s.includes("|") && !s.includes("](/qimg/")) return `<div class="pre">${escHtml(s)}</div>`;
  const lines = s.split("\n"), out = []; let buf = [];
  const isRule = r => r.every(c => /^:?-{2,}:?$/.test(c));
  const flush = () => { if (buf.length) out.push(`<div class="pre">${picHtml(buf.join("\n"))}</div>`); buf = []; };
  for (let i = 0; i < lines.length;) {
    const run = [];
    for (let j = i; j < lines.length; j++) { const c = rowCells(lines[j]); if (!c) break; run.push(c); }
    if (run.length >= 2) {
      let head = null, rows = run;
      if (rows.length > 2 && isRule(rows[1])) { head = rows[0]; rows = rows.slice(2); }
      else if (rows[0].filter(Boolean).every(c => /^(list|column|col\.?)\s*[-–—]?\s*\(?(i{1,2}|1|2|a|b)\)?\b/i.test(c.replace(/\*\*/g, "")))) { head = rows[0]; rows = rows.slice(1); }
      rows = rows.filter(r => !isRule(r));
      const n = Math.max(head ? head.length : 0, ...rows.map(r => r.length));
      const cell = (tag, c) => `<${tag}>${picHtml(String(c || "").replace(/^\*\*(.*)\*\*$/, "$1"))}</${tag}>`;
      const row = (tag, r) => `<tr>${Array.from({ length: n }, (_, k) => cell(tag, r[k])).join("")}</tr>`;
      if (buf.length && buf[buf.length - 1].trim() === "") buf.pop();
      flush();
      out.push(`<div class="mcol-wrap"><table class="mcol${head ? "" : " nohead"}">${head ? `<thead>${row("th", head)}</thead>` : ""}<tbody>${rows.map(r => row("td", r)).join("")}</tbody></table></div>`);
      i += run.length; if (i < lines.length && lines[i].trim() === "") i++;
    } else { buf.push(lines[i]); i++; }
  }
  flush();
  return out.join("");
}
function mergePassage(r, sameAs) {
  const p = r.passage; delete r.passage; delete r.passage_id;
  if (!p) return r;
  if (sameAs) {
    const line = `Use the paragraph given with Question ${sameAs}.`;
    r.text = r.fmt === "html" ? `<p><i>${escHtml(line)}</i></p>${r.text || ""}` : `${line}\n\n${r.text || ""}`;
    return r;
  }
  if (r.fmt !== "html" && p.fmt !== "html" && !(p.image && r.image)) {
    r.text = `PARAGRAPH\n${p.text}\n\nQUESTION\n${r.text || ""}`;
    if (!r.image) r.image = p.image;
    return r;
  }
  const opts = Array.isArray(r.options) ? r.options : null;
  if (r.fmt !== "html") { r.text = preHtml(r.text); if (opts) r.options = opts.map(o => (o ? preHtml(o) : o)); if (r.solution) r.solution = preHtml(r.solution); }
  r.text = `<div class="passage"><p><b>Paragraph</b></p>${p.fmt === "html" ? p.text : preHtml(p.text)}${p.image ? `<p><img src="${p.image}" alt="Figure"></p>` : ""}</div>${r.text || ""}`;
  r.fmt = "html";
  return r;
}
// a past-paper question: its year, the paper (e.g. "22 Jan Shift 1" or "Paper 1"), its number in that paper and a note on any correction
function paperOf(b) {
  const y = Number(b.year), year = Number.isInteger(y) && y >= 1978 && y <= 2100 ? y : null;
  const paper = year ? str(b.paper, 60) : "";
  const n = Number(b.pqno), pqno = paper && Number.isInteger(n) && n > 0 && n < 1000 ? n : null;
  if (paper && !pqno) bad("A past-paper question needs its question number in the paper.");
  if (paper && !str(b.exam, 40)) bad("A past-paper question needs its exam (JEE Main or JEE Advanced).");
  return { year, paper, pqno, pnote: str(b.pnote, 4000) };
}
// columns written when a question is added or changed
const QCOLS = ["subject", "chapter", "topic", "qtype", "difficulty", "text", "image", "options", "answer", "solution", "fmt", "source", "exam", "bank", "qstyle", "neet", "year", "paper", "pqno", "pnote", "passage_id"];
// a question whose text also lists its own options: the list is left out when it is saved
function dropRepeatedOptions(q) {
  if (!(q.qtype === "single" || q.qtype === "multi")) return q;
  let opts = q.options; if (typeof opts === "string") { try { opts = JSON.parse(opts || "[]"); } catch (e) { return q; } }
  if (!Array.isArray(opts)) return q;
  const t = stemOnly({ text: q.text, options: opts, fmt: q.fmt });
  return t !== q.text && t.trim() ? Object.assign({}, q, { text: t }) : q;
}
const insertQuestion = (q, userId) => { q = dropRepeatedOptions(q); return insert(`INSERT INTO questions (${QCOLS.join(", ")}, created_by) VALUES (${QCOLS.map(() => "?").join(",")},?)`, ...QCOLS.map(c => q[c]), userId); };
// where a question is stored: Botany/Zoology/Biology in the NEET bank; JEE Advanced questions are in the Main + Adv bank ("main"); the NEET tab is a filter over it
function bankFor(bank, subject) {
  if (isBio(subject)) return "neet";
  if (bank === "adv" || bank === "neet") return "main";
  return STORE_BANKS.includes(bank) ? bank : "portal";
}
// three banks: JEE Main and JEE Advanced (ready-made sets, past-year and practice) and the Portal bank (papers imported from PDF, questions added here)
// The tabs: JEE Main (the bank itself, every level), JEE Advanced (JEE Main bank questions at level 4 or 5), NEET (NEET-tagged
// questions of the JEE Main bank plus the Botany/Zoology bank), EAPCET, Portal (imported papers, questions added here).
const BANKS = ["main", "adv", "eapcet", "neet", "portal"];
const STORE_BANKS = ["main", "eapcet", "neet", "portal"];
// the SQL condition for one tab
function bankWhere(bank) {
  if (bank === "adv") return { w: "bank='main' AND (difficulty IN ('L4','L5') OR exam='JEE Advanced')", a: [] };
  if (bank === "neet") return { w: "(bank='neet' OR (bank='main' AND COALESCE(neet,0)=1))", a: [] };
  if (STORE_BANKS.includes(bank)) return { w: "bank=?", a: [bank] };
  return null;
}
async function sortBanks() {
  // questions tagged with an exam go to that exam's bank; imported papers and own questions go to the Portal bank; the rest to JEE Main
  await run("UPDATE questions SET neet=1 WHERE COALESCE(bank,'')='' AND lower(COALESCE(exam,'')) LIKE '%neet%'");
  await run("UPDATE questions SET bank='eapcet' WHERE COALESCE(bank,'')='' AND (lower(COALESCE(exam,'')) LIKE '%eapcet%' OR lower(COALESCE(exam,'')) LIKE '%eamcet%')");
  await run("UPDATE questions SET bank='portal' WHERE COALESCE(bank,'')='' AND (ref LIKE 'imp:%' OR COALESCE(ref,'')='')");
  await run("UPDATE questions SET bank='main' WHERE COALESCE(bank,'')=''");
}
// filters: each of these may hold several values separated by "|" (e.g. chapter=Optics|Waves)
function questionFilter(qy) {
  const where = ["1=1"], args = [];
  const bk = bankWhere(qy.bank); if (bk) { where.push(bk.w); args.push(...bk.a); }
  if (["paragraph", "matrix"].includes(qy.qstyle)) { where.push("qstyle=?"); args.push(qy.qstyle); }
  const many = (k, col = k, num = false) => {
    const vals = String(qy[k] || "").split("|").map(v => v.trim()).filter(Boolean).slice(0, 200);
    if (!vals.length) return;
    where.push(`${col} IN (${vals.map(() => "?").join(",")})`);
    args.push(...vals.map(v => (num ? Number(v) || 0 : col.startsWith("lower(") ? str(v, 120).toLowerCase() : str(v, 120))));
  };
  if (qy.hidden !== "1") where.push("COALESCE(hidden,0)=0");
  // versions made from templates are kept out of normal browsing (they are used through tests); tpl=<id> lists one template's
  if (Number(qy.tpl)) { where.push("tpl_id=?"); args.push(Number(qy.tpl)); } else if (qy.tplv !== "1") where.push("tpl_id IS NULL");
  if (qy.chapter === "__none") { where.push("COALESCE(chapter,'')=''"); qy = { ...qy, chapter: "" }; }
  if (qy.paper) { where.push("source=? AND ref LIKE 'imp:%'"); args.push(str(qy.paper, 60)); }
  // one past paper: "JEE Main|2026|22 Jan Shift 1"
  const pp = pastPaperKey(qy.pyqpaper);
  if (pp) { where.push("exam=? AND year=? AND paper=?"); args.push(pp.exam, pp.year, pp.paper); }
  if (qy.papers === "1") where.push("COALESCE(paper,'') != ''");
  many("subject", "lower(subject)"); many("chapter"); many("topic"); many("qtype"); many("difficulty"); many("exam"); many("year", "year", true); many("ids", "id", true); many("concept");
  // a range of years (the duplicate search and the Most repeated page): from / to
  if (Number(qy.yfrom)) { where.push("year >= ?"); args.push(Number(qy.yfrom)); }
  if (Number(qy.yto)) { where.push("year <= ?"); args.push(Number(qy.yto)); }
  const ex = String(qy.exclude || "").split(",").map(Number).filter(Boolean).slice(0, 500);
  if (ex.length) { where.push(`id NOT IN (${ex.map(() => "?").join(",")})`); args.push(...ex); }
  if (qy.pyq === "1") where.push("(year IS NOT NULL OR COALESCE(exam,'') != '')");
  if (qy.pyq === "0") where.push("(year IS NULL AND COALESCE(exam,'') = '')");
  // not already given to the batches of this test in any other paper
  const uf = Number(qy.unused_for) || 0;
  if (uf) { where.push(`id NOT IN (SELECT tq.question_id FROM test_questions tq WHERE tq.test_id<>? AND tq.test_id IN
      (SELECT tb2.test_id FROM test_batches tb2 WHERE tb2.batch_id IN (SELECT batch_id FROM test_batches WHERE test_id=?)))`); args.push(uf, uf); }
  if (qy.q) { where.push("(text LIKE ? OR topic LIKE ? OR chapter LIKE ? OR source LIKE ?)"); const l = `%${str(qy.q, 60)}%`; args.push(l, l, l, l); }
  return { w: where.join(" AND "), args };
}
function pastPaperKey(v) {
  const [exam, year, ...rest] = String(v || "").split("|"), paper = rest.join("|");
  return exam && Number(year) && paper ? { exam: str(exam, 40), year: Number(year), paper: str(paper, 60) } : null;
}
// one-or-more-correct and paragraph questions never sit below level 4
async function keepAdvancedLevels() {
  return (await run("UPDATE questions SET difficulty='L4' WHERE difficulty NOT IN ('L4','L5') AND (qtype='multi' OR COALESCE(qstyle,'')='paragraph')")).changes;
}
// how many questions each tab shows
async function bankCounts() {
  const out = {};
  for (const b of BANKS) { const k = bankWhere(b); out[b] = Number((await q1(`SELECT COUNT(*) AS n FROM questions WHERE ${k.w} AND COALESCE(hidden,0)=0 AND tpl_id IS NULL`, ...k.a)).n); }
  return out;
}
// generators shown in the question bank: each one is ONE entry (it makes new numbers every time it is used).
// They sit in the JEE Main bank (and under JEE Advanced when level 4 or 5); never with past-year papers.
function genWhere(qy) {
  const where = ["COALESCE(hidden,0)=0"], args = [];
  const many = (k, col = k) => { const vals = String(qy[k] || "").split("|").map(v => v.trim()).filter(Boolean).slice(0, 200);
    if (vals.length) { where.push(`${col} IN (${vals.map(() => "?").join(",")})`); args.push(...vals.map(v => (col.startsWith("lower(") ? str(v, 120).toLowerCase() : str(v, 120)))); } };
  many("subject", "lower(subject)"); many("chapter"); many("topic"); many("qtype"); many("difficulty");
  if (qy.bank === "adv") where.push("difficulty IN ('L4','L5')");
  if (qy.q) { where.push("(title LIKE ? OR topic LIKE ? OR chapter LIKE ? OR spec LIKE ?)"); const l = `%${str(qy.q, 60)}%`; args.push(l, l, l, l); }
  return { where, args };
}
// the bank's "Generators" filter: generators page by page, and filter lists made from generators
async function bankGenPage(qy, limit, offset) {
  const { where, args } = genWhere(qy), W = where.join(" AND ");
  const total = Number((await q1(`SELECT COUNT(*) AS n FROM templates WHERE ${W}`, ...args)).n);
  const rows = total ? await qa(`SELECT id, title, subject, chapter, topic, qtype, difficulty, spec, image FROM templates WHERE ${W} ORDER BY subject, chapter, topic, title, id LIMIT ${limit} OFFSET ${offset}`, ...args) : [];
  // lists: by subject and chapter within the bank only (not narrowed by the chosen chapter)
  const bw = ["COALESCE(hidden,0)=0"]; if (qy.bank === "adv") bw.push("difficulty IN ('L4','L5')");
  const B = bw.join(" AND ");
  const chapters = (await qa(`SELECT subject, chapter, COUNT(*) AS n FROM templates WHERE ${B} AND COALESCE(chapter,'')<>'' GROUP BY subject, chapter`)).map(r => ({ subject: r.subject, chapter: r.chapter, n: Number(r.n) }));
  const topics = (await qa(`SELECT subject, chapter, topic, COUNT(*) AS n FROM templates WHERE ${B} AND COALESCE(topic,'')<>'' GROUP BY subject, chapter, topic`)).map(r => ({ subject: r.subject, chapter: r.chapter, topic: r.topic, n: Number(r.n) }));
  const subject_counts = Object.fromEntries((await qa(`SELECT subject, COUNT(*) AS n FROM templates WHERE ${B} GROUP BY subject`)).map(r => [r.subject, Number(r.n)]));
  return { total, rows: rows.map(r => Object.assign(tplOut(r), { difficulty: levelOf(r.difficulty) })), chapters, topics, subject_counts };
}
async function bankGenCount(bank) {
  if (!["", "main", "adv"].includes(bank || "")) return 0;
  return Number((await q1(`SELECT COUNT(*) AS n FROM templates WHERE COALESCE(hidden,0)=0${bank === "adv" ? " AND difficulty IN ('L4','L5')" : ""}`)).n);
}
async function bankGenerators(qy) {
  const bank = qy.bank || "";
  if (!["", "main", "adv"].includes(bank) || qy.pyq === "1" || qy.paper || qy.pyqpaper || qy.papers || qy.exam || qy.year || qy.ids || qy.tpl || qy.qstyle || qy.chapter === "__none" || qy.hidden === "1") return null;
  const where = ["COALESCE(hidden,0)=0"], args = [];
  const many = (k, col = k) => { const vals = String(qy[k] || "").split("|").map(v => v.trim()).filter(Boolean).slice(0, 200);
    if (vals.length) { where.push(`${col} IN (${vals.map(() => "?").join(",")})`); args.push(...vals.map(v => (col.startsWith("lower(") ? str(v, 120).toLowerCase() : str(v, 120)))); } };
  many("subject", "lower(subject)"); many("chapter"); many("topic"); many("qtype"); many("difficulty");
  if (bank === "adv") where.push("difficulty IN ('L4','L5')");
  if (qy.q) { where.push("(title LIKE ? OR topic LIKE ? OR chapter LIKE ? OR spec LIKE ?)"); const l = `%${str(qy.q, 60)}%`; args.push(l, l, l, l); }
  const total = Number((await q1(`SELECT COUNT(*) AS n FROM templates WHERE ${where.join(" AND ")}`, ...args)).n);
  const rows = total ? await qa(`SELECT id, title, subject, chapter, topic, qtype, difficulty, spec, image FROM templates WHERE ${where.join(" AND ")} ORDER BY subject, chapter, topic, title LIMIT 40`, ...args) : [];
  return { total, rows: rows.map(r => Object.assign(tplOut(r), { difficulty: levelOf(r.difficulty) })) };
}
app.get("/api/questions", auth, admin, wrap(async req => {
  const genMode = req.query.pyq === "gen";
  if (genMode) req.query = Object.assign({}, req.query, { pyq: "" });
  const { w, args } = questionFilter(req.query);
  const full = req.query.full === "1";
  const limit = Math.min(Math.max(1, Number(req.query.limit) || 100), full ? 50 : 300), offset = Math.max(0, Number(req.query.offset) || 0);
  const cols = full ? "text, solution, image, options" : "substr(text,1,400) AS text, CASE WHEN image != '' THEN 1 ELSE 0 END AS has_image";
  const rows = await qa(`SELECT id, subject, chapter, topic, qtype, qstyle, difficulty, ${cols}, answer, fmt, source, year, exam, paper, pqno, pnote, COALESCE(neet,0) AS neet, passage_id, COALESCE(concept,'') AS concept
                   FROM questions WHERE ${w} ORDER BY ${req.query.order === "random" ? "RANDOM()" : pastPaperKey(req.query.pyqpaper) ? "pqno, id" : "subject, chapter, year DESC, id"} LIMIT ${limit} OFFSET ${offset}`, ...args);
  if (full) rows.forEach(r => (r.options = JSON.parse(r.options || "[]")));
  await withPassages(rows, full ? 0 : 400);
  // lists for the filters, limited to the chosen bank (and past-year / practice) so every choice has questions behind it
  const bw = ["COALESCE(hidden,0)=0", "tpl_id IS NULL"], ba = [];
  const bkw = bankWhere(req.query.bank); if (bkw) { bw.push(bkw.w); ba.push(...bkw.a); }
  if (req.query.pyq === "1") bw.push("(year IS NOT NULL OR COALESCE(exam,'') != '')");
  if (req.query.pyq === "0") bw.push("(year IS NULL AND COALESCE(exam,'') = '')");
  // past-year questions of one exam (JEE Main / JEE Advanced): the lists follow that exam; the exam counts do not
  const BX = bw.join(" AND "), bxa = ba.slice();
  if (req.query.pyq === "1" && ["JEE Main", "JEE Advanced"].includes(req.query.exam)) { bw.push("exam=?"); ba.push(req.query.exam); }
  const B = bw.join(" AND ");
  const facets = { subjects: (await qa(`SELECT subject, COUNT(*) AS n FROM questions WHERE ${B} GROUP BY subject ORDER BY subject`, ...ba)).map(r => r.subject),
                   subject_counts: Object.fromEntries((await qa(`SELECT subject, COUNT(*) AS n FROM questions WHERE ${B} GROUP BY subject`, ...ba)).map(r => [r.subject, Number(r.n)])),
                   chapters: await qa(`SELECT subject, chapter, COUNT(*) AS n FROM questions WHERE ${B} AND chapter != '' GROUP BY subject, chapter ORDER BY chapter`, ...ba),
                   topics: await qa(`SELECT subject, chapter, topic, COUNT(*) AS n FROM questions WHERE ${B} AND tpl_id IS NULL AND COALESCE(topic,'') != '' GROUP BY subject, chapter, topic ORDER BY topic`, ...ba),
                   untagged: (await qa(`SELECT DISTINCT subject FROM questions WHERE ${B} AND COALESCE(chapter,'')=''`, ...ba)).map(r => r.subject),
                   papers: (await qa(`SELECT source, MIN(id) AS f FROM questions WHERE ${B} AND ref LIKE 'imp:%' GROUP BY source ORDER BY f DESC`, ...ba)).map(r => r.source),
                   years: (await qa(`SELECT DISTINCT year FROM questions WHERE ${B} AND year IS NOT NULL ORDER BY year DESC`, ...ba)).map(r => r.year),
                   exams: (await qa(`SELECT DISTINCT exam FROM questions WHERE ${B} AND exam != '' ORDER BY exam`, ...ba)).map(r => r.exam), levels: QLEVELS, level_names: SYL.LEVEL_NAMES,
                   banks: await bankCounts(),
                   exam_counts: Object.fromEntries((await qa(`SELECT exam, COUNT(*) AS n FROM questions WHERE ${BX} AND exam != '' GROUP BY exam`, ...bxa)).map(r => [r.exam, Number(r.n)])),
                   pyq_counts: bkw ? await q1(`SELECT SUM(CASE WHEN year IS NOT NULL OR COALESCE(exam,'') != '' THEN 1 ELSE 0 END) AS pyq,
                     SUM(CASE WHEN year IS NULL AND COALESCE(exam,'') = '' THEN 1 ELSE 0 END) AS practice FROM questions WHERE ${bkw.w} AND COALESCE(hidden,0)=0 AND tpl_id IS NULL`, ...bkw.a) : null };
  if (["main", "adv"].includes(req.query.bank) && facets.pyq_counts) facets.pyq_counts.gen = await bankGenCount(req.query.bank);
  if (genMode) {
    const G = await bankGenPage(req.query, limit, offset);
    Object.assign(facets, { chapters: G.chapters, topics: G.topics, subject_counts: G.subject_counts, untagged: [] });
    return { rows: [], facets, gens: { total: G.total, rows: G.rows }, offset, limit, matching: G.total, gen_mode: true, total: 0 };
  }
  const gens = req.query.gens === "1" && offset === 0 ? await bankGenerators(req.query) : null;
  return { rows, facets, gens, offset, limit, matching: (await q1(`SELECT COUNT(*) AS n FROM questions WHERE ${w}`, ...args)).n, total: (await q1("SELECT COUNT(*) AS n FROM questions WHERE COALESCE(hidden,0)<>2")).n };   // not counting questions a bank clear kept only for old tests
}));
// ---- past papers: JEE Main and JEE Advanced papers year by year. Each question sits in its chapter, subtopic and level like any
// other, and also keeps its paper and question number, so the whole paper can be opened or used as a test in the original order.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function paperSortKey(p) {   // "22 Jan Shift 1" -> 0122.1 ; "Paper 2" -> 2
  const m = /(\d{1,2})\s*([a-z]{3})[a-z]*/i.exec(p), sh = /(?:shift|paper)\s*(\d)/i.exec(p);
  const md = m ? (MONTHS.indexOf(m[2].toLowerCase()) + 1) * 100 + Number(m[1]) : 0;
  return md * 10 + (sh ? Number(sh[1]) : 0);
}
// the OMR / online sheet a whole paper fits: JEE Main (75 questions) or that year's JEE Advanced paper
function paperSheet(exam, year, paper, count) {
  if (exam === "JEE Main") return (count > 75 || (year >= 2021 && year <= 2024)) ? "JM90" : "JM";   // 2021-24 papers: 30 per subject
  const n = (/paper\s*(\d)/i.exec(paper) || [])[1];
  const id = n ? `A${String(year).slice(2)}P${n}` : "";
  return id && OMR.getLayout(id) ? id : "";
}
app.get("/api/past-papers", auth, admin, wrap(async req => {
  const exam = ["JEE Main", "JEE Advanced"].includes(req.query.exam) ? req.query.exam : null;
  const rows = await qa(`SELECT exam, year, paper, subject, COUNT(*) AS n, MAX(pqno) AS last, SUM(CASE WHEN COALESCE(pnote,'') != '' THEN 1 ELSE 0 END) AS fixed
                         FROM questions WHERE COALESCE(paper,'') != '' AND COALESCE(hidden,0)=0 AND tpl_id IS NULL ${exam ? "AND exam=?" : ""}
                         GROUP BY exam, year, paper, subject`, ...(exam ? [exam] : []));
  const map = new Map();
  for (const r of rows) {
    const k = `${r.exam}|${r.year}|${r.paper}`;
    const p = map.get(k) || { key: k, exam: r.exam, year: r.year, paper: r.paper, n: 0, last: 0, fixed: 0, subjects: {} };
    p.n += Number(r.n); p.last = Math.max(p.last, Number(r.last) || 0); p.fixed += Number(r.fixed) || 0; p.subjects[r.subject] = Number(r.n);
    map.set(k, p);
  }
  const papers = [...map.values()].map(p => Object.assign(p, { sheet: paperSheet(p.exam, p.year, p.paper, p.n) }))
    .sort((a, b) => b.year - a.year || paperSortKey(a.paper) - paperSortKey(b.paper) || a.paper.localeCompare(b.paper));
  return { papers };
}));
// a past paper's questions -> question numbers on a sheet: each subject's questions, in paper order, fill that subject's
// places on the sheet in order (the paper may run Maths, Physics, Chemistry while the sheet runs Physics, Chemistry, Maths)
async function paperLinks(pp, layout) {
  const qs = await qa("SELECT id, subject, qtype, pqno FROM questions WHERE exam=? AND year=? AND paper=? AND COALESCE(hidden,0)=0 AND tpl_id IS NULL ORDER BY pqno, id", pp.exam, pp.year, pp.paper);
  if (!qs.length) bad("This paper has no questions in the bank.");
  const subj = x => (/^math/i.test(x) ? "MATHEMATICS" : String(x || "").toUpperCase());
  const slots = {};
  for (const x of OMR.questionIndex(layout)) (slots[subj(x.sec.subject)] = slots[subj(x.sec.subject)] || []).push(x);
  const links = {}, used = {};
  const num = t => t === "integer" || t === "decimal";
  for (const q of qs) {
    const free = slots[subj(q.subject)] || bad(`This sheet has no ${q.subject} section.`);
    const i = used[subj(q.subject)] || 0, slot = free[i];
    if (!slot) bad(`${q.subject} has more questions in the paper than places on this sheet.`);
    if (num(slot.sec.qtype) !== num(q.qtype)) bad(`Paper question ${q.pqno} (${q.subject}) doesn't fit sheet question ${slot.qno}: one is numerical and the other has options.`);
    links[slot.qno] = q.id; used[subj(q.subject)] = i + 1;
  }
  return { links, count: qs.length };
}
// fill an existing test with a whole past paper (its sheet must have room for each subject)
app.put("/api/tests/:id/past-paper", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const pp = pastPaperKey((req.body || {}).paper) || bad("Choose a paper.");
  const { links, count } = await paperLinks(pp, layoutOf(t));
  await tx(() => saveLinks(t, links)); pruneSoon();
  return { linked: count };
}));
// change level (or exam) for many questions at once: either the ticked ids, or everything matching the filters
app.post("/api/questions/bulk", auth, central, wrap(async req => {
  const set = req.body.set || {}, cols = [], vals = [];
  if (set.difficulty != null) { QLEVELS.includes(set.difficulty) || bad("Unknown level."); cols.push("difficulty=?"); vals.push(set.difficulty); }
  if (set.exam != null) { cols.push("exam=?"); vals.push(str(set.exam, 40)); }
  // the NEET tag goes only on Physics and Chemistry (Botany and Zoology are always NEET)
  if (set.neet != null) { cols.push("neet=CASE WHEN lower(subject) IN ('botany','zoology','biology') THEN 1 WHEN lower(subject) IN ('physics','chemistry') THEN ? ELSE COALESCE(neet,0) END"); vals.push(yes(set.neet) ? 1 : 0); }
  if (!cols.length) bad("Nothing to change.");
  if (Array.isArray(req.body.ids)) {
    const ids = req.body.ids.map(Number).filter(Boolean).slice(0, 5000);
    if (!ids.length) bad("Tick some questions first.");
    let changes = 0;
    await tx(async () => { for (let i = 0; i < ids.length; i += 500) { const part = ids.slice(i, i + 500);
      changes += (await run(`UPDATE questions SET ${cols.join(", ")} WHERE id IN (${part.map(() => "?").join(",")})`, ...vals, ...part)).changes; } });
    await keepAdvancedLevels();
    return { changed: changes };
  }
  const f = req.body.filter || {};
  const NARROW = ["bank", "qstyle", "tpl", "chapter", "paper", "pyqpaper", "subject", "topic", "qtype", "difficulty", "exam", "year", "ids", "pyq", "unused_for", "q"];
  if (!NARROW.some(k => f[k] != null && String(f[k]).trim() !== "")) bad("Choose a filter first, so the whole bank isn't changed by mistake.");
  const { w, args } = questionFilter(f);
  const changed = (await run(`UPDATE questions SET ${cols.join(", ")} WHERE ${w}`, ...vals, ...args)).changes;
  await keepAdvancedLevels();
  return { changed };
}));
// ---- match the column: questions already in the bank whose lists are lines or a maths table, shown before and after, then changed
const refOf = r => (r.paper ? `${r.exam || ""} ${r.year || ""} · ${r.paper} · Q${r.pqno || "?"}` : `Question ${r.id}`).trim();
async function matchRows() {
  return qa(`SELECT id, exam, year, paper, pqno, subject, chapter, qstyle, image, text FROM questions WHERE COALESCE(fmt,'')<>'html' AND COALESCE(hidden,0)<>2
    AND (LOWER(text) LIKE '%list%' OR LOWER(text) LIKE '%column%') ORDER BY year DESC, exam, paper, pqno, id`);
}
const looksMatch = r => r.qstyle === "matrix" || /match/i.test(r.text || "") && /list|column/i.test(r.text || "");
app.get("/api/match-tables", auth, central, wrap(async () => {
  const ready = [], left = [];
  for (const r of await matchRows()) {
    const t = MTABLE.convert(r.text);
    if (t) ready.push({ id: r.id, ref: refOf(r), subject: r.subject, chapter: r.chapter, before: r.text, after: t, image: r.image || "" });
    else if (looksMatch(r) && !MTABLE.hasTable(r.text || "")) left.push({ id: r.id, ref: refOf(r), subject: r.subject, picture: !!r.image });
  }
  return { ready, left };
}));
app.post("/api/match-tables", auth, central, wrap(async req => {
  const ids = Array.isArray((req.body || {}).ids) ? req.body.ids.map(Number).filter(Number.isInteger) : bad("No questions chosen.");
  let changed = 0;
  await tx(async () => {
    for (const id of ids) {
      const r = await q1("SELECT text, fmt FROM questions WHERE id=?", id);
      if (!r || r.fmt === "html") continue;
      const t = MTABLE.convert(r.text);
      if (t) { await run("UPDATE questions SET text=? WHERE id=?", t, id); changed++; }
    }
  });
  return { changed };
}));
// a match question typed again (its lists were a picture): found by exam, year, paper and question number; the new text
// replaces the old, and its old picture is taken off when the new text holds the drawings itself
app.post("/api/match-tables/replace", auth, central, wrap(async req => {
  const b = req.body || {}, list = Array.isArray(b.items) ? b.items.slice(0, 100) : bad("Nothing sent.");
  const out = [];
  for (const it of list) {
    const year = Number(it.year), pqno = Number(it.pqno), paper = str(it.paper, 60), exam = str(it.exam, 40);
    const rows = await qa("SELECT id, exam, year, paper, pqno, subject, text, image FROM questions WHERE year=? AND paper=? AND pqno=? AND COALESCE(hidden,0)<>2", year, paper, pqno);
    const hit = rows.filter(r => !exam || String(r.exam || "").toLowerCase() === exam.toLowerCase());
    const text = asTable(str(it.text, 60000), "");
    out.push({ row: it.row, ref: `${exam} ${year} · ${paper} · Q${pqno}`, found: hit.length, id: hit.length === 1 ? hit[0].id : null, before: hit.length === 1 ? hit[0].text : "", image: hit.length === 1 ? hit[0].image || "" : "", after: text, drop_picture: !!it.drop_picture });
  }
  if (b.save) {
    if (out.some(o => o.found !== 1)) bad("Some rows don't match exactly one question. Nothing was saved.");
    await tx(async () => { for (const o of out) await run(o.drop_picture ? "UPDATE questions SET text=?, image='' WHERE id=?" : "UPDATE questions SET text=? WHERE id=?", o.after, o.id); });
  }
  return { items: out, saved: !!b.save };
}));
// ---- maths check: maths the page can't draw (red code) or LaTeX left outside the $ marks, in question text, options,
// solutions and paragraphs. Read a few hundred rows a call, so the bank never sits whole in memory.
const MATHCK = require("./mathcheck");
const MC_FIELDS = new Set(["text", "solution", "option A", "option B", "option C", "option D", "passage"]);
function mcItems(kind, r, full) {
  const fields = kind === "passage" ? [{ field: "passage", value: r.text || "" }] : MATHCK.questionFields(r);
  const out = [];
  for (const f of fields) {
    const v = f.value;
    if (!v || (!v.includes("\\") && !v.includes("^") && !v.includes("$"))) continue;
    const p = MATHCK.problems(v, r.fmt);
    if (!p.errors.length && !p.raw.length) continue;
    const fixed = MATHCK.fix(v, r.fmt), cut = fixed ? MATHCK.around(v, fixed) : null;
    out.push({ kind, id: r.id, ref: kind === "passage" ? `Paragraph ${r.id}` : refOf(r), subject: r.subject || "", chapter: r.chapter || "", field: f.field, fmt: r.fmt || "",
      errors: p.errors.slice(0, 3), raw: p.raw.slice(0, 8), fixable: !!fixed,
      before: full ? v : (cut ? cut.before : v.slice(0, 300)), after: fixed ? (full ? fixed : cut.after) : "" });
  }
  return out;
}
app.get("/api/math-check", auth, central, wrap(async req => {
  const kind = req.query.kind === "passage" ? "passage" : "question";
  const after = Math.max(0, Number(req.query.after) || 0), limit = Math.min(Math.max(1, Number(req.query.limit) || 300), 5000), full = req.query.full === "1";
  // read 250 rows at a time and let other visitors in between, so a long check never holds up a test being written
  const items = [];
  let from = after, scanned = 0, last = after, more = true;
  while (scanned < limit && more) {
    const n = Math.min(250, limit - scanned);
    const rows = kind === "passage" ? await qa("SELECT id, text, fmt FROM passages WHERE id>? ORDER BY id LIMIT ?", from, n)
      : await qa("SELECT id, exam, year, paper, pqno, subject, chapter, fmt, text, options, solution FROM questions WHERE id>? ORDER BY id LIMIT ?", from, n);
    for (const r of rows) items.push(...mcItems(kind, r, full));
    scanned += rows.length; more = rows.length === n;
    if (rows.length) { last = rows[rows.length - 1].id; from = last; }
    await new Promise(ok => setImmediate(ok));
  }
  return { kind, items, scanned, next: more ? last : null };
}));
async function mcRow(kind, id) {
  return kind === "passage" ? q1("SELECT id, text, fmt FROM passages WHERE id=?", id) : q1("SELECT id, exam, year, paper, pqno, subject, chapter, fmt, text, options, solution FROM questions WHERE id=?", id);
}
async function mcSave(kind, r, field, value) {
  if (kind === "passage") return run("UPDATE passages SET text=? WHERE id=?", value, r.id);
  if (field === "text" || field === "solution") return run(`UPDATE questions SET ${field}=? WHERE id=?`, value, r.id);
  const i = "ABCD".indexOf(field.slice(-1)), opts = JSON.parse(r.options || "[]");
  if (!field.startsWith("option ") || i < 0 || i >= opts.length) bad("No such option.");
  opts[i] = value; r.options = JSON.stringify(opts);
  return run("UPDATE questions SET options=? WHERE id=?", r.options, r.id);
}
const mcValue = (kind, r, field) => (kind === "passage" ? r.text || "" : (MATHCK.questionFields(r).find(f => f.field === field) || {}).value);
// every change is kept (before and after, whole) so it can be checked or undone later
async function mcLog(list) {
  const key = `mathfix.log.${new Date().toISOString()}.${crypto.randomBytes(3).toString("hex")}`;
  await run("INSERT INTO settings (key, value) VALUES (?, ?)", key, JSON.stringify(list.map(x => Object.assign({ at: new Date().toISOString() }, x))));
}
app.get("/api/math-check/log", auth, central, wrap(async req => {
  const full = req.query.full === "1";
  const rows = await qa("SELECT key, value FROM settings WHERE key LIKE 'mathfix.log.%' ORDER BY key");
  const out = [];
  for (const r of rows) for (const x of JSON.parse(r.value || "[]")) {
    const c = full ? { before: x.before, after: x.after } : MATHCK.around(x.before, x.after);
    out.push(Object.assign({}, x, c));
  }
  return { changes: out };
}));
// every safe fix for the chosen questions and paragraphs
app.post("/api/math-check/fix", auth, central, wrap(async req => {
  const b = req.body || {}, list = [];
  for (const id of (Array.isArray(b.questions) ? b.questions : []).slice(0, 300)) list.push(["question", Number(id)]);
  for (const id of (Array.isArray(b.passages) ? b.passages : []).slice(0, 300)) list.push(["passage", Number(id)]);
  let changed = 0, fields = 0;
  const log = [];
  await tx(async () => {
    for (const [kind, id] of list) {
      const r = await mcRow(kind, id); if (!r) continue;
      let any = false;
      const fl = kind === "passage" ? [{ field: "passage", value: r.text || "" }] : MATHCK.questionFields(r);
      for (const f of fl) { const v = MATHCK.fix(f.value, r.fmt); if (v != null && v !== f.value) { await mcSave(kind, r, f.field, v); log.push({ kind, id, ref: kind === "passage" ? `Paragraph ${id}` : refOf(r), subject: r.subject || "", field: f.field, before: f.value, after: v, how: "auto" }); fields++; any = true; } }
      if (any) changed++;
    }
    if (log.length) await mcLog(log);
  });
  return { changed, fields };
}));
// fixes typed by hand, one field of one question or paragraph each: a piece of text found exactly once is replaced
// (find / replace), or the whole field is set anew (set), only if it still holds the piece named in expect.
// Fixes on the same field are made one after another. Checked first; saved on save, every change kept in the record.
async function mcHand(list, save) {
  const out = [], now = new Map();
  for (const it of list) {
    const kind = it.kind === "passage" ? "passage" : "question", field = String(it.field || "text"), id = Number(it.id);
    const key = `${kind}|${id}|${field}`;
    const r = MC_FIELDS.has(field) ? await mcRow(kind, id) : null;
    const orig = r ? mcValue(kind, r, field) : null;
    const v = now.has(key) ? now.get(key) : orig;
    let n = 0, nv = null;
    if (v != null && it.set != null) { const ex = String(it.expect || ""); n = ex && v.includes(ex) ? 1 : 0; if (n) nv = String(it.set); }
    else if (v != null && it.find) { const find = String(it.find); n = v.split(find).length - 1; if (n === 1) nv = v.replace(find, () => String(it.replace == null ? "" : it.replace)); }
    if (nv != null) now.set(key, nv);
    const pb = v != null ? MATHCK.problems(v, r.fmt) : null, pa = nv != null ? MATHCK.problems(nv, r.fmt) : null;
    out.push({ kind, id, field, key, found: n, ref: r ? (kind === "passage" ? `Paragraph ${r.id}` : refOf(r)) : "", subject: r ? r.subject || "" : "", before: v, after: nv,
      problems_before: pb ? pb.errors.length + pb.raw.length : null, problems_after: pa ? pa.errors.length + pa.raw.length : null, errors_after: pa ? pa.errors : [], raw_after: pa ? pa.raw : [] });
  }
  if (save) {
    if (out.some(o => o.found !== 1)) bad("Some fixes don't match their text. Nothing was saved.");
    await tx(async () => {
      const done = new Set(), log = [];
      for (let i = out.length - 1; i >= 0; i--) {   // the last fix on a field holds that field's final text
        const o = out[i]; if (done.has(o.key)) continue; done.add(o.key);
        const r = await mcRow(o.kind, o.id); const first = out.find(x => x.key === o.key);
        await mcSave(o.kind, r, o.field, o.after);
        log.push({ kind: o.kind, id: o.id, ref: o.ref, subject: o.subject, field: o.field, before: first.before, after: o.after, how: "by hand" });
      }
      await mcLog(log.reverse());
    });
  }
  return out;
}
app.post("/api/math-check/edit", auth, central, wrap(async req => {
  const b = req.body || {}, list = Array.isArray(b.items) ? b.items.slice(0, 200) : bad("Nothing sent.");
  return { items: await mcHand(list, !!b.save), saved: !!b.save };
}));
// duplicate finder: the match percentage is how many of the two questions' words (numbers included) appear in the same order,
// counting the question text and its options; HTML, pictures' code, spacing and maths commands like \frac are ignored
// (dupes.js: read a page at a time and kept as numbered words, so a big bank never sits whole in memory)
app.get("/api/questions/duplicates", auth, central, wrap(async req => {
  // scope=filters: only the questions the bank's filters show (subject, chapter, PYQ, exam, years ...); numbers=ignore: new numbers still match
  const opt = { noNumbers: req.query.numbers === "ignore", bySize: req.query.order === "size" };
  if (req.query.scope === "filters") {
    const qy = Object.assign({}, req.query); delete qy.hidden; delete qy.tpl; delete qy.tplv; delete qy.ids; delete qy.exclude; delete qy.unused_for;
    const f = questionFilter(qy); opt.where = f.w; opt.args = f.args;
  }
  return DUPES.findDuplicates(db, req.query.min, opt);
}));
// ---- most repeated PYQs: each past-year question carries a question type (concept); this counts them by chapter and year
app.get("/api/repeats", auth, admin, wrap(req => repeatsData(req.query)));
// the same counts for a student: questions that sit in a test not yet published are left out, so an upcoming paper can't be seen this way
app.get("/api/my/repeats", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  return repeatsData(req.query, NOT_UPCOMING_SQL());
}));
// the questions of one question type, for a student: read, try, then see the answer and solution
app.get("/api/my/repeats/questions", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const w = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "year IS NOT NULL", "concept=?", "chapter=?", NOT_UPCOMING_SQL()], a = [str(req.query.concept, 120), str(req.query.chapter, 120)];
  if (req.query.subject) { w.push("lower(subject)=?"); a.push(str(req.query.subject, 60).toLowerCase()); }
  if (["JEE Main", "JEE Advanced"].includes(req.query.exam)) { w.push("exam=?"); a.push(req.query.exam); } else w.push("exam IN ('JEE Main','JEE Advanced')");
  if (Number(req.query.yfrom)) { w.push("year >= ?"); a.push(Number(req.query.yfrom)); }
  const rows = await withPassages(await qa(`SELECT id, subject, chapter, topic, qtype, qstyle, text, image, options, fmt, passage_id, answer, solution, exam, year, paper, pqno
    FROM questions WHERE ${w.join(" AND ")} ORDER BY year DESC, exam, paper, pqno LIMIT 80`, ...a));
  return { rows: rows.map(q => Object.assign(q, { options: JSON.parse(q.options || "[]") })) };
}));
async function repeatsData(query, extra) {
  const req = { query };
  const w = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "year IS NOT NULL"], a = [];
  if (extra) w.push(extra);
  if (req.query.subject) { w.push("lower(subject)=?"); a.push(str(req.query.subject, 60).toLowerCase()); }
  if (["JEE Main", "JEE Advanced"].includes(req.query.exam)) { w.push("exam=?"); a.push(req.query.exam); } else w.push("exam IN ('JEE Main','JEE Advanced')");
  if (Number(req.query.yfrom)) { w.push("year >= ?"); a.push(Number(req.query.yfrom)); }
  const base = w.join(" AND "), baseArgs = a.slice();
  const chapters = await qa(`SELECT chapter, COUNT(*) AS n, SUM(CASE WHEN COALESCE(concept,'')!='' THEN 1 ELSE 0 END) AS tagged FROM questions WHERE ${base} AND chapter != '' GROUP BY chapter ORDER BY chapter`, ...baseArgs);
  if (req.query.chapter) { w.push("chapter=?"); a.push(str(req.query.chapter, 120)); }
  const W = w.join(" AND ");
  const rows = await qa(`SELECT chapter, concept, year, exam, COUNT(*) AS n FROM questions WHERE ${W} AND COALESCE(concept,'')!='' GROUP BY chapter, concept, year, exam`, ...a);
  const recentFrom = Number(req.query.recent) || 2021;
  const by = new Map();
  for (const r of rows) {
    const k = r.chapter + "\u0000" + r.concept;
    let t = by.get(k); if (!t) by.set(k, (t = { chapter: r.chapter, concept: r.concept, n: 0, main: 0, adv: 0, recent: 0, years: {}, first: 9999, last: 0 }));
    const n = Number(r.n); t.n += n; t[r.exam === "JEE Advanced" ? "adv" : "main"] += n; if (r.year >= recentFrom) t.recent += n;
    t.years[r.year] = (t.years[r.year] || 0) + n; t.first = Math.min(t.first, r.year); t.last = Math.max(t.last, r.year);
  }
  const types = [...by.values()].map(t => Object.assign(t, { nyears: Object.keys(t.years).length }))
    .sort((x, y) => y.n - x.n || y.nyears - x.nyears || y.last - x.last || x.concept.localeCompare(y.concept));
  const tot = await q1(`SELECT COUNT(*) AS n, SUM(CASE WHEN COALESCE(concept,'')!='' THEN 1 ELSE 0 END) AS tagged FROM questions WHERE ${W}`, ...a);
  const years = (await qa(`SELECT DISTINCT year FROM questions WHERE ${base} ORDER BY year`, ...baseArgs)).map(r => r.year);
  const subjects = (await qa("SELECT subject, COUNT(*) AS n FROM questions WHERE COALESCE(hidden,0)=0 AND tpl_id IS NULL AND year IS NOT NULL AND exam IN ('JEE Main','JEE Advanced') GROUP BY subject ORDER BY subject")).map(r => r.subject);
  return { types: req.query.chapter ? types : types.slice(0, 60), total: Number(tot.n || 0), tagged: Number(tot.tagged || 0), chapters, years, subjects, recent_from: recentFrom };
}
// question types uploaded from an Excel sheet (Exam, Year, Paper, Q no, Question type): matched to past-paper questions by their paper and
// number; save=1 writes them, otherwise it only says how many match. A blank type clears it.
app.post("/api/question-types", auth, central, wrap(async req => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 40000) : [];
  if (!rows.length) bad("No rows were sent.");
  let matched = 0, changed = 0; const missing = [], ids = [];
  for (const r of rows) {
    const exam = str(r.exam, 40), year = Number(r.year) || 0, paper = str(r.paper, 60), pqno = Number(r.pqno) || 0, concept = str(r.concept, 120);
    if (!exam || !year || !paper || !pqno) { if (missing.length < 200) missing.push(`${exam} ${year} ${paper} Q${pqno}: incomplete row`); continue; }
    const q = await q1("SELECT id, COALESCE(concept,'') AS concept FROM questions WHERE exam=? AND year=? AND paper=? AND pqno=? AND tpl_id IS NULL AND COALESCE(hidden,0)=0 ORDER BY id LIMIT 1", exam, year, paper, pqno);
    if (!q) { if (missing.length < 200) missing.push(`${exam} ${year} ${paper} Q${pqno}`); continue; }
    matched++;
    if (q.concept !== concept) { changed++; ids.push([q.id, concept]); }
  }
  if (req.body.save === true || req.body.save === "1") await tx(async () => { for (const [id, c] of ids) await run("UPDATE questions SET concept=? WHERE id=?", c, id); });
  return { rows: rows.length, matched, changed, missing_count: rows.length - matched, missing, saved: !!(req.body.save === true || req.body.save === "1") };
}));
app.get("/api/questions/:id", auth, admin, wrap(async req => {
  const q = await q1("SELECT * FROM questions WHERE id=?", req.params.id);
  if (!q) throw new HttpError(404, "Not found");
  q.options = JSON.parse(q.options || "[]");
  await withPassages([q]);
  return q;
}));
// pictures are kept once in the images table and the question holds only a short link to it
async function storeQuestionImage(q) { if (/^data:image\/(png|jpeg|webp);base64,/.test(q.image)) q.image = await saveImage(q.image); return q; }
app.post("/api/questions", auth, central, wrap(async req => {
  const q = await placePassage(await storeQuestionImage(cleanQuestion(req.body || {})));
  await placeInList([q]);
  return { id: await insertQuestion(q, req.user.id) };
}));
// a picture for a question (Word upload): kept once, answered with its short link
app.post("/api/images", auth, central, wrap(async req => ({ url: await saveImage((req.body || {}).data) })));
// many questions at once (bulk upload): all are checked first; nothing is saved if any has a problem
app.post("/api/questions/upload", auth, central, wrap(async req => {
  const list = Array.isArray((req.body || {}).questions) ? req.body.questions : bad("No questions sent.");
  if (!list.length || list.length > 100) bad("Send 1 to 100 questions at a time.");
  const errors = [], clean = [];
  list.forEach((b, i) => { try { clean.push(cleanQuestion(b)); } catch (e) { errors.push({ row: (b && b.row) || i + 1, error: e.message }); } });
  if (errors.length) return { ok: false, errors };
  await placeInList(clean);
  for (const q of clean) await placePassage(await storeQuestionImage(q));
  const ids = await tx(async () => {
    const out = [];
    for (const q of clean) out.push(await insertQuestion(q, req.user.id));
    return out;
  });
  return { ok: true, ids };
}));
app.put("/api/questions/:id", auth, central, wrap(async req => {
  let q = await storeQuestionImage(cleanQuestion(req.body || {}));
  await placeInList([q]);
  // an edit from a form that doesn't know about past papers keeps the question's paper details
  const keep = req.body && "paper" in req.body ? null : await q1("SELECT year, paper, pqno, pnote FROM questions WHERE id=?", req.params.id);
  if (keep) Object.assign(q, { year: keep.year, paper: keep.paper || "", pqno: keep.pqno, pnote: keep.pnote || "" });
  const was = await q1("SELECT passage_id FROM questions WHERE id=?", req.params.id);
  await placePassage(q, was && was.passage_id);
  if (q.passage_id && q.qstyle !== "paragraph") q.qstyle = "paragraph";
  q = dropRepeatedOptions(q);
  await run(`UPDATE questions SET ${QCOLS.map(c => c + "=?").join(", ")} WHERE id=?`, ...QCOLS.map(c => q[c]), req.params.id);
  if (was && was.passage_id && was.passage_id !== q.passage_id) await dropLonePassage(was.passage_id);
  return { ok: true };
}));
app.delete("/api/questions/:id", auth, central, wrap(async req => {
  if (await q1("SELECT 1 AS x FROM test_questions WHERE question_id=?", req.params.id)) bad("This question is used in a test, so it can't be deleted.");
  const was = await q1("SELECT passage_id FROM questions WHERE id=?", req.params.id);
  await run("DELETE FROM questions WHERE id=?", req.params.id);
  if (was && was.passage_id) await dropLonePassage(was.passage_id);
  return { ok: true };
}));
// a passage no question uses any more is removed
const dropLonePassage = id => run("DELETE FROM passages WHERE id=? AND NOT EXISTS (SELECT 1 FROM questions WHERE passage_id=?)", id, id);

// ------------------------------------------------------------------ chapters and subtopics (the central team's own list)
// The list starts as syllabus.js; once the central team changes anything it is kept in settings ("syllabus").
async function getSyllabus() {
  const r = await q1("SELECT value FROM settings WHERE key='syllabus'");
  if (r) { try { return SYL.cleanSyllabus(JSON.parse(r.value)); } catch (e) { /* broken: start list */ } }
  return SYL.defaultSyllabus();
}
async function saveSyllabus(s) {
  const v = JSON.stringify(SYL.cleanSyllabus(s));
  if (await q1("SELECT key FROM settings WHERE key='syllabus'")) await run("UPDATE settings SET value=? WHERE key='syllabus'", v);
  else await run("INSERT INTO settings (key, value) VALUES ('syllabus', ?)", v);
}
// a saved question uses the list's own spelling of its chapter and subtopic (case and spaces may differ in an upload)
async function placeInList(qs, syl) {
  syl = syl || await getSyllabus();
  for (const q of qs) {
    const m = SYL.matchPlace(syl, q.subject, q.chapter, q.topic);
    if (m.subject) q.subject = m.subject;
    if (m.chapter) q.chapter = m.chapter;
    if (m.topic) q.topic = m.topic;
  }
  return qs;
}
app.get("/api/syllabus", auth, admin, wrap(async () => {
  const syl = await getSyllabus();
  const counts = await qa(`SELECT subject, COALESCE(chapter,'') AS chapter, COALESCE(topic,'') AS topic, COUNT(*) AS n FROM questions
     WHERE COALESCE(hidden,0)=0 AND tpl_id IS NULL GROUP BY subject, COALESCE(chapter,''), COALESCE(topic,'')`);
  const gens = await qa(`SELECT subject, COALESCE(chapter,'') AS chapter, COALESCE(topic,'') AS topic, COUNT(*) AS n FROM templates
     WHERE COALESCE(hidden,0)=0 GROUP BY subject, COALESCE(chapter,''), COALESCE(topic,'')`);
  return { syllabus: syl, levels: QLEVELS.map(id => ({ id, name: SYL.LEVEL_NAMES[id], note: SYL.LEVEL_NOTES[id] })), counts, gens,
    changed: !!(await q1("SELECT 1 AS x FROM settings WHERE key='syllabus'")) };
}));
// one change to the list: add, rename, delete or move a subject, chapter or subtopic.
// Renaming changes the questions and generators tagged with the old name. Deleting moves them to the chapter / subtopic chosen,
// or leaves them without one ("untagged"); no question is ever deleted here.
app.post("/api/syllabus", auth, central, wrap(async req => {
  const b = req.body || {}, syl = await getSyllabus();
  const name = str(b.name, 120).trim().replace(/\s+/g, " ");
  const subjKey = Object.keys(syl).find(k => k.toLowerCase() === str(b.subject, 40).trim().toLowerCase());
  const chList = subjKey ? syl[subjKey] : null;
  const chapter = chList && b.chapter != null ? chList.find(c => c.chapter === b.chapter) : null;
  const topicIdx = chapter && b.topic != null ? chapter.topics.indexOf(b.topic) : -1;
  const needSubj = () => chList || bad("That subject is not in the list.");
  const needCh = () => (needSubj(), chapter || bad("That chapter is not in the list. Reload the page."));
  const needTp = () => (needCh(), topicIdx >= 0 || bad("That subtopic is not in the list. Reload the page."));
  const needName = () => name || bad("Type a name.");
  const clash = (list, n, except) => list.some(x => x.toLowerCase() === n.toLowerCase() && x !== except) && bad(`"${n}" is already in the list.`);
  // questions and generators of one subject (any spelling of it)
  const subjSql = "lower(subject)=?", sk = subjKey ? subjKey.toLowerCase() : "";
  let detail = "", moved = 0;
  const both = async (sql, ...a) => { let n = 0; for (const t of ["questions", "templates"]) n += (await run(sql.replace("{T}", t), ...a)).changes; return n; };
  await tx(async () => {
    switch (b.op) {
      case "add-subject": {
        needName(); clash(Object.keys(syl), name); syl[name.slice(0, 40)] = []; detail = `subject ${name}`; break;
      }
      case "delete-subject": {
        needSubj(); if (chList.length) bad("Delete its chapters first."); delete syl[subjKey]; detail = `subject ${subjKey}`; break;
      }
      case "add-chapter": {
        needSubj(); needName(); clash(chList.map(c => c.chapter), name);
        const at = b.after != null ? chList.findIndex(c => c.chapter === b.after) + 1 : chList.length;
        chList.splice(at > 0 ? at : chList.length, 0, { chapter: name, topics: [] }); detail = `${subjKey} chapter ${name}`; break;
      }
      case "add-topic": {
        needCh(); needName(); clash(chapter.topics, name);
        const at = b.after != null ? chapter.topics.indexOf(b.after) + 1 : chapter.topics.length;
        chapter.topics.splice(at > 0 ? at : chapter.topics.length, 0, name); detail = `${subjKey} / ${chapter.chapter}: subtopic ${name}`; break;
      }
      case "rename-chapter": {
        needCh(); needName(); clash(chList.map(c => c.chapter), name, chapter.chapter);
        moved = await both(`UPDATE {T} SET chapter=? WHERE ${subjSql} AND chapter=?`, name, sk, chapter.chapter);
        detail = `${subjKey} chapter ${chapter.chapter} -> ${name}`; chapter.chapter = name; break;
      }
      case "rename-topic": {
        needTp(); needName(); clash(chapter.topics, name, b.topic);
        moved = await both(`UPDATE {T} SET topic=? WHERE ${subjSql} AND chapter=? AND topic=?`, name, sk, chapter.chapter, b.topic);
        detail = `${subjKey} / ${chapter.chapter}: subtopic ${b.topic} -> ${name}`; chapter.topics[topicIdx] = name; break;
      }
      case "move-chapter": case "move-topic": {
        const list = b.op === "move-chapter" ? (needCh(), chList) : (needTp(), chapter.topics);
        const i = b.op === "move-chapter" ? chList.indexOf(chapter) : topicIdx, j = i + (b.dir === "up" ? -1 : 1);
        if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
        break;
      }
      case "delete-chapter": case "delete-topic": {
        const isCh = b.op === "delete-chapter";
        isCh ? needCh() : needTp();
        // where its questions go: another chapter (and subtopic) of the same subject, or nowhere
        let to = null;
        if (b.move_to && b.move_to.chapter) {
          const dc = chList.find(c => c.chapter === b.move_to.chapter && c !== (isCh ? chapter : null));
          if (!dc) bad("Choose a chapter that stays in the list.");
          const dt = b.move_to.topic ? dc.topics.find(t => t === b.move_to.topic && !(dc === chapter && t === b.topic)) : "";
          if (b.move_to.topic && !dt) bad("Choose a subtopic that stays in the list.");
          to = { chapter: dc.chapter, topic: dt || "" };
        }
        if (isCh) {
          moved = to ? await both(`UPDATE {T} SET chapter=?, topic=? WHERE ${subjSql} AND chapter=?`, to.chapter, to.topic, sk, chapter.chapter)
            : await both(`UPDATE {T} SET chapter='', topic='' WHERE ${subjSql} AND chapter=?`, sk, chapter.chapter);
          chList.splice(chList.indexOf(chapter), 1);
          detail = `${subjKey} chapter ${chapter.chapter}`;
        } else {
          moved = to ? await both(`UPDATE {T} SET chapter=?, topic=? WHERE ${subjSql} AND chapter=? AND topic=?`, to.chapter, to.topic, sk, chapter.chapter, b.topic)
            : await both(`UPDATE {T} SET topic='' WHERE ${subjSql} AND chapter=? AND topic=?`, sk, chapter.chapter, b.topic);
          chapter.topics.splice(topicIdx, 1);
          detail = `${subjKey} / ${chapter.chapter}: subtopic ${b.topic}`;
        }
        detail += to ? `; ${moved} moved to ${to.chapter}${to.topic ? " / " + to.topic : ""}` : moved ? `; ${moved} left untagged` : "";
        break;
      }
      default: bad("Unknown change.");
    }
    await saveSyllabus(syl);
  });
  if (!/^move-/.test(b.op)) await audit(req, "chapter list: " + b.op.replace("-", " "), detail);
  return { ok: true, moved, syllabus: await getSyllabus() };
}));

// ------------------------------------------------------------------ tests
const layoutOf = t => OMR.getLayout(t.sheet) || bad("Unknown sheet type.");
async function testRow(t) {
  const layout = OMR.getLayout(t.sheet);
  return { ...t, answer_key: JSON.parse(t.answer_key || "{}"), sheet_title: layout ? layout.title : t.sheet, questions: layout ? OMR.totalQ(layout) : 0,
           batch_ids: (await qa("SELECT batch_id FROM test_batches WHERE test_id=?", t.id)).map(r => r.batch_id) };
}
async function visibleTest(u, id) {
  const t = await q1("SELECT * FROM tests WHERE id=?", Number(id));
  if (!t) throw new HttpError(404, "Test not found.");
  if (u.role === "central") return t;
  const scope = await campusScope(u);
  const ok = await q1(`SELECT 1 AS x FROM test_batches tb JOIN batches b ON b.id=tb.batch_id WHERE tb.test_id=? AND ${inList("b.campus_id", scope)} LIMIT 1`, t.id);
  if (!ok) forbid();
  return t;
}
app.get("/api/tests", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user);
  // papers made only to download (no batch) are listed apart: ?papers=1
  const papers = req.query.papers === "1";
  if (papers && req.user.role !== "central") return [];
  const rows = req.user.role === "central" ? await qa(`SELECT * FROM tests WHERE COALESCE(paper_only,0)=${papers ? 1 : 0} ORDER BY test_date DESC, id DESC`)
    : await qa(`SELECT DISTINCT t.* FROM tests t JOIN test_batches tb ON tb.test_id=t.id JOIN batches b ON b.id=tb.batch_id
          WHERE ${inList("b.campus_id", scope)} ORDER BY t.test_date DESC, t.id DESC`);
  const out = [];
  for (const t of rows) {
    const r = await testRow(t);
    r.result_count = (await q1(`SELECT COUNT(*) AS n FROM results r JOIN users u ON u.id=r.student_id WHERE r.test_id=? AND ${inList("u.campus_id", scope)}`, t.id)).n;
    r.student_count = (await q1(`SELECT COUNT(*) AS n FROM users u JOIN test_batches tb ON tb.batch_id=u.batch_id WHERE tb.test_id=? AND u.role='student' AND u.active=1 AND ${inList("u.campus_id", scope)}`, t.id)).n;
    r.attempt_count = (await q1(`SELECT COUNT(*) AS n FROM attempts a JOIN users u ON u.id=a.student_id WHERE a.test_id=? AND ${inList("u.campus_id", scope)}`, t.id)).n;
    r.linked_count = (await q1("SELECT COUNT(*) AS n FROM test_questions WHERE test_id=?", t.id)).n;
    out.push(r);
  }
  return out;
}));
async function saveTest(req, id) {
  const b = req.body || {};
  const sheet = typeof b.sheet === "string" && b.sheet.length < 600 && OMR.getLayout(b.sheet) ? b.sheet : bad("Choose an OMR sheet type.");
  try { OMR.buildGeometry(OMR.getLayout(sheet)); } catch (e) { bad("This pattern has too many questions for an OMR sheet."); }
  // a paper made only to download is written by no batch: it needs no batch and gets a code of its own when none is typed
  const before = id ? await q1("SELECT paper_only FROM tests WHERE id=?", id) : null;
  const paperOnly = before ? !!before.paper_only : !!b.paper_only;
  let code = str(b.code, 16).replace(/[^A-Za-z0-9_-]/g, "");
  if (!code && paperOnly) {
    const last = (await q1("SELECT MAX(id) AS n FROM tests")).n || 0;
    for (let k = last + 1; !code; k++) if (!(await q1("SELECT 1 AS x FROM tests WHERE code=?", `PAPER${k}`))) code = `PAPER${k}`;
  }
  if (!code) bad("Test code is needed (letters, digits, - or _).");
  if (await q1("SELECT 1 AS x FROM tests WHERE code=? AND id<>?", code, id || 0)) bad(`The code ${code} is already used by another test or paper. Choose another code.`);
  const name = str(b.name, 100) || bad(paperOnly ? "Paper name is needed." : "Test name is needed.");
  const known = new Set((await qa("SELECT id FROM batches")).map(r => r.id));
  const batchIds = paperOnly ? [] : [...new Set((Array.isArray(b.batch_ids) ? b.batch_ids : []).map(Number))].filter(n => known.has(n));
  if (!paperOnly && !batchIds.length) bad("Choose at least one batch.");
  return tx(async () => {
    if (id) {
      const t = (await q1("SELECT * FROM tests WHERE id=?", id)) || bad("Unknown test.");
      if (t.sheet !== sheet && await q1("SELECT 1 AS x FROM results WHERE test_id=? LIMIT 1", id)) bad("Sheets are already read for this test, so its sheet type can't change.");
      await run("UPDATE tests SET code=?, name=?, test_date=?, sheet=? WHERE id=?", code, name, str(b.test_date, 20), sheet, id);
    } else {
      id = await insert("INSERT INTO tests (code, name, test_date, sheet, created_by, paper_only) VALUES (?,?,?,?,?,?)", code, name, str(b.test_date, 20), sheet, req.user.id, paperOnly ? 1 : 0);
    }
    await run("DELETE FROM test_batches WHERE test_id=?", id);
    for (const bid of batchIds) await run("INSERT INTO test_batches (test_id, batch_id) VALUES (?,?)", id, bid);
    return { id };
  });
}
// online (CBT) settings: mode omr | cbt | both, duration in minutes, window as epoch ms
const DEFAULT_MIN = { JM: 180, JM90: 180, RJM: 180, JA: 180, NEET: 200, R180: 180, JMP: 60, JAP: 60, NEETP: 60, DR30: 30 };
async function saveCbt(id, b, sheet) {
  const mode = ["omr", "cbt", "both"].includes(b.mode) ? b.mode : "omr";
  const duration = Math.min(600, Math.max(5, Math.round(Number(b.duration) || DEFAULT_MIN[sheet] || 180)));
  const ms = v => (Number(v) > 0 ? Math.round(Number(v)) : null);
  const opens = ms(b.opens_at), closes = ms(b.closes_at);
  if (mode !== "omr" && opens && closes && closes <= opens) bad("The online test must close after it opens.");
  const maxExits = b.max_exits === undefined || b.max_exits === null || b.max_exits === "" ? 0 : Math.max(0, Math.min(50, Math.round(Number(b.max_exits)) || 0));
  await run("UPDATE tests SET mode=?, duration=?, opens_at=?, closes_at=?, max_exits=? WHERE id=?", mode, duration, opens, closes, maxExits, id);
}
app.post("/api/tests", auth, central, wrap(async req => { const r = await saveTest(req, null); await saveCbt(r.id, req.body || {}, req.body.sheet); return r; }));
app.put("/api/tests/:id", auth, central, wrap(async req => { const r = await saveTest(req, Number(req.params.id)); await saveCbt(Number(req.params.id), req.body || {}, req.body.sheet); return r; }));
app.delete("/api/tests/:id", auth, central, wrap(async req => { await run("DELETE FROM tests WHERE id=?", req.params.id); pruneSoon(); return { ok: true }; }));
app.get("/api/tests/:id", auth, admin, wrap(async req => {
  const t = await testRow(await visibleTest(req.user, req.params.id));
  t.layout = OMR.getLayout(t.sheet);
  t.linked = await qa(`SELECT tq.qno, q.id, q.subject, q.chapter, q.qtype, substr(q.text,1,160) AS text, q.answer, q.fmt FROM test_questions tq
                 JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=? ORDER BY tq.qno`, t.id);
  return t;
}));
// answer key: {qno: answer}; can also pull answers from linked bank questions
app.put("/api/tests/:id/key", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const layout = layoutOf(t), n = OMR.totalQ(layout), types = Object.fromEntries(OMR.questionIndex(layout).map(x => [x.qno, x.sec.qtype]));
  const key = {}, wrong = [];
  const NUM = /^[-+]?(\d+\.?\d*|\.\d+)$/;
  for (const [k, v] of Object.entries(req.body.key || {})) {
    const q = Number(k), a = str(v, 30).toUpperCase().replace(/[\s,]/g, "");
    if (!(q >= 1 && q <= n && a)) continue;
    // a key that can't be marked would quietly mark everyone wrong: refuse it here instead
    const ty = types[q], ok = a === "*" || a === "X" || (ty === "single" || ty === "multi" ? /^([A-D]+|[1-4]+)$/.test(a)
      : a.includes(":") ? a.split(":").length === 2 && a.split(":").every(x => NUM.test(x)) : NUM.test(a));
    if (!ok) wrong.push(`Q${q} "${a}"`);
    key[q] = a;
  }
  if (wrong.length) bad(`These answers can't be used: ${wrong.slice(0, 8).join(", ")}${wrong.length > 8 ? ` and ${wrong.length - 8} more` : ""}. Use letters A–D (or 1–4) for option questions, a number like 12 or 4.25 or a range like 4.2:4.3 for numerical ones, * for bonus and X for dropped.`);
  await run("UPDATE tests SET answer_key=? WHERE id=?", JSON.stringify(key), t.id);
  return { ok: true, count: Object.keys(key).length };
}));
app.put("/api/tests/:id/questions", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const out = await tx(() => saveLinks(t, req.body.links || {})); pruneSoon(); return out;
}));
// link bank questions to question numbers ({qno: question_id}) and fill the answer key from them
async function saveLinks(t, links) {
  const layout = layoutOf(t), idx = OMR.questionIndex(layout);
  {
    const before = (await qa("SELECT qno FROM test_questions WHERE test_id=?", t.id)).map(r => r.qno);
    await run("DELETE FROM test_questions WHERE test_id=?", t.id);
    const key = JSON.parse(t.answer_key || "{}");
    for (const qno of before) if (!(qno in links)) delete key[qno]; // a removed question takes its answer with it
    for (const [k, v] of Object.entries(links)) {
      const qno = Number(k), qid = Number(v);
      const slot = idx.find(x => x.qno === qno);
      const q = await q1("SELECT id, qtype, answer FROM questions WHERE id=?", qid);
      if (!slot || !q) continue;
      const wantNum = slot.sec.qtype === "integer" || slot.sec.qtype === "decimal", isNum = q.qtype === "integer" || q.qtype === "decimal";
      if (wantNum !== isNum) bad(`Q${qno} needs a ${wantNum ? "numerical" : "multiple-choice"} question.`);
      if (slot.sec.qtype === "single" && q.qtype === "multi") bad(`Q${qno} is single-correct, but question ${qid} has more than one correct option.`);
      await run("INSERT INTO test_questions (test_id, qno, question_id) VALUES (?,?,?)", t.id, qno, qid);
      key[qno] = slot.sec.options === "1234" && /^[A-D]$/.test(q.answer) ? String("ABCD".indexOf(q.answer) + 1) : q.answer;
    }
    await run("UPDATE tests SET answer_key=? WHERE id=?", JSON.stringify(key), t.id);
    return { ok: true };
  }
}
// import a paper made outside the portal: question / solution pictures and answers, checked by an admin in the browser
function keyAnswer(v, sec) {
  const s = String(v || "").toUpperCase().replace(/[\s(),]/g, "");
  if (sec.qtype === "integer" || sec.qtype === "decimal") return /^-?\d*\.?\d+$/.test(s) ? s : "";
  return (sec.options === "1234" ? /^[1-4]{1,4}$/ : /^[A-D]{1,4}$/).test(s) ? (sec.qtype === "single" ? s[0] : s) : "";
}
app.post("/api/tests/:id/import", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const layout = layoutOf(t), idx = OMR.questionIndex(layout);
  const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 400) : [];
  const label = str(req.body.label, 60) || t.code, hidden = req.body.bank === false ? 1 : 0;
  const tag = (url, w) => `<p><img class="qimp" src="${url}" style="width:${Math.max(40, Math.min(1400, Math.round(Number(w) || 600)))}px" alt=""></p>`;
  const prepared = [];
  for (const it of items) {
    const slot = idx.find(x => x.qno === Number(it.qno)); if (!slot) continue;
    prepared.push({ slot, img: it.img ? await saveImage(it.img) : "", w: it.w, sol: it.sol ? await saveImage(it.sol) : "", sw: it.sw, answer: keyAnswer(it.answer, slot.sec) });
  }
  return tx(async () => {
    const fresh = await q1("SELECT answer_key FROM tests WHERE id=?", t.id), key = JSON.parse(fresh.answer_key || "{}");
    let questions = 0, answers = 0;
    for (const p of prepared) {
      const qno = p.slot.qno, sec = p.slot.sec;
      if (p.img) {
        const ref = `imp:${t.id}:${qno}`;
        for (const o of await qa("SELECT id FROM questions WHERE ref=?", ref)) { // an earlier import of this question, unless another test uses it
          if (await q1("SELECT 1 AS x FROM test_questions WHERE question_id=? AND test_id<>?", o.id, t.id)) continue;
          await run("DELETE FROM test_questions WHERE question_id=?", o.id); await run("DELETE FROM questions WHERE id=?", o.id);
        }
        const bankAns = sec.options === "1234" && /^[1-4]+$/.test(p.answer) ? [...p.answer].map(d => "ABCD"[d - 1]).join("") : p.answer;
        const id = await insert(`INSERT INTO questions (subject, chapter, topic, qtype, difficulty, text, image, options, answer, solution, created_by, fmt, source, ref, exam, hidden, bank)
                                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'portal')`, cap1(sec.subject), "", "", sec.qtype, sec.qtype === "multi" ? "L4" : "L2", tag(p.img, p.w), "", "[]", bankAns,
                                 p.sol ? tag(p.sol, p.sw) : "", req.user.id, "html", label, ref, "", hidden);
        await run("DELETE FROM test_questions WHERE test_id=? AND qno=?", t.id, qno);
        await run("INSERT INTO test_questions (test_id, qno, question_id) VALUES (?,?,?)", t.id, qno, id);
        questions++;
      }
      if (p.answer) { key[qno] = p.answer; answers++; }
    }
    await run("UPDATE tests SET answer_key=? WHERE id=?", JSON.stringify(key), t.id);
    return { questions, answers };
  });
}));
const cap1 = s => (s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : "");
app.post("/api/tests/:id/publish", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  await run("UPDATE tests SET published=? WHERE id=?", req.body.published ? 1 : 0, t.id);
  return { ok: true };
}));
// students who sit this test (for printing personalised sheets), limited to the admin's campuses
app.get("/api/tests/:id/roster", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const scope = await campusScope(req.user);
  return qa(`SELECT u.id, u.roll, u.name, u.batch_id, u.campus_id FROM users u JOIN test_batches tb ON tb.batch_id=u.batch_id
             WHERE tb.test_id=? AND u.role='student' AND u.active=1 AND ${inList("u.campus_id", scope)} ORDER BY u.roll`, t.id);
}));
// save answers read from OMR scans (the browser reads the sheets; the server checks and stores)
app.post("/api/tests/:id/results", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const layout = layoutOf(t), n = OMR.totalQ(layout);
  const rows = Array.isArray(req.body.rows) ? req.body.rows : bad("No sheets sent.");
  const scope = await campusScope(req.user);
  const roster = new Map((await qa(`SELECT u.id, u.roll, u.campus_id FROM users u JOIN test_batches tb ON tb.batch_id=u.batch_id
                                    WHERE tb.test_id=? AND u.role='student'`, t.id)).map(s => [String(s.roll).replace(/^0+/, ""), s]));
  const saved = [], rejected = [];
  await tx(async () => {
    for (const r of rows) {
      const st = roster.get(str(r.roll, 20).replace(/^0+/, ""));
      if (!st) { rejected.push({ roll: r.roll, error: "No student with this roll number in this test's batches." }); continue; }
      if (!inScope(scope, st.campus_id)) { rejected.push({ roll: r.roll, error: `This student belongs to another ${LBS().campus}.` }); continue; }
      const answers = {};
      for (const [k, v] of Object.entries(r.answers || {})) { const q = Number(k); if (q >= 1 && q <= n) answers[q] = str(v, 12); }
      await run(`INSERT INTO results (test_id, student_id, answers, source, uploaded_by) VALUES (?,?,?,?,?)
           ON CONFLICT(test_id, student_id) DO UPDATE SET answers=excluded.answers, source=excluded.source, uploaded_by=excluded.uploaded_by, uploaded_at=datetime('now')`,
        t.id, st.id, JSON.stringify(answers), str(r.source, 200), req.user.id);
      dropScores(t.id); markStale(t.id); saved.push(r.roll);
    }
  });
  return { saved: saved.length, rejected };
}));

// marks for every result of a test, scored now from the stored key (so key changes re-score instantly)
async function scoreTest(t) {
  const layout = layoutOf(t);
  const key = JSON.parse(t.answer_key || "{}");
  const rows = await qa(`SELECT r.student_id, r.answers, r.uploaded_at, u.roll, u.name, u.batch_id, u.campus_id, u.zone_id
                   FROM results r JOIN users u ON u.id=r.student_id WHERE r.test_id=?`, t.id);
  const scored = OMR.scoreAll(rows.map(r => ({ roll: r.roll, test: t.code, paper: "", layout: t.sheet, status: "OK", answers: JSON.parse(r.answers) })),
    { "*": key }, OMR.getLayout);
  scored.forEach((s, i) => Object.assign(s, { student_id: rows[i].student_id, name: rows[i].name, batch_id: rows[i].batch_id,
    campus_id: rows[i].campus_id, zone_id: rows[i].zone_id }));
  // ranks: overall, within campus, within batch
  const rankBy = (k, field) => {
    const groups = {};
    scored.forEach(s => (groups[k(s)] = groups[k(s)] || []).push(s));
    for (const g of Object.values(groups)) {
      g.sort((a, b) => b.total - a.total);
      g.forEach((s, i) => (s[field] = i > 0 && g[i - 1].total === s.total ? g[i - 1][field] : i + 1));
      g.forEach(s => (s[field + "_of"] = g.length));
    }
  };
  rankBy(() => "all", "rank_all"); rankBy(s => s.campus_id, "rank_campus"); rankBy(s => s.batch_id, "rank_batch");
  const max = layout.sections.reduce((a, s) => a + s.count * s.marks.correct, 0);
  return { scored, max, layout, keyCount: Object.keys(key).length };
}
app.get("/api/tests/:id/analysis", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const { scored, max, layout, keyCount } = await scoredCached(t);
  const scope = await campusScope(req.user);
  const mine = scored.filter(s => inScope(scope, s.campus_id));
  const subjects = [...new Set(layout.sections.map(s => s.subject))];
  const names = {};
  for (const tbl of ["zones", "campuses", "batches"]) names[tbl] = new Map((await qa(`SELECT id, name FROM ${tbl}`)).map(r => [r.id, r.name]));
  const group = (k, tbl) => {
    const g = {};
    for (const s of mine) { const id = s[k]; (g[id] = g[id] || []).push(s); }
    return Object.entries(g).map(([id, list]) => { const a = list.map(x => x.total);
      return { id: Number(id), name: names[tbl].get(Number(id)) || "?", n: a.length,
        avg: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1), top: Math.max(...a),
        subjects: Object.fromEntries(subjects.map(sb => [sb, +(list.reduce((x, y) => x + ((y.subjects || {})[sb] || 0), 0) / list.length).toFixed(1)])) }; });
  };
  const perQ = {};
  for (const s of mine) for (const d of s.detail) {
    if (d.result === "nokey" || d.result === "extra") continue;
    const p = (perQ[d.q] = perQ[d.q] || { q: d.q, subject: d.subject, n: 0, right: 0, blank: 0 });
    p.n++; if (d.result === "correct" || d.result === "bonus") p.right++; if (d.result === "blank") p.blank++;
  }
  const expected = (await q1(`SELECT COUNT(*) AS n FROM users u JOIN test_batches tb ON tb.batch_id=u.batch_id
                       WHERE tb.test_id=? AND u.role='student' AND u.active=1 AND ${inList("u.campus_id", scope)}`, t.id)).n;
  return {
    test: await testRow(t), max, subjects, keyCount, total_questions: OMR.totalQ(layout), expected,
    subject_max: layout.sections.reduce((m, x) => ((m[x.subject] = (m[x.subject] || 0) + x.count * x.marks.correct), m), {}),
    subject_avg: Object.fromEntries(subjects.map(sb => [sb, mine.length ? +(mine.reduce((x, y) => x + ((y.subjects || {})[sb] || 0), 0) / mine.length).toFixed(1) : 0])),
    students: mine.map(s => ({ student_id: s.student_id, roll: s.roll, name: s.name, batch_id: s.batch_id, campus_id: s.campus_id,
      zone_id: s.zone_id, total: s.total, subjects: s.subjects, correct: s.correct, partial: s.partial, wrong: s.wrong, blank: s.blank,
      rank_all: s.rank_all, rank_all_of: s.rank_all_of, rank_campus: s.rank_campus, rank_batch: s.rank_batch })),
    by_zone: req.user.role === "central" ? group("zone_id", "zones") : [],
    by_campus: req.user.role !== "campus" ? group("campus_id", "campuses") : [],
    by_batch: group("batch_id", "batches"),
    questions: Object.values(perQ).sort((a, b) => a.q - b.q),
    order: await subjectOrder(t, mine),
  };
}));
app.get("/api/tests/:id/student/:sid", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const st = (await q1("SELECT id, campus_id FROM users WHERE id=?", Number(req.params.sid))) || bad("Unknown student.");
  if (!inScope(await campusScope(req.user), st.campus_id)) forbid();
  return studentReport(t, st.id);
}));
// what every student's report of one test shares (worked out once per marking, not once per student)
const testShared = new WeakMap();
async function sharedOf(t, val) {
  let p = testShared.get(val);
  if (!p) { p = (async () => {
    const { scored, layout } = val;
    const linked = Object.fromEntries((await withPassages(await qa(`SELECT tq.qno, q.text, q.image, q.options, q.solution, q.chapter, q.topic, q.difficulty, q.fmt, q.source, q.passage_id FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=?`, t.id)))
      .map(r => [r.qno, mergePassage({ text: r.text, image: r.image, options: JSON.parse(r.options || "[]"), solution: r.solution, chapter: r.chapter, topic: r.topic, level: r.difficulty, fmt: r.fmt, source: r.source, passage: r.passage })]));
    // how the whole institute did on each question, and the average time spent (online tests)
    const rightN = {}, tried = {};
    for (const x of scored) for (const d of x.detail) { if (["correct", "bonus"].includes(d.result)) rightN[d.q] = (rightN[d.q] || 0) + 1; if (["correct", "bonus", "wrong", "partial"].includes(d.result)) tried[d.q] = (tried[d.q] || 0) + 1; }
    const atts = await qa("SELECT state FROM attempts WHERE test_id=? AND submitted_at IS NOT NULL", t.id), avgTime = {};
    for (const a of atts) { const tm = parseJ(a.state, {}).time || {}; for (const k in tm) avgTime[k] = (avgTime[k] || 0) + (Number(tm[k]) || 0) / atts.length; }
    const byId = new Map(scored.map(x => [x.student_id, x])), byBatch = new Map();
    for (const x of scored) { if (!byBatch.has(x.batch_id)) byBatch.set(x.batch_id, []); byBatch.get(x.batch_id).push(x); }
    const subjects = [...new Set(layout.sections.map(x => x.subject))];
    const avg = a => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0);
    const subjAll = Object.fromEntries(subjects.map(k => { const all = scored.map(x => (x.subjects || {})[k] || 0); return [k, { avg: avg(all), top: Math.max(...all), sorted: all.slice().sort((x, y) => y - x) }]; }));
    return { linked, rightN, tried, avgTime, hasTimes: atts.length > 0, byId, byBatch, subjects, subjAll, avg,
      fullOf: Object.fromEntries(OMR.questionIndex(layout).map(x => [x.qno, x.sec])), all_avg: avg(scored.map(x => x.total)), top_total: Math.max(...scored.map(x => x.total)),
      subject_max: layout.sections.reduce((m, x) => ((m[x.subject] = (m[x.subject] || 0) + x.count * x.marks.correct), m), {}) };
  })(); testShared.set(val, p); }
  return p;
}
// rank = 1 + how many scored more (list sorted high to low)
const rankAbove = (sorted, mine) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] > mine) lo = m + 1; else hi = m; } return lo + 1; };
async function studentReport(t, studentId) {
  const sh = { ...(await storedScores(t)) }, max = sh.max, layout = layoutOf(t);   // a copy: the saved summary is shared
  const mineRow = await q1("SELECT student_id, batch_id, campus_id, zone_id, head FROM score_rows WHERE test_id=? AND student_id=?", t.id, studentId);
  const res = mineRow && await q1("SELECT answers FROM results WHERE test_id=? AND student_id=?", t.id, studentId);
  if (!mineRow || !res) throw new HttpError(404, "No sheet read for this student yet.");
  const s = { ...headOf(mineRow), detail: markOne(t, res.answers).detail };
  const scored = { length: sh.n };
  const linkedRows = await withPassages(await qa(`SELECT tq.qno, q.text, q.image, q.options, q.solution, q.chapter, q.topic, q.difficulty, q.fmt, q.source, q.passage_id FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=?`, t.id));
  sh.linked = Object.fromEntries(linkedRows.map(r => [r.qno, mergePassage({ text: r.text, image: r.image, options: JSON.parse(r.options || "[]"), solution: r.solution, chapter: r.chapter, topic: r.topic, level: r.difficulty, fmt: r.fmt, source: r.source, passage: r.passage })]));
  sh.fullOf = Object.fromEntries(OMR.questionIndex(layout).map(x => [x.qno, x.sec]));
  sh.avg = a => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0);
  sh.byBatch = new Map([[s.batch_id, (await qa("SELECT student_id, batch_id, campus_id, zone_id, head FROM score_rows WHERE test_id=? AND batch_id=?", t.id, s.batch_id)).map(headOf)]]);
  const mineAtt = await q1("SELECT started_at, submitted_at, state FROM attempts WHERE test_id=? AND student_id=? AND submitted_at IS NOT NULL", t.id, studentId);
  const myTime = mineAtt ? parseJ(mineAtt.state, {}).time || {} : null;
  const batchMates = sh.byBatch.get(s.batch_id) || [s], avg = sh.avg;
  const rankIn = (list, k) => { const mine = (s.subjects || {})[k] || 0; return { rank: 1 + list.filter(x => ((x.subjects || {})[k] || 0) > mine).length, of: list.length }; };
  const subject_detail = sh.subjects.map(k => {
    const d = s.detail.filter(x => x.subject === k), cnt = r => d.filter(x => r.includes(x.result)).length;
    const right = cnt(["correct", "bonus"]), wrong = cnt(["wrong"]), partial = cnt(["partial"]), blank = cnt(["blank"]);
    const mine = (s.subjects || {})[k] || 0, A = sh.subjAll[k];
    return { subject: k, marks: mine, right, wrong, partial, blank, questions: d.length,
      accuracy: right + wrong + partial ? Math.round(((right + partial * 0.5) / (right + wrong + partial)) * 100) : null,
      rank_batch: rankIn(batchMates, k), rank_all: { rank: rankAbove(A.sorted, mine), of: scored.length }, batch_avg: avg(batchMates.map(x => (x.subjects || {})[k] || 0)), all_avg: A.avg, top: A.top };
  });
  const who = (await q1("SELECT name, roll FROM users WHERE id=?", studentId)) || {};
  return { test: { id: t.id, code: t.code, name: t.name, test_date: t.test_date, sheet_title: layout.title, sheet: layout.id }, max, subject_detail,
    student: { name: who.name || "", roll: who.roll || "" }, source: (await q1("SELECT source FROM results WHERE test_id=? AND student_id=?", t.id, studentId) || {}).source || "",
    batch_avg: avg(batchMates.map(x => x.total)), all_avg: sh.all_avg, top_total: sh.top_total,
    subjects: sh.subjects, subject_max: sh.subject_max,
    total: s.total, by_subject: s.subjects, correct: s.correct, partial: s.partial, wrong: s.wrong, blank: s.blank,
    rank_all: s.rank_all, rank_all_of: s.rank_all_of, rank_campus: s.rank_campus, rank_campus_of: s.rank_campus_of,
    rank_batch: s.rank_batch, rank_batch_of: s.rank_batch_of,
    attempt: mineAtt ? { started_at: mineAtt.started_at, submitted_at: mineAtt.submitted_at, duration: t.duration || null } : null,
    detail: s.detail.map(d => ({ ...d, full: (sh.fullOf[d.q] || {}).marks ? sh.fullOf[d.q].marks.correct : 0, question: sh.linked[d.q] || null, right_pct: scored.length ? Math.round(((sh.rightN[d.q] || 0) / scored.length) * 100) : 0,
      tried_pct: scored.length ? Math.round(((sh.tried[d.q] || 0) / scored.length) * 100) : 0,
      time: myTime ? Math.round(myTime[d.q] || 0) : null, avg_time: myTime ? Math.round(sh.avgTime[d.q] || 0) : null })) };
}

// ------------------------------------------------------------------ toppers of one test: rank lists, best zone / campus, counts in top N
app.get("/api/tests/:id/toppers", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const { scored, max, layout } = await scoredCached(t);
  const scope = await campusScope(req.user);
  const names = {};
  for (const tbl of ["zones", "campuses", "batches"]) names[tbl] = new Map((await qa(`SELECT id, name FROM ${tbl}`)).map(r => [r.id, r.name]));
  const subjects = [...new Set(layout.sections.map(s => s.subject))];
  const all = scored.slice().sort((a, b) => a.rank_all - b.rank_all);
  const mine = all.filter(s => inScope(scope, s.campus_id));
  const students = mine.map(s => ({ rank: s.rank_all, of: s.rank_all_of, roll: s.roll, name: s.name, total: s.total, pct: +((s.total / max) * 100).toFixed(1),
    subjects: s.subjects, correct: s.correct, wrong: s.wrong, zone_id: s.zone_id, campus_id: s.campus_id, batch_id: s.batch_id,
    zone: names.zones.get(s.zone_id) || "", campus: names.campuses.get(s.campus_id) || "", batch: names.batches.get(s.batch_id) || "" }));
  // counts of each campus / zone among the institute's top N
  const cuts = [20, 50, 100, 500];
  const summary = (key, tbl) => {
    const g = new Map();
    for (const s of mine) {
      const id = s[key]; if (!g.has(id)) g.set(id, { id, name: names[tbl].get(id) || "?", zone: key === "campus_id" ? names.zones.get(s.zone_id) || "" : "", n: 0, sum: 0, sub: {}, best: null, top: {} });
      const x = g.get(id); x.n++; x.sum += s.total; for (const k of subjects) x.sub[k] = (x.sub[k] || 0) + ((s.subjects || {})[k] || 0); if (!x.best || s.rank_all < x.best.rank) x.best = { rank: s.rank_all, name: s.name, roll: s.roll };
      for (const c of cuts) if (s.rank_all <= c) x.top[c] = (x.top[c] || 0) + 1;
    }
    return [...g.values()].map(x => ({ id: x.id, name: x.name, zone: x.zone, n: x.n, avg_pct: +((x.sum / x.n / max) * 100).toFixed(1), best: x.best, top: x.top,
      subjects: Object.fromEntries(subjects.map(k => [k, +(x.sub[k] / x.n).toFixed(1)])) }));
  };
  const subject_max = layout.sections.reduce((m, x) => ((m[x.subject] = (m[x.subject] || 0) + x.count * x.marks.correct), m), {});
  return { test: { id: t.id, code: t.code, name: t.name, test_date: t.test_date }, max, subjects, subject_max, appeared: all.length, cuts, students,
    zones: req.user.role === "central" ? summary("zone_id", "zones") : [], campuses: req.user.role !== "campus" ? summary("campus_id", "campuses") : summary("campus_id", "campuses") };
}));

// ------------------------------------------------------------------ analysis dashboard: trend across tests
// marks are cached per test and recomputed only when results or the key change
// marking a test is the heaviest work the server does, so each test is marked once and shared by every request;
// marked again when its results or key change (or after a minute, so renamed or moved students show), and only the most recent tests are kept
const scoreCache = new Map(), SCORE_TTL = 60e3, SCORE_ROWS_MAX = 40000;
let scoreRows = 0;
const dropScores = id => { const h = scoreCache.get(Number(id)); if (h) { scoreRows -= h.rows; scoreCache.delete(Number(id)); } };
async function scoredCached(t) {
  const sig = await q1("SELECT COUNT(*) AS n, MAX(uploaded_at) AS m FROM results WHERE test_id=?", t.id);
  const key = `${sig.n}|${sig.m}|${t.answer_key}|${t.sheet}`;
  const hit = scoreCache.get(t.id);
  if (hit && hit.key === key && Date.now() - hit.at < SCORE_TTL) { scoreCache.delete(t.id); scoreCache.set(t.id, hit); return hit.val; }
  dropScores(t.id);
  const entry = { key, at: Date.now(), rows: 0, val: scoreTest(t) };
  scoreCache.set(t.id, entry);
  try {
    const v = await entry.val;
    if (scoreCache.get(t.id) === entry) { entry.rows = v.scored.length; scoreRows += entry.rows;
      for (const [id] of scoreCache) { if (scoreRows <= SCORE_ROWS_MAX || scoreCache.size <= 1) break; if (id !== t.id) dropScores(id); } }
    return v;
  } catch (e) { if (scoreCache.get(t.id) === entry) scoreCache.delete(t.id); throw e; }
}
// ---- marks saved once per test, so student pages never mark a whole test again
// score_rows: each student's total, subject marks and ranks; score_tests: the test's averages and how many got each question right.
// They are made again only when the test's results, key or sheet change (or once an hour, so moved or renamed students show).
const staleScores = new Set(), storingScores = new Map(), summaryMem = new Map(), STORE_MAX_AGE = 60 * 60e3, SUMMARY_MEM_MAX = 100;
async function scoreSig(t) {
  const r = await q1("SELECT COUNT(*) AS n, MAX(uploaded_at) AS m FROM results WHERE test_id=?", t.id);
  return `${r.n}|${r.m}|` + crypto.createHash("sha1").update(`${t.answer_key || ""}|${t.sheet}`).digest("hex");
}
const SCORE_HEAD = ["total", "subjects", "correct", "partial", "wrong", "blank", "rank_all", "rank_all_of", "rank_campus", "rank_campus_of", "rank_batch", "rank_batch_of"];
async function storedScores(t) {
  const id = Number(t.id);
  if (storingScores.has(id)) return storingScores.get(id);
  const sig = await scoreSig(t), fresh = x => x && x.sig === sig && !staleScores.has(id) && Date.now() - x.at < STORE_MAX_AGE;
  const mem = summaryMem.get(id);
  if (fresh(mem)) return mem.val;
  const row = await q1("SELECT sig, at, summary FROM score_tests WHERE test_id=?", id);
  const saved = row && { sig: row.sig, at: Number(row.at), val: parseJ(row.summary, null) };
  if (fresh(saved) && saved.val) return remember(id, saved);
  const p = (async () => {
    staleScores.delete(id);
    const val = await scoredCached(t), { scored, max, layout } = val;
    const subjects = [...new Set(layout.sections.map(x => x.subject))];
    const avg = a => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0);
    const rightN = {}, tried = {};
    for (const x of scored) for (const d of x.detail) { if (["correct", "bonus"].includes(d.result)) rightN[d.q] = (rightN[d.q] || 0) + 1; if (["correct", "bonus", "wrong", "partial"].includes(d.result)) tried[d.q] = (tried[d.q] || 0) + 1; }
    const atts = await qa("SELECT state FROM attempts WHERE test_id=? AND submitted_at IS NOT NULL", id), avgTime = {};
    for (const a of atts) { const tm = parseJ(a.state, {}).time || {}; for (const k in tm) avgTime[k] = (avgTime[k] || 0) + (Number(tm[k]) || 0) / atts.length; }
    const summary = { max, n: scored.length, subjects, rightN, tried, avgTime, hasTimes: atts.length > 0,
      subject_max: layout.sections.reduce((m, x) => ((m[x.subject] = (m[x.subject] || 0) + x.count * x.marks.correct), m), {}),
      all_avg: avg(scored.map(x => x.total)), top_total: scored.length ? Math.max(...scored.map(x => x.total)) : 0,
      subjAll: Object.fromEntries(subjects.map(k => { const all = scored.map(x => (x.subjects || {})[k] || 0); return [k, { avg: avg(all), top: all.length ? Math.max(...all) : 0, sorted: all.slice().sort((x, y) => y - x) }]; })) };
    await tx(async () => {
      await run("DELETE FROM score_rows WHERE test_id=?", id);
      for (let i = 0; i < scored.length; i += 100) {
        const part = scored.slice(i, i + 100), args = [];
        for (const x of part) args.push(id, x.student_id, x.batch_id, x.campus_id, x.zone_id, JSON.stringify(Object.fromEntries(SCORE_HEAD.map(k => [k, x[k]]))));
        await run(`INSERT INTO score_rows (test_id, student_id, batch_id, campus_id, zone_id, head) VALUES ${part.map(() => "(?,?,?,?,?,?)").join(",")}`, ...args);
      }
      await run("DELETE FROM score_tests WHERE test_id=?", id);
      await run("INSERT INTO score_tests (test_id, sig, at, summary) VALUES (?,?,?,?)", id, sig, Date.now(), JSON.stringify(summary));
    });
    return remember(id, { sig, at: Date.now(), val: summary });
  })();
  storingScores.set(id, p);
  try { return await p; } finally { storingScores.delete(id); }
}
function remember(id, entry) {
  summaryMem.delete(id); summaryMem.set(id, entry);
  while (summaryMem.size > SUMMARY_MEM_MAX) summaryMem.delete(summaryMem.keys().next().value);
  return entry.val;
}
const markStale = id => { staleScores.add(Number(id)); summaryMem.delete(Number(id)); };
// one student's marked answers for one test, without marking anybody else
function markOne(t, answers) {
  return OMR.scoreAll([{ roll: "", test: t.code, paper: "", layout: t.sheet, status: "OK", answers: parseJ(answers, {}) }], { "*": parseJ(t.answer_key, {}) }, OMR.getLayout)[0];
}
const headOf = r => ({ ...parseJ(r.head, {}), student_id: r.student_id, batch_id: r.batch_id, campus_id: r.campus_id, zone_id: r.zone_id });
app.get("/api/dashboard", auth, admin, wrap(async req => {
  const u = req.user, qy = req.query;
  const scope = await campusScope(u);
  const names = {};
  for (const tbl of ["zones", "campuses", "batches"]) names[tbl] = new Map((await qa(`SELECT id, name FROM ${tbl}`)).map(r => [r.id, r.name]));
  const batchInfo = new Map((await qa("SELECT b.id, b.level, b.campus_id, c.zone_id FROM batches b JOIN campuses c ON c.id=b.campus_id")).map(r => [r.id, r]));
  const campusZone = new Map((await qa("SELECT id, zone_id FROM campuses")).map(r => [r.id, r.zone_id]));
  const zoneId = Number(qy.zone_id) || null, campusId = Number(qy.campus_id) || null, level = String(qy.level || "");
  const by = ["all", "zone", "campus", "batch"].includes(qy.by) ? qy.by : "all";
  // tests that have results, oldest first
  let tests = await qa(`SELECT t.* FROM tests t WHERE EXISTS (SELECT 1 FROM results r WHERE r.test_id=t.id) ORDER BY COALESCE(NULLIF(t.test_date,''), t.created_at), t.id`);
  const allSheets = [...new Set(tests.map(t => t.sheet))];
  if (qy.sheet) tests = tests.filter(t => t.sheet === qy.sheet);
  if (qy.published === "1") tests = tests.filter(t => t.published);
  const keep = s => inScope(scope, s.campus_id) && (!zoneId || s.zone_id === zoneId) && (!campusId || s.campus_id === campusId)
    && (!level || (batchInfo.get(s.batch_id) || {}).level === level);
  const gkey = s => (by === "zone" ? s.zone_id : by === "campus" ? s.campus_id : by === "batch" ? s.batch_id : 0);
  const gname = id => (by === "zone" ? names.zones.get(id) : by === "campus" ? names.campuses.get(id) : by === "batch" ? names.batches.get(id) : "All students") || "?";
  const outTests = [], groups = new Map(), subjects = new Set();
  for (const t of tests) {
    const sum = await storedScores(t), max = sum.max, smax = sum.subject_max;
    const mine = (await qa(`SELECT student_id, batch_id, campus_id, zone_id, head FROM score_rows WHERE test_id=? AND ${inList("campus_id", scope)}`, t.id)).map(headOf).filter(keep);
    if (!mine.length || !max) continue;
    const pct = s => (s.total / max) * 100;
    const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
    const sub = {};
    for (const k of Object.keys(smax)) { subjects.add(k); const v = mine.map(s => ((s.subjects || {})[k] || 0) / smax[k] * 100); sub[k] = +avg(v).toFixed(1); }
    const pcts = mine.map(pct);
    outTests.push({ id: t.id, code: t.code, name: t.name, test_date: t.test_date, sheet: t.sheet, max, n: mine.length,
      avg_pct: +avg(pcts).toFixed(1), avg_marks: +avg(mine.map(s => s.total)).toFixed(1), top_pct: +Math.max(...pcts).toFixed(1),
      above60: Math.round((pcts.filter(p => p >= 60).length / pcts.length) * 100), subjects: sub });
    const byG = {};
    for (const s of mine) (byG[gkey(s)] = byG[gkey(s)] || []).push(pct(s));
    for (const [gid, arr] of Object.entries(byG)) {
      const id = Number(gid);
      if (!groups.has(id)) groups.set(id, { id, name: gname(id), zone_id: by === "campus" ? campusZone.get(id) : by === "batch" ? (batchInfo.get(id) || {}).zone_id : null,
        campus_id: by === "batch" ? (batchInfo.get(id) || {}).campus_id : null, points: {} });
      groups.get(id).points[t.id] = { avg_pct: +avg(arr).toFixed(1), n: arr.length };
    }
  }
  const last = Number(qy.last) || 0;
  const shown = last ? outTests.slice(-last) : outTests;
  const ids = new Set(shown.map(t => t.id));
  const gl = [...groups.values()].map(g => { for (const k of Object.keys(g.points)) if (!ids.has(Number(k))) delete g.points[k]; return g; })
    .filter(g => Object.keys(g.points).length).sort((a, b) => a.name.localeCompare(b.name));
  const options = {
    zones: u.role === "central" ? [...names.zones].map(([id, name]) => ({ id, name })) : [],
    campuses: (await qa(`SELECT c.id, c.name, c.zone_id FROM campuses c WHERE ${inList("c.id", scope)} ORDER BY c.name`)),
    levels: [...new Set([...batchInfo.values()].map(b => b.level).filter(Boolean))].sort(),
    sheets: allSheets.map(k => ({ id: k, title: (OMR.getLayout(k) || {}).title || k })),
  };
  return { by, tests: shown, groups: gl, subjects: [...subjects], options, role: u.role };
}));

// ------------------------------------------------------------------ what the institute calls its two levels (default Region / Centre)
const LABEL_DEF = { zone: "Region", campus: "Centre" };
let labelCache = { ...LABEL_DEF };
const plWord = w => (/(s|x|ch|sh)$/i.test(w) ? w + "es" : /[^aeiou]y$/i.test(w) ? w.slice(0, -1) + "ies" : w + "s");
function LBS() {
  const z = labelCache.zone, c = labelCache.campus, low = w => w.toLowerCase();
  return { Zone: z, zone: low(z), Zones: plWord(z), zones: low(plWord(z)), Campus: c, campus: low(c), Campuses: plWord(c), campuses: low(plWord(c)) };
}
async function loadLabels() {
  const out = { ...LABEL_DEF };
  for (const r of await qa("SELECT key, value FROM settings WHERE key IN ('label.zone','label.campus')")) if (String(r.value || "").trim()) out[r.key.slice(6)] = r.value.trim();
  labelCache = out; return out;
}
app.get("/api/settings/labels", auth, admin, wrap(() => loadLabels()));
app.put("/api/settings/labels", auth, central, wrap(async req => {
  const b = req.body || {};
  for (const k of ["zone", "campus"]) {
    const v = String(b[k] ?? "").trim();
    if (v && !/^[A-Za-z][A-Za-z -]{1,23}$/.test(v)) bad("Use a short word of letters only, e.g. Region, Centre, Branch.");
    await run("DELETE FROM settings WHERE key=?", "label." + k);
    if (v) await run("INSERT INTO settings (key, value) VALUES (?,?)", "label." + k, v);
  }
  await audit(req, "Changed level names", `${b.zone || LABEL_DEF.zone} / ${b.campus || LABEL_DEF.campus}`);
  return loadLabels();
}));

// ------------------------------------------------------------------ printed papers: heading settings and paper data
const PAPER_KEYS = { institute: 120, tagline: 160, logo: 400_000, instructions: 4000 };
async function paperSettings() {
  const out = { institute: "", tagline: "", logo: "", instructions: "" };
  for (const r of await qa("SELECT key, value FROM settings WHERE key LIKE 'paper.%'")) out[r.key.slice(6)] = r.value;
  return out;
}
app.get("/api/settings/paper", auth, admin, wrap(() => paperSettings()));
// ================================================================ attendance (manual, one record per batch per day)
// Everyone is present unless marked absent. The record keeps who was in the batch that day, so later moves don't change it.
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) && !isNaN(Date.parse(d));
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
// a question in a test that is still to be written (not published) is kept away from students. A paper made only to download is
// never published, so it keeps its questions away only until its date has passed (or not at all when it has no date).
const heldX = () => `x.published=0 AND (COALESCE(x.paper_only,0)=0 OR COALESCE(x.test_date,'') >= '${todayIST()}')`;
async function attBatch(req, id) {
  const b = await q1("SELECT * FROM batches WHERE id=?", Number(id));
  if (!b) bad("Choose a batch.");
  if (!inScope(await campusScope(req.user), b.campus_id)) forbid();
  return b;
}
const attStudents = batchId => qa("SELECT id, name, roll FROM users WHERE role='student' AND active=1 AND batch_id=? ORDER BY roll, name", batchId);
// the batches this admin can take, with today's status
app.get("/api/attendance/today", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user), day = isDay(req.query.day) ? req.query.day : todayIST();
  const batches = await qa(`SELECT b.id, b.name, b.campus_id, (SELECT COUNT(*) FROM users u WHERE u.batch_id=b.id AND u.role='student' AND u.active=1) AS n
    FROM batches b WHERE ${inList("b.campus_id", scope)} ORDER BY b.name`);
  const recs = new Map((await qa(`SELECT batch_id, students, absent, taken_at FROM attendance WHERE day=? AND ${inList("batch_id", batches.map(b => b.id))}`, day)).map(r => [r.batch_id, r]));
  return { day, batches: batches.filter(b => Number(b.n) > 0).map(b => { const r = recs.get(b.id);
    return { id: b.id, name: b.name, campus_id: b.campus_id, students: Number(b.n), taken: !!r, absent: r ? JSON.parse(r.absent).length : null, present: r ? JSON.parse(r.students).length - JSON.parse(r.absent).length : null }; }) };
}));
// one batch on one day: its students, and who was marked absent (if taken)
app.get("/api/attendance", auth, admin, wrap(async req => {
  const b = await attBatch(req, req.query.batch_id), day = isDay(req.query.day) ? req.query.day : todayIST();
  const r = await q1("SELECT a.*, u.name AS who FROM attendance a LEFT JOIN users u ON u.id=a.taken_by WHERE a.batch_id=? AND a.day=?", b.id, day);
  return { day, today: todayIST(), batch: { id: b.id, name: b.name }, students: await attStudents(b.id),
    record: r ? { absent: JSON.parse(r.absent), students: JSON.parse(r.students), who: r.who || "", at: Number(r.taken_at) } : null };
}));
app.put("/api/attendance", auth, admin, wrap(async req => {
  const body = req.body || {}, b = await attBatch(req, body.batch_id);
  const day = isDay(body.day) ? body.day : bad("Choose the date.");
  if (day > todayIST()) bad("Attendance can't be taken for a future date.");
  const studs = (await attStudents(b.id)).map(x => x.id), inBatch = new Set(studs);
  const absent = [...new Set((Array.isArray(body.absent) ? body.absent : []).map(Number))].filter(id => inBatch.has(id));
  const old = await q1("SELECT id, students FROM attendance WHERE batch_id=? AND day=?", b.id, day);
  // a student who has left the batch since stays in that day's record
  const all = old ? [...new Set([...JSON.parse(old.students), ...studs])] : studs;
  if (old) await run("UPDATE attendance SET students=?, absent=?, taken_by=?, taken_at=? WHERE id=?", JSON.stringify(all), JSON.stringify(absent), req.user.id, Date.now(), old.id);
  else await run(`INSERT INTO attendance (batch_id, day, students, absent, taken_by, taken_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(batch_id, day) DO UPDATE SET students=excluded.students, absent=excluded.absent, taken_by=excluded.taken_by, taken_at=excluded.taken_at`,
    b.id, day, JSON.stringify(all), JSON.stringify(absent), req.user.id, Date.now());
  return { ok: true, present: all.length - absent.length, absent: absent.length };
}));
// a month of one batch: each student's absent days and attendance %
app.get("/api/attendance/report", auth, admin, wrap(async req => {
  const b = await attBatch(req, req.query.batch_id);
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? req.query.month : todayIST().slice(0, 7);
  const recs = await qa("SELECT day, students, absent FROM attendance WHERE batch_id=? AND day LIKE ? ORDER BY day", b.id, month + "-%");
  const days = recs.map(r => ({ day: r.day, students: new Set(JSON.parse(r.students)), absent: new Set(JSON.parse(r.absent)) }));
  const ids = [...new Set(days.flatMap(d => [...d.students]))], names = new Map((await qa(`SELECT id, name, roll, batch_id, active FROM users WHERE ${inList("id", ids)}`)).map(u => [u.id, u]));
  const current = await attStudents(b.id); for (const u of current) if (!names.has(u.id)) names.set(u.id, u);
  const rows = [...names.values()].map(u => { const mine = days.filter(d => d.students.has(u.id)), ab = mine.filter(d => d.absent.has(u.id)).map(d => d.day);
    return { id: u.id, name: u.name, roll: u.roll, left: Number(u.batch_id) !== b.id || !Number(u.active ?? 1), days: mine.length, absent: ab, pct: mine.length ? Math.round(((mine.length - ab.length) / mine.length) * 100) : null }; })
    .sort((x, y) => String(x.roll || "").localeCompare(String(y.roll || ""), undefined, { numeric: true }));
  return { batch: { id: b.id, name: b.name }, month, days: days.map(d => ({ day: d.day, present: d.students.size - d.absent.size, absent: d.absent.size })), students: rows };
}));
// students: their own attendance this month and the days they were absent
app.get("/api/my/attendance", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const month = todayIST().slice(0, 7), since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const recs = (await qa("SELECT day, students, absent FROM attendance WHERE day >= ? ORDER BY day", since))
    .filter(r => JSON.parse(r.students).includes(req.user.id));
  const inMonth = recs.filter(r => r.day.startsWith(month)), ab = r => JSON.parse(r.absent).includes(req.user.id);
  return { month, days: inMonth.length, absent: inMonth.filter(ab).map(r => r.day), recent_absent: recs.filter(ab).map(r => r.day).slice(-10),
    pct: inMonth.length ? Math.round(((inMonth.length - inMonth.filter(ab).length) / inMonth.length) * 100) : null };
}));

// ================================================================ enquiries (admission leads)
// Anyone can fill the enquiry form (reception tablet or a QR code); admins track the leads of their own campuses.
const ENQ_STATUS = ["new", "contacted", "visit", "visited", "admitted", "not_interested", "lost"];
const ENQ_LABEL = { new: "New", contacted: "Contacted", visit: "Visit / demo fixed", visited: "Visited", admitted: "Admitted", not_interested: "Not interested", lost: "Joined elsewhere" };
const ENQ_FIELDS = { student: 80, father: 80, mother: 80, mobile: 15, mobile2: 15, email: 120, klass: 40, board: 40, school: 160, course: 60, area: 120, source: 60, message: 1000 };
const enqTries = new Map();
const cleanMobile = v => String(v || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
function cleanEnquiry(b, partial) {
  const e = {};
  for (const [k, max] of Object.entries(ENQ_FIELDS)) if (!partial || k in b) e[k] = str(b[k], max);
  if ("mobile" in e) { e.mobile = cleanMobile(e.mobile); if (!/^[6-9]\d{9}$/.test(e.mobile)) bad("Enter a valid 10-digit mobile number."); }
  if ("mobile2" in e && e.mobile2) { e.mobile2 = cleanMobile(e.mobile2); if (!/^[6-9]\d{9}$/.test(e.mobile2)) bad("The other mobile number is not a valid 10-digit number."); }
  if ("email" in e && e.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.email)) bad("The email address doesn't look right.");
  if (!partial || "student" in e) if (!e.student) bad("Enter the student's name.");
  if (!partial || "father" in e) if (!e.father) bad("Enter the father's or guardian's name.");
  if (!partial || "klass" in e) if (!e.klass) bad("Choose the present class.");
  return e;
}
const enqWho = u => (u ? u.name || u.username : "Enquiry form");
async function enqNote(id, u, text) { await run("INSERT INTO enquiry_notes (enquiry_id, user_id, who, text, created_at) VALUES (?,?,?,?,?)", id, u ? u.id : null, enqWho(u), String(text).slice(0, 2000), Date.now()); }
// the same student (same mobile and name) enquiring again is added to the first enquiry, not made a new one
async function saveEnquiry(e, campusId, u) {
  const now = Date.now();
  const same = (await qa("SELECT * FROM enquiries WHERE mobile=? ORDER BY id", e.mobile)).find(r => r.student.trim().toLowerCase().replace(/\s+/g, " ") === e.student.trim().toLowerCase().replace(/\s+/g, " "));
  if (same) {
    const fill = Object.keys(ENQ_FIELDS).filter(k => e[k] && !same[k] && k !== "message");
    const reopen = ["not_interested", "lost"].includes(same.status);
    await run(`UPDATE enquiries SET ${fill.map(k => `${k}=?, `).join("")}visits=COALESCE(visits,1)+1, updated_at=?${reopen ? ", status='new'" : ""}${!same.campus_id && campusId ? ", campus_id=?" : ""} WHERE id=?`,
      ...fill.map(k => e[k]), now, ...(!same.campus_id && campusId ? [campusId] : []), same.id);
    await enqNote(same.id, u, `Enquired again${e.message ? `: ${e.message}` : "."}${reopen ? " (re-opened)" : ""}`);
    return { id: same.id, again: true };
  }
  const id = await insert(`INSERT INTO enquiries (campus_id, ${Object.keys(ENQ_FIELDS).join(", ")}, status, follow_up, visits, created_by, created_at, updated_at)
    VALUES (?, ${Object.keys(ENQ_FIELDS).map(() => "?").join(", ")}, 'new', '', 1, ?, ?, ?)`, campusId || null, ...Object.keys(ENQ_FIELDS).map(k => e[k] || ""), u ? u.id : null, now, now);
  return { id, again: false };
}
// public: what the form needs (institute name/logo and the campuses)
app.get("/api/enquiry-form", wrap(async () => {
  const p = await paperSettings();
  return { institute: p.institute, tagline: p.tagline, logo: p.logo, campuses: await qa("SELECT id, name, COALESCE(code,'') AS code FROM campuses ORDER BY name") };
}));
// public: send the form (a hidden "website" box catches robots; at most 20 forms an hour from one place)
app.post("/api/enquiry-form", wrap(async req => {
  const b = req.body || {}, now = Date.now();
  if (b.website) return { ok: true };
  const t = (enqTries.get(req.ip) || []).filter(x => now - x < 3600e3);
  if (t.length >= 20) throw new HttpError(429, "Too many forms from this device. Please ask at the front desk.");
  enqTries.set(req.ip, [...t, now]);
  if (enqTries.size > 5000) for (const [ip, list] of enqTries) if (!list.some(x => now - x < 3600e3)) enqTries.delete(ip);   // forget old visitors
  if (!b.consent) bad("Please tick the box to agree to be contacted.");
  const e = cleanEnquiry(b);
  const campuses = await qa("SELECT id FROM campuses");
  let campusId = Number(b.campus_id) || null;
  if (campusId && !campuses.some(c => c.id === campusId)) campusId = null;
  if (!campusId && campuses.length === 1) campusId = campuses[0].id;
  if (!campusId && campuses.length > 1) bad(`Choose the ${LBS().campus}.`);
  await saveEnquiry(e, campusId, null);
  return { ok: true };
}));
async function enqGet(req, id) {
  const e = await q1("SELECT * FROM enquiries WHERE id=?", id);
  if (!e) throw new HttpError(404, "This enquiry was not found.");
  const scope = await campusScope(req.user);
  if (scope !== null && !(e.campus_id && scope.includes(Number(e.campus_id)))) forbid();
  return e;
}
app.get("/api/enquiries", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user);
  const rows = await qa(`SELECT e.*, c.name AS campus, (SELECT COUNT(*) FROM enquiries x WHERE x.mobile=e.mobile AND x.id<>e.id) AS same_mobile,
      (SELECT n.text FROM enquiry_notes n WHERE n.enquiry_id=e.id ORDER BY n.id DESC LIMIT 1) AS last_note
    FROM enquiries e LEFT JOIN campuses c ON c.id=e.campus_id WHERE ${scope === null ? "1=1" : inList("e.campus_id", scope)} ORDER BY e.updated_at DESC, e.id DESC`);
  return { rows, campuses: await qa(`SELECT id, name FROM campuses WHERE ${inList("id", scope)} ORDER BY name`) };
}));
app.get("/api/enquiries/:id", auth, admin, wrap(async req => {
  const e = await enqGet(req, req.params.id);
  const c = e.campus_id ? await q1("SELECT name FROM campuses WHERE id=?", e.campus_id) : null;
  return { enquiry: Object.assign(e, { campus: c ? c.name : "" }), notes: await qa("SELECT id, who, text, created_at FROM enquiry_notes WHERE enquiry_id=? ORDER BY id DESC", e.id),
    same_mobile: await qa("SELECT id, student, klass, status, created_at FROM enquiries WHERE mobile=? AND id<>? ORDER BY id", e.mobile, e.id) };
}));
// staff add an enquiry (phone call, walk-in typed by the front desk)
app.post("/api/enquiries", auth, admin, wrap(async req => {
  const b = req.body || {}, e = cleanEnquiry(b), scope = await campusScope(req.user);
  let campusId = Number(b.campus_id) || (req.user.role === "campus" ? req.user.campus_id : null);
  if (!campusId) bad(`Choose the ${LBS().campus}.`);
  if (!inScope(scope, campusId)) forbid();
  return saveEnquiry(e, campusId, req.user);
}));
app.put("/api/enquiries/:id", auth, admin, wrap(async req => {
  const old = await enqGet(req, req.params.id), b = req.body || {};
  const e = cleanEnquiry(b, true), sets = Object.keys(e), vals = sets.map(k => e[k]), log = [];
  if ("status" in b) { if (!ENQ_STATUS.includes(b.status)) bad("Unknown status."); if (b.status !== old.status) { sets.push("status"); vals.push(b.status); log.push(`Status: ${ENQ_LABEL[b.status]}`); } }
  if ("follow_up" in b) { const f = String(b.follow_up || ""); if (f && !/^\d{4}-\d{2}-\d{2}$/.test(f)) bad("Choose a proper follow-up date."); if (f !== old.follow_up) { sets.push("follow_up"); vals.push(f); log.push(f ? `Follow-up on ${new Date(f + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : "Follow-up cleared"); } }
  if ("campus_id" in b && Number(b.campus_id) !== Number(old.campus_id)) { const scope = await campusScope(req.user); if (!b.campus_id || !inScope(scope, b.campus_id)) forbid(); sets.push("campus_id"); vals.push(Number(b.campus_id)); log.push("Campus changed"); }
  if (!sets.length && !b.note) return { ok: true };
  if (sets.length) await run(`UPDATE enquiries SET ${sets.map(k => `${k}=?`).join(", ")}, updated_at=? WHERE id=?`, ...vals, Date.now(), old.id);
  const changed = Object.keys(e).filter(k => String(e[k]) !== String(old[k]));
  if (changed.length) log.push("Details edited");
  if (b.note && String(b.note).trim()) log.unshift(String(b.note).trim());
  if (log.length) await enqNote(old.id, req.user, log.join(" · "));
  return { ok: true };
}));
app.delete("/api/enquiries/:id", auth, admin, wrap(async req => {
  const e = await enqGet(req, req.params.id);
  await run("DELETE FROM enquiry_notes WHERE enquiry_id=?", e.id);
  await run("DELETE FROM enquiries WHERE id=?", e.id);
  return { ok: true };
}));

// logo and name for the login page (shown before anyone logs in)
app.get("/api/brand", wrap(async () => { const p = await paperSettings(); return { institute: p.institute, tagline: p.tagline, logo: p.logo, labels: labelCache }; }));
app.put("/api/settings/paper", auth, central, wrap(async req => {
  const b = req.body || {};
  if (b.logo && !/^data:image\/(png|jpeg|webp);base64,/.test(b.logo)) bad("Logo must be a PNG, JPG or WEBP image.");
  if (b.logo && b.logo.length > PAPER_KEYS.logo) bad("Logo is too big. Use an image under 250 KB.");
  await tx(async () => { for (const [k, max] of Object.entries(PAPER_KEYS)) if (k in b) {
    await run("DELETE FROM settings WHERE key=?", "paper." + k);
    await run("INSERT INTO settings (key, value) VALUES (?,?)", "paper." + k, String(b[k] ?? "").slice(0, max));
  } });
  return paperSettings();
}));
app.get("/api/tests/:id/paper", auth, admin, wrap(async req => {
  const t = await testRow(await visibleTest(req.user, req.params.id));
  const layout = layoutOf(t);
  const qs = await withPassages(await qa(`SELECT tq.qno, q.id, q.text, q.image, q.options, q.fmt, q.qtype, q.answer, q.solution, q.source, q.chapter, q.passage_id FROM test_questions tq
                       JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=? ORDER BY tq.qno`, t.id));
  // a paragraph is printed once: the next question of the same paragraph points back to it
  let lastP = null, lastNo = null, firstOf = null;
  for (const q of qs) {
    q.options = JSON.parse(q.options || "[]");
    const pid = q.passage ? q.passage.id : null;
    const same = pid && pid === lastP && Number(q.qno) === Number(lastNo) + 1 ? firstOf : null;
    if (pid && !same) firstOf = q.qno;
    lastP = pid; lastNo = q.qno; mergePassage(q, same);
  }
  return { test: { id: t.id, code: t.code, name: t.name, test_date: t.test_date, paper_only: t.paper_only ? 1 : 0, duration: t.duration || DEFAULT_MIN[t.sheet] || 180, sheet_title: layout.title, answer_key: t.answer_key },
    sections: layout.sections.map(s => ({ name: s.name, subject: s.subject, qtype: s.qtype, count: s.count, options: s.options, marks: s.marks })),
    questions: qs, settings: await paperSettings() };
}));

// ------------------------------------------------------------------ online test (CBT), NTA style
const GRACE_MS = 90 * 1000; // network delay allowance after the clock reaches zero
async function cbtTestsFor(user) {
  return qa(`SELECT t.* FROM tests t JOIN test_batches tb ON tb.test_id=t.id WHERE tb.batch_id=? AND t.mode IN ('cbt','both') ORDER BY t.test_date DESC, t.id DESC`, user.batch_id || 0);
}
// a CBT answer state -> the same answers object an OMR sheet gives ({qno: "B"}), so marking and analysis are shared
function answersFromState(state, layout) {
  const idx = OMR.questionIndex(layout), out = {};
  for (const { qno, sec } of idx) {
    const a = state && state.ans && state.ans[qno];
    if (a == null || a === "") continue;
    let v = String(a).toUpperCase().replace(/\s/g, "").slice(0, 12);
    if (sec.qtype === "single" || sec.qtype === "multi") {
      v = [...new Set(v.replace(/[^A-D]/g, ""))].sort().join("");
      if (!v) continue;
      if (sec.qtype === "single") v = v[0];
      if (sec.options === "1234") v = [...v].map(c => "ABCD".indexOf(c) + 1).join("");
    } else if (!/^-?\d*\.?\d+$/.test(v)) continue;
    out[qno] = v;
  }
  return out;
}
async function finishAttempt(att, t, state) {
  const layout = layoutOf(t);
  const st = state || JSON.parse(att.state || "{}");
  await tx(async () => {
    // two submits at once (double click, two tabs): only the one that marks the attempt submitted writes the marks
    const done = await run("UPDATE attempts SET state=?, submitted_at=? WHERE id=? AND submitted_at IS NULL", JSON.stringify(st), Date.now(), att.id);
    if (!done.changes) return;
    // a marked OMR sheet for the same test is never replaced by online answers
    await run(`INSERT INTO results (test_id, student_id, answers, source, uploaded_by) VALUES (?,?,?,?,?)
         ON CONFLICT(test_id, student_id) DO UPDATE SET answers=excluded.answers, source=excluded.source, uploaded_by=excluded.uploaded_by, uploaded_at=datetime('now')
         WHERE results.source = 'Online test'`,
      t.id, att.student_id, JSON.stringify(answersFromState(st, layout)), "Online test", att.student_id);
  });
  dropScores(t.id); markStale(t.id);
}
// tests whose time ran out without a submit are submitted with the last saved answers
async function finishExpired() {
  const due = await qa("SELECT a.*, t.sheet, t.code FROM attempts a JOIN tests t ON t.id=a.test_id WHERE a.submitted_at IS NULL AND a.ends_at < ?", Date.now() - GRACE_MS);
  for (const a of due) { try { await finishAttempt(a, { id: a.test_id, sheet: a.sheet }); } catch (e) { console.warn("Could not finish attempt", a.id, e.message); } }
}
setInterval(() => { if (db) finishExpired().catch(() => {}); }, 60 * 1000);

function cbtStatus(t, att, now = Date.now()) {
  if (att && att.submitted_at) return "submitted";
  if (att && now < att.ends_at + GRACE_MS) return "in_progress";
  if (att) return "submitted";
  if (t.opens_at && now < t.opens_at) return "not_open";
  if (t.closes_at && now >= t.closes_at) return "closed";
  return "open";
}
app.get("/api/my/cbt", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  await finishExpired();
  const out = [];
  for (const t of await cbtTestsFor(req.user)) {
    const att = await q1("SELECT * FROM attempts WHERE test_id=? AND student_id=?", t.id, req.user.id);
    const layout = OMR.getLayout(t.sheet);
    out.push({ id: t.id, code: t.code, name: t.name, test_date: t.test_date, duration: t.duration || DEFAULT_MIN[t.sheet] || 180, opens_at: t.opens_at, closes_at: t.closes_at,
      questions: layout ? OMR.totalQ(layout) : 0, status: cbtStatus(t, att), published: !!t.published, max_exits: maxExitsOf(t) });
  }
  return { now: Date.now(), tests: out };
}));
// leaving the exam window: each exit is logged; after max_exits the next one submits the test (0 = never)
const maxExitsOf = t => (t.max_exits == null ? 0 : Number(t.max_exits));
const parseJ = (v, d) => { try { return JSON.parse(v || "") ?? d; } catch (e) { return d; } };
function exitCount(att, state) {
  const server = parseJ(att.exits, []).filter(e => e.c).length;
  const st = state || parseJ(att.state, {});
  const client = Array.isArray(st.exits) ? st.exits.filter(e => e.c).length : 0;
  return Math.max(server, client);
}
const overExits = (t, n) => maxExitsOf(t) > 0 && n > maxExitsOf(t);
async function myCbtTest(req) {
  if (req.user.role !== "student") forbid();
  const t = (await cbtTestsFor(req.user)).find(x => x.id === Number(req.params.id));
  if (!t) throw new HttpError(404, "This online test is not available to you.");
  return t;
}
// paper for the exam screen: questions without answers or solutions
async function cbtPaper(t) {
  const layout = layoutOf(t);
  const qs = await withPassages(await qa(`SELECT tq.qno, q.text, q.image, q.options, q.fmt, q.qtype, q.passage_id FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=? ORDER BY tq.qno`, t.id));
  const byNo = Object.fromEntries(qs.map(q => [q.qno, mergePassage({ text: q.text, image: q.image, options: JSON.parse(q.options || "[]"), fmt: q.fmt, passage: q.passage })]));
  return {
    sections: layout.sections.map(s => ({ name: s.name, subject: s.subject, qtype: s.qtype, count: s.count, options: s.options, marks: s.marks })),
    questions: OMR.questionIndex(layout).map(({ qno, si }) => ({ qno, si, ...(byNo[qno] || { missing: true }) })),
  };
}
app.post("/api/my/cbt/:id/start", auth, wrap(async req => {
  const t = await myCbtTest(req);
  let att = await q1("SELECT * FROM attempts WHERE test_id=? AND student_id=?", t.id, req.user.id);
  const now = Date.now(), status = cbtStatus(t, att, now);
  if (status === "submitted") bad("You have already submitted this test.");
  if (status === "not_open") bad("This test has not opened yet.");
  if (status === "closed") bad("This test is closed.");
  if (!att && await q1("SELECT 1 AS x FROM results WHERE test_id=? AND student_id=?", t.id, req.user.id)) bad("Your answers for this test are already marked.");
  const paper = await cbtPaper(t);
  if (paper.questions.some(q => q.missing)) bad("This test is not ready yet. Please tell your teacher.");
  if (!att) {
    let ends = now + (t.duration || DEFAULT_MIN[t.sheet] || 180) * 60000;
    if (t.closes_at) ends = Math.min(ends, t.closes_at);
    try { await run("INSERT INTO attempts (test_id, student_id, started_at, ends_at, state, saved_at) VALUES (?,?,?,?,?,?)", t.id, req.user.id, now, ends, "{}", now); }
    catch (e) { if (!/UNIQUE/.test(e.message)) throw e; }
    att = await q1("SELECT * FROM attempts WHERE test_id=? AND student_id=?", t.id, req.user.id);
  }
  return { test: { id: t.id, code: t.code, name: t.name, sheet_title: layoutOf(t).title }, now, ends_at: att.ends_at, state: JSON.parse(att.state || "{}"), ...paper,
    max_exits: maxExitsOf(t), exits: exitCount(att),
    candidate: { name: req.user.name || req.user.username, roll: req.user.roll } };
}));
const cleanState = s => {
  const o = { ans: {}, mark: {}, seen: {}, time: {}, cur: 0, exits: [] };
  if (!s || typeof s !== "object") return o;
  if (Array.isArray(s.exits)) o.exits = s.exits.slice(0, 300).map(e => ({ at: Number(e && e.at) || 0, ms: Math.max(0, Number(e && e.ms) || 0), kind: str(e && e.kind, 10), c: !!(e && e.c) }));
  for (const k of ["ans", "mark", "seen", "time"]) for (const [q, v] of Object.entries(s[k] || {})) {
    const n = Number(q); if (!(n >= 1 && n <= 400)) continue;
    o[k][n] = k === "ans" ? str(v, 16) : k === "time" ? Math.max(0, Math.min(36000, Number(v) || 0)) : !!v;
  }
  // fa: when each question was first answered (server clock, ms) -> which subject a student started with
  o.fa = {};
  for (const [q, v] of Object.entries(s.fa || {})) { const n = Number(q), t = Number(v);
    if (n >= 1 && n <= 400 && t > 1.6e12 && t < Date.now() + 864e5) o.fa[n] = Math.round(t); }
  o.cur = Math.max(0, Math.min(400, Number(s.cur) || 0));
  return o;
};
// online tests: the order each student took the subjects in, from when they first answered a question of each
async function subjectOrder(t, students) {
  if (!["cbt", "both"].includes(t.mode) || !students.length) return null;
  const idx = OMR.questionIndex(layoutOf(t)), subjOf = new Map(idx.map(x => [x.qno, x.sec.subject]));
  const subjects = [...new Set(idx.map(x => x.sec.subject))];
  if (subjects.length < 2) return null;
  const want = new Map(students.map(s => [Number(s.student_id), s]));
  const per = {};
  for (const a of await qa("SELECT student_id, state FROM attempts WHERE test_id=? AND submitted_at IS NOT NULL", t.id)) {
    const sc = want.get(Number(a.student_id)); if (!sc) continue;
    let st; try { st = JSON.parse(a.state || "{}"); } catch (e) { continue; }
    const fa = Object.entries(st.fa || {}).map(([q, at]) => ({ q: Number(q), at: Number(at), sub: subjOf.get(Number(q)) })).filter(x => x.sub).sort((x, y) => x.at - y.at);
    if (!fa.length) continue;
    const seq = [...new Set(fa.map(x => x.sub))];
    let switches = 0; for (let i = 1; i < fa.length; i++) if (fa[i].sub !== fa[i - 1].sub) switches++;
    const time = {}; for (const [q, sec] of Object.entries(st.time || {})) { const sb = subjOf.get(Number(q)); if (sb) time[sb] = Math.round((time[sb] || 0) + Number(sec || 0)); }
    per[a.student_id] = { seq, start: seq[0], switches, time };
  }
  const recorded = Object.keys(per).length;
  if (!recorded) return { subjects, recorded: 0, students: {}, groups: [] };
  // students grouped by the subject they started with: how many, and how they scored
  const groups = subjects.map(sb => {
    const list = Object.entries(per).filter(([, v]) => v.start === sb).map(([id]) => want.get(Number(id)));
    const avg = f => (list.length ? +(list.reduce((x, y) => x + f(y), 0) / list.length).toFixed(1) : null);
    return { start: sb, n: list.length, avg_total: avg(y => y.total), avg_subjects: Object.fromEntries(subjects.map(x => [x, avg(y => (y.subjects || {})[x] || 0)])) };
  }).filter(g => g.n);
  return { subjects, recorded, students: per, groups };
}
app.put("/api/my/cbt/:id/save", auth, wrap(async req => {
  const t = await myCbtTest(req);
  const att = await q1("SELECT * FROM attempts WHERE test_id=? AND student_id=?", t.id, req.user.id);
  if (!att) bad("Start the test first.");
  if (att.submitted_at) return { submitted: true };
  if (Date.now() > att.ends_at + GRACE_MS) { await finishAttempt(att, t); return { submitted: true }; }
  const st = cleanState(req.body.state);
  if (overExits(t, exitCount(att, st))) { await finishAttempt(att, t, st); return { submitted: true, reason: "exits" }; }
  const saved = await run("UPDATE attempts SET state=?, saved_at=? WHERE id=? AND submitted_at IS NULL", JSON.stringify(st), Date.now(), att.id);
  if (!saved.changes) return { submitted: true };
  return { ok: true, now: Date.now(), ends_at: att.ends_at };
}));
// the exam screen reports the moment a student leaves it (sent even if the page is going to the background)
app.post("/api/my/cbt/:id/exit", auth, wrap(async req => {
  const t = await myCbtTest(req);
  const att = await q1("SELECT * FROM attempts WHERE test_id=? AND student_id=?", t.id, req.user.id);
  if (!att) bad("Start the test first.");
  if (att.submitted_at) return { submitted: true };
  const log = parseJ(att.exits, []);
  if (log.length < 300) log.push({ at: Date.now(), kind: str((req.body || {}).kind, 10), c: !!(req.body || {}).counted });
  await run("UPDATE attempts SET exits=? WHERE id=?", JSON.stringify(log), att.id);
  att.exits = JSON.stringify(log);
  const n = exitCount(att);
  if (overExits(t, n)) { await finishAttempt(att, t); return { submitted: true, reason: "exits", count: n }; }
  return { count: n, max: maxExitsOf(t) };
}));
app.post("/api/my/cbt/:id/submit", auth, wrap(async req => {
  const t = await myCbtTest(req);
  const att = await q1("SELECT * FROM attempts WHERE test_id=? AND student_id=?", t.id, req.user.id);
  if (!att) bad("Start the test first.");
  if (att.submitted_at) return { submitted: true };
  // answers sent after time ran out (beyond the grace) are ignored; the last saved ones count
  const late = Date.now() > att.ends_at + GRACE_MS;
  await finishAttempt(att, t, late ? null : cleanState(req.body.state));
  return { submitted: true };
}));
// admins: see who has started/submitted, and let a student retake after a technical problem
app.get("/api/tests/:id/attempts", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const scope = await campusScope(req.user);
  const rows = await qa(`SELECT a.student_id, a.started_at, a.ends_at, a.submitted_at, a.exits, a.state, u.roll, u.name FROM attempts a JOIN users u ON u.id=a.student_id
             WHERE a.test_id=? AND ${inList("u.campus_id", scope)} ORDER BY u.roll`, t.id);
  return rows.map(({ exits, state, ...a }) => { const st = parseJ(state, {}), n = exitCount({ exits, state }, st);
    const sleeps = (Array.isArray(st.exits) ? st.exits : parseJ(exits, [])).filter(e => !e.c).length;
    return { ...a, exits: n, screen_off: sleeps, max_exits: maxExitsOf(t), auto_submitted: !!a.submitted_at && overExits(t, n) }; });
}));
app.delete("/api/tests/:id/attempts/:sid", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const u = await q1("SELECT campus_id FROM users WHERE id=?", req.params.sid);
  if (!u || !inScope(await campusScope(req.user), u.campus_id)) forbid();
  await tx(async () => { await run("DELETE FROM attempts WHERE test_id=? AND student_id=?", t.id, req.params.sid);
    await run("DELETE FROM results WHERE test_id=? AND student_id=? AND source='Online test'", t.id, req.params.sid); });
  dropScores(t.id); markStale(t.id);
  return { ok: true };
}));

// ------------------------------------------------------------------ student side
app.get("/api/my/tests", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const tests = await qa(`SELECT t.* FROM tests t JOIN results r ON r.test_id=t.id
             WHERE r.student_id=? AND t.published=1 ORDER BY t.test_date DESC, t.id DESC`, req.user.id);
  const atts = new Map((await qa("SELECT test_id, started_at, submitted_at FROM attempts WHERE student_id=? AND submitted_at IS NOT NULL", req.user.id)).map(a => [a.test_id, a]));
  const out = [], sums = new Map();
  for (const t of tests) sums.set(t.id, await storedScores(t));
  const heads = tests.length ? new Map((await qa(`SELECT student_id, batch_id, campus_id, zone_id, test_id, head FROM score_rows WHERE student_id=? AND ${inList("test_id", tests.map(t => t.id))}`, req.user.id)).map(r => [r.test_id, headOf(r)])) : new Map();
  for (const t of tests) {
    const sh = sums.get(t.id), s = heads.get(t.id);
    if (!s) continue;
    const a = atts.get(t.id);
    out.push({ id: t.id, code: t.code, name: t.name, test_date: t.test_date, sheet: t.sheet, total: s.total, max: sh.max, questions: OMR.totalQ(layoutOf(t)),
      duration: t.duration || DEFAULT_MIN[t.sheet] || null, attempt: a ? { started_at: a.started_at, submitted_at: a.submitted_at, duration: t.duration || null } : null,
      rank_all: s.rank_all, rank_all_of: s.rank_all_of, subjects: sh.subjects,
      correct: s.correct, wrong: s.wrong, blank: s.blank,
      rank_batch: s.rank_batch, rank_batch_of: s.rank_batch_of, by_subject: s.subjects, subject_max: sh.subject_max });
  }
  return out;
}));
app.get("/api/my/tests/:id", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const t = await q1("SELECT * FROM tests WHERE id=? AND published=1", Number(req.params.id));
  if (!t || !(await q1("SELECT 1 AS x FROM results WHERE test_id=? AND student_id=?", t.id, req.user.id))) throw new HttpError(404, "Result not published yet.");
  return studentReport(t, req.user.id);
}));

// ------------------------------------------------------------------ paper discussion report (teachers, per campus / batch)
// for each question: who skipped it, who got it wrong (and with which answer), how the whole institute did
// ---- question templates: one question with changing numbers; versions are made on request and saved as bank questions
// long formulas must never be cut silently (a cut formula breaks, e.g. a missing ")")
const strMax = (v, max, what) => { const t = String(v == null ? "" : v).trim(); return t.length > max ? bad(`${what} is too long (over ${max} characters).`) : t; };
// formulas written by a tool can be long chains (conditions of 3,000+ characters are real), so allow plenty
const TPL_FORMULA_MAX = 10000;
function cleanTemplate(b, isNew) {
  const qtype = ["single", "integer", "decimal"].includes(b.qtype) ? b.qtype : bad("Choose single correct, integer or decimal.");
  const vars = (Array.isArray(b.vars) ? b.vars : []).slice(0, 20).map(v => ({ name: str(v.name, 20).trim(), from: v.from === "" || v.from == null ? null : Number(v.from),
    to: v.to === "" || v.to == null ? null : Number(v.to), step: Number(v.step) || 1, list: strMax(v.list, TPL_FORMULA_MAX, "A changing-number list").trim() })).filter(v => v.name);
  const calcs = (Array.isArray(b.calcs) ? b.calcs : []).slice(0, 20).map(c => ({ name: str(c.name, 20).trim(), formula: strMax(c.formula, TPL_FORMULA_MAX, "A worked-out value").trim() })).filter(c => c.name || c.formula);
  const spec = { qtype, text: str(b.text, 8000), solution: str(b.solution, 12000), vars, calcs, answer: strMax(b.answer, TPL_FORMULA_MAX, "The answer formula").trim(),
    wrongs: (Array.isArray(b.wrongs) ? b.wrongs : []).slice(0, 6).map(w => strMax(w, TPL_FORMULA_MAX, "A wrong option").trim()), unit: str(b.unit, 30).trim(),
    decimals: Math.max(0, Math.min(4, Number.isFinite(+b.decimals) ? +b.decimals : 2)), condition: strMax(b.condition, TPL_FORMULA_MAX, "The condition").trim(),
    placeChosen: !!b.placeChosen };   // chapter/subtopic confirmed by a person (may be new, not yet in the bank)
  // Forms 2-4: other ways of asking the same concept; boxes left blank are taken from Form 1
  const forms = (Array.isArray(b.forms) ? b.forms : []).slice(0, 4).map((f, i) => ({ text: str(f && f.text, 8000), answer: strMax(f && f.answer, TPL_FORMULA_MAX, `Form ${i + 2}'s answer formula`).trim(),
    wrongs: (Array.isArray(f && f.wrongs) ? f.wrongs : []).slice(0, 3).map(w => strMax(w, TPL_FORMULA_MAX, `A wrong option of Form ${i + 2}`).trim()), unit: str(f && f.unit, 30).trim(),
    decimals: f && f.decimals !== "" && f.decimals != null && Number.isFinite(+f.decimals) ? Math.max(0, Math.min(4, +f.decimals)) : "", solution: str(f && f.solution, 12000) }))
    .filter(f => [f.text, f.answer, f.solution, ...f.wrongs].some(x => String(x || "").trim()));
  if (forms.length > 3) bad("A generator can have at most 4 forms.");
  if (forms.length) spec.forms = forms;
  const errs = TPL.check(spec); if (errs.length) bad(errs[0]);
  try { TPL.make(spec); } catch (e) { bad("This template can't make a question yet: " + e.message); }
  // every form must be able to make at least one question
  if (spec.forms) TPL.formsOf(spec).forEach((_, i) => { try { TPL.make(spec, { form: i }); } catch (e) { bad(`Form ${i + 1} can't make a question: ${e.message.replace(/^Form \d+: /, "")}`); } });
  // a "generator" that can only make 1-3 different questions isn't one
  if (isNew) { const n = TPL.varietyInfo(spec).total; if (n < 4) bad(`Only ${n} different version${n === 1 ? " is" : "s are"} possible. A generator needs at least 4: widen the number ranges.`); }
  const image = str(b.image, 3_000_000);
  if (image && !/^data:image\/(png|jpeg|webp);base64,/.test(image) && !/^\/qimg\/[0-9a-f]+\.(webp|jpg|png)$/.test(image)) bad("Picture must be PNG, JPG or WEBP.");
  return { spec, image, title: str(b.title, 120).trim() || bad("Give the template a short name, e.g. Projectile – maximum height."),
    subject: str(b.subject, 40) || bad("Choose a subject."), chapter: str(b.chapter, 120), topic: str(b.topic, 120), qtype,
    difficulty: SYL.fixLevel(b.difficulty, qtype, "") };
}
const tplOut = r => Object.assign(r, { spec: JSON.parse(r.spec || "{}") });
// a generator sits under a chapter and subtopic of the chapter list (the same list as the bank); it can't add its own
async function placeFromList(t, syl) {
  const m = SYL.matchPlace(syl || await getSyllabus(), t.subject, t.chapter, t.topic);
  if (!m.subject) bad(`${t.subject || "This subject"} has no chapters in the chapter list yet. Add them under Question bank → Chapters & subtopics.`);
  if (!m.chapter) bad(t.chapter ? `“${t.chapter}” is not in the chapter list. Choose a chapter from the list, or add it under Question bank → Chapters & subtopics.` : "Choose a chapter.");
  if (t.topic && !m.topic) bad(`“${t.topic}” is not a subtopic of ${m.chapter} in the chapter list. Choose one from the list, or add it under Question bank → Chapters & subtopics.`);
  return Object.assign(t, { subject: m.subject, chapter: m.chapter, topic: m.topic || "" });
}
// how many different versions a generator can make takes real work, so it is worked out once per edit and kept with the generator
const VARIETY_V = 2; // bump when the engine's counting changes, so every count is worked out again
async function varietyOf(rows) {
  for (const r of rows) {
    let v = null; try { v = JSON.parse(r.variety || "null"); } catch (e) { /* worked out again below */ }
    if (!v || v.v !== VARIETY_V || v.u !== Number(r.updated_at || 0)) {
      if (r.spec === undefined) r.spec = ((await q1("SELECT spec FROM templates WHERE id=?", r.id)) || {}).spec;
      let spec = {}; try { spec = typeof r.spec === "string" ? JSON.parse(r.spec || "{}") : r.spec || {}; } catch (e) { /* counts as 0 */ }
      let vi = { total: 0, sets: 0, forms: 1 }; try { vi = TPL.varietyInfo(spec); } catch (e) { /* a broken generator makes 0 */ }
      v = { v: VARIETY_V, u: Number(r.updated_at || 0), total: vi.total, sets: vi.sets, forms: vi.forms };
      await run("UPDATE templates SET variety=? WHERE id=?", JSON.stringify(v), r.id);
    }
    r._v = v;
  }
  return rows;
}
app.get("/api/templates", auth, admin, wrap(async (req, res) => {
  // every chapter with its number of generators and questions possible (light: no generator bodies)
  if (req.query.summary) {
    const all = await varietyOf(await qa("SELECT id, subject, chapter, variety, updated_at FROM templates WHERE COALESCE(hidden,0)=0"));
    const by = new Map();
    for (const r of all) { const k = `${r.subject}\u0001${r.chapter || ""}`; const c = by.get(k) || { subject: r.subject, chapter: r.chapter || "", n: 0, versions: 0, few: 0 };
      c.n++; c.versions += r._v.total; if (r._v.total < 4) c.few++; by.set(k, c); }
    return { chapters: [...by.values()].sort((x, y) => x.subject.localeCompare(y.subject) || x.chapter.localeCompare(y.chapter)) };
  }
  const w = ["COALESCE(hidden,0)=0"], a = [];
  if (req.query.subject) { w.push("lower(subject)=?"); a.push(String(req.query.subject).toLowerCase()); }
  if (req.query.qtype) { const q = String(req.query.qtype).split("|").filter(x => ["single", "integer", "decimal"].includes(x)); if (q.length) { w.push(`qtype IN (${q.map(() => "?").join(",")})`); a.push(...q); } }
  // with limit: one page at a time (the test question picker), filtered by chapter, subtopic, level and words, with the choices for its filters
  const paged = req.query.limit != null;
  let facets = null, matching = null;
  if (paged) facets = { chapters: (await qa(`SELECT chapter, COUNT(*) AS n FROM templates WHERE ${w.join(" AND ")} AND chapter != '' GROUP BY chapter ORDER BY chapter`, ...a)).map(r => ({ chapter: r.chapter, n: Number(r.n) })), topics: [] };
  if (req.query.chapter != null && req.query.chapter !== "") { w.push("COALESCE(chapter,'')=?"); a.push(req.query.chapter === "-" ? "" : str(req.query.chapter, 120)); }
  if (paged) {
    if (req.query.chapter) facets.topics = (await qa(`SELECT COALESCE(topic,'') AS topic, COUNT(*) AS n FROM templates WHERE ${w.join(" AND ")} GROUP BY COALESCE(topic,'') ORDER BY COALESCE(topic,'')`, ...a)).map(r => ({ topic: r.topic, n: Number(r.n) }));
    if (req.query.topic != null && req.query.topic !== "") { w.push("COALESCE(topic,'')=?"); a.push(req.query.topic === "-" ? "" : str(req.query.topic, 120)); }
    if (req.query.difficulty) { w.push("difficulty=?"); a.push(levelOf(req.query.difficulty)); }
    const words = str(req.query.q, 100).toLowerCase();
    if (words) for (const wd of words.split(/\s+/).slice(0, 5)) { w.push("(lower(title) LIKE ? OR lower(spec) LIKE ?)"); a.push(`%${wd}%`, `%${wd}%`); }
    matching = Number((await q1(`SELECT COUNT(*) AS n FROM templates WHERE ${w.join(" AND ")}`, ...a)).n);
  }
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10)), offset = Math.max(0, Number(req.query.offset) || 0);
  // one page of generators, with their number of versions and how often they were used
  const order = `ORDER BY subject, chapter, ${paged ? "COALESCE(topic,''), difficulty, " : ""}title, id`;
  const withUses = async raw => {
    await varietyOf(raw);
    const rows = raw.map(r => Object.assign(tplOut(r), { variety: r._v.total, variety_sets: r._v.sets, variety_forms: r._v.forms }));
    const ids = rows.map(r => r.id);
    const uses = new Map(ids.length ? (await qa(`SELECT q.tpl_id, COUNT(DISTINCT q.id) AS made, COUNT(DISTINCT tq.test_id) AS papers FROM questions q LEFT JOIN test_questions tq ON tq.question_id=q.id
                                     WHERE q.tpl_id IN (${ids.map(() => "?").join(",")}) GROUP BY q.tpl_id`, ...ids)).map(r => [r.tpl_id, r]) : []);
    rows.forEach(r => { const u = uses.get(r.id) || {}; r.made = Number(u.made || 0); r.papers = Number(u.papers || 0); delete r._v; });
    return rows;
  };
  if (paged) return { rows: await withUses(await qa(`SELECT * FROM templates WHERE ${w.join(" AND ")} ${order} LIMIT ${limit} OFFSET ${offset}`, ...a)), matching, facets };
  // every generator (the Word import's duplicate check, "match all to chapters"): sent 200 at a time as it is read,
  // so thousands of generators never sit whole in the server's memory
  res.type("application/json");
  res.write('{"rows":[');
  let first = true;
  const allIds = (await qa(`SELECT id FROM templates WHERE ${w.join(" AND ")} ${order}`, ...a)).map(r => r.id);
  for (let i = 0; i < allIds.length; i += TPL_PAGE) {
    const part = allIds.slice(i, i + TPL_PAGE), at = new Map(part.map((id, k) => [id, k]));
    const raw = (await qa(`SELECT * FROM templates WHERE id IN (${part.map(() => "?").join(",")})`, ...part)).sort((x, y) => at.get(x.id) - at.get(y.id));
    const rows = await withUses(raw);
    if (res.destroyed) return;   // the page was closed: stop reading
    for (const r of rows) { if (!res.write((first ? "" : ",") + JSON.stringify(r))) await new Promise(ok => { res.once("drain", ok); res.once("close", ok); }); first = false; }
  }
  const chapters = await qa("SELECT subject, chapter, COUNT(*) AS n FROM templates WHERE COALESCE(hidden,0)=0 AND chapter != '' GROUP BY subject, chapter ORDER BY chapter");
  res.end('],"chapters":' + JSON.stringify(chapters) + "}");
}));
const TPL_PAGE = 200;
// every generator's duplicate key, read a page at a time (spec text can be long; thousands of generators)
async function eachTemplateKey(fn) {
  let last = 0;
  for (;;) {
    const rows = await qa("SELECT id, title, spec FROM templates WHERE COALESCE(hidden,0)=0 AND id > ? ORDER BY id LIMIT 400", last);
    if (!rows.length) return;
    for (const r of rows) { let k = null; try { k = TPL.key(JSON.parse(r.spec || "{}")); } catch (e) { /* a broken generator matches nothing */ } if (k != null && fn(r, k) === false) return; }
    last = rows[rows.length - 1].id;
  }
}
// every chapter and subtopic in the question banks (generators use the same names)
// the chapter list comes first, in its order (with 0 where the bank has none yet); names only in the bank follow
app.get("/api/bank-topics", auth, admin, wrap(async () => {
  const have = await qa(`SELECT subject, chapter, COALESCE(topic,'') AS topic, COUNT(*) AS n FROM questions
  WHERE tpl_id IS NULL AND COALESCE(hidden,0)=0 AND chapter != '' GROUP BY subject, chapter, COALESCE(topic,'') ORDER BY subject, chapter, topic`);
  const key = (s, c, t) => [s, c, t].map(x => String(x || "").toLowerCase().trim()).join("|"), got = new Map(have.map(r => [key(r.subject, r.chapter, r.topic), r]));
  const rows = [], seen = new Set(), syl = await getSyllabus();
  for (const [subject, chs] of Object.entries(syl)) for (const c of chs) for (const t of ["", ...c.topics]) {
    const k = key(subject, c.chapter, t), r = got.get(k); seen.add(k);
    rows.push({ subject, chapter: c.chapter, topic: t, n: r ? Number(r.n) : 0, listed: 1 });
  }
  for (const r of have) if (!seen.has(key(r.subject, r.chapter, r.topic))) rows.push(r);
  return { rows };
}));
app.get("/api/templates/:id", auth, admin, wrap(async req => tplOut((await q1("SELECT * FROM templates WHERE id=?", req.params.id)) || bad("Not found."))));
async function storeTplImage(t) { if (/^data:image\/(png|jpeg|webp);base64,/.test(t.image)) t.image = await saveImage(t.image); return t; }
// the same generator must not be saved twice (e.g. one Word file uploaded twice)
async function noDuplicate(spec, selfId) {
  const k = TPL.key(spec);
  let same = null;
  await eachTemplateKey((r, rk) => { if (String(r.id) !== String(selfId) && rk === k) { same = r.title; return false; } });
  if (same !== null) bad(`This generator is already in the portal as “${same}”.`);
}
app.post("/api/templates", auth, central, wrap(async req => {
  const t0 = await placeFromList(cleanTemplate(req.body || {}, true)); await noDuplicate(t0.spec);
  const t = await storeTplImage(t0);
  const id = await insert(`INSERT INTO templates (title, subject, chapter, topic, qtype, difficulty, spec, image, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    t.title, t.subject, t.chapter, t.topic, t.qtype, t.difficulty, JSON.stringify(t.spec), t.image, req.user.id, Date.now(), Date.now());
  return { id };
}));
// many generators in one go (the "Upload many Word files" box): the chapter list and the saved generators are read once per
// request instead of once per generator, so thousands of generators upload in minutes. Each one is checked exactly like a
// single save; one that fails is reported and the rest are still saved.
const TPL_BULK_MAX = 50;
app.post("/api/templates/bulk", auth, central, wrap(async req => {
  const items = Array.isArray(req.body && req.body.items) ? req.body.items : bad("Nothing to save.");
  if (!items.length) bad("Nothing to save.");
  if (items.length > TPL_BULK_MAX) bad(`Send at most ${TPL_BULK_MAX} generators at a time.`);
  const syl = await getSyllabus(), have = new Map();
  await eachTemplateKey((r, k) => { have.set(k, r.title); });
  const results = [];
  for (const b of items) {
    try {
      const t0 = await placeFromList(cleanTemplate(b || {}, true), syl);
      const k = TPL.key(t0.spec);
      if (have.has(k)) { results.push({ ok: true, dup: have.get(k) }); continue; }
      const t = await storeTplImage(t0);
      const id = await insert(`INSERT INTO templates (title, subject, chapter, topic, qtype, difficulty, spec, image, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        t.title, t.subject, t.chapter, t.topic, t.qtype, t.difficulty, JSON.stringify(t.spec), t.image, req.user.id, Date.now(), Date.now());
      have.set(k, t.title); results.push({ ok: true, id });
    } catch (e) {
      if (!e.status) console.error("bulk generator save:", e);
      results.push({ ok: false, error: e.status ? e.message : "Could not be saved." });
    }
  }
  return { results };
}));
app.put("/api/templates/:id", auth, central, wrap(async req => {
  (await q1("SELECT id FROM templates WHERE id=?", req.params.id)) || bad("Not found.");
  const t0 = await placeFromList(cleanTemplate(req.body || {})); await noDuplicate(t0.spec, req.params.id);
  const t = await storeTplImage(t0);
  await run(`UPDATE templates SET title=?, subject=?, chapter=?, topic=?, qtype=?, difficulty=?, spec=?, image=?, updated_at=? WHERE id=?`,
    t.title, t.subject, t.chapter, t.topic, t.qtype, t.difficulty, JSON.stringify(t.spec), t.image, Date.now(), req.params.id);
  // questions already made from it move with it, so they stay under the same chapter and subtopic
  await run("UPDATE questions SET subject=?, chapter=?, topic=?, difficulty=? WHERE tpl_id=?", t.subject, t.chapter, t.topic, t.difficulty, req.params.id);
  return { ok: true };
}));
// deleting generators: versions never used in a paper go too; versions already in papers stay with those papers
async function deleteTemplates(ids) {
  let gone = 0, kept = 0;
  const inPractice = new Set((await qa("SELECT qids FROM practice")).flatMap(p => { try { return JSON.parse(p.qids || "[]").map(Number); } catch (e) { return []; } }));
  await tx(async () => {
    for (const id of ids) {
      if (!(await q1("SELECT id FROM templates WHERE id=?", id))) continue;
      // versions in a paper or in a student's practice (incl. error-bank retries) stay, so their history keeps working
      const unused = (await qa("SELECT q.id FROM questions q WHERE q.tpl_id=? AND NOT EXISTS (SELECT 1 FROM test_questions tq WHERE tq.question_id=q.id)", id)).filter(r => !inPractice.has(r.id));
      for (const r of unused) await run("DELETE FROM questions WHERE id=?", r.id);
      await run("DELETE FROM retries WHERE tpl_id=?", id);
      kept += Number((await q1("SELECT COUNT(*) AS n FROM questions WHERE tpl_id=?", id)).n);
      await run("DELETE FROM templates WHERE id=?", id); gone++;
    }
  });
  return { deleted: gone, kept_in_papers: kept };
}
app.delete("/api/templates/:id", auth, central, wrap(async req => {
  const r = await deleteTemplates([Number(req.params.id)]); await audit(req, "Deleted generators", String(r.deleted)); return r;
}));
app.post("/api/templates/delete", auth, central, wrap(async req => {
  const ids = (Array.isArray((req.body || {}).ids) ? req.body.ids : []).map(Number).filter(Boolean).slice(0, 2000);
  if (!ids.length) bad("Nothing chosen.");
  if (ids.length > 1) bad("Delete generators one at a time.");
  const r = await deleteTemplates(ids); await audit(req, "Deleted generators", `${r.deleted} generators`); return r;
}));
// ---- a generator is one entry in the bank. Its numbers are only kept where a paper or a student's practice uses them
// (a paper must keep the exact question for marking and reviews). The same numbers are never stored twice.
// forStudent: a copy that sits in a paper not yet published is never handed to a student (that would show the paper early)
async function genCopy(T, v, by, forStudent) {
  // a generator whose text also lists its options: the list is left out of the saved question
  if ((T.qtype === "single" || T.qtype === "multi") && Array.isArray(v.options)) v = Object.assign({}, v, { text: stemOnly({ text: v.text, options: v.options }) });
  const opts = JSON.stringify(v.options || []);
  const hit = await q1(`SELECT id FROM questions WHERE tpl_id=? AND tpl_vals=? AND COALESCE(tpl_form,0)=? AND text=? AND options=?
      ${forStudent ? `AND NOT EXISTS (SELECT 1 FROM test_questions tq JOIN tests x ON x.id=tq.test_id WHERE tq.question_id=questions.id AND ${heldX()})` : ""} ORDER BY id LIMIT 1`,
    T.id, v.key, v.form || 0, v.text, opts);
  if (hit) { GEN_FRESH.set(Number(hit.id), Date.now()); return hit.id; }
  const id = await insert(`INSERT INTO questions (subject, chapter, topic, qtype, difficulty, text, image, options, answer, solution, created_by, fmt, source, exam, bank, qstyle, tpl_id, tpl_vals, tpl_form)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, T.subject, T.chapter, T.topic || "", T.qtype, T.difficulty, v.text, T.image || "", opts, v.answer, v.solution,
    by || null, "", "Template: " + T.title, "", "portal", "", T.id, v.key, v.form || 0);
  GEN_FRESH.set(Number(id), Date.now());
  return id;
}
// generator copies nothing uses any more (no paper, no practice) are deleted.
// A copy made in the last hour is kept: a paper being put together may be about to link it.
const GEN_FRESH = new Map();
let pruneTimer = null;
const pruneSoon = () => { clearTimeout(pruneTimer); pruneTimer = setTimeout(() => pruneGenCopies().catch(e => console.error("prune:", e.message)), 5000); };
async function pruneGenCopies() {
  const hour = Date.now() - 3600 * 1000;
  for (const [id, at] of GEN_FRESH) if (at < hour) GEN_FRESH.delete(id);
  const used = new Set((await qa("SELECT DISTINCT question_id AS id FROM test_questions")).map(r => Number(r.id)));
  for (const p of await qa("SELECT qids, answers, adapt FROM practice"))
    for (const txt of [p.qids, p.answers, p.adapt]) for (const m of String(txt || "").matchAll(/(?:"id"\s*:\s*|[\[,{]\s*"?)(\d+)/g)) used.add(Number(m[1]));
  const copies = await qa("SELECT id FROM questions WHERE tpl_id IS NOT NULL");
  let gone = 0;
  await tx(async () => { for (const r of copies) if (!used.has(Number(r.id)) && !GEN_FRESH.has(Number(r.id))) { await run("DELETE FROM questions WHERE id=?", r.id); gone++; } });
  return gone;
}
// make versions and save them into the Portal bank. With test_id: numbers already given to that test's batches are not repeated.
app.post("/api/templates/:id/make", auth, central, wrap(async req => {
  const t = tplOut((await q1("SELECT * FROM templates WHERE id=? AND COALESCE(hidden,0)=0", req.params.id)) || bad("Template not found."));
  // save: false makes versions only for a Word download: nothing is stored in the bank
  // saving is only for a test paper (one version linked to one question number); the bank keeps the generator itself, never copies
  const save = (req.body || {}).save !== false && !!Number((req.body || {}).test_id);
  const count = Math.max(1, Math.min(save ? 50 : 100, Number((req.body || {}).count) || 1)), testId = Number((req.body || {}).test_id) || 0;
  // numbers these batches already had are not given again (in any form); otherwise a set may come back in a form not made yet
  const avoid = new Set(testId
    ? (await qa(`SELECT DISTINCT q.tpl_vals FROM questions q JOIN test_questions tq ON tq.question_id=q.id WHERE q.tpl_id=? AND tq.test_id IN
         (SELECT tb2.test_id FROM test_batches tb2 WHERE tb2.batch_id IN (SELECT batch_id FROM test_batches WHERE test_id=?))`, t.id, testId)).map(r => r.tpl_vals)
    : []);
  const formSeen = {};
  for (const r of await qa("SELECT tpl_vals, COALESCE(tpl_form,0) AS f FROM questions WHERE tpl_id=?", t.id)) { avoid.add(`${r.tpl_vals}#f${r.f}`); formSeen[r.f] = (formSeen[r.f] || 0) + 1; }
  const made = [];
  for (let i = 0; i < count; i++) {
    let v; try { v = TPL.make(t.spec, { avoid, formSeen }); } catch (e) { if (!made.length) bad(e.message); break; }
    avoid.add(`${v.key}#f${v.form}`); if (testId) avoid.add(v.key); formSeen[v.form] = (formSeen[v.form] || 0) + 1; made.push(v);
  }
  if (!save) return { made: made.length, asked: count, versions: made.map(v => ({ subject: t.subject, chapter: t.chapter, topic: t.topic, qtype: t.qtype, difficulty: t.difficulty,
    text: v.text, image: t.image, options: v.options || [], answer: v.answer, solution: v.solution, fmt: "" })) };
  const ids = await tx(async () => {
    const out = [];
    for (const v of made.slice(0, 1)) out.push(await genCopy(t, v, req.user.id));
    return out;
  });
  return { ids, made: ids.length, asked: count };
}));
// ---- choosing questions for a new paper: what these batches have already had, and how they did on it
async function batchPapers(t) {
  return qa(`SELECT DISTINCT t2.* FROM tests t2 JOIN test_batches tb ON tb.test_id=t2.id
             WHERE t2.id<>? AND tb.batch_id IN (SELECT batch_id FROM test_batches WHERE test_id=?) ORDER BY t2.test_date, t2.id`, t.id, t.id);
}
// questions already given to this test's batches in other papers: { question id: [paper codes] }
app.get("/api/tests/:id/used", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id), used = {};
  for (const p of await batchPapers(t))
    for (const r of await qa("SELECT question_id FROM test_questions WHERE test_id=?", p.id)) (used[r.question_id] = used[r.question_id] || []).push(p.code);
  return { used, papers: (await batchPapers(t)).length };
}));
// questions from earlier papers of these batches, with how many of these batches' students got them wrong or skipped them
app.get("/api/tests/:id/repeat", auth, admin, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id), scope = await campusScope(req.user);
  const bids = new Set((await qa("SELECT batch_id FROM test_batches WHERE test_id=?", t.id)).map(r => r.batch_id));
  const subject = String(req.query.subject || "").toLowerCase(), qtypes = String(req.query.qtype || "").split("|").filter(Boolean);
  const stat = new Map();
  for (const p of await batchPapers(t)) {
    const links = new Map((await qa("SELECT qno, question_id FROM test_questions WHERE test_id=?", p.id)).map(r => [r.qno, r.question_id]));
    if (!links.size) continue;
    const { scored } = await scoredCached(p);
    for (const x of scored) {
      if (!bids.has(x.batch_id) || !inScope(scope, x.campus_id)) continue;
      for (const d of x.detail) {
        const qid = links.get(d.q); if (!qid || d.result === "nokey" || d.result === "extra") continue;
        const c = stat.get(qid) || { n: 0, right: 0, wrong: 0, blank: 0, partial: 0, papers: new Set(), date: "" };
        c.n++; if (d.result === "wrong") c.wrong++; else if (d.result === "blank") c.blank++; else if (d.result === "partial") c.partial++; else c.right++;
        c.papers.add(`${p.code} Q${d.q}`); c.date = p.test_date || c.date; stat.set(qid, c);
      }
    }
  }
  const ids = [...stat.keys()];
  if (!ids.length) return { rows: [], papers: (await batchPapers(t)).map(p => p.code) };
  const rows = await qa(`SELECT id, subject, chapter, topic, qtype, qstyle, difficulty, text, solution, image, options, answer, fmt, source, year, exam
                         FROM questions WHERE ${inList("id", ids)} AND COALESCE(hidden,0)=0`);
  const out = rows.filter(r => (!subject || String(r.subject).toLowerCase() === subject) && (!qtypes.length || qtypes.includes(r.qtype))).map(r => {
    const c = stat.get(r.id);
    return Object.assign(r, { options: JSON.parse(r.options || "[]"), stats: { n: c.n, right: c.right, wrong: c.wrong, blank: c.blank, partial: c.partial,
      wrong_pct: Math.round((c.wrong / c.n) * 100), blank_pct: Math.round((c.blank / c.n) * 100), papers: [...c.papers], date: c.date } });
  });
  return { rows: out, papers: (await batchPapers(t)).map(p => p.code) };
}));
// ------------------------------------------------------------------ paper creator: a whole paper from chosen chapters / subtopics and a count per level (L1-L5) per section
// Bank questions and generator versions are mixed; generator versions get numbers these batches have not had and go into the bank only when the paper is saved.
const AP_LEVEL_ALIASES = Object.fromEntries(QLEVELS.map(l => [l, [l]]));
const AP_BANK_TYPES = { single: ["single"], multi: ["multi"], integer: ["integer"], decimal: ["decimal", "integer"] };
const AP_GEN_TYPES = { single: ["single"], multi: [], integer: ["integer"], decimal: ["decimal", "integer"] };
// when a level runs short, the nearest levels are tried (staying on the same side of Main / Advanced first)
const AP_NEXT_LEVEL = { L1: ["L2", "L3", "L4", "L5"], L2: ["L3", "L1", "L4", "L5"], L3: ["L2", "L4", "L1", "L5"], L4: ["L5", "L3", "L2", "L1"], L5: ["L4", "L3", "L2", "L1"] };
// a section's name tells its style: "paragraph" sections take paragraph questions, "matching" sections match-the-column ones first
const apStyle = sec => (/paragraph/i.test(sec.name) ? "paragraph" : /match/i.test(sec.name) ? "matrix" : "");
const apShuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const AP_DRAFTS = new Map(); // token -> draft (a paper shown for checking, not saved yet)
const AP_DRAFT_MS = 3 * 60 * 60 * 1000;
function apKeepDraft(d) {
  const now = Date.now();
  for (const [k, v] of AP_DRAFTS) if (now - v.at > AP_DRAFT_MS) AP_DRAFTS.delete(k);
  while (AP_DRAFTS.size >= 40) AP_DRAFTS.delete(AP_DRAFTS.keys().next().value);
  AP_DRAFTS.set(d.token, d);
}
function apDraft(req, t) {
  const d = AP_DRAFTS.get(str((req.body || {}).token, 80));
  if (!d || d.testId !== t.id || d.userId !== req.user.id || Date.now() - d.at > AP_DRAFT_MS) bad("This preview has expired. Press Generate again.");
  return d;
}
// subject names are compared loosely: MATHS = Mathematics, Botany / Zoology = Biology
const AP_SUBJ = { maths: "mathematics", math: "mathematics", botany: "biology", zoology: "biology" };
const apSubj = s => { const k = String(s || "").trim().toLowerCase(); return AP_SUBJ[k] || k; };
const AP_STANDARD = new Set(["physics", "chemistry", "mathematics", "biology"]);
// the subjects a section draws from: its own subject, or for a mixed section (e.g. EAPCET) every subject chosen
async function apBankSubjects() {
  const rows = await qa("SELECT DISTINCT lower(subject) AS s FROM questions WHERE COALESCE(hidden,0)=0 UNION SELECT DISTINCT lower(subject) AS s FROM templates WHERE COALESCE(hidden,0)=0");
  return new Set(rows.map(r => r.s));
}
// question ids these batches already had in their other papers
async function apUsedByBatches(t) {
  return new Set((await qa(`SELECT DISTINCT tq.question_id AS id FROM test_questions tq WHERE tq.test_id<>? AND tq.test_id IN
      (SELECT tb2.test_id FROM test_batches tb2 WHERE tb2.batch_id IN (SELECT batch_id FROM test_batches WHERE test_id=?))`, t.id, t.id)).map(r => r.id));
}
function apSections(t) {
  const layout = layoutOf(t), idx = OMR.questionIndex(layout);
  return layout.sections.map((sec, si) => ({ si, name: sec.name, subject: sec.subject, qtype: sec.qtype, style: apStyle(sec), qnos: idx.filter(x => x.si === si).map(x => x.qno) }));
}
async function apLinks(t) { return Object.fromEntries((await qa("SELECT qno, question_id FROM test_questions WHERE test_id=?", t.id)).map(r => [r.qno, r.question_id])); }

// what can be chosen: every chapter and subtopic with its counts per level in the bank and among the generators
app.get("/api/tests/:id/autopaper", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id);
  const sections = apSections(t), links = await apLinks(t);
  sections.forEach(s => (s.picked = s.qnos.filter(q => links[q]).length));
  const bw = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "chapter != ''"], ba = [];
  const bkw = bankWhere(req.query.bank); if (bkw) { bw.push(bkw.w); ba.push(...bkw.a); }
  if (req.query.pyq === "1") bw.push("(year IS NOT NULL OR COALESCE(exam,'') != '')");
  if (req.query.pyq === "0") bw.push("(year IS NULL AND COALESCE(exam,'') = '')");
  const bank = await qa(`SELECT subject, chapter, COALESCE(topic,'') AS topic, qtype, difficulty, COALESCE(qstyle,'') AS qstyle, COUNT(*) AS n FROM questions
     WHERE ${bw.join(" AND ")} GROUP BY subject, chapter, COALESCE(topic,''), qtype, difficulty, COALESCE(qstyle,'')`, ...ba);
  const gen = await qa(`SELECT subject, chapter, COALESCE(topic,'') AS topic, qtype, difficulty, COUNT(*) AS n FROM templates
     WHERE COALESCE(hidden,0)=0 AND chapter != '' GROUP BY subject, chapter, COALESCE(topic,''), qtype, difficulty`);
  bank.forEach(r => (r.difficulty = levelOf(r.difficulty)));
  // earlier papers' choices, to use again ("same as last week's test")
  const others = (await qa("SELECT id, code, name, test_date, blueprint FROM tests WHERE id<>? AND COALESCE(blueprint,'') != '' ORDER BY id DESC LIMIT 30", t.id))
    .map(r => { let b = null; try { b = JSON.parse(r.blueprint); } catch (e) { /* skip */ } return b && { id: r.id, code: r.code, name: r.name, date: r.test_date, blueprint: b }; }).filter(Boolean);
  let blueprint = null; try { blueprint = JSON.parse(t.blueprint || "null"); } catch (e) { /* none */ }
  return { sections, bank, gen, blueprint, others, subjects: [...(await apBankSubjects())] };
}));

// one paper-building run: keeps what is already in the paper so nothing repeats, and the pools it draws from
async function apPlanner(t, opts) {
  const subjects = await apBankSubjects();
  const skipUsed = opts.skip_used !== false;
  const batchUsed = opts.usedIds || (skipUsed ? await apUsedByBatches(t) : new Set());
  const inPaper = new Set(), genUse = new Map(), pools = new Map(), notes = [];
  // only the generators of the chosen chapters are read
  const chaps = [...new Set(opts.scopes.map(c => c.chapter))];
  const tplRows = opts.source === "bank" || !chaps.length ? [] : await qa(`SELECT id, title, subject, chapter, COALESCE(topic,'') AS topic, qtype, difficulty, spec, image FROM templates
     WHERE COALESCE(hidden,0)=0 AND chapter IN (${chaps.map(() => "?").join(",")})`, ...chaps);
  tplRows.forEach(r => { try { r.spec = JSON.parse(r.spec || "{}"); } catch (e) { r.spec = null; } });
  const tplAvoid = new Map(), tplDead = new Set();
  async function avoidFor(tp) {
    if (tplAvoid.has(tp.id)) return tplAvoid.get(tp.id);
    // numbers these batches already had are not given again (in any form); a form already made for a set is not made again
    const avoid = new Set(skipUsed ? (await qa(`SELECT DISTINCT q.tpl_vals FROM questions q JOIN test_questions tq ON tq.question_id=q.id WHERE q.tpl_id=? AND tq.test_id IN
         (SELECT tb2.test_id FROM test_batches tb2 WHERE tb2.batch_id IN (SELECT batch_id FROM test_batches WHERE test_id=?))`, tp.id, t.id)).map(r => r.tpl_vals) : []);
    // numbers a batch already had in its printed material (DPPs) are not given again either
    if (opts.genAvoid && opts.genAvoid.has(tp.id)) for (const k of opts.genAvoid.get(tp.id)) avoid.add(k);
    const formSeen = {};
    for (const r of await qa("SELECT tpl_vals, COALESCE(tpl_form,0) AS f FROM questions WHERE tpl_id=?", tp.id)) { avoid.add(`${r.tpl_vals}#f${r.f}`); formSeen[r.f] = (formSeen[r.f] || 0) + 1; }
    const a = { avoid, formSeen }; tplAvoid.set(tp.id, a); return a;
  }
  const known = new Set([...subjects].map(apSubj));
  const subjOf = sec => { const k = apSubj(sec.subject); return known.has(k) || AP_STANDARD.has(k) ? k : null; };
  const scopesFor = sec => { const s = subjOf(sec); return opts.scopes.filter(c => !s || apSubj(c.subject) === s); };
  const scopeKey = c => `${c.subject.toLowerCase()}\u0001${c.chapter}\u0001${c.topic || ""}`;
  // a pool of random bank questions for one scope + level + section type, refilled lazily
  async function bankPool(sec, scope, level, style) {
    const k = `${sec.qtype}|${style}|${scopeKey(scope)}|${level}`;
    if (pools.has(k)) return pools.get(k);
    const w = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "lower(subject)=?", "chapter=?"], a = [scope.subject.toLowerCase(), scope.chapter];
    if (scope.topic) { w.push("COALESCE(topic,'')=?"); a.push(scope.topic); }
    const types = AP_BANK_TYPES[sec.qtype] || [sec.qtype], lv = AP_LEVEL_ALIASES[level];
    w.push(`qtype IN (${types.map(() => "?").join(",")})`, `difficulty IN (${lv.map(() => "?").join(",")})`); a.push(...types, ...lv);
    if (style) { w.push("COALESCE(qstyle,'')=?"); a.push(style); } else w.push("COALESCE(qstyle,'')<>'paragraph'");
    const bkw = bankWhere(opts.bank); if (bkw) { w.push(bkw.w); a.push(...bkw.a); }
    if (opts.pyq === "1") w.push("(year IS NOT NULL OR COALESCE(exam,'') != '')");
    if (opts.pyq === "0") w.push("(year IS NULL AND COALESCE(exam,'') = '')");
    let got = (await qa(`SELECT id, passage_id, pqno FROM questions WHERE ${w.join(" AND ")} ORDER BY RANDOM() LIMIT 400`, ...a)).filter(r => !batchUsed.has(r.id));
    if (style === "paragraph") {   // the questions of one paragraph come one after another, in their order, so a paper gets the paragraph whole
      const byP = new Map(); for (const r of got) if (r.passage_id) { if (!byP.has(r.passage_id)) byP.set(r.passage_id, []); byP.get(r.passage_id).push(r); }
      const seen = new Set(), out = [];
      for (const r of got) { if (!r.passage_id) { out.push(r); continue; } if (seen.has(r.passage_id)) continue; seen.add(r.passage_id);
        out.push(...byP.get(r.passage_id).sort((x, y) => (x.pqno || 0) - (y.pqno || 0) || x.id - y.id)); }
      got = out;
    }
    const rows = got.map(r => r.id);
    pools.set(k, rows); return rows;
  }
  async function fromBank(sec, scope, level, skip) {
    const styles = sec.style === "matrix" ? ["matrix", ""] : [sec.style];
    for (const st of styles) {
      const pool = await bankPool(sec, scope, level, st);
      const i = pool.findIndex(id => !inPaper.has(id) && !(skip && skip.has(id)));
      if (i >= 0) { const id = pool.splice(i, 1)[0]; inPaper.add(id); return { kind: "bank", id }; }
    }
    return null;
  }
  async function fromGen(sec, scope, level, skip) {
    if (sec.style) return null;
    const types = AP_GEN_TYPES[sec.qtype] || [];
    const cands = tplRows.filter(tp => tp.spec && !tplDead.has(tp.id) && types.includes(tp.qtype) && apSubj(tp.subject) === apSubj(scope.subject) &&
      tp.chapter === scope.chapter && (!scope.topic || tp.topic === scope.topic) && levelOf(tp.difficulty) === level && !(skip && skip.has("t" + tp.id)));
    // generators used least in this paper first, so one paper spreads over many generators
    apShuffle(cands).sort((x, y) => (genUse.get(x.id) || 0) - (genUse.get(y.id) || 0));
    for (const tp of cands) {
      const a = await avoidFor(tp);
      let v; try { v = TPL.make(tp.spec, { avoid: a.avoid, formSeen: a.formSeen }); } catch (e) { tplDead.add(tp.id); continue; }
      a.avoid.add(`${v.key}#f${v.form}`); if (skipUsed) a.avoid.add(v.key); a.formSeen[v.form] = (a.formSeen[v.form] || 0) + 1;
      genUse.set(tp.id, (genUse.get(tp.id) || 0) + 1);
      return { kind: "gen", tpl: tp, v };
    }
    return null;
  }
  // one question for one slot: the wanted source, scope and level first; then other chapters chosen; then the other source; then a nearby level
  async function pick(sec, slot, skip) {
    const scopes = slot.scopes, wantGen = slot.gen;
    const tries = [];
    for (const lv of [slot.level, ...AP_NEXT_LEVEL[slot.level]]) {
      for (const src of wantGen ? ["gen", "bank"] : ["bank", "gen"]) {
        if (src === "gen" && opts.source === "bank") continue;
        tries.push([src, lv]);
      }
    }
    for (const [src, lv] of tries) for (const sc of scopes) {
      const got = src === "gen" ? await fromGen(sec, sc, lv, skip) : await fromBank(sec, sc, lv, skip);
      if (got) return Object.assign(got, { level: lv, scope: sc });
    }
    return null;
  }
  // numbers already shown in this preview are not made again
  async function reserve(id, key, form) { const tp = tplRows.find(r => r.id === id); if (!tp) return; const a = await avoidFor(tp); a.avoid.add(`${key}#f${form || 0}`); if (skipUsed) a.avoid.add(key); }
  return { scopesFor, pick, fromGen, reserve, inPaper, genUse, notes, subjOf };
}
async function apItem(got) {
  if (!got) return null;
  if (got.kind === "bank") {
    const q = await q1("SELECT id, subject, chapter, topic, qtype, qstyle, difficulty, text, solution, image, options, answer, fmt, source, year, exam, passage_id FROM questions WHERE id=?", got.id);
    q.options = JSON.parse(q.options || "[]"); q.difficulty = levelOf(q.difficulty); await withPassages([q]);
    return { kind: "bank", id: q.id, q, level: got.level, scope: got.scope };
  }
  const tp = got.tpl, v = got.v;
  return { kind: "gen", tpl_id: tp.id, tpl_title: tp.title, v: { text: v.text, options: v.options || [], answer: v.answer, solution: v.solution, key: v.key, form: v.form || 0 },
    q: { subject: tp.subject, chapter: tp.chapter, topic: tp.topic, qtype: tp.qtype, difficulty: levelOf(tp.difficulty), text: v.text, image: tp.image, options: v.options || [], answer: v.answer, solution: v.solution, fmt: "", source: "Generator: " + tp.title },
    level: got.level, scope: got.scope };
}
function apClean(b) {
  const scopes = (Array.isArray(b.scopes) ? b.scopes : []).slice(0, 2000).map(c => ({ subject: str(c && c.subject, 40), chapter: str(c && c.chapter, 120), topic: str(c && c.topic, 120) }))
    .filter(c => c.subject && c.chapter);
  // a whole chapter covers its subtopics: drop subtopic entries of a chapter chosen whole
  const whole = new Set(scopes.filter(c => !c.topic).map(c => `${c.subject.toLowerCase()}\u0001${c.chapter}`));
  const seen = new Set(), clean = [];
  for (const c of scopes) { const k = `${c.subject.toLowerCase()}\u0001${c.chapter}\u0001${c.topic}`; if (seen.has(k) || (c.topic && whole.has(`${c.subject.toLowerCase()}\u0001${c.chapter}`))) continue; seen.add(k); clean.push(c); }
  const levels = {};
  for (const [si, l] of Object.entries(b.levels || {})) levels[si] = Object.fromEntries(QLEVELS.map(x => [x, Math.max(0, Math.min(300, Math.round(Number(l && l[x]) || 0)))]));
  return { scopes: clean, levels, source: ["mix", "bank", "gen"].includes(b.source) ? b.source : "mix", gen_share: Math.max(0, Math.min(100, Math.round(Number(b.gen_share) || 0))),
    bank: BANKS.includes(b.bank) ? b.bank : "", pyq: ["1", "0"].includes(String(b.pyq)) ? String(b.pyq) : "", skip_used: b.skip_used !== false,
    mode: b.mode === "fill" ? "fill" : "replace", order: b.order === "easyfirst" ? "easyfirst" : "mixed" };
}
const apOut = (qno, it, si) => it && { qno, si, kind: it.kind, id: it.id || null, tpl_title: it.tpl_title || "", level: it.level, wanted: it.wanted, q: it.q, scope: it.scope };
app.post("/api/tests/:id/autopaper/preview", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id), opts = apClean(req.body || {});
  if (!opts.scopes.length) bad("Choose at least one chapter or subtopic.");
  const sections = apSections(t), links = await apLinks(t);
  const P = await apPlanner(t, opts);
  const slots = {}, notes = [];
  // in "fill" mode the questions already picked stay and count as used
  if (opts.mode === "fill") Object.values(links).forEach(id => P.inPaper.add(id));
  let made = 0;
  for (const sec of sections) {
    const scopes = P.scopesFor(sec);
    const target = opts.mode === "fill" ? sec.qnos.filter(q => !links[q]) : sec.qnos;
    if (!target.length) continue;
    if (!scopes.length) { notes.push(`${sec.name}: no chapters chosen for ${titleWord(sec.subject)}, so it was left as it was.`); continue; }
    const want = opts.levels[sec.si] || {};
    const total = QLEVELS.reduce((a, l) => a + (want[l] || 0), 0);
    if (total !== target.length) bad(`${sec.name}: the five level counts must add up to ${target.length} (now ${total}).`);
    const levels = QLEVELS.flatMap(l => Array(want[l] || 0).fill(l));
    if (opts.order !== "easyfirst") apShuffle(levels);
    // which slots take generator versions
    const nGen = opts.source === "gen" ? target.length : opts.source === "bank" ? 0 : Math.round(target.length * opts.gen_share / 100);
    const genAt = new Set(apShuffle(target.map((_, i) => i)).slice(0, nGen));
    // chapters take turns, so every chosen chapter or subtopic gets its share
    const order = apShuffle(scopes.slice());
    let missing = 0, swapped = { level: 0, gen: 0, bank: 0 };
    for (let i = 0; i < target.length; i++) {
      const first = order[i % order.length], rest = order.filter(c => c !== first);
      const slot = { level: levels[i], gen: genAt.has(i), scopes: [first, ...apShuffle(rest)] };
      const it = await apItem(await P.pick(sec, slot));
      if (!it) { missing++; continue; }
      it.wanted = { level: slot.level, gen: slot.gen };
      if (it.level !== slot.level) swapped.level++;
      if (slot.gen && it.kind === "bank") swapped.bank++;
      if (!slot.gen && it.kind === "gen") swapped.gen++;
      slots[target[i]] = Object.assign(it, { si: sec.si, prefer: { level: slot.level, gen: slot.gen, scope: first } });
      made++;
    }
    if (swapped.level) notes.push(`${sec.name}: ${swapped.level} question${swapped.level === 1 ? "" : "s"} came from a different level, because the chosen chapters ran short.`);
    if (swapped.bank && opts.source !== "bank") notes.push(`${sec.name}: ${swapped.bank} bank question${swapped.bank === 1 ? "" : "s"} used where a generator was wanted (no matching generator${AP_GEN_TYPES[sec.qtype].length ? "" : " for this question type"}).`);
    if (swapped.gen && opts.source === "bank") notes.push(`${sec.name}: ${swapped.gen} generator version${swapped.gen === 1 ? "" : "s"} used, because the bank ran short.`);
    const repeats = [...P.genUse.entries()].filter(([id, n]) => n > 1 && Object.values(slots).some(it => it.si === sec.si && it.tpl_id === id)).length;
    if (repeats) notes.push(`${sec.name}: ${repeats} generator${repeats === 1 ? " is" : "s are"} used more than once, each time with different numbers, because few generators fit.`);
    if (missing) notes.push(`${sec.name}: ${missing} question number${missing === 1 ? " is" : "s are"} still empty. The chosen chapters have nothing more of this type${opts.skip_used ? " that these batches haven't had" : ""}.`);
  }
  const token = crypto.randomBytes(16).toString("hex");
  apKeepDraft({ token, testId: t.id, userId: req.user.id, at: Date.now(), opts, slots, keep: opts.mode === "fill" ? links : {}, seen: {} });
  return { token, notes, made, slots: Object.entries(slots).map(([qno, it]) => apOut(Number(qno), it, it.si)), kept: opts.mode === "fill" ? Object.keys(links).map(Number) : [] };
}));
const titleWord = s => String(s || "").charAt(0) + String(s || "").slice(1).toLowerCase();
// another question for one number of the preview: same chapter and level when there is one
app.post("/api/tests/:id/autopaper/swap", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id), d = apDraft(req, t), qno = Number((req.body || {}).qno);
  const cur = d.slots[qno]; if (!cur) bad("That question number isn't in this preview.");
  const sec = apSections(t)[cur.si];
  const P = await apPlanner(t, d.opts);
  Object.values(d.slots).forEach(it => it.id && P.inPaper.add(it.id)); Object.values(d.keep).forEach(id => P.inPaper.add(id));
  // what this number already showed is not shown again
  const seen = new Set(d.seen[qno] || []); if (cur.id) seen.add(cur.id); if (cur.tpl_id) seen.add("t" + cur.tpl_id);
  const scopes = P.scopesFor(sec);
  const keepGen = (req.body || {}).source === "gen" ? true : (req.body || {}).source === "bank" ? false : cur.kind === "gen";
  // a generator question gets new numbers; the same generator is fine when it is the only one
  for (const it of Object.values(d.slots)) if (it.tpl_id) { P.genUse.set(it.tpl_id, (P.genUse.get(it.tpl_id) || 0) + 1); await P.reserve(it.tpl_id, it.v.key, it.v.form); }
  const slot = { level: cur.level, gen: keepGen, scopes: [cur.scope, ...apShuffle(scopes.filter(c => c !== cur.scope && !(c.chapter === cur.scope.chapter && c.topic === cur.scope.topic)))] };
  let got = null;
  if (keepGen) {
    // another generator of the same chapter and level; failing that, new numbers from the same generator
    for (const sc of slot.scopes) if (!got) { const g = await P.fromGen(sec, sc, cur.level, seen); if (g) got = Object.assign(g, { level: cur.level, scope: sc }); }
    if (!got && cur.kind === "gen") { const g = await P.fromGen(sec, cur.scope, cur.level); if (g) got = Object.assign(g, { level: cur.level, scope: cur.scope }); }
  }
  if (!got) got = await P.pick(sec, slot, seen);
  const it = await apItem(got);
  if (!it) bad("No other question fits this number with your choices.");
  d.seen[qno] = [...seen];
  it.wanted = cur.wanted; it.si = cur.si; it.prefer = cur.prefer;
  d.slots[qno] = it; d.at = Date.now();
  return apOut(qno, it, cur.si);
}));
// save the preview into the test: generator versions go into the bank now, then every number is linked and the answer key filled
app.post("/api/tests/:id/autopaper/save", auth, central, wrap(async req => {
  const t = await visibleTest(req.user, req.params.id), d = apDraft(req, t);
  if (await q1("SELECT 1 AS x FROM attempts WHERE test_id=? LIMIT 1", t.id)) bad("Students have already started this test online, so its questions can't be replaced.");
  const r = await tx(async () => {
    const links = { ...d.keep };
    let newGen = 0;
    for (const [qno, it] of Object.entries(d.slots)) {
      if (it.kind === "bank") { links[qno] = it.id; continue; }
      const q = it.q, v = it.v;
      links[qno] = await genCopy({ id: it.tpl_id, title: it.tpl_title, subject: q.subject, chapter: q.chapter, topic: q.topic, qtype: q.qtype, difficulty: q.difficulty, image: q.image }, v, req.user.id);
      newGen++;
    }
    // sections the run left alone keep their questions
    if (d.opts.mode === "replace") {
      const done = new Set(Object.values(d.slots).map(it => it.si));
      const old = await apLinks(t), secOf = Object.fromEntries(OMR.questionIndex(layoutOf(t)).map(x => [x.qno, x.si]));
      for (const [qno, id] of Object.entries(old)) if (!done.has(secOf[qno]) && !(qno in links)) links[qno] = id;
    }
    await saveLinks(t, links);
    await run("UPDATE tests SET blueprint=? WHERE id=?", JSON.stringify(d.opts), t.id);
    return { linked: Object.keys(links).length, generated: newGen };
  });
  AP_DRAFTS.delete(d.token); pruneSoon();
  await audit(req, "Generated a paper", `${t.code}: ${r.linked} questions, ${r.generated} new generator versions`);
  return r;
}));
// ================================================================ Material and DPP: print-ready DPPs, revision DPPs and chapter-wise PYQ booklets
// A sheet is built from chosen chapters / subtopics with the paper creator's picker (bank questions and generator versions mixed).
// Bank questions are kept by id, so a correction in the bank shows on the next print; generator versions are kept whole in the sheet
// (they never go into the bank). A sheet made for a batch's Year plan does not repeat what that batch's other sheets had.
const MT_KINDS = ["dpp", "revision", "pyq", "module"];
const MT_SECS = {
  single: { name: "Single correct", qtype: "single", style: "" },
  multi: { name: "One or more correct", qtype: "multi", style: "" },
  numerical: { name: "Numerical answer", qtype: "decimal", style: "" },
  paragraph: { name: "Paragraph based", qtype: "single", style: "paragraph" },
};
const MT_SEC_KEYS = Object.keys(MT_SECS);
// how the questions are spread over the five levels, in percent
const MT_MIX = { foundation: [40, 40, 20, 0, 0], main: [20, 40, 30, 10, 0], mainadv: [10, 25, 30, 25, 10], adv: [0, 10, 30, 40, 20] };
const mtSplit = (n, p) => {
  const o = Object.fromEntries(QLEVELS.map(l => [l, 0]));
  QLEVELS.forEach((l, i) => (o[l] = Math.floor(n * p[i] / 100)));
  let left = n - QLEVELS.reduce((a, l) => a + o[l], 0);
  const order = QLEVELS.map((l, i) => [l, n * p[i] / 100 - o[l], p[i]]).sort((a, b) => b[1] - a[1] || b[2] - a[2]);
  for (let i = 0; left > 0 && order.some(x => x[2] > 0); i = (i + 1) % order.length) if (order[i][2] > 0) { o[order[i][0]]++; left--; }
  return o;
};
function mtClean(b) {
  b = b || {};
  const base = apClean({ scopes: b.scopes, source: b.source, gen_share: b.gen_share, bank: b.bank, pyq: b.pyq, order: b.order });
  const counts = {};
  for (const k of MT_SEC_KEYS) counts[k] = Math.max(0, Math.min(60, Math.round(Number(b.counts && b.counts[k]) || 0)));
  let mix = Array.isArray(b.mix) && b.mix.length === 5 ? b.mix.map(x => Math.max(0, Math.min(100, Math.round(Number(x) || 0)))) : MT_MIX[b.mix] || MT_MIX.main;
  if (!mix.some(x => x > 0)) mix = MT_MIX.main;
  return { scopes: base.scopes, source: base.source, gen_share: b.gen_share == null || b.gen_share === "" ? 30 : base.gen_share, bank: base.bank, pyq: base.pyq,
    order: base.order, counts, mix, mix_name: typeof b.mix === "string" && MT_MIX[b.mix] ? b.mix : "custom", skip_used: b.skip_used !== false };
}
const mtSecList = o => MT_SEC_KEYS.filter(k => o.counts[k] > 0);
// what the batch's other sheets already had: bank ids, and generator numbers per generator
async function mtUsed(planKey, exceptId) {
  const usedIds = new Set(), genAvoid = new Map();
  if (!planKey) return { usedIds, genAvoid };
  for (const r of await qa("SELECT items FROM materials WHERE plan_key=? AND id<>?", planKey, exceptId || 0)) {
    let items = []; try { items = JSON.parse(r.items || "[]"); } catch (e) { /* skip */ }
    for (const it of items) {
      if (it.k === "b") usedIds.add(Number(it.id));
      else if (it.k === "g" && it.q && it.q.key) { if (!genAvoid.has(it.tpl)) genAvoid.set(it.tpl, new Set()); genAvoid.get(it.tpl).add(it.q.key); }
    }
  }
  return { usedIds, genAvoid };
}
// a whole paragraph and its questions, picked at random from the chosen chapters
async function mtParagraphs(o, want, skip) {
  if (!want || !o.scopes.length) return [];
  const w = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "passage_id IS NOT NULL"], a = [];
  const sc = o.scopes.map(c => { a.push(c.subject.toLowerCase(), c.chapter); if (c.topic) a.push(c.topic); return `(lower(subject)=? AND chapter=?${c.topic ? " AND COALESCE(topic,'')=?" : ""})`; });
  w.push(`(${sc.join(" OR ")})`);
  const bkw = bankWhere(o.bank); if (bkw) { w.push(bkw.w); a.push(...bkw.a); }
  if (o.pyq === "1") w.push("(year IS NOT NULL OR COALESCE(exam,'') != '')");
  if (o.pyq === "0") w.push("(year IS NULL AND COALESCE(exam,'') = '')");
  const pids = (await qa(`SELECT DISTINCT passage_id AS p FROM questions WHERE ${w.join(" AND ")}`, ...a)).map(r => Number(r.p));
  apShuffle(pids);
  const out = [];
  for (const p of pids) {
    if (out.length >= want) break;
    const qs = await qa("SELECT id, subject, chapter, COALESCE(topic,'') AS topic, difficulty FROM questions WHERE passage_id=? AND COALESCE(hidden,0)=0 ORDER BY pqno, id", p);
    if (!qs.length || qs.some(q => skip.has(Number(q.id)))) continue;
    if (out.length && out.length + qs.length > want + 1) continue;   // one more than asked is fine, a much bigger paragraph is not
    for (const q of qs) out.push({ kind: "bank", id: Number(q.id), level: levelOf(q.difficulty), scope: { subject: q.subject, chapter: q.chapter, topic: q.topic }, pid: p });
  }
  return out;
}
// the questions of one sheet: each section's count spread over the levels, chapters taking turns
async function mtBuild(o, planKey, exceptId) {
  if (!o.scopes.length) bad("Choose at least one chapter or subtopic.");
  const secs = mtSecList(o);
  if (!secs.length) bad("Give how many questions of at least one type.");
  if (secs.reduce((n, k) => n + o.counts[k], 0) > 120) bad("One sheet can have at most 120 questions.");
  const used = o.skip_used ? await mtUsed(planKey, exceptId) : { usedIds: new Set(), genAvoid: new Map() };
  const P = await apPlanner({ id: 0 }, { scopes: o.scopes, source: o.source, bank: o.bank, pyq: o.pyq, skip_used: true, usedIds: used.usedIds, genAvoid: used.genAvoid });
  const items = [], notes = [];
  for (const [si, key] of secs.entries()) {
    const def = MT_SECS[key], n = o.counts[key];
    if (def.style === "paragraph") {
      const got = await mtParagraphs(o, n, new Set([...used.usedIds, ...P.inPaper]));
      got.forEach(g => { P.inPaper.add(g.id); items.push({ k: "b", id: g.id, si, lv: g.level, sc: g.scope }); });
      if (got.length < n) notes.push(`${def.name}: ${got.length ? `only ${got.length} of ${n} questions` : "no paragraph"} found in the chosen chapters.`);
      continue;
    }
    const sec = { qtype: def.qtype, style: "", subject: "" };
    const want = mtSplit(n, o.mix);
    const levels = QLEVELS.flatMap(l => Array(want[l]).fill(l));
    if (o.order !== "easyfirst") apShuffle(levels); else levels.sort();
    const nGen = o.source === "gen" ? n : o.source === "bank" ? 0 : Math.round(n * o.gen_share / 100);
    const genAt = new Set(apShuffle(levels.map((_, i) => i)).slice(0, nGen));
    const order = apShuffle(o.scopes.slice());
    let missing = 0, moved = 0, wider = 0;
    for (let i = 0; i < levels.length; i++) {
      const first = order[i % order.length], slot = { level: levels[i], gen: genAt.has(i), scopes: [first, ...apShuffle(order.filter(c => c !== first))] };
      // a generator gives at most two questions of a sheet while anything else fits
      const twice = new Set([...P.genUse].filter(([, c]) => c >= 2).map(([id]) => "t" + id));
      let got = await P.pick(sec, slot, twice);
      // the day's subtopics have nothing left: the rest of the chapter
      if (!got && o.wide && o.wide.length) { got = await P.pick(sec, { ...slot, scopes: apShuffle(o.wide.slice()) }, twice); if (got) wider++; }
      if (!got && twice.size) got = await P.pick(sec, slot);
      if (!got) { missing++; continue; }
      if (got.level !== levels[i]) moved++;
      items.push(mtItem(got, si));
    }
    const reps = new Map(); items.filter(it => it.si === si && it.k === "g").forEach(it => reps.set(it.tpl, (reps.get(it.tpl) || 0) + 1));
    const rep = [...reps.values()].filter(c => c > 2).length;
    if (rep) notes.push(`${def.name}: ${rep} generator${rep === 1 ? " gives" : "s give"} more than two questions, each with different numbers, because few questions fit.`);
    if (wider) notes.push(`${def.name}: ${wider} question${wider === 1 ? "" : "s"} came from other subtopics of the chapter, because the day's subtopics ran short.`);
    if (moved) notes.push(`${def.name}: ${moved} question${moved === 1 ? "" : "s"} came from a nearby level, because the chosen chapters ran short.`);
    if (missing) notes.push(`${def.name}: ${missing} question${missing === 1 ? "" : "s"} could not be found in the chosen chapters${o.skip_used && planKey ? " that this batch hasn't had" : ""}.`);
  }
  if (!items.length) bad("The chosen chapters have no questions of these types yet. Choose more chapters or other question types.");
  return { items, notes, secs };
}
// one picked question as it is kept in the sheet
function mtItem(got, si) {
  const sc = { subject: got.scope.subject, chapter: got.scope.chapter, topic: got.scope.topic || "" };
  if (got.kind === "bank") return { k: "b", id: Number(got.id), si, lv: got.level, sc };
  const tp = got.tpl, v = got.v;
  return { k: "g", tpl: tp.id, title: tp.title, si, lv: got.level, sc,
    q: { subject: tp.subject, chapter: tp.chapter, topic: tp.topic || "", qtype: tp.qtype, image: tp.image || "", text: v.text, options: v.options || [], answer: v.answer, solution: v.solution, key: v.key, form: v.form || 0 } };
}
// the sheet's questions with their text, in order: bank ones read now from the bank (also when hidden since), with their paragraph
async function mtQuestions(items) {
  const ids = [...new Set(items.filter(x => x.k === "b").map(x => Number(x.id)))];
  const rows = ids.length ? await withPassages(await qa(`SELECT id, subject, chapter, COALESCE(topic,'') AS topic, qtype, COALESCE(qstyle,'') AS qstyle, difficulty, text, solution, image, options, answer, fmt, source, year, exam, paper, passage_id
      FROM questions WHERE ${inList("id", ids)}`)) : [];
  const byId = new Map(rows.map(r => { r.options = JSON.parse(r.options || "[]"); return [Number(r.id), r]; }));
  return items.map(it => {
    if (it.k === "g") return { ...it.q, difficulty: it.lv, fmt: "", source: "Generator: " + it.title, gen: true };
    const q = byId.get(Number(it.id));
    return q ? { ...q, passage: q.passage ? { ...q.passage } : null } : null;
  });
}
const mtSubjectOf = scopes => { const s = [...new Set(scopes.map(c => { const k = apSubj(c.subject); return k.charAt(0).toUpperCase() + k.slice(1); }))]; return s.length === 1 ? s[0] : s.length ? "Mixed" : ""; };
// "Kinematics (Relative motion, Projectile) · Friction"
function mtTopics(scopes) {
  const by = new Map();
  for (const c of scopes) { if (!by.has(c.chapter)) by.set(c.chapter, new Set()); if (c.topic) by.get(c.chapter).add(c.topic); else by.get(c.chapter).add("*"); }
  return [...by.entries()].map(([ch, t]) => (t.has("*") || !t.size ? ch : `${ch} (${[...t].join(", ")})`)).join(" · ").slice(0, 2000);
}
// the next number in a series (one per kind, subject and batch); a deleted sheet's number is not given again
async function mtNextNo(kind, subject, planKey) {
  const rows = await qa("SELECT code FROM materials WHERE kind=? AND subject=? AND plan_key=?", kind, subject, planKey || "");
  return rows.reduce((n, r) => Math.max(n, Number((/(\d+)$/.exec(r.code || "") || [])[1]) || 0), 0) + 1;
}
// short subject mark in a sheet's code: Phy-DPP-03, Chem-RDPP-02
const MT_ABBR = { physics: "Phy", chemistry: "Chem", mathematics: "Math", maths: "Math", biology: "Bio", botany: "Bot", zoology: "Zoo", mixed: "Mix" };
const mtAbbr = s => MT_ABBR[String(s || "").toLowerCase()] || String(s || "").replace(/[^A-Za-z]/g, "").slice(0, 4);
const MT_KIND_NAME = { dpp: "DPP", revision: "Revision DPP", pyq: "PYQ booklet", module: "Coaching material" };
// one DPP or revision DPP, made and saved
async function mtMake(b, user) {
  const kind = ["dpp", "revision"].includes(b.kind) ? b.kind : "dpp";
  const o = mtClean(b.opts || b);
  const planKey = /^[tb]\d+$/.test(String(b.plan_key || "")) ? String(b.plan_key) : "";
  if (planKey) await planTarget(user, planKey);
  // from the Year plan: when the day's subtopics run short, the rest of the chapter fills the sheet
  if (b.widen) o.wide = apClean({ scopes: o.scopes.filter(c => c.topic).map(c => ({ subject: c.subject, chapter: c.chapter, topic: "" })) }).scopes;
  const built = await mtBuild(o, planKey, 0);
  const subject = mtSubjectOf(o.scopes);
  const no = await mtNextNo(kind, subject, planKey);
  const code = `${subject ? mtAbbr(subject) + "-" : ""}${kind === "revision" ? "RDPP" : "DPP"}-${String(no).padStart(2, "0")}`;
  const title = str(b.title, 150) || (subject && subject !== "Mixed" ? `${subject} ${MT_KIND_NAME[kind]} ${no}` : `${MT_KIND_NAME[kind]} ${no}`);
  const date = PLAN.isDate(b.for_date) ? b.for_date : "";
  const n = built.items.length;
  const minutes = Math.max(0, Math.min(600, Math.round(Number(b.minutes) || 0))) || Math.max(10, Math.round(n * 3 / 5) * 5);
  const now = Date.now();
  const id = await insert(`INSERT INTO materials (kind, title, code, subject, for_date, plan_key, minutes, topics, opts, items, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    kind, title, code, subject, date, planKey, minutes, str(b.topics, 2000) || mtTopics(o.scopes), JSON.stringify({ ...o, secs: built.secs }), JSON.stringify(built.items), user.id, now, now);
  return { id, title, code, count: n, notes: built.notes };
}
// a chapter's past-year questions, whole, as a booklet: by year (newest first) or by subtopic
async function mtPyq(b, user) {
  const subject = str(b.subject, 40), chapter = str(b.chapter, 120);
  if (!subject || !chapter) bad("Choose a chapter.");
  const topics = (Array.isArray(b.topics) ? b.topics : []).map(t => str(t, 120)).filter(Boolean).slice(0, 200);
  const exam = ["JEE Main", "JEE Advanced"].includes(b.exam) ? b.exam : "";
  const y1 = Math.round(Number(b.year_from) || 0), y2 = Math.round(Number(b.year_to) || 0);
  const w = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "lower(subject)=?", "chapter=?", "(year IS NOT NULL OR COALESCE(exam,'') != '')"], a = [subject.toLowerCase(), chapter];
  if (topics.length) { w.push(`COALESCE(topic,'') IN (${topics.map(() => "?").join(",")})`); a.push(...topics); }
  if (exam) { w.push("exam=?"); a.push(exam); }
  if (y1) { w.push("year>=?"); a.push(y1); }
  if (y2) { w.push("year<=?"); a.push(y2); }
  const byTopic = b.order === "topic";
  const rows = await qa(`SELECT id, COALESCE(topic,'') AS topic, difficulty, year, exam, paper, pqno, passage_id FROM questions WHERE ${w.join(" AND ")}`, ...a);
  if (!rows.length) bad("This chapter has no past-year questions with these choices.");
  if (rows.length > 600) bad(`That is ${rows.length} questions, too many for one booklet. Choose fewer years or subtopics.`);
  const yr = r => Number(r.year) || 0;
  rows.sort((x, y) => (byTopic ? x.topic.localeCompare(y.topic) : 0) || yr(y) - yr(x) || String(x.exam || "").localeCompare(String(y.exam || "")) || String(x.paper || "").localeCompare(String(y.paper || "")) || (x.pqno || 0) - (y.pqno || 0) || x.id - y.id);
  // sections: one per year (or subtopic); a paragraph's questions stay together
  const secs = [], items = [];
  for (const r of rows) {
    const name = byTopic ? r.topic || "Other questions" : `${r.exam || "Past year"}${r.year ? " " + r.year : ""}`;
    let si = secs.indexOf(name); if (si < 0) { secs.push(name); si = secs.length - 1; }
    items.push({ k: "b", id: Number(r.id), si, lv: levelOf(r.difficulty), sc: { subject, chapter, topic: r.topic } });
  }
  const now = Date.now(), sname = titleWord(apSubj(subject));
  const years = rows.map(yr).filter(Boolean), lo = Math.min(...years), hi = Math.max(...years), span = years.length ? (lo === hi ? String(lo) : `${lo}–${hi}`) : "";
  const title = str(b.title, 150) || `${chapter}: ${exam || "JEE"} past-year questions${span ? ` (${span})` : ""}`;
  const code = `${mtAbbr(sname)}-PYQ-${String(await mtNextNo("pyq", sname, "")).padStart(2, "0")}`;
  const id = await insert(`INSERT INTO materials (kind, title, code, subject, for_date, plan_key, minutes, topics, opts, items, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    "pyq", title, code, sname, "", "", 0, topics.length ? `${chapter} (${topics.join(", ")})` : chapter,
    JSON.stringify({ subject, chapter, topics, exam, year_from: y1 || null, year_to: y2 || null, order: byTopic ? "topic" : "year", sec_names: secs }), JSON.stringify(items), user.id, now, now);
  return { id, title, count: items.length };
}
// ---- coaching material: one chapter's whole booklet. Theory (uploaded on its own, read when the booklet is printed, so theory added
// later shows by itself), three practice exercises by level (bank and generators, no past-year questions, no question twice) and the
// chapter's past-year questions exam by exam, newest first
const MT_EX = [
  { key: "foundation", name: "Foundation", mix: [50, 50, 0, 0, 0], types: { single: 80, multi: 0, numerical: 20 }, def: 30 },
  { key: "main", name: "JEE Main level", mix: [0, 30, 70, 0, 0], types: { single: 70, multi: 0, numerical: 30 }, def: 30 },
  { key: "adv", name: "JEE Advanced level", mix: [0, 0, 0, 60, 40], types: { single: 45, multi: 30, numerical: 25 }, def: 20 },
];
const MT_PYQ_EXAMS = ["JEE Main", "JEE Advanced"];
// n split by percentages, largest remainders first
const mtShare = (n, pc) => {
  const out = pc.map(p => Math.floor(n * p / 100)); let left = n - out.reduce((a, x) => a + x, 0);
  const ord = pc.map((p, i) => [i, n * p / 100 - out[i], p]).filter(x => x[2] > 0).sort((a, b) => b[1] - a[1] || b[2] - a[2]);
  for (let i = 0; left > 0 && ord.length; i = (i + 1) % ord.length, left--) out[ord[i][0]]++;
  return out;
};
async function mtModule(b, user) {
  const subject = str(b.subject, 40), chapter = str(b.chapter, 120);
  if (!subject || !chapter) bad("Choose a chapter.");
  const topics = [...new Set((Array.isArray(b.topics) ? b.topics : []).map(t => str(t, 120)).filter(Boolean))].slice(0, 200);
  const scopes = topics.length ? topics.map(topic => ({ subject, chapter, topic })) : [{ subject, chapter, topic: "" }];
  const o = mtClean({ scopes, source: b.source, gen_share: b.gen_share, pyq: "0", order: "easyfirst" });
  const ex = {}; for (const e of MT_EX) ex[e.key] = Math.max(0, Math.min(80, Math.round(Number(b.ex && b.ex[e.key] != null ? b.ex[e.key] : e.def) || 0)));
  const exams = (Array.isArray(b.pyq_exams) ? b.pyq_exams : MT_PYQ_EXAMS).filter(x => MT_PYQ_EXAMS.includes(x));
  const pyqMax = Math.max(0, Math.min(400, Math.round(Number(b.pyq_max) || 0)));
  const P = await apPlanner({ id: 0 }, { scopes: o.scopes, source: o.source, bank: "", pyq: "0", skip_used: true, usedIds: new Set(), genAvoid: new Map() });
  const names = [], types = [], items = [], notes = [];
  let exNo = 0;
  for (const e of MT_EX) {
    const n = ex[e.key]; if (!n) continue;
    exNo++;
    const tk = ["single", "multi", "numerical"], want = Object.fromEntries(tk.map((k, i) => [k, mtShare(n, tk.map(x => e.types[x]))[i]]));
    // the types the bank may not have are picked first; what they lack is made up with single-correct questions
    const got = { single: [], multi: [], numerical: [] };
    let carry = 0, moved = 0, missing = 0;
    for (const key of ["multi", "numerical", "single"]) {
      const c = want[key] + (key === "single" ? carry : 0); if (!c) continue;
      const def = MT_SECS[key], sec = { qtype: def.qtype, style: "", subject: "" };
      const lv = mtSplit(c, e.mix), levels = QLEVELS.flatMap(l => Array(lv[l]).fill(l));
      const nGen = o.source === "gen" ? c : o.source === "bank" ? 0 : Math.round(c * o.gen_share / 100);
      const genAt = new Set(apShuffle(levels.map((_, i) => i)).slice(0, nGen));
      for (let i = 0; i < levels.length; i++) {
        const first = o.scopes[i % o.scopes.length], slot = { level: levels[i], gen: genAt.has(i), scopes: [first, ...apShuffle(o.scopes.filter(x => x !== first))] };
        const twice = new Set([...P.genUse].filter(([, k]) => k >= 2).map(([id]) => "t" + id));
        let g = await P.pick(sec, slot, twice);
        if (!g && twice.size) g = await P.pick(sec, slot);
        if (!g) { if (key === "single") missing++; else carry++; continue; }
        if (g.level !== levels[i]) moved++;
        got[key].push(mtItem(g, 0));
      }
    }
    const lvNo = l => QLEVELS.indexOf(l);
    for (const key of tk) {
      if (!got[key].length) continue;
      const si = names.length;
      names.push(`Exercise ${exNo} (${e.name}): ${MT_SECS[key].name}`); types.push(key);
      got[key].sort((x, y) => lvNo(x.lv) - lvNo(y.lv)).forEach(it => items.push({ ...it, si }));
    }
    if (moved) notes.push(`Exercise ${exNo}: ${moved} question${moved === 1 ? "" : "s"} came from a nearby level, because the chapter ran short at this level.`);
    if (missing) notes.push(`Exercise ${exNo}: ${missing} question${missing === 1 ? "" : "s"} could not be found; the chapter has no more questions that aren't already in the booklet.`);
  }
  for (const exam of exams) {
    const w = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "lower(subject)=?", "chapter=?", "exam=?"], a = [subject.toLowerCase(), chapter, exam];
    if (topics.length) { w.push(`COALESCE(topic,'') IN (${topics.map(() => "?").join(",")})`); a.push(...topics); }
    let rows = await qa(`SELECT id, COALESCE(topic,'') AS topic, difficulty, year, paper, pqno, passage_id FROM questions WHERE ${w.join(" AND ")}`, ...a);
    if (!rows.length) continue;
    rows.sort((x, y) => (Number(y.year) || 0) - (Number(x.year) || 0) || String(x.paper || "").localeCompare(String(y.paper || "")) || (x.pqno || 0) - (y.pqno || 0) || x.id - y.id);
    if (pyqMax && rows.length > pyqMax) {   // the newest ones; a paragraph is not cut
      let k = pyqMax; while (k < rows.length && rows[k].passage_id && rows[k].passage_id === rows[k - 1].passage_id) k++;
      rows = rows.slice(0, k);
    }
    if (rows.length > 400) rows = rows.slice(0, 400);
    exNo++;
    const si = names.length; names.push(`Exercise ${exNo}: ${exam} past-year questions`); types.push("pyq");
    for (const r of rows) items.push({ k: "b", id: Number(r.id), si, lv: levelOf(r.difficulty), sc: { subject, chapter, topic: r.topic }, p: 1 });
  }
  if (!items.length) bad("This chapter has no questions for these choices yet. Choose more questions or another chapter.");
  const sname = titleWord(apSubj(subject)), now = Date.now();
  const title = str(b.title, 150) || `${chapter}: coaching material`;
  const code = `${mtAbbr(sname)}-CM-${String(await mtNextNo("module", sname, "")).padStart(2, "0")}`;
  const id = await insert(`INSERT INTO materials (kind, title, code, subject, for_date, plan_key, minutes, topics, opts, items, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    "module", title, code, sname, "", "", 0, topics.length ? `${chapter} (${topics.join(", ")})` : chapter,
    JSON.stringify({ ...o, subject, chapter, topics, ex, pyq_exams: exams, pyq_max: pyqMax, sec_names: names, sec_types: types }), JSON.stringify(items), user.id, now, now);
  return { id, title, code, count: items.length, notes };
}
// a DPP sent to its batches' students: who has answered it online (the admin's own campuses only)
async function mtOnline(user, m) {
  const scope = await campusScope(user);
  const rows = await qa(`SELECT u.name, u.username, u.roll, b.name AS batch, a.score, a.max, a.n_right, a.n_wrong, a.submitted_at FROM dpp_attempts a JOIN users u ON u.id=a.student_id
      LEFT JOIN batches b ON b.id=u.batch_id WHERE a.material_id=? AND a.submitted_at IS NOT NULL AND ${inList("u.campus_id", scope)} ORDER BY a.score DESC, u.roll`, m.id);
  return { from: m.for_date || "", done: rows.map(r => ({ name: r.name || r.username, roll: r.roll, batch: r.batch || "", score: r.score, max: r.max, right: r.n_right, wrong: r.n_wrong, at: r.submitted_at })) };
}
const mtRow = async id => (await q1("SELECT * FROM materials WHERE id=?", id)) || bad("This sheet was removed.");
const mtParse = m => { let o = {}, items = []; try { o = JSON.parse(m.opts || "{}"); } catch (e) { /* none */ } try { items = JSON.parse(m.items || "[]"); } catch (e) { /* none */ } return { o, items }; };
const mtSecNames = (m, o) => (m.kind === "pyq" || m.kind === "module" ? o.sec_names || [] : (o.secs || []).map(k => (MT_SECS[k] || {}).name || k));

app.get("/api/materials", auth, admin, wrap(async req => {
  const rows = await qa(`SELECT m.id, m.kind, m.title, m.code, m.subject, m.for_date, m.plan_key, m.minutes, m.topics, m.items, m.created_at, u.name AS by_name, u.username AS by_user
      FROM materials m LEFT JOIN users u ON u.id=m.created_by ORDER BY m.id DESC LIMIT 2000`);
  const plans = await planTargets(req.user), names = new Map(plans.map(p => [p.key, p.code]));
  return { rows: rows.map(r => { let n = 0; try { n = JSON.parse(r.items || "[]").length; } catch (e) { /* 0 */ } delete r.items;
      return { ...r, count: n, plan: r.plan_key ? names.get(r.plan_key) || "" : "", by: r.by_name || r.by_user || "" }; }),
    plans: plans.map(p => ({ key: p.key, code: p.code, name: p.name, level: p.level, has_plan: p.has_plan })), can_edit: req.user.role === "central" };
}));
// what can be chosen: every chapter and subtopic with its counts per level and type (bank, paragraph, generators, past-year)
app.get("/api/materials/pool", auth, central, wrap(async req => {
  const bw = ["COALESCE(hidden,0)=0", "tpl_id IS NULL", "chapter != ''"], ba = [];
  const bkw = bankWhere(req.query.bank); if (bkw) { bw.push(bkw.w); ba.push(...bkw.a); }
  if (req.query.pyq === "1") bw.push("(year IS NOT NULL OR COALESCE(exam,'') != '')");
  if (req.query.pyq === "0") bw.push("(year IS NULL AND COALESCE(exam,'') = '')");
  const bank = await qa(`SELECT subject, chapter, COALESCE(topic,'') AS topic, qtype, difficulty, COALESCE(qstyle,'') AS qstyle, COUNT(*) AS n FROM questions
     WHERE ${bw.join(" AND ")} GROUP BY subject, chapter, COALESCE(topic,''), qtype, difficulty, COALESCE(qstyle,'')`, ...ba);
  const gen = await qa(`SELECT subject, chapter, COALESCE(topic,'') AS topic, qtype, difficulty, COUNT(*) AS n FROM templates
     WHERE COALESCE(hidden,0)=0 AND chapter != '' GROUP BY subject, chapter, COALESCE(topic,''), qtype, difficulty`);
  bank.forEach(r => (r.difficulty = levelOf(r.difficulty)));
  gen.forEach(r => (r.difficulty = levelOf(r.difficulty)));
  const syl = await getSyllabus(), syllabus = {};
  for (const [s, list] of Object.entries(syl)) syllabus[s] = list.map(c => ({ chapter: c.chapter, topics: c.topics.slice() }));
  return { bank, gen, syllabus, mixes: MT_MIX };
}));
// past-year questions of one chapter: how many per exam, year and subtopic
app.get("/api/materials/pyq-info", auth, central, wrap(async req => {
  const subject = str(req.query.subject, 40), chapter = str(req.query.chapter, 120);
  const rows = await qa(`SELECT COALESCE(exam,'') AS exam, year, COALESCE(topic,'') AS topic, COUNT(*) AS n FROM questions WHERE COALESCE(hidden,0)=0 AND tpl_id IS NULL
      AND lower(subject)=? AND chapter=? AND (year IS NOT NULL OR COALESCE(exam,'') != '') GROUP BY COALESCE(exam,''), year, COALESCE(topic,'')`, subject.toLowerCase(), chapter);
  return { rows };
}));
// past-year counts of every chapter, for the booklet's chapter list
app.get("/api/materials/pyq-chapters", auth, central, wrap(async () =>
  qa(`SELECT subject, chapter, COUNT(*) AS n FROM questions WHERE COALESCE(hidden,0)=0 AND tpl_id IS NULL AND chapter != '' AND (year IS NOT NULL OR COALESCE(exam,'') != '')
      GROUP BY subject, chapter ORDER BY subject, chapter`)));
app.post("/api/materials", auth, central, wrap(async req => {
  const b = req.body || {};
  const r = b.kind === "pyq" ? await mtPyq(b, req.user) : b.kind === "module" ? await mtModule(b, req.user) : await mtMake(b, req.user);
  await audit(req, "Made printed material", `${r.title}: ${r.count} questions`);
  return r;
}));
// a week of DPPs at once (from a Year plan): each one is made and saved; one that cannot be made is reported, the rest still are
app.post("/api/materials/many", auth, central, wrap(async req => {
  const list = Array.isArray((req.body || {}).list) ? req.body.list.slice(0, 60) : [];
  if (!list.length) bad("Nothing to make.");
  const out = [];
  for (const b of list) {
    try { out.push({ ok: true, ...(await mtMake(b, req.user)) }); }
    catch (e) { if (!(e instanceof HttpError)) throw e; out.push({ ok: false, title: str(b.title, 150), error: e.message }); }
  }
  await audit(req, "Made printed material", `${out.filter(x => x.ok).length} DPPs at once`);
  return { made: out };
}));
app.get("/api/materials/:id", auth, admin, wrap(async req => {
  const m = await mtRow(req.params.id), { o, items } = mtParse(m);
  const qs = await mtQuestions(items);
  const plan = m.plan_key ? (await planTargets(req.user)).find(p => p.key === m.plan_key) : null;
  delete m.items;
  return { ...m, opts: o, plan: plan ? plan.code : "", sections: mtSecNames(m, o),
    items: items.map((it, i) => ({ i, k: it.k, id: it.id || null, tpl: it.tpl || null, title: it.title || "", si: it.si, lv: it.lv, sc: it.sc, p: it.p ? 1 : 0, q: qs[i] })),
    online: ["dpp", "revision"].includes(m.kind) && m.plan_key ? await mtOnline(req.user, m) : null,
    theory: m.kind === "module" && o.chapter ? !!(await q1("SELECT 1 AS x FROM chapter_theory WHERE subject=? AND chapter=?", String(o.subject || "").toLowerCase(), o.chapter)) : null,
    can_edit: req.user.role === "central" };
}));
app.put("/api/materials/:id", auth, central, wrap(async req => {
  const m = await mtRow(req.params.id), b = req.body || {};
  const title = str(b.title, 150) || m.title, date = b.for_date === "" ? "" : PLAN.isDate(b.for_date) ? b.for_date : m.for_date;
  const minutes = b.minutes == null ? m.minutes : Math.max(0, Math.min(600, Math.round(Number(b.minutes) || 0)));
  const topics = b.topics == null ? m.topics : str(b.topics, 2000);
  await run("UPDATE materials SET title=?, for_date=?, minutes=?, topics=?, updated_at=? WHERE id=?", title, date, minutes, topics, Date.now(), m.id);
  return { ok: true };
}));
app.delete("/api/materials/:id", auth, central, wrap(async req => {
  const m = await mtRow(req.params.id);
  await run("DELETE FROM materials WHERE id=?", m.id);
  await audit(req, "Removed printed material", m.title);
  return { ok: true };
}));
// another question in place of one: same chapter and level, same source when there is one; a paragraph is swapped whole
app.post("/api/materials/:id/swap", auth, central, wrap(async req => {
  const m = await mtRow(req.params.id), { o, items } = mtParse(m);
  if (m.kind === "pyq") bad("A past-year booklet holds every question of its choices, so there is nothing to swap.");
  const i = Math.round(Number((req.body || {}).index)), cur = items[i];
  if (!cur) bad("That question isn't in this sheet.");
  const secKey = m.kind === "module" ? (o.sec_types || [])[cur.si] : (o.secs || [])[cur.si];
  if (cur.p || secKey === "pyq") bad("A past-year question stays as it is, so there is nothing to swap.");
  const oc = mtClean(o), def = MT_SECS[secKey] || MT_SECS.single;
  const used = oc.skip_used ? await mtUsed(m.plan_key, m.id) : { usedIds: new Set(), genAvoid: new Map() };
  const inSheet = new Set(items.filter(x => x.k === "b").map(x => Number(x.id)));
  if (def.style === "paragraph") {
    // the whole paragraph group the question belongs to
    const pidOf = async id => Number(((await q1("SELECT passage_id FROM questions WHERE id=?", id)) || {}).passage_id) || 0;
    const pid = cur.k === "b" ? await pidOf(cur.id) : null;
    let a = i, z = i;
    if (pid) { while (a > 0 && items[a - 1].k === "b" && (await pidOf(items[a - 1].id)) === pid) a--; while (z + 1 < items.length && items[z + 1].k === "b" && (await pidOf(items[z + 1].id)) === pid) z++; }
    const got = await mtParagraphs({ ...oc, scopes: oc.scopes }, z - a + 1, new Set([...used.usedIds, ...inSheet]));
    if (!got.length) bad("No other paragraph fits this sheet's chapters.");
    const fresh = []; const firstP = got[0].pid; for (const g of got) if (g.pid === firstP) fresh.push({ k: "b", id: g.id, si: cur.si, lv: g.level, sc: g.scope });
    items.splice(a, z - a + 1, ...fresh);
  } else {
    const P = await apPlanner({ id: 0 }, { scopes: oc.scopes, source: oc.source, bank: oc.bank, pyq: oc.pyq, skip_used: true, usedIds: used.usedIds, genAvoid: used.genAvoid });
    inSheet.forEach(id => P.inPaper.add(id));
    for (const it of items) if (it.k === "g") { P.genUse.set(it.tpl, (P.genUse.get(it.tpl) || 0) + 1); await P.reserve(it.tpl, it.q.key, it.q.form); }
    const seen = new Set(); if (cur.k === "b") seen.add(Number(cur.id)); else seen.add("t" + cur.tpl);
    const sec = { qtype: def.qtype, style: "", subject: "" };
    const scope = oc.scopes.find(c => c.chapter === cur.sc.chapter && (c.topic || "") === (cur.sc.topic || "")) || cur.sc;
    const slot = { level: cur.lv, gen: cur.k === "g", scopes: [scope, ...apShuffle(oc.scopes.filter(c => c !== scope))] };
    let got = await P.pick(sec, slot, seen);
    if (!got && cur.k === "g") got = await P.fromGen(sec, scope, cur.lv);   // the same generator again, with new numbers
    if (got && !got.scope) got.scope = scope;
    if (got && !got.level) got.level = cur.lv;
    if (!got) bad("No other question of this chapter and level is left.");
    items[i] = mtItem(got, cur.si);
  }
  await run("UPDATE materials SET items=?, updated_at=? WHERE id=?", JSON.stringify(items), Date.now(), m.id);
  return { ok: true };
}));
// for printing: shaped like a test's paper, so the same print page serves both
async function mtPaper(m) {
  const { o, items } = mtParse(m), qs = await mtQuestions(items), names = mtSecNames(m, o);
  const secKeys = m.kind === "module" ? o.sec_types || [] : o.secs || [];
  const sections = names.map((name, si) => ({ name, qtype: m.kind === "pyq" || secKeys[si] === "pyq" ? "" : (MT_SECS[secKeys[si]] || {}).qtype || "single", count: items.filter(x => x.si === si).length, options: "ABCD", marks: null }))
    .filter(s => s.count);
  // number the questions section by section, as they print; a paragraph is printed once
  const order = []; names.forEach((_, si) => items.forEach((it, i) => it.si === si && order.push(i)));
  const questions = [], key = {};
  let qno = 0, lastP = null, firstOf = null;
  for (const i of order) {
    qno++;
    const q = qs[i];
    if (!q) { questions.push({ qno, missing: true, text: "This question was removed from the question bank.", options: [], qtype: "single", answer: "" }); continue; }
    const r = { ...q, qno, options: Array.isArray(q.options) ? q.options.slice() : [] };
    // the tag printed beside a question (when asked for): exam, year and paper of a past-year question, nothing else
    r.source = q.gen ? "" : [q.exam, q.year, m.kind === "pyq" || m.kind === "module" ? q.paper : ""].filter(Boolean).join(" · ");
    const pid = r.passage ? r.passage.id : null;
    const same = pid && pid === lastP ? firstOf : null;
    if (pid && !same) firstOf = qno;
    lastP = pid; mergePassage(r, same);
    key[qno] = String(r.answer == null ? "" : r.answer);
    questions.push(r);
  }
  // a coaching booklet's theory is read now, so theory uploaded after the booklet was made still prints
  const th = m.kind === "module" && o.chapter ? await q1("SELECT body FROM chapter_theory WHERE subject=? AND chapter=?", String(o.subject || "").toLowerCase(), o.chapter) : null;
  return { kind: m.kind, topics: m.topics, test: { id: m.id, code: m.code || MT_KIND_NAME[m.kind], name: m.title, test_date: m.for_date, duration: m.minutes, answer_key: key },
    sections, questions, ...(m.kind === "module" ? { chapter: { subject: o.subject || "", chapter: o.chapter || "" }, theory: th ? th.body : "" } : {}) };
}
app.get("/api/materials/:id/paper", auth, admin, wrap(async req => ({ ...(await mtPaper(await mtRow(req.params.id))), settings: await paperSettings() })));
// several sheets in one print (a week's DPPs)
app.get("/api/material-print", auth, admin, wrap(async req => {
  const ids = String(req.query.ids || "").split(",").map(Number).filter(n => n > 0).slice(0, 80);
  if (!ids.length) bad("Choose sheets to print.");
  const papers = [];
  for (const id of ids) { const m = await q1("SELECT * FROM materials WHERE id=?", id); if (m) papers.push(await mtPaper(m)); }
  return { papers, settings: await paperSettings() };
}));
// ---- a chapter's theory for coaching material, kept as typed text: "# " and "## " headings, "- " bullets, "| a | b |" table rows,
// **bold**, maths in LaTeX and pictures as [[picture:/qimg/...]] links; the page turns it into print layout when shown
const thKey = b => { const subject = str(b && b.subject, 40).toLowerCase(), chapter = str(b && b.chapter, 120); if (!subject || !chapter) bad("Choose a chapter."); return { subject, chapter }; };
app.get("/api/theory", auth, admin, wrap(async req => {
  if (!req.query.chapter) return { rows: await qa(`SELECT t.subject, t.chapter, LENGTH(t.body) AS size, t.updated_at, u.name AS by_name, u.username AS by_user
      FROM chapter_theory t LEFT JOIN users u ON u.id=t.updated_by ORDER BY t.subject, t.chapter`), can_edit: req.user.role === "central" };
  const k = thKey(req.query);
  return (await q1("SELECT subject, chapter, body, updated_at FROM chapter_theory WHERE subject=? AND chapter=?", k.subject, k.chapter)) || { ...k, body: "", updated_at: null };
}));
app.put("/api/theory", auth, central, wrap(async req => {
  const k = thKey(req.body);
  const body = String((req.body || {}).body || "").replace(/<(script|style|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "").trim();
  if (!body) bad("The theory is empty.");
  if (body.length > 400000) bad("This theory is too long for one chapter (more than about 400 KB of text). Shorten it or leave out repeated parts.");
  await tx(async () => {
    await run("DELETE FROM chapter_theory WHERE subject=? AND chapter=?", k.subject, k.chapter);
    await run("INSERT INTO chapter_theory (subject, chapter, body, updated_by, updated_at) VALUES (?,?,?,?,?)", k.subject, k.chapter, body, req.user.id, Date.now());
  });
  await audit(req, "Saved chapter theory", `${titleWord(k.subject)} · ${k.chapter}`);
  return { ok: true };
}));
app.delete("/api/theory", auth, central, wrap(async req => {
  const k = thKey(req.query);
  await run("DELETE FROM chapter_theory WHERE subject=? AND chapter=?", k.subject, k.chapter);
  await audit(req, "Removed chapter theory", `${titleWord(k.subject)} · ${k.chapter}`);
  return { ok: true };
}));
app.get("/api/tests/:id/discussion", auth, wrap(async req => {
  if (req.user.role === "student") forbid();
  const t = await visibleTest(req.user, req.params.id), scope = await campusScope(req.user), layout = layoutOf(t);
  const campus = Number(req.query.campus) || null, batch = Number(req.query.batch) || null;
  const { scored } = await scoredCached(t);
  const mine = scored.filter(x => inScope(scope, x.campus_id) && (!campus || x.campus_id === campus) && (!batch || x.batch_id === batch));
  const names = {}; for (const tbl of ["campuses", "batches"]) names[tbl] = new Map((await qa(`SELECT id, name FROM ${tbl}`)).map(r => [r.id, r.name]));
  const linked = new Map((await qa(`SELECT tq.qno, q.text, q.image, q.fmt, q.chapter, q.topic, q.difficulty FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=?`, t.id)).map(r => [r.qno, r]));
  const allRight = {};
  for (const x of scored) for (const d of x.detail) if (d.result === "correct" || d.result === "bonus") allRight[d.q] = (allRight[d.q] || 0) + 1;
  const questions = OMR.questionIndex(layout).map(({ qno, sec }) => {
    const skipped = [], wrong = [], partial = [], picks = {};
    let right = 0;
    for (const x of mine) {
      const d = x.detail.find(y => y.q === qno); if (!d) continue;
      const who = { roll: x.roll, name: x.name || "", batch: names.batches.get(x.batch_id) || "" };
      if (d.result === "blank") skipped.push(who);
      else if (d.result === "wrong") { wrong.push({ ...who, answer: d.marked || "" }); picks[d.marked || "?"] = (picks[d.marked || "?"] || 0) + 1; }
      else if (d.result === "partial") partial.push({ ...who, answer: d.marked || "" });
      else if (d.result === "correct" || d.result === "bonus") right++;
    }
    const q = linked.get(qno) || null, byRoll = (a, b) => String(a.roll).localeCompare(String(b.roll), undefined, { numeric: true });
    const common = Object.entries(picks).sort((a, b) => b[1] - a[1])[0];
    return { qno, subject: sec.subject, section: sec.name, qtype: sec.qtype, opts: sec.options || "", key: (JSON.parse(t.answer_key || "{}"))[qno] || "",
      question: q ? { text: q.text, image: q.image, fmt: q.fmt, chapter: q.chapter, topic: q.topic, level: q.difficulty } : null,
      n: mine.length, right, skipped: skipped.sort(byRoll), wrong: wrong.sort(byRoll), partial: partial.sort(byRoll),
      common_wrong: common ? { answer: common[0], count: common[1] } : null,
      all_right_pct: scored.length ? Math.round(((allRight[qno] || 0) / scored.length) * 100) : 0 };
  });
  return { test: { id: t.id, code: t.code, name: t.name, test_date: t.test_date, sheet_title: layout.title }, appeared: mine.length, total_appeared: scored.length,
    campus: campus ? names.campuses.get(campus) || "" : "", batch: batch ? names.batches.get(batch) || "" : "",
    roster: mine.map(x => ({ roll: x.roll, name: x.name || "" })).sort((a, b) => String(a.roll).localeCompare(String(b.roll), undefined, { numeric: true })),
    subjects: [...new Set(layout.sections.map(x => x.subject))], options1234: layout.sections.some(x => x.options === "1234"), questions };
}));

// ------------------------------------------------------------------ chapter strength and practice (students)
// every question the student met in a published test that is linked to the bank, with its chapter
async function myQuestions(studentId) {
  const tests = await qa(`SELECT t.*, r.answers AS my_answers FROM tests t JOIN results r ON r.test_id=t.id WHERE r.student_id=? AND t.published=1 ORDER BY t.test_date, t.id`, studentId);
  const out = [];
  for (const t of tests) {
    const me = markOne(t, t.my_answers);
    const linked = new Map((await qa(`SELECT tq.qno, q.id, q.subject, q.chapter, q.topic FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=?`, t.id)).map(r => [r.qno, r]));
    const fullOf = Object.fromEntries(OMR.questionIndex(layoutOf(t)).map(x => [x.qno, x.sec.marks.correct]));
    for (const d of me.detail) {
      const q = linked.get(d.q);
      if (!q || !q.chapter || ["dropped", "nokey", "badkey", "extra"].includes(d.result)) continue;
      out.push({ qid: q.id, subject: q.subject, chapter: q.chapter, topic: q.topic || "", result: d.result, marks: d.marks || 0, full: fullOf[d.q] || 0, test_id: t.id, date: t.test_date });
    }
  }
  return { tests: tests.length, items: out };
}
// chapter by chapter: how often right, wrong or skipped, and marks lost; weakest first
app.get("/api/my/chapters", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const { tests, items } = await myQuestions(req.user.id);
  const m = new Map();
  for (const x of items) {
    const k = `${x.subject}|${x.chapter}`;
    if (!m.has(k)) m.set(k, { subject: x.subject, chapter: x.chapter, n: 0, right: 0, wrong: 0, blank: 0, partial: 0, marks: 0, full: 0, last: "" });
    const c = m.get(k); c.n++; c.marks += x.marks; c.full += x.full; if (x.date > c.last) c.last = x.date;
    if (x.result === "correct" || x.result === "bonus") c.right++; else if (x.result === "wrong") c.wrong++; else if (x.result === "partial") c.partial++; else c.blank++;
  }
  const rows = [...m.values()].map(c => ({ ...c, accuracy: c.n ? Math.round((c.right / c.n) * 100) : 0, lost: Math.max(0, c.full - c.marks) }));
  // weak = at least 2 questions seen and below 60% right; most marks lost first
  const weak = rows.filter(r => r.n >= 2 && r.accuracy < 60).sort((a, b) => b.lost - a.lost || a.accuracy - b.accuracy);
  return { tests, chapters: rows.sort((a, b) => a.accuracy - b.accuracy || b.n - a.n), weak: weak.slice(0, 5) };
}));
// chapters a student can practise: everything in the bank that has answers to mark against
// "AND topic IN (...)" when a chapter names subtopics
const topicIn = c => (c.topics && c.topics.length ? `AND COALESCE(topic,'') IN (${c.topics.map(() => "?").join(",")})` : "");
const practiceTitle = chosen => {
  const one = c => (c.topics && c.topics.length === 1 ? c.topics[0] : c.topics && c.topics.length ? `${c.chapter} (${c.topics.length} subtopics)` : c.chapter);
  return chosen.length === 1 ? one(chosen[0]) : `${one(chosen[0])} + ${chosen.length - 1} more`;
};
app.get("/api/my/practice/chapters", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  // bank questions and generators (a generator makes new numbers each time)
  const rows = await qa(`SELECT subject, chapter, COALESCE(topic,'') AS topic FROM questions WHERE COALESCE(hidden,0)=0 AND tpl_id IS NULL AND chapter != '' AND answer != '' AND qtype IN ('single','integer','decimal')
             GROUP BY subject, chapter, COALESCE(topic,'') UNION SELECT subject, chapter, COALESCE(topic,'') AS topic FROM templates WHERE COALESCE(hidden,0)=0 AND chapter != '' GROUP BY subject, chapter, COALESCE(topic,'')`);
  const by = new Map(), syl = await getSyllabus();
  for (const r of rows) {
    const k = `${String(r.subject).toLowerCase()}\u0001${r.chapter}`;
    if (!by.has(k)) by.set(k, { subject: r.subject, chapter: r.chapter, topics: new Set() });
    if (r.topic) by.get(k).topics.add(r.topic);
  }
  // subtopics that have questions, in the order of the chapter list (others after)
  const out = [...by.values()].map(c => {
    const list = syl[c.subject] || syl[Object.keys(syl).find(x => x.toLowerCase() === String(c.subject).toLowerCase())] || [];
    const ch = SYL.findChapter(list, c.chapter), order = ch ? ch.topics : [];
    const rank = t => { const i = order.indexOf(t); return i < 0 ? 999 : i; };
    return { subject: c.subject, chapter: c.chapter, topics: [...c.topics].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)) };
  });
  return out.sort((x, y) => x.subject.localeCompare(y.subject) || x.chapter.localeCompare(y.chapter));
}));
const practiceMark = (q, a) => {
  const v = String(a == null ? "" : a).trim().toUpperCase();
  if (!v) return "blank";
  if (q.qtype === "single") return v === String(q.answer).trim().toUpperCase()[0] ? "correct" : "wrong";
  const x = Number(v), y = Number(String(q.answer).trim());
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= (q.qtype === "decimal" ? 0.01 : 1e-9) ? "correct" : "wrong";
};
app.post("/api/my/practice", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const b = req.body || {}, count = [10, 15, 20, 25].includes(Number(b.count)) ? Number(b.count) : 10;
  // each chapter may name some of its subtopics; none named means the whole chapter
  const chosen = (Array.isArray(b.chapters) ? b.chapters : []).slice(0, 12).map(c => {
    const topics = [...new Set((Array.isArray(c.topics) ? c.topics : []).slice(0, 40).map(t => str(t, 160)).filter(Boolean))];
    return Object.assign({ subject: str(c.subject, 40), chapter: str(c.chapter, 120) }, topics.length ? { topics } : {});
  }).filter(c => c.subject && c.chapter);
  if (!chosen.length) bad("Choose at least one chapter.");
  if (b.mode === "adaptive") return { id: await adCreate(req.user.id, chosen, count) };
  const level = QLEVELS.includes(b.level) ? b.level : "";
  // questions the student already got right in tests are skipped; wrong ones can come back if asked
  const { items } = await myQuestions(req.user.id);
  const rightIds = new Set(items.filter(x => x.result === "correct" || x.result === "bonus").map(x => x.qid));
  const wrongIds = new Set(items.filter(x => !(x.result === "correct" || x.result === "bonus")).map(x => x.qid));
  const recent = new Set((await qa("SELECT qids FROM practice WHERE student_id=? ORDER BY id DESC LIMIT 5", req.user.id)).flatMap(r => JSON.parse(r.qids)));
  const per = Math.ceil(count / chosen.length), pick = [];
  for (const c of chosen) {
    // questions of tests not yet published stay out, so an upcoming paper (and its answers) can't be seen through practice
    const pool = await qa(`SELECT id FROM questions WHERE COALESCE(hidden,0)=0 AND tpl_id IS NULL AND answer != '' AND qtype IN ('single','integer','decimal') AND subject=? AND chapter=? ${level ? "AND difficulty=?" : ""} ${topicIn(c)}
      AND NOT EXISTS (SELECT 1 FROM test_questions tq JOIN tests x ON x.id=tq.test_id WHERE tq.question_id=questions.id AND ${heldX()})`,
      ...[c.subject, c.chapter, ...(level ? [level] : []), ...(c.topics || [])]);
    const ids = pool.map(r => r.id).filter(id => !rightIds.has(id));
    const again = b.retry ? ids.filter(id => wrongIds.has(id)).sort(() => Math.random() - 0.5).slice(0, Math.ceil(per * 0.3)) : [];
    const fresh = ids.filter(id => !wrongIds.has(id) && !recent.has(id)).sort(() => Math.random() - 0.5);
    const stale = ids.filter(id => !wrongIds.has(id) && recent.has(id)).sort(() => Math.random() - 0.5);
    // generators of this chapter give new numbers: about a third of the questions, more when the bank has few
    const gens = (await qa(`SELECT * FROM templates WHERE COALESCE(hidden,0)=0 AND lower(subject)=? AND chapter=? ${level ? "AND difficulty=?" : ""} ${topicIn(c)}`, c.subject.toLowerCase(), c.chapter, ...(level ? [level] : []), ...(c.topics || [])))
      .sort(() => Math.random() - 0.5);
    const fromBank = [...again, ...fresh, ...stale];
    const nGen = Math.min(gens.length, Math.max(per - fromBank.length, gens.length ? Math.round(per / 3) : 0));
    const genIds = [];
    for (const g of gens) {
      if (genIds.length >= nGen) break;
      const T = tplOut(g); let v; try { v = TPL.make(T.spec); } catch (e) { continue; }
      genIds.push(await genCopy(Object.assign(T, { difficulty: levelOf(T.difficulty) }), v, null, true));
    }
    pick.push(...genIds, ...fromBank.slice(0, Math.max(0, per - genIds.length)));
  }
  const qids = [...new Set(pick)].sort(() => Math.random() - 0.5).slice(0, count);
  if (!qids.length) bad("No questions are available for these chapters yet.");
  const title = practiceTitle(chosen);
  return { id: await insert("INSERT INTO practice (student_id, created_at, title, qids) VALUES (?,?,?,?)", req.user.id, Date.now(), title.slice(0, 160), JSON.stringify(qids)) };
}));
app.get("/api/my/practice", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  return (await qa("SELECT id, created_at, title, qids, submitted_at, n_right, n_wrong, score, max, COALESCE(kind,'') AS kind, adapt FROM practice WHERE student_id=? ORDER BY id DESC LIMIT 50", req.user.id))
    .map(({ qids, adapt, ...r }) => { const st = r.kind === "adaptive" ? adState({ adapt }) : null;
      return { ...r, count: JSON.parse(qids).length, ...(st ? { target: st.target, answered: (st.log || []).length } : {}) }; });
}));
async function myPractice(req) {
  if (req.user.role !== "student") forbid();
  const p = await q1("SELECT * FROM practice WHERE id=? AND student_id=?", Number(req.params.id), req.user.id);
  if (!p) throw new HttpError(404, "Practice not found.");
  if (p.kind === "adaptive" && req.method !== "GET") bad("This practice gives one question at a time. Open it again to carry on.");
  const ids = JSON.parse(p.qids), rows = await qa(`SELECT id, subject, chapter, topic, qtype, difficulty, text, image, options, answer, solution, fmt FROM questions WHERE ${inList("id", ids)}`);
  const byId = new Map(rows.map(r => [r.id, r]));
  return { p, qs: ids.map(id => byId.get(id)).filter(Boolean) };
}
app.get("/api/my/practice/:id", auth, wrap(async req => {
  if (req.user.role === "student") { const k = await q1("SELECT kind, adapt FROM practice WHERE id=? AND student_id=?", Number(req.params.id), req.user.id);
    if (k && k.kind === "adaptive") { const { p, st } = await adLoad(req); return adView(p, st); } }
  const { p, qs } = await myPractice(req), done = !!p.submitted_at, answers = JSON.parse(p.answers || "{}");
  return { id: p.id, kind: p.kind || "", title: p.title, created_at: p.created_at, submitted_at: p.submitted_at, score: p.score, max: p.max, n_right: p.n_right, n_wrong: p.n_wrong, answers,
    questions: qs.map(q => ({ id: q.id, subject: q.subject, chapter: q.chapter, topic: q.topic, qtype: q.qtype, level: q.difficulty, text: q.text, image: q.image, options: JSON.parse(q.options || "[]"), fmt: q.fmt,
      ...(done ? { answer: q.answer, solution: q.solution, result: practiceMark(q, answers[q.id]) } : {}) })) };
}));
const cleanPracticeAnswers = (raw, qs) => Object.fromEntries(qs.map(q => [q.id, str((raw || {})[q.id], 12).toUpperCase()]).filter(([, v]) => v));
app.put("/api/my/practice/:id", auth, wrap(async req => {
  const { p, qs } = await myPractice(req);
  if (p.submitted_at) bad("This practice is already submitted.");
  await run("UPDATE practice SET answers=? WHERE id=?", JSON.stringify(cleanPracticeAnswers(req.body.answers, qs)), p.id);
  return { ok: true };
}));
app.post("/api/my/practice/:id/submit", auth, wrap(async req => {
  const { p, qs } = await myPractice(req);
  if (p.submitted_at) return { ok: true };
  const answers = cleanPracticeAnswers(req.body.answers, qs);
  let right = 0, wrong = 0, score = 0;
  for (const q of qs) { const r = practiceMark(q, answers[q.id]); if (r === "correct") { right++; score += 4; } else if (r === "wrong") { wrong++; score += q.qtype === "single" ? -1 : 0; } }
  await run("UPDATE practice SET answers=?, submitted_at=?, n_right=?, n_wrong=?, score=?, max=? WHERE id=?", JSON.stringify(answers), Date.now(), right, wrong, score, qs.length * 4, p.id);
  return { ok: true };
}));

// ---- PYQ tests a student writes on their own, on the online-test screen: a whole past paper (one slot, as it was set),
// or a paper made from many past papers (chosen subjects / chapters and years). Marked like the real exam; nothing is shared.
const PYQ_EXAMS = ["JEE Main", "JEE Advanced"];
const SUBJ_ORDER = ["PHYSICS", "CHEMISTRY", "MATHEMATICS"];
const subjUp = x => (/^math/i.test(x) ? "MATHEMATICS" : String(x || "").toUpperCase());
// a question that is in a paper not yet published stays out, so an upcoming test (and its answers) can't be seen this way
const NOT_UPCOMING_SQL = () => `NOT EXISTS (SELECT 1 FROM test_questions tq JOIN tests x ON x.id=tq.test_id WHERE tq.question_id=questions.id AND ${heldX()})`;
const selfLayout = st => (st.sheet ? OMR.getLayout(st.sheet) : JSON.parse(st.layout || "{}"));
const layoutMax = layout => layout.sections.reduce((n, s) => n + (s.attempt || s.count) * s.marks.correct, 0);
// marks of a paper made from many papers: the exam's own marking for each kind of question
const SELF_MARKS = {
  "JEE Main": { single: { correct: 4, wrong: -1 }, multi: { correct: 4, wrong: -2, partial: true }, integer: { correct: 4, wrong: -1 }, decimal: { correct: 4, wrong: -1 } },
  "JEE Advanced": { single: { correct: 3, wrong: -1 }, multi: { correct: 4, wrong: -2, partial: true }, integer: { correct: 4, wrong: 0 }, decimal: { correct: 4, wrong: 0 } },
};
const QT_NAME = { single: "single correct", multi: "one or more correct", integer: "numerical", decimal: "numerical" };
async function mySelfTest(req) {
  if (req.user.role !== "student") forbid();
  const st = await q1("SELECT * FROM self_tests WHERE id=? AND student_id=?", Number(req.params.id), req.user.id);
  if (!st) throw new HttpError(404, "This PYQ test was not found.");
  return st;
}
async function selfQuestions(st, full) {
  const qmap = JSON.parse(st.qmap || "{}"), ids = Object.values(qmap).map(Number);
  const rows = ids.length ? await withPassages(await qa(`SELECT id, subject, chapter, topic, qtype, text, image, options, fmt, passage_id, answer, solution, exam, year, paper, pqno FROM questions WHERE ${inList("id", ids)}`)) : [];
  const byId = new Map(rows.map(r => [Number(r.id), r]));
  return { qmap, byId };
}
async function finishSelf(st, state) {
  if (st.submitted_at) return;
  const clean = cleanState(state || JSON.parse(st.state || "{}")), layout = selfLayout(st);
  const { qmap, byId } = await selfQuestions(st);
  const key = Object.fromEntries(Object.entries(qmap).map(([qno, id]) => [qno, (byId.get(Number(id)) || {}).answer || ""]));
  const sc = OMR.scoreAll([{ roll: "", test: "self", paper: "", status: "", layout: "self", answers: answersFromState(clean, layout) }], { "*": key }, () => layout)[0];
  await run("UPDATE self_tests SET state=?, submitted_at=?, score=?, max=?, result=? WHERE id=? AND submitted_at IS NULL", JSON.stringify(clean), Date.now(), sc.total, layoutMax(layout),
    JSON.stringify({ subjects: sc.subjects, correct: sc.correct, partial: sc.partial, wrong: sc.wrong, blank: sc.blank }), st.id);
}
// tests whose time ran out while the student was away are marked with what was saved
async function finishLateSelf(studentId) {
  for (const st of await qa("SELECT * FROM self_tests WHERE student_id=? AND submitted_at IS NULL AND ends_at IS NOT NULL AND ends_at < ?", studentId, Date.now() - 60000)) await finishSelf(st);
}
const selfRow = st => ({ id: st.id, kind: st.kind, title: st.title, exam: st.exam, paper_key: st.paper_key, created_at: st.created_at, duration: st.duration,
  questions: Object.keys(JSON.parse(st.qmap || "{}")).length, status: st.submitted_at ? "submitted" : st.started_at ? "in_progress" : "new",
  started_at: st.started_at, ends_at: st.ends_at, submitted_at: st.submitted_at, score: st.score, max: st.max });
app.get("/api/my/pyq", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  await finishLateSelf(req.user.id);
  const exam = PYQ_EXAMS.includes(req.query.exam) ? req.query.exam : "JEE Main";
  // whole papers: every question in the bank, with an answer, and none of them in an upcoming test
  const rows = await qa(`SELECT exam, year, paper, COUNT(*) AS n, SUM(CASE WHEN answer != '' THEN 1 ELSE 0 END) AS answered, SUM(CASE WHEN ${NOT_UPCOMING_SQL()} THEN 0 ELSE 1 END) AS upcoming
    FROM questions WHERE exam=? AND COALESCE(paper,'') != '' AND COALESCE(hidden,0)=0 AND tpl_id IS NULL GROUP BY exam, year, paper`, exam);
  const mine = (await qa("SELECT * FROM self_tests WHERE student_id=? ORDER BY id DESC LIMIT 100", req.user.id)).map(selfRow);
  const papers = rows.map(r => {
    const n = Number(r.n), sheet = paperSheet(r.exam, Number(r.year), r.paper, n), L = sheet ? OMR.getLayout(sheet) : null;
    const ready = !!L && n === OMR.totalQ(L) && Number(r.answered) === n && !Number(r.upcoming);
    const key = `${r.exam}|${r.year}|${r.paper}`, tries = mine.filter(m => m.paper_key === key);
    return { key, exam: r.exam, year: Number(r.year), paper: r.paper, n, ready, why: ready ? "" : !L ? "not set up for online writing yet" : Number(r.upcoming) ? "in an upcoming test" : "being added to the bank",
      tries: tries.length, best: tries.filter(m => m.status === "submitted").reduce((b, m) => (b == null || m.score > b.score ? m : b), null), open: (tries.find(m => m.status !== "submitted") || {}).id || null };
  }).sort((a, b) => b.year - a.year || paperSortKey(a.paper) - paperSortKey(b.paper) || a.paper.localeCompare(b.paper));
  // chapters for a paper made from many papers
  const chapters = (await qa(`SELECT subject, chapter, COUNT(*) AS n, MIN(year) AS y0, MAX(year) AS y1 FROM questions WHERE exam=? AND COALESCE(paper,'') != '' AND COALESCE(hidden,0)=0 AND tpl_id IS NULL
      AND answer != '' AND qtype IN ('single','multi','integer','decimal') AND chapter != '' AND ${NOT_UPCOMING_SQL()} GROUP BY subject, chapter`, exam))
    .map(r => ({ subject: subjUp(r.subject), chapter: r.chapter, n: Number(r.n), y0: Number(r.y0), y1: Number(r.y1) }))
    .sort((a, b) => SUBJ_ORDER.indexOf(a.subject) - SUBJ_ORDER.indexOf(b.subject) || a.chapter.localeCompare(b.chapter));
  return { exam, papers, chapters, mine };
}));
app.post("/api/my/pyq", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const b = req.body || {}, now = Date.now();
  const open = await q1("SELECT COUNT(*) AS n FROM self_tests WHERE student_id=? AND submitted_at IS NULL", req.user.id);
  if (Number(open.n) >= 10) bad("Finish or submit your unfinished PYQ tests first (10 are open).");
  if (b.kind === "paper") {
    const pp = pastPaperKey(b.paper) || bad("Choose a paper.");
    if (!PYQ_EXAMS.includes(pp.exam)) bad("Choose a JEE Main or JEE Advanced paper.");
    const n = Number((await q1("SELECT COUNT(*) AS n FROM questions WHERE exam=? AND year=? AND paper=? AND COALESCE(hidden,0)=0 AND tpl_id IS NULL", pp.exam, pp.year, pp.paper)).n);
    const sheet = paperSheet(pp.exam, pp.year, pp.paper, n), L = sheet ? OMR.getLayout(sheet) : null;
    if (!L) bad("This paper can't be written online yet.");
    const { links } = await paperLinks(pp, L);
    if (Object.keys(links).length !== OMR.totalQ(L)) bad("This paper is not complete in the bank yet.");
    const ids = Object.values(links);
    const chk = await q1(`SELECT SUM(CASE WHEN answer = '' THEN 1 ELSE 0 END) AS noans, SUM(CASE WHEN ${NOT_UPCOMING_SQL()} THEN 0 ELSE 1 END) AS upcoming FROM questions WHERE ${inList("id", ids)}`);
    if (Number(chk.noans)) bad("Some answers of this paper are not in the bank yet, so it can't be marked.");
    if (Number(chk.upcoming)) bad("This paper is part of an upcoming test, so it can't be written yet.");
    const id = await insert(`INSERT INTO self_tests (student_id, kind, title, exam, paper_key, sheet, qmap, duration, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      req.user.id, "paper", `${pp.exam} ${pp.year} · ${pp.paper}`, pp.exam, `${pp.exam}|${pp.year}|${pp.paper}`, sheet, JSON.stringify(links), 180, now);
    return { id };
  }
  // a paper made from many past papers
  const exam = PYQ_EXAMS.includes(b.exam) ? b.exam : bad("Choose JEE Main or JEE Advanced.");
  const count = [15, 20, 25, 30, 45, 60, 75, 90].includes(Number(b.count)) ? Number(b.count) : 30;
  const y0 = Math.max(2000, Number(b.from) || 2000), y1 = Math.min(2100, Number(b.to) || 2100);
  const chosen = (Array.isArray(b.chapters) ? b.chapters : []).slice(0, 40).map(c => ({ subject: subjUp(str(c.subject, 40)), chapter: str(c.chapter, 120) })).filter(c => c.subject);
  if (!chosen.length) bad("Choose at least one subject or chapter.");
  const types = (Array.isArray(b.types) ? b.types : []).filter(t => ["single", "multi", "integer", "decimal"].includes(t));
  const concept = str(b.concept, 120);   // one question type from Most repeated PYQs
  const all = await qa(`SELECT id, subject, chapter, qtype, year, paper, pqno, passage_id, COALESCE(concept,'') AS concept FROM questions WHERE exam=? AND COALESCE(paper,'') != '' AND COALESCE(hidden,0)=0 AND tpl_id IS NULL
      AND answer != '' AND qtype IN ('single','multi','integer','decimal') AND year BETWEEN ? AND ? AND ${NOT_UPCOMING_SQL()}`, exam, y0, y1);
  const pool = all.filter(q => (!types.length || types.includes(q.qtype) || (types.includes("integer") && q.qtype === "decimal")) && (!concept || q.concept === concept)
    && chosen.some(c => c.subject === subjUp(q.subject) && (!c.chapter || c.chapter === q.chapter)));
  if (!pool.length) bad("No past-paper questions match these choices. Choose more chapters or years.");
  // questions from the student's earlier PYQ tests come last
  const had = new Set((await qa("SELECT qmap FROM self_tests WHERE student_id=? ORDER BY id DESC LIMIT 30", req.user.id)).flatMap(r => Object.values(JSON.parse(r.qmap || "{}")).map(Number)));
  const shuffle = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(x => x[1]);
  const per = Math.ceil(count / chosen.length), picked = new Set();
  const sibs = q => (q.passage_id ? pool.filter(x => x.passage_id === q.passage_id) : [q]);
  const take = list => { for (const q of list) { if (picked.size >= count) break; if (picked.has(q.id)) continue; const g = sibs(q); if (picked.size + g.length > count + 3) continue; g.forEach(x => picked.add(x.id)); } };
  for (const c of chosen) {
    const mineC = pool.filter(q => c.subject === subjUp(q.subject) && (!c.chapter || c.chapter === q.chapter));
    const before = picked.size, want = Math.min(count, before + per);
    for (const q of [...shuffle(mineC.filter(q => !had.has(q.id))), ...shuffle(mineC.filter(q => had.has(q.id)))]) { if (picked.size >= want) break; if (!picked.has(q.id)) { const g = sibs(q); if (picked.size + g.length <= count + 3) g.forEach(x => picked.add(x.id)); } }
  }
  take([...shuffle(pool.filter(q => !had.has(q.id))), ...shuffle(pool.filter(q => had.has(q.id)))]);   // fill up if a chapter had too few
  // the paper: subject by subject (Physics, Chemistry, Maths), each in the exam's order of question kinds; a paragraph's questions stay together
  const TYPE_ORDER = ["single", "multi", "integer", "decimal"];
  const qs = pool.filter(q => picked.has(q.id)).sort((p, q) => SUBJ_ORDER.indexOf(subjUp(p.subject)) - SUBJ_ORDER.indexOf(subjUp(q.subject))
    || TYPE_ORDER.indexOf(p.qtype === "decimal" ? "integer" : p.qtype) - TYPE_ORDER.indexOf(q.qtype === "decimal" ? "integer" : q.qtype)
    || (q.year - p.year) || String(p.paper).localeCompare(String(q.paper)) || (p.pqno - q.pqno));
  const sections = [], qmap = {};
  qs.forEach((q, i) => {
    const subj = subjUp(q.subject), qt = q.qtype === "decimal" ? "decimal" : q.qtype, last = sections[sections.length - 1];
    if (!last || last.subject !== subj || last.qtype !== qt) sections.push(OMR.section(`${subj[0] + subj.slice(1).toLowerCase()} - ${QT_NAME[qt]}`, subj, qt, 0, Object.assign({}, SELF_MARKS[exam][qt])));
    sections[sections.length - 1].count++; qmap[i + 1] = q.id;
  });
  const perQ = exam === "JEE Main" ? 2.4 : 180 / 54, duration = Math.max(10, Math.round((qs.length * perQ) / 5) * 5);
  const names = [...new Set(chosen.map(c => c.chapter || `${c.subject[0] + c.subject.slice(1).toLowerCase()} (all chapters)`))];
  // a full mock (every subject, whole syllabus) is named as one
  const title = b.mock ? `${exam} mock test` : concept ? `${exam} PYQs · ${concept}` : `${exam} PYQs · ${names.length === 1 ? names[0] : `${names[0]} + ${names.length - 1} more`}`;
  const id = await insert(`INSERT INTO self_tests (student_id, kind, title, exam, layout, qmap, duration, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    req.user.id, "custom", title.slice(0, 160), exam, JSON.stringify({ id: "SELF", title: title.slice(0, 160), sections }), JSON.stringify(qmap), duration, now);
  return { id, questions: qs.length, duration };
}));
// what the instructions page shows
app.get("/api/my/pyq/:id", auth, wrap(async req => {
  let st = await mySelfTest(req);
  if (!st.submitted_at && st.ends_at && st.ends_at < Date.now() - 60000) { await finishSelf(st); st = await mySelfTest(req); }
  const r = selfRow(st);
  if (!st.submitted_at) return r;
  // the result, question by question
  const layout = selfLayout(st), state = JSON.parse(st.state || "{}"), { qmap, byId } = await selfQuestions(st);
  const key = Object.fromEntries(Object.entries(qmap).map(([qno, id]) => [qno, (byId.get(Number(id)) || {}).answer || ""]));
  const sc = OMR.scoreAll([{ roll: "", test: "self", paper: "", status: "", layout: "self", answers: answersFromState(state, layout) }], { "*": key }, () => layout)[0];
  const secOf = Object.fromEntries(OMR.questionIndex(layout).map(x => [x.qno, x.sec]));
  const subjectMax = {}; for (const s of layout.sections) subjectMax[s.subject] = (subjectMax[s.subject] || 0) + (s.attempt || s.count) * s.marks.correct;
  return Object.assign(r, { result: JSON.parse(st.result || "{}"), subject_max: subjectMax, sections: layout.sections.map(s => ({ name: s.name, subject: s.subject, qtype: s.qtype, count: s.count, marks: s.marks, attempt: s.attempt || null })),
    detail: sc.detail.map(d => { const q = byId.get(Number(qmap[d.q])) || {}, sec = secOf[d.q] || {};
      const m = mergePassage({ text: q.text, image: q.image, options: JSON.parse(q.options || "[]"), fmt: q.fmt, passage: q.passage, solution: q.solution });
      return { qno: d.q, subject: d.subject, chapter: q.chapter || "", topic: q.topic || "", qtype: q.qtype, marked: d.marked, key: d.key, result: d.result, marks: d.marks, full: sec.marks ? sec.marks.correct : 0,
        text: m.text, image: m.image, options: m.options, fmt: m.fmt, solution: m.solution || "", ref: q.paper ? `${q.exam} ${q.year} · ${q.paper} · Q${q.pqno}` : "",
        time: Math.round(((state.time || {})[d.q]) || 0) }; }) });
}));
app.post("/api/my/pyq/:id/start", auth, wrap(async req => {
  let st = await mySelfTest(req);
  if (st.submitted_at) bad("You have already submitted this test.");
  const now = Date.now();
  if (st.ends_at && st.ends_at < now) { await finishSelf(st); bad("The time for this test is over. Your saved answers were submitted."); }
  if (!st.started_at) { await run("UPDATE self_tests SET started_at=?, ends_at=? WHERE id=? AND started_at IS NULL", now, now + st.duration * 60000, st.id); st = await mySelfTest(req); }
  const layout = selfLayout(st), { qmap, byId } = await selfQuestions(st);
  const questions = OMR.questionIndex(layout).map(({ qno, si }) => { const q = byId.get(Number(qmap[qno]));
    return q ? { qno, si, ...mergePassage({ text: q.text, image: q.image, options: JSON.parse(q.options || "[]"), fmt: q.fmt, passage: q.passage }) } : { qno, si, missing: true }; });
  if (questions.some(q => q.missing)) bad("A question of this test is no longer in the bank. Make a new test.");
  return { test: { id: st.id, code: "PYQ", name: st.title, sheet_title: layout.title }, now, ends_at: st.ends_at, state: JSON.parse(st.state || "{}"),
    sections: layout.sections.map(s => ({ name: s.name, subject: s.subject, qtype: s.qtype, count: s.count, options: s.options, marks: s.marks })), questions,
    max_exits: 0, exits: 0, candidate: { name: req.user.name || req.user.username, roll: req.user.roll } };
}));
app.put("/api/my/pyq/:id/save", auth, wrap(async req => {
  const st = await mySelfTest(req);
  if (st.submitted_at) return { submitted: true };
  if (st.ends_at && Date.now() > st.ends_at + 60000) { await finishSelf(st, (req.body || {}).state); return { submitted: true, reason: "time" }; }
  await run("UPDATE self_tests SET state=? WHERE id=? AND submitted_at IS NULL", JSON.stringify(cleanState((req.body || {}).state)), st.id);
  return { ok: true };
}));
app.post("/api/my/pyq/:id/submit", auth, wrap(async req => {
  const st = await mySelfTest(req);
  if (!st.submitted_at) await finishSelf(st, (req.body || {}).state);
  return { ok: true };
}));
// leaving the window is not counted in a student's own PYQ test
app.post("/api/my/pyq/:id/exit", auth, wrap(async () => ({ ok: true })));
app.delete("/api/my/pyq/:id", auth, wrap(async req => {
  const st = await mySelfTest(req);
  if (st.started_at && !st.submitted_at) bad("This test has started. Submit it instead.");
  await run("DELETE FROM self_tests WHERE id=?", st.id);
  return { ok: true };
}));

// ---- adaptive practice: one question at a time; every subtopic keeps its own level (L1 to L5), which moves with the student's answers.
// Two right in a row on a subtopic (each within 3 minutes) moves it up a level; a wrong answer or a skip moves it down.
// A missed generator question comes back two questions later with new numbers; a missed bank question brings a generator question on the same subtopic.
// A few subtopics are worked at a time, weakest first, so each one gets enough turns for its level to move.
const AD_STEP_MS = 3 * 60e3;      // a right answer slower than this doesn't count towards moving up
const AD_TIME_CAP = 10 * 60e3;    // time on one question is counted up to this (a student who walks away)
const AD_RETRY_GAP = 2;           // other questions before a missed one comes back
const AD_ACTIVE = 3;              // subtopics worked at the same time
const AD_TURNS = 4;               // questions on one subtopic before the next subtopic takes its place
const AD_TRY = Object.fromEntries(QLEVELS.map(l => [l, [l, ...AP_NEXT_LEVEL[l]]]));
AD_TRY.Medium = AD_TRY.L2;   // a level saved under an older name
const adIdx = l => Math.max(0, QLEVELS.indexOf(levelOf(l)));
const adKey = (subject, chapter, topic) => `${subject}\u0001${chapter}\u0001${topic || ""}`;
const adSplit = k => { const [subject, chapter, topic] = String(k).split("\u0001"); return { subject, chapter, topic: topic || "" }; };
// a practice saved before the five levels keeps working: its Easy / Medium / Difficult read as L1 / L2 / L3
const adState = p => { try { const s = JSON.parse(p.adapt || "{}"); if (!s || typeof s !== "object") return {};
  for (const v of Object.values(s.lv || {})) if (v && typeof v === "object") { if (v.level) v.level = levelOf(v.level); if (v.start) v.start = levelOf(v.start); }
  return s; } catch (e) { return {}; } };
const adRand = a => a[Math.floor(Math.random() * a.length)];
// questions a student may practise: answer known, a type practice can mark, not a passage question, not in a paper that is still to be written
const AD_Q_OK_SQL = () => `COALESCE(questions.hidden,0)=0 AND questions.answer != '' AND questions.qtype IN ('single','integer','decimal') AND COALESCE(questions.qstyle,'')<>'paragraph'
  AND NOT EXISTS (SELECT 1 FROM test_questions tq JOIN tests x ON x.id=tq.test_id WHERE tq.question_id=questions.id AND ${heldX()})`;

// what the student has done before: accuracy in tests per chapter and subtopic, the level each subtopic was left at, questions already met
async function adHistory(studentId) {
  const { items } = await myQuestions(studentId);
  const acc = new Map(), bump = (k, ok) => { const a = acc.get(k) || { n: 0, r: 0 }; a.n++; if (ok) a.r++; acc.set(k, a); };
  for (const x of items) { const ok = okRes(x.result); bump(`c\u0001${x.subject}\u0001${x.chapter}`, ok); bump("t\u0001" + adKey(x.subject, x.chapter, x.topic), ok); }
  const rightIds = new Set(items.filter(x => okRes(x.result)).map(x => x.qid));
  const levels = new Map(), tried = new Map(), seen = new Set();
  for (const p of await qa("SELECT id, qids, COALESCE(kind,'') AS kind, adapt FROM practice WHERE student_id=? ORDER BY id", studentId)) {
    try { for (const id of JSON.parse(p.qids || "[]")) seen.add(Number(id)); } catch (e) { /* skip */ }
    if (p.kind === "adaptive") for (const [k, v] of Object.entries(adState(p).lv || {})) if (v && v.n) {
      levels.set(k, v.level); tried.set(k, (tried.get(k) || 0) + v.n); bump("t\u0001" + k, false); const a = acc.get("t\u0001" + k); a.n += v.n - 1; a.r += v.right || 0; }
  }
  return { acc, rightIds, levels, tried, seen };
}
function adStartLevel(h, k) {
  if (h.levels.has(k)) return h.levels.get(k);   // carry on where the last adaptive practice left this subtopic
  const { subject, chapter } = adSplit(k), t = h.acc.get("t\u0001" + k);
  const c = t && t.n >= 3 ? t : h.acc.get(`c\u0001${subject}\u0001${chapter}`);
  // a new subtopic starts at Main Standard; test results can start it a level lower or higher (Advanced levels are reached by answering well)
  if (!c || c.n < 3) return "L2";
  const pc = c.r / c.n;
  return pc < 0.5 ? "L1" : pc > 0.8 ? "L3" : "L2";
}
// everything the chosen chapters offer: bank questions and generators, each with its subtopic and level
async function adPools(st) {
  const bank = [], gens = [];
  for (const c of st.scopes || []) {
    for (const q of await qa(`SELECT id, subject, chapter, COALESCE(topic,'') AS topic, difficulty FROM questions WHERE subject=? AND chapter=? ${topicIn(c)} AND tpl_id IS NULL AND ${AD_Q_OK_SQL()}`, c.subject, c.chapter, ...(c.topics || [])))
      bank.push(Object.assign(q, { level: levelOf(q.difficulty), k: adKey(c.subject, c.chapter, q.topic) }));
    for (const t of await qa(`SELECT * FROM templates WHERE COALESCE(hidden,0)=0 AND lower(subject)=lower(?) AND chapter=? ${topicIn(c)} AND qtype IN ('single','integer','decimal')`, c.subject, c.chapter, ...(c.topics || []))) {
      try { tplOut(t); } catch (e) { continue; }
      gens.push(Object.assign(t, { level: levelOf(t.difficulty), topic: t.topic || "", k: adKey(c.subject, c.chapter, t.topic || "") }));
    }
  }
  return { bank, gens };
}
// a version of a generator the student hasn't met: an existing one if there is one, otherwise a new one saved to the bank
async function adGenQuestion(tp, studentId, ctx) {
  const T = tp, nForms = TPL.formsOf(T.spec).length || 1;
  const all = await qa(`SELECT id, tpl_vals, COALESCE(tpl_form,0) AS f, CASE WHEN ${AD_Q_OK_SQL()} THEN 1 ELSE 0 END AS ok FROM questions WHERE tpl_id=?`, tp.id);
  const seenVals = new Set(all.filter(q => ctx.h.seen.has(q.id) || ctx.used.has(q.id)).map(q => q.tpl_vals));
  const rr = await q1("SELECT seen FROM retries WHERE student_id=? AND tpl_id=?", studentId, tp.id);
  if (rr) try { JSON.parse(rr.seen || "[]").forEach(v => seenVals.add(v)); } catch (e) { /* none */ }
  const pool = all.filter(q => Number(q.ok) && !seenVals.has(q.tpl_vals) && Number(q.f) < nForms);
  if (pool.length) return adRand(pool).id;
  let v; try { v = TPL.make(T.spec, { avoid: seenVals }); } catch (e) { return null; }
  return genCopy(T, v, null, true);
}
// one question from one subtopic: its own level first, then the nearest other level
async function adPickIn(k, level, ctx) {
  for (const lv of AD_TRY[level] || AD_TRY.Medium) {
    const b = ctx.bank.filter(q => q.k === k && q.level === lv && !ctx.used.has(q.id) && !ctx.h.rightIds.has(q.id));
    const bFresh = b.filter(q => !ctx.h.seen.has(q.id)), bank = bFresh.length ? bFresh : b;
    const g = ctx.gens.filter(t => t.k === k && t.level === lv && !ctx.deadTpl.has(t.id));
    // a generator about a third of the time, and always when the bank has nothing new here
    if (g.length && (!bFresh.length || Math.random() < 0.35)) {
      const use = id => ctx.st.log.filter(l => l.tpl === id).length + (ctx.st.cur && ctx.st.cur.tpl === id ? 1 : 0);
      for (const tp of g.sort(() => Math.random() - 0.5).sort((x, y) => use(x.id) - use(y.id))) {
        const id = await adGenQuestion(tp, ctx.studentId, ctx);
        if (id) return { id, src: "gen", tpl: tp.id, level: lv };
        ctx.deadTpl.add(tp.id);
      }
    }
    if (bank.length) return { id: adRand(bank).id, src: "bank", tpl: null, level: lv };
  }
  return null;
}
// the next question for this practice
async function adNext(p, st, studentId) {
  const pools = await adPools(st), h = await adHistory(studentId);
  const used = new Set([...(st.log || []).map(l => l.id), ...JSON.parse(p.qids || "[]").map(Number)]);
  const ctx = { ...pools, h, used, st, studentId, deadTpl: new Set() };
  const idx = st.log.length, left = st.target - idx;
  const topics = new Set([...pools.bank.map(q => q.k), ...pools.gens.map(t => t.k)]);
  // the levels each subtopic has questions at: a level only moves to one that can be asked
  const av = {}; for (const x of [...pools.bank, ...pools.gens]) (av[x.k] = av[x.k] || new Set()).add(x.level);
  st.av = Object.fromEntries(Object.entries(av).map(([k, v]) => [k, QLEVELS.filter(l => v.has(l))]));
  for (const k of topics) if (!st.lv[k]) { const l = adNearest(adStartLevel(h, k), st.av[k]); st.lv[k] = { level: l, start: l, streak: 0, n: 0, right: 0, wrong: 0 }; }
  // a planned practice (similar questions): the plan in order, then any missed question that is due back
  if (Array.isArray(st.plan)) {
    while (st.plan.length) {
      const it = st.plan.shift();
      if (it.tpl) {
        const tp = pools.gens.find(t => t.id === it.tpl);   // the plan's chapters are this practice's scopes, so its generators are in the pool
        const id = tp && await adGenQuestion(tp, studentId, ctx);
        if (id) return { id, k: it.k, src: "gen", tpl: it.tpl, level: it.level, from: it.from };
      } else if (!used.has(it.id)) return { id: it.id, k: it.k, src: "bank", level: it.level, from: it.from };
    }
    const due = (st.retry || []).shift();
    const tp = due && pools.gens.find(t => t.id === due.tpl), id = tp && await adGenQuestion(tp, studentId, ctx);
    return id ? { id, k: due.k, src: "gen", tpl: tp.id, level: tp.level, retry: true, from: due.from } : null;
  }
  // 0. generator questions the student got wrong before (in a test or a practice) and that are due again come back here
  // with new numbers: one in every three questions until they are done
  if (!Array.isArray(st.eb)) {
    const now = Date.now(), here = new Set(pools.gens.map(t => t.id));
    st.eb = (await syncRetries(studentId).catch(() => [])).filter(r => r.state === "due" && r.due_at <= now && here.has(r.tpl_id)).map(r => r.tpl_id).slice(0, 10);
  }
  if (st.eb.length && idx % 3 === 0) {
    const tid = st.eb.shift(), tp = pools.gens.find(t => t.id === tid);
    const id = tp && await adGenQuestion(tp, studentId, ctx);
    if (id) return { id, k: tp.k, src: "gen", tpl: tp.id, level: tp.level, retry: true };
  }
  // 1. a missed question that is due back (sooner when the practice is nearly over)
  st.retry = st.retry || [];
  const due = st.retry.find(r => r.at <= idx) || (st.retry.length && left <= st.retry.length ? st.retry[0] : null);
  if (due) {
    st.retry = st.retry.filter(r => r !== due);
    const tp = pools.gens.find(t => t.id === due.tpl);
    const id = tp && await adGenQuestion(tp, studentId, ctx);
    if (id) return { id, k: due.k, src: "gen", tpl: tp.id, level: tp.level, retry: true };
  }
  // 2. which subtopic: a few at a time, weakest first; one that has had its turns makes way for the next
  const dead = new Set(st.dead || []), asked = k => st.log.filter(l => l.k === k).length;
  st.active = (st.active || []).filter(k => topics.has(k) && !dead.has(k) && asked(k) < AD_TURNS);
  const waiting = [...topics].filter(k => !dead.has(k) && !st.active.includes(k) && !asked(k));
  // weakest = lowest share right so far (tests and earlier practice); a subtopic not met yet counts as 60%
  const acc = k => { const a = h.acc.get("t\u0001" + k); return a && a.n ? a.r / a.n : 0.6; };
  waiting.map(k => ({ k, r: Math.random() })).sort((x, y) => acc(x.k) - acc(y.k) || (h.tried.get(x.k) || 0) - (h.tried.get(y.k) || 0) || x.r - y.r)
    .slice(0, Math.max(0, AD_ACTIVE - st.active.length)).forEach(x => st.active.push(x.k));
  // everything has had its turns: carry on with the weakest subtopics met so far
  if (!st.active.length) st.active = [...topics].filter(k => !dead.has(k) && asked(k)).sort((x, y) => adIdx(st.lv[x].level) - adIdx(st.lv[y].level) || st.lv[y].wrong - st.lv[x].wrong).slice(0, AD_ACTIVE);
  // weighted: a subtopic with misses or a low level comes up more; the same one is not asked three times running
  const last2 = st.log.slice(-2).map(l => l.k), repeat = last2.length === 2 && last2[0] === last2[1] ? last2[0] : null;
  const order = st.active.filter(k => k !== repeat || st.active.length === 1)
    .map(k => ({ k, w: 1 + 2 * st.lv[k].wrong + (QLEVELS.length - 1 - adIdx(st.lv[k].level)) / 2 + (k === last2[1] ? -0.5 : 0) }))
    .map(x => ({ k: x.k, r: Math.pow(Math.random(), 1 / Math.max(0.25, x.w)) })).sort((x, y) => y.r - x.r).map(x => x.k);
  if (repeat && st.active.length > 1) order.push(repeat);
  for (const k of [...order, ...[...topics].filter(k => !dead.has(k) && !order.includes(k))]) {
    const got = await adPickIn(k, st.lv[k].level, ctx);
    if (got) { if (!st.active.includes(k)) st.active.push(k); st.dead = [...dead]; return Object.assign(got, { k }); }
    dead.add(k); st.active = st.active.filter(x => x !== k);
  }
  st.dead = [...dead];
  return null;
}
async function adServe(p, st, studentId) {
  const got = await adNext(p, st, studentId);
  if (!got) return null;
  st.cur = { id: got.id, k: got.k, src: got.src, tpl: got.tpl || null, level: got.level, retry: !!got.retry, at: Date.now(), from: got.from || undefined };
  const ids = JSON.parse(p.qids || "[]"); if (!ids.includes(got.id)) ids.push(got.id);
  p.qids = JSON.stringify(ids);
  return st.cur;
}
// the wanted level, or the nearest one the subtopic has questions at
const adNearest = (l, av) => (!av || !av.length || av.includes(l) ? l : (AD_TRY[l] || AD_TRY.Medium).find(x => av.includes(x)) || l);
// a subtopic's level after one answer: "up", "down" or null (only to a level the subtopic has questions at)
function adMove(lv, result, ms, av) {
  const levels = av && av.length ? av : QLEVELS;
  lv.n++;
  if (result === "correct") {
    lv.right++;
    if (ms <= AD_STEP_MS) lv.streak++; else lv.streak = 0;   // two quick right answers in a row move the level up
    if (lv.streak >= 2) { lv.streak = 0; const up = levels.find(l => adIdx(l) > adIdx(lv.level)); if (up) { lv.level = up; return "up"; } }
    return null;
  }
  lv.wrong++; lv.streak = 0;
  const down = levels.slice().reverse().find(l => adIdx(l) < adIdx(lv.level)); if (down) { lv.level = down; return "down"; }
  return null;
}
async function adSave(p, st, extra = {}) {
  const sets = ["adapt=?", "qids=?"], args = [JSON.stringify(st), p.qids];
  for (const [c, v] of Object.entries(extra)) { sets.push(`${c}=?`); args.push(v); }
  await run(`UPDATE practice SET ${sets.join(", ")} WHERE id=?`, ...args, p.id);
}
// the end of an adaptive practice: the question left open (if any) is dropped, and the score kept like any practice
async function adFinish(p, st) {
  st.cur = null;
  const ids = st.log.map(l => l.id); p.qids = JSON.stringify(ids);
  let right = 0, wrong = 0, score = 0;
  for (const l of st.log) { if (l.r === "correct") { right++; score += 4; } else if (l.r === "wrong") { wrong++; score += l.qt === "single" ? -1 : 0; } }
  const answers = Object.fromEntries(st.log.filter(l => l.a).map(l => [l.id, l.a]));
  await adSave(p, st, { answers: JSON.stringify(answers), submitted_at: Date.now(), n_right: right, n_wrong: wrong, score, max: ids.length * 4 });
}
async function adLoad(req) {
  if (req.user.role !== "student") forbid();
  const p = await q1("SELECT * FROM practice WHERE id=? AND student_id=?", Number(req.params.id), req.user.id);
  if (!p) throw new HttpError(404, "Practice not found.");
  if (p.kind !== "adaptive") bad("This practice isn't an adaptive one.");
  const st = adState(p); st.log = st.log || []; st.lv = st.lv || {};
  return { p, st };
}
async function adCreate(studentId, chosen, count) {
  const st = { v: 1, target: count, scopes: chosen, lv: {}, log: [], retry: [], active: [], dead: [], cur: null };
  const p = { qids: "[]" };
  if (!(await adServe(p, st, studentId))) bad("No questions are available for these chapters yet.");
  const title = practiceTitle(chosen);
  return insert("INSERT INTO practice (student_id, created_at, title, qids, kind, adapt) VALUES (?,?,?,?,?,?)", studentId, Date.now(), title.slice(0, 160), p.qids, "adaptive", JSON.stringify(st));
}
const adTopicOut = (k, v) => ({ ...adSplit(k), level: v.level, start: v.start || v.level, n: v.n || 0, right: v.right || 0, wrong: v.wrong || 0 });
async function adView(p, st) {
  const ids = [...st.log.map(l => l.id), ...(st.cur ? [st.cur.id] : [])];
  const rows = ids.length ? await qa(`SELECT id, subject, chapter, topic, qtype, difficulty, text, image, options, answer, solution, fmt FROM questions WHERE ${inList("id", ids)}`) : [];
  const byId = new Map(rows.map(r => [r.id, r]));
  const base = q => ({ id: q.id, subject: q.subject, chapter: q.chapter, topic: q.topic || "", qtype: q.qtype, text: q.text, image: q.image, options: JSON.parse(q.options || "[]"), fmt: q.fmt });
  const items = st.log.map((l, i) => { const q = byId.get(l.id); return q && { no: i + 1, ...base(q), level: l.level, topic_level: l.tl, result: l.r, given: l.a, secs: Math.round(l.ms / 1000), move: l.mv || null,
    retry: !!l.retry, answer: q.answer, solution: q.solution }; }).filter(Boolean);
  const cq = st.cur && byId.get(st.cur.id), lv = st.cur && st.lv[st.cur.k];
  return { id: p.id, kind: "adaptive", title: p.title, created_at: p.created_at, submitted_at: p.submitted_at, score: p.score, max: p.max, n_right: p.n_right, n_wrong: p.n_wrong,
    target: st.target, answered: st.log.length, items, scopes: st.scopes || [],
    current: cq ? { no: st.log.length + 1, ...base(cq), level: st.cur.level, topic_level: lv ? lv.level : st.cur.level, retry: !!st.cur.retry } : null,
    topics: Object.entries(st.lv).filter(([, v]) => v && v.n).map(([k, v]) => adTopicOut(k, v)) };
}
app.get("/api/my/practice/:id/next", auth, wrap(async req => {
  const { p, st } = await adLoad(req);
  if (!p.submitted_at && !st.cur) {
    if (st.log.length >= st.target || !(await adServe(p, st, req.user.id))) { await adFinish(p, st); return Object.assign(await adView(p, st), { ran_out: st.log.length < st.target }); }
    await adSave(p, st);
  }
  return adView(p, st);
}));
app.post("/api/my/practice/:id/answer", auth, wrap(async req => {
  const { p, st } = await adLoad(req), b = req.body || {};
  if (p.submitted_at) bad("This practice is already finished.");
  const cur = st.cur;
  if (!cur || Number(b.qid) !== cur.id) bad("This question was already answered. Open the practice again to carry on.");
  const q = await q1("SELECT id, qtype, answer, solution, fmt FROM questions WHERE id=?", cur.id);
  // the question was deleted from the bank meanwhile: drop it so the practice can go on with the next one
  if (!q) { st.cur = null; await adSave(p, st); bad("This question was removed from the bank. Open the practice again to carry on."); }
  const a = b.skip ? "" : str(b.answer, 12).toUpperCase(), result = practiceMark(q, a), now = Date.now(), ms = Math.min(AD_TIME_CAP, Math.max(0, now - Number(cur.at || now)));
  const lv = st.lv[cur.k] || (st.lv[cur.k] = { level: cur.level, start: cur.level, streak: 0, n: 0, right: 0, wrong: 0 });
  const tl = lv.level, move = adMove(lv, result, ms, (st.av || {})[cur.k]);
  st.log.push({ id: cur.id, k: cur.k, level: cur.level, tl, a, r: result, qt: q.qtype, ms, at: now, src: cur.src, tpl: cur.tpl, retry: cur.retry || undefined, mv: move || undefined, from: cur.from || undefined });
  // two right in a row on questions like one mistake: that mistake counts as clarified
  let clarified = false;
  if (cur.from && result === "correct") {
    const mine = st.log.filter(l => l.from === cur.from).slice(-2);
    if (mine.length === 2 && mine.every(l => l.r === "correct")) {
      const m = await q1("SELECT status FROM mistake_marks WHERE student_id=? AND mkey=?", req.user.id, cur.from);
      if (!m || m.status !== "clarified") {
        await run("DELETE FROM mistake_marks WHERE student_id=? AND mkey=?", req.user.id, cur.from);
        await run("INSERT INTO mistake_marks (student_id, mkey, status, updated_at) VALUES (?,?,?,?)", req.user.id, cur.from, "clarified", now);
        clarified = true;
      }
    }
  }
  st.cur = null;
  // a miss comes back: the same generator with new numbers, or (for a bank question) a generator on the same subtopic
  let comeback = false;
  if (result !== "correct" && !cur.retry) {
    let tpl = cur.src === "gen" ? cur.tpl : null;
    if (!tpl) {
      const { subject, chapter, topic } = adSplit(cur.k);
      const g = await qa("SELECT id, difficulty FROM templates WHERE COALESCE(hidden,0)=0 AND lower(subject)=lower(?) AND chapter=? AND COALESCE(topic,'')=? AND qtype IN ('single','integer','decimal')", subject, chapter, topic);
      const near = g.sort((x, y) => Math.abs(adIdx(levelOf(x.difficulty)) - adIdx(lv.level)) - Math.abs(adIdx(levelOf(y.difficulty)) - adIdx(lv.level)) || Math.random() - 0.5)[0];
      tpl = near ? near.id : null;
    }
    if (tpl && !(st.retry || []).some(r => r.tpl === tpl)) { (st.retry = st.retry || []).push({ tpl, k: cur.k, at: st.log.length + AD_RETRY_GAP, from: cur.from }); comeback = true; }
  }
  const answers = Object.fromEntries(st.log.filter(l => l.a).map(l => [l.id, l.a]));
  const finished = st.log.length >= st.target;
  if (finished) await adFinish(p, st); else await adSave(p, st, { answers: JSON.stringify(answers) });
  const { topic, chapter } = adSplit(cur.k);
  return { result, given: a, answer: q.answer, solution: q.solution, fmt: q.fmt, move, clarified, level: lv.level, was: tl, topic: topic || chapter, comeback, finished, answered: st.log.length, target: st.target };
}));
app.post("/api/my/practice/:id/finish", auth, wrap(async req => {
  const { p, st } = await adLoad(req);
  if (!p.submitted_at) { if (!st.log.length) bad("Answer at least one question first."); await adFinish(p, st); }
  return { ok: true };
}));

// ---- teachers: each student's practice in one batch (questions done, accuracy, time, and the level reached in every chapter)
app.get("/api/practice-report", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user), batchId = Number(req.query.batch_id);
  const b = batchId && await q1("SELECT id, name, campus_id FROM batches WHERE id=?", batchId);
  if (!b || !inScope(scope, b.campus_id)) bad("Choose a batch.");
  const days = [7, 30, 0].includes(Number(req.query.days)) ? Number(req.query.days) : 30, since = days ? Date.now() - days * DAY : 0;
  const students = await qa("SELECT id, name, roll FROM users WHERE role='student' AND active=1 AND batch_id=? ORDER BY roll, name", b.id);
  const prs = students.length ? await qa(`SELECT id, student_id, created_at, qids, answers, submitted_at, COALESCE(kind,'') AS kind, adapt FROM practice WHERE ${inList("student_id", students.map(s => s.id))} ORDER BY id`) : [];
  // questions of fixed practice tests, to mark them
  const fixedIds = [...new Set(prs.filter(p => p.kind !== "adaptive" && p.submitted_at && Number(p.submitted_at) >= since).flatMap(p => JSON.parse(p.qids || "[]")))];
  const qs = new Map();
  for (let i = 0; i < fixedIds.length; i += 500) for (const q of await qa(`SELECT id, qtype, answer FROM questions WHERE ${inList("id", fixedIds.slice(i, i + 500))}`)) qs.set(q.id, q);
  const by = new Map(students.map(s => [s.id, { id: s.id, name: s.name, roll: s.roll, sessions: 0, adaptive: 0, answered: 0, right: 0, wrong: 0, skipped: 0, ms: 0, timed: 0, last: 0, lv: new Map() }]));
  for (const p of prs) {
    const s = by.get(Number(p.student_id)); if (!s) continue;
    if (p.kind === "adaptive") {
      const st = adState(p), log = (st.log || []).filter(l => l.at >= since);
      for (const [k, v] of Object.entries(st.lv || {})) if (v && v.n) s.lv.set(k, v);   // the latest practice of a subtopic gives its level
      if (!log.length) continue;
      s.sessions++; s.adaptive++;
      for (const l of log) { s.answered++; s[l.r === "correct" ? "right" : l.r === "wrong" ? "wrong" : "skipped"]++; s.ms += l.ms || 0; s.timed++; s.last = Math.max(s.last, l.at); }
    } else if (p.submitted_at && Number(p.submitted_at) >= since) {
      const a = JSON.parse(p.answers || "{}"); s.sessions++; s.last = Math.max(s.last, Number(p.submitted_at));
      for (const id of JSON.parse(p.qids || "[]")) { const q = qs.get(id); if (!q) continue; const r = practiceMark(q, a[id]); s.answered++; s[r === "correct" ? "right" : r === "wrong" ? "wrong" : "skipped"]++; }
    }
  }
  const rows = [...by.values()].map(s => {
    const ch = new Map();
    for (const [k, v] of s.lv) { const t = adSplit(k), ck = `${t.subject}\u0001${t.chapter}`;
      if (!ch.has(ck)) ch.set(ck, { subject: t.subject, chapter: t.chapter, topics: [] });
      ch.get(ck).topics.push({ topic: t.topic, level: v.level, start: v.start || v.level, n: v.n, right: v.right }); }
    const chapters = [...ch.values()].map(c => ({ ...c, level: QLEVELS[Math.round(c.topics.reduce((a, t) => a + adIdx(t.level), 0) / c.topics.length)],
      n: c.topics.reduce((a, t) => a + t.n, 0), right: c.topics.reduce((a, t) => a + t.right, 0) })).sort((x, y) => adIdx(x.level) - adIdx(y.level) || x.chapter.localeCompare(y.chapter));
    const { lv, ms, timed, ...rest } = s;
    return { ...rest, accuracy: s.answered ? Math.round((s.right / s.answered) * 100) : null, avg_secs: timed ? Math.round(ms / timed / 1000) : null, chapters };
  });
  const active = rows.filter(r => r.answered);
  return { batch: b, days, students: rows.length, practised: active.length, answered: active.reduce((a, r) => a + r.answered, 0),
    accuracy: active.length ? Math.round((active.reduce((a, r) => a + r.right, 0) / Math.max(1, active.reduce((a, r) => a + r.answered, 0))) * 100) : null, rows };
}));

// every question a student got wrong, partly right or left blank, across all published tests
app.get("/api/my/mistakes", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const tests = await qa(`SELECT t.*, r.answers AS my_answers FROM tests t JOIN results r ON r.test_id=t.id WHERE r.student_id=? AND t.published=1 ORDER BY t.test_date, t.id`, req.user.id);
  const items = [], noQuestion = [];
  for (const t of tests) {
    const me = markOne(t, t.my_answers), sum = await storedScores(t), scored = { length: sum.n }, right = sum.rightN || {};
    const linked = new Map((await qa(`SELECT tq.qno, q.subject, q.chapter, q.topic, q.difficulty, q.qtype FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=?`, t.id)).map(r => [r.qno, r]));
    let missing = 0;
    for (const d of me.detail) {
      if (!["wrong", "blank", "partial"].includes(d.result)) continue;
      const q = linked.get(d.q);
      if (!q) { missing++; continue; }
      items.push({ test_id: t.id, code: t.code, test: t.name, date: t.test_date, qno: d.q, result: d.result, marked: d.marked || "", key: d.key || "", marks: d.marks,
        subject: q.subject || d.subject, chapter: q.chapter || "", topic: q.topic || "", level: q.difficulty || "", right_pct: scored.length ? Math.round(((right[d.q] || 0) / scored.length) * 100) : 0 });
    }
    if (missing) noQuestion.push({ code: t.code, test: t.name, count: missing });
  }
  return { tests: tests.length, items, noQuestion };
}));
// one of those questions, with its solution
app.get("/api/my/mistakes/:tid/:qno", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const t = await q1("SELECT id FROM tests WHERE id=? AND published=1", Number(req.params.tid));
  if (!t || !(await q1("SELECT 1 AS x FROM results WHERE test_id=? AND student_id=?", t.id, req.user.id))) throw new HttpError(404, "Not found.");
  const q = await q1(`SELECT q.text, q.image, q.options, q.solution, q.fmt, q.qtype FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=? AND tq.qno=?`, t.id, Number(req.params.qno));
  if (!q) throw new HttpError(404, "Not found.");
  return { ...q, options: JSON.parse(q.options || "[]") };
}));

// ---- every answer a student gave, wherever: institute tests, practice, mock tests, PYQ tests
// [{ src: "test"|"practice"|"mock"|"pyq", ref, at, qid, test_id, qno, result, marked, key, subject, chapter, topic, level, qtype }]
const BAD_RES = new Set(["wrong", "blank", "partial"]);
async function myAttempts(student) {
  const out = [];
  const meta = new Map();
  const loadMeta = async ids => { ids = [...new Set(ids.map(Number))].filter(i => i && !meta.has(i));
    for (let i = 0; i < ids.length; i += 500)
      for (const q of await qa(`SELECT id, subject, chapter, topic, difficulty, qtype, answer, tpl_id FROM questions WHERE ${inList("id", ids.slice(i, i + 500))}`)) meta.set(Number(q.id), q); };
  const push = (o, q) => out.push(Object.assign(o, { subject: (q && q.subject) || o.subject || "", chapter: (q && q.chapter) || "", topic: (q && q.topic) || "", level: levelOf((q && q.difficulty) || "") || "", qtype: (q && q.qtype) || "", tpl: !!(q && q.tpl_id) }));
  // institute tests (published)
  for (const t of await qa(`SELECT t.*, r.answers AS my_answers FROM tests t JOIN results r ON r.test_id=t.id WHERE r.student_id=? AND t.published=1`, student)) {
    const linked = new Map((await qa("SELECT qno, question_id FROM test_questions WHERE test_id=?", t.id)).map(r => [r.qno, Number(r.question_id)]));
    await loadMeta([...linked.values()]);
    const at = Date.parse(t.test_date || "") || Date.parse(String(t.created_at || "").replace(" ", "T") + "Z") || 0;
    for (const d of markOne(t, t.my_answers).detail) {
      if (["dropped", "nokey", "badkey", "extra"].includes(d.result)) continue;
      const qid = linked.get(d.q);
      push({ src: "test", ref: t.name, at, qid: qid || null, test_id: t.id, qno: d.q, result: d.result, marked: d.marked || "", key: d.key || "", subject: d.subject }, qid ? meta.get(qid) : null);
    }
  }
  // practice: fixed sets once submitted, adaptive answer by answer
  const prs = await qa("SELECT id, title, qids, answers, submitted_at, created_at, COALESCE(kind,'') AS kind, adapt FROM practice WHERE student_id=? AND (submitted_at IS NOT NULL OR kind='adaptive')", student);
  await loadMeta(prs.flatMap(p => JSON.parse(p.qids || "[]")));
  for (const p of prs) {
    if (p.kind === "adaptive") { for (const l of adState(p).log || []) push({ src: "practice", ref: p.title, at: Number(l.at) || Number(p.created_at), qid: Number(l.id), result: l.r === "correct" ? "correct" : "wrong", marked: String(l.a == null ? "" : l.a) }, meta.get(Number(l.id))); continue; }
    const a = JSON.parse(p.answers || "{}");
    for (const id of JSON.parse(p.qids || "[]")) { const q = meta.get(Number(id)); if (!q) continue;
      push({ src: "practice", ref: p.title, at: Number(p.submitted_at), qid: Number(id), result: practiceMark(q, a[id]), marked: String(a[id] == null ? "" : a[id]), key: q.answer || "" }, q); }
  }
  // mock and PYQ tests, once submitted
  for (const st of await qa("SELECT * FROM self_tests WHERE student_id=? AND submitted_at IS NOT NULL", student)) {
    const layout = selfLayout(st); if (!layout || !layout.sections) continue;
    const qmap = JSON.parse(st.qmap || "{}"); await loadMeta(Object.values(qmap));
    const key = Object.fromEntries(Object.entries(qmap).map(([qno, id]) => [qno, (meta.get(Number(id)) || {}).answer || ""]));
    const sc = OMR.scoreAll([{ roll: "", test: "self", paper: "", status: "", layout: "self", answers: answersFromState(JSON.parse(st.state || "{}"), layout) }], { "*": key }, () => layout)[0];
    for (const d of sc.detail) { const qid = Number(qmap[d.q]); if (!qid) continue;
      push({ src: st.kind === "mock" ? "mock" : "pyq", ref: st.title, at: Number(st.submitted_at), qid, self_id: st.id, qno: d.q, result: d.result, marked: d.marked || "", key: d.key || "" }, meta.get(qid)); }
  }
  return out.sort((x, y) => y.at - x.at);
}
const isAdvLevel = l => l === "L4" || l === "L5";
// strengths and weaknesses: by chapter, subtopic and the level of the questions (JEE Main L1-L3, JEE Advanced L4-L5)
function mistakeProfile(att) {
  const ch = new Map();
  for (const a of att) {
    if (!a.chapter) continue;
    const k = `${a.subject}|${a.chapter}`;
    if (!ch.has(k)) ch.set(k, { subject: a.subject, chapter: a.chapter, n: 0, ok: 0, main: { n: 0, ok: 0 }, adv: { n: 0, ok: 0 }, topics: new Map() });
    const c = ch.get(k), good = a.result === "correct" || a.result === "bonus";
    c.n++; if (good) c.ok++; if (a.result === "blank") c.sk = (c.sk || 0) + 1;
    const band = isAdvLevel(a.level) ? c.adv : c.main; band.n++; if (good) band.ok++;
    if (a.topic) { if (!c.topics.has(a.topic)) c.topics.set(a.topic, { topic: a.topic, n: 0, ok: 0 }); const t = c.topics.get(a.topic); t.n++; if (good) t.ok++; }
  }
  const pct = x => (x.n ? Math.round((x.ok / x.n) * 100) : null);
  return [...ch.values()].map(c => {
    const acc = pct(c), m = pct(c.main), v = pct(c.adv);
    let verdict, tone;
    if (c.n < 4) { verdict = "Too few questions yet"; tone = "new"; }
    else if (m != null && v != null && c.main.n >= 3 && c.adv.n >= 2 && m >= 65 && v < 45) { verdict = "Good at JEE Main level, struggling at Advanced"; tone = "mid"; }
    else if (acc >= 75) { verdict = "Strong"; tone = "good"; }
    else if (acc < 45) { verdict = "Weak"; tone = "bad"; }
    else { verdict = "Getting there"; tone = "mid"; }
    const topics = [...c.topics.values()].filter(t => t.n >= 2).map(t => ({ topic: t.topic, n: t.n, pct: pct(t) })).sort((a, b) => a.pct - b.pct);
    return { subject: c.subject, chapter: c.chapter, n: c.n, pct: acc, skipped: c.sk || 0, main: c.main.n ? { n: c.main.n, pct: m } : null, adv: c.adv.n ? { n: c.adv.n, pct: v } : null, verdict, tone,
      weak_topics: topics.filter(t => t.pct < 50).slice(0, 4), strong_topics: topics.filter(t => t.pct >= 75).slice(-3).reverse() };
  }).sort((a, b) => (a.tone === "new") - (b.tone === "new") || a.pct - b.pct);
}
app.get("/api/my/mistakes-all", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const att = await myAttempts(req.user.id);
  // a question got wrong more than once shows once, with how many times
  const seen = new Map();
  for (const a of att) {
    if (!BAD_RES.has(a.result)) continue;
    const k = a.qid ? `q${a.qid}` : `t${a.test_id}.${a.qno}`;
    if (seen.has(k)) { seen.get(k).times++; seen.get(k).srcs.add(a.src); continue; }
    seen.set(k, Object.assign({}, a, { times: 1, srcs: new Set([a.src]) }));
  }
  const marks = new Map((await qa("SELECT mkey, status FROM mistake_marks WHERE student_id=?", req.user.id)).map(r => [r.mkey, r.status]));
  const items = [...seen.entries()].map(([k, x]) => Object.assign(x, { srcs: [...x.srcs], mkey: k, mark: marks.get(k) || "" }));
  const counts = { all: items.length }; for (const x of items) for (const s of x.srcs) counts[s] = (counts[s] || 0) + 1;
  return { items: items.slice(0, 600), counts, answered: att.length, profile: mistakeProfile(att) };
}));
// report card: overall, by subject, strengths, weaknesses and what they skip, from every answer they have given
app.get("/api/my/report", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  return studentReport(req.user.id);
}));
async function studentReport(studentId, attIn) {
  const att = (attIn || await myAttempts(studentId)).filter(a => !["dropped", "nokey", "badkey", "extra"].includes(a.result));
  const tally = L => { const n = L.length, ok = L.filter(a => a.result === "correct" || a.result === "bonus").length, sk = L.filter(a => a.result === "blank").length;
    return { n, right: ok, skipped: sk, wrong: n - ok - sk, pct: n ? Math.round((ok / n) * 100) : null, attempted_pct: n - sk ? Math.round((ok / (n - sk)) * 100) : null }; };
  const subjects = [...new Set(att.map(a => subjUp(a.subject)).filter(Boolean))].sort((x, y) => (["PHYSICS", "CHEMISTRY", "MATHEMATICS"].indexOf(x) + 1 || 9) - (["PHYSICS", "CHEMISTRY", "MATHEMATICS"].indexOf(y) + 1 || 9))
    .map(sj => { const L = att.filter(a => subjUp(a.subject) === sj); return Object.assign({ subject: sj }, tally(L), { main: tally(L.filter(a => a.level && !isAdvLevel(a.level))), adv: tally(L.filter(a => isAdvLevel(a.level))) }); });
  const prof = mistakeProfile(att).filter(c => c.tone !== "new");
  const bySrc = Object.fromEntries(["test", "practice", "mock", "pyq"].map(k => [k, tally(att.filter(a => a.src === k))]).filter(([, t]) => t.n));
  return {
    overall: tally(att), by_source: bySrc, subjects,
    strengths: prof.filter(c => c.tone === "good").sort((a, b) => b.pct - a.pct).slice(0, 8),
    weaknesses: prof.filter(c => c.tone === "bad").sort((a, b) => a.pct - b.pct).slice(0, 8),
    main_not_adv: prof.filter(c => c.verdict.startsWith("Good at JEE Main")).slice(0, 8),
    getting_there: prof.filter(c => c.tone === "mid" && !c.verdict.startsWith("Good at JEE Main")).slice(0, 8),
    skips: prof.filter(c => c.skipped >= 2 && c.skipped / c.n >= 0.3).sort((a, b) => b.skipped / b.n - a.skipped / a.n).slice(0, 6).map(c => ({ subject: c.subject, chapter: c.chapter, skipped: c.skipped, n: c.n })),
    chapters: prof.length,
  };
}
// admins: one student's report card, and a batch's weak chapters
async function scopedStudent(req, id) {
  const scope = await campusScope(req.user), u = await q1("SELECT id, name, roll, campus_id, batch_id FROM users WHERE id=? AND role='student'", Number(id));
  if (!u || !inScope(scope, u.campus_id)) throw new HttpError(404, "Student not found.");
  return u;
}
app.get("/api/students/:id/report", auth, admin, wrap(async req => {
  const u = await scopedStudent(req, req.params.id), b = u.batch_id && await q1("SELECT name FROM batches WHERE id=?", u.batch_id);
  return Object.assign(await studentReport(u.id), { student: { id: u.id, name: u.name, roll: u.roll, batch: b ? b.name : "" } });
}));
const weakCache = new Map();
app.get("/api/weak-areas", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user), batchId = Number(req.query.batch_id);
  const b = batchId && await q1("SELECT id, name, campus_id FROM batches WHERE id=?", batchId);
  if (!b || !inScope(scope, b.campus_id)) bad("Choose a batch.");
  const hit = weakCache.get(b.id); if (hit && Date.now() - hit.at < 5 * 60e3 && !req.query.fresh) return hit.out;
  const students = await qa("SELECT id, name, roll FROM users WHERE role='student' AND active=1 AND batch_id=? ORDER BY roll, name", b.id);
  const ch = new Map(); let withData = 0;
  for (const st of students) {
    const prof = mistakeProfile(await myAttempts(st.id)).filter(c => c.tone !== "new");
    if (prof.length) withData++;
    for (const c of prof) {
      const k = `${c.subject}|${c.chapter}`;
      if (!ch.has(k)) ch.set(k, { subject: c.subject, chapter: c.chapter, students: 0, weak: [], mid: 0, strong: 0, sum: 0, topics: new Map() });
      const x = ch.get(k); x.students++; x.sum += c.pct;
      if (c.tone === "bad") x.weak.push({ id: st.id, name: st.name, roll: st.roll, pct: c.pct, n: c.n, adv_only: false });
      else if (c.verdict.startsWith("Good at JEE Main")) { x.mid++; x.weak.push({ id: st.id, name: st.name, roll: st.roll, pct: c.pct, n: c.n, adv_only: true }); }
      else if (c.tone === "good") x.strong++; else x.mid++;
      for (const t of c.weak_topics) x.topics.set(t.topic, (x.topics.get(t.topic) || 0) + 1);
    }
  }
  const rows = [...ch.values()].map(x => ({ subject: x.subject, chapter: x.chapter, students: x.students, avg: Math.round(x.sum / x.students), strong: x.strong,
    weak: x.weak.sort((a, c) => a.pct - c.pct), weak_topics: [...x.topics].sort((a, c) => c[1] - a[1]).slice(0, 4).map(([topic, n]) => ({ topic, n })) }))
    .sort((a, c) => c.weak.length - a.weak.length || a.avg - c.avg);
  const out = { batch: b.name, students: students.length, with_data: withData, rows };
  weakCache.set(b.id, { at: Date.now(), out });
  return out;
}));
// the student's own mark on a mistake: clarified, revisit, or none
app.put("/api/my/mistake-mark", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const key = str((req.body || {}).key, 60), status = (req.body || {}).status;
  if (!/^(q\d+|t\d+\.\d+)$/.test(key)) bad("Unknown question.");
  if (!["", "clarified", "revisit"].includes(status)) bad("Unknown mark.");
  await db.tx(async () => {
    await run("DELETE FROM mistake_marks WHERE student_id=? AND mkey=?", req.user.id, key);
    if (status) await run("INSERT INTO mistake_marks (student_id, mkey, status, updated_at) VALUES (?,?,?,?)", req.user.id, key, status, Date.now());
  });
  return { ok: true, key, status };
}));
// many such questions at once, for the list of mistakes
app.get("/api/my/questions", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const ids = String(req.query.ids || "").split(",").map(Number).filter(n => n > 0).slice(0, 60);
  if (!ids.length) return { rows: {} };
  const qs = await withPassages(await qa(`SELECT id, text, image, options, solution, fmt, qtype, answer, passage_id FROM questions WHERE ${inList("id", ids)} AND COALESCE(hidden,0)=0 AND ${NOT_UPCOMING_SQL()}`));
  return { rows: Object.fromEntries(qs.map(m => [m.id, Object.assign(mergePassage({ text: m.text, image: m.image, options: JSON.parse(m.options || "[]"), fmt: m.fmt, passage: m.passage, solution: m.solution }), { qtype: m.qtype, answer: m.answer })])) };
}));
// one question the student got wrong, with its solution (not a question of a test that has not happened yet)
app.get("/api/my/question/:id", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const q = await q1(`SELECT id, text, image, options, solution, fmt, qtype, answer, passage_id FROM questions WHERE id=? AND COALESCE(hidden,0)=0 AND ${NOT_UPCOMING_SQL()}`, Number(req.params.id));
  if (!q) throw new HttpError(404, "Not found.");
  const [m] = await withPassages([q]);
  return Object.assign(mergePassage({ text: m.text, image: m.image, options: JSON.parse(m.options || "[]"), fmt: m.fmt, passage: m.passage, solution: m.solution }), { qtype: m.qtype, answer: m.answer });
}));

// ---- once: questions whose text also lists their options at the end lose that list (the options stay as options).
// The old text of every question changed is kept in text_backups, so it can be put back.
async function cleanRepeatedOptions() {
  if (await q1("SELECT key FROM settings WHERE key='fix.stemopts.v2'")) return;
  let last = 0, fixed = 0;
  for (;;) {
    const rows = await qa("SELECT id, text, options, fmt FROM questions WHERE id>? AND qtype IN ('single','multi') AND options IS NOT NULL AND options NOT IN ('', '[]') ORDER BY id LIMIT 500", last);
    if (!rows.length) break;
    for (const r of rows) {
      let opts; try { opts = JSON.parse(r.options || "[]"); } catch (e) { continue; }
      const t = stemOnly({ text: r.text, options: opts, fmt: r.fmt });
      if (t !== r.text && t.trim()) {
        await db.tx(async () => {
          await run("INSERT INTO text_backups (question_id, text, reason, at) VALUES (?,?,?,?)", r.id, r.text, "repeated options", Date.now());
          await run("UPDATE questions SET text=? WHERE id=?", t, r.id);
        });
        fixed++;
      }
    }
    last = rows[rows.length - 1].id;
  }
  await run("INSERT INTO settings (key, value) VALUES ('fix.stemopts.v2', ?)", `${fixed} questions, ${new Date().toISOString().slice(0, 10)}`);
  console.log(`Repeated options taken out of ${fixed} question texts (old texts kept in text_backups).`);
}

// ---- practice that strengthens weak areas: questions like the ones a student got wrong
// A generator question comes back as the same generator with new numbers. A bank question brings the closest unseen
// questions: same chapter and subtopic, same kind (single correct or numerical), the same level or one easier,
// ranked by how alike the wording is (near-copies left out); a generator on that subtopic when the bank has none.
const SIM_TYPE = qt => (qt === "single" ? "single" : qt === "integer" || qt === "decimal" ? "num" : qt);
function simScore(a, b) {
  const A = new Set(a), B = new Set(b); if (!A.size || !B.size) return 0;
  let both = 0; for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}
async function planSimilar(studentId, sources, per, h) {
  const plan = [], used = new Set(sources.map(x => x.qid));
  const meta = new Map((await qa(`SELECT id, subject, chapter, COALESCE(topic,'') AS topic, qtype, difficulty, tpl_id, text, options FROM questions WHERE ${inList("id", sources.map(x => x.qid))}`)).map(q => [q.id, q]));
  const poolCache = new Map();
  for (const src of sources) {
    const q = meta.get(src.qid); if (!q) continue;
    const k = adKey(q.subject, q.chapter, q.topic), lvl = levelOf(q.difficulty) || "L2", from = src.mkey || `q${q.id}`;
    if (q.tpl_id && await q1("SELECT id FROM templates WHERE id=? AND COALESCE(hidden,0)=0 AND qtype IN ('single','integer','decimal')", q.tpl_id)) {
      for (let i = 0; i < per; i++) plan.push({ tpl: Number(q.tpl_id), k, level: lvl, from });
      continue;
    }
    const ck = `${q.subject}|${q.chapter}`;
    if (!poolCache.has(ck)) poolCache.set(ck, await qa(`SELECT id, COALESCE(topic,'') AS topic, qtype, difficulty, text, options FROM questions WHERE subject=? AND chapter=? AND tpl_id IS NULL AND passage_id IS NULL AND ${AD_Q_OK_SQL()}`, q.subject, q.chapter));
    const words = DUPES.qWords(q.text, q.options), li = adIdx(lvl);
    const okLevel = c => { const d = li - adIdx(levelOf(c.difficulty)); return d === 0 || d === 1; };
    const fresh = poolCache.get(ck).filter(c => !used.has(c.id) && !h.seen.has(c.id) && !h.rightIds.has(c.id) && SIM_TYPE(c.qtype) === SIM_TYPE(q.qtype));
    const rank = L => L.map(c => ({ c, s: simScore(words, DUPES.qWords(c.text, c.options)) })).filter(x => x.s < 0.9).sort((a, b) => b.s - a.s).map(x => x.c);
    let pick = rank(fresh.filter(c => c.topic === q.topic && okLevel(c)));
    if (pick.length < per) pick = pick.concat(rank(fresh.filter(c => c.topic === q.topic && !okLevel(c) && !pick.includes(c))));
    if (pick.length < per) pick = pick.concat(rank(fresh.filter(c => c.topic !== q.topic && okLevel(c) && !pick.includes(c))));
    for (const c of pick.slice(0, per)) { used.add(c.id); plan.push({ id: c.id, k: adKey(q.subject, q.chapter, c.topic), level: levelOf(c.difficulty), from }); }
    // nothing in the bank: a generator on that subtopic
    for (let i = Math.min(pick.length, per); i < per; i++) {
      const g = await qa("SELECT id, difficulty FROM templates WHERE COALESCE(hidden,0)=0 AND lower(subject)=lower(?) AND chapter=? AND COALESCE(topic,'')=? AND qtype IN ('single','integer','decimal')", q.subject, q.chapter, q.topic);
      if (!g.length) break;
      const near = g.sort((x, y) => Math.abs(adIdx(levelOf(x.difficulty)) - li) - Math.abs(adIdx(levelOf(y.difficulty)) - li))[0];
      plan.push({ tpl: near.id, k, level: levelOf(near.difficulty), from });
    }
  }
  return plan;
}
async function startPlanned(studentId, plan, title) {
  if (!plan.length) bad("No similar questions are in the bank for these yet.");
  const scopes = [...new Map(plan.map(x => { const c = adSplit(x.k); return [`${c.subject}|${c.chapter}`, { subject: c.subject, chapter: c.chapter }]; })).values()];
  const st = { v: 1, target: plan.length, scopes, lv: {}, log: [], retry: [], active: [], dead: [], cur: null, eb: [], plan, kind2: "similar" };
  const p = { qids: "[]" };
  if (!(await adServe(p, st, studentId))) bad("No similar questions are in the bank for these yet.");
  return insert("INSERT INTO practice (student_id, created_at, title, qids, kind, adapt) VALUES (?,?,?,?,?,?)", studentId, Date.now(), title.slice(0, 160), p.qids, "adaptive", JSON.stringify(st));
}
// "Practise similar" on one mistake: 3 questions like it
app.post("/api/my/similar", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const qid = Number((req.body || {}).qid), mkey = str((req.body || {}).mkey, 60) || `q${qid}`;
  const q = qid && await q1(`SELECT id, chapter FROM questions WHERE id=? AND ${NOT_UPCOMING_SQL()}`, qid);
  if (!q) bad("This question can't be practised.");
  const plan = await planSimilar(req.user.id, [{ qid, mkey }], 3, await adHistory(req.user.id));
  const n = plan.length;
  return { id: await startPlanned(req.user.id, plan, `Similar to a mistake · ${q.chapter || "practice"}`), questions: n };
}));
// "Fix my weak spots": 15 questions from the 3 weakest chapters, mostly their weakest subtopics, easier ones first
app.post("/api/my/fix-weak", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const att = await myAttempts(req.user.id), prof = mistakeProfile(att).filter(c => c.tone !== "new");
  let weak = prof.filter(c => c.tone === "bad" || c.verdict.startsWith("Good at JEE Main"));
  if (!weak.length) weak = prof.filter(c => c.tone === "mid");
  weak = weak.sort((a, b) => a.pct - b.pct).slice(0, 3);
  if (!weak.length) bad("You don't have weak chapters yet. Answer a few more questions first.");
  const marks = new Map((await qa("SELECT mkey, status FROM mistake_marks WHERE student_id=?", req.user.id)).map(r => [r.mkey, r.status]));
  const sources = [], seen = new Set();
  for (const c of weak) {
    const wt = new Set(c.weak_topics.map(t => t.topic));
    const ms = att.filter(a => a.qid && BAD_RES.has(a.result) && a.subject === c.subject && a.chapter === c.chapter && marks.get(`q${a.qid}`) !== "clarified" && !seen.has(a.qid))
      .sort((a, b) => (wt.has(b.topic) - wt.has(a.topic)) || b.at - a.at);
    let n = 0; for (const m of ms) { if (n >= 5 || seen.has(m.qid)) continue; seen.add(m.qid); sources.push({ qid: m.qid, mkey: `q${m.qid}` }); n++; }
  }
  const h = await adHistory(req.user.id);
  let plan = await planSimilar(req.user.id, sources, 1, h);
  if (plan.length < 15) { const more = await planSimilar(req.user.id, sources, 2, h); for (const x of more) if (plan.length < 15 && !plan.some(y => (y.id && y.id === x.id))) plan.push(x); }
  plan = plan.slice(0, 15).sort((a, b) => adIdx(a.level) - adIdx(b.level));
  const n = plan.length;
  return { id: await startPlanned(req.user.id, plan, `Fix my weak spots · ${weak.map(c => c.chapter).join(", ")}`), questions: n, chapters: weak.map(c => c.chapter) };
}));

// ---- mock tests from the non-PYQ bank, chapters weighted like the real paper
// Pattern: JEE Main 20 single + 5 numerical a subject (75, 3 hours); JEE Advanced 6 single + 6 one-or-more + 6 numerical a subject (54, 3 hours).
// Chapter weights come from how often each chapter appears in that exam's past papers in the bank; equal weights where there are none.
const MOCK_PATTERN = { "JEE Main": [["single", 20], ["integer", 5]], "JEE Advanced": [["single", 6], ["multi", 6], ["integer", 6]] };
app.post("/api/my/mock", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const exam = PYQ_EXAMS.includes((req.body || {}).exam) ? req.body.exam : bad("Choose JEE Main or JEE Advanced.");
  const open = await q1("SELECT COUNT(*) AS n FROM self_tests WHERE student_id=? AND submitted_at IS NULL", req.user.id);
  if (Number(open.n) >= 10) bad("Finish or submit your unfinished tests first (10 are open).");
  const lv = exam === "JEE Main" ? "difficulty IN ('L1','L2','L3')" : "difficulty IN ('L4','L5')";
  const pool = await qa(`SELECT id, subject, chapter, qtype FROM questions WHERE bank='main' AND ${lv} AND year IS NULL AND COALESCE(exam,'')='' AND COALESCE(paper,'')=''
      AND COALESCE(hidden,0)=0 AND tpl_id IS NULL AND passage_id IS NULL AND answer != '' AND qtype IN ('single','multi','integer','decimal') AND COALESCE(chapter,'') != '' AND ${NOT_UPCOMING_SQL()}`);
  const weightRows = await qa("SELECT subject, chapter, COUNT(*) AS n FROM questions WHERE exam=? AND COALESCE(hidden,0)=0 AND COALESCE(chapter,'') != '' GROUP BY subject, chapter", exam);
  const W = new Map(weightRows.map(r => [`${subjUp(r.subject)}|${r.chapter}`, Number(r.n)]));
  const had = new Set((await qa("SELECT qmap FROM self_tests WHERE student_id=? AND kind='mock' ORDER BY id DESC LIMIT 20", req.user.id)).flatMap(r => Object.values(JSON.parse(r.qmap || "{}")).map(Number)));
  const shuffle = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(x => x[1]);
  const fresh = list => [...shuffle(list.filter(q => !had.has(Number(q.id)))), ...shuffle(list.filter(q => had.has(Number(q.id))))];
  const kindOf = q => (q.qtype === "decimal" ? "integer" : q.qtype);
  const sections = [], qmap = {}, picked = new Set(); let qno = 0;
  for (const subj of ["PHYSICS", "CHEMISTRY", "MATHEMATICS"]) {
    const mine = pool.filter(q => subjUp(q.subject) === subj);
    if (!mine.length) continue;
    for (const [kind, want] of MOCK_PATTERN[exam]) {
      const ofKind = mine.filter(q => kindOf(q) === kind && !picked.has(q.id));
      if (!ofKind.length) continue;
      // share the questions out over the chapters by weight (largest remainder), only chapters that have questions of this kind
      const chs = [...new Set(ofKind.map(q => q.chapter))];
      const w = chs.map(c => W.get(`${subj}|${c}`) || 0), tot = w.reduce((a, b) => a + b, 0) || 0;
      const share = chs.map((c, i) => (tot ? (w[i] / tot) * want : want / chs.length));
      const n = share.map(Math.floor); let left = want - n.reduce((a, b) => a + b, 0);
      share.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { n[i]++; left--; } });
      const take = [];
      chs.forEach((c, i) => take.push(...fresh(ofKind.filter(q => q.chapter === c)).slice(0, n[i])));
      if (take.length < want) take.push(...fresh(ofKind.filter(q => !take.includes(q))).slice(0, want - take.length));   // a chapter with too few: fill from the others
      if (!take.length) continue;
      const qt = kind === "integer" ? "decimal" : kind;   // numerical answers may have decimals
      sections.push(OMR.section(`${subj[0] + subj.slice(1).toLowerCase()} - ${QT_NAME[qt]}`, subj, qt, take.length, Object.assign({}, SELF_MARKS[exam][qt])));
      for (const q of take) { picked.add(q.id); qmap[++qno] = q.id; }
    }
  }
  if (qno < 10) bad(`There aren't enough ${exam}-level practice questions in the bank yet for a mock test.`);
  const full = MOCK_PATTERN[exam].reduce((a, [, n]) => a + n, 0) * 3, duration = qno >= full ? 180 : Math.max(20, Math.round((qno * 180) / full / 5) * 5);
  const title = `${exam} mock test`;
  const id = await insert(`INSERT INTO self_tests (student_id, kind, title, exam, layout, qmap, duration, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    req.user.id, "mock", title, exam, JSON.stringify({ id: "SELF", title, sections }), JSON.stringify(qmap), duration, Date.now());
  return { id, questions: qno, duration };
}));

// ------------------------------------------------------------------ generators: concept readiness and the error bank
// Every generator is one concept. A student's answers to any version of it, in tests and in practice, show how well they know it.
const DAY = 864e5;
const okRes = r => r === "correct" || r === "bonus";
// "Ex-1 I A-2 – Third law – force by B on A" -> "Third law – force by B on A"; a title without a question code stays whole
const conceptName = t => { const s = String(t || ""), parts = s.split(" – ");
  return parts.length > 1 && /\d/.test(parts[0]) && parts[0].trim().split(/\s+/).length <= 4 ? parts.slice(1).join(" – ") : s; };
// every answer the students gave on a generator version, oldest first: { student_id, tpl_id, ok, at, origin, vals }
async function genEvents(studentIds, published) {
  if (!studentIds.length) return [];
  const want = new Set(studentIds.map(Number)), out = [];
  const tests = await qa(`SELECT t.* FROM tests t WHERE ${published ? "t.published=1 AND " : ""}EXISTS (SELECT 1 FROM results r WHERE r.test_id=t.id AND ${inList("r.student_id", studentIds)})
                          AND EXISTS (SELECT 1 FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=t.id AND q.tpl_id IS NOT NULL)`);
  for (const t of tests) {
    const linked = new Map((await qa(`SELECT tq.qno, q.tpl_id, q.tpl_vals, COALESCE(q.tpl_form,0) AS tpl_form FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=? AND q.tpl_id IS NOT NULL`, t.id)).map(r => [r.qno, r]));
    const at = Date.parse(t.test_date || "") || Date.parse(String(t.created_at || "").replace(" ", "T") + "Z") || 0;
    const mineRes = await qa(`SELECT student_id, answers FROM results WHERE test_id=? AND ${inList("student_id", [...want])}`, t.id);
    for (const r of mineRes) {
      const s = { student_id: r.student_id, detail: markOne(t, r.answers).detail };
      for (const d of s.detail) {
        const q = linked.get(d.q);
        if (!q || ["dropped", "nokey", "badkey", "extra"].includes(d.result)) continue;
        out.push({ student_id: Number(s.student_id), tpl_id: q.tpl_id, ok: okRes(d.result), at, origin: `t${t.id}.${d.q}`, vals: q.tpl_vals || "", form: Number(q.tpl_form) || 0 });
      }
    }
  }
  // fixed practice counts once submitted; adaptive practice counts answer by answer
  const prs = await qa(`SELECT id, student_id, qids, answers, submitted_at, COALESCE(kind,'') AS kind, adapt FROM practice WHERE ${inList("student_id", studentIds)} AND (submitted_at IS NOT NULL OR kind='adaptive')`);
  const ids = [...new Set(prs.flatMap(p => JSON.parse(p.qids)))];
  const qs = new Map();
  for (let i = 0; i < ids.length; i += 500)
    for (const q of await qa(`SELECT id, qtype, answer, tpl_id, tpl_vals, COALESCE(tpl_form,0) AS tpl_form FROM questions WHERE ${inList("id", ids.slice(i, i + 500))} AND tpl_id IS NOT NULL`)) qs.set(q.id, q);
  for (const p of prs) {
    if (p.kind === "adaptive") {
      for (const l of adState(p).log || []) { const q = qs.get(l.id); if (!q) continue;
        out.push({ student_id: Number(p.student_id), tpl_id: q.tpl_id, ok: l.r === "correct", at: Number(l.at), origin: `p${p.id}.${l.id}`, vals: q.tpl_vals || "", form: Number(q.tpl_form) || 0 }); }
      continue;
    }
    const a = JSON.parse(p.answers || "{}");
    for (const id of JSON.parse(p.qids)) {
      const q = qs.get(id); if (!q) continue;
      out.push({ student_id: Number(p.student_id), tpl_id: q.tpl_id, ok: practiceMark(q, a[id]) === "correct", at: Number(p.submitted_at), origin: `p${p.id}.${id}`, vals: q.tpl_vals || "", form: Number(q.tpl_form) || 0 });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
// one concept for one student: last answer wrong = weak; last two right = mastered; otherwise learning
function conceptStatus(evs) {
  if (!evs || !evs.length) return "new";
  const last = evs[evs.length - 1], prev = evs[evs.length - 2];
  return !last.ok ? "weak" : prev && prev.ok ? "mastered" : "learning";
}
const readinessPct = c => (c.total ? Math.round(((c.mastered + c.learning * 0.5) / c.total) * 100) : 0);
async function liveTemplates() {
  return qa("SELECT id, title, subject, chapter, topic FROM templates WHERE COALESCE(hidden,0)=0 AND chapter != '' ORDER BY subject, chapter, id");
}
// for one student: chapter by chapter, each concept's status
async function studentReadiness(studentId) {
  const tpls = await liveTemplates(), evs = await genEvents([studentId], true);
  const byTpl = new Map(); for (const e of evs) { if (!byTpl.has(e.tpl_id)) byTpl.set(e.tpl_id, []); byTpl.get(e.tpl_id).push(e); }
  const ch = new Map();
  for (const t of tpls) {
    const k = `${t.subject}|${t.chapter}`;
    if (!ch.has(k)) ch.set(k, { subject: t.subject, chapter: t.chapter, total: 0, mastered: 0, learning: 0, weak: 0, new: 0, concepts: [] });
    const c = ch.get(k), e = byTpl.get(t.id) || [], st = conceptStatus(e);
    c.total++; c[st]++;
    c.concepts.push({ id: t.id, name: conceptName(t.title), topic: t.topic || "", status: st, tries: e.length, right: e.filter(x => x.ok).length });
  }
  const chapters = [...ch.values()].map(c => ({ ...c, tried: c.total - c.new, readiness: readinessPct(c) }));
  return { chapters: chapters.filter(c => c.tried).sort((a, b) => a.readiness - b.readiness), untouched: chapters.filter(c => !c.tried).map(c => ({ subject: c.subject, chapter: c.chapter, total: c.total })) };
}
app.get("/api/my/readiness", auth, wrap(async req => { if (req.user.role !== "student") forbid(); return studentReadiness(req.user.id); }));

// for teachers: one batch, chapter by chapter, or one chapter concept by concept and student by student
app.get("/api/readiness", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user), batchId = Number(req.query.batch_id);
  const b = batchId && await q1("SELECT id, name, campus_id FROM batches WHERE id=?", batchId);
  if (!b || !inScope(scope, b.campus_id)) bad("Choose a batch.");
  const students = await qa("SELECT id, name, roll FROM users WHERE role='student' AND active=1 AND batch_id=? ORDER BY roll, name", b.id);
  const tpls = await liveTemplates(), evs = await genEvents(students.map(s => s.id), false);
  const ev = new Map(); for (const e of evs) { const k = `${e.student_id}|${e.tpl_id}`; if (!ev.has(k)) ev.set(k, []); ev.get(k).push(e); }
  const status = (sid, tid) => conceptStatus(ev.get(`${sid}|${tid}`));
  const subject = String(req.query.subject || ""), chapter = String(req.query.chapter || "");
  if (!chapter) {
    const ch = new Map();
    for (const t of tpls) { const k = `${t.subject}|${t.chapter}`; if (!ch.has(k)) ch.set(k, { subject: t.subject, chapter: t.chapter, tpls: [] }); ch.get(k).tpls.push(t); }
    const rows = [...ch.values()].map(c => {
      let tried = 0, sum = 0, weak = 0, mastered = 0, answers = 0;
      for (const s of students) {
        const n = { total: c.tpls.length, mastered: 0, learning: 0, weak: 0, new: 0 };
        for (const t of c.tpls) { const st = status(s.id, t.id); n[st]++; answers += (ev.get(`${s.id}|${t.id}`) || []).length; }
        if (n.new < n.total) { tried++; sum += readinessPct(n); }
        weak += n.weak; mastered += n.mastered;
      }
      return { subject: c.subject, chapter: c.chapter, concepts: c.tpls.length, students_tried: tried, avg_readiness: tried ? Math.round(sum / tried) : 0, weak, mastered, answers };
    });
    return { batch: b, students: students.length, chapters: rows.sort((x, y) => (y.answers > 0) - (x.answers > 0) || x.chapter.localeCompare(y.chapter)) };
  }
  const list = tpls.filter(t => t.chapter === chapter && (!subject || t.subject === subject));
  const concepts = list.map(t => { const n = { mastered: 0, learning: 0, weak: 0, new: 0 }; for (const s of students) n[status(s.id, t.id)]++;
    return { id: t.id, name: conceptName(t.title), topic: t.topic || "", ...n }; });
  const rows = students.map(s => {
    const n = { total: list.length, mastered: 0, learning: 0, weak: 0, new: 0 }, cells = list.map(t => { const st = status(s.id, t.id); n[st]++; return st[0]; }).join("");
    return { id: s.id, name: s.name, roll: s.roll, ...n, readiness: readinessPct(n), cells };   // cells: one letter per concept (m, l, w, n)
  });
  return { batch: b, subject, chapter, concepts, students: rows };
}));

// ---- error bank: a generator question answered wrong comes back the next day with new numbers;
// right twice in a row and it is cleared, a wrong answer brings it back again
async function syncRetries(studentId) {
  const evs = await genEvents([studentId], true), now = Date.now();
  const rows = new Map((await qa("SELECT * FROM retries WHERE student_id=?", studentId)).map(r => [r.tpl_id, r]));
  const changed = new Set();
  for (const e of evs) {
    let r = rows.get(e.tpl_id);
    if (!r) { if (e.ok) continue;
      r = { id: 0, student_id: studentId, tpl_id: e.tpl_id, state: "due", due_at: e.at + DAY, streak: 0, misses: 0, since: e.at, seen: "[]", done: "[]" }; rows.set(e.tpl_id, r); }
    const done = new Set(JSON.parse(r.done)); if (done.has(e.origin) || e.at < r.since) continue;
    done.add(e.origin); r.done = JSON.stringify([...done].slice(-200));
    const seen = new Set(JSON.parse(r.seen)); if (e.vals) seen.add(e.vals); r.seen = JSON.stringify([...seen].slice(-200));
    if (!e.ok) { r.misses++; r.streak = 0; r.state = "due"; r.due_at = e.at + DAY; }
    else if (r.state === "due") { r.streak++; if (r.streak >= 2) r.state = "mastered"; else r.due_at = e.at + 3 * DAY; }
    changed.add(e.tpl_id);
  }
  // forms of each generator this student has met, and the form of their last wrong answer (not stored: worked out each time)
  for (const r of rows.values()) { r.formSeen = {}; r.wrongForm = null; }
  for (const e of evs) { const r = rows.get(e.tpl_id); if (!r) continue; r.formSeen[e.form || 0] = (r.formSeen[e.form || 0] || 0) + 1; if (!e.ok) r.wrongForm = e.form || 0; }
  for (const k of changed) {
    const r = rows.get(k);
    if (r.id) await run("UPDATE retries SET state=?, due_at=?, streak=?, misses=?, seen=?, done=?, updated_at=? WHERE id=?", r.state, r.due_at, r.streak, r.misses, r.seen, r.done, now, r.id);
    else r.id = await insert("INSERT INTO retries (student_id, tpl_id, state, due_at, streak, misses, since, seen, done, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      studentId, r.tpl_id, r.state, r.due_at, r.streak, r.misses, r.since, r.seen, r.done, now);
  }
  return [...rows.values()].filter(r => r.id);
}
app.get("/api/my/retries", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const rows = await syncRetries(req.user.id), now = Date.now();
  const tpls = new Map((await qa(`SELECT id, title, subject, chapter, topic FROM templates WHERE ${inList("id", rows.map(r => r.tpl_id))}`)).map(t => [t.id, t]));
  const items = rows.filter(r => tpls.has(r.tpl_id)).map(r => { const t = tpls.get(r.tpl_id);
    return { tpl_id: r.tpl_id, name: conceptName(t.title), subject: t.subject, chapter: t.chapter, topic: t.topic || "", state: r.state === "mastered" ? "cleared" : r.due_at <= now ? "due" : "later",
      due_at: Number(r.due_at), misses: r.misses, streak: r.streak }; }).sort((a, b) => a.due_at - b.due_at);
  return { now, items, due: items.filter(i => i.state === "due").length, later: items.filter(i => i.state === "later").length, cleared: items.filter(i => i.state === "cleared").length };
}));
// a practice test of everything due, each with numbers the student has not met before
app.post("/api/my/retries/practice", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const now = Date.now();
  // a retry already started today and not submitted is opened again, not made a second time
  const open = await q1("SELECT id FROM practice WHERE student_id=? AND kind='retry' AND submitted_at IS NULL AND created_at > ? ORDER BY id DESC", req.user.id, now - DAY);
  if (open) return { id: open.id, reopened: true };
  const due = (await syncRetries(req.user.id)).filter(r => r.state === "due" && r.due_at <= now).sort((a, b) => a.due_at - b.due_at).slice(0, 20);
  if (!due.length) bad("Nothing is due for retry right now.");
  const qids = [];
  for (const r of due) {
    const t = await q1("SELECT * FROM templates WHERE id=? AND COALESCE(hidden,0)=0", r.tpl_id); if (!t) continue;
    const seen = new Set(JSON.parse(r.seen));
    // an existing version not met before and not in a paper that is still to be written; otherwise make a fresh one
    const T = tplOut(t), nForms = TPL.formsOf(T.spec).length;
    // forms: the one met least comes first, and the one got wrong last time comes after the others
    const rank = f => (Number(r.formSeen && r.formSeen[f]) || 0) + (nForms > 1 && f === r.wrongForm ? 0.5 : 0);
    const pool = (await qa(`SELECT q.id, q.tpl_vals, COALESCE(q.tpl_form,0) AS f FROM questions q WHERE q.tpl_id=? AND COALESCE(q.hidden,0)=0
                              AND NOT EXISTS (SELECT 1 FROM test_questions tq JOIN tests x ON x.id=tq.test_id WHERE tq.question_id=q.id AND ${heldX()})`, t.id))
      .filter(q => !seen.has(q.tpl_vals) && Number(q.f) < nForms);
    let v = null;
    try { v = TPL.make(T.spec, { avoid: seen, formSeen: r.formSeen, preferNot: r.wrongForm }); } catch (e) { v = null; }
    // an existing version is used first, unless only a new one can give a better form
    if (pool.length) {
      const best = Math.min(...pool.map(q => rank(Number(q.f))));
      if (!v || best <= rank(v.form)) { const top = pool.filter(q => rank(Number(q.f)) === best); qids.push(top[Math.floor(Math.random() * top.length)].id); continue; }
    }
    if (!v) continue;
    qids.push(await genCopy(T, v, null, true));
  }
  if (!qids.length) bad("These questions can't be made right now.");
  return { id: await insert("INSERT INTO practice (student_id, created_at, title, qids, kind) VALUES (?,?,?,?,?)", req.user.id, now, "Error bank – retry with new numbers", JSON.stringify(qids.sort(() => Math.random() - 0.5)), "retry") };
}));

// ------------------------------------------------------------------ health, backup, dashboard counts
// ------------------------------------------------------------------ year plan: calendar, teaching plan, exams and syllabus for each batch type
// A plan belongs to a batch type (all JB batches share one plan) or to a batch made without a type.
// Every admin sees the plans of their own batches and can tick chapters their batches have finished; only the central team changes a plan.
const PLAN = require("./planner");
const planErr = fn => { try { return fn(); } catch (e) { if (e && e.status === 400) bad(e.message); throw e; } };
async function planTargets(user) {
  const scope = await campusScope(user);
  const batches = await qa(`SELECT b.id, b.name, b.level, b.year, b.type_id, b.campus_id, c.name AS campus FROM batches b JOIN campuses c ON c.id=b.campus_id
    WHERE ${inList("b.campus_id", scope)} ORDER BY b.name`);
  const types = await qa("SELECT id, code, name, level FROM batch_types ORDER BY code");
  const plans = new Map((await qa("SELECT scope, updated_at FROM year_plans")).map(r => [r.scope, r.updated_at]));
  const out = [];
  for (const t of types) {
    const bs = batches.filter(b => b.type_id === t.id);
    if (!bs.length && user.role !== "central") continue;
    out.push({ key: "t" + t.id, kind: "type", code: t.code, name: t.name || "", level: t.level, batches: bs.map(b => ({ id: b.id, name: b.name, campus: b.campus })), has_plan: plans.has("t" + t.id), updated_at: plans.get("t" + t.id) || null });
  }
  for (const b of batches.filter(b => !b.type_id && !/^passed out/i.test(b.year || "")))
    out.push({ key: "b" + b.id, kind: "batch", code: b.name, name: b.campus, level: b.level, batches: [{ id: b.id, name: b.name, campus: b.campus }], has_plan: plans.has("b" + b.id), updated_at: plans.get("b" + b.id) || null });
  return out;
}
async function planTarget(user, key) {
  if (!/^[tb]\d+$/.test(String(key))) bad("Unknown plan.");
  return (await planTargets(user)).find(t => t.key === key) || forbid("This batch is not one of yours.");
}
app.get("/api/plans", auth, admin, wrap(async req => planTargets(req.user)));
app.get("/api/plans/:key", auth, admin, wrap(async req => {
  const t = await planTarget(req.user, req.params.key);
  const row = await q1("SELECT data, updated_at, updated_by FROM year_plans WHERE scope=?", t.key);
  let plan = null; if (row) { try { plan = JSON.parse(row.data); } catch (e) { plan = null; } }
  const who = row && row.updated_by ? await q1("SELECT name, username FROM users WHERE id=?", row.updated_by) : null;
  const ids = t.batches.map(b => b.id);
  const progress = {};
  for (const r of await qa(`SELECT batch_id, subject, chapter, done_on FROM plan_progress WHERE ${inList("batch_id", ids)}`))
    (progress[r.batch_id] = progress[r.batch_id] || {})[r.subject + "|" + r.chapter] = r.done_on;
  // the portal's own tests for these batches, with the chapters their linked questions come from
  const tests = await qa(`SELECT DISTINCT t.id, t.code, t.name, t.test_date, t.published FROM tests t JOIN test_batches tb ON tb.test_id=t.id
    WHERE ${inList("tb.batch_id", ids)} AND COALESCE(t.test_date,'')<>'' ORDER BY t.test_date`);
  for (const x of tests) {
    x.batches = (await qa(`SELECT batch_id FROM test_batches WHERE test_id=? AND ${inList("batch_id", ids)}`, x.id)).map(r => r.batch_id);
    x.chapters = (await qa("SELECT DISTINCT q.subject, q.chapter FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=? AND COALESCE(q.chapter,'')<>'' ORDER BY q.subject, q.chapter", x.id)).map(r => [r.subject, r.chapter]);
  }
  const syl = await getSyllabus();
  const syllabus = {}; for (const [s, list] of Object.entries(syl)) syllabus[s] = list.map(c => ({ chapter: c.chapter, topics: c.topics.slice() }));
  const class12 = PLAN.CLASS12_FROM;
  const picks = {}; for (const [s, list] of Object.entries(syl)) picks[s] = PLAN.chaptersFor(t.level, s, list).map(c => c.chapter);   // the class's chapters, ticked on the starting form
  return { target: t, plan, picks, updated_at: row ? row.updated_at : null, updated_by: who ? who.name || who.username : "", progress, tests, syllabus, class12, can_edit: req.user.role === "central" };
}));
app.put("/api/plans/:key", auth, central, wrap(async req => {
  const t = await planTarget(req.user, req.params.key), b = req.body || {};
  const plan = planErr(() => PLAN.cleanPlan(b.plan));
  const row = await q1("SELECT id, updated_at FROM year_plans WHERE scope=?", t.key), now = Date.now();
  // someone else saved since this page was opened: don't overwrite their change
  if (row && b.base !== undefined && Number(b.base || 0) !== Number(row.updated_at || 0)) throw new HttpError(409, "Someone else changed this plan a moment ago. Open the page again to see their change, then make yours.");
  if (row) await run("UPDATE year_plans SET data=?, updated_by=?, updated_at=? WHERE id=?", JSON.stringify(plan), req.user.id, now, row.id);
  else await insert("INSERT INTO year_plans (scope, data, updated_by, updated_at) VALUES (?,?,?,?)", t.key, JSON.stringify(plan), req.user.id, now);
  if (!row || b.log) await audit(req, row ? "Changed year plan" : "Made year plan", `${t.code}${b.log ? ": " + str(b.log, 120) : ""}`);
  return { ok: true, plan, updated_at: now };
}));
app.post("/api/plans/:key/draft", auth, central, wrap(async req => {
  const t = await planTarget(req.user, req.params.key);
  const syl = await getSyllabus();
  return { plan: planErr(() => PLAN.draftPlan({ ...(req.body || {}), level: t.level }, syl)) };
}));
app.post("/api/plans/:key/shift", auth, central, wrap(async req => {
  const t = await planTarget(req.user, req.params.key), b = req.body || {};
  const row = (await q1("SELECT id, data, updated_at FROM year_plans WHERE scope=?", t.key)) || bad("Save the plan first.");
  if (b.base !== undefined && Number(b.base || 0) !== Number(row.updated_at || 0)) throw new HttpError(409, "Someone else changed this plan a moment ago. Open the page again first.");
  const plan = planErr(() => PLAN.shiftPlan(JSON.parse(row.data), b.from, Math.round(Number(b.days))));
  const now = Date.now();
  await run("UPDATE year_plans SET data=?, updated_by=?, updated_at=? WHERE id=?", JSON.stringify(plan), req.user.id, now, row.id);
  await audit(req, "Moved year plan dates", `${t.code}: from ${b.from} by ${Math.round(Number(b.days))} days`);
  return { ok: true, plan, updated_at: now };
}));
app.delete("/api/plans/:key", auth, central, wrap(async req => {
  const t = await planTarget(req.user, req.params.key);
  await run("DELETE FROM year_plans WHERE scope=?", t.key); await audit(req, "Removed year plan", t.code); return { ok: true };
}));
// a batch finished a chapter (or the tick is taken back): any admin of that batch
app.put("/api/plan-progress", auth, admin, wrap(async req => {
  const b = req.body || {}, scope = await campusScope(req.user);
  const batch = (await q1("SELECT id, campus_id FROM batches WHERE id=?", b.batch_id)) || bad("Unknown batch.");
  if (!inScope(scope, batch.campus_id)) forbid("This batch is not one of yours.");
  const subject = str(b.subject, 40) || bad("Subject is needed."), chapter = str(b.chapter, 120) || bad("Chapter is needed.");
  await run("DELETE FROM plan_progress WHERE batch_id=? AND subject=? AND chapter=?", batch.id, subject, chapter);
  if (b.done_on) {
    if (!PLAN.isDate(b.done_on)) bad("Give the date it was finished.");
    await run("INSERT INTO plan_progress (batch_id, subject, chapter, done_on, marked_by) VALUES (?,?,?,?,?)", batch.id, subject, chapter, b.done_on, req.user.id);
  }
  return { ok: true };
}));

// ------------------------------------------------------------------ the student's planner: their batch's Year plan, the DPPs sent to it, upcoming tests
// A DPP or revision DPP made for a Year plan goes to every student of that plan's batches by itself, from its date on (no date: at once).
async function myPlanKey(user) {
  const b = user.batch_id ? await q1("SELECT b.id, b.name, b.type_id, c.name AS campus FROM batches b JOIN campuses c ON c.id=b.campus_id WHERE b.id=?", user.batch_id) : null;
  return b ? { batch: b, key: b.type_id ? "t" + b.type_id : "b" + b.id } : { batch: null, key: "" };
}
const DPP_SEEN = "kind IN ('dpp','revision')";
async function myDpps(user, key) {
  if (!key) return [];
  const today = todayIST();
  const rows = await qa(`SELECT id, kind, title, code, subject, for_date, minutes, topics, items, created_at FROM materials WHERE plan_key=? AND ${DPP_SEEN} AND (for_date='' OR for_date<=?)`, key, today);
  const att = new Map((await qa("SELECT material_id, started_at, submitted_at, score, max FROM dpp_attempts WHERE student_id=?", user.id)).map(a => [Number(a.material_id), a]));
  const day = r => r.for_date || new Date(Number(r.created_at || 0) + 5.5 * 3600e3).toISOString().slice(0, 10);
  rows.sort((a, b) => day(b).localeCompare(day(a)) || b.id - a.id);
  return rows.slice(0, 400).map(r => { let n = 0; try { n = JSON.parse(r.items || "[]").length; } catch (e) { /* 0 */ }
    const a = att.get(Number(r.id));
    return { id: r.id, kind: r.kind, title: r.title, code: r.code, subject: r.subject, for_date: r.for_date, day: day(r), minutes: r.minutes, topics: r.topics, count: n,
      status: a && a.submitted_at ? "done" : a ? "started" : "new", score: a && a.submitted_at ? a.score : null, max: a && a.submitted_at ? a.max : null }; });
}
app.get("/api/my/planner", auth, wrap(async req => {
  if (req.user.role !== "student") forbid();
  const today = todayIST(), { batch, key } = await myPlanKey(req.user);
  let plan = null;
  if (key) { const row = await q1("SELECT data FROM year_plans WHERE scope=?", key); if (row) { try { plan = JSON.parse(row.data); } catch (e) { plan = null; } } }
  let days = {}, holidays = [];
  if (plan) {
    // what is taught each day (a chapter's own day list from the Year plan page where there is one)
    const dm = PLAN.dayMap(plan, await getSyllabus()); days = dm.days; holidays = dm.holidays;
    const done = {};
    if (batch) for (const r of await qa("SELECT subject, chapter, done_on FROM plan_progress WHERE batch_id=?", batch.id)) done[r.subject + "|" + r.chapter] = r.done_on;
    plan.chapters = (plan.chapters || []).map(c => ({ s: c.s, c: c.c, from: c.from, to: c.to, done_on: done[c.s + "|" + c.c] || null }));
    delete plan.note;
  }
  // the institute's tests for this batch, from today on, with the chapters their questions come from
  const tests = batch ? await qa(`SELECT t.id, t.code, t.name, t.test_date, COALESCE(t.mode,'omr') AS mode, t.opens_at, t.closes_at, t.duration FROM tests t JOIN test_batches tb ON tb.test_id=t.id
      WHERE tb.batch_id=? AND COALESCE(t.test_date,'')>=? ORDER BY t.test_date, t.id LIMIT 60`, batch.id, today) : [];
  for (const t of tests) t.chapters = (await qa("SELECT DISTINCT q.subject, q.chapter FROM test_questions tq JOIN questions q ON q.id=tq.question_id WHERE tq.test_id=? AND COALESCE(q.chapter,'')<>'' ORDER BY q.subject, q.chapter", t.id)).map(r => [r.subject, r.chapter]);
  return { today, batch: batch ? { name: batch.name, campus: batch.campus } : null, plan, days, holidays, tests, dpps: await myDpps(req.user, key) };
}));
// a DPP's marking, question by question: +4 right; a wrong single or one-or-more-correct answer −1; numerical answers lose nothing
const dppLetters = v => [...new Set(String(v || "").toUpperCase().replace(/[^A-D]/g, ""))].sort().join("");
function dppMark(q, a) {
  const v = String(a == null ? "" : a).trim().toUpperCase();
  if (!v) return "blank";
  const key = String(q.answer == null ? "" : q.answer).trim().toUpperCase();
  if (!key) return "blank";
  if (q.qtype === "single") return dppLetters(v).slice(0, 1) === dppLetters(key).slice(0, 1) ? "correct" : "wrong";
  if (q.qtype === "multi") return dppLetters(v) === dppLetters(key) ? "correct" : "wrong";
  const x = Number(v);
  if (!Number.isFinite(x)) return "wrong";
  const range = key.split(/\s*(?::|\bto\b)\s*/i).map(Number);
  if (range.length === 2 && range.every(Number.isFinite)) return x >= Math.min(...range) - 1e-9 && x <= Math.max(...range) + 1e-9 ? "correct" : "wrong";
  const y = Number(key);
  return Number.isFinite(y) && Math.abs(x - y) <= (q.qtype === "integer" ? 1e-9 : Math.max(0.01, Math.abs(y) * 0.001)) ? "correct" : "wrong";
}
const dppPoints = (q, r) => (r === "correct" ? 4 : r === "wrong" && (q.qtype === "single" || q.qtype === "multi") ? -1 : 0);
async function myDpp(req) {
  if (req.user.role !== "student") forbid();
  const { key } = await myPlanKey(req.user);
  const m = key ? await q1(`SELECT * FROM materials WHERE id=? AND plan_key=? AND ${DPP_SEEN}`, Number(req.params.id), key) : null;
  if (!m || (m.for_date && m.for_date > todayIST())) throw new HttpError(404, "This DPP isn't available to you.");
  const att = await q1("SELECT * FROM dpp_attempts WHERE material_id=? AND student_id=?", m.id, req.user.id);
  const paper = await mtPaper(m);
  // each question with its section's name, in the order they print
  let si = 0, left = paper.sections.length ? paper.sections[0].count : 0;
  const qs = paper.questions.map(q => { while (left <= 0 && si < paper.sections.length - 1) left = paper.sections[++si].count; left--; return { ...q, section: (paper.sections[si] || {}).name || "" }; });
  return { m, att, qs };
}
const cleanDppAnswers = (raw, qs) => Object.fromEntries(qs.filter(q => !q.missing).map(q => {
  let v = String((raw || {})[q.qno] == null ? "" : raw[q.qno]).trim().toUpperCase().slice(0, 12);
  v = q.qtype === "single" ? dppLetters(v).slice(0, 1) : q.qtype === "multi" ? dppLetters(v) : v.replace(/[^0-9.\-]/g, "");
  return [String(q.qno), v];
}).filter(([, v]) => v));
app.get("/api/my/dpp/:id", auth, wrap(async req => {
  const { m, att, qs } = await myDpp(req), done = !!(att && att.submitted_at), answers = att ? parseJ(att.answers, {}) : {};
  return { id: m.id, kind: m.kind, title: m.title, code: m.code, subject: m.subject, for_date: m.for_date, minutes: m.minutes, topics: m.topics,
    started_at: att ? att.started_at : null, submitted_at: done ? att.submitted_at : null, score: done ? att.score : null, max: done ? att.max : null,
    n_right: done ? att.n_right : null, n_wrong: done ? att.n_wrong : null, answers,
    questions: qs.map(q => ({ no: q.qno, section: q.section, missing: !!q.missing, subject: q.subject || "", chapter: q.chapter || "", topic: q.topic || "", qtype: q.qtype || "single",
      level: q.difficulty || "", text: q.text || "", image: q.image || "", options: q.options || [], fmt: q.fmt || "",
      ...(done ? { answer: q.answer == null ? "" : String(q.answer), solution: q.solution || "", result: q.missing ? "blank" : dppMark(q, answers[q.qno]) } : {}) })) };
}));
app.put("/api/my/dpp/:id", auth, wrap(async req => {
  const { m, att, qs } = await myDpp(req);
  if (att && att.submitted_at) bad("This DPP is already submitted.");
  const a = JSON.stringify(cleanDppAnswers((req.body || {}).answers, qs));
  await run(`INSERT INTO dpp_attempts (material_id, student_id, answers, started_at) VALUES (?,?,?,?)
      ON CONFLICT(material_id, student_id) DO UPDATE SET answers=excluded.answers`, m.id, req.user.id, a, Date.now());
  return { ok: true };
}));
app.post("/api/my/dpp/:id/submit", auth, wrap(async req => {
  const { m, att, qs } = await myDpp(req);
  if (att && att.submitted_at) return { ok: true };
  const answers = cleanDppAnswers((req.body || {}).answers, qs);
  let right = 0, wrong = 0, score = 0, max = 0;
  for (const q of qs) { if (q.missing) continue; max += 4; const r = dppMark(q, answers[q.qno]); if (r === "correct") right++; else if (r === "wrong") wrong++; score += dppPoints(q, r); }
  const now = Date.now();
  await run(`INSERT INTO dpp_attempts (material_id, student_id, answers, started_at, submitted_at, n_right, n_wrong, score, max) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(material_id, student_id) DO UPDATE SET answers=excluded.answers, submitted_at=excluded.submitted_at, n_right=excluded.n_right, n_wrong=excluded.n_wrong, score=excluded.score, max=excluded.max`,
    m.id, req.user.id, JSON.stringify(answers), att ? att.started_at : now, now, right, wrong, score, max);
  return { ok: true };
}));

app.get("/api/health", (req, res) => res.json({ ok: true }));
// the version of the app's screens (the app worker's VERSION), so open pages can tell when an update went live
const APP_VERSION = ((fs.readFileSync(path.join(__dirname, "public", "sw.js"), "utf8").match(/VERSION = "([^"]+)"/) || [])[1]) || "";
app.get("/api/version", (req, res) => res.set("Cache-Control", "no-store").json({ version: APP_VERSION }));
// Central team: download a complete copy of all data
app.get("/api/backup", auth, central, wrap(async (req, res) => {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 13);
  if (db.kind === "sqlite") {
    const tmp = path.join(DATA_DIR, `backup-${crypto.randomBytes(6).toString("hex")}.db`);
    db.backupTo(tmp);
    res.download(tmp, `portal-backup-${stamp}.db`, () => fs.rm(tmp, { force: true }, () => {}));
    return;
  }
  res.set("Content-Disposition", `attachment; filename="portal-backup-${stamp}.json"`);
  res.type("application/json").send(JSON.stringify({ format: "test-portal-backup", version: 1, made_at: new Date().toISOString(), tables: await db.dump() }));
}));
// ---- copying the question bank to another copy of the portal (a personal copy, another institute)
// One file holds the bank only: questions, paragraphs, generators, their pictures, chapter notes and the chapter list.
// Never students, admins, tests or marks. One JSON object a line, written and read a few hundred rows at a time,
// so even a very big bank never sits whole in the server's memory.
const BANK_FILE = "test-portal-question-bank";
app.get("/api/bank-file", auth, central, wrap(async (req, res) => {
  const stamp = new Date().toISOString().slice(0, 10);
  const n = async t => Number((await q1(`SELECT COUNT(*) AS n FROM ${t}`)).n);
  const counts = { questions: await n("questions"), passages: await n("passages"), generators: await n("templates"), pictures: await n("images"), notes: await n("chapter_theory") };
  res.set("Content-Disposition", `attachment; filename="question-bank-${stamp}.tpbank"`);
  res.type("application/x-ndjson");
  const put = o => new Promise(ok => (res.write(JSON.stringify(o) + "\n") ? ok() : res.once("drain", ok)));
  await put({ t: "meta", format: BANK_FILE, version: 1, id: crypto.randomBytes(8).toString("hex"), made_at: new Date().toISOString(), from: await instituteName(), counts });
  const syl = await q1("SELECT value FROM settings WHERE key='syllabus'");
  if (syl) await put({ t: "syllabus", value: syl.value });
  // pictures first: a question that arrives later finds its picture already there
  for (let after = ""; ;) {
    const rows = await qa("SELECT id, type, data FROM images WHERE id>? ORDER BY id LIMIT 40", after);
    if (!rows.length) break;
    for (const r of rows) await put({ t: "picture", row: r });
    after = rows[rows.length - 1].id;
  }
  for (const [t, table] of [["passage", "passages"], ["generator", "templates"], ["question", "questions"]])
    for (let after = 0; ;) {
      const rows = await qa(`SELECT * FROM ${table} WHERE id>? ORDER BY id LIMIT 300`, after);
      if (!rows.length) break;
      for (const r of rows) await put({ t, row: r });
      after = rows[rows.length - 1].id;
    }
  for (const r of await qa("SELECT * FROM chapter_theory")) await put({ t: "notes", row: r });
  await put({ t: "end", counts });
  res.end();
}));
async function instituteName() { try { return ((await q1("SELECT value FROM settings WHERE key='paper.institute'")) || {}).value || ""; } catch (e) { return ""; } }
// loading such a file: the page sends it in parts, in order. Paragraphs and generators get new numbers here;
// the page keeps the old -> new numbers and puts them into the questions it sends after them.
app.post("/api/bank-file", auth, central, wrap(async req => {
  const items = Array.isArray((req.body || {}).items) ? req.body.items : bad("Nothing to load.");
  const out = { passages: {}, generators: {}, added: { questions: 0, passages: 0, generators: 0, pictures: 0, notes: 0 }, skipped: { pictures: 0, notes: 0 }, notes: [] };
  const keep = (table, row, drop = ["id"]) => {
    const cols = tableColumns(table).filter(c => !drop.includes(c) && row[c] !== undefined);
    return { cols, vals: cols.map(c => (c === "created_by" || c === "updated_by" ? req.user.id : row[c])) };
  };
  const ins = (table, k) => `INSERT INTO ${table} (${k.cols.join(", ")}) VALUES (${k.cols.map(() => "?").join(", ")})`;
  await db.tx(async () => {
    for (const it of items) {
      const row = (it && it.row) || {};
      if (!it || typeof it !== "object") continue;
      if (it.t === "meta") {
        if (it.format !== BANK_FILE) bad("This is not a question bank file from the portal.");
        const done = await q1("SELECT value FROM settings WHERE key=?", "bankfile." + it.id);
        if (done && !req.body.again) bad(`This file was already loaded here (${done.value}). Loading it again would add every question a second time.`);
      } else if (it.t === "syllabus") {
        const mine = await q1("SELECT value FROM settings WHERE key='syllabus'");
        const qs = Number((await q1("SELECT COUNT(*) AS n FROM questions")).n);
        if (!mine && !qs) { await run("INSERT INTO settings (key, value) VALUES ('syllabus', ?)", String(it.value || "")); out.notes.push("The chapter list was copied too."); }
        else if (!mine || mine.value !== it.value) out.notes.push("This portal keeps its own chapter list; questions keep their chapter names from the file.");
      } else if (it.t === "picture") {
        if (!/^[0-9a-f]{16,40}$/.test(String(row.id || ""))) continue;
        if (await q1("SELECT id FROM images WHERE id=?", row.id)) { out.skipped.pictures++; continue; }
        await run("INSERT INTO images (id, type, data) VALUES (?,?,?)", row.id, String(row.type || ""), String(row.data || ""));
        out.added.pictures++;
      } else if (it.t === "passage") {
        out.passages[row.id] = await db.insert(ins("passages", keep("passages", row)), ...keep("passages", row).vals);
        out.added.passages++;
      } else if (it.t === "generator") {
        out.generators[row.id] = await db.insert(ins("templates", keep("templates", row)), ...keep("templates", row).vals);
        out.added.generators++;
      } else if (it.t === "question") {
        const k = keep("questions", row);
        await db.insert(ins("questions", k), ...k.vals);
        out.added.questions++;
      } else if (it.t === "notes") {
        if (await q1("SELECT 1 AS x FROM chapter_theory WHERE subject=? AND chapter=?", row.subject, row.chapter)) { out.skipped.notes++; continue; }
        const k = keep("chapter_theory", row, []);
        await run(ins("chapter_theory", k), ...k.vals);
        out.added.notes++;
      } else if (it.t === "end") {
        await run("DELETE FROM settings WHERE key=?", "bankfile." + req.body.file);
        await run("INSERT INTO settings (key, value) VALUES (?,?)", "bankfile." + req.body.file, new Date().toISOString().slice(0, 10));
        await audit(req, "question bank file loaded", JSON.stringify(it.counts || {}));
      }
    }
  });
  return out;
}));
app.get("/api/overview", auth, admin, wrap(async req => {
  const scope = await campusScope(req.user);
  const n = async (sql, ...a) => (await q1(sql, ...a)).n;
  return {
    temporary_storage: req.user.role === "central" && TEMP_STORAGE,
    zones: req.user.role === "central" ? await n("SELECT COUNT(*) AS n FROM zones WHERE COALESCE(online,0)=0") : null,
    campuses: await n(`SELECT COUNT(*) AS n FROM campuses WHERE COALESCE(online,0)=0 AND ${inList("id", scope)}`),
    online_batches: req.user.role === "central" ? await n("SELECT COUNT(*) AS n FROM batches b JOIN campuses c ON c.id=b.campus_id WHERE c.online=1") : null,
    batches: await n(`SELECT COUNT(*) AS n FROM batches WHERE ${inList("campus_id", scope)}`),
    students: await n(`SELECT COUNT(*) AS n FROM users WHERE role='student' AND active=1 AND ${inList("campus_id", scope)}`),
    questions: await n("SELECT COUNT(*) AS n FROM questions WHERE tpl_id IS NULL AND COALESCE(hidden,0)=0"),
    tests: req.user.role === "central" ? await n("SELECT COUNT(*) AS n FROM tests WHERE COALESCE(paper_only,0)=0")
      : await n(`SELECT COUNT(DISTINCT tb.test_id) AS n FROM test_batches tb JOIN batches b ON b.id=tb.batch_id WHERE ${inList("b.campus_id", scope)}`),
  };
}));

app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

// ------------------------------------------------------------------ start
// Dec 2026: Easy / Medium / Difficult become levels L1-L5, the JEE Advanced bank becomes a filter (level 4-5) over the JEE Main bank,
// and NEET Physics/Chemistry questions move into the JEE Main bank with a NEET tag (Botany/Zoology stay in the NEET bank).
async function moveToFiveLevels() {
  for (const t of ["questions", "templates"])
    for (const r of await qa(`SELECT DISTINCT COALESCE(difficulty,'') AS d FROM ${t}`))
      if (levelOf(r.d) !== r.d) await run(`UPDATE ${t} SET difficulty=? WHERE COALESCE(difficulty,'')=?`, levelOf(r.d), r.d);
  await keepAdvancedLevels();
  await run("UPDATE questions SET bank='neet', neet=1 WHERE lower(subject) IN ('botany','zoology','biology') AND bank<>'neet'");
  await run("UPDATE questions SET neet=1 WHERE bank='neet' AND COALESCE(neet,0)=0");
  await run("UPDATE questions SET bank='main' WHERE bank='adv' OR (bank='neet' AND lower(subject) NOT IN ('botany','zoology','biology'))");
}
// chapter and subtopic names spelt another way ("ORM-I", "Work, Power and Energy", "Newton_s") take the list's own name
async function namesFromList() {
  const syl = await getSyllabus();
  for (const t of ["questions", "templates"])
    for (const r of await qa(`SELECT DISTINCT subject, COALESCE(chapter,'') AS chapter, COALESCE(topic,'') AS topic FROM ${t} WHERE COALESCE(chapter,'')<>''`)) {
      const m = SYL.matchPlace(syl, r.subject, r.chapter, r.topic);
      const to = { subject: m.subject || r.subject, chapter: m.chapter || r.chapter, topic: m.topic || r.topic };
      if (to.subject !== r.subject || to.chapter !== r.chapter || to.topic !== r.topic)
        await run(`UPDATE ${t} SET subject=?, chapter=?, topic=? WHERE subject=? AND COALESCE(chapter,'')=? AND COALESCE(topic,'')=?`, to.subject, to.chapter, to.topic, r.subject, r.chapter, r.topic);
    }
}
(async () => {
  const opened = await openDatabase(process.env, __dirname);
  db = opened.db; DATA_DIR = opened.dataDir; TEMP_STORAGE = opened.temporary;
  ({ q1, qa, run, insert, tx } = db);
  await sortBanks(); // questions from before the banks get one
  await moveToFiveLevels();
  await namesFromList();
  { const n = await pruneGenCopies(); if (n) console.log(`Removed ${n} generator copies nothing used.`); }
  // exits only warn by default: tests made while auto-submit was the default no longer submit
  // four Physics chapter names came in with stray underscores (Newton_s, " _ " for "&")
  if (!(await q1("SELECT 1 AS x FROM settings WHERE key='migr.chapter-names-1'"))) {
    const FIX = { "Calorimetry _ Thermal Expansion": "Calorimetry & Thermal Expansion", "KTG _ Thermodynamics": "KTG & Thermodynamics",
      "Newton_s Laws of Motion": "Newton's Laws of Motion", "Work, Power _ Energy": "Work, Power & Energy" };
    for (const [a, b] of Object.entries(FIX)) { await run("UPDATE questions SET chapter=? WHERE chapter=?", b, a); await run("UPDATE templates SET chapter=? WHERE chapter=?", b, a); }
    await run("INSERT INTO settings (key, value) VALUES ('migr.chapter-names-1', ?)", String(Date.now()));
  }
  // older questions kept their picture inside the question row; move each into the images table once
  // past papers: the owner asked for no correction notes; clear them and take the correction remarks out of solutions (one time)
  if (!(await q1("SELECT 1 AS x FROM settings WHERE key='migr.pyq-notes-off-1'"))) {
    await run("UPDATE questions SET pnote='' WHERE COALESCE(pnote,'') != ''");
    for (const e of require("./pyq-notes-off-1.json")) {
      const col = e.field === "text" ? "text" : "solution";
      await run(`UPDATE questions SET ${col}=REPLACE(${col}, ?, ?) WHERE year=? AND paper=? AND pqno=? AND exam='JEE Main' AND tpl_id IS NULL`, e.find, e.repl, e.year, e.paper, e.pqno);
    }
    await run("INSERT INTO settings (key, value) VALUES ('migr.pyq-notes-off-1', ?)", String(Date.now()));
  }
  if (!(await q1("SELECT 1 AS x FROM settings WHERE key='migr.qimg-1'"))) {
    for (const r of await qa("SELECT id, image FROM questions WHERE image LIKE 'data:image/%'")) {
      try { const link = await saveImage(r.image); await run("UPDATE questions SET image=? WHERE id=?", link, r.id); } catch (e) { /* gif or broken: leave as is */ }
    }
    await run("INSERT INTO settings (key, value) VALUES ('migr.qimg-1', ?)", String(Date.now()));
  }
  // the two batch types named by the institute; more are added on the Zones & batches page
  if (!(await q1("SELECT 1 AS x FROM settings WHERE key='migr.batch-types-1'"))) {
    if (!(await q1("SELECT 1 AS x FROM batch_types LIMIT 1"))) {
      await run("INSERT INTO batch_types (code, name, level) VALUES ('JB', 'JEE 11th', '11')");
      await run("INSERT INTO batch_types (code, name, level) VALUES ('JP', 'JEE 12th', '12')");
      const jp = await q1("SELECT id FROM batch_types WHERE code='JP'");
      await run("UPDATE batch_types SET next_id=? WHERE code='JB'", jp.id);
    }
    await run("INSERT INTO settings (key, value) VALUES ('migr.batch-types-1', ?)", String(Date.now()));
  }
  if (!(await q1("SELECT 1 AS x FROM settings WHERE key='migr.exits-warn-only'"))) {
    await run("UPDATE tests SET max_exits=0");
    await run("INSERT INTO settings (key, value) VALUES ('migr.exits-warn-only', ?)", String(Date.now()));
  }
  // once: pictures are read only from the database; pictures nothing uses (from questions deleted earlier) are removed
  if (!(await q1("SELECT 1 AS x FROM settings WHERE key='migr.qimg-disk-only-1'"))) {
    const before = await pictureTotals();
    const copy = { copied: 0, missing: 0 };
    const unused = await BANKTOOLS.unusedPictures(db, []);
    let freed = 0;
    for (let i = 0; i < unused.length; i += 200) {
      const part = unused.slice(i, i + 200), ph = part.map(() => "?").join(",");
      freed += Number((await q1(`SELECT COALESCE(SUM(LENGTH(data)),0) AS b FROM images WHERE id IN (${ph})`, ...part)).b) || 0;
      await run(`DELETE FROM images WHERE id IN (${ph})`, ...part);
    }
    const after = await pictureTotals();
    const r = { at: Date.now(), before, copied: copy.copied, not_found: copy.missing, deleted: unused.length, freed_bytes: Math.round(freed * 3 / 4), after };
    await run("INSERT INTO settings (key, value) VALUES ('migr.qimg-disk-only-1', ?)", JSON.stringify(r));
    console.log("Pictures now only in the database:", JSON.stringify(r));
  }
  console.log(`Data is stored in ${db.kind === "postgres" ? "PostgreSQL (DATABASE_URL)" : db.file}`);
  // a new institute's copy can start with its name and tagline already set (INSTITUTE_NAME, INSTITUTE_TAGLINE); the central team can change them later
  for (const [env, key] of [["INSTITUTE_NAME", "institute"], ["INSTITUTE_TAGLINE", "tagline"]]) {
    const v = str(process.env[env], PAPER_KEYS[key]);
    if (v && !(await q1("SELECT key FROM settings WHERE key=?", "paper." + key))) await run("INSERT INTO settings (key, value) VALUES (?,?)", "paper." + key, v);
  }
  if (!(await q1("SELECT id FROM users WHERE role='central' LIMIT 1"))) {
    const u = process.env.ADMIN_USER || "admin";
    const p = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString("base64url");
    await insert("INSERT INTO users (username, pass, role, name) VALUES (?,?,?,?)", u, await hashPassword(p), "central", "Central admin");
    console.log(`Created central admin "${u}".${process.env.ADMIN_PASSWORD ? "" : ` First password: ${p}`} Log in and change the password.`);
  }
  await loadLabels().catch(() => {});
  // subtopic tagging was taken out again: subtopics that its word rules set are cleared once (those set by hand stay)
  if (!(await q1("SELECT key FROM settings WHERE key='undo.tagging.v1'"))) {
    try { await run("UPDATE questions SET topic='', topic_src='' WHERE topic_src='auto'"); } catch (e) { /* the column was never added: nothing to undo */ }
    await run("INSERT INTO settings (key, value) VALUES ('undo.tagging.v1', ?)", new Date().toISOString().slice(0, 10));
  }
  app.listen(PORT, () => console.log(`Test portal running on http://localhost:${PORT}`));
  setTimeout(() => cleanRepeatedOptions().catch(e => console.error("Cleaning repeated options:", e.message)), 5000);
})().catch(e => { console.error("Could not start:", e.message); process.exit(1); });
