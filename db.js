/*
  Database layer. Two backends, same async API:
  - PostgreSQL (when DATABASE_URL is set, e.g. a free Neon database) -- data survives restarts anywhere
  - SQLite file (otherwise) in DATA_DIR -- for a computer or a paid Render disk

  API: q1(sql, ...args) -> first row | undefined
       qa(sql, ...args) -> rows
       run(sql, ...args) -> { changes }
       insert(sql, ...args) -> new id   (INSERT into a table with an "id" column)
       tx(async fn)      -> runs fn inside one transaction
  SQL is written once with "?" placeholders and SQLite spellings; it is translated for PostgreSQL here.
*/
"use strict";
const path = require("path");
const fs = require("fs");
const { AsyncLocalStorage } = require("node:async_hooks");

const TABLES = [
  `zones (id {ID}, name TEXT NOT NULL UNIQUE)`,
  `campuses (id {ID}, zone_id INTEGER NOT NULL REFERENCES zones(id), name TEXT NOT NULL, UNIQUE(zone_id, name))`,
  `batches (id {ID}, campus_id INTEGER NOT NULL REFERENCES campuses(id), name TEXT NOT NULL,
     level TEXT NOT NULL DEFAULT '11', year TEXT DEFAULT '', UNIQUE(campus_id, name))`,
  `users (id {ID}, username TEXT NOT NULL {USERNAME}, pass TEXT NOT NULL,
     role TEXT NOT NULL CHECK(role IN ('central','zone','campus','student')), name TEXT NOT NULL DEFAULT '',
     zone_id INTEGER REFERENCES zones(id), campus_id INTEGER REFERENCES campuses(id), batch_id INTEGER REFERENCES batches(id),
     roll TEXT UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT {NOW})`,
  `sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires BIGINT NOT NULL)`,
  `questions (id {ID}, subject TEXT NOT NULL, chapter TEXT DEFAULT '', topic TEXT DEFAULT '',
     qtype TEXT NOT NULL, difficulty TEXT DEFAULT 'Medium', text TEXT DEFAULT '', image TEXT DEFAULT '', options TEXT DEFAULT '[]',
     answer TEXT NOT NULL DEFAULT '', solution TEXT DEFAULT '', created_by INTEGER, created_at TEXT DEFAULT {NOW},
     fmt TEXT DEFAULT '', source TEXT DEFAULT '', ref TEXT DEFAULT '', year INTEGER, exam TEXT DEFAULT '')`,
  // a paragraph (passage) that several questions share: kept once, each question points to it with passage_id
  `passages (id {ID}, text TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '', fmt TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT {NOW})`,
  `tests (id {ID}, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, test_date TEXT DEFAULT '',
     sheet TEXT NOT NULL, answer_key TEXT DEFAULT '{}', published INTEGER NOT NULL DEFAULT 0, created_by INTEGER,
     created_at TEXT DEFAULT {NOW})`,
  `test_batches (test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
     batch_id INTEGER NOT NULL REFERENCES batches(id), PRIMARY KEY(test_id, batch_id))`,
  `attempts (id {ID}, test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE, student_id INTEGER NOT NULL REFERENCES users(id),
     started_at BIGINT NOT NULL, ends_at BIGINT NOT NULL, state TEXT NOT NULL DEFAULT '{}', saved_at BIGINT, submitted_at BIGINT, UNIQUE(test_id, student_id))`,
  `settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')`,
  `images (id TEXT PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL)`,
  `practice (id {ID}, student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at BIGINT NOT NULL, title TEXT NOT NULL DEFAULT '',
     qids TEXT NOT NULL, answers TEXT NOT NULL DEFAULT '{}', submitted_at BIGINT, n_right INTEGER, n_wrong INTEGER, score INTEGER, max INTEGER)`,
  // PYQ tests a student writes on their own: a whole past paper (sheet) or a paper made from many past papers (layout)
  `self_tests (id {ID}, student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'paper', title TEXT NOT NULL DEFAULT '',
     exam TEXT NOT NULL DEFAULT '', paper_key TEXT NOT NULL DEFAULT '', sheet TEXT NOT NULL DEFAULT '', layout TEXT NOT NULL DEFAULT '', qmap TEXT NOT NULL DEFAULT '{}',
     duration INTEGER NOT NULL DEFAULT 180, created_at BIGINT NOT NULL, started_at BIGINT, ends_at BIGINT, state TEXT NOT NULL DEFAULT '{}',
     submitted_at BIGINT, score INTEGER, max INTEGER, result TEXT NOT NULL DEFAULT '')`,
  `mistake_marks (id {ID}, student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, mkey TEXT NOT NULL, status TEXT NOT NULL DEFAULT '', updated_at BIGINT NOT NULL, UNIQUE(student_id, mkey))`,
  `text_backups (id {ID}, question_id INTEGER NOT NULL, text TEXT, reason TEXT NOT NULL DEFAULT '', at BIGINT NOT NULL)`,
  `templates (id {ID}, title TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', chapter TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '', qtype TEXT NOT NULL DEFAULT 'single', difficulty TEXT NOT NULL DEFAULT 'Medium', spec TEXT NOT NULL DEFAULT '{}', image TEXT NOT NULL DEFAULT '', hidden INTEGER DEFAULT 0, created_by INTEGER, created_at BIGINT, updated_at BIGINT)`,
  `batch_types (id {ID}, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', level TEXT NOT NULL DEFAULT '11')`,
  `audit (id {ID}, at BIGINT NOT NULL, user_id INTEGER, who TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')`,
  `test_questions (test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE, qno INTEGER NOT NULL,
     question_id INTEGER NOT NULL REFERENCES questions(id), PRIMARY KEY(test_id, qno))`,
  `results (id {ID}, test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
     student_id INTEGER NOT NULL REFERENCES users(id), answers TEXT NOT NULL, source TEXT DEFAULT '', uploaded_by INTEGER,
     uploaded_at TEXT DEFAULT {NOW}, UNIQUE(test_id, student_id))`,
  `enquiries (id {ID}, campus_id INTEGER, student TEXT NOT NULL DEFAULT '', father TEXT NOT NULL DEFAULT '', mother TEXT NOT NULL DEFAULT '',
     mobile TEXT NOT NULL DEFAULT '', mobile2 TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', klass TEXT NOT NULL DEFAULT '', board TEXT NOT NULL DEFAULT '',
     school TEXT NOT NULL DEFAULT '', course TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'new', follow_up TEXT NOT NULL DEFAULT '', visits INTEGER DEFAULT 1, created_by INTEGER, created_at BIGINT, updated_at BIGINT)`,
  `retries (id {ID}, student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, tpl_id INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'due',
     due_at BIGINT NOT NULL, streak INTEGER NOT NULL DEFAULT 0, misses INTEGER NOT NULL DEFAULT 0, since BIGINT NOT NULL, seen TEXT NOT NULL DEFAULT '[]', done TEXT NOT NULL DEFAULT '[]',
     updated_at BIGINT, UNIQUE(student_id, tpl_id))`,
  `attendance (id {ID}, batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE, day TEXT NOT NULL,
     students TEXT NOT NULL DEFAULT '[]', absent TEXT NOT NULL DEFAULT '[]', taken_by INTEGER, taken_at BIGINT, UNIQUE(batch_id, day))`,
  `score_tests (test_id INTEGER PRIMARY KEY REFERENCES tests(id) ON DELETE CASCADE, sig TEXT NOT NULL, at BIGINT NOT NULL, summary TEXT NOT NULL DEFAULT '{}')`,
  `score_rows (test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE, student_id INTEGER NOT NULL, batch_id INTEGER, campus_id INTEGER, zone_id INTEGER,
     head TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(test_id, student_id))`,
  `enquiry_notes (id {ID}, enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE, user_id INTEGER, who TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', created_at BIGINT)`,
  // year plans: one per batch type ('t' + id) or per batch without a type ('b' + id); the plan itself is JSON (see planner.js)
  `year_plans (id {ID}, scope TEXT NOT NULL UNIQUE, data TEXT NOT NULL DEFAULT '{}', updated_by INTEGER, updated_at BIGINT)`,
  // which chapters each batch has actually finished, and when
  `plan_progress (batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE, subject TEXT NOT NULL, chapter TEXT NOT NULL, done_on TEXT NOT NULL,
     marked_by INTEGER, PRIMARY KEY(batch_id, subject, chapter))`,
  // printed material: DPPs, revision DPPs and PYQ booklets. items: the questions in order (bank ids, or generator versions kept whole)
  `materials (id {ID}, kind TEXT NOT NULL DEFAULT 'dpp', title TEXT NOT NULL DEFAULT '', code TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '',
     for_date TEXT NOT NULL DEFAULT '', plan_key TEXT NOT NULL DEFAULT '', minutes INTEGER NOT NULL DEFAULT 0, topics TEXT NOT NULL DEFAULT '',
     opts TEXT NOT NULL DEFAULT '{}', items TEXT NOT NULL DEFAULT '[]', created_by INTEGER, created_at BIGINT, updated_at BIGINT)`,
  // theory notes of a chapter for its coaching material (subject in lower case); body is simple HTML with maths in LaTeX and /qimg pictures
  // a student's online answers to a DPP sent to their batch (answers: {"1": "B"}, by question number in the sheet)
  `dpp_attempts (material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE, student_id INTEGER NOT NULL, answers TEXT NOT NULL DEFAULT '{}',
     started_at BIGINT, submitted_at BIGINT, n_right INTEGER, n_wrong INTEGER, score INTEGER, max INTEGER, PRIMARY KEY(material_id, student_id))`,
  `chapter_theory (subject TEXT NOT NULL, chapter TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', updated_by INTEGER, updated_at BIGINT, PRIMARY KEY(subject, chapter))`,
];
const TABLE_NAMES = TABLES.map(t => t.split(" ")[0]);
// columns added after the first release; older databases get them on start-up
const ADDED_COLUMNS = [["questions", "fmt", "TEXT DEFAULT ''"], ["questions", "source", "TEXT DEFAULT ''"], ["questions", "ref", "TEXT DEFAULT ''"], ["questions", "year", "INTEGER"], ["questions", "exam", "TEXT DEFAULT ''"],
  ["tests", "mode", "TEXT DEFAULT 'omr'"], ["tests", "duration", "INTEGER"], ["tests", "opens_at", "BIGINT"], ["tests", "closes_at", "BIGINT"],
  ["tests", "max_exits", "INTEGER DEFAULT 0"], ["tests", "paper_only", "INTEGER DEFAULT 0"], ["attempts", "exits", "TEXT DEFAULT '[]'"],
  ["questions", "hidden", "INTEGER DEFAULT 0"], ["questions", "bank", "TEXT DEFAULT ''"], ["questions", "qstyle", "TEXT DEFAULT ''"],
  ["campuses", "code", "TEXT DEFAULT ''"], ["batches", "type_id", "INTEGER"], ["batches", "section", "INTEGER"], ["batch_types", "next_id", "INTEGER"], ["questions", "tpl_id", "INTEGER"], ["questions", "tpl_vals", "TEXT DEFAULT ''"], ["practice", "kind", "TEXT DEFAULT ''"], ["questions", "tpl_form", "INTEGER DEFAULT 0"], ["templates", "variety", "TEXT"], ["tests", "blueprint", "TEXT DEFAULT ''"], ["practice", "adapt", "TEXT DEFAULT ''"], ["questions", "neet", "INTEGER DEFAULT 0"],
  // past papers: which paper a question came from (exam + year + paper, e.g. "22 Jan Shift 1"), its number there, and any correction note
  ["questions", "paper", "TEXT DEFAULT ''"], ["questions", "pqno", "INTEGER"], ["questions", "pnote", "TEXT DEFAULT ''"],
  // paragraph questions: the passage they share
  ["questions", "passage_id", "INTEGER"],
  // past-year questions: the question type (the same idea JEE asks again), for the Most repeated PYQs page
  ["questions", "concept", "TEXT DEFAULT ''"],
  // online batches: one built-in region and centre, run by the central team only
  ["zones", "online", "INTEGER DEFAULT 0"], ["campuses", "online", "INTEGER DEFAULT 0"]];
