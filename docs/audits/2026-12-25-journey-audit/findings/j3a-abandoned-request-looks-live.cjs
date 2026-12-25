#!/usr/bin/env node
// Finding check: a request whose agent has stopped waiting stays in the queue
// looking like any other; approving it shows "Approved" while nothing runs.
//
//   node j3a-abandoned-request-looks-live.cjs <instance> <dashboard-url>
//
// Exits 1 while the problem is present, 0 when absent, 2 if it could not run.
// Takes about three minutes: the agent gives up after 12 s, and the check then
// waits out the bridge's own reconnect grace period before looking.
const { spawnSync } = require("node:child_process");
const c = require("../journeys/j3-advanced-_common.cjs");

c.runCheck("j3a-abandoned-request-looks-live", async ({ instance, page, record }) => {
  c.onDialogs(page, record, () => ({ accept: true }));
  if (c.pendingFromBridge(instance).length > 0) throw new Error("a request is already waiting; decide it first");
  const seeded = c.seedApproval(instance, 12);
  if (!seeded.request) throw new Error("seeding produced no held request");
  const status = c.bridgeGet(instance, "/status");
  const graceMs = typeof status.gracePeriodMs === "number" ? status.gracePeriodMs : 120000;
  // The agent stops waiting at 12 s; then the bridge's grace period runs.
  spawnSync("sleep", [String(Math.ceil((12000 + graceMs + 15000) / 1000))]);
  const agent = c.readOutcome(instance);
  const agentGone = Boolean(agent && agent.error);
  await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Approvals/ }).click();
  await c.lib.settle(page, 2000);
  const card = page.locator("article.apc").first();
  if ((await card.count()) === 0) {
    return { present: false, agentGone, saw: `the agent stopped waiting and, after the ${graceMs / 1000} s grace period, the queue shows no card for it` };
  }
  const cardText = (await card.innerText()).replace(/\s+/g, " ");
  const marked = /No waiting caller|nothing is waiting|agent has (left|gone|moved on)|caller (left|gone)/i.test(cardText);
  const countdown = (cardText.match(/\d+m \d+s remaining/) || [""])[0];
  await card.locator("button.approval-params-toggle").click();
  await card.locator("button.apc-approve-btn").click();
  await page.waitForTimeout(900);
  const toast = await page.evaluate(() => [...document.querySelectorAll("[data-toast-viewport] > div")].map((e) => e.innerText.replace(/[✓×!i]/g, "").replace(/\s+/g, " ").trim()).join(" / "));
  await page.waitForTimeout(2500);
  const fileStillThere = c.draftExists(instance);
  const present = agentGone && !marked && fileStillThere && /^Approved$/.test(toast);
  return {
    present,
    agentGone,
    marked,
    toast,
    fileStillThere,
    confirmText: record.dialogs.map((d) => d.message),
    saw: `agent gone for ${Math.round((graceMs + 15000) / 1000)} s; card ${marked ? "is marked as having no caller" : `looks live ("${countdown}")`}; after Approve the toast read "${toast}" and the file ${fileStillThere ? "is still there (nothing ran)" : "was deleted"}`,
  };
});
