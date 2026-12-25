#!/usr/bin/env node
// State 3 of 5 — populated: the five starter recipes plus two scheduled ones,
// several finished runs, one failed run, one inbox item, nothing waiting.
//
//   node states-3-populated.cjs <instance> <dashboard-url>
//
// Makes the state with the harness if it is not there yet (seed.sh failure,
// about five minutes, then seed.sh first-run), then visits the eleven journey
// screens at both sizes in a fresh browser profile. The automation opened is
// daily-status; the run opened is the failed run of report-check.
// Output: $AUDIT_ROOT/evidence/states/<instance>/3-populated/.
const h = require("./states-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-3-populated.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const seeded = h.ensurePopulated(instance);
  // Nothing may be waiting in this state.
  for (const a of h.truth(instance).approvals) {
    h.bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit: clearing for the populated state" });
  }
  const ids = h.pickIds(instance);
  const record = await h.walk(instance, base, "3-populated", {
    ids: { ...ids, callId: undefined },
    note: `seeded now: ${seeded.join(", ") || "nothing (already populated)"}; opened: ${JSON.stringify(ids)}`,
  });
  console.log(h.digest(record));
  console.log(JSON.stringify(record.truth));
  console.log((await h.sheets(record, instance)).join("\n"));
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
