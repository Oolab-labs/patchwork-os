#!/usr/bin/env node
// State 2 of 5 — nothing installed: the bridge is running, there is no recipe
// file at all, no run has ever happened and the inbox is empty.
//
//   node states-2-nothing-installed.cjs <instance> <dashboard-url>
//
// Sets the state with the harness (every recipe file and anything an earlier
// run left is moved to a folder beside the install, the bridge is restarted),
// visits the eleven journey screens at 1440x900 and at 390x844 in a fresh
// browser profile, then puts everything back and restarts the bridge.
// Screenshots, contact sheets and the record go to
// $AUDIT_ROOT/evidence/states/<instance>/2-nothing-installed/.
const h = require("./states-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-2-nothing-installed.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const moved = h.setAside(instance);
  let record;
  try {
    const t = h.truth(instance);
    if (t.recipes.length || t.runs || t.inboxItems || t.approvals.length) {
      throw new Error(`not empty after setting aside: ${JSON.stringify(t).slice(0, 300)}`);
    }
    record = await h.walk(instance, base, "2-nothing-installed", {
      // Addresses a person could still hold from before: a recipe that has
      // been removed, a run and a request that are not there.
      ids: { recipe: "daily-status", runSeq: 1 },
      truth: t,
      note: `set aside: ${moved.join(", ")}`,
    });
  } finally {
    h.putBack(instance);
  }
  console.log(h.digest(record));
  console.log((await h.sheets(record, instance)).join("\n"));
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
