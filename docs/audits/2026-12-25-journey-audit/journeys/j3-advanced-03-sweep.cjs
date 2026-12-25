#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900.
// One pass over every page in the Advanced sidebar, by clicking each sidebar
// link, to answer two questions from the screen alone:
//   - while a request waits: which pages show it, and which link to the
//     request's own page (/approvals/<callId>)?
//   - after a decision: which pages show the decision, and what does each say
//     about WHO decided and WHEN?   (criterion g)
//
//   node j3-advanced-03-sweep.cjs <instance> <dashboard-url> [label]
//
// It decides nothing. The call ids it looks for come from the bridge (pending)
// and from the instance's own durable approval log (decided); both are used only
// to recognise links, never to navigate.
const fs = require("node:fs");
const path = require("node:path");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

function knownCallIds(instance) {
  const ids = new Map();
  for (const a of c.pendingFromBridge(instance)) ids.set(a.callId, { state: "pending", tool: a.toolName });
  try {
    const log = fs.readFileSync(path.join(lib.homeDir(instance), ".patchwork", "approval_log.jsonl"), "utf8");
    for (const line of log.split("\n")) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!row.callId) continue;
      const cur = ids.get(row.callId) || { state: "requested" };
      if (row.kind === "request") cur.tool = row.toolName || (row.request && row.request.toolName) || cur.tool;
      if (row.kind === "decision") cur.state = `decided:${row.decision}`;
      if (row.kind === "attribution") cur.attributed = true;
      ids.set(row.callId, cur);
    }
  } catch {
    // no durable log yet
  }
  return ids;
}

(async () => {
  const [instance, base, label = "sweep"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-03-sweep.cjs <instance> <dashboard-url> [label]");
    process.exit(2);
  }
  const walk = `03-sweep-${label}`;
  const dir = c.evidenceDir(instance, walk);
  const { page, record, close } = await c.openOperator(dir, walk);
  const ids = knownCallIds(instance);
  const idList = [...ids.keys()];
  const result = { instance, base, label, startedAt: new Date().toISOString(), known: [...ids.entries()].map(([id, v]) => ({ id: id.slice(0, 8), ...v })), pages: [] };

  await lib.signIn(page, base, instance);
  await lib.settle(page);
  result.menu = await c.menuState(page);
  const labels = result.menu.links;

  for (let i = 0; i < labels.length; i++) {
    const name = labels[i].replace(/\s+\d+\+?$/, "");
    const link = page.locator("aside.app-sidebar a.app-nav-link").nth(i);
    const t0 = Date.now();
    await c.click(page, record, link, `sidebar link "${labels[i]}"`);
    await lib.settle(page, 2500);
    const loadMs = Date.now() - t0;
    const shot = await lib.snap(page, record, dir, `${String(i).padStart(2, "0")}-${name.toLowerCase().replace(/[^a-z]+/g, "-")}`, `sidebar: ${labels[i]}`);
    const found = await page.evaluate((known) => {
      const main = document.querySelector("main") || document.body;
      const text = main.innerText;
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      const wanted = /deleteFile|gitCommit|old-draft|Tidy notes|approv|reject|denied|decided|decision|who |by /i;
      const linksToRequest = [...document.querySelectorAll("a[href]")]
        .filter((a) => known.some((id) => (a.getAttribute("href") || "").includes(id)))
        .map((a) => ({
          text: a.innerText.trim().replace(/\s+/g, " ").slice(0, 160),
          href: a.getAttribute("href").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (m) => `${m.slice(0, 8)}…`),
          inMain: main.contains(a),
          visible: a.offsetParent !== null,
        }));
      const mentions = known.filter((id) => text.includes(id) || text.includes(id.slice(0, 8))).map((id) => id.slice(0, 8));
      return {
        h1: (document.querySelector("h1") || {}).innerText || null,
        lineCount: lines.length,
        matchingLines: lines.filter((l) => wanted.test(l)).slice(0, 60),
        mentionsToolOrTarget: /deleteFile|old-draft/.test(text),
        mentionsCallId: mentions,
        linksToRequest,
        text: text.slice(0, 2500),
      };
    }, idList);
    result.pages.push({ sidebar: labels[i], url: page.url(), loadMs, screenshot: shot, ...found });
  }

  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();

  console.log(`[${instance}] ${label}: ${labels.length} sidebar pages visited; known requests: ${JSON.stringify(result.known)}`);
  for (const p of result.pages) {
    const flags = [];
    if (p.mentionsToolOrTarget) flags.push("names the action or its target");
    if (p.mentionsCallId.length) flags.push(`shows id ${p.mentionsCallId.join(",")}`);
    if (p.linksToRequest.length) flags.push(`${p.linksToRequest.length} link(s) to the request's own page`);
    if (flags.length) console.log(`  ${p.sidebar}: ${flags.join("; ")}`);
  }
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
