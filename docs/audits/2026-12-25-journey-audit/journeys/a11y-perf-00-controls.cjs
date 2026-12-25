#!/usr/bin/env node
// What do the top bar's own two controls store?
//
//   node a11y-perf-00-controls.cjs <instance> <dashboard-url>
//
// The measurements that follow start their profiles with a chosen theme and a
// chosen menu already stored, so that 88 combinations can be scanned without
// 88 clicks. That is only fair if what they store is exactly what a person's
// click on the visible control stores. This script clicks both controls in a
// fresh profile and records what changed in the page and in the browser's
// storage.
const path = require("node:path");
const ap = require("./a11y-perf-lib.cjs");

(async () => {
  const { instance, base } = ap.args();
  const dir = ap.evidenceDir(instance, "00-controls");
  const { page, record, close } = await ap.openProfile("desktop");
  const read = () =>
    page.evaluate(() => ({
      theme: document.documentElement.getAttribute("data-theme"),
      themeControl: document.querySelector("button.theme-toggle")?.getAttribute("aria-label") ?? null,
      menuControl: document.querySelector("button.nav-mode-toggle")?.textContent.trim() ?? null,
      menuControlName: document.querySelector("button.nav-mode-toggle")?.getAttribute("aria-label") ?? null,
      menuItems: document.querySelectorAll("aside.app-sidebar a.app-nav-link").length,
      stored: Object.fromEntries(Object.entries(localStorage)),
      navCookie: document.cookie.split("; ").find((c) => c.startsWith("patchwork.navMode=")) ?? null,
    }));
  const out = { instance, base, at: new Date().toISOString(), steps: [] };
  await ap.lib.signIn(page, base, instance);
  await ap.lib.settle(page, 1500);
  out.steps.push({ did: "signed in with a fresh profile", ...(await read()) });
  await ap.lib.snap(page, record, dir, "01-fresh", "signed in");

  await page.locator("button.theme-toggle").click();
  await page.waitForTimeout(500);
  out.steps.push({ did: "clicked the theme control", ...(await read()) });
  await ap.lib.snap(page, record, dir, "02-theme-clicked", "clicked the theme control");

  await page.locator("button.nav-mode-toggle").click();
  await page.waitForTimeout(500);
  out.steps.push({ did: "clicked the menu control once", ...(await read()) });
  await page.locator("button.nav-mode-toggle").click();
  await page.waitForTimeout(500);
  out.steps.push({ did: "clicked the menu control again", ...(await read()) });
  await ap.lib.snap(page, record, dir, "03-menu-clicked-twice", "clicked the menu control twice");

  await page.locator("button.theme-toggle").click();
  await page.waitForTimeout(500);
  out.steps.push({ did: "clicked the theme control again", ...(await read()) });
  await close();

  // The same two stored values, set before the page loads, in a second profile.
  const preset = await ap.openProfile("desktop", { menu: "advanced", theme: "paper" });
  await ap.lib.signIn(preset.page, base, instance);
  await ap.lib.settle(preset.page, 1500);
  out.preset = await preset.page.evaluate(() => ({
    theme: document.documentElement.getAttribute("data-theme"),
    menuControl: document.querySelector("button.nav-mode-toggle")?.textContent.trim() ?? null,
    menuItems: document.querySelectorAll("aside.app-sidebar a.app-nav-link").length,
    stored: Object.fromEntries(Object.entries(localStorage)),
  }));
  await preset.close();

  ap.lib.writeResult(path.join(dir, "controls.json"), out);
  for (const s of out.steps) {
    console.log(`${s.did}: theme=${s.theme}, menu control "${s.menuControl}", ${s.menuItems} menu items, stored ${JSON.stringify(s.stored)}`);
  }
  console.log(`profile started with those values stored: theme=${out.preset.theme}, menu control "${out.preset.menuControl}", ${out.preset.menuItems} menu items`);
})();
