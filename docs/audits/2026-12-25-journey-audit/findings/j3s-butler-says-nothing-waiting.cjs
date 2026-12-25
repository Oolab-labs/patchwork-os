#!/usr/bin/env node
// Finding check: Butler is open (it is where a Simple-menu newcomer lands) and
// reads "Nothing is waiting for your decision." A request then arrives. Butler
// keeps saying nothing is waiting.
//
//   node j3s-butler-says-nothing-waiting.cjs <instance> <dashboard-url>
//
// Starting state (made here): no request waiting, Butler open in a fresh
// profile; then the harness seed (an agent asks to delete notes/old-draft.md).
// Waits 40 seconds, which is longer than every refresh timer in the dashboard.
// Exit 1 while Butler still says nothing is waiting although the bridge holds
// one request. Exit 0 when Butler shows it.
const h = require("../journeys/j3-simple-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3s-butler-says-nothing-waiting.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  for (const a of h.pending(instance)) h.bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit reset between walks" });
  await h.sleep(800);
  const { context, page: first, close } = await h.openProfile("desktop");
  let code = 2;
  try {
    await h.signIn(first, base, instance);
    await h.settle(first, 2000);
    const page = await context.newPage();
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await h.settle(page, 2500);
    if (!page.url().includes("/butler")) {
      await page.locator("aside.app-sidebar").getByRole("link", { name: /^Butler/ }).first().click();
      await h.settle(page, 2500);
    }
    const before = (await page.locator("p.butlerStatus").first().innerText()).trim();
    await h.seedOne(instance);
    const t0 = Date.now();
    let bellAt = null;
    while (Date.now() - t0 < 40000) {
      if (bellAt === null && (await page.locator("a.topbar-bell span.topbar-bell-dot").count()) > 0) bellAt = Math.round((Date.now() - t0) / 1000);
      await page.waitForTimeout(500);
    }
    const after = (await page.locator("p.butlerStatus").first().innerText()).trim();
    const asks = await page.locator("#butler-ask").count();
    const held = h.pending(instance).length;
    console.log(`Butler before the request: "${before}"; 40 s after it arrived: "${after}" (ask shown: ${asks > 0 ? "yes" : "no"}); the bridge holds ${held} request(s)`);
    console.log(`the only change on screen: the dot on the top-bar bell, ${bellAt === null ? "never within 40 s" : `after about ${bellAt} s`}`);
    code = held > 0 && asks === 0 && /Nothing is waiting/.test(after) ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  await close();
  process.exit(code);
})();
