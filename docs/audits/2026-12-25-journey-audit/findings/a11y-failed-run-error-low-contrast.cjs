#!/usr/bin/env node
// Finding check (WCAG 2.2 AA, 1.4.3 Contrast (Minimum)): on a failed run's
// page, in the theme a fresh browser gets, the run's status and its error
// message are painted below 4.5:1.
//
//   node a11y-failed-run-error-low-contrast.cjs <instance> <dashboard-url>
//
// Reaches the newest failed run the way the operator does (Activity → "Recent
// halts" → the run's number) and measures, at 1440x900, the painted contrast
// (see `paintedText` in journeys/a11y-perf-lib.cjs; nothing on the page is
// switched off) of:
//   - the status beside the run's name ("error"),
//   - the status chip in the timeline ("error"),
//   - the error card: its "ERROR" heading and the message under it.
// Exit 1 while any of them is under its line. Exit 0 when all are at or above.
const ap = require("../journeys/a11y-perf-lib.cjs");

ap.check("a11y-failed-run-error-low-contrast.cjs", async ({ instance, base }) => {
  const failed = ap.ensureFailedRun(instance);
  const prof = await ap.openAt({ ...ap.SIZES.desktop, scale: 3 });
  try {
    await ap.lib.signIn(prof.page, base, instance);
    await ap.lib.settle(prof.page, 1500);
    await ap.reach(prof.page, "failed-run", { base, instance, size: "desktop", menu: "simple", failedSeq: failed.seq });
    await ap.lib.settle(prof.page, 1800);
    const theme = await prof.page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    const items = await ap.contrastOf(prof.page, 3, [".rd-error-card", "main .pill.err", "main .chip.chip-red"]);
    if (!items.length) return { couldNotRun: `no status or error text found on the page of run #${failed.seq}` };
    const failing = items.filter((it) => it.fails);
    return {
      present: failing.length > 0,
      saw: [`run #${failed.seq}'s page, ${theme} theme, 1440x900: ${items.map(ap.contrastLine).join("; ")}`, `${failing.length} of ${items.length} under the WCAG 1.4.3 line`],
    };
  } finally {
    await prof.close();
  }
});
