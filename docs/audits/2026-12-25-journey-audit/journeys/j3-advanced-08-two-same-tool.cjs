#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900. Edge walk, hardest case:
// two requests from the SAME tool wait at once, for two different files:
//   - delete notes/old-draft.md
//   - delete notes/release-plan.md
// Can the operator tell which is which on each surface that offers Approve?
//
//   node j3-advanced-08-two-same-tool.cjs <instance> <dashboard-url>
//
// Nothing is approved. Both are rejected together with the queue page's own
// "Reject selected" control, which also shows what the batch path asks.
const fs = require("node:fs");
const path = require("node:path");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

const REASON = "Neither file is ready to go";

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-08-two-same-tool.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const walk = "08-two-same-tool";
  const dir = c.evidenceDir(instance, walk);
  const { page, record, close } = await c.openOperator(dir, walk);
  const result = { instance, base, startedAt: new Date().toISOString() };
  c.onDialogs(page, record, (d) => (d.type === "prompt" ? { accept: true, text: REASON } : { accept: true }));
  const nav = (label) => c.click(page, record, page.locator("aside.app-sidebar a.app-nav-link", { hasText: new RegExp(`^\\s*${label}`) }), `sidebar link "${label}"`);

  if (c.pendingFromBridge(instance).length > 0) {
    console.error("requests are already waiting on this instance; decide them first");
    await close();
    process.exit(2);
  }
  // A second synthetic file for the second agent to ask about.
  const second = path.join(lib.homeDir(instance), "projects", "demo-app", "notes", "release-plan.md");
  fs.mkdirSync(path.dirname(second), { recursive: true });
  fs.writeFileSync(second, "# Release plan\n\nCurrent. Do not remove.\n");

  await lib.signIn(page, base, instance);
  await lib.settle(page);
  const a = c.seedApproval(instance, 600);
  const b = c.seedOther(instance, "deleteFile", { filePath: "notes/release-plan.md", useTrash: false }, 600);
  if (!a.request || !b.request) {
    console.error("could not get two requests held");
    await close();
    process.exit(1);
  }
  result.requests = [a.request, b.request].map((r) => ({ id: `${r.callId.slice(0, 8)}…`, tool: r.toolName, target: r.params.filePath, session: r.sessionId.slice(0, 8) }));

  // Overview: the rows that offer Approve / Deny.
  await nav("Overview");
  await page.locator(".td-today-row").nth(1).waitFor({ state: "visible", timeout: 30000 });
  await lib.settle(page, 1200);
  await lib.snap(page, record, dir, "01-overview-two-deletes", "Overview: two delete requests waiting");
  await page.locator(".td-today").screenshot({ path: path.join(dir, "01-overview-rows-closeup-desktop.png") }).catch(() => {});
  result.overview = await page.evaluate(() => {
    const txt = (e) => (e ? e.innerText.trim().replace(/\s+/g, " ") : null);
    const rows = [...document.querySelectorAll(".td-today-row")];
    return {
      rows: rows.map(txt),
      rowsIdentical: rows.length > 1 && new Set(rows.map(txt)).size === 1,
      rowTitles: rows.map((r) => [...r.querySelectorAll("[title]")].map((e) => e.getAttribute("title")).filter(Boolean)),
      anyRowNamesAFile: rows.some((r) => /old-draft|release-plan/.test(r.innerText)),
      buttons: rows.map((r) => [...r.querySelectorAll("button")].map((x) => ({ text: txt(x), aria: x.getAttribute("aria-label"), title: x.getAttribute("title") }))),
      attention: [...document.querySelectorAll(".td-attention-item")].map(txt),
    };
  });

  // Butler (Home section of the Advanced menu): what it offers for the same two.
  await nav("Butler");
  await lib.settle(page, 2000);
  await lib.snap(page, record, dir, "02-butler-two-deletes", "Butler with two delete requests waiting");
  result.butler = await page.evaluate(() => {
    const main = document.querySelector("main") || document.body;
    const lines = main.innerText.split("\n").map((l) => l.trim()).filter(Boolean);
    return {
      lines: lines.filter((l) => /waiting|ask|deleteFile|old-draft|release-plan|go ahead|leave it/i.test(l)).slice(0, 12),
      namesAFile: /old-draft|release-plan/.test(main.innerText),
    };
  });

  // The queue: two cards.
  await nav("Approvals");
  await page.locator("article.apc").nth(1).waitFor({ state: "visible", timeout: 20000 });
  await lib.settle(page);
  await lib.snap(page, record, dir, "03-queue-two-deletes", "queue: two delete requests");
  result.queue = await page.evaluate(() => ({
    h1: document.querySelector("h1").innerText.trim(),
    titles: [...document.querySelectorAll("article.apc .apc-title")].map((e) => e.innerText.trim()),
    checkboxNames: [...document.querySelectorAll("article.apc input[type=checkbox]")].map((e) => e.getAttribute("aria-label")),
    approveNames: [...document.querySelectorAll("article.apc .apc-approve-btn")].map((e) => e.getAttribute("aria-label")),
    rejectNames: [...document.querySelectorAll("article.apc .apc-deny-btn")].map((e) => e.getAttribute("aria-label")),
  }));

  // Clean up through the page's own batch control: tick both, "Reject selected".
  const boxes = page.locator("article.apc input[type=checkbox]");
  await c.click(page, record, boxes.nth(0), "tick the first card");
  await c.click(page, record, boxes.nth(1), "tick the second card");
  await page.waitForTimeout(500);
  const bar = page.locator(".approval-batch-bar");
  result.batchBar = (await bar.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  await lib.snap(page, record, dir, "04-both-ticked", "both ticked: the batch bar");
  const rejectAll = bar.getByRole("button", { name: /Reject selected/ });
  await c.click(page, record, rejectAll, `"${(await rejectAll.innerText()).trim()}"`);
  await page.waitForTimeout(3000);
  await lib.snap(page, record, dir, "05-after-batch-reject", "after Reject selected");
  result.afterBatchReject = {
    dialogs: record.dialogs.map((d) => ({ type: d.type, message: d.message, answered: d.answered })),
    h1: await page.locator("h1").first().innerText(),
    toasts: await page.evaluate(() => [...document.querySelectorAll("[data-toast-viewport] > div")].map((e) => e.innerText.replace(/\s+/g, " ").trim())),
    visibleErrors: await page.evaluate(() => [...document.querySelectorAll('main [role="alert"], main .alert-err')].map((e) => e.innerText.trim()).filter(Boolean)),
    bridgePending: c.pendingFromBridge(instance).length,
    firstAgentGot: JSON.stringify(c.readOutcome(instance)).slice(0, 200),
    secondAgentGot: JSON.stringify(c.readOutcome(instance, b.outFile)).slice(0, 200),
    filesStillThere: { "notes/old-draft.md": c.draftExists(instance), "notes/release-plan.md": fs.existsSync(second) },
  };

  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();
  console.log(`[${instance}] two delete requests: ${JSON.stringify(result.requests)}`);
  console.log(`[${instance}] Overview rows: ${JSON.stringify(result.overview.rows)}; identical: ${result.overview.rowsIdentical}; any row names a file: ${result.overview.anyRowNamesAFile}; button names: ${JSON.stringify(result.overview.buttons)}; hover titles: ${JSON.stringify(result.overview.rowTitles)}`);
  console.log(`[${instance}] Overview attention pane: ${JSON.stringify(result.overview.attention)}`);
  console.log(`[${instance}] Butler: ${JSON.stringify(result.butler)}`);
  console.log(`[${instance}] queue: ${JSON.stringify(result.queue)}`);
  console.log(`[${instance}] batch bar: ${JSON.stringify(result.batchBar)}; after Reject selected: ${JSON.stringify(result.afterBatchReject)}`);
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