// indexes for lookups that run on most student and teacher pages (added Dec 2026 for larger institutes)
const INDEXES = ["CREATE INDEX IF NOT EXISTS results_student ON results (student_id)", "CREATE INDEX IF NOT EXISTS test_questions_q ON test_questions (question_id)",
  "CREATE INDEX IF NOT EXISTS test_batches_batch ON test_batches (batch_id)", "CREATE INDEX IF NOT EXISTS users_batch ON users (batch_id, role)",
  "CREATE INDEX IF NOT EXISTS users_campus ON users (campus_id, role)", "CREATE INDEX IF NOT EXISTS attempts_student ON attempts (student_id)",
  "CREATE INDEX IF NOT EXISTS self_tests_student ON self_tests (student_id)", "CREATE INDEX IF NOT EXISTS attempts_open ON attempts (submitted_at, ends_at)", "CREATE INDEX IF NOT EXISTS attendance_day ON attendance (day)", "CREATE INDEX IF NOT EXISTS score_rows_student ON score_rows (student_id)", "CREATE INDEX IF NOT EXISTS score_rows_batch ON score_rows (test_id, batch_id)","CREATE INDEX IF NOT EXISTS enquiries_mobile ON enquiries (mobile)", "CREATE INDEX IF NOT EXISTS enquiries_campus ON enquiries (campus_id, status)", "CREATE INDEX IF NOT EXISTS enquiry_notes_e ON enquiry_notes (enquiry_id)", "CREATE INDEX IF NOT EXISTS questions_ref ON questions (ref)", "CREATE INDEX IF NOT EXISTS questions_bank ON questions (bank, subject)", "CREATE INDEX IF NOT EXISTS questions_chapter ON questions (subject, chapter)", "CREATE INDEX IF NOT EXISTS questions_tpl ON questions (tpl_id)", "CREATE INDEX IF NOT EXISTS practice_student ON practice (student_id)", "CREATE INDEX IF NOT EXISTS questions_paper ON questions (exam, year, paper)", "CREATE INDEX IF NOT EXISTS questions_passage ON questions (passage_id)", "CREATE INDEX IF NOT EXISTS questions_concept ON questions (subject, chapter, concept)"];
