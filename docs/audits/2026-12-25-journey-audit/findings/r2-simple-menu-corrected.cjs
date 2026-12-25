#!/usr/bin/env node
// V07 — corrected checks, written by the second reviewer.
//
//
//   AUDIT_ROOT=<audit scratch dir> node corrected-check.cjs <instance> <dashboard-url> [links|names|all]
//
// Two of the four V07 checks assert something beside the harm they report.
//
// links — replaces sp-simple-pages-link-outside-menu.cjs.
//   The original exits 1 while a page of the Simple menu carries ANY link to a
//   dashboard page the menu does not list. Those links include "View run",
//   "#9" and "1 halt →", which are how a person in Simple sees what a run
//   produced or why it failed, so the only way to turn the original green is to
//   remove routes that journeys 2 and 4 use. What the person loses on arrival
//   is their place: no menu item is lit. This check asserts that.
//   Fresh desktop profile in Simple. Collects, as the original does, the
//   visible links in each menu page's body that lead outside the menu, follows
//   one link to each distinct destination, and reads which menu item is lit and
//   what the page itself offers instead (a tab strip with the current tab
//   marked, or a "← Somewhere" link at its top). The second is reported only.
//   Exit 1 while any such arrival lights no menu item. Exit 0 when every
//   arrival lights one (or no such link is left).
//
// names — replaces sp-menu-names-not-used-elsewhere.cjs.
//   The original also counts the current tab of a page's own tab strip
//   ("Approvals" is the tab "Pending"; "Activity" is the tab "Live"). The claim
//   does not raise the first, the proposed change renames neither, so the
//   original would stay red after the proposed change. It also requires the
//   heading to START with the menu label, which reports "Recipes — your
//   automations" as not using the word "Automations".
//   Fresh desktop profile in Simple. For every menu item: click it and read
//   the page's first top-level heading; then type the label into
//   "Jump to anything…" and read the first result.
//   Exit 1 while a menu label is not found by "Jump to anything…" (or finds
//   another page), or the page it opens does not use the label in its first
//   heading at all. Headings that use the label but start with another word
//   are reported, not counted. A page with no heading is reported, not counted.
const path = require("node:path");
const HARNESS = process.env.HARNESS || __dirname + "/../harness";
const c = require(path.join(HARNESS, "..", "findings", "sp-check.cjs"));

const which = process.argv[4] || "all";

