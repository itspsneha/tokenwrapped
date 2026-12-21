// tokenwrapped.com — Cloudflare Worker + Workers KV.
//   GET    /                   landing page
//   GET    /demo               sample story
//   GET    /:slug              someone's story (rendered from stored JSON with *our* template)
//   POST   /api/publish        { stats, insights, theme }  -> { url, slug, deleteToken }
//   DELETE /api/w/:slug        Authorization: Bearer <deleteToken | ADMIN_TOKEN>
// We never accept or host user HTML: only validated JSON, rendered via textContent, under a strict CSP.
import TEMPLATE from "../template/wrapped.html";
import LANDING from "../template/landing.html";
import FAQ from "../template/faq.json";
import JSONLD from "../template/jsonld.json";
import PAGES from "../template/pages.json";
import BUILD from "./build-info.json";            // written by scripts/release.sh
import { wrapYear } from "../src/period.js";
import { sanitizePayload } from "../src/validate.js";
import { safeJSON } from "../src/render-core.js";
import { demoPayload } from "../src/demo.js";
import { analyticsSnippet, proxyIngest, serverEvent } from "./analytics.js";

const MAX_BODY = 200_000;
const CLI_VERSION = BUILD.version;                 // set from package.json by scripts/release.sh
const SITE_UPDATED = BUILD.date;                   // release date: landing "updated" line, sitemap lastmod
const CLI_TARBALL = (v) => `yearintokens-${v}.tgz`;
const SLUG = /^[a-z0-9-]{4,60}$/;
const RESERVED = new Set(["llms", "sitemap", "faq", "claude-code-wrapped", "codex-wrapped", "cursor-wrapped", "antigravity-wrapped", "opencode-wrapped", "api", "demo", "about", "privacy", "admin", "www", "static", "assets", "favicon.ico", "robots.txt", "cli", "skill"]);

const csp = (frameAncestors) => [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",     // our inline scripts + PostHog's loader served from /ingest on our own origin; user data is JSON-escaped and rendered via textContent
  "connect-src 'self' https://cloudflareinsights.com",                    // analytics go to /ingest on this origin
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "frame-src 'self'",
  "base-uri 'none'", "form-action 'none'", `frame-ancestors ${frameAncestors}`,
].join("; ");

const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "permissions-policy": "camera=(), microphone=(), geolocation=()" };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*", ...SEC } });
const html = (body, { cache = "public, max-age=300", frame = "'self'" } = {}) =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": csp(frame), "cache-control": cache, ...SEC } });
const story = (payload, origin, slug) => noindex(slug !== "demo", html(shareMeta(TEMPLATE, payload, `${origin}/${slug}`)
  .replace("<!--TW_ANALYTICS-->", () => analyticsSnippet(slug === "demo" ? "demo" : "wrap")).replace("__TW_DATA__", () => safeJSON({ ...payload, url: `${origin}/${slug}` }))));
