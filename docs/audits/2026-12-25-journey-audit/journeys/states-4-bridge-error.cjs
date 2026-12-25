#!/usr/bin/env node
// State 4 of 5 — the bridge is running but answers with errors.
//
// THIS STATE IS SIMULATED IN THE BROWSER. The bridge itself is healthy the
// whole time. Playwright answers the dashboard's own bridge routes
// (/dashboard/api/bridge/*, /api/inbox*, /api/connections*) before they leave
// the browser:
//   4a  every such request gets HTTP 500 with the body {"error":"Bridge returned 500"}
//       (the body the dashboard's proxy sends when the bridge answers 500);
//   4b  every such request is held for 10 seconds and then let through.
// Service workers are blocked in these two profiles so that no request escapes
// the interception. Signing in is not a bridge route and works normally.
//
//   node states-4-bridge-error.cjs <instance> <dashboard-url> [a|b]
//
// Underneath is the populated install with one request waiting, so that what a
// screen fails to show is known. 4a is captured once the page has settled;
// 4b is captured 3 seconds after arriving (still waiting) and 14 seconds after
// (the answer has come).
// Output: $AUDIT_ROOT/evidence/states/<instance>/4a-bridge-error-500/ and
// .../4b-bridge-slow-10s/.
const h = require("./states-lib.cjs");

(async () => {
  const [instance, base, only] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-4-bridge-error.cjs <instance> <dashboard-url> [a|b]");
    process.exit(2);
  }
  h.ensurePopulated(instance);
  await h.ensureApproval(instance);
  const ids = h.pickIds(instance);
  const truth = h.truth(instance);
  if (!only || only === "a") {
    const a = await h.walk(instance, base, "4a-bridge-error-500", {
      simulate: "500",
      ids,
      truth,
      settleMs: 3000,
      note: "SIMULATED IN THE BROWSER: bridge routes answered 500 {\"error\":\"Bridge returned 500\"}; the bridge itself was healthy",
    });
    console.log(h.digest(a));
    console.log(JSON.stringify(a.simulated));
    console.log((await h.sheets(a, instance)).join("\n"));
  }
  if (!only || only === "b") {
    const b = await h.walk(instance, base, "4b-bridge-slow-10s", {
      simulate: "slow",
      delayMs: 10000,
      ids: { ...ids, listWaitMs: 14000 },
      truth,
      times: [3000, 14000],
      note: "SIMULATED IN THE BROWSER: bridge routes held 10 s, then let through; the bridge itself was healthy",
    });
    console.log(h.digest(b));
    console.log(JSON.stringify(b.simulated));
    console.log((await h.sheets(b, instance)).join("\n"));
  }
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
