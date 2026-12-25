#!/usr/bin/env node
// Finding check: at phone size the bottom bar and its "More" sheet do not
// follow the mode. A browser in Simple is offered pages the Simple menu left
// out, and the Simple menu's own pages under other words.
//
//   node sp-phone-menu-is-the-advanced-one.cjs <instance> <dashboard-url>
//
// Fresh profile at 390x844. Reads the Simple menu (the drawer behind the
// top-left button), the bottom bar, and the sheet that "More" opens.
// Exit 1 while the bottom bar or the sheet offers a page that is not in the
// Simple menu, or names a Simple page differently. Exit 0 when the phone's
// navigation offers the Simple menu's pages under the Simple menu's words.
const c = require("./sp-check.cjs");

c.run("sp-phone-menu-is-the-advanced-one.cjs", async ({ instance, base }) => {
  const prof = await c.fresh("phone", instance, base);
  const { page } = prof;
  const m = await c.mode(page);
  const simple = await c.menu(page, base);
  const basePath = new URL(base).pathname.replace(/\/$/, "");
  const strip = (href) => {
    let p = new URL(href, `${base}/`).pathname;
    if (p === basePath || p === `${basePath}/`) return "/";
    if (basePath && p.startsWith(`${basePath}/`)) p = p.slice(basePath.length);
    return p.length > 1 ? p.replace(/\/$/, "") : p;
  };
  const bar = await page.evaluate(() =>
    [...document.querySelectorAll("nav.mobile-bottom-nav a.mobile-bottom-nav-item")].map((a) => ({ label: a.innerText.trim(), href: a.getAttribute("href") })),
  );
  await page.locator("nav.mobile-bottom-nav button.mobile-bottom-nav-item").first().click();
  await page.waitForTimeout(500);
  const more = await page.evaluate(() =>
    [...document.querySelectorAll("#mobile-more-sheet a")].map((a) => ({ label: a.innerText.trim(), href: a.getAttribute("href") })),
  );
  await prof.close();
  const offered = [...bar.map((x) => ({ ...x, where: "bottom bar" })), ...more.map((x) => ({ ...x, where: "More" }))].map((x) => ({ ...x, path: strip(x.href) }));
  const extra = offered.filter((o) => !simple.some((s) => s.path === o.path));
  const renamed = offered
    .map((o) => ({ o, s: simple.find((s) => s.path === o.path) }))
    .filter(({ o, s }) => s && s.label !== o.label)
    .map(({ o, s }) => `"${s.label}" is "${o.label}" in the ${o.where}`);
  const saw = [
    `phone, control reads "${m.control}" (visible: ${m.controlVisible}); Simple menu ${simple.length} pages; bottom bar ${bar.length} + More ${more.length} = ${offered.length} pages`,
    `not in the Simple menu: ${extra.length} (${extra.map((e) => e.label).join(", ") || "none"}); under other words: ${renamed.length} (${renamed.join("; ") || "none"})`,
  ];
  if (m.control !== "Simple") return { saw, couldNotRun: "the fresh profile did not start in Simple" };
  if (!bar.length || !more.length) return { saw, couldNotRun: "bottom bar or More sheet not found" };
  return { saw, present: extra.length > 0 || renamed.length > 0 };
});
