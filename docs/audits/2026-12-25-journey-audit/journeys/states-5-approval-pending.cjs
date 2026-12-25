#!/usr/bin/env node
// State 5 of 5 — approval pending: the populated install, plus one request
// waiting (an agent asks to delete notes/old-draft.md).
//
//   node states-5-approval-pending.cjs <instance> <dashboard-url>
//
// Makes the state with the harness if it is not there (seed.sh failure,
// first-run, approval), then visits the eleven journey screens at both sizes in
// a fresh browser profile. Nothing is decided: the request is still waiting
// when the script ends.
// Output: $AUDIT_ROOT/evidence/states/<instance>/5-approval-pending/.
const h = require("./states-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-5-approval-pending.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const seeded = h.ensurePopulated(instance);
  const waiting = await h.ensureApproval(instance);
  const ids = h.pickIds(instance);
  const record = await h.walk(instance, base, "5-approval-pending", {
    ids,
    note: `seeded now: ${seeded.join(", ") || "nothing"}; waiting: ${waiting.toolName} (${waiting.tier}); opened: ${JSON.stringify(ids)}`,
  });
  console.log(h.digest(record));
  console.log(JSON.stringify(record.truth));
  console.log((await h.sheets(record, instance)).join("\n"));
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