async function links({ instance, base }) {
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
  const destinations = new Map();
  let total = 0;
  for (const item of simple) {
    await c.go(page, "desktop", item.label);
    await c.lib.settle(page, 800);
    const found = await page.evaluate(() =>
      [...document.querySelectorAll("main#main-content a[href]")]
        .filter((a) => a.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && a.getBoundingClientRect().width > 1 && !a.getAttribute("href").startsWith("#"))
        .map((a) => ({ text: (a.innerText || a.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim(), href: a.getAttribute("href"), resolved: a.href })),
    );
    for (const l of found) {
      const to = classify(l.resolved);
      if (!to) continue;
      total++;
      if (!destinations.has(to)) destinations.set(to, { from: item.label, href: l.href, text: l.text });
    }
  }
  const arrivals = [];
  for (const [to, d] of destinations) {
    await c.go(page, "desktop", d.from);
    await c.lib.settle(page, 600);
    const link = page.locator(`main#main-content a[href="${d.href.replace(/"/g, '\\"')}"]`).filter({ visible: true }).first();
    if (!(await link.count())) {
      arrivals.push({ to, from: d.from, gone: true });
      continue;
    }
    await link.click();
    await c.lib.settle(page, 1000);
    const lit = (await c.menu(page, base)).filter((x) => x.highlighted).map((x) => x.label);
    // What the page itself offers in place of a lit menu item: a tab strip with
    // the current tab marked, or a "← Somewhere" link at the top of the page.
    const marks = await page.evaluate(() => {
      const tab = [...document.querySelectorAll("main#main-content nav.cluster-tabs a")]
        .filter((a) => a.checkVisibility())
        .find((a) => a.getAttribute("aria-current") === "page" || /\bis-active\b/.test(a.className));
      if (tab) return `its tab strip marks "${tab.innerText.replace(/\s+/g, " ").trim()}"`;
      const back = [...document.querySelectorAll("main#main-content a[href]")]
        .filter((a) => a.checkVisibility() && a.getBoundingClientRect().top < 300)
        .find((a) => /^\s*←/.test(a.innerText));
      return back ? `it shows "${back.innerText.replace(/\s+/g, " ").trim()}" at the top` : null;
    });
    arrivals.push({ to, from: d.from, lit, marks });
  }
  await prof.close();
  const followed = arrivals.filter((a) => !a.gone);
  const unlit = followed.filter((a) => a.lit.length === 0);
  const saw = [
    `links: control reads "${m.control}"; ${total} visible links on the menu's pages lead to ${destinations.size} pages outside the Simple menu; followed one to each: a menu item is lit on ${followed.length - unlit.length}, none on ${unlit.length}`,
    `links: no menu item lit on: ${unlit.map((a) => `${a.to} (${a.marks || "nothing on the page marks the place"})`).join("; ") || "none"}`,
  ];
  if (m.control !== "Simple") return { saw, couldNotRun: "the fresh profile did not start in Simple" };
  return { saw, present: unlit.length > 0 };
}

async function names({ instance, base }) {
  const prof = await c.fresh("desktop", instance, base);
  const { page } = prof;
  const m = await c.mode(page);
  const simple = await c.menu(page, base);
  const notUsed = [];
  const usedNotFirst = [];
  const noHeading = [];
  for (const item of simple) {
    await c.go(page, "desktop", item.label);
    await c.lib.settle(page, 600);
    const heading = await page.evaluate(() => {
      const seen = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
      const h = [...document.querySelector("main#main-content").querySelectorAll("h1, h2")].filter(seen)[0];
      return h ? (h.innerText || "").replace(/\s+/g, " ").trim() : null;
    });
    if (!heading) noHeading.push(`"${item.label}"`);
    else if (!heading.toLowerCase().includes(item.label.toLowerCase())) notUsed.push(`"${item.label}" opens "${heading}"`);
    else if (!heading.toLowerCase().startsWith(item.label.toLowerCase())) usedNotFirst.push(`"${item.label}" opens "${heading}"`);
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
    const same = first.label && (first.hint === item.path || (item.path === "/" && first.hint === "Home"));
    if (!same) notFound.push(`"${item.label}" → ${first.empty ? `"${first.empty}"` : `"${first.label}" (${first.hint})`}`);
  }
  await prof.close();
  const saw = [
    `names: control reads "${m.control}"; typed into "Jump to anything…": ${notFound.join("; ") || "every menu label found its page"}`,
    `names: first heading does not use the menu label: ${notUsed.join("; ") || "none"}; uses it but starts with another word (not counted): ${usedNotFirst.join("; ") || "none"}; no heading (not counted): ${noHeading.join(", ") || "none"}`,
  ];
  if (m.control !== "Simple") return { saw, couldNotRun: "the fresh profile did not start in Simple" };
  return { saw, present: notFound.length + notUsed.length > 0 };
}

c.run("corrected-check.cjs", async (a) => {
  if (!["links", "names", "all"].includes(which)) return { saw: [`unknown part "${which}"`], couldNotRun: "third argument must be links, names or all" };
  const parts = [];
  if (which !== "names") parts.push(await links(a));
  if (which !== "links") parts.push(await names(a));
  const saw = parts.flatMap((p) => p.saw);
  const blocked = parts.find((p) => p.couldNotRun);
  if (blocked) return { saw, couldNotRun: blocked.couldNotRun };
  return { saw, present: parts.some((p) => p.present) };
});
