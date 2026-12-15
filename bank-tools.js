/*
  Question-bank housekeeping, kept apart from server.js so it can be checked on its own.
  - copyFilePictures: pictures that came with the code (public/qimg) are copied into the database's
    images table, so every picture a question uses is kept in the database (and in backups).
  - deleteManyPreview / deleteMany: delete chosen questions by number ("6925-7750, 8001"), with the same care.
  - clearPreview / clearBank: empty one or more banks so a fresh bank can be uploaded.
    Questions that students already met in a test or a practice are kept out of sight (hidden=2), so old
    results, saved marks, solutions and practice reviews still open; all other questions in those banks are deleted.
    Pictures nothing uses any more are then deleted from the images table.
  db = { q1, qa, run, tx } from db.js
*/
"use strict";
const fs = require("fs");
const path = require("path");

const BANKS = ["main", "adv", "eapcet", "neet", "portal"];
const REF = /\/qimg\/([0-9a-f]{16,40})\.(webp|jpg|png)/g;
const TYPE = { webp: "image/webp", jpg: "image/jpeg", png: "image/png" };
const ARCHIVED = 2;   // hidden=2: taken out of the bank by "Clear bank", kept for old tests and practice

function refsIn(value, out) {
  const s = String(value == null ? "" : value);
  if (s.indexOf("/qimg/") < 0) return out;
  for (const m of s.matchAll(REF)) out.set(m[1], m[2]);
  return out;
}
const idList = ids => ids.map(Number).filter(n => Number.isFinite(n)).join(",");

// every question, a few hundred at a time (question text can be long)
async function eachQuestion(db, cols, fn) {
  let last = 0;
  for (;;) {
    const rows = await db.qa(`SELECT id, ${cols} FROM questions WHERE id > ? ORDER BY id LIMIT 400`, last);
    if (!rows.length) return;
    for (const r of rows) fn(r);
    last = rows[rows.length - 1].id;
  }
}

// links to pictures held by everything except questions (generators, settings, tests)
async function otherRefs(db, out) {
  for (const t of await db.qa("SELECT image, spec FROM templates")) { refsIn(t.image, out); refsIn(t.spec, out); }
  for (const s of await db.qa("SELECT value FROM settings")) refsIn(s.value, out);
  for (const t of await db.qa("SELECT * FROM tests")) for (const v of Object.values(t)) refsIn(v, out);
  return out;
}

// copy pictures that questions or generators use, and that the database doesn't have yet, from the folder into the database
async function copyFilePictures(db, dir) {
  const want = new Map();
  await eachQuestion(db, "text, solution, image, options", r => { refsIn(r.text, want); refsIn(r.solution, want); refsIn(r.image, want); refsIn(r.options, want); });
  for (const t of await db.qa("SELECT image, spec FROM templates")) { refsIn(t.image, want); refsIn(t.spec, want); }
  const have = new Set((await db.qa("SELECT id FROM images")).map(r => r.id));
  let copied = 0, missing = 0, batch = [];
  const flush = async () => {
    if (!batch.length) return;
    await db.run(`INSERT INTO images (id, type, data) VALUES ${batch.map(() => "(?,?,?)").join(",")} ON CONFLICT(id) DO NOTHING`, ...batch.flat());
    copied += batch.length; batch = [];
  };
  for (const [id, ext] of want) {
    if (have.has(id)) continue;
    let data;
    try { data = fs.readFileSync(path.join(dir, `${id}.${ext}`)); } catch (e) { missing++; continue; }
    batch.push([id, TYPE[ext], data.toString("base64")]);
    if (batch.length >= 25) await flush();
  }
  await flush();
  return { used: want.size, already: want.size - copied - missing, copied, missing };
}

// ids of questions that any test or any practice (fixed or adaptive) used
async function usedQuestionIds(db) {
  const used = new Set((await db.qa("SELECT DISTINCT question_id FROM test_questions")).map(r => Number(r.question_id)));
  for (const p of await db.qa("SELECT qids, adapt FROM practice")) {
    try { for (const id of JSON.parse(p.qids || "[]")) used.add(Number(id)); } catch (e) { /* unreadable list: skip */ }
    try {
      const st = p.adapt ? JSON.parse(p.adapt) : null;
      if (st) {
        for (const l of st.log || []) if (l && l.id) used.add(Number(l.id));
        for (const l of st.retry || []) if (l && l.id) used.add(Number(l.id));
        if (st.cur && st.cur.id) used.add(Number(st.cur.id));
      }
    } catch (e) { /* unreadable state: skip */ }
  }
  return used;
}

const pickBanks = banks => [...new Set((Array.isArray(banks) ? banks : []).filter(b => BANKS.includes(b)))];
const IN_BANK = `COALESCE(hidden,0)=0 AND tpl_id IS NULL`;

async function plan(db, banks) {
  const chosen = pickBanks(banks);
  const used = await usedQuestionIds(db);
  const per = {};
  for (const b of BANKS) per[b] = { total: 0, keep: 0, remove: 0 };
  const keep = [], remove = [];
  for (const r of await db.qa(`SELECT id, bank FROM questions WHERE ${IN_BANK}`)) {
    const b = BANKS.includes(r.bank) ? r.bank : null;
    if (!b) continue;
    const u = used.has(Number(r.id));
    per[b].total++; per[b][u ? "keep" : "remove"]++;
    if (chosen.includes(b)) (u ? keep : remove).push(Number(r.id));
  }
  return { chosen, per, keep, remove };
}

