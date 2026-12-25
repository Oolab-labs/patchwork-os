#!/usr/bin/env node
// Finding check: an installed automation's own page says "Recipe not found.
// No recipe named … is installed." whenever its list has not arrived.
//
//   node st-recipe-page-says-not-installed.cjs <instance> <dashboard-url>
//
// Starting state: the bridge is healthy and lists the recipe daily-status (read
// from the bridge here). Two looks, each in a fresh desktop profile:
//   A  the person has the recipe's page open (reached by pressing its card) and
//      reloads it while the dashboard's bridge routes are answered 500 INSIDE
//      THE BROWSER (simulated);
//   B  the same routes are held 10 seconds inside the browser (simulated); the
//      person presses the card on the list and the page is read 3 seconds later.
//
// Exit 1 while either look shows "Recipe not found" for a recipe the bridge
// lists. Exit 0 otherwise. Exit 2 if the check could not run.
const path = require("node:path");
const h = require("../journeys/states-lib.cjs");

const NAME = "daily-status";
const read = (page) =>
  page.evaluate(() => (document.querySelector("main")?.innerText ?? "").replace(/\s+/g, " ").replace(/^Bridge offline\..*?Dismiss /, "").slice(0, 200));

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node st-recipe-page-says-not-installed.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "checks");
  let code = 2;
  try {
    const listed = h.truth(instance).recipes ?? [];
    if (!listed.includes(NAME)) throw new Error(`the bridge does not list ${NAME}`);

    // A — open, then reloaded while the routes answer 500.
    const a = await h.openCtx("desktop", { blockServiceWorkers: true });
    await h.signIn(a.page, base, instance);
    await h.settle(a.page, 1200);
    const how = await h.goTo(a, base, "05-automation", { recipe: NAME });
    await h.settle(a.page, 1500);
    const healthy = await read(a.page);
    await h.simulateBridge(a.context, "500");
    await a.page.reload({ waitUntil: "domcontentloaded" });
    await a.page.waitForTimeout(6000);
    const A = await read(a.page);
    await a.page.screenshot({ path: path.join(dir, "recipe-not-found-A-500-desktop.png") });
    await a.close();

    // B — the card pressed while every route takes 10 s.
    const b = await h.openCtx("desktop", { blockServiceWorkers: true });
    await h.signIn(b.page, base, instance);
    await h.settle(b.page, 1200);
    await h.simulateBridge(b.context, "slow", 10000);
    await h.goTo(b, base, "05-automation", { recipe: NAME, listWaitMs: 16000 });
    await b.page.waitForTimeout(3000);
    const B = await read(b.page);
    await b.page.screenshot({ path: path.join(dir, "recipe-not-found-B-slow-3s-desktop.png") });
    const t0 = Date.now();
    let wrongFor = 3;
    while (Date.now() - t0 < 30000 && /Recipe not found/.test(await read(b.page))) {
      await b.page.waitForTimeout(500);
      wrongFor = 3 + Math.round((Date.now() - t0) / 1000);
    }
    await b.close();

    const quote = (t) => (/Recipe not found.*?installed\./.exec(t)?.[0] ?? t.slice(0, 70));
    console.log(
      `bridge lists "${NAME}" among ${listed.length} (healthy page begins "${healthy.slice(0, 34)}…"; ${how}) · ` +
        `reloaded while routes answer 500 in the browser: "${quote(A)}" · ` +
        `card pressed while routes are held 10 s in the browser: "${quote(B)}" for about ${wrongFor} s`,
    );
    const present = /Recipe not found/.test(A) || /Recipe not found/.test(B);
    console.log(present ? "PRESENT: the page says an installed recipe is not installed" : "ABSENT");
    code = present ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 300)}`);
  }
  process.exit(code);
})();
