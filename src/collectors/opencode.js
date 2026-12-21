// OpenCode: ~/.local/share/opencode/opencode.db (SQLite, written by OpenCode's local server).
//   session_v2       one row per conversation; subagent sessions point at their parent via parent_id
//                    (older builds only have `session`, which has the same columns)
//   session_message  one row per message; assistant rows carry usage in data.tokens
//                    { input, output, reasoning, cache: { read, write } }, model { id, providerID } and time { created, completed }
//   part             content blocks; data.type === "tool" is one tool call (data.tool = its name)
// Usage is recorded per assistant reply, so every reply is dated by its own timestamp. Child sessions are folded
// into their root session, the way Claude Code's sidechain subagents are.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, exists, num, tryJSON } from "../util.js";

export const id = "opencode";
export const label = "OpenCode";

function dbPath() {
  const data = process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share");
  const candidates = [
    process.env.OPENCODE_DB,
    path.join(data, "opencode", "opencode.db"),
    path.join(HOME, ".local", "share", "opencode", "opencode.db"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "opencode", "opencode.db"),
    process.env.APPDATA && path.join(process.env.APPDATA, "opencode", "opencode.db"),
  ];
  return candidates.filter(Boolean).find(exists);
}

// OpenCode's own tool names are lowercase; map them to the names the other collectors emit.
const TOOL_LABEL = {
  bash: "Bash", read: "Read", edit: "Edit", write: "Write", grep: "Grep", glob: "Glob", list: "List",
  todowrite: "TodoWrite", webfetch: "WebFetch", websearch: "WebSearch", question: "Question",
  task: "Task", skill: "Skill", patch: "Patch",
};

/** OpenCode reaches the same model through several ids ("deepseek/deepseek-v4.1-flash" via OpenRouter,
 *  "deepseek-v4.1-flash-free" locally): drop the provider prefix, the -free tier suffix, and dots so
 *  they merge with each other and with the ids the other collectors report. */
export function modelId(m) {
  if (!m || !m.id) return "unknown";
  let s = String(m.id).toLowerCase().trim();
  if (s.startsWith("~")) s = s.slice(1);
  if (s.includes("/")) s = s.slice(s.lastIndexOf("/") + 1);
  s = s.replace(/-free$/, "").replace(/\./g, "-");
  return s || "unknown";
}

export async function collect(sink) {
  const src = dbPath();
  if (!src) return { files: 0 };
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return { files: 0, note: "node:sqlite unavailable (needs Node >= 22.13)" }; }

  let tmp = null;
  try {
    let db;
    try {
      db = new DatabaseSync(src, { readOnly: true });
      db.prepare("select 1 from sqlite_master where type = 'table' and name = 'session_message'").get();
    } catch (e) {
      // the live database may be held in a mode that refuses readers, or be mid-migration: read a copy instead
      try { db?.close(); } catch {}
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tokenwrapped-oc-"));
      const copy = path.join(tmp, "opencode.db");
      fs.copyFileSync(src, copy);
      for (const ext of ["-wal", "-shm"]) if (exists(src + ext)) fs.copyFileSync(src + ext, copy + ext);
      db = new DatabaseSync(copy, { readOnly: true });
    }
    try {
      const counts = read(db, sink);
      if (!counts) return { files: 0, note: "no session_message table yet (OpenCode's database schema changed?)" };
      return { files: 1 };
    } finally { db.close(); }
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function read(db, sink) {
  const has = (name) => !!db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(name);
  if (!has("session_message")) return null;

  const sessionsTable = has("session_v2") ? "session_v2" : "session";
  const cols = new Set(db.prepare(`pragma table_info(${sessionsTable})`).all().map((c) => c.name));
  const pick = (c) => (cols.has(c) ? c : "NULL");
  const parents = new Map();
  const dirs = new Map();
  const sessionRows = db.prepare(`select id, ${pick("parent_id")} parent_id, ${pick("directory")} directory from ${sessionsTable}`);
  for (const s of sessionRows.all()) {
    parents.set(s.id, s.parent_id);
    dirs.set(s.id, s.directory);
  }
  const rootOf = (sid) => {
    let cur = sid, p = parents.get(sid), guard = 0;
    const seen = new Set([sid]);
    while (p && !seen.has(p) && guard++ < 20) { cur = p; seen.add(p); p = parents.get(p); }
    return cur;
  };

  // keep every statement referenced until the end: node:sqlite's iterator doesn't keep its statement alive,
  // so a statement that becomes unreachable mid-loop gets finalized by GC (see test/cursor.test.js)
  const users = db.prepare("select session_id, time_created, data from session_message where type = 'user'");
  const replies = db.prepare("select session_id, time_created, data from session_message where type = 'assistant'");
  const tools = has("part") ? db.prepare("select time_created, data from part where data like '%\"type\":\"tool\"%'") : null;
  let prompts = 0, usage = 0, toolCalls = 0;

  for (const row of users.iterate()) {
    const d = tryJSON(row.data);
    if (!d) continue;
    const text = typeof d.text === "string" ? d.text.trim() : "";
    if (!text || text.startsWith("<") || text.startsWith("Caveat:") || text.startsWith("[Request interrupted")) continue;
    const root = rootOf(row.session_id);
    if (root !== row.session_id) continue;               // messages inside subagent sessions aren't typed prompts
    const ts = num(d.time?.created) || num(row.time_created);
    if (!ts) continue;
    sink.prompt({ source: id, ts, session: root, cwd: dirs.get(root), text });
    prompts++;
  }

  for (const row of replies.iterate()) {
    const d = tryJSON(row.data);
    if (!d) continue;
    const t = d.tokens || {};
    const input = num(t.input);
    const cacheRead = num(t.cache?.read);
    const cacheWrite = num(t.cache?.write);
    const output = num(t.output) + num(t.reasoning);     // reasoning is reported separately; tokenwrapped counts it in output (like Gemini's thoughts)
    if (!(input + cacheRead + cacheWrite + output)) continue;
    const ts = num(d.time?.completed) || num(d.time?.created) || num(row.time_created);
    if (!ts) continue;
    const root = rootOf(row.session_id);
    sink.usage({ source: id, ts, model: modelId(d.model), session: root, cwd: dirs.get(root), input, cacheRead, cacheWrite, output });
    usage++;
  }

  if (tools) {
    for (const row of tools.iterate()) {
      const d = tryJSON(row.data);
      if (!d || d.type !== "tool" || !d.tool || d.tool === "invalid") continue;
      const ts = num(row.time_created);
      if (!ts) continue;
      sink.tool({ source: id, ts, name: TOOL_LABEL[String(d.tool).toLowerCase()] || String(d.tool) });
      toolCalls++;
    }
  }

  void [users, replies, tools, sessionRows];
  return { prompts, usage, tools: toolCalls };
}
