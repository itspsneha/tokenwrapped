# tokenwrapped

Your year in tokens: a free, open-source Wrapped (year in review) for every AI coding agent you use: Claude Code, Codex, Cursor, Gemini CLI, Antigravity and OpenCode. Total tokens, top models, streaks and busiest hours, as a story you can share. **[tokenwrapped.com](https://tokenwrapped.com)** · [example](https://tokenwrapped.com/demo)

```sh
npx https://tokenwrapped.com/cli            # scan local transcripts → your agent writes the story → wrapped.html
npx https://tokenwrapped.com/cli publish    # upload and get a tokenwrapped.com/<you> link
npx https://tokenwrapped.com/cli unpublish  # take it down
```

Or tell any agent (Claude Code, Codex, Cursor): **"Make my tokenwrapped. Follow https://tokenwrapped.com/skill.md"**.
As a skill for Claude Code, Cursor, Codex and other agents: `npx skills add itspsneha/tokenwrapped`, then ask for your tokenwrapped (or type `/tokenwrapped` in Claude Code). Claude Code only, without npx: `curl -fsSL https://tokenwrapped.com/skill.md --create-dirs -o ~/.claude/skills/tokenwrapped/SKILL.md`.
(Coming to npm as `npx yearintokens`.)

Options: `--year <YYYY>` (default: this year, or last year in January to mid-February), `--name "Alex"`, `--accent green|blue|purple|orange|pink|mono`, `--agent claude|codex|gemini`, `--no-agent`, `--hide-projects`, `--demo`.

Needs Node 22.13 or newer. No dependencies. Works on phones and desktop: the story switches to a 16:9 two-column layout on wide screens.

## How it works

```
 your machine                                                        tokenwrapped.com
┌──────────────────────────────────────────────────────────────┐    ┌───────────────────────┐
│ 1. collect   ~/.claude  ~/.codex  Cursor  ~/.gemini  OpenCode │    │ Cloudflare Worker + KV │
│              ↓ (exact counts, computed in code)               │    │                       │
│ 2. stats     tokens · models · days · hours · tools · projects │    │ validate (allow-list)  │
│              ↓                                                │    │ store JSON             │
│ 3. story     local claude → codex → gemini reads scrubbed     │    │ render with OUR        │
│              session openers, returns JSON copy only          │    │ template + strict CSP  │
│              ↓                                                │    │                       │
│ 4. render    wrapped.html (preview locally)                   │    │ /<slug>  /demo         │
│ 5. publish   stats + story JSON only  ───────────────────────────▶ │ DELETE w/ token        │
└──────────────────────────────────────────────────────────────┘    └───────────────────────┘
```

* **The numbers come from code; the agent writes only the words.** Agents are bad at counting and good at stories.
* **Transcripts never leave the machine.** The local agent sees at most 500 scrubbed, truncated session openers. The server receives only stats and short copy.
* **The server never hosts user HTML.** It stores validated JSON and renders it with its own template. Data is inserted through `textContent` under a strict CSP. A share link can't become a phishing page.

## Sources

| Agent | Where | What we get |
|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl`, plus `history.jsonl` and `stats-cache.json` as fallback | exact tokens per message, model, cwd, tools, prompts |
| Codex | `~/.codex/sessions/**/*.jsonl` + `~/.codex/state_<n>.sqlite` (`threads`) | per-message deltas from session files; for conversations whose file Codex already deleted, the per-conversation `tokens_used` total (= input incl. cached + output) dated by creation |
| Cursor | `globalStorage/state.vscdb` (SQLite) | per-bubble `tokenCount`, composer model, prompts |
| Gemini CLI | `~/.gemini/tmp/*/chats/session-*.json` | per-message tokens, model, tools |
| Antigravity | `~/.gemini/antigravity-cli/conversations/*.db` | sessions + steps (token protobuf not decoded yet) |
| OpenCode | `~/.local/share/opencode/opencode.db` (SQLite) | per-reply tokens (reasoning counted in output), models, tools, prompts; provider-prefixed and free-tier ids merged |

> Claude Code deletes transcripts after 30 days by default. Set `"cleanupPeriodDays": 400` in `~/.claude/settings.json` to keep a full year.

## How dates and tokens are counted

The year runs Jan 1 – Dec 31 in your local timezone; each token is dated by when its message (or, for older Codex conversations, the conversation) happened. Tokens = input + cached input + output, as each agent recorded them. Every wrap ends with a receipt slide listing each source's date range and method, and the CLI prints the same.

## Slides

Terminal cover → total tokens → contribution calendar → biggest day → agent lineup → top models → prompt clock → top projects → most-played tools → themes\* → month index\* → AI personality\* → share card. Slides marked \* are written by the agent and fall back to stats-only copy.

The soundtrack is generated in the browser with Web Audio, so there are no audio files and nothing to license. The layers build with each slide's "mood".

Dev: open `wrapped.html#5p` to jump to slide 5 paused. Run `node scripts/contact-sheet.js wrapped.json sheet.html` to see every slide at once.

## Design

GitHub-style monochrome base that follows the system light/dark setting (with a toggle). The accent color (and the contribution-graph scale built from it) is set with `--accent`, and viewers can cycle it. Headlines are Inter Tight, numbers and notes are JetBrains Mono, written as `// comments`.

## Self-hosting the site

```sh
cd server
npx wrangler kv namespace create WRAPS     # put the id in wrangler.toml
npx wrangler secret put ADMIN_TOKEN        # lets you take down any wrap
npx wrangler deploy
```

Routes: `/` landing · `/demo` sample · `/:slug` a wrap · `POST /api/publish` · `DELETE /api/w/:slug` (owner's delete token or `ADMIN_TOKEN`). Wraps are stored as validated JSON in Workers KV and rendered with the site's own template, under a strict CSP. Personal wraps are excluded from search engines via robots.txt.

Point the CLI at another server with `TOKENWRAPPED_API=https://your-host/api`.
