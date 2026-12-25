#!/usr/bin/env node
// Finding check: while the operator sits on another page (Recipes), a request
// that starts waiting is signalled only by the sidebar badge and the bell dot,
// and those appear many seconds after the bridge holds the request.
//
//   node j3a-approval-badge-late.cjs <instance> <dashboard-url>
//
// Exits 1 while the problem is present (badge later than 10 s, or never within
// 45 s), 0 when absent, 2 if it could not run. The page is left idle long
// enough to reach its steady state, and the agent asks just after the page has
// looked, which is the case a person cannot avoid. The request is then rejected
// on the queue page so the instance is left with nothing waiting.
const c = require("../journeys/j3-advanced-_common.cjs");

c.runCheck("j3a-approval-badge-late", async ({ instance, page, record }) => {
  c.onDialogs(page, record, (d) => (d.type === "prompt" ? { accept: true, text: "check finished" } : { accept: true }));
  if (c.pendingFromBridge(instance).length > 0) throw new Error("a request is already waiting; decide it first");
  let lastPoll = 0;
  page.on("request", (r) => {
    if (/\/api\/bridge\/approvals(\?|$)/.test(r.url())) lastPoll = Date.now();
  });
  await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Recipes/ }).click();
  await c.lib.settle(page);
  await page.waitForTimeout(32000);
  // Wait for the page's next look at the pending list, then let the agent ask.
  const seenAt = lastPoll;
  const t0 = Date.now();
  while (lastPoll === seenAt && Date.now() - t0 < 40000) await page.waitForTimeout(200);
  const seeded = c.seedApproval(instance);
  if (!seeded.request) throw new Error("seeding produced no held request");
  const held = seeded.request.requestedAt;
  const badge = page.locator('aside.app-sidebar a.app-nav-link[href$="/approvals"] .nav-badge');
  let lagMs = null;
  const other = { toast: false, titleChanged: false };
  const title0 = await page.title();
  while (Date.now() - held < 45000) {
    if (await badge.count()) {
      lagMs = Date.now() - held;
      break;
    }
    if ((await page.locator("[data-toast-viewport] > div").count()) > 0) other.toast = true;
    if ((await page.title()) !== title0) other.titleChanged = true;
    await page.waitForTimeout(250);
  }
  const cleanup = await c.rejectOnQueue(page, record, "check finished");
  const left = c.pendingFromBridge(instance).length;
  const present = lagMs === null || lagMs > 10000;
  return {
    present,
    lagMs,
    other,
    leftWaiting: left,
    saw: `idle on Recipes, the sidebar badge ${lagMs === null ? "did not appear within 45 s" : `appeared ${(lagMs / 1000).toFixed(1)} s`} after the bridge held the request; toast ${other.toast ? "yes" : "none"}, tab title ${other.titleChanged ? "changed" : "unchanged"} (cleanup: rejected on the queue page, ${left} left waiting, ${cleanup.dialogs.length} dialog)`,
  };
});
