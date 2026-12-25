#!/usr/bin/env node
// Journey: simple-premise-landing
//
// Question: where does a newcomer in Simple mode land on the first visit, on
// the second, and after signing in again; does someone who lands on Butler
// ever see the "Get started" list; and what does Butler offer as a way onward?
//
//   node simple-premise-landing.cjs <instance> <dashboard-url>
//
// Fresh profile at each size, mode left to the dashboard. The person's moves:
// open the dashboard address, sign in, open the address again in a new tab,
// click menu items, reload. Two things are set up rather than clicked, and are
// labelled so in the record: the session cookie alone is removed to stand for
// a session that ran out (there is no sign-out control on screen), and in the
// last part the browser answers the checklist's inbox question with an empty
// list so that the "Get started" list has something left to show on an
// install where everything is already done. The install itself is not changed.
// Writes landing.json and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/landing/.
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

function watch(page) {
  const chain = [];
  page.on("response", (r) => {
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) {
      const u = new URL(r.url());
      chain.push(`${r.status()} ${u.pathname}${u.search}`);
    }
  });
  return chain;
}

async function where(page) {
  const mode = await sp.modeState(page);
  const heads = await sp.headings(page);
  const list = await page.evaluate(() => {
    const el = document.querySelector("section.first-run-checklist");
    const visible = !!el && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    return {
      getStartedListOnScreen: visible,
      getStartedHeading: visible ? (el.querySelector("h2")?.innerText ?? "").replace(/\s+/g, " ").trim() : null,
      pageSaysGetStarted: /get started/i.test(document.querySelector("main#main-content")?.innerText ?? ""),
    };
  });
  return {
    landedOn: mode.path,
    tabTitle: heads.tabTitle,
    heading: heads.h1[0] ?? heads.firstHeading ?? "(no heading)",
    control: mode.toggleText,
    controlVisible: mode.toggleVisible,
    menuItems: mode.menuLinks,
    highlighted: mode.highlighted,
    cookie: mode.cookieMode,
    storedChoice: mode.storedMode,
    ...list,
  };
}

async function butlerOffers(page) {
  return page.evaluate(() => {
    const visible = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
    const main = document.querySelector("main.butler") ?? document.querySelector("main#main-content");
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    return {
      links: [...main.querySelectorAll("a[href]")].filter(visible).map((a) => `${clean(a.innerText)} → ${a.getAttribute("href")}`),
      buttons: [...main.querySelectorAll("button")].filter(visible).map((b) => clean(b.innerText) || b.getAttribute("aria-label")),
      inputs: [...main.querySelectorAll("input, textarea, select")].filter(visible).length,
      headings: [...main.querySelectorAll("h1, h2, h3")].filter(visible).map((h) => clean(h.innerText)),
      text: clean(main.innerText).slice(0, 1200),
    };
  });
}