// Preview card when a wrap link is posted on X, LinkedIn, WhatsApp...: "Alex's 2026 in tokens", "5.3B tokens · Codex · The Midnight Refactorer"
const shortNum = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n || 0));
function shareMeta(page, p, link) {
  const s = p.stats || {};
  const title = `${s.name ? `${s.name}’s` : "My"} ${s.year || ""} in tokens · tokenwrapped`.replace(/\s+/g, " ");
  const bits = [s.totals?.tokens ? `${shortNum(s.totals.tokens)} tokens` : null, s.sources?.[0]?.label, s.models?.[0]?.label, p.insights?.persona?.title].filter(Boolean);
  const desc = `${bits.join(" · ")}. Make yours in a minute with Claude Code, Codex or Cursor.`;
  return page.replace("<title>tokenwrapped</title>", () => `<title>${esc(title)}</title>`)
    .replace('<meta property="og:title" content="tokenwrapped">', () => `<meta property="og:title" content="${esc(title)}">`)
    .replace(/<meta property="og:description" content="[^"]*">/, () => `<meta property="og:description" content="${esc(desc)}">
<meta name="description" content="${esc(desc)}">
<meta property="og:url" content="${esc(link)}">
<meta property="og:image" content="https://tokenwrapped.com/img/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://tokenwrapped.com/img/og.png">`);
}
const noindex = (on, res) => { if (on) res.headers.set("x-robots-tag", "noindex, noarchive"); return res; };
// Homepage and the per-agent pages (/claude-code-wrapped ...) share landing.html. Questions live in template/faq.json
// and template/pages.json and are rendered twice, as visible HTML and as FAQPage JSON-LD, so the two never drift.
// "{year}" in the copy is the wrap year (see src/period.js), so nothing needs editing on Jan 1.
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const FAQ_BY_ID = Object.fromEntries(FAQ.faq.map((f) => [f.id, f]));
const HOME = {
  title: "tokenwrapped — AI Wrapped {year} for Claude Code, Codex and Cursor",
  description: "Free, open-source Wrapped for AI coding agents: see your {year} tokens, top models, streaks and busiest hours from Claude Code, Codex, Cursor, Gemini CLI, Antigravity and OpenCode as a story you can share. Paste one prompt; nothing is uploaded.",
  h1: "Your year with AI, <em>wrapped.</em>",
  lede: "tokenwrapped is a free, open-source Wrapped for Claude Code, Codex, Cursor, Gemini CLI, Antigravity and OpenCode: your {year} token total, top models, streaks and busiest hours, as a short story you can share in about a minute.",
};
const pageCache = new Map();
function renderPage(slug, year) {
  const key = `${slug}:${year}`;
  if (pageCache.has(key)) return pageCache.get(key);
  const page = slug ? PAGES[slug] : HOME;
  const fill = (t) => String(t).replaceAll("{year}", year).replaceAll("{prev}", year - 1);
  const faq = slug ? [...page.faq, ...page.more.map((id) => FAQ_BY_ID[id])] : FAQ.faq;
  let lastGroup = null;
  const faqHtml = faq.map((f) => {
    const g = !slug && f.group !== lastGroup ? `      <p class="fgroup">${esc((lastGroup = f.group))}</p>\n` : "";
    return `${g}      <h3>${esc(fill(f.q))}</h3><p>${esc(fill(f.a))}</p>`;
  }).join("\n");
  const canonical = `https://tokenwrapped.com/${slug || ""}`;
  const ld = JSON.stringify({ ...JSONLD, "@graph": [...JSONLD["@graph"],
    { "@type": "FAQPage", url: canonical, mainEntity: faq.map((f) => ({ "@type": "Question", name: fill(f.q), acceptedAnswer: { "@type": "Answer", text: fill(f.a) } })) }] }).replace(/</g, "\\u003c");
  const html = LANDING.replace("<!--TW_ANALYTICS-->", () => analyticsSnippet("landing"))
    .replace("__FAQ_HTML__", () => faqHtml).replace("__JSONLD__", () => ld)
    .replaceAll("__TITLE__", () => esc(fill(page.title))).replaceAll("__DESC__", () => esc(fill(page.description)))
    .replaceAll("__CANONICAL__", canonical).replace("__H1__", () => page.h1).replace("__LEDE__", () => esc(fill(page.lede)))
    .replaceAll("__YEAR__", String(year)).replaceAll("__VERSION__", CLI_VERSION).replaceAll("__DATE__", SITE_UPDATED)
    .replace("__DATEH__", new Date(SITE_UPDATED + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }));
  pageCache.set(key, html);
  return html;
}

