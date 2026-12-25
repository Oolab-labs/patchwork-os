#!/usr/bin/env node
// Finding check: a browser in Simple is put on one page after signing in and
// on another when it comes back, and a reload on Overview moves it.
//
//   node sp-landing-differs-between-visits.cjs <instance> <dashboard-url>
//
// Fresh desktop profile. Opens the dashboard address and signs in (visit 1),
// opens the address again in a new tab (visit 2), then clicks "Overview" in
// the menu and reloads.
// Exit 1 while visit 1 and visit 2 land on different pages, or the reload
// leaves Overview. Exit 0 when both visits land on the same page and a reload
// stays where it was.
const c = require("./sp-check.cjs");

c.run("sp-landing-differs-between-visits.cjs", async ({ instance, base }) => {
  const prof = await c.fresh("desktop", instance, base);
  const { page, context } = prof;
  const heading = (p) => p.evaluate(() => (document.querySelector("main#main-content h1, main#main-content h2, main#main-content h3")?.innerText ?? "(no heading)").replace(/\s+/g, " ").trim());
  const m = await c.mode(page);
  const first = { path: new URL(page.url()).pathname, heading: await heading(page) };
  await page.close();

  const p2 = await context.newPage();
  await p2.goto(base, { waitUntil: "domcontentloaded" });
  await c.menuSettled(p2);
  await c.lib.settle(p2, 1200);
  const second = { path: new URL(p2.url()).pathname, heading: await heading(p2) };
  const onward = await p2.evaluate(() => [...document.querySelectorAll("main#main-content a[href]")].filter((a) => a.checkVisibility() && !a.getAttribute("href").startsWith("#")).length);

  const menu = await c.menu(p2, base);
  await c.go(p2, "desktop", menu.find((x) => x.path === "/").label);
  const overview = new URL(p2.url()).pathname;
  await p2.reload({ waitUntil: "domcontentloaded" });
  await c.menuSettled(p2);
  await c.lib.settle(p2, 1000);
  const reloaded = new URL(p2.url()).pathname;
  await prof.close();

  const saw = [
    `control reads "${m.control}"; visit 1 (after sign-in) → ${first.path} ("${first.heading}"); visit 2 (address again) → ${second.path} ("${second.heading}"), links onward in that page: ${onward}`,
    `clicked "Overview" → ${overview}; reloaded → ${reloaded}`,
  ];
  if (m.control !== "Simple") return { saw, couldNotRun: "the fresh profile did not start in Simple" };
  return { saw, present: first.path !== second.path || reloaded !== overview };
});
