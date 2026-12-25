#!/usr/bin/env node
// Journey: simple-premise-stickiness
//
// Question: a newcomer's browser comes up in Simple without being asked. Does
// it stay Simple through ordinary use, and if not, what is the shortest thing
// a person does that loses it, and what do they see?
//
//   node simple-premise-stickiness.cjs <instance> <dashboard-url>
//
// Every part starts from a fresh profile that is left to choose its own mode,
// and moves only by clicking visible controls and by reloading the page.
//   tour       each menu page in turn, reload after each (desktop and phone)
//   alone      for each menu page: a fresh profile, open only that page, reload
//   oneClick   one ordinary click on the first screen, then reload
//   nextVisit  open Activity once, then come back to the dashboard address
//   chosen     the same after the person has used the control to choose Simple
// Writes stickiness.json and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/stickiness/.
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

const brief = (m) => ({
  at: m.path,
  control: m.toggleText,
  controlVisible: m.toggleVisible,
  menuItems: m.menuLinks,
  cookie: m.cookieMode,
  storedChoice: m.storedMode,
  storageKeys: m.storageKeys,
});

async function fresh(size, instance, base) {
  const prof = await sp.openProfile(size);
  await sp.signIn(prof.page, base, instance);
  await sp.waitForMenu(prof.page);
  await sp.settle(prof.page, 1200);
  return prof;
}

