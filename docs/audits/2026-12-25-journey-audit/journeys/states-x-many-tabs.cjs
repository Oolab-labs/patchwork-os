#!/usr/bin/env node
// A sixth state the five did not name, met while capturing them: the same
// browser has the dashboard open in several tabs.
//
//   node states-x-many-tabs.cjs <instance> <dashboard-url>
//
// One fresh browser profile at 1440x900, bridge running and healthy. Sign in
// (tab 1, the landing page). Then open the side menu's entries in new tabs, one
// at a time (Ctrl+click, as a person does), and after each one ask from tab 1
// for the same thing every page asks for every few seconds
// (/dashboard/api/bridge/status), giving it 8 seconds.
//
// When a request from tab 1 is no longer answered, the script records, without
// touching the bridge:
//   - what tab 1 shows 40 seconds later (does it say anything is wrong?);
//   - what happens when "Inbox" is pressed in tab 1's menu;
//   - what one more new tab shows after 20 seconds;
//   - whether closing one tab brings the others back.
//
// Every wait has a limit, because the point of this state is that things stop
// answering. Output: $AUDIT_ROOT/evidence/states/<instance>/x-many-tabs/.
const path = require("node:path");
const h = require("./states-lib.cjs");

const within = (p, ms, fallback) =>
  Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]).catch(() => fallback);

async function ask(page) {
  return within(
    page.evaluate(async () => {
      const t0 = performance.now();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch("/dashboard/api/bridge/status", { signal: ctl.signal, cache: "no-store" });
        clearTimeout(timer);
        return { answered: true, status: r.status, ms: Math.round(performance.now() - t0) };
      } catch {
        return { answered: false, waitedMs: Math.round(performance.now() - t0) };
      }
    }),
    11000,
    { answered: false, waitedMs: 11000, note: "the page itself did not respond" },
  );
}

