// The site must roll over by itself on Jan 1: no hard-coded years in copy that is shown or sent to agents.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { wrapYear } from "../src/period.js";

test("no hard-coded years in site copy or agent instructions", () => {
  for (const f of ["template/landing.html", "template/faq.json", "template/pages.json", "template/jsonld.json", "server/public/llms.txt", "skill/SKILL.md"]) {
    const text = fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/w3\.org\/2000/g, "");
    const hit = text.match(/\b20[2-3]\d\b/);
    assert.equal(hit, null, `${f} contains the year ${hit?.[0]}; use {year} / __YEAR__ instead`);
  }
});

test("wrap year: the year that just ended until mid-February", () => {
  const at = (s) => wrapYear(new Date(`${s}T12:00:00`));
  assert.equal(at("2027-01-01"), 2026);
  assert.equal(at("2027-02-14"), 2026);
  assert.equal(at("2027-02-15"), 2027);
  assert.equal(at("2026-12-31"), 2026);
  assert.equal(at("2026-06-01"), 2026);
});

test("every agent page names its FAQ ids correctly", () => {
  const faq = JSON.parse(fs.readFileSync(new URL("../template/faq.json", import.meta.url), "utf8")).faq;
  const ids = new Set(faq.map((f) => f.id));
  const pages = JSON.parse(fs.readFileSync(new URL("../template/pages.json", import.meta.url), "utf8"));
  for (const [slug, p] of Object.entries(pages)) for (const id of p.more) assert.ok(ids.has(id), `${slug}: unknown FAQ id ${id}`);
});
