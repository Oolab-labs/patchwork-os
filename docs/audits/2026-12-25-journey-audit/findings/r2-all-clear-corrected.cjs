#!/usr/bin/env node
// V08, corrected check (second reviewer).
//
// The claim is about ONE line: the landing page's "You're clear — check back
// tomorrow." The first reviewer's second check (offline-overview-says-clear)
// also exits 1 on the statusline's "approvals: 0 / halts: 0 / kill switch:
// released" while offline, which is a different matter and would keep that
// check at exit 1 after the proposed change. This check asserts only the line,
// in the two situations the finding names:
//
//   1. a failed run inside 24 hours is listed in "Needs your attention";
//   2. no bridge is running (the page's own "Bridge offline" bar is up).
//
//   . <audit>/env.sh && node corrected-check.cjs <instance> <dashboard-url> [--no-offline]
//
// Starting state for 1: a failed run of report-check in the last 24 hours
// (made with harness/seed.sh <instance> failure when there is none).
// Situation 2 stops the instance's bridge with the harness and starts it again;
// --no-offline skips it, which leaves the check read-only.
//
// Exit 1 while the all-clear line is on screen together with a halted item, or
// together with the page's own notice that it cannot reach the bridge.
// Exit 0 once the line is absent, or says otherwise, in both situations.
const path = require("node:path");
const HARNESS = process.env.HARNESS || __dirname + "/../harness";
if (!HARNESS) {
  console.error("source the audit env.sh first (HARNESS is not set)");
  process.exit(2);
}
const J = require(path.join(HARNESS, "..", "journeys", "j4-advanced-lib.cjs"));
const lib = J.lib;

const CLEAR = /you.re clear/i;

(async () => {
  const [instance, base, flag] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node corrected-check.cjs <instance> <dashboard-url> [--no-offline]");
    process.exit(2);
  }

  // 1. beside a failed run
  const state = J.ensureFailedRun(instance);
  const failed = J.recentFailures(state.counts).length;
  const p = await J.openLanding(instance, base);
  await p.page.waitForTimeout(12000); // two more polls: not a first-paint reading
  const o = await p.page.evaluate(J.readOverviewInPage);
  await p.close();
  const haltedItem = o.attentionItems.find((t) => /halted|error|failed/i.test(t)) ?? null;
  const besideFailure = failed > 0 && CLEAR.test(o.morningStrip || "") && Boolean(haltedItem);
  console.log(
    `1. failed run listed: bridge holds ${failed} failed run(s) of report-check in 24h · strip: "${o.morningStrip}" · pane item: "${haltedItem ?? "(none)"}" -> ${besideFailure ? "all-clear shown beside a halted item" : "no contradiction"}`,
  );

  // 2. with no bridge
  let besideOffline = null;
  if (flag !== "--no-offline") {
    lib.harness("instance.sh", ["stop-bridge", instance]);
    try {
      const q = await lib.openProfile("desktop", { storage: { "patchwork.navMode": "advanced" } });
      await lib.signIn(q.page, base, instance);
      await lib.settle(q.page, 6000);
      await q.page.waitForTimeout(6000);
      const off = await q.page.evaluate(J.readOverviewInPage);
      await q.close();
      const pageSaysOffline = off.offlineBannerVisible || /can.t reach attention data/i.test(off.attentionBody || "");
      besideOffline = pageSaysOffline && CLEAR.test(off.morningStrip || "");
      console.log(
        `2. no bridge: page says offline: ${pageSaysOffline} · strip: "${off.morningStrip}" · pane: "${off.attentionBody}" -> ${besideOffline ? "all-clear shown although the page cannot reach the bridge" : "no contradiction"}`,
      );
    } finally {
      lib.harness("instance.sh", ["restart-bridge", instance]);
    }
  } else {
    console.log("2. no bridge: skipped (--no-offline)");
  }

  const present = besideFailure || besideOffline === true;
  console.log(present ? "PRESENT: the page says all clear while it also shows that it is not" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
