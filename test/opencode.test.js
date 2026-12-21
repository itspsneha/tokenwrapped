// Fixture-based check of the OpenCode reader: a fake HOME with an opencode.db shaped like the real one
// (session_v2 + session_message + part). Runs before importing the collector, which reads HOME at import time.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-opencode-"));
const dataDir = path.join(home, ".local", "share", "opencode");
fs.mkdirSync(dataDir, { recursive: true });
const Y = new Date().getFullYear();
const ts = (m) => Date.UTC(Y, 5, 1, 10, m, 0);

const SCHEMA = `
  create table session_v2 (id text primary key, parent_id text, directory text);
  create table session_message (id text, session_id text, type text, time_created integer, data text);
  create table part (id text, message_id text, session_id text, time_created integer, data text);
`;
const db = new DatabaseSync(path.join(dataDir, "opencode.db"));
db.exec(SCHEMA);
const session = db.prepare("insert into session_v2 values (?, ?, ?)");
const message = db.prepare("insert into session_message values (?, ?, ?, ?, ?)");
const part = db.prepare("insert into part values (?, ?, ?, ?, ?)");
const assistant = (id, sessionId, at, model, tokens) => message.run(id, sessionId, "assistant", at, JSON.stringify({
  model: { providerID: "opencode", id: model }, tokens, time: { created: at, completed: at + 1000 },
}));

session.run("s1", null, "/home/alice/thulika");
session.run("s2", "s1", "/home/alice/thulika");           // subagent session, folded into s1
session.run("s3", null, "/home/alice/blog");
session.run("s4", null, "/home/alice/blog");              // idle session with no messages

message.run("u1", "s1", "user", ts(1), JSON.stringify({ text: "build the audiobook site", time: { created: ts(1) } }));
message.run("u2", "s1", "user", ts(2), JSON.stringify({ text: "add a pricing page", time: { created: ts(2) } }));
message.run("u3", "s2", "user", ts(3), JSON.stringify({ text: "subagent follow-up", time: { created: ts(3) } }));
message.run("u4", "s3", "user", ts(4), JSON.stringify({ text: "<system-reminder>ignored</system-reminder>", time: { created: ts(4) } }));
message.run("u5", "s3", "user", ts(4), JSON.stringify({ text: "write a blog post", time: { created: ts(4) } }));
assistant("a1", "s1", ts(5), "deepseek/deepseek-v4.1-flash", { input: 1000, output: 200, reasoning: 50, cache: { read: 3000, write: 100 } });
assistant("a2", "s1", ts(6), "deepseek-v4.1-flash-free", { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } });
assistant("a3", "s2", ts(7), "glm-5.3", { input: 500, output: 20, reasoning: 30, cache: { read: 0, write: 0 } });
assistant("a4", "s3", ts(8), "gpt-6-luna", { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } });   // failed reply: no usage
assistant("a5", "s3", ts(13), "gpt-6-luna", { input: 200, output: 5, reasoning: 0, cache: { read: 0, write: 0 } });
part.run("p1", "a1", "s1", ts(9), JSON.stringify({ type: "tool", tool: "bash" }));
part.run("p2", "a3", "s2", ts(10), JSON.stringify({ type: "tool", tool: "read" }));
part.run("p3", "a1", "s1", ts(11), JSON.stringify({ type: "tool", tool: "invalid" }));
part.run("p4", "a1", "s1", ts(12), JSON.stringify({ type: "text", text: "hi" }));
db.close();

process.env.HOME = home;
delete process.env.OPENCODE_DB;
delete process.env.XDG_DATA_HOME;
const { collect, modelId, read } = await import("../src/collectors/opencode.js");
const { Aggregator } = await import("../src/stats.js");

test("modelId merges provider-prefixed, free-tier and dotted model ids", () => {
  assert.equal(modelId({ id: "deepseek/deepseek-v4.1-flash" }), "deepseek-v4-1-flash");
  assert.equal(modelId({ id: "deepseek-v4.1-flash-free" }), "deepseek-v4-1-flash");
  assert.equal(modelId({ id: "~z-ai/glm-5.3-flash" }), "glm-5-3-flash");
  assert.equal(modelId(null), "unknown");
});

test("collect emits usage (reasoning in output), prompts and tools, folding child sessions", async () => {
  const usage = [], prompts = [], tools = [];
  const res = await collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e), session: () => {} });
  usage.sort((a, b) => a.ts - b.ts);
  assert.equal(res.files, 1);
  assert.equal(usage.length, 4);
  assert.equal(usage[0].model, "deepseek-v4-1-flash");
  assert.equal(usage[0].input, 1000);
  assert.equal(usage[0].output, 250);          // 200 + 50 reasoning
  assert.equal(usage[0].cacheRead, 3000);
  assert.equal(usage[0].cacheWrite, 100);
  assert.equal(usage[1].model, "deepseek-v4-1-flash");
  assert.equal(usage[2].session, "s1");        // reply from child session s2 is folded into root s1
  assert.equal(usage[2].model, "glm-5-3");
  assert.equal(usage[2].output, 50);           // 20 + 30 reasoning
  assert.deepEqual(prompts.map((p) => p.text), ["build the audiobook site", "add a pricing page", "write a blog post"]);
  assert.deepEqual(tools.map((t) => t.name), ["Bash", "Read"]);
});

test("Aggregator puts OpenCode into the same stats shape as the other agents", async () => {
  const agg = new Aggregator(Y);
  await collect(agg);
  const s = agg.finish();
  assert.equal(s.totals.tokens, 1000 + 3000 + 100 + 250 + 110 + 550 + 205);
  assert.equal(s.totals.output, 315);
  assert.equal(s.totals.prompts, 3);
  assert.equal(s.totals.sessions, 2);          // s1 (with s2 folded in) and s3
  assert.equal(s.totals.projects, 2);
  assert.deepEqual(s.sources.map((x) => [x.label, x.tokens, x.sessions, x.prompts]), [["OpenCode", 5215, 2, 3]]);
  assert.deepEqual(s.models.map((m) => [m.label, m.provider, m.tokens]), [
    ["DeepSeek V4.1 Flash", "DeepSeek", 4460],
    ["GLM 5.3", "Zhipu", 550],
    ["GPT-6 Luna", "OpenAI", 205],
  ]);
  assert.deepEqual(s.projects.map((p) => [p.name, p.tokens]), [["thulika", 5010], ["blog", 205]]);
  assert.deepEqual(s.tools.map((t) => [t.name, t.calls]), [["Bash", 1], ["Read", 1]]);
  assert.equal(s.coverage.sources[0].note, "per reply, from OpenCode's local database");
});

test("read() survives garbage collection mid-iteration", () => {
  const mem = new DatabaseSync(":memory:");
  mem.exec(SCHEMA);
  mem.prepare("insert into session_v2 values (?, ?, ?)").run("big", null, "/home/alice/big");
  const ins = mem.prepare("insert into session_message values (?, ?, ?, ?, ?)");
  const N = 20000;
  mem.exec("begin");
  for (let i = 0; i < N; i++) {
    ins.run(`m${i}`, "big", "user", ts(0) + i * 1000, JSON.stringify({ text: `prompt ${i}`, time: { created: ts(0) + i * 1000 } }));
  }
  mem.exec("commit");

  const gc = globalThis.gc ?? (() => { throw new Error("run with --expose-gc"); });
  let prompts = 0;
  const sink = { prompt: () => { if (++prompts % 500 === 0) { new Array(2e5).fill({}); gc(); } }, usage() {}, tool() {} };
  read(mem, sink);
  mem.close();
  assert.equal(prompts, N);
});
