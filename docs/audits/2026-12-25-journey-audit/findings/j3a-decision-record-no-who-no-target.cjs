#!/usr/bin/env node
// Finding check: after a request is decided, the record the dashboard keeps of
// it (the request's own page, reached from Live) says neither who decided nor
// what was decided on, and gives a wrong reason for why it was held.
//
//   node j3a-decision-record-no-who-no-target.cjs <instance> <dashboard-url>
//
// Exits 1 while the problem is present, 0 when absent, 2 if it could not run.
// If the instance has no approved request yet, one is seeded with the harness
// and approved through the queue page.
const fs = require("node:fs");
const path = require("node:path");
const c = require("../journeys/j3-advanced-_common.cjs");

function newestApproved(instance) {
  try {
    const rows = fs
      .readFileSync(path.join(c.lib.homeDir(instance), ".patchwork", "approval_log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const dec = rows.filter((r) => r.kind === "decision" && r.decision === "approved").pop();
    if (!dec) return null;
    const req = rows.find((r) => r.kind === "request" && r.callId === dec.callId) || {};
    return { callId: dec.callId, target: (req.params && (req.params.filePath || req.params.message)) || null, tool: req.toolName };
  } catch {
    return null;
  }
}

c.runCheck("j3a-decision-record-no-who-no-target", async ({ instance, page, record }) => {
  c.onDialogs(page, record, () => ({ accept: true }));
  const nav = (label) => page.locator("aside.app-sidebar a.app-nav-link", { hasText: new RegExp(`^\\s*${label}`) }).click();
  let made = false;
  if (c.pendingFromBridge(instance).length === 0) {
    // Always judge a fresh decision, so the Live table is sure to show its row.
    const seeded = c.seedApproval(instance);
    if (!seeded.request) throw new Error("seeding produced no held request");
    await nav("Approvals");
    const card = page.locator("article.apc").first();
    await card.waitFor({ state: "visible", timeout: 30000 });
    await card.locator("button.approval-params-toggle").click();
    await card.locator("button.apc-approve-btn").click();
    await page.waitForTimeout(2500);
    made = true;
  }
  const rec = newestApproved(instance);
  if (!rec) throw new Error("no approved request on this instance");
  await nav("Live");
  const row = page.locator(`main a[href*="/approvals/${rec.callId}"]`).first();
  await row.waitFor({ state: "visible", timeout: 20000 });
  await row.click();
  await page.getByRole("heading", { name: "Decision" }).first().waitFor({ state: "visible", timeout: 20000 });
  await c.lib.settle(page, 800);
  const text = await page.locator("main").innerText();
  const whoStated = /(decided|approved|rejected|allowed|denied) by|approver|unattributed|not recorded|no named|nobody was signed in/i.test(text);
  const targetShown = rec.target ? text.includes(rec.target) : false;
  const wrongReason = /tier unknown/i.test(text);
  const decisionCard = (text.match(/Decision\n[\s\S]{0,160}/) || [""])[0].replace(/\n+/g, " | ");
  const problems = [];
  if (!whoStated) problems.push("no line says who decided, or that nobody was recorded");
  if (!targetShown) problems.push(`the target "${rec.target}" is not on the page`);
  if (wrongReason) problems.push('it says "tier unknown — would normally pass through"');
  return {
    present: problems.length > 0,
    decidedInThisCheck: made,
    saw: `request page of an approved ${rec.tool} shows "${decisionCard}"; ${problems.length ? problems.join("; ") : "it names who, names the target and gives the held-because reason"}`,
  };
});
