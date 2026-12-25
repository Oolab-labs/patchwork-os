#!/usr/bin/env node
// Journey 3, Simple menu: is the one-word request on Butler and Overview a
// property of the harness seed, or of the product?
//
// The harness seed is a tool call over the WebSocket transport, which carries
// no summary. The other common source is the Claude Code hook the installer
// registers, which POSTs to /approvals with `"summary": ""` (read:
// scripts/patchwork-approval-hook.sh:172-179). This script seeds a request of
// exactly that shape through the bridge API (seeding a starting state; nothing
// is run by anyone, the POST only asks for a decision) and records what
// Overview, Butler and the Approvals card show for it. Nothing is decided on
// screen; the request is withdrawn through the API at the end.
//
//   node j3-simple-05-other-source.cjs <instance> <dashboard-url>
const path = require("node:path");
const { spawn } = require("node:child_process");
const h = require("./j3-simple-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-simple-05-other-source.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "05-other-source");
  for (const a of h.pending(instance)) h.bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit reset between walks" });
  await h.sleep(800);
  // the body the installed hook sends for a shell command
  const body = {
    toolName: "Bash",
    specifier: "rm -rf notes/",
    params: { command: "rm -rf notes/" },
    summary: "",
    permissionMode: "",
    sessionId: "",
  };
  const child = spawn(path.join(h.HARNESS, "bridge.sh"), [instance, "POST", "/approvals", JSON.stringify(body)], {
    env: { ...process.env, AUDIT_ROOT: h.auditRoot(), BRIDGE_TIMEOUT: "600" },
    stdio: "ignore",
    detached: true,
  });
  child.unref();
  let entry = null;
  for (let i = 0; i < 20 && !entry; i++) {
    await h.sleep(500);
    entry = h.pending(instance)[0] ?? null;
  }
  const result = { instance, base, seededBody: body, held: entry ? { toolName: entry.toolName, tier: entry.tier, summary: entry.summary, actionClass: entry.actionClass } : null, sizes: [] };
  if (!entry) {
    console.log("the bridge did not hold the hook-shaped request; nothing to show");
    h.writeResult(path.join(dir, "05-other-source.json"), result);
    process.exit(0);
  }
  for (const size of ["desktop", "phone"]) {
    const { context, page, record, close } = await h.openProfile(size, { scale: size === "phone" ? 2 : 1 });
    const out = { size };
    await h.signIn(page, base, instance);
    await h.settle(page, 2500);
    const row = page.locator(".td-today-row").first();
    await row.scrollIntoViewIfNeeded().catch(() => {});
    out.overviewRow = (await row.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    await h.snap(page, record, dir, "overview-row", "first-visit landing, the request's row");
    const nav = size === "desktop" ? page.locator("aside.app-sidebar") : page.locator("nav.mobile-bottom-nav");
    await nav.getByRole("link", { name: /Approvals/ }).first().click();
    await h.settle(page, 2500);
    out.queueCard = (await page.locator("article.apc").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 500);
    await h.snap(page, record, dir, "queue-card", 'pressed "Approvals"');
    const p2 = await context.newPage();
    await p2.goto(base, { waitUntil: "domcontentloaded" });
    await h.settle(p2, 2500);
    const ask = p2.locator('section[aria-labelledby="butler-ask"]');
    out.butlerUrl = p2.url();
    out.butlerAsk = (await ask.first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    out.butlerRowText = await p2.locator('section[aria-labelledby="butler-ask"] p.butlerRowText').first().innerText().catch(() => null);
    out.butlerRowBox = await h.boxOf(p2.locator('section[aria-labelledby="butler-ask"] p.butlerRowText'));
    await h.snap(p2, record, dir, "butler", "second visit: new tab, same address");
    result.sizes.push(out);
    await close();
  }
  for (const a of h.pending(instance)) h.bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit reset between walks" });
  h.writeResult(path.join(dir, "05-other-source.json"), result);
  for (const s of result.sizes) {
    console.log(`${instance} ${s.size}: Overview row "${s.overviewRow}"`);
    console.log(`   Butler ask "${s.butlerAsk}" (the line that should name the request: ${JSON.stringify(s.butlerRowText)}, box ${JSON.stringify(s.butlerRowBox)})`);
    console.log(`   Approvals card "${s.queueCard.slice(0, 200)}"`);
  }
})();
