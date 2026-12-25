#!/usr/bin/env node
// Finding check: "Dismiss" on the bridge-offline banner hides it for the rest of
// the tab's life, so a later outage is not announced; at phone size nothing else
// in the page frame says the bridge cannot be reached.
//
//   node st-offline-banner-stays-dismissed.cjs <instance> <dashboard-url>
//
// Starting state (made here with the harness): bridge stopped. A fresh phone
// profile (390x844) signs in, sees the banner and taps "Dismiss". Then:
//   1. the page is reloaded with the bridge still down;
//   2. the bridge is started, the page is left until it shows live data, the
//      bridge is stopped again (a second outage) and the page is left 50 s.
// The bridge is running again when the check ends.
//
// Exit 1 while the banner stays away after the reload or through the second
// outage. Exit 0 when it comes back for either. Exit 2 if the check could not run.
const path = require("node:path");
const h = require("../journeys/states-lib.cjs");

const bannerShown = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('#main-content > [role="status"]');
    return Boolean(el && /Bridge offline/i.test(el.innerText) && el.getBoundingClientRect().height > 0);
  });
const frameWords = (page) =>
  page.evaluate(() => {
    // Words outside the page body (top bar, bottom bar) that speak of the connection.
    const out = [];
    for (const el of document.querySelectorAll(".app-header *, nav.mobile-bottom-nav *")) {
      const r = el.getBoundingClientRect();
      const t = (el.childElementCount === 0 ? el.textContent : "").replace(/\s+/g, " ").trim();
      if (t && r.width > 0 && r.height > 0 && /(offline|disconnected|unreachable|connected)/i.test(t)) out.push(t);
    }
    return out;
  });

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node st-offline-banner-stays-dismissed.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const instanceSh = path.join(h.HARNESS, "instance.sh");
  const dir = h.evidenceDir(instance, "checks");
  let code = 2;
  const s = await h.openCtx("phone");
  try {
    h.sh(instanceSh, ["stop-bridge", instance]);
    await h.signIn(s.page, base, instance);
    await h.settle(s.page, 4000);
    const first = await bannerShown(s.page);
    const dismiss = s.page.getByRole("button", { name: /Dismiss/ }).first();
    if (!first || (await dismiss.count()) === 0) {
      console.log(`check could not run: banner shown with the bridge stopped: ${first}`);
    } else {
      await dismiss.tap();
      await s.page.waitForTimeout(800);
      await s.page.reload({ waitUntil: "domcontentloaded" });
      await h.settle(s.page, 5000);
      const afterReload = await bannerShown(s.page);
      await s.page.screenshot({ path: path.join(dir, "banner-1-dismissed-then-reloaded-phone.png") });

      h.sh(instanceSh, ["restart-bridge", instance]);
      // Wait until this page itself shows live data again (it polls on a back-off).
      let live = false;
      for (let i = 0; i < 30 && !live; i++) {
        await s.page.waitForTimeout(3000);
        live = await s.page.evaluate(() => /●\s*bridge\s/.test(document.querySelector("main")?.innerText ?? ""));
      }
      h.sh(instanceSh, ["stop-bridge", instance]);
      await s.page.waitForTimeout(50000);
      const secondOutage = await bannerShown(s.page);
      const words = await frameWords(s.page);
      await s.page.screenshot({ path: path.join(dir, "banner-2-second-outage-50s-phone.png") });
      // What the person then meets on the approvals queue.
      await h.goTo(s, base, "07-approvals");
      await h.settle(s.page, 3500);
      const queue = await s.page.evaluate(() => (document.querySelector("main h1")?.innerText ?? "").replace(/\s+/g, " "));
      await s.page.screenshot({ path: path.join(dir, "banner-3-queue-in-second-outage-phone.png") });
      console.log(
        `phone, bridge stopped, banner shown, "Dismiss" tapped · after a reload (still stopped) banner shown: ${afterReload} · ` +
          `bridge started (page showed live data: ${live}), stopped again, 50 s later banner shown: ${secondOutage} · ` +
          `words about the connection in the top and bottom bars: ${words.length ? words.join(" | ") : "none"} · the queue's heading then: "${queue}"`,
      );
      code = !afterReload || !secondOutage ? 1 : 0;
      console.log(code === 1 ? "PRESENT: one tap hides the notice for later outages too" : "ABSENT");
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  } finally {
    await s.close().catch(() => {});
    h.sh(instanceSh, ["restart-bridge", instance]);
  }
  process.exit(code);
})();
