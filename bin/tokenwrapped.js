#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { Aggregator } from "../src/stats.js";
import * as claude from "../src/collectors/claude.js";
import * as codex from "../src/collectors/codex.js";
import * as cursor from "../src/collectors/cursor.js";
import * as gemini from "../src/collectors/gemini.js";
import * as opencode from "../src/collectors/opencode.js";
import { pickAgent, buildPrompt, generateInsights, applyHidden } from "../src/insights.js";
import { render } from "../src/render.js";
import { demoPayload } from "../src/demo.js";
import { publish, publishable, unpublish, API, toHandle } from "../src/publish.js";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { wrapYear } from "../src/period.js";

process.removeAllListeners("warning"); // node:sqlite experimental warning

const tty = process.stdout.isTTY;
// how the user launched us, so hints are copy-pasteable (npx yearintokens, npx <url>, or a global install)
function launchSpec() {
  if (/^https?:/.test(process.env.npm_config_package || "")) return process.env.npm_config_package;
  try { // npx keeps the spec in ~/.npm/_npx/<hash>/package.json next to the installed copy
    const pj = JSON.parse(fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
    const spec = pj.dependencies?.yearintokens;
    if (spec && /^https?:/.test(spec)) return spec;
  } catch {}
  return null;
}
const CMD = process.env.TOKENWRAPPED_CMD || (launchSpec() ? `npx ${launchSpec()}` : "npx yearintokens");
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = c("32"), dim = c("2"), bold = c("1"), red = c("31");
const n = (x) => Math.round(x).toLocaleString("en-US");
const compact = (x) => (x >= 1e9 ? (x / 1e9).toFixed(1) + "B" : x >= 1e6 ? (x / 1e6).toFixed(1) + "M" : x >= 1e3 ? (x / 1e3).toFixed(0) + "K" : String(x));

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    year: { type: "string" }, name: { type: "string" }, out: { type: "string" },
    agent: { type: "string" }, accent: { type: "string" }, "no-agent": { type: "boolean" }, demo: { type: "boolean" },
    yes: { type: "boolean", short: "y" }, "hide-projects": { type: "boolean" }, help: { type: "boolean", short: "h" },
    handle: { type: "string" }, new: { type: "boolean" },
  },
});

const HELP = `
  ${bold("tokenwrapped")} — your year in tokens, across every agent.

  ${bold("Usage")}
    ${CMD}                 scan transcripts, write the story, build wrapped.html
    ${CMD} render          re-render after hand-editing wrapped.json
    ${CMD} publish         upload it and get a share link
    ${CMD} unpublish       take it down

  ${bold("Options")}
    --year <YYYY>        which year (default: this year; in Jan to mid-Feb, last year)
    --name "Alex"        name on the cover
    --accent green       green | blue | purple | orange | pink | mono
    --agent claude|codex|gemini   which local agent writes the story (default: first found)
    --no-agent           numbers only, skip the AI-written story
    --hide-projects      don't publish project names
    --handle alex        your link: tokenwrapped.com/alex-<year> (publish asks if not given)
    --new                publish as a new link instead of replacing your last one
    --out DIR            output folder (default: ./tokenwrapped-<year>)
    --demo               build with sample data
    -y, --yes            don't ask for confirmation
`;

async function askText(q, def = "") {
  if (opt.yes || !process.stdin.isTTY) return def;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${q} ${def ? dim(`(${def}) `) : ""}`)).trim();
  rl.close();
  return a || def;
}
function guessName() {
  try { const n = spawnSync("git", ["config", "user.name"], { encoding: "utf8" }).stdout.trim(); if (n) return n.split(/\s+/)[0]; } catch {}
  try { const u = os.userInfo().username; if (u && !/^(root|user|admin)$/i.test(u)) return u.charAt(0).toUpperCase() + u.slice(1); } catch {}
  return "";
}

async function ask(q, def = true) {
  if (opt.yes) return true;
  if (!process.stdin.isTTY) return def;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${q} ${dim(def ? "[Y/n]" : "[y/N]")} `)).trim().toLowerCase();
  rl.close();
  return a ? a.startsWith("y") : def;
}

const year = Number(opt.year) || wrapYear();   // Jan – mid Feb: the year that just ended
const outDir = path.resolve(opt.out || `tokenwrapped-${year}`);
const files = { json: path.join(outDir, "wrapped.json"), html: path.join(outDir, "wrapped.html"), receipt: path.join(outDir, ".published.json") };

