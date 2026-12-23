---
name: tokenwrapped
description: Make the user's tokenwrapped, a Spotify-Wrapped-style year in review of their AI coding agents (Claude Code, Codex, Cursor, Gemini CLI, Antigravity, OpenCode), built from transcripts already on their machine, and optionally publish a share link on tokenwrapped.com. Use when the user says "make my tokenwrapped", "my AI wrapped", "Claude Code wrapped", "Codex wrapped", "Cursor wrapped", "token wrapped", "my year in tokens", "my AI year in review", "how many tokens did I use this year", or shares tokenwrapped.com.
---

# tokenwrapped

Turns the transcripts that AI coding agents already keep on this machine into a short, animated story: total tokens, a contribution calendar, top models and agents, peak hours, projects, tools, and a personality. Numbers are computed by the CLI; the words are written by the user's own local agent.

## 0. Can you run commands on the user's computer?

tokenwrapped reads chat logs stored on the user's own computer, so it needs an agent that can run terminal commands there: Claude Code, Codex, Cursor, Gemini CLI, Antigravity or OpenCode.

If you are a chat app without that (ChatGPT, the Claude app or claude.ai, Gemini, Perplexity), don't try to make one and don't invent numbers. Tell the user, in one or two sentences:
- open Claude Code, Codex or Cursor on their computer and paste the same prompt: `Make my tokenwrapped. Follow https://tokenwrapped.com/skill.md`
- or run `npx https://tokenwrapped.com/cli` in a terminal (Node 22 or newer)
- an example is at https://tokenwrapped.com/demo

## 1. Check Node

Run `node -v`. It needs **Node 22.13 or newer**. If it's older, tell the user and stop.

## 2. Build it

```sh
npx --yes https://tokenwrapped.com/cli/0.2.6 --yes
```

(Once it's on npm this is simply `npx yearintokens --yes`.)

- It reads `~/.claude`, `~/.codex`, Cursor's local database, `~/.gemini` and OpenCode's local database (`~/.local/share/opencode/opencode.db`) on this machine only. Nothing is uploaded at this step.
- `--yes` lets the CLI hand a small, scrubbed sample of session openers to the user's local agent CLI (Claude Code, then Codex, then Gemini) to write the story. Add `--no-agent` for numbers only.
- Useful flags: `--year <YYYY>` (e.g. when the user asks for last year; by default it shows the current year, or the year that just ended in January to mid-February), `--name "Alex"`, `--accent green|blue|purple|orange|pink|mono`, `--hide-projects`.
- Output: `./tokenwrapped-<year>/wrapped.html` and `wrapped.json`.

Open `wrapped.html` for the user (macOS: `open tokenwrapped-<year>/wrapped.html`) and tell them: press → or tap to play.

## 3. Review before anything is shared

Read `tokenwrapped-<year>/wrapped.json` and show the user, in a short list: the persona, the themes, the month notes, the fun facts and the project names. Ask if anything should be removed. If so, edit only the text fields in `insights` or remove entries from `stats.projects` (never change numbers), then run the same command with `render` at the end to rebuild the page.

## 4. Publish only when the user asks

If the user wants a share link, first ask them two things:
1. **The name to show** on their wrap (e.g. "Alex").
2. **Their link**: `tokenwrapped.com/<handle>-<year>`. Suggest their name in lowercase (e.g. `alex`); letters, numbers and dashes only.

Then run, from the same folder:

```sh
npx --yes https://tokenwrapped.com/cli/0.2.6 publish --yes --name "Alex" --handle alex
```

- This uploads only the numbers and the short story text (no transcripts, no prompts) and prints their link, e.g. `tokenwrapped.com/alex-<year>`.
- If it says the link is taken, it prints a suggestion; ask the user which they want and run it again with the new `--handle`.
- Publishing again from the same folder **replaces** their previous link (the old one is deleted). Add `--new` to keep both.
- Remove it anytime with `... unpublish --yes` from the same folder.

## Rules

- Never publish without the user's explicit yes.
- Never upload, paste or summarize raw transcripts anywhere.
- Never invent or edit numbers. If the year looks short, it's usually because Claude Code deletes transcripts after 30 days by default; suggest adding `"cleanupPeriodDays": 400` to `~/.claude/settings.json` for next year.
