#!/usr/bin/env node
// With no bridge to ask, the Overview still says everything is fine.
//
// Stops the instance's bridge, opens the Overview, and reads what it claims.
// Restarts the bridge afterwards.
//
//   node offline-overview-says-clear.cjs <instance> <dashboard-url>
//
// Exit 1 while the page shows an all-clear or definite zero counts next to its
// own "bridge offline" banner; 0 once unknown is shown as unknown.
const lib = require("../harness/lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node offline-overview-says-clear.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  lib.harness("instance.sh", ["stop-bridge", instance]);
  let text = "";
  try {
    const p = await lib.openProfile("desktop", {
      storage: { "patchwork.navMode": "advanced" },
    });
    await lib.signIn(p.page, base, instance);
    await lib.settle(p.page, 6000);
    text = await p.page.evaluate(() => document.querySelector("main")?.innerText ?? document.body.innerText);
    const dir = lib.evidenceDir();
    if (dir) {
      await lib.snap(p.page, p.record, dir, "j1-09-offline-landing", "Overview with the bridge stopped");
      await p.close();
      const phone = await lib.openProfile("phone");
      await lib.signIn(phone.page, base, instance);
      await lib.settle(phone.page, 6000);
      await lib.snap(phone.page, phone.record, dir, "j1-09-offline-landing", "Overview with the bridge stopped");
      await phone.close();
    } else {
      await p.close();
    }
  } finally {
    lib.harness("instance.sh", ["restart-bridge", instance]);
  }
  const flat = text.replace(/\s+/g, " ");
  const offline = /bridge offline/i.test(flat);
  const clear = /you.re clear/i.test(flat);
  const zeros = [/approvals:\s*0/i, /halts:\s*0/i, /kill switch:\s*released/i].filter((re) => re.test(flat)).length;
  console.log(`offline banner: ${offline} · "You're clear": ${clear} · definite values shown while offline: ${zeros} of 3 (approvals 0, halts 0, kill switch released)`);
  const present = offline && (clear || zeros > 0);
  console.log(present ? "PRESENT: the page asserts a state it cannot know" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