async function walk(size, instance, base, dir) {
  const res = { size };
  const prof = await sp.openProfile(size, { trace: path.join(dir, `trace-${size}.zip`) });
  const { page, record, context } = prof;

  // Visit 1: the address, then the sign-in form.
  const chain1 = watch(page);
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await sp.settle(page, 800);
  res.beforeSignIn = { chain: [...chain1], at: new URL(page.url()).pathname + new URL(page.url()).search, text: (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").trim().slice(0, 300) };
  await sp.snap(page, record, dir, "01-sign-in-page", "opened the dashboard address in a new browser");
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  res.firstVisit = { chain: [...chain1], ...(await where(page)) };
  await sp.snap(page, record, dir, "02-first-visit", "signed in for the first time");
  await page.close();

  // Visit 2: the same browser, the address again in a new tab.
  const p2 = await context.newPage();
  const chain2 = watch(p2);
  await p2.goto(base, { waitUntil: "domcontentloaded" });
  await sp.waitForMenu(p2);
  await sp.settle(p2);
  res.secondVisit = { chain: [...chain2], ...(await where(p2)) };
  await p2.screenshot({ path: path.join(dir, `03-second-visit-${size}.png`) });
  await p2.screenshot({ path: path.join(dir, `03-second-visit-${size}-full.png`), fullPage: true });
  res.secondVisit.screenshot = path.join(dir, `03-second-visit-${size}.png`);
  if (res.secondVisit.landedOn.includes("butler")) res.butlerOffers = await butlerOffers(p2);

  // From there: one click on "Overview" in the menu.
  const menu = await sp.readMenu(p2, base);
  const overview = menu.find((m) => m.path === "/");
  chain2.length = 0;
  await sp.clickMenu(p2, size, overview.label);
  await sp.settle(p2);
  res.afterClickingOverview = { clicks: 1, clicked: `"${overview.label}" in the ${size === "phone" ? "drawer behind the top-left button (2 taps)" : "side menu"}`, chain: [...chain2], ...(await where(p2)) };
  await p2.screenshot({ path: path.join(dir, `04-overview-by-menu-${size}.png`) });

  // Reload there.
  chain2.length = 0;
  await p2.reload({ waitUntil: "domcontentloaded" });
  await sp.waitForMenu(p2);
  await sp.settle(p2);
  res.afterReloadingOverview = { chain: [...chain2], ...(await where(p2)) };
  await p2.screenshot({ path: path.join(dir, `05-reload-on-overview-${size}.png`) });

  // The brand mark, top left.
  chain2.length = 0;
  await p2.locator("a.topbar-brand").first().click();
  await sp.settle(p2, 1000);
  res.afterClickingBrand = { chain: [...chain2], ...(await where(p2)) };
  await p2.close();

  // Signing in again. SET UP, not clicked: the session cookie alone is removed.
  const cookies = await context.cookies();
  const session = cookies.filter((c) => c.name !== "patchwork.navMode");
  res.cookieNames = cookies.map((c) => c.name);
  for (const c of session) await context.clearCookies({ name: c.name });
  const p3 = await context.newPage();
  const chain3 = watch(p3);
  await p3.goto(base, { waitUntil: "domcontentloaded" });
  await sp.settle(p3, 600);
  const askedToSignIn = p3.url().includes("/login");
  if (askedToSignIn) {
    await p3.getByLabel("Dashboard password").fill(sp.dashboardPassword(instance));
    await Promise.all([
      p3.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 }),
      p3.getByRole("button", { name: "Sign in" }).click(),
    ]);
  }
  await sp.waitForMenu(p3);
  await sp.settle(p3);
  res.signingInAgain = { setUp: "session cookie removed, mode cookie kept", askedToSignIn, chain: [...chain3], ...(await where(p3)) };
  await p3.screenshot({ path: path.join(dir, `06-signed-in-again-${size}.png`) });
  await p3.close();

  // And the visit after that, with the session still good.
  const p4 = await context.newPage();
  const chain4 = watch(p4);
  await p4.goto(base, { waitUntil: "domcontentloaded" });
  await sp.waitForMenu(p4);
  await sp.settle(p4);
  res.visitAfterThat = { chain: [...chain4], ...(await where(p4)) };
  await p4.close();
  res.record = { consoleErrors: record.consoleErrors.slice(0, 10), failed: record.failed.slice(0, 10) };
  await prof.close();

  // The "Get started" list. SET UP: the browser answers the checklist's inbox
  // question with an empty list, so one of its four steps is left to do.
  const prof2 = await sp.openProfile(size);
  const q = prof2.page;
  await prof2.context.route("**/api/bridge/inbox", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }),
  );
  await sp.signIn(q, base, instance);
  await sp.waitForMenu(q);
  await sp.settle(q, 2500);
  const first = await where(q);
  await q.screenshot({ path: path.join(dir, `07-get-started-first-visit-${size}.png`) });
  const listText = await q.evaluate(() => (document.querySelector("section.first-run-checklist")?.innerText ?? "").replace(/\s+/g, " ").trim());
  await q.close();
  const q2 = await prof2.context.newPage();
  await q2.goto(base, { waitUntil: "domcontentloaded" });
  await sp.waitForMenu(q2);
  await sp.settle(q2, 2500);
  const second = await where(q2);
  await q2.screenshot({ path: path.join(dir, `08-get-started-second-visit-${size}.png`) });
  const butlerMentions = await q2.evaluate(() => {
    const t = document.querySelector("main#main-content")?.innerText ?? "";
    return { getStarted: /get started/i.test(t), overview: /overview/i.test(t), linksOut: document.querySelectorAll("main.butler a[href]").length };
  });
  // How many clicks from here to the list?
  const menu2 = await sp.readMenu(q2, base);
  await sp.clickMenu(q2, size, menu2.find((m) => m.path === "/").label);
  await sp.settle(q2, 2500);
  const third = await where(q2);
  await q2.screenshot({ path: path.join(dir, `09-get-started-after-one-click-${size}.png`) });
  res.getStartedList = {
    setUp: "the browser answered /api/bridge/inbox with an empty list; the install was not changed",
    firstVisit: { landedOn: first.landedOn, listOnScreen: first.getStartedListOnScreen, heading: first.getStartedHeading, text: listText.slice(0, 500) },
    secondVisit: { landedOn: second.landedOn, listOnScreen: second.getStartedListOnScreen, pageMentions: butlerMentions },
    afterOneClickOnOverview: { landedOn: third.landedOn, listOnScreen: third.getStartedListOnScreen, heading: third.getStartedHeading, clicks: size === "phone" ? "2 taps through the drawer, or 1 tap on the bottom bar's Overview" : "1 click in the side menu" },
  };
  await prof2.close();
  return res;
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("landing");
  const out = { journey: "simple-premise-landing", instance, base, at: new Date().toISOString(), sizes: {} };
  for (const size of ["desktop", "phone"]) out.sizes[size] = await walk(size, instance, base, dir);
  sp.writeResult(path.join(dir, "landing.json"), out);
  for (const size of ["desktop", "phone"]) {
    const s = out.sizes[size];
    console.log(`${size}:`);
    console.log(`  first visit   → ${s.firstVisit.landedOn} "${s.firstVisit.heading}" [${s.firstVisit.chain.join(" > ")}]`);
    console.log(`  second visit  → ${s.secondVisit.landedOn} "${s.secondVisit.heading}" [${s.secondVisit.chain.join(" > ")}]`);
    console.log(`  Butler offers → ${s.butlerOffers ? `${s.butlerOffers.links.length} links, buttons: ${s.butlerOffers.buttons.join(" | ")}` : "(did not land on Butler)"}`);
    console.log(`  click Overview→ ${s.afterClickingOverview.landedOn}; reload there → ${s.afterReloadingOverview.landedOn} [${s.afterReloadingOverview.chain.join(" > ")}]`);
    console.log(`  sign in again → ${s.signingInAgain.landedOn} [${s.signingInAgain.chain.join(" > ")}]; visit after that → ${s.visitAfterThat.landedOn}`);
    const g = s.getStartedList;
    console.log(`  Get started   → first visit (${g.firstVisit.landedOn}) list on screen: ${g.firstVisit.listOnScreen} "${g.firstVisit.heading}"; second visit (${g.secondVisit.landedOn}) list on screen: ${g.secondVisit.listOnScreen}, page mentions it: ${g.secondVisit.pageMentions.getStarted}; after one click on Overview: ${g.afterOneClickOnOverview.listOnScreen}`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
