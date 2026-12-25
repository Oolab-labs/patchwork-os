#!/usr/bin/env node
// Finding check: with nothing waiting, the approvals queue says "your recipes are
// running smoothly", whatever the recipes are doing.
//
//   node st-queue-all-clear-speaks-for-recipes.cjs <instance> <dashboard-url>
//
// Starting state (made here with the harness): the populated install, in which
// the bridge's own run list holds a failed run from the last 24 hours, and no
// request waiting (leftovers are rejected through the API first, a reset).
// A fresh desktop profile signs in and presses "Approvals" in the side menu.
//
// Exit 1 while the page says the recipes are running smoothly and the bridge
// holds a failed run from the last 24 hours. Exit 0 otherwise. Exit 2 if the
// check could not run.
const path = require("node:path");
const h = require("../journeys/states-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node st-queue-all-clear-speaks-for-recipes.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "checks");
  let code = 2;
  try {
    h.ensurePopulated(instance);
    for (const a of h.truth(instance).approvals) {
      h.bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit reset between walks" });
    }
    await h.sleep(800);
    const runs = h.bridge(instance, "GET", "/runs").runs ?? [];
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    const failed = runs.filter((r) => r.status === "error" && (r.startedAt ?? r.createdAt ?? Date.now()) >= dayAgo);
    const s = await h.openCtx("desktop");
    await h.signIn(s.page, base, instance);
    await h.settle(s.page, 1500);
    const how = await h.pressMenu(s, "/approvals");
    await h.settle(s.page, 3000);
    const text = await s.page.evaluate(() => (document.querySelector("main")?.innerText ?? "").replace(/\s+/g, " "));
    await s.page.screenshot({ path: path.join(dir, "queue-all-clear-desktop.png") });
    await s.close();
    const said = /All caught up![^.]*\.[^.]*\./.exec(text)?.[0] ?? /All caught up!.{0,160}/.exec(text)?.[0] ?? "(no all-clear on the page)";
    console.log(
      `bridge: ${failed.length} failed run(s) in the last 24 h (${[...new Set(failed.map((r) => r.recipeName))].join(", ") || "none"}), ` +
        `${h.truth(instance).approvals.length} waiting · ${how}; the queue says: "${said}"`,
    );
    const present = /running smoothly/i.test(text) && failed.length > 0;
    console.log(present ? "PRESENT: the all-clear speaks for recipes the page has not looked at" : "ABSENT");
    code = present ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 300)}`);
  }
  process.exit(code);
})();
