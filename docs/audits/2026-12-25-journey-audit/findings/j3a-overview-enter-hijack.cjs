#!/usr/bin/env node
// Finding check: on Overview, Enter on a focused control does not do what the
// control says; it sends the browser to the Runs page filtered to errors.
//
//   node j3a-overview-enter-hijack.cjs <instance> <dashboard-url>
//
// Exits 1 while the problem is present, 0 when absent, 2 if it could not run.
// Needs no starting state and changes nothing.
const c = require("../journeys/j3-advanced-_common.cjs");

c.runCheck("j3a-overview-enter-hijack", async ({ base, page }) => {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await c.lib.settle(page, 2500);
  let tabs = 0;
  let onLink = false;
  while (tabs < 80 && !onLink) {
    await page.keyboard.press("Tab");
    tabs++;
    onLink = await page.evaluate(() => {
      const el = document.activeElement;
      return Boolean(el && el.closest("aside.app-sidebar") && /\/approvals$/.test(el.getAttribute("href") || ""));
    });
  }
  if (!onLink) throw new Error('could not reach the sidebar "Approvals" link with Tab');
  await page.keyboard.press("Enter");
  await page.waitForTimeout(4000);
  const landed = new URL(page.url());
  const where = landed.pathname + landed.search;
  const present = !/\/approvals\/?$/.test(landed.pathname);
  return {
    present,
    tabs,
    landedOn: where,
    saw: `on Overview, ${tabs} Tab presses reached the sidebar link "Approvals"; Enter landed on ${where}${present ? " (the link says /dashboard/approvals)" : ""}`,
  };
});
