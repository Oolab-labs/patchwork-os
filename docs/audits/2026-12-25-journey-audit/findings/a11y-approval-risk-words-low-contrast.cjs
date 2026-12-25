#!/usr/bin/env node
// Finding check (WCAG 2.2 AA, 1.4.3 Contrast (Minimum)): on the approvals
// queue, in the theme a fresh browser gets, the words that say how risky the
// waiting request is are painted below 4.5:1.
//
//   node a11y-approval-risk-words-low-contrast.cjs <instance> <dashboard-url>
//
// Measures, at 1440x900, the painted contrast (see `paintedText` in
// journeys/a11y-perf-lib.cjs; nothing on the page is switched off) of:
//   - the badge on the request card ("unclassified · treated as irreversible"
//     for the seeded request),
//   - the risk level beside it ("HIGH"),
//   - the count on the "Pending" tab.
// Exit 1 while any of them is under its line. Exit 0 when all are at or above.
const ap = require("../journeys/a11y-perf-lib.cjs");

ap.check("a11y-approval-risk-words-low-contrast.cjs", async ({ instance, base }) => {
  await ap.ensurePending(instance);
  const prof = await ap.openAt({ ...ap.SIZES.desktop, scale: 3 });
  try {
    await ap.lib.signIn(prof.page, base, instance);
    await ap.lib.settle(prof.page, 1500);
    await ap.reach(prof.page, "approvals", { base, instance, size: "desktop", menu: "simple" });
    await ap.lib.settle(prof.page, 1800);
    const theme = await prof.page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    const items = await ap.contrastOf(prof.page, 3, ["article.apc .apc-blast-badge", "article.apc .apc-header .chip", "nav.cluster-tabs .cluster-tab-badge"]);
    if (!items.length) return { couldNotRun: "none of the three texts was found on the approvals queue" };
    const failing = items.filter((it) => it.fails);
    return {
      present: failing.length > 0,
      saw: [`approvals queue, ${theme} theme, 1440x900: ${items.map(ap.contrastLine).join("; ")}`, `${failing.length} of ${items.length} under the WCAG 1.4.3 line`],
    };
  } finally {
    await prof.close();
  }
});