const PG_NOW = "to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')";

// PostgreSQL error -> the same messages the SQLite backend gives, so callers handle one kind
const PG_UNIQUE = { users_username_lower: "users.username", users_roll_key: "users.roll", tests_code_key: "tests.code" };
function normalizePgError(e) {
  if (e && e.code === "23505") { const err = new Error(`UNIQUE constraint failed: ${PG_UNIQUE[e.constraint] || e.constraint || "unknown"}`); err.cause = e; return err; }
  if (e && e.code === "23503") { const err = new Error("FOREIGN KEY constraint failed"); err.cause = e; return err; }
  return e;
}

async function openPostgres(url) {
  const { Pool, types } = require("pg");
  types.setTypeParser(20, v => (v === null ? null : Number(v)));   // COUNT(*) and BIGINT as numbers
  const pool = new Pool({ connectionString: url, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 20000 });
  pool.on("error", e => console.warn("Database connection dropped (will reconnect):", e.message));
  const als = new AsyncLocalStorage();
  const toPg = sql => { let i = 0; return sql.replace(/datetime\('now'\)/g, PG_NOW).replace(/ LIKE /g, " ILIKE ").replace(/\?/g, () => "$" + ++i); };
  const exec = async (sql, args) => {
    try { return await (als.getStore() || pool).query(toPg(sql), args); }
    catch (e) { throw normalizePgError(e); }
  };
  for (const t of TABLES)
    await pool.query("CREATE TABLE IF NOT EXISTS " + t.replace(/\{ID\}/g, "SERIAL PRIMARY KEY").replace("{USERNAME}", "").replace(/\{NOW\}/g, `(${PG_NOW})`));
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username))");
  for (const [t, c, def] of ADDED_COLUMNS) await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${c} ${def}`);
  for (const i of INDEXES) await pool.query(i);
  return {
    kind: "postgres",
    q1: async (sql, ...a) => (await exec(sql, a)).rows[0],
    qa: async (sql, ...a) => (await exec(sql, a)).rows,
    run: async (sql, ...a) => ({ changes: (await exec(sql, a)).rowCount }),
    insert: async (sql, ...a) => (await exec(sql + " RETURNING id", a)).rows[0].id,
    async tx(fn) {
      if (als.getStore()) return fn();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const r = await als.run(client, fn);
        await client.query("COMMIT");
        return r;
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw normalizePgError(e); }
      finally { client.release(); }
    },
    // login sessions are left out of backups: a backup file must never let someone log in as another person
    async dump() { const out = {}; for (const t of TABLE_NAMES) if (!["sessions", "score_rows", "score_tests"].includes(t)) out[t] = (await pool.query(`SELECT * FROM ${t}`)).rows; return out; },
  };
}

function openSqlite(dataDir) {
  const { DatabaseSync } = require("node:sqlite");
  const file = path.join(dataDir, "portal.db");
  const d = new DatabaseSync(file);
  d.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  for (const t of TABLES)
    d.exec("CREATE TABLE IF NOT EXISTS " + t.replace(/\{ID\}/g, "INTEGER PRIMARY KEY").replace("{USERNAME}", "UNIQUE COLLATE NOCASE").replace(/\{NOW\}/g, "(datetime('now'))"));
  for (const [t, c, def] of ADDED_COLUMNS)
    if (!d.prepare(`PRAGMA table_info(${t})`).all().some(r => r.name === c)) d.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
  for (const i of INDEXES) d.exec(i);
  let inTx = false;
  return {
    kind: "sqlite", file,
    q1: async (sql, ...a) => d.prepare(sql).get(...a),
    qa: async (sql, ...a) => d.prepare(sql).all(...a),
    run: async (sql, ...a) => ({ changes: Number(d.prepare(sql).run(...a).changes) }),
    insert: async (sql, ...a) => Number(d.prepare(sql).run(...a).lastInsertRowid),
    // SQLite calls finish synchronously, so nothing else can run between BEGIN and COMMIT
    async tx(fn) {
      if (inTx) return fn();
      d.exec("BEGIN"); inTx = true;
      try { const r = await fn(); d.exec("COMMIT"); return r; }
      catch (e) { d.exec("ROLLBACK"); throw e; }
      finally { inTx = false; }
    },
    backupTo(target) {
      d.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      const copy = new DatabaseSync(target); copy.exec("DELETE FROM sessions; DELETE FROM score_rows; DELETE FROM score_tests;"); copy.close();   // no live logins in a backup file
    },
    async dump() { const out = {}; for (const t of TABLE_NAMES) if (!["sessions", "score_rows", "score_tests"].includes(t)) out[t] = d.prepare(`SELECT * FROM ${t}`).all(); return out; },
  };
}

// Returns { db, dataDir, temporary } -- temporary = data will not survive a restart (Render without disk or database)
async function openDatabase(env, appDir) {
  if (env.DATABASE_URL) return { db: await openPostgres(env.DATABASE_URL), dataDir: null, temporary: false };
  let dataDir = env.DATA_DIR || path.join(appDir, "data");
  let temporary = !env.DATA_DIR && !!env.RENDER;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.accessSync(dataDir, fs.constants.W_OK);
  } catch (e) {
    const fallback = path.join(appDir, "data");
    console.warn(`WARNING: cannot write to ${dataDir} (${e.code}). No disk attached? Using ${fallback} instead. DATA WILL BE LOST on every restart or deploy. Set DATABASE_URL to keep data.`);
    dataDir = fallback; temporary = true;
    fs.mkdirSync(dataDir, { recursive: true });
  }
  return { db: openSqlite(dataDir), dataDir, temporary };
}

// the columns each table has (from the table list above and the columns added later), e.g. to copy rows between two portals
function tableColumns(table) {
  const def = TABLES.find(t => t.split(" ")[0] === table);
  if (!def) return [];
  const body = def.slice(def.indexOf("(") + 1, def.lastIndexOf(")"));
  const parts = []; let depth = 0, cur = "";
  for (const ch of body) { if (ch === "(") depth++; if (ch === ")") depth--; if (ch === "," && !depth) { parts.push(cur); cur = ""; } else cur += ch; }
  parts.push(cur);
  const cols = parts.map(x => x.trim().split(/\s+/)[0]).filter(c => c && !/^(UNIQUE|PRIMARY|FOREIGN|CHECK)/i.test(c));
  for (const [t, c] of ADDED_COLUMNS) if (t === table && !cols.includes(c)) cols.push(c);
  return cols;
}

module.exports = { openDatabase, tableColumns };