async function build() {
  console.log(`\n  ${bold("token")}${green(bold("wrapped"))} ${dim("· " + year)}\n`);
  if (!opt.year && year < new Date().getFullYear()) console.log(dim(`  showing ${year}, the year that just ended. For ${year + 1} so far: --year ${year + 1}\n`));
  fs.mkdirSync(outDir, { recursive: true });

  if (opt.demo) {
    const payload = { ...demoPayload(year), theme: { accent: opt.accent || "green" } };
    fs.writeFileSync(files.json, JSON.stringify(payload, null, 2));
    fs.writeFileSync(files.html, render(payload));
    console.log(`  Demo built → ${files.html}\n`);
    return;
  }

  const agg = new Aggregator(year);
  let claudeFound = false;
  for (const col of [claude, codex, cursor, gemini, opencode]) {
    const t = Date.now();
    process.stdout.write(`  ${dim("reading")} ${col.label.padEnd(22)}`);
    try {
      const r = await col.collect(agg);
      const extra = r.backfilledDays || r.backfilledPrompts ? ` · +${r.backfilledPrompts} prompts, +${r.backfilledDays} days from history` : "";
      console.log(r.files || extra ? `${green("✓")} ${dim(`${r.files} file${r.files === 1 ? "" : "s"}${extra} · ${((Date.now() - t) / 1000).toFixed(1)}s`)}` : dim(r.note || "not found"));
      if (col === claude) claudeFound = r.files > 0;
    } catch (e) {
      console.log(red("✗ ") + dim(e.message));
    }
  }

  const stats = agg.finish({ name: opt.name });
  if (!stats.totals.tokens && !stats.totals.sessions) {
    console.log(`\n  No agent activity found for ${year}. Try --year ${year - 1}, or --demo to see what it looks like.\n`);
    process.exit(1);
  }

  console.log(`
  ${bold(compact(stats.totals.tokens))} tokens · ${n(stats.totals.prompts)} prompts · ${n(stats.totals.sessions)} sessions · ${stats.totals.activeDays} active days
  ${dim("top model")}  ${stats.models[0]?.label ?? "—"}    ${dim("top agent")}  ${stats.sources[0]?.label ?? "—"}    ${dim("streak")}  ${stats.totals.longestStreak} days
`);
  // the receipt: which dates each source actually covered, and how it was counted
  console.log(dim(`  data used (${stats.method.year}, days in ${stats.method.timezone}):`));
  for (const c of stats.coverage.sources) {
    const range = c.from ? `${c.from} → ${c.to}` : `no ${year} activity`;
    console.log(`    ${c.label.padEnd(12)} ${range.padEnd(26)} ${c.yearTokens ? compact(c.yearTokens).padStart(6) + " tokens" : ""}${c.activityFrom ? dim(`  (prompts back to ${c.activityFrom})`) : ""}${c.activityTo ? dim(`  (prompts through ${c.activityTo})`) : ""}`);
    console.log(dim(`    ${"".padEnd(12)} ${c.note}`));
  }
  if (stats.coverage.allTimeTokens > stats.totals.tokens * 1.01) console.log(dim(`  all time on this computer: ${compact(stats.coverage.allTimeTokens)} tokens`));
  console.log("");

  let insights = {};
  const agent = opt["no-agent"] ? null : pickAgent(opt.agent);
  if (!opt["no-agent"] && !agent) console.log(dim("  No local agent CLI found (claude, codex, gemini) — building with numbers only.\n"));
  if (agent) {
    const digest = agg.digest(stats);
    const ok = await ask(`  Let your local ${bold(agent.label)} read ${digest.sessions.length} scrubbed session openers to write your story?`);
    if (ok) {
      const t = Date.now();
      try {
        const r = await generateInsights(agent, buildPrompt(stats, digest), {
          onTick: () => tty && process.stdout.write(`\r  ${dim(`${agent.label} is writing… ${Math.round((Date.now() - t) / 1000)}s`)}`),
        });
        insights = r.insights;
        const hidden = r.hideProjects.filter((p) => stats.projects.some((x) => x.name === p));
        applyHidden(stats, hidden);
        console.log(`\r  ${green("✓")} story written by ${agent.label}${" ".repeat(20)}\n  ${dim("persona:")} ${insights.persona?.title}`);
        if (hidden.length) console.log(`  ${dim("kept private:")} ${hidden.join(", ")}`);
        console.log("");
      } catch (e) {
        console.log(`\r  ${red("✗")} ${agent.label} couldn't write the story (${e.message.slice(0, 160)}). Using numbers only.\n`);
      }
    }
  }

  const payload = { stats, insights, theme: { accent: opt.accent || "green" } };
  fs.writeFileSync(files.json, JSON.stringify(payload, null, 2));
  fs.writeFileSync(files.html, render(payload));
  console.log(`  ${green("✓")} ${bold("wrapped.html")} → ${files.html}
  ${dim("open it, press → or tap to play.  When you like it:")}  ${CMD} publish
`);
  if (claudeFound) console.log(dim(`  tip: Claude Code deletes transcripts after 30 days by default. Add "cleanupPeriodDays": 400 to
       ~/.claude/settings.json so next year's wrapped has the whole year.\n`));
}

