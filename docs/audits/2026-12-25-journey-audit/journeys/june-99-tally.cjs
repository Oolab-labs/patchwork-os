#!/usr/bin/env node
// Merge what the june-0*.cjs scripts recorded into the counts: of the June
// audit's high-priority items on the four journeys, how many are still present
// on the running dashboard.
//
//   node june-99-tally.cjs <instance> <dashboard-url>
//
// Reads $AUDIT_ROOT/evidence/june/<instance>/june-0*/june-0*.json and the scout's
// list ($AUDIT_ROOT/scouts/june-audit.json: id, journey, screen, claim, and the
// status the scout read from source). Opens no page. Writes june-tally.json and
// june-tally.md beside the records and prints the counts.
const fs = require("node:fs");
const path = require("node:path");
const J = require("./june-lib.cjs");

const { instance } = J.args("june-99-tally.cjs");
const root = J.evDir(instance, "");
const scout = JSON.parse(fs.readFileSync(path.join(J.lib.auditRoot(), "scouts", "june-audit.json"), "utf8")).items;

const seen = {};
for (const d of fs.readdirSync(root).filter((n) => /^june-0\d/.test(n)).sort()) {
  const f = path.join(root, d, `${d}.json`);
  if (!fs.existsSync(f)) continue;
  const rec = JSON.parse(fs.readFileSync(f, "utf8"));
  for (const [id, v] of Object.entries(rec.items || {})) seen[id] = { ...v, script: `${d}.cjs`, at: rec.finishedAt };
}

// The scout's words, reduced to the same four labels where they map.
const scoutLabel = (s) => (/^still/.test(s) ? "still present" : /^fixed/.test(s) ? "fixed" : /cannot tell/.test(s) ? "cannot tell" : s);

const rows = scout.map((it) => {
  const mine = seen[it.id];
  return {
    id: it.id,
    journeys: String(it.journey).split(",").map((x) => x.trim()),
    screen: it.screen,
    claim: it.claim,
    scout: scoutLabel(it.status_from_source),
    status: mine ? mine.status : "not checked",
    agrees: mine ? scoutLabel(it.status_from_source) === mine.status : null,
    saw: mine ? mine.saw : null,
    script: mine ? mine.script : null,
  };
});

const num = (id) => Number(id.slice(2));
const perPage = rows.filter((r) => num(r.id) <= 47);
const themes = rows.filter((r) => num(r.id) > 47);
const count = (list) => {
  const c = { "still present": 0, fixed: 0, changed: 0, "not observable": 0, "not checked": 0 };
  for (const r of list) c[r.status] = (c[r.status] || 0) + 1;
  return c;
};
const byJourney = (list) => {
  const out = {};
  for (const j of ["1", "2", "3", "4"]) out[j] = { items: list.filter((r) => r.journeys.includes(j)).length, ...count(list.filter((r) => r.journeys.includes(j))) };
  return out;
};

const tally = {
  instance,
  at: new Date().toISOString(),
  perPageItems: { total: perPage.length, ...count(perPage), byJourney: byJourney(perPage) },
  themes: { total: themes.length, ...count(themes), byJourney: byJourney(themes) },
  all: { total: rows.length, ...count(rows) },
  scoutFromSource: { perPage: perPage.reduce((c, r) => ((c[r.scout] = (c[r.scout] || 0) + 1), c), {}) },
  disagreements: rows.filter((r) => r.agrees === false).map((r) => ({ id: r.id, scout: r.scout, running: r.status })),
  rows,
};
fs.writeFileSync(path.join(root, "june-tally.json"), `${JSON.stringify(tally, null, 2)}\n`);

const line = (c) => `still present ${c["still present"]} · fixed ${c.fixed} · changed ${c.changed} · not observable ${c["not observable"]}${c["not checked"] ? ` · NOT CHECKED ${c["not checked"]}` : ""}`;
const md = [];
md.push("| id | journey | screen | scout (source) | running page | what was rendered |");
md.push("|---|---|---|---|---|---|");
for (const r of rows) md.push(`| ${r.id} | ${r.journeys.join(",")} | ${r.screen.replace(/\|/g, "/")} | ${r.scout} | **${r.status}**${r.agrees === false ? " ≠" : ""} | ${(r.saw || "").replace(/\|/g, "/").replace(/\n/g, " ")} |`);
fs.writeFileSync(path.join(root, "june-tally.md"), `${md.join("\n")}\n`);

console.log(`47 per-page items: ${line(tally.perPageItems)}`);
for (const j of ["1", "2", "3", "4"]) console.log(`  journey ${j} (${tally.perPageItems.byJourney[j].items} items): ${line(tally.perPageItems.byJourney[j])}`);
console.log(`6 cross-cutting themes: ${line(tally.themes)}`);
for (const j of ["1", "2", "3", "4"]) console.log(`  journey ${j} (${tally.themes.byJourney[j].items} themes): ${line(tally.themes.byJourney[j])}`);
console.log(`scout, read from source (47): ${Object.entries(tally.scoutFromSource.perPage).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
console.log(`scout and running page disagree on: ${tally.disagreements.map((d) => `${d.id} (${d.scout} → ${d.running})`).join(", ") || "none"}`);
process.exit(tally.all["not checked"] ? 1 : 0);
