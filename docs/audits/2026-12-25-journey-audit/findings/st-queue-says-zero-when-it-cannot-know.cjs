#!/usr/bin/env node
// Finding check: the approvals queue's heading says "0 waiting" (and a green
// "0 pending") whenever it has no list, including when it could not get one.
//
//   node st-queue-says-zero-when-it-cannot-know.cjs <instance> <dashboard-url>
//
// Starting state (made here with the harness): one request waiting (the bridge's
// own /approvals says so). Three looks at the queue page, each in a fresh
// desktop profile, reached by pressing "Approvals" in the side menu:
//   A  the dashboard's bridge routes are answered 500 INSIDE THE BROWSER
//      (simulated; the bridge is healthy and still holds the request);
//   B  the same routes are held 10 seconds inside the browser (simulated);
//   C  the bridge is really stopped with the harness (and restarted afterwards;
//      stopping it ends the waiting request).
//
// Exit 1 while the heading states a number of waiting requests in A or C, or
// says "0 waiting" for more than 2 seconds in B. Exit 0 when it says it does not
// know. Exit 2 if the check could not run.
const path = require("node:path");
const h = require("../journeys/states-lib.cjs");

const readQueue = (page) =>
  page.evaluate(() => {
    const flat = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const main = document.querySelector("main");
    return {
      heading: flat(main?.querySelector("h1")?.innerText),
      pill: [...(main?.querySelectorAll(".pill") ?? [])].map((e) => flat(e.innerText)).filter((t) => /pending/.test(t)).join(" | "),
      alert: [...(main?.querySelectorAll('[role="alert"]') ?? [])].map((e) => flat(e.innerText)).join(" | "),
      retry: [...(main?.querySelectorAll("button") ?? [])].some((b) => /retry|try again/i.test(b.innerText)),
    };
  });

async function openQueue(instance, base, simulate) {
  const s = await h.openCtx("desktop", { blockServiceWorkers: Boolean(simulate) });
  await h.signIn(s.page, base, instance);
  await h.settle(s.page, 1500);
  if (simulate) await h.simulateBridge(s.context, simulate, 10000);
  await h.pressMenu(s, "/approvals");
  return s;
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node st-queue-says-zero-when-it-cannot-know.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "checks");
  let code = 2;
  try {
    await h.ensureApproval(instance);
    const held = h.truth(instance).approvals.length;

    // A — answered 500 in the browser.
    const a = await openQueue(instance, base, "500");
    await a.page.waitForTimeout(6000);
    const A = await readQueue(a.page);
    await a.page.screenshot({ path: path.join(dir, "queue-zero-A-500-desktop.png") });
    await a.close();

    // B — held 10 s in the browser.
    const b = await openQueue(instance, base, "slow");
    const t0 = Date.now();
    let zeroUntil = null;
    let B3 = null;
    while (Date.now() - t0 < 40000) {
      const r = await readQueue(b.page);
      if (!B3 && Date.now() - t0 >= 3000) {
        B3 = r;
        await b.page.screenshot({ path: path.join(dir, "queue-zero-B-slow-3s-desktop.png") });
      }
      if (/\b0 waiting/.test(r.heading)) zeroUntil = Date.now() - t0;
      else if (zeroUntil !== null) break;
      await b.page.waitForTimeout(500);
    }
    await b.close();

    // C — the bridge really stopped.
    h.sh(path.join(h.HARNESS, "instance.sh"), ["stop-bridge", instance]);
    let C;
    try {
      const c = await openQueue(instance, base, null);
      await c.page.waitForTimeout(6000);
      C = await readQueue(c.page);
      await c.page.screenshot({ path: path.join(dir, "queue-zero-C-bridge-stopped-desktop.png") });
      await c.close();
    } finally {
      h.sh(path.join(h.HARNESS, "instance.sh"), ["restart-bridge", instance]);
    }

    const states = (r) => /\b\d+ waiting/.test(r.heading);
    console.log(
      `bridge held ${held} waiting · routes answered 500 in the browser: "${A.heading}", pill "${A.pill}", notice "${A.alert}" · ` +
        `routes held 10 s in the browser: "${B3?.heading}" for about ${zeroUntil === null ? 0 : Math.round(zeroUntil / 1000)} s · ` +
        `bridge stopped: "${C.heading}", pill "${C.pill}", notice "${C.alert}" · control to try again: ${A.retry || C.retry ? "yes" : "no"}`,
    );
    const present = states(A) || states(C) || (zeroUntil ?? 0) > 2000;
    console.log(present ? "PRESENT: the heading states a count it does not have" : "ABSENT");
    code = present ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 300)}`);
  }
  process.exit(code);
})();
