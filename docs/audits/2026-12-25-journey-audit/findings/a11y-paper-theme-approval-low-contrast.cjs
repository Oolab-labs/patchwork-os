#!/usr/bin/env node
// Finding check (WCAG 2.2 AA, 1.4.3 Contrast (Minimum)): in the other theme
// the top bar offers ("paper"), text a person needs in order to decide a
// waiting request is painted far below 4.5:1.
//
//   node a11y-paper-theme-approval-low-contrast.cjs <instance> <dashboard-url>
//
// A fresh profile signs in and clicks the theme control in the top bar once.
// Then, at 1440x900, it measures the painted contrast (see `paintedText` in
// journeys/a11y-perf-lib.cjs; nothing on the page is switched off) of:
//   on the approvals queue: the line under the request that says when Approve
//     unlocks, the risk level, the selected filter;
//   on the request's own page (opened by its address; nothing on screen leads
//     there while the request waits): the request's parameters, which is the
//     only place that page says the file is deleted for good ("useTrash": false).
// Exit 1 while any of them is under its line. Exit 0 when all are at or above.
const ap = require("../journeys/a11y-perf-lib.cjs");

ap.check("a11y-paper-theme-approval-low-contrast.cjs", async ({ instance, base }) => {
  const waiting = await ap.ensurePending(instance);
  const prof = await ap.openAt({ ...ap.SIZES.desktop, scale: 3 });
  try {
    await ap.lib.signIn(prof.page, base, instance);
    await ap.lib.settle(prof.page, 1500);
    const before = await prof.page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    await prof.page.locator("button.theme-toggle").click();
    await prof.page.waitForTimeout(500);
    const theme = await prof.page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    if (theme === before) return { couldNotRun: "the theme control did not change the theme" };
    const ctx = { base, instance, size: "desktop", menu: "simple", callId: waiting.callId };
    await ap.reach(prof.page, "approvals", ctx);
    await ap.lib.settle(prof.page, 1800);
    const queue = await ap.contrastOf(prof.page, 3, ["article.apc .apc-evidence-gate-hint", "article.apc .apc-header .chip", ".filter-chips .filter-chip.active"]);
    await ap.reach(prof.page, "approval-request", ctx);
    await ap.lib.settle(prof.page, 1800);
    const own = await ap.contrastOf(prof.page, 3, ["pre.detail-json-block"]);
    const items = [...queue, ...own];
    if (!items.length) return { couldNotRun: "none of the texts was found" };
    const failing = items.filter((it) => it.fails);
    return {
      present: failing.length > 0,
      saw: [
        `${theme} theme, 1440x900. Approvals queue: ${queue.map(ap.contrastLine).join("; ")}`,
        `The request's own page, parameters: ${own.map(ap.contrastLine).join("; ")}`,
        `${failing.length} of ${items.length} under the WCAG 1.4.3 line`,
      ],
    };
  } finally {
    await prof.close();
  }
});
