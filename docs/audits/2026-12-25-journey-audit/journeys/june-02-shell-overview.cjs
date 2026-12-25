#!/usr/bin/env node
// June items on the Overview and the shell around every page:
// J-01 ("Top recipes" shows raw keys), J-02 (heartbeat strip at the bottom),
// J-06 and J-09 (no breadcrumb in the top bar on deep pages), J-08 (the
// command palette lists everything before anything is typed).
// J-07 (the offline banner) needs the bridge stopped: june-09-offline.cjs.
//
//   node june-02-shell-overview.cjs <instance> <dashboard-url>
//
// Read-only: it clicks links and opens the palette, nothing else.
const J = require("./june-lib.cjs");
const { lib } = J;

async function paletteRows(page) {
  await page.locator("button.topbar-search").click();
  await page.waitForSelector("#cmdk-listbox [role='option']", { timeout: 8000 });
  await page.waitForTimeout(500);
  const rows = await page.evaluate(() => {
    const box = document.querySelector("#cmdk-listbox");
    const opts = [...box.querySelectorAll("[role='option']")];
    const groups = {};
    let current = "(none)";
    for (const el of box.querySelectorAll("*")) {
      if (el.matches("[role='option']")) {
        groups[current] = (groups[current] || 0) + 1;
      } else if (el.children.length === 0 && el.closest("[role='option']") === null) {
        const t = (el.textContent || "").trim();
        if (t && t.length < 30) current = t;
      }
    }
    const r = box.getBoundingClientRect();
    return {
      total: opts.length,
      groups,
      first: opts.slice(0, 6).map((o) => o.innerText.replace(/\s+/g, " ").trim()),
      listHeight: Math.round(r.height),
      scrollHeight: box.scrollHeight,
      visibleRows: opts.filter((o) => {
        const b = o.getBoundingClientRect();
        return b.top >= r.top - 1 && b.bottom <= r.bottom + 1;
      }).length,
    };
  });
  return rows;
}

