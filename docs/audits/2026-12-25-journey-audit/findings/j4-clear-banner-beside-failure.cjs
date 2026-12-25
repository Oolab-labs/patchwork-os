#!/usr/bin/env node
// The landing page says "You're clear — check back tomorrow." directly above a
// pane that says a recipe halted.
//
//   node j4-clear-banner-beside-failure.cjs <instance> <dashboard-url>
//
// Starting state: a failed run of report-check in the last 24 hours (made with
// `harness/seed.sh <instance> failure` when there is none).
//
// Exit 1 while the settled landing page shows the all-clear line and, on the
// same screen, a failed run; 0 once the line is absent or says otherwise.
const J = require("../journeys/j4-advanced-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-clear-banner-beside-failure.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const state = J.ensureFailedRun(instance);
  const failed = J.recentFailures(state.counts).length;
  const p = await J.openLanding(instance, base);
  await p.page.waitForTimeout(6000); // one more poll, so this is not a first-paint reading
  const o = await p.page.evaluate(J.readOverviewInPage);
  const dir = J.evidenceDir(instance, "checks");
  await J.lib.snap(p.page, p.record, dir, "clear-banner-beside-failure", "settled landing page");
  await p.close();
  const clear = /you.re clear/i.test(o.morningStrip || "");
  const haltedShown = o.attentionItems.some((t) => /halted|error/i.test(t));
  const above = o.morningStripRect && o.attentionRect ? o.morningStripRect.y < o.attentionRect.y : null;
  console.log(
    `bridge: ${failed} failed run(s) of report-check in 24h · strip: "${o.morningStrip}" · attention: "${o.attentionHeader}" / "${o.attentionItems[0] ?? ""}" · strip is above the pane: ${above}`,
  );
  const present = failed > 0 && clear && haltedShown;
  console.log(present ? "PRESENT: the page says all clear and halted at the same time" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
