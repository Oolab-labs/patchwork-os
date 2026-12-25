#!/usr/bin/env node
// Finding check: with the dashboard open in six tabs of one browser, no tab is
// answered any more, and the header still says "Connected".
//
//   node st-six-tabs-and-nothing-loads.cjs <instance> <dashboard-url>
//
// Starting state: bridge running (nothing is stopped or simulated). One fresh
// desktop profile signs in (tab 1) and opens five side-menu entries in new tabs
// with Ctrl+click. Tab 1 then asks for what every page asks for every few
// seconds (/dashboard/api/bridge/status) and is given 8 seconds; then "Inbox" is
// pressed in tab 1 and the page is read 10 seconds later.
//
// Exit 1 while that request goes unanswered with six tabs open. Exit 0 when it
// is answered. Exit 2 if six tabs could not be opened. Every wait has a limit.
const path = require("node:path");
const h = require("../journeys/states-lib.cjs");

const within = (p, ms, fallback) =>
  Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]).catch(() => fallback);
const ask = (page) =>
  within(
    page.evaluate(async () => {
      const t0 = performance.now();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch("/dashboard/api/bridge/status", { signal: ctl.signal, cache: "no-store" });
        clearTimeout(timer);
        return `answered ${r.status} in ${Math.round(performance.now() - t0)} ms`;
      } catch {
        return "NOT answered in 8 s";
      }
    }),
    11000,
    "NOT answered in 8 s",
  );

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node st-six-tabs-and-nothing-loads.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const limit = setTimeout(() => {
    console.log("check stopped by its own 3-minute limit");
    process.exit(2);
  }, 180000);
  const dir = h.evidenceDir(instance, "checks");
  if (!h.bridgeRunning(instance)) h.sh(path.join(h.HARNESS, "instance.sh"), ["restart-bridge", instance]);
  const s = await h.openCtx("desktop");
  // Event streams this profile is holding open right now, over all its tabs.
  const held = new Set();
  s.context.on("response", (r) => {
    if (r.request().resourceType() === "eventsource" && r.status() === 200) held.add(r.request());
  });
  s.context.on("requestfinished", (r) => held.delete(r));
  s.context.on("requestfailed", (r) => held.delete(r));
  const waitHeld = async (n) => {
    for (let i = 0; i < 40 && held.size < n; i++) await new Promise((r) => setTimeout(r, 500));
    return held.size;
  };
  let code = 2;
  try {
    await h.signIn(s.page, base, instance);
    await h.settle(s.page, 2000);
    const tab1 = s.page;
    // A bridge that has only just started answers the stream late; wait for tab 1's.
    if ((await waitHeld(1)) < 1) {
      await tab1.reload({ waitUntil: "domcontentloaded" });
      await waitHeld(1);
    }
    const alone = await ask(tab1);
    let tabs = 1;
    const log = [];
    for (const href of ["/inbox", "/approvals", "/recipes", "/activity", "/butler"]) {
      const link = tab1.locator(`aside.app-sidebar a[href="/dashboard${href}"]`).first();
      const opened = s.context.waitForEvent("page", { timeout: 8000 }).catch(() => null);
      await within(link.click({ modifiers: ["Control"], timeout: 5000 }), 6000, null);
      const pg = await opened;
      if (!pg) break;
      tabs += 1;
      await within(pg.waitForLoadState("domcontentloaded"), 10000, null);
      const streams = await waitHeld(tabs);
      await pg.waitForTimeout(1500).catch(() => {});
      log.push(`${tabs} tabs (${streams} live streams held): ${await ask(tab1)}`);
    }
    if (tabs < 6) {
      console.log(`check could not run: only ${tabs} tabs opened`);
    } else {
      const withSix = log[log.length - 1];
      const pill = await within(tab1.evaluate(() => document.querySelector(".identity-pill")?.innerText.replace(/\s+/g, " ") ?? ""), 4000, "?");
      await within(tab1.bringToFront(), 3000, null);
      await within(tab1.locator('aside.app-sidebar a[href="/dashboard/inbox"]').first().click({ timeout: 5000 }), 6000, null);
      await tab1.waitForTimeout(10000).catch(() => {});
      const inbox = await within(
        tab1.evaluate(() => ({
          text: (document.querySelector("main")?.innerText ?? "").replace(/\s+/g, " ").slice(0, 120),
          skeletons: document.querySelectorAll("main .skeleton").length,
        })),
        4000,
        { text: "?", skeletons: -1 },
      );
      await within(tab1.screenshot({ path: path.join(dir, "six-tabs-tab1-inbox-10s-desktop.png"), timeout: 8000 }), 9000, null);
      console.log(
        `tab 1's request to the dashboard — 1 tab: ${alone}; ${log.join("; ")} · with six open, tab 1's header reads "${pill}"; ` +
          `"Inbox" pressed in tab 1, 10 s later: ${inbox.text ? `"${inbox.text}"` : "no words"}, ${inbox.skeletons} placeholder bars`,
      );
      const present = /NOT answered/.test(withSix);
      console.log(present ? "PRESENT: six tabs use up the browser's connections to the dashboard" : "ABSENT");
      code = present ? 1 : 0;
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  clearTimeout(limit);
  await within(s.close(), 8000, null);
  process.exit(code);
})();
