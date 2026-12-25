#!/usr/bin/env node
// Finding check: pages of the Simple menu carry visible links to dashboard
// pages the Simple menu left out, and on arrival no menu item is highlighted.
//
//   node sp-simple-pages-link-outside-menu.cjs <instance> <dashboard-url>
//
// Fresh desktop profile in Simple. Opens every menu page by its menu item and
// counts the visible links in the page body whose destination is neither a
// page of the menu nor a page below one. Then follows the first such link from
// the page with the most of them and reads which menu item is highlighted.
// Exit 1 while any page has such a link. Exit 0 when none has.
const c = require("./sp-check.cjs");

c.run("sp-simple-pages-link-outside-menu.cjs", async ({ instance, base }) => {
  const prof = await c.fresh("desktop", instance, base);
  const { page } = prof;
  const m = await c.mode(page);
  const simple = await c.menu(page, base);
  const basePath = new URL(base).pathname.replace(/\/$/, "");
  const origin = new URL(base).origin;
  const classify = (resolved) => {
    const u = new URL(resolved);
    if (u.origin !== origin) return null;
    let p = u.pathname;
    if (p === basePath || p === `${basePath}/`) p = "/";
    else if (basePath && p.startsWith(`${basePath}/`)) p = p.slice(basePath.length);
    if (p.length > 1) p = p.replace(/\/$/, "");
    if (p.startsWith("/api/")) return null;
    if (simple.some((s) => s.path === p)) return null;
    if (simple.some((s) => s.path !== "/" && p.startsWith(`${s.path}/`))) return null;
    return p;
  };
  const perPage = [];
  for (const item of simple) {
    await c.go(page, "desktop", item.label);
    await c.lib.settle(page, 800);
    const links = await page.evaluate(() =>
      [...document.querySelectorAll("main#main-content a[href]")]
        .filter((a) => a.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && a.getBoundingClientRect().width > 1 && !a.getAttribute("href").startsWith("#"))
        .map((a) => ({ text: (a.innerText || a.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim(), href: a.getAttribute("href"), resolved: a.href })),
    );
    const out = links.map((l) => ({ ...l, to: classify(l.resolved) })).filter((l) => l.to);
    perPage.push({ label: item.label, out });
  }
  const total = perPage.reduce((n, p) => n + p.out.length, 0);
  const saw = [`control reads "${m.control}"; links to pages outside the Simple menu: ${perPage.map((p) => `${p.label} ${p.out.length}`).join(", ")} — total ${total}`];
  if (total > 0) {
    const worst = [...perPage].sort((a, b) => b.out.length - a.out.length)[0];
    const first = worst.out[0];
    await c.go(page, "desktop", worst.label);
    await page.locator(`main#main-content a[href="${first.href.replace(/"/g, '\\"')}"]`).filter({ visible: true }).first().click();
    await c.lib.settle(page, 1200);
    const after = await c.menu(page, base);
    const heading = await page.evaluate(() => (document.querySelector("main#main-content h1, main#main-content h2")?.innerText ?? "").replace(/\s+/g, " ").trim());
    saw.push(`on "${worst.label}", clicked "${first.text}": arrived at ${new URL(page.url()).pathname} ("${heading}"); menu items highlighted: ${after.filter((x) => x.highlighted).map((x) => x.label).join(", ") || "none"}`);
  }
  await prof.close();
  if (m.control !== "Simple") return { saw, couldNotRun: "the fresh profile did not start in Simple" };
  return { saw, present: total > 0 };
});