// pictures in the database that nothing would use once the given questions are gone
async function unusedPictures(db, removedIds) {
  const gone = new Set(removedIds);
  const still = new Map();
  await eachQuestion(db, "text, solution, image, options", r => {
    if (gone.has(Number(r.id))) return;
    refsIn(r.text, still); refsIn(r.solution, still); refsIn(r.image, still); refsIn(r.options, still);
  });
  await otherRefs(db, still);
  return (await db.qa("SELECT id FROM images")).map(r => r.id).filter(id => !still.has(id));
}

// every picture something links to: questions (in or out of the bank), generators, settings, tests
async function neededPictures(db) {
  const still = new Map();
  await eachQuestion(db, "text, solution, image, options", r => { refsIn(r.text, still); refsIn(r.solution, still); refsIn(r.image, still); refsIn(r.options, still); });
  return otherRefs(db, still);
}

async function clearPreview(db, banks) {
  const p = await plan(db, banks);
  const pictures = p.chosen.length ? (await unusedPictures(db, p.remove)).length : 0;
  return { banks: p.per, chosen: p.chosen, keep: p.keep.length, remove: p.remove.length, pictures };
}

async function clearBank(db, banks) {
  const p = await plan(db, banks);
  if (!p.chosen.length) throw Object.assign(new Error("Choose at least one bank."), { status: 400 });
  await db.tx(async () => {
    for (let i = 0; i < p.keep.length; i += 500) await db.run(`UPDATE questions SET hidden=${ARCHIVED} WHERE id IN (${idList(p.keep.slice(i, i + 500))})`);
    for (let i = 0; i < p.remove.length; i += 500)
      // a question a test picked up after the preview is kept, never deleted
      await db.run(`DELETE FROM questions WHERE id IN (${idList(p.remove.slice(i, i + 500))}) AND id NOT IN (SELECT question_id FROM test_questions)`);
  });
  const pics = await unusedPictures(db, []);
  for (let i = 0; i < pics.length; i += 200) {
    const part = pics.slice(i, i + 200);
    await db.run(`DELETE FROM images WHERE id IN (${part.map(() => "?").join(",")})`, ...part);
  }
  return { banks: p.chosen, kept: p.keep.length, deleted: p.remove.length, pictures: pics.length };
}

// delete many questions by number: "6925-7750, 8001" -> ids (at most 5000)
function parseIds(spec) {
  const out = new Set();
  for (const part of String(spec || "").split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part);
    if (!m) throw Object.assign(new Error(`"${part}" is not a question number or a range like 100-200.`), { status: 400 });
    let a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (b < a) [a, b] = [b, a];
    if (b - a >= 5000 || out.size + (b - a + 1) > 5000) throw Object.assign(new Error("At most 5,000 questions at a time."), { status: 400 });
    for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out];
}
// what deleting these numbers would do: only bank questions count (generators' versions are left alone);
// questions students already met in a test or practice are kept out of sight, as "Clear bank" does
async function deletePlan(db, ids) {
  const used = await usedQuestionIds(db);
  const found = [], keep = [], remove = [], banks = {};
  for (let i = 0; i < ids.length; i += 500) {
    for (const r of await db.qa(`SELECT id, bank FROM questions WHERE ${IN_BANK} AND id IN (${idList(ids.slice(i, i + 500))})`)) {
      found.push(Number(r.id)); banks[r.bank || "other"] = (banks[r.bank || "other"] || 0) + 1;
      (used.has(Number(r.id)) ? keep : remove).push(Number(r.id));
    }
  }
  return { asked: ids.length, found: found.length, missing: ids.length - found.length, keep, remove, banks };
}
async function deleteManyPreview(db, spec) {
  const p = await deletePlan(db, parseIds(spec));
  return { asked: p.asked, found: p.found, missing: p.missing, keep: p.keep.length, remove: p.remove.length, banks: p.banks };
}
async function deleteMany(db, spec) {
  const p = await deletePlan(db, parseIds(spec));
  if (!p.found) throw Object.assign(new Error("None of these numbers is a question in the bank."), { status: 400 });
  await db.tx(async () => {
    for (let i = 0; i < p.keep.length; i += 500) await db.run(`UPDATE questions SET hidden=${ARCHIVED} WHERE id IN (${idList(p.keep.slice(i, i + 500))})`);
    for (let i = 0; i < p.remove.length; i += 500)
      await db.run(`DELETE FROM questions WHERE id IN (${idList(p.remove.slice(i, i + 500))}) AND id NOT IN (SELECT question_id FROM test_questions)`);
  });
  const pics = await unusedPictures(db, []);
  for (let i = 0; i < pics.length; i += 200) {
    const part = pics.slice(i, i + 200);
    await db.run(`DELETE FROM images WHERE id IN (${part.map(() => "?").join(",")})`, ...part);
  }
  return { deleted: p.remove.length, kept: p.keep.length, missing: p.missing, pictures: pics.length };
}

module.exports = { copyFilePictures, unusedPictures, neededPictures, clearPreview, clearBank, deleteManyPreview, deleteMany, parseIds, refsIn, ARCHIVED, BANKS };