async function reload(page) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await sp.waitForMenu(page);
  await sp.settle(page, 1200);
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("stickiness");
  const out = { journey: "simple-premise-stickiness", instance, base, at: new Date().toISOString(), tour: {}, alone: {}, oneClick: [], nextVisit: {}, chosen: {} };

  // ---- tour ---------------------------------------------------------------
  let menu = null;
  for (const size of ["desktop", "phone"]) {
    const prof = await fresh(size, instance, base);
    const { page, record } = prof;
    const start = await sp.modeState(page);
    menu = await sp.readMenu(page, base);
    const steps = [];
    let flippedAt = null;
    const labelsBefore = start.menuLabels;
    for (const item of menu) {
      // After the menu has changed, the item may carry another label; find it by destination.
      const now = await sp.readMenu(page, base);
      const label = (now.find((m) => m.path === item.path) ?? item).label;
      await sp.clickMenu(page, size, label);
      await sp.settle(page, 1200);
      const before = await sp.modeState(page);
      if (!flippedAt) await sp.snap(page, record, dir, `tour-${String(steps.length + 1).padStart(2, "0")}-${item.label.replace(/\W+/g, "-").toLowerCase()}-before-reload`, `clicked "${label}"`);
      await reload(page);
      const after = await sp.modeState(page);
      const step = { page: item.label, clickedLabel: label, beforeReload: brief(before), afterReload: brief(after), stayedOnPage: after.path === before.path };
      steps.push(step);
      if (!flippedAt && after.toggleText !== "Simple") {
        flippedAt = item.label;
        step.flip = true;
        if (size === "phone") {
          await page.getByRole("button", { name: "Open navigation" }).first().click();
          await page.waitForTimeout(400);
        }
        await sp.snap(page, record, dir, `tour-${String(steps.length).padStart(2, "0")}-${item.label.replace(/\W+/g, "-").toLowerCase()}-after-reload`, `reloaded on "${label}"`);
        step.menuAfter = after.menuLabels;
        step.menuBefore = labelsBefore;
        step.wordsOnScreenAboutTheChange = await page.evaluate(() => {
          const t = document.body.innerText;
          return (t.match(/[^\n]*\b(simple|advanced)\b[^\n]*/gi) ?? []).slice(0, 5);
        });
        if (size === "phone") await sp.closeDrawer(page);
      }
    }
    out.tour[size] = { start: brief(start), steps, flippedAfter: flippedAt, endedIn: steps[steps.length - 1].afterReload.control };
    await prof.close();
  }

  // ---- alone: which page loses it by merely being opened ------------------
  for (const size of ["desktop", "phone"]) {
    out.alone[size] = [];
    for (const item of menu) {
      const prof = await fresh(size, instance, base);
      const { page } = prof;
      const start = await sp.modeState(page);
      if (item.path !== "/") {
        await sp.clickMenu(page, size, item.label);
        await sp.settle(page, 1200);
      }
      const opened = await sp.modeState(page);
      await reload(page);
      const after = await sp.modeState(page);
      out.alone[size].push({
        page: item.label,
        start: start.toggleText,
        keysWrittenByOpening: opened.storageKeys.filter((k) => !start.storageKeys.includes(k)),
        afterReload: brief(after),
        lostSimple: start.toggleText === "Simple" && after.toggleText !== "Simple",
      });
      await prof.close();
    }
  }

  // ---- oneClick: an ordinary click on the first screen, then reload -------
  const clicks = [
    { name: "the colour-theme control in the top bar", size: "desktop", act: (page) => page.locator("button.theme-toggle").first().click() },
    { name: "the colour-theme control in the top bar", size: "phone", act: (page) => page.locator("button.theme-toggle").first().click() },
    { name: "the ✕ beside the live ticker in the top bar", size: "desktop", act: (page) => page.locator("header.app-header .activity-ticker button, header.app-header button[aria-label*='ticker' i]").first().click() },
    { name: '"show plumbing" on Overview', size: "desktop", act: (page) => page.getByRole("button", { name: /show plumbing/ }).first().click() },
    { name: "the ✕ on the explainer card on Automations", size: "desktop", open: "Automations", act: (page) => page.getByRole("button", { name: "Dismiss this hint" }).first().click() },
    { name: "the ✕ on the explainer card on Inbox", size: "phone", open: "Inbox", act: (page) => page.getByRole("button", { name: "Dismiss this hint" }).first().click() },
  ];
  for (const c of clicks) {
    const prof = await fresh(c.size, instance, base);
    const { page, record } = prof;
    const entry = { click: c.name, size: c.size, onPage: c.open ?? "landing" };
    try {
      if (c.open) {
        await sp.clickMenu(page, c.size, c.open);
        await sp.settle(page, 1200);
      }
      const start = await sp.modeState(page);
      await c.act(page);
      await page.waitForTimeout(500);
      const clicked = await sp.modeState(page);
      await reload(page);
      const after = await sp.modeState(page);
      Object.assign(entry, {
        start: start.toggleText,
        keysWrittenByTheClick: clicked.storageKeys.filter((k) => !start.storageKeys.includes(k)),
        afterReload: brief(after),
        lostSimple: start.toggleText === "Simple" && after.toggleText !== "Simple",
      });
      if (entry.lostSimple && c.size === "desktop" && !out.oneClick.some((x) => x.screenshot)) {
        entry.screenshot = await sp.snap(page, record, dir, "one-click-then-reload", `clicked ${c.name}, then reloaded`);
      }
    } catch (e) {
      entry.note = `control not found or not clickable: ${String(e).split("\n")[0].slice(0, 140)}`;
    }
    out.oneClick.push(entry);
    await prof.close();
  }

  // ---- nextVisit: open Activity once, come back later ---------------------
  for (const size of ["desktop", "phone"]) {
    const prof = await fresh(size, instance, base);
    const { page, record, context } = prof;
    const activity = menu.find((m) => m.path === "/activity");
    const visits = [];
    const start = await sp.modeState(page);
    await sp.snap(page, record, dir, "next-visit-1-first-visit", "first visit, after signing in");
    await sp.clickMenu(page, size, activity.label);
    await sp.settle(page, 1200);
    const onActivity = await sp.modeState(page);
    await sp.snap(page, record, dir, "next-visit-2-activity", `clicked "${activity.label}"`);
    await page.close();
    for (let v = 2; v <= 3; v++) {
      // A later visit: a new tab, the dashboard address typed or opened from a bookmark.
      const p = await context.newPage();
      const chain = [];
      p.on("response", (r) => {
        if (r.request().isNavigationRequest()) chain.push(`${r.status()} ${new URL(r.url()).pathname}`);
      });
      await p.goto(base, { waitUntil: "domcontentloaded" });
      await sp.waitForMenu(p);
      await sp.settle(p, 1200);
      const m = await sp.modeState(p);
      const heads = await sp.headings(p);
      if (size === "phone") {
        await p.getByRole("button", { name: "Open navigation" }).first().click();
        await p.waitForTimeout(400);
      }
      const shot = path.join(dir, `next-visit-${v + 1}-visit-${v}-${size}.png`);
      await p.screenshot({ path: shot });
      visits.push({ visit: v, chain, landedOn: m.path, heading: heads.h1[0] ?? heads.firstHeading, ...brief(m), menuLabels: m.menuLabels, screenshot: shot });
      await p.close();
    }
    out.nextVisit[size] = { firstVisit: brief(start), afterOpeningActivity: brief(onActivity), laterVisits: visits };
    await prof.close();
  }

  // ---- chosen: the same, after the person chose Simple with the control ---
  {
    const prof = await fresh("desktop", instance, base);
    const { page } = prof;
    const toggle = page.locator("button.nav-mode-toggle");
    await toggle.click();
    await page.waitForTimeout(300);
    const afterFirstClick = await sp.modeState(page);
    await toggle.click();
    await page.waitForTimeout(300);
    const afterSecondClick = await sp.modeState(page);
    const activity = menu.find((m) => m.path === "/activity");
    await sp.clickMenu(page, "desktop", activity.label);
    await sp.settle(page, 1200);
    await reload(page);
    const after = await sp.modeState(page);
    out.chosen = {
      afterFirstClick: brief(afterFirstClick),
      afterSecondClick: brief(afterSecondClick),
      afterActivityAndReload: brief(after),
      keptSimple: after.toggleText === "Simple",
    };
    await prof.close();
  }

  sp.writeResult(path.join(dir, "stickiness.json"), out);
  for (const size of ["desktop", "phone"]) {
    const t = out.tour[size];
    console.log(`${size} tour: started "${t.start.control}" (${t.start.menuItems} items, stored choice ${t.start.storedChoice}, cookie ${t.start.cookie}); lost Simple after: ${t.flippedAfter ?? "never"}; ended "${t.endedIn}"`);
    console.log(`${size} alone: pages that lose Simple by being opened and reloaded: ${out.alone[size].filter((x) => x.lostSimple).map((x) => `${x.page} [wrote ${x.keysWrittenByOpening.join(",")}]`).join("; ") || "none"}`);
    const nv = out.nextVisit[size];
    console.log(`${size} next visits after opening Activity once: ${nv.laterVisits.map((v) => `visit ${v.visit} → ${v.landedOn}, control "${v.control}", ${v.menuItems} items`).join("; ")}`);
  }
  for (const c of out.oneClick) console.log(`one click (${c.size}): ${c.click} → ${c.note ?? `wrote ${c.keysWrittenByTheClick.join(",") || "nothing"}; after reload "${c.afterReload.control}"`}`);
  console.log(`after choosing Simple with the control: stored ${out.chosen.afterSecondClick.storedChoice}; Activity + reload keeps Simple: ${out.chosen.keptSimple}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