// Search engines and AI assistants may read the public pages. Personal wraps (/<name>-2026) are reachable by
// link but carry noindex, and training crawlers only get the public pages (home, /about, the per-agent pages...).
const ROBOTS = `User-agent: *
Content-Signal: search=yes, ai-input=yes
Allow: /

User-agent: GPTBot
User-agent: ClaudeBot
User-agent: Applebot-Extended
User-agent: CCBot
User-agent: meta-externalagent
User-agent: Bytespider
Allow: /$
${Object.keys(PAGES).map((p) => `Allow: /${p}$`).join("\n")}
Allow: /demo
Allow: /skill.md
Allow: /llms.txt
Allow: /img/
Disallow: /

Sitemap: https://tokenwrapped.com/sitemap.xml
`;
const SITEMAP = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${["/", ...Object.keys(PAGES).map((p) => `/${p}`), "/demo", "/skill.md", "/llms.txt"].map((p) => `  <url><loc>https://tokenwrapped.com${p}</loc><lastmod>${SITE_UPDATED}</lastmod></url>`).join("\n")}
</urlset>
`;

async function sha256(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randomId(n) {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789", bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}
const kebab = (s) => (s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);
// keep obvious impersonation / abuse out of custom links
const BLOCKED = /(^|-)(admin|support|official|anthropic|openai|google|cloudflare|login|verify|security|fuck|shit|nazi|porn)(-|$)/;
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const { pathname } = url;

    // canonical host
    if (url.hostname === "www.tokenwrapped.com") return Response.redirect(`https://tokenwrapped.com${pathname}${url.search}`, 301);

    const ingest = await proxyIngest(req, url);
    if (ingest) return ingest;

    if (req.method === "OPTIONS") return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, DELETE", "access-control-allow-headers": "content-type, authorization" } });

    if (pathname === "/api/publish" && req.method === "POST") {
      if (env.PUBLISH_LIMITER) {
        const { success } = await env.PUBLISH_LIMITER.limit({ key: req.headers.get("cf-connecting-ip") || "anon" });
        if (!success) return json({ error: "Too many uploads, try again in a minute." }, 429);
      }
      if (+(req.headers.get("content-length") || 0) > MAX_BODY) return json({ error: "payload too large" }, 413);
      const raw = await req.text();
      if (raw.length > MAX_BODY) return json({ error: "payload too large" }, 413);
      let body, payload;
      try { body = JSON.parse(raw); payload = sanitizePayload(body); } catch (e) { return json({ error: `invalid payload: ${e.message}` }, 400); }
      const year = payload.stats.year;

      // Is the caller replacing a link they already own? (proved with that link's delete token)
      let replacing = null;
      if (body.replace && typeof body.replace.slug === "string" && typeof body.replace.deleteToken === "string" && SLUG.test(body.replace.slug)) {
        const { metadata } = await env.WRAPS.getWithMetadata(`w:${body.replace.slug}`);
        if (metadata && (await sha256(body.replace.deleteToken)) === metadata.deleteHash) replacing = body.replace.slug;
      }

      // Custom handle -> tokenwrapped.com/<handle>-<year>; otherwise name-based with a random suffix.
      let slug;
      if (body.handle != null) {
        const handle = kebab(String(body.handle)).slice(0, 30);
        if (handle.length < 2 || RESERVED.has(handle) || BLOCKED.test(handle)) return json({ error: "That link name isn't allowed. Try another." }, 400);
        slug = `${handle}-${year}`;
        if (slug !== replacing && (await env.WRAPS.get(`w:${slug}`)) !== null)
          return json({ error: `tokenwrapped.com/${slug} is taken.`, taken: true, suggestion: `${handle}-${randomId(3)}` }, 409);
      } else {
        const base = kebab(payload.stats.name);
        slug = `${base ? base + "-" : ""}${year}-${randomId(6)}`;
      }

      const deleteToken = randomId(32);
      await env.WRAPS.put(`w:${slug}`, JSON.stringify(payload), {
        metadata: { deleteHash: await sha256(deleteToken), createdAt: new Date().toISOString() },
      });
      if (replacing && replacing !== slug) await env.WRAPS.delete(`w:${replacing}`);
      serverEvent(ctx, "wrap_published", { year, custom_link: body.handle != null, replaced: !!replacing });
      return json({ url: `${url.origin}/${slug}`, slug, deleteToken, replaced: replacing || undefined });
    }

    const del = pathname.match(/^\/api\/w\/([a-z0-9-]+)$/);
    if (del && req.method === "DELETE") {
      const key = `w:${del[1]}`;
      const { value, metadata } = await env.WRAPS.getWithMetadata(key);
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const isAdmin = !!env.ADMIN_TOKEN && timingSafeEqual(token, env.ADMIN_TOKEN);
      if (!value || !token || (!isAdmin && (await sha256(token)) !== metadata?.deleteHash)) return json({ error: "not found" }, 404);
      await env.WRAPS.delete(key);
      return json({ ok: true });
    }

    if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "method not allowed" }, 405);
    if (pathname === "/") {
      // agents that ask for markdown get the llms.txt summary instead of the HTML page
      if (/text\/markdown/.test(req.headers.get("accept") || "")) {
        const md = await env.ASSETS.fetch(new Request(`${url.origin}/llms.txt`));
        return new Response(md.body, { headers: { "content-type": "text/markdown; charset=utf-8", "vary": "accept", ...SEC } });
      }
      const res = html(renderPage("", wrapYear()), { frame: "'none'" });
      res.headers.set("link", '</llms.txt>; rel="alternate"; type="text/markdown"');
      res.headers.set("vary", "accept");
      return res;
    }
    if (pathname === "/demo") return story(demoPayload(wrapYear()), url.origin, "demo");
    if (Object.hasOwn(PAGES, pathname.slice(1))) return html(renderPage(pathname.slice(1), wrapYear()), { frame: "'none'" });
    if (pathname === "/privacy") return Response.redirect(`${url.origin}/#privacy`, 302);
    // the CLI, without npm: `npx https://tokenwrapped.com/cli`
    // /cli = latest; /cli/<version> = that exact version (a new URL per release, so npx never reuses a stale copy)
    if (pathname === "/cli/latest.json") {
      serverEvent(ctx, "cli_started", { latest: CLI_VERSION });   // the CLI checks for updates on every run; nothing about the machine is sent
      return json({ version: CLI_VERSION, url: `${url.origin}/cli/${CLI_VERSION}` });
    }
    const cv = pathname.match(/^\/cli(?:\.tgz|\/(\d+\.\d+\.\d+)(?:\.tgz)?)?$/);
    if (cv) {
      const res = await env.ASSETS.fetch(new Request(`${url.origin}/${CLI_TARBALL(cv[1] || CLI_VERSION)}`));
      if (!res.ok) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain", ...SEC } });
      if (req.method === "GET") serverEvent(ctx, "cli_downloaded", { version: cv[1] || CLI_VERSION, via: cv[1] ? "versioned" : "latest" });
      return new Response(res.body, { headers: { "content-type": "application/gzip", "cache-control": cv[1] ? "public, max-age=31536000, immutable" : "public, max-age=300", ...SEC } });
    }
    if (pathname === "/skill" || pathname === "/SKILL.md") return Response.redirect(`${url.origin}/skill.md`, 302);
    // Agent Skills discovery (agentskills.io discovery 0.2.0): lets agents find the skill from the domain alone
    if (pathname === "/.well-known/agent-skills/index.json") {
      const md = await (await env.ASSETS.fetch(new Request(`${url.origin}/_skill.md`))).text();
      const description = (md.match(/^description:\s*(.+)$/m) || [])[1] || "Make your tokenwrapped, a year in review of your AI coding agents.";
      return json({ $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills: [
        { name: "tokenwrapped", type: "skill-md", description, url: "/.well-known/agent-skills/tokenwrapped/SKILL.md", digest: `sha256:${await sha256(md)}` }] });
    }
    if (pathname === "/.well-known/agent-skills/tokenwrapped/SKILL.md") {
      const res = await env.ASSETS.fetch(new Request(`${url.origin}/_skill.md`));
      if (req.method === "GET") serverEvent(ctx, "skill_fetched", { agent: /claude/i.test(req.headers.get("user-agent") || "") ? "claude" : "other", via: "well-known" });
      return new Response(res.body, { status: res.status, headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300", ...SEC } });
    }
    if (pathname === "/skill.md") {
      const res = await env.ASSETS.fetch(new Request(`${url.origin}/_skill.md`));
      if (req.method === "GET") serverEvent(ctx, "skill_fetched", { agent: /claude/i.test(req.headers.get("user-agent") || "") ? "claude" : "other" });
      return new Response(res.body, { status: res.status, headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store", ...SEC } });
    }
    // private numbers for the owner: GET /api/admin/stats with the admin token
    if (pathname === "/api/admin/stats" && req.method === "GET") {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (!env.ADMIN_TOKEN || !timingSafeEqual(token, env.ADMIN_TOKEN)) return json({ error: "not found" }, 404);
      let cursor, total = 0; const byDay = {};
      do {
        const page = await env.WRAPS.list({ prefix: "w:", cursor });
        for (const k of page.keys) { total++; const d = (k.metadata?.createdAt || "").slice(0, 10) || "unknown"; byDay[d] = (byDay[d] || 0) + 1; }
        cursor = page.list_complete ? null : page.cursor;
      } while (cursor);
      return json({ wraps_live: total, by_day: byDay, cli_version: CLI_VERSION });
    }
    if (pathname === "/robots.txt") return new Response(ROBOTS, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
    if (pathname === "/llms.txt") {
      const res = await env.ASSETS.fetch(new Request(`${url.origin}/llms.txt`));
      return new Response(res.body, { status: res.status, headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=3600", ...SEC } });
    }
    if (pathname === "/ba99edba3cf416a7a5afae543e6ca74f.txt") return new Response("ba99edba3cf416a7a5afae543e6ca74f", { headers: { "content-type": "text/plain" } });   // IndexNow key
    if (pathname === "/sitemap.xml") return new Response(SITEMAP(), { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });

    const slug = pathname.slice(1).replace(/\/$/, "");
    if (SLUG.test(slug) && !RESERVED.has(slug)) {
      const stored = await env.WRAPS.get(`w:${slug}`, "json");
      if (stored) return story(sanitizePayload(stored), url.origin, slug);
    }
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain", ...SEC } });
  },
};
