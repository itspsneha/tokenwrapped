import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

export const HOME = process.env.HOME || process.env.USERPROFILE || "";

export function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

/** Recursively list files under `dir` whose name matches `test`. Never follows symlinks. */
export function walk(dir, test, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, test, out);
    else if (e.isFile() && test(e.name)) out.push(p);
  }
  return out;
}

export async function* lines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield line;
}

export function tryJSON(s) {
  try { return JSON.parse(s); } catch { return null; }
}

/** Local-time YYYY-MM-DD. */
export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function projectName(cwd) {
  if (!cwd) return null;
  const base = path.basename(cwd);
  if (!base || cwd === HOME || /^(tmp|T|scratch|Desktop|Downloads|Documents)$/.test(base)) return null;
  // throwaway dirs: temp folders, agent scratchpads/worktrees, "2026-11-24-some-task-1a2b3c4d"
  if (/\/(tmp|var\/folders|private\/var|\.t3\/scratch|\.claude\/worktrees|\.codex\/worktrees)\//.test(cwd + "/")) return null;
  if (/^\d{4}-\d{2}-\d{2}-/.test(base) || /^(scratch|tmp|temp|worktree)[-_]/i.test(base) || /-[0-9a-f]{6,}$/.test(base)) return null;
  return base;
}

const num = (v) => (Number.isFinite(v) ? v : 0);
export { num };

/** "claude-opus-5-5-20261101" -> "claude-opus-5-5" */
export function normModel(m) {
  if (!m || typeof m !== "string") return "unknown";
  return m.toLowerCase().replace(/\[.*?\]/g, "").replace(/-\d{8}$/, "").replace(/^(anthropic|openai|google)[./]/, "").trim() || "unknown";
}

export function providerOf(model) {
  if (/claude|opus|sonnet|haiku|fable/.test(model)) return "Anthropic";
  if (/gpt|codex|^o\d|openai/.test(model)) return "OpenAI";
  if (/gemini|gemma/.test(model)) return "Google";
  if (/grok/.test(model)) return "xAI";
  if (/deepseek/.test(model)) return "DeepSeek";
  if (/qwen/.test(model)) return "Alibaba";
  if (/llama/.test(model)) return "Meta";
  if (/mistral|codestral|devstral/.test(model)) return "Mistral";
  if (/nemotron/.test(model)) return "NVIDIA";        // common on OpenCode's free tier
  if (/glm/.test(model)) return "Zhipu";
  if (/kimi/.test(model)) return "Moonshot";
  if (/granite/.test(model)) return "IBM";
  if (/composer|cursor/.test(model)) return "Cursor";
  return "Other";
}

/** "claude-opus-5-5" -> "Claude Opus 5.5", "gpt-5.1-codex-max" -> "GPT-5.1 Codex Max" */
export function prettyModel(m) {
  if (m === "unknown") return "Unknown model";
  const parts = m.split("-");
  const out = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (/^\d+$/.test(p) && prev && /\d$/.test(prev) && p.length <= 2) out[out.length - 1] = `${prev}.${p}`;
    else if (/^gpt$/i.test(p)) out.push("GPT");
    else if (/^deepseek$/i.test(p)) out.push("DeepSeek");
    else if (/^glm$/i.test(p)) out.push("GLM");
    else if (/^\d/.test(p) && prev === "GPT") out[out.length - 1] = `GPT-${p}`;
    else out.push(p.charAt(0).toUpperCase() + p.slice(1));
  }
  return out.join(" ");
}

/** Strip obvious secrets / identifiers before any text leaves the collector. */
export function scrub(text, max = 240) {
  return String(text)
    .replace(/\s+/g, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/https?:\/\/\S+/g, "[url]")
    .replace(/(?:\/Users|\/home|[A-Z]:\\Users)[^\s'"`]*/g, "[path]")
    .replace(/\b(sk|pk|rk|ghp|gho|github_pat|xox[abpr]|AKIA|AIza)[-_A-Za-z0-9]{12,}\b/g, "[secret]")
    .replace(/\b[A-Za-z0-9_\-]{32,}\b/g, "[token]")
    .trim()
    .slice(0, max);
}