(async () => {
  const { instance, base } = J.args("june-02-shell-overview.cjs");
  const c = J.collector(instance, "june-02-shell-overview");

  // ---- Operator, Advanced menu, desktop.
  const p = await J.open(c, instance, base, "desktop", "advanced");
  const { page, record } = p;
  await lib.snap(page, record, c.dir, "01-overview", "signed in; the landing page");
  await page.screenshot({ path: `${c.dir}/01-overview-fullpage-desktop.png`, fullPage: true });
  const ov = await page.evaluate(() => {
    const main = document.querySelector("main#main-content") || document.querySelector("main");
    const first = [...main.children].filter((e) => e.getBoundingClientRect().height > 0).slice(0, 3);
    const sl = document.querySelector(".td-statusline");
    return {
      h1: [...document.querySelectorAll("h1")].map((h) => h.innerText),
      leaderboardLinks: document.querySelectorAll(".lbrd-recipe-link").length,
      topRecipesWords: /Top recipes/i.test(document.body.innerText),
      liveWire: document.querySelectorAll(".live-wire").length,
      statusline: sl && { role: sl.getAttribute("role"), label: sl.getAttribute("aria-label"), top: Math.round(sl.getBoundingClientRect().top), text: sl.innerText.replace(/\s+/g, " ") },
      firstBlocks: first.map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(" ")[0]} @${Math.round(e.getBoundingClientRect().top)}px: ${e.innerText.replace(/\s+/g, " ").slice(0, 70)}`),
      fleetNames: [...document.querySelectorAll(".td-fleet-name")].map((e) => e.innerText.trim()),
      nextNames: [...document.querySelectorAll(".td-next-name")].map((e) => e.innerText.trim()),
      rawKeysOnPage: (document.body.innerText.match(/\b[a-z]+(?:-[a-z]+)+\b/g) || []).filter((w, i, a) => a.indexOf(w) === i),
    };
  });
  const installed = (J.bridgeJson(instance, "/recipes")?.recipes || []).map((r) => r.name);
  const rawRecipeKeys = ov.rawKeysOnPage.filter((w) => installed.includes(w));
  c.item(
    "J-01",
    ov.leaderboardLinks === 0 && !ov.topRecipesWords ? "changed" : "still present",
    ov.leaderboardLinks === 0 && !ov.topRecipesWords
      ? `No "Top recipes" list on the landing page. The recipe names in its place are display names (${ov.fleetNames.slice(0, 3).map((n) => `"${n}"`).join(", ")} …). Raw keys still printed elsewhere on the page: ${rawRecipeKeys.length ? rawRecipeKeys.map((k) => `"${k}"`).join(", ") : "none"}.`
      : `"Top recipes" is on the page with ${ov.leaderboardLinks} rows.`,
    { fleetNames: ov.fleetNames, nextNames: ov.nextNames, rawRecipeKeys },
  );
  c.item(
    "J-02",
    ov.liveWire === 0 ? "changed" : "still present",
    ov.liveWire === 0
      ? `No heartbeat strip on the page. A status line is the first thing under the top bar, ${ov.statusline ? `${ov.statusline.top}px down: "${ov.statusline.text}"` : "(not found)"}.`
      : "The heartbeat strip is still rendered.",
    { statusline: ov.statusline, firstBlocks: ov.firstBlocks },
  );

  // ---- Deep pages: is there a trail in the top bar?
  const header = () =>
    page.evaluate(() => ({
      path: location.pathname,
      topBarBreadcrumb: document.querySelectorAll(".app-header nav[aria-label='Breadcrumb']").length,
      headerLeft: [...document.querySelectorAll(".app-header-left > *")].filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e.innerText || e.getAttribute("aria-label") || e.className).replace(/\s+/g, " ").trim()),
      inPageTrail: [...document.querySelectorAll(".rd-crumb, .breadcrumb-row, nav[aria-label='Breadcrumb']")].map((e) => e.innerText.replace(/\s+/g, " ").trim()).concat([...document.querySelectorAll("main a")].filter((a) => /^←/.test(a.innerText.trim())).map((a) => a.innerText.trim())),
      activeMenu: [...document.querySelectorAll("aside.app-sidebar a.app-nav-link.is-active")].map((a) => a.innerText.replace(/\s+/g, " ").trim()),
    }));
  const deep = [];
  await J.menu(p, "Recipes");
  await page.locator(".recipes-gallery-card a.rgc-name", { hasText: "Report Check" }).click();
  await page.waitForSelector(".rd-crumb", { timeout: 15000 });
  await lib.settle(page, 800);
  deep.push(await header());
  await lib.snap(page, record, c.dir, "02-deep-recipe-page", "Recipes, then the Report Check card");
  await page.getByRole("link", { name: "Edit YAML", exact: true }).first().click();
  await lib.settle(page, 1500);
  deep.push(await header());
  await lib.snap(page, record, c.dir, "03-deep-recipe-edit", "Edit YAML on the recipe page");
  await J.menu(p, "Runs");
  await page.locator("table tbody tr", { hasText: "report-check" }).filter({ hasText: "error" }).first().click();
  await page.getByRole("link", { name: /Open full run/ }).first().click();
  await page.waitForSelector(".rd-step-row", { timeout: 15000 });
  await lib.settle(page, 800);
  deep.push(await header());
  await lib.snap(page, record, c.dir, "04-deep-run-page", "Runs, the failed row, Open full run");
  const noTrail = deep.every((d) => d.topBarBreadcrumb === 0);
  const saw = deep.map((d) => `${d.path.replace(/^\/dashboard/, "")}: top bar shows ${d.headerLeft.map((t) => `"${t}"`).join(" + ")}; in the page ${d.inPageTrail.length ? d.inPageTrail.map((t) => `"${t}"`).join(", ") : "no trail"}`).join(" · ");
  c.item("J-06", noTrail ? "still present" : "fixed", noTrail ? `No trail in the top bar on any of three deep pages. ${saw}` : saw, { deep });
  c.item("J-09", noTrail ? "still present" : "fixed", noTrail ? "Same observation as J-06 (the June document lists the breadcrumb twice): the top bar holds only the brand on deep pages." : saw, { deep });

  // ---- Palette, Advanced.
  await J.menu(p, "Overview");
  const adv = await paletteRows(page);
  await lib.snap(page, record, c.dir, "05-palette-advanced", "clicked \"Jump to anything…\" with nothing typed");
  await page.keyboard.press("Escape");
  await p.close();

  // ---- Palette, a newcomer's Simple menu.
  const s = await J.open(c, instance, base, "desktop", "simple");
  const menuItems = await s.page.locator("aside.app-sidebar a.app-nav-link").count();
  const modeWord = await s.page.locator("button.nav-mode-toggle").innerText().catch(() => null);
  const simple = await paletteRows(s.page);
  await lib.snap(s.page, s.record, c.dir, "06-palette-simple", "fresh profile; clicked \"Jump to anything…\" with nothing typed");
  await s.close();

  c.item(
    "J-08",
    adv.total > 12 ? "still present" : "fixed",
    `Before anything is typed the palette lists ${adv.total} rows in the Advanced menu (${Object.entries(adv.groups).map(([g, n]) => `${g} ${n}`).join(", ")}) and ${simple.total} in a newcomer's ${modeWord} menu of ${menuItems} items (${Object.entries(simple.groups).map(([g, n]) => `${g} ${n}`).join(", ")}); ${adv.visibleRows} fit in the list without scrolling.`,
    { advanced: adv, simple, simpleMenuItems: menuItems, simpleModeWord: modeWord },
  );

  c.save({ overview: ov });
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