async function doPublish() {
  if (!fs.existsSync(files.json)) { console.log(`  Nothing to publish yet — run ${bold(CMD)} first.`); process.exit(1); }
  const raw = JSON.parse(fs.readFileSync(files.json, "utf8"));
  // the name on the wrap and the link: --name / --handle, else ask (suggesting git/OS name)
  const name = (opt.name ?? raw.stats.name ?? (await askText(`  Name to show on your wrap?`, guessName()))) || "";
  raw.stats.name = name.trim().slice(0, 24) || null;
  const payload = publishable(raw, { hideProjects: opt["hide-projects"] });
  const s = payload.stats, i = payload.insights;
  let handle = toHandle(opt.handle ?? (await askText(`  Your link: tokenwrapped.com/____-${s.year}`, toHandle(name))));
  const words = [i.openingLine, i.persona.title && `${i.persona.title} — ${i.persona.line}`, ...i.themes.map((t) => `${t.emoji} ${t.label}: ${t.blurb}`),
    ...i.months.map((m) => `month ${m.month}: ${m.headline}`), i.biggestDay, ...i.funFacts, i.signoff].filter(Boolean);
  console.log(`
  ${bold("This is everything that will be public")} ${dim("(no transcripts, no prompts):")}
    numbers   tokens, sessions, prompts, daily totals, hours, models, agents, tools
    name      ${s.name || dim("none")}
    projects  ${s.projects.length ? s.projects.map((p) => p.name).join(", ") : dim("hidden")}
    words written about you:
${words.length ? words.map((w) => `      · ${w}`).join("\n") : dim("      none")}

  ${dim(`Anything off? Edit ${files.json}, run '${CMD} render', then publish again.`)}
  ${dim("Use --hide-projects to drop project names.")}
`);
  const prev = !opt.new && fs.existsSync(files.receipt) ? JSON.parse(fs.readFileSync(files.receipt, "utf8")) : null;
  const where = handle ? `tokenwrapped.com/${handle}-${s.year}` : API.replace(/\/api$/, "").replace(/^https?:\/\//, "");
  if (!(await ask(`  Publish to ${where}${prev ? ` (replaces ${prev.url.replace(/^https?:\/\//, "")})` : ""}?`, false))) return;
  let r;
  for (let tries = 0; ; tries++) {
    try { r = await publish(payload, { ...(handle ? { handle } : {}), ...(prev ? { replace: { slug: prev.slug, deleteToken: prev.deleteToken } } : {}) }); break; }
    catch (e) {
      if (!e.taken || tries > 3) throw e;
      console.log(`  ${red("✗")} ${e.message}`);
      if (opt.yes || !process.stdin.isTTY) {        // agents: stop and let the person choose
        console.log(`  Try another, e.g. --handle ${e.suggestion}`);
        process.exit(2);
      }
      const next = toHandle(await askText(`  Try another link name:`, e.suggestion || ""));
      if (!next || next === handle) throw e;
      handle = next;
    }
  }
  fs.writeFileSync(files.receipt, JSON.stringify({ ...r, publishedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  if (raw.stats.name !== undefined) fs.writeFileSync(files.json, JSON.stringify(raw, null, 2)); // remember the chosen name
  fs.writeFileSync(files.html, render({ ...payload, url: r.url }));
  console.log(`\n  ${green("✓")} live at ${bold(r.url)}\n  ${dim(`delete token saved to ${files.receipt} — run '${CMD} unpublish' to take it down`)}\n`);
}

async function doUnpublish() {
  if (!fs.existsSync(files.receipt)) { console.log("  No published wrapped found in " + outDir); process.exit(1); }
  const r = JSON.parse(fs.readFileSync(files.receipt, "utf8"));
  if (!(await ask(`  Delete ${r.url}?`, false))) return;
  await unpublish(r.slug, r.deleteToken);
  fs.rmSync(files.receipt);
  console.log(`  ${green("✓")} deleted`);
}

// Self-update: npx caches URL installs forever, so hop to the newest release when there is one.
async function maybeUpdate() {
  if (process.env.TOKENWRAPPED_NO_UPDATE || opt.help) return;
  const me = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  let latest;
  try { latest = await (await fetch(`${API.replace(/\/api$/, "")}/cli/latest.json`, { signal: AbortSignal.timeout(2000) })).json(); } catch { return; }
  const newer = (a, b) => { const [x, y] = [a, b].map((v) => v.split(".").map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  if (!latest?.version || !newer(latest.version, me)) return;
  console.log(dim(`  updating tokenwrapped ${me} → ${latest.version}…`));
  const r = spawnSync("npx", ["--yes", latest.url, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, TOKENWRAPPED_NO_UPDATE: "1", TOKENWRAPPED_CMD: CMD } });
  process.exit(r.status ?? 1);
}
await maybeUpdate();

const cmd = positionals[0] || "build";
if (opt.help) console.log(HELP);
else if (cmd === "build") await build();
else if (cmd === "render") {
  if (!fs.existsSync(files.json)) { console.log(`  No ${files.json} yet — run ${bold(CMD)} first.`); process.exit(1); }
  fs.writeFileSync(files.html, render(JSON.parse(fs.readFileSync(files.json, "utf8"))));
  console.log(`  ${green("✓")} re-rendered ${files.html}`);
}
else if (cmd === "publish") await doPublish();
else if (cmd === "unpublish") await doUnpublish();
else console.log(HELP);