async function look(page, dir, name) {
  const file = path.join(dir, `${name}.png`);
  const shot = await within(page.screenshot({ path: file, timeout: 8000 }).then(() => file), 9000, null);
  const text = await within(
    page.evaluate(() => ({
      url: location.href,
      pill: document.querySelector(".identity-pill")?.innerText.replace(/\s+/g, " ") ?? null,
      banner: document.querySelector('#main-content > [role="status"]')?.innerText.replace(/\s+/g, " ") ?? null,
      ticker: document.querySelector(".app-header")?.innerText.replace(/\s+/g, " ").slice(0, 160) ?? null,
      main: (document.querySelector("main")?.innerText ?? document.body?.innerText ?? "").replace(/\s+/g, " ").slice(0, 500),
    })),
    6000,
    { unreadable: true },
  );
  return { screenshot: shot, ...text };
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-x-many-tabs.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "x-many-tabs");
  const record = { instance, base, at: new Date().toISOString(), truth: h.truth(instance), steps: [] };
  const save = () => h.writeResult(path.join(dir, "many-tabs.json"), record);
  const watchdog = setTimeout(() => {
    record.steps.push({ step: "stopped by the script's own 4-minute limit" });
    save();
    process.exit(3);
  }, 240000);

  const s = await h.openCtx("desktop");
  const streams = [];
  const count = (pg, label) =>
    pg.on("request", (r) => {
      if (r.resourceType() === "eventsource") streams.push(`${label}: ${new URL(r.url()).pathname}`);
    });
  count(s.page, "tab 1");
  // Event streams the profile is holding open right now, over all its tabs. A
  // tab whose stream is not open (a bridge that has only just started answers
  // it late) holds no connection, so each new tab is given time to open its own.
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
  await h.signIn(s.page, base, instance);
  await h.settle(s.page, 2000);
  const tab1 = s.page;
  if ((await waitHeld(1)) < 1) {
    await tab1.reload({ waitUntil: "domcontentloaded" });
    await waitHeld(1);
  }
  record.steps.push({ step: "1 tab open (the landing page after sign-in)", fromTab1: await ask(tab1), tab1: await look(tab1, dir, "01-one-tab") });

  const menu = ["/inbox", "/approvals", "/recipes", "/activity", "/butler", "/connections", "/settings"];
  const tabs = [tab1];
  let frozenAt = null;
  for (const href of menu) {
    const link = tab1.locator(`aside.app-sidebar a[href="/dashboard${href}"]`).first();
    if ((await within(link.count(), 4000, 0)) === 0) continue;
    const label = (await within(link.innerText(), 4000, href)).replace(/\s+/g, " ").trim();
    const opened = s.context.waitForEvent("page", { timeout: 8000 }).catch(() => null);
    await within(link.click({ modifiers: ["Control"], timeout: 5000 }), 6000, null);
    const pg = await opened;
    if (!pg) {
      record.steps.push({ step: `Ctrl+click "${label}" opened no tab` });
      continue;
    }
    count(pg, `tab ${tabs.length + 1}`);
    tabs.push(pg);
    await within(pg.waitForLoadState("domcontentloaded"), 10000, null);
    const liveStreams = await waitHeld(tabs.length);
    await pg.waitForTimeout(2000).catch(() => {});
    const fromTab1 = await ask(tab1);
    const step = {
      step: `${tabs.length} tabs open (newest: Ctrl+click on "${label}")`,
      newTab: await look(pg, dir, `0${tabs.length}-tab-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`),
      fromTab1,
      liveStreamsHeld: liveStreams,
    };
    record.steps.push(step);
    console.log(`${step.step}: tab 1's request ${fromTab1.answered ? `answered ${fromTab1.status} in ${fromTab1.ms} ms` : `NOT answered in ${fromTab1.waitedMs} ms`}; live event streams held: ${liveStreams}`);
    save();
    if (!fromTab1.answered) {
      frozenAt = tabs.length;
      break;
    }
  }
  record.frozenAtTabs = frozenAt;
  record.streams = streams;

  if (frozenAt) {
    // (a) Tab 1, untouched for 40 seconds.
    await tab1.bringToFront().catch(() => {});
    await tab1.waitForTimeout(40000).catch(() => {});
    const after40 = await look(tab1, dir, "10-tab1-40s-after-the-freeze");
    record.steps.push({ step: "tab 1, 40 s later, untouched", tab1: after40, fromTab1: await ask(tab1) });
    console.log(`tab 1 after 40 s: pill "${after40.pill}", banner: ${after40.banner ? `"${after40.banner}"` : "none"}`);
    console.log(`tab 1 says: ${String(after40.main).slice(0, 200)}`);

    // (b) Press "Inbox" in tab 1.
    const before = tab1.url();
    await within(tab1.locator('aside.app-sidebar a[href="/dashboard/inbox"]').first().click({ timeout: 5000 }), 6000, null);
    await tab1.waitForTimeout(10000).catch(() => {});
    const pressed = await look(tab1, dir, "11-tab1-pressed-inbox-10s-later");
    record.steps.push({ step: 'tab 1: pressed "Inbox", waited 10 s', addressBefore: before, tab1: pressed });
    console.log(`tab 1 after pressing "Inbox" and 10 s: address ${pressed.url}; shows: ${String(pressed.main).slice(0, 160)}`);

    // (c) One more tab, by address.
    const extra = await s.context.newPage();
    const t0 = Date.now();
    const loaded = await within(
      extra.goto(base, { waitUntil: "domcontentloaded", timeout: 20000 }).then(() => true),
      21000,
      false,
    );
    const extraLook = await look(extra, dir, "12-one-more-tab-after-20s");
    record.steps.push({ step: "one more tab, dashboard address typed", loaded, waitedMs: Date.now() - t0, tab: extraLook });
    console.log(`one more tab: ${loaded ? `loaded in ${Date.now() - t0} ms` : `nothing after ${Date.now() - t0} ms`}; shows: ${JSON.stringify(extraLook.main ?? extraLook).slice(0, 120)}`);
    await within(extra.close(), 5000, null);

    // (d) Close one of the tabs.
    await within(tabs[tabs.length - 1].close(), 5000, null);
    await tab1.waitForTimeout(3000).catch(() => {});
    const afterClose = await ask(tab1);
    record.steps.push({ step: "closed the newest tab", fromTab1: afterClose });
    console.log(`after closing one tab: tab 1's request ${afterClose.answered ? `answered ${afterClose.status} in ${afterClose.ms} ms` : "still not answered"}`);
  } else {
    console.log(`no freeze with ${tabs.length} tabs open`);
  }
  save();
  clearTimeout(watchdog);
  await within(s.close(), 8000, null);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
