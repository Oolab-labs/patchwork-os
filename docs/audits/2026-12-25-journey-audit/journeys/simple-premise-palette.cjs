#!/usr/bin/env node
// Journey: simple-premise-palette
//
// Question: what does the "Jump to anything…" control offer a person in Simple
// mode, and does it answer to the Simple menu's own words?
//
//   node simple-premise-palette.cjs <instance> <dashboard-url>
//
// Fresh desktop profile, mode left to the dashboard. Opens the palette by
// clicking the top-bar control, reads every row, then types the Simple menu's
// labels one at a time. Finally picks one row that is not in the Simple menu
// to see where it lands. At phone size it only checks whether the control can
// be seen. Writes palette.json and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/palette/.
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

async function rows(page) {
  return page.evaluate(() => {
    const panel = document.querySelector(".cmdk-panel");
    if (!panel) return null;
    const out = [];
    let group = "";
    for (const el of panel.querySelectorAll(".cmdk-group, li.cmdk-row, li.cmdk-empty")) {
      if (el.classList.contains("cmdk-group")) {
        group = el.textContent.trim();
        continue;
      }
      if (el.classList.contains("cmdk-empty")) {
        out.push({ group: "(empty)", label: el.textContent.trim(), hint: null });
        continue;
      }
      out.push({
        group,
        label: el.querySelector(".cmdk-row-label")?.textContent.trim() ?? el.textContent.trim(),
        hint: el.querySelector(".cmdk-row-hint")?.textContent.trim() ?? null,
      });
    }
    return out;
  });
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("palette");
  const out = { journey: "simple-premise-palette", instance, base, at: new Date().toISOString() };

  const prof = await sp.openProfile("desktop", { trace: path.join(dir, "trace-desktop.zip") });
  const { page, record } = prof;
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  out.mode = await sp.modeState(page);
  const menu = await sp.readMenu(page, base);
  out.simpleMenu = menu.map((m) => ({ label: m.label, path: m.path }));

  const opener = page.getByRole("button", { name: "Open command palette" });
  out.openerText = (await opener.first().innerText()).replace(/\s+/g, " ").trim();
  await opener.first().click();
  await page.waitForSelector(".cmdk-panel", { timeout: 5000 });
  await page.waitForTimeout(1200);
  await sp.snap(page, record, dir, "01-palette-open", `clicked "${out.openerText}"`);
  const all = await rows(page);
  out.rowsWithNothingTyped = all;
  out.placeholder = await page.locator(".cmdk-panel input").first().getAttribute("placeholder");
  const nav = all.filter((r) => r.group === "Navigate");
  out.navigateRows = nav.length;
  out.groups = [...new Set(all.map((r) => r.group))];

  // Which Navigate rows lead outside the Simple menu?
  out.navigate = nav.map((r) => {
    const p = r.hint === "Home" ? "/" : r.hint;
    const item = menu.find((m) => m.path === p);
    return { label: r.label, hint: r.hint, inSimpleMenu: !!item, simpleLabel: item ? item.label : null, sameWords: item ? item.label === r.label : null };
  });
  out.navigateOutsideSimple = out.navigate.filter((r) => !r.inSimpleMenu).length;
  out.simpleLabelsMissingFromPalette = menu.filter((m) => !all.some((r) => r.label === m.label)).map((m) => m.label);

  // Type the menu's own words, and a few a person might try for the mode.
  const input = page.locator(".cmdk-panel input").first();
  out.searches = [];
  const queries = [...menu.map((m) => m.label), ...menu.map((m) => m.section).filter((s, i, a) => a.indexOf(s) === i), "simple", "advanced", "mode", "menu"];
  let n = 2;
  for (const q of [...new Set(queries)]) {
    await input.fill(q);
    await page.waitForTimeout(700);
    const got = await rows(page);
    const entry = { typed: q, results: got.slice(0, 8), count: got.filter((r) => r.group !== "(empty)").length };
    const target = menu.find((m) => m.label === q);
    if (target) {
      entry.simpleMenuGoesTo = target.path;
      const first = got[0];
      entry.firstResultGoesToSamePage = !!first && (first.hint === target.path || (target.path === "/" && first.hint === "Home"));
    }
    if (["Automations", "Browse & install", "Activity", "simple", "mode"].includes(q)) {
      entry.screenshot = await sp.snap(page, record, dir, `${String(n).padStart(2, "0")}-typed-${q.replace(/\W+/g, "-").toLowerCase()}`, `typed "${q}"`);
      n++;
    }
    out.searches.push(entry);
  }

  // Pick the first Navigate row that is not in the Simple menu.
  await input.fill("");
  await page.waitForTimeout(400);
  const outside = out.navigate.find((r) => !r.inSimpleMenu);
  if (outside) {
    await page.locator(".cmdk-panel li.cmdk-row").filter({ hasText: outside.label }).first().click();
    await sp.settle(page, 1200);
    const heads = await sp.headings(page);
    const mode = await sp.modeState(page);
    out.pickedOutsideRow = {
      picked: outside.label,
      arrivedAt: mode.path,
      tabTitle: heads.tabTitle,
      heading: heads.h1[0] ?? heads.firstHeading,
      highlightedMenuItems: mode.highlighted,
      menu: `${mode.menuLinks} items, control reads "${mode.toggleText}"`,
    };
    await sp.snap(page, record, dir, `${String(n).padStart(2, "0")}-picked-outside-row`, `picked "${outside.label}" in the palette`);
  }
  // Keyboard route.
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(500);
  out.opensWithControlK = (await page.locator(".cmdk-panel").count()) > 0;
  await page.keyboard.press("Escape");
  out.record = { consoleErrors: record.consoleErrors.slice(0, 10), failed: record.failed.slice(0, 10) };
  await prof.close();

  // Phone: can the control be seen at all?
  const ph = await sp.openProfile("phone");
  await sp.signIn(ph.page, base, instance);
  await sp.waitForMenu(ph.page);
  await sp.settle(ph.page);
  out.phone = await ph.page.evaluate(() => {
    const b = document.querySelector("button.topbar-search");
    const visible = (el) => !!el && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
    return { controlInPage: !!b, controlVisible: visible(b), topBarButtonsVisible: [...document.querySelectorAll("header.app-header button, header.app-header a")].filter(visible).map((el) => (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()) };
  });
  await sp.snap(ph.page, ph.record, dir, "09-phone-top-bar", "phone-sized screen, top bar");
  await ph.close();

  sp.writeResult(path.join(dir, "palette.json"), out);
  console.log(`palette groups: ${out.groups.join(", ")}; Navigate rows: ${out.navigateRows}, of which not in the Simple menu: ${out.navigateOutsideSimple}`);
  console.log(`Simple labels with no row of the same words: ${out.simpleLabelsMissingFromPalette.join(", ") || "none"}`);
  for (const s of out.searches.filter((x) => ["Automations", "Browse & install", "Activity", "simple", "mode"].includes(x.typed))) {
    console.log(`typed "${s.typed}": ${s.results.map((r) => `${r.label}${r.hint ? ` [${r.hint}]` : ""}`).join(" | ")}`);
  }
  console.log(`phone: control visible ${out.phone.controlVisible}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
