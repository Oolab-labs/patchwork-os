#!/usr/bin/env node
// After the cause is repaired and the recipe has run successfully again, the
// landing page still lists it as HALTED with a Retry button.
//
//   node j4-halted-after-successful-rerun.cjs <instance> <dashboard-url>
//
// Starting state: a failed run of report-check followed by a successful run of
// the same recipe. When the newest run is not a success, the check puts the
// input file back and starts one run through the bridge (harness/bridge.sh).
//
// Exit 1 while the attention pane still shows the recipe as halted although
// its newest run succeeded; 0 once the item is gone or marked resolved.
const J = require("../journeys/j4-advanced-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-halted-after-successful-rerun.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const state = J.ensureFailureThenSuccess(instance);
  const newest = state.newest[0];
  if (!newest || newest.status !== "done") {
    console.log(`could not reach the starting state: newest run of report-check is ${newest?.status}`);
    process.exit(2);
  }
  const p = await J.openLanding(instance, base);
  await p.page.waitForTimeout(12000); // two polls of the Overview after landing
  const o = await p.page.evaluate(J.readOverviewInPage);
  const dir = J.evidenceDir(instance, "checks");
  await J.lib.snap(p.page, p.record, dir, "halted-after-successful-rerun", "landing page while the newest run of the recipe is a success");
  await p.close();
  const item = o.attentionItems.find((t) => /report check/i.test(t)) ?? null;
  const stillHalted = Boolean(item && /halted|error/i.test(item) && /retry/i.test(item));
  const saysResolved = Boolean(item && /resolved|recovered|succeeded since|fixed/i.test(item));
  console.log(
    `bridge: newest run of report-check is #${newest.seq} ${newest.status} (${newest.trigger}); before it: ${state.newest
      .slice(1)
      .map((r) => `#${r.seq} ${r.status}${r.replay ? " replay" : ""}`)
      .join(", ")}`,
  );
  console.log(`landing: "${o.statusline.slice(2, 5).join(" | ")}" · attention: "${o.attentionHeader}" / "${item ?? "(no item for this recipe)"}"`);
  const present = stillHalted && !saysResolved;
  console.log(present ? "PRESENT: still listed as halted after a successful run" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
