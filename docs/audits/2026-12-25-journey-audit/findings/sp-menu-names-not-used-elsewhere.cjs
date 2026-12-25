#!/usr/bin/env node
// Finding check: the Simple menu's names for its pages are not the names the
// pages and the "Jump to anything…" control use.
//
//   node sp-menu-names-not-used-elsewhere.cjs <instance> <dashboard-url>
//
// Fresh desktop profile in Simple. For every menu item: click it, read the
// page's first top-level heading and the tab marked current in the page's own
// tab strip; then type the menu label into "Jump to anything…" and read the
// first result.
// Exit 1 while any page's heading or current tab starts with another name
// than its menu label, or the menu label finds nothing (or another page) in
// "Jump to anything…". Exit 0 when every label is used by its page and found
// by the control. A page with no heading at all is reported but not counted.
const c = require("./sp-check.cjs");

c.run("sp-menu-names-not-used-elsewhere.cjs", async ({ instance, base }) => {
  const prof = await c.fresh("desktop", instance, base);
  const { page } = prof;
  const m = await c.mode(page);
  const simple = await c.menu(page, base);
  const starts = (text, label) => text.toLowerCase().startsWith(label.toLowerCase());
  const headingClash = [];
  const tabClash = [];
  const noHeading = [];
  for (const item of simple) {
    await c.go(page, "desktop", item.label);
    await c.lib.settle(page, 600);
    const face = await page.evaluate(() => {
      const seen = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
      const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
      const main = document.querySelector("main#main-content");
      const h = [...main.querySelectorAll("h1, h2")].filter(seen)[0];
      const tab = [...main.querySelectorAll("nav.cluster-tabs a")].filter(seen).find((a) => a.getAttribute("aria-current") === "page" || /\bactive\b/.test(a.className));
      return { heading: h ? clean(h.innerText) : null, currentTab: tab ? clean(tab.innerText).replace(/ \d+$/, "") : null, title: document.title };
    });
    if (!face.heading) noHeading.push(`"${item.label}" (tab title "${face.title}")`);
    else if (!starts(face.heading, item.label)) headingClash.push(`"${item.label}" opens "${face.heading}"`);
    if (face.currentTab && !starts(face.currentTab, item.label) && !starts(item.label, face.currentTab)) tabClash.push(`"${item.label}" is the tab "${face.currentTab}" on its own page`);
  }
  const notFound = [];
  await page.getByRole("button", { name: "Open command palette" }).first().click();
  await page.waitForSelector(".cmdk-panel", { timeout: 5000 });
  const input = page.locator(".cmdk-panel input").first();
  for (const item of simple) {
    await input.fill(item.label);
    await page.waitForTimeout(600);
    const first = await page.evaluate(() => {
      const row = document.querySelector(".cmdk-panel li.cmdk-row");
      if (!row) return { empty: (document.querySelector(".cmdk-panel li.cmdk-empty")?.textContent ?? "").trim() };
      return { label: row.querySelector(".cmdk-row-label")?.textContent.trim(), hint: row.querySelector(".cmdk-row-hint")?.textContent.trim() ?? "" };
    });
    const sameDestination = first.label && (first.hint === item.path || (item.path === "/" && first.hint === "Home"));
    if (!sameDestination) notFound.push(`"${item.label}" → ${first.empty ? `"${first.empty}"` : `"${first.label}" (${first.hint})`}`);
  }
  await prof.close();
  const saw = [
    `control reads "${m.control}"; heading under another name: ${headingClash.join("; ") || "none"}; current tab under another name: ${tabClash.join("; ") || "none"}`,
    `typed into "Jump to anything…": ${notFound.join("; ") || "every label found its page"}; pages with no heading: ${noHeading.join(", ") || "none"}`,
  ];
  if (m.control !== "Simple") return { saw, couldNotRun: "the fresh profile did not start in Simple" };
  return { saw, present: headingClash.length + tabClash.length + notFound.length > 0 };
});
