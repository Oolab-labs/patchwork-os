#!/usr/bin/env node
// State 1 of 5 — the bridge is not running.
//
//   node states-1-bridge-down.cjs <instance> <dashboard-url>
//
// Two walks, both on the populated install with one request waiting:
//
//   1b  "it stopped while I was looking": the ten signed-in screens are opened
//       with the bridge up, each in a browser profile of its own, the bridge is
//       then stopped with the harness, and each is captured again 45 seconds
//       or more later without being touched.
//   1   "I open the dashboard and the bridge is not running": a fresh browser
//       profile, sign in, visit the eleven screens. The automation, run and
//       request opened are ones that existed a minute earlier.
//
// The bridge is restarted at the end. Stopping it ends the waiting request
// (the agent's connection goes with the bridge).
// Output: $AUDIT_ROOT/evidence/states/<instance>/1b-bridge-stops-while-open/
// and .../1-bridge-not-running/.
const path = require("node:path");
const h = require("./states-lib.cjs");

async function stopsWhileOpen(instance, base, ids, truth) {
  const key = "1b-bridge-stops-while-open";
  const dir = h.evidenceDir(instance, key);
  const cells = [];
  const browser = await h.chromium.launch();
  const tabs = [];
  try {
    for (const size of ["desktop", "phone"]) {
      // One sign-in per size; every screen then gets a profile of its own that
      // starts with that session. (Ten tabs in ONE profile cannot be used here:
      // from the sixth tab on, the dashboard stops answering. See the many-tabs
      // probe.)
      const first = await h.openCtx(size, { browser });
      await h.signIn(first.page, base, instance);
      await h.settle(first.page, 1500);
      const storageState = await first.context.storageState();
      await first.close();
      for (const { key: screen } of h.SCREENS) {
        if (screen === "01-signin") continue;
        const tab = await h.openCtx(size, { browser, storageState });
        await tab.page.goto(base, { waitUntil: "domcontentloaded" });
        await h.settle(tab.page, 800);
        const reached = await h.goTo(tab, base, screen, ids);
        await h.settle(tab.page, 1500);
        tabs.push({ screen, tab, reached });
      }
    }
    for (const t of tabs) {
      await t.tab.page.bringToFront();
      await t.tab.page.waitForTimeout(300);
      cells.push(
        await h.capture(t.tab, dir, `${t.screen}-a-bridge-up`, {
          screen: t.screen,
          state: key,
          moment: "bridge up",
          reached: t.reached,
          afterMs: 0,
        }),
      );
    }
    h.sh(path.join(h.HARNESS, "instance.sh"), ["stop-bridge", instance]);
    const stoppedAt = Date.now();
    await h.sleep(45000);
    for (const t of tabs) {
      await t.tab.page.bringToFront();
      await t.tab.page.waitForTimeout(500);
      cells.push(
        await h.capture(t.tab, dir, `${t.screen}-b-after-stop`, {
          screen: t.screen,
          state: key,
          moment: "untouched, bridge stopped",
          reached: `${t.reached}; left open while the bridge was stopped`,
          afterMs: Date.now() - stoppedAt,
        }),
      );
    }
  } finally {
    await browser.close();
  }
  const record = { instance, base, state: key, truth, cells, note: "bridge stopped with the harness while the tabs were open" };
  h.writeResult(path.join(dir, `${key}.json`), record);
  return record;
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-1-bridge-down.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  h.ensurePopulated(instance);
  await h.ensureApproval(instance);
  const ids = h.pickIds(instance);
  const before = h.truth(instance);
  let open;
  let down;
  try {
    open = await stopsWhileOpen(instance, base, ids, before);
    down = await h.walk(instance, base, "1-bridge-not-running", {
      ids,
      settleMs: 4000,
      truth: { bridge: "not running", before },
      note: "bridge stopped with the harness; ids are from the minute before",
    });
  } finally {
    h.sh(path.join(h.HARNESS, "instance.sh"), ["restart-bridge", instance]);
  }
  for (const rec of [open, down]) {
    console.log(`\n===== ${rec.state}`);
    console.log(h.digest(rec));
    console.log((await h.sheets(rec, instance)).join("\n"));
  }
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
