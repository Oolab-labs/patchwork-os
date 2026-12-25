#!/usr/bin/env node
// Finding check: a run's own page answers every failure with a bare status code
// ("Failed to load run: 404", "… 500", "… 503"), a title that stays "…", and no
// way to try again.
//
//   node st-run-page-bare-status-code.cjs <instance> <dashboard-url>
//
// Starting state: bridge running with at least one run. Two looks, each in a
// fresh desktop profile:
//   A  the address of a run that is not in the run log (an old link or bookmark;
//      the bridge is healthy);
//   B  a run that exists, reached through the list, then reloaded while the
//      dashboard's bridge routes are answered 500 INSIDE THE BROWSER (simulated).
//
// Exit 1 while either look shows "Failed to load run: <number>" with no control
// to try again. Exit 0 otherwise. Exit 2 if the check could not run.
const path = require("node:path");
const h = require("../journeys/states-lib.cjs");

const read = (page) =>
  page.evaluate(() => {
    const main = document.querySelector("main");
    const text = (main?.innerText ?? "").replace(/\s+/g, " ").replace(/^Bridge offline\..*?Dismiss /, "");
    const controls = [...(main?.querySelectorAll("button, a") ?? [])]
      .filter((e) => !e.closest('#main-content > [role="status"]'))
      .map((e) => e.innerText.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    return { text: text.slice(0, 160), controls };
  });

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node st-run-page-bare-status-code.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "checks");
  let code = 2;
  try {
    const t = h.truth(instance);
    if (t.bridge !== "running" || !t.runs) throw new Error("needs a running bridge with at least one run");
    const missing = Math.max(...t.runSeqs.map((r) => r.seq)) + 1000;
    const real = h.pickIds(instance).runSeq;

    const a = await h.openCtx("desktop");
    await h.signIn(a.page, base, instance);
    await h.settle(a.page, 1200);
    await a.page.goto(`${base}/runs/${missing}`, { waitUntil: "domcontentloaded" });
    await h.settle(a.page, 4000);
    const A = await read(a.page);
    await a.page.screenshot({ path: path.join(dir, "run-page-A-no-such-run-desktop.png") });
    await a.close();

    const b = await h.openCtx("desktop", { blockServiceWorkers: true });
    await h.signIn(b.page, base, instance);
    await h.settle(b.page, 1200);
    const how = await h.goTo(b, base, "10-run", { runSeq: real });
    await h.settle(b.page, 1500);
    await h.simulateBridge(b.context, "500");
    await b.page.reload({ waitUntil: "domcontentloaded" });
    await b.page.waitForTimeout(45000);
    const B = await read(b.page);
    await b.page.screenshot({ path: path.join(dir, "run-page-B-500-45s-desktop.png") });
    await b.close();

    const bare = (r) => /Failed to load run: \d{3}/.test(r.text) && !r.controls.some((c) => /retry|try again|reload/i.test(c));
    console.log(
      `run #${missing} is not in the log, bridge healthy: "${A.text}", controls ${JSON.stringify(A.controls)} · ` +
        `run #${real} reloaded while routes answer 500 in the browser, 45 s later: "${B.text}", controls ${JSON.stringify(B.controls)}`,
    );
    const present = bare(A) || bare(B);
    console.log(present ? "PRESENT: a status code is all the page says, and it offers no way to try again" : "ABSENT");
    code = present ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 300)}`);
  }
  process.exit(code);
})();
