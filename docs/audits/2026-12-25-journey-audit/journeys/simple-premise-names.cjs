#!/usr/bin/env node
// Journey: simple-premise-names
//
// Question: does each thing in the Simple menu have one name? For every item:
// the menu label, the page's own heading and browser-tab title as rendered,
// the words the page itself uses, the Advanced menu's label, the phone bottom
// bar's label, the palette's label, and the command-line noun.
//
//   node simple-premise-names.cjs <instance> <dashboard-url>
//
// Fresh profiles, mode left to the dashboard. The Advanced labels are read by
// clicking the mode control once (desktop) in a profile used for nothing else.
// The command-line words come from `patchwork --help` run as the install's
// user. Writes names.json, names-table.md, cli-help.txt and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/names/.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const sp = require("./simple-premise-lib.cjs");

// Words that any of the surfaces uses for one of the nine things. Counted on
// each page so the table can say which word the page itself prefers.
const WORDS = ["automation", "recipe", "marketplace", "browse", "activity", "live", "approval", "decision", "pending", "inbox", "butler", "overview", "connection", "connector", "setting", "bridge", "halt", "run", "agent", "worker"];

async function pageWords(page) {
  return page.evaluate((words) => {
    const main = document.querySelector("main#main-content");
    const text = (main?.innerText ?? "").replace(/\s+/g, " ");
    const counts = {};
    for (const w of words) counts[w] = (text.match(new RegExp(`\\b${w}s?\\b`, "gi")) ?? []).length;
    const visible = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const hint = main?.querySelector("aside[role='note']");
    return {
      counts,
      hintCardTitle: hint && visible(hint) ? clean(hint.querySelector("[id^='hint-'][id$='-title']")?.innerText) : null,
      subLine: clean(main?.querySelector("h1 + *, .page-head-sub, .ph-sub")?.innerText).slice(0, 160) || null,
      tabs: [...(main?.querySelectorAll("nav.cluster-tabs a") ?? [])].filter(visible).map((a) => ({ text: clean(a.innerText), current: a.getAttribute("aria-current") === "page" || /active/.test(a.className) })),
      chips: [...(main?.querySelectorAll("nav[aria-label='Related'] a") ?? [])].filter(visible).map((a) => clean(a.innerText)),
      primaryButtons: [...(main?.querySelectorAll("a.btn, button.btn, a.sidebar-create") ?? [])].filter(visible).map((b) => clean(b.innerText)).filter(Boolean).slice(0, 12),
    };
  }, WORDS);
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("names");
  const out = { journey: "simple-premise-names", instance, base, at: new Date().toISOString(), items: [] };

  // Desktop, Simple: label, heading, tab title, the page's own words.
  const prof = await sp.openProfile("desktop");
  const { page, record } = prof;
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  const menu = await sp.readMenu(page, base);
  out.createButton = await page.evaluate(() => (document.querySelector("a.sidebar-create")?.innerText ?? "").trim());
  for (const item of menu) {
    await sp.clickMenu(page, "desktop", item.label);
    await sp.settle(page, 1500);
    const heads = await sp.headings(page);
    const words = await pageWords(page);
    out.items.push({
      path: item.path,
      simpleSection: item.section,
      simpleLabel: item.label,
      heading: heads.h1[0] ?? null,
      firstHeadingOfAnyLevel: heads.firstHeading,
      hasH1: heads.h1.length > 0,
      tabTitle: heads.tabTitle,
      ...words,
    });
  }
  // Overview's panes use their own words for the other things.
  await sp.clickMenu(page, "desktop", menu[0].label);
  await sp.settle(page, 1500);
  out.overviewPanes = await page.evaluate(() =>
    [...document.querySelectorAll("section.td-pane")].map((s) => ({
      tag: s.querySelector(".td-pane-tag")?.textContent.trim() ?? null,
      title: s.getAttribute("aria-label"),
      arrowGoesTo: s.querySelector("a.td-pane-link")?.getAttribute("href") ?? null,
    })),
  );
  out.overviewStatusLine = await page.evaluate(() => (document.querySelector("div.td-statusline")?.innerText ?? "").replace(/\s+/g, " ").trim());

  // The Advanced menu's label for the same pages.
  await page.locator("button.nav-mode-toggle").click();
  await page.waitForTimeout(400);
  const adv = await sp.readMenu(page, base);
  await sp.snap(page, record, dir, "advanced-menu", "clicked the mode control once");
  out.advancedMenu = adv.map((m) => ({ section: m.section, label: m.label, path: m.path }));
  for (const it of out.items) {
    const a = adv.find((m) => m.path === it.path);
    it.advancedLabel = a ? a.label : null;
    it.advancedSection = a ? a.section : null;
  }
  await page.locator("button.nav-mode-toggle").click();
  await page.waitForTimeout(300);

  // The palette's label.
  await page.getByRole("button", { name: "Open command palette" }).first().click();
  await page.waitForSelector(".cmdk-panel");
  await page.waitForTimeout(800);
  const palette = await page.evaluate(() =>
    [...document.querySelectorAll(".cmdk-panel li.cmdk-row")].map((li) => ({
      label: li.querySelector(".cmdk-row-label")?.textContent.trim(),
      hint: li.querySelector(".cmdk-row-hint")?.textContent.trim() ?? null,
    })),
  );
  for (const it of out.items) {
    const row = palette.find((r) => r.hint === it.path || (it.path === "/" && r.hint === "Home"));
    it.paletteLabel = row ? row.label : null;
  }
  await page.keyboard.press("Escape");
  await prof.close();

  // Phone: the bottom bar's and the More sheet's label.
  const ph = await sp.openProfile("phone");
  await sp.signIn(ph.page, base, instance);
  await sp.waitForMenu(ph.page);
  await sp.settle(ph.page);
  const bar = await ph.page.evaluate(() => [...document.querySelectorAll("nav.mobile-bottom-nav a.mobile-bottom-nav-item")].map((a) => ({ text: a.innerText.trim(), href: a.getAttribute("href") })));
  await ph.page.locator("nav.mobile-bottom-nav button.mobile-bottom-nav-item").first().click();
  await ph.page.waitForTimeout(400);
  const more = await ph.page.evaluate(() => [...document.querySelectorAll("#mobile-more-sheet a")].map((a) => ({ text: a.innerText.trim(), href: a.getAttribute("href") })));
  await ph.close();
  for (const it of out.items) {
    const b = bar.find((x) => sp.appPath(x.href, base) === it.path);
    const m = more.find((x) => sp.appPath(x.href, base) === it.path);
    it.phoneLabel = b ? b.text : m ? m.text : null;
    it.phoneWhere = b ? "bottom bar" : m ? "More sheet" : "not offered";
  }

  // The command line's words.
  let help = "";
  try {
    help = execFileSync("bash", [path.join(sp.HARNESS, "auditenv.sh"), instance, "patchwork", "--help"], { encoding: "utf8", env: { ...process.env, AUDIT_ROOT: sp.auditRoot() } });
  } catch (e) {
    help = `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
  fs.writeFileSync(path.join(dir, "cli-help.txt"), help);
  const helpLines = help.split("\n");
  const groupHeadings = helpLines.filter((l) => /^[A-Z][A-Za-z ()]+$/.test(l.trim()) && !l.startsWith(" ")).map((l) => l.trim());
  const commands = helpLines.filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim());
  const cliFor = (re) => commands.filter((c) => re.test(c.split(/\s{2,}/)[0]));
  out.cli = {
    groupHeadings,
    usesWord: Object.fromEntries(["automation", "recipe", "marketplace", "inbox", "butler", "overview", "activity", "approval", "connection", "connector", "setting", "dashboard"].map((w) => [w, new RegExp(`\\b${w}s?\\b`, "i").test(help)])),
  };
  const cliNoun = {
    "/": cliFor(/^(dashboard|status)\b/),
    "/inbox": cliFor(/^inbox\b/),
    "/butler": cliFor(/^butler\b/),
    "/recipes": cliFor(/^recipe (new|list|run)\b/),
    "/marketplace": cliFor(/^recipe install\b/),
    "/approvals": cliFor(/^(approvals|approve)\b/),
    "/activity": cliFor(/^(activity|halts)\b/),
    "/connections": cliFor(/^connect\b/),
    "/settings": cliFor(/^(profile|settings|config)\b/),
  };
  for (const it of out.items) it.cliLines = cliNoun[it.path] ?? [];

  // Disagreements: the distinct names one destination goes by.
  const firstWord = (s) => (s ?? "").split("—")[0].trim();
  for (const it of out.items) {
    const names = {
      "Simple menu": it.simpleLabel,
      "Advanced menu": it.advancedLabel,
      "page heading": it.heading ? firstWord(it.heading) : it.firstHeadingOfAnyLevel ? `${firstWord(it.firstHeadingOfAnyLevel)} (no top-level heading)` : "(no heading)",
      "tab title": firstWord(it.tabTitle),
      "phone": it.phoneLabel ? `${it.phoneLabel} (${it.phoneWhere})` : "(not offered)",
      "palette": it.paletteLabel,
    };
    const distinct = [...new Set(Object.values(names).map((n) => (n ?? "").replace(/ \(.*\)$/, "").toLowerCase()))];
    it.names = names;
    it.distinctNames = distinct;
    it.surfacesThatDisagreeWithTheMenu = Object.entries(names)
      .filter(([k, v]) => k !== "Simple menu" && (v ?? "").replace(/ \(.*\)$/, "").toLowerCase() !== it.simpleLabel.toLowerCase())
      .map(([k, v]) => `${k}: ${v}`);
  }

  sp.writeResult(path.join(dir, "names.json"), out);
  const lines = ["# One name per thing?", "", `Instance ${instance}, ${out.at}. All text as rendered.`, "", "| Simple menu | Advanced menu | Page heading | Tab title | Phone | Palette | Words the page uses most | Command line |", "|---|---|---|---|---|---|---|---|"];
  for (const it of out.items) {
    const top = Object.entries(it.counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w, n]) => `${w} ×${n}`).join(", ");
    lines.push(`| ${it.simpleLabel} | ${it.advancedLabel} | ${it.heading ?? `(no h1) ${it.firstHeadingOfAnyLevel ?? ""}`} | ${it.tabTitle} | ${it.phoneLabel ?? "—"} (${it.phoneWhere}) | ${it.paletteLabel} | ${top} | ${it.cliLines.map((c) => `\`${c.split(/\s{2,}/)[0]}\``).join(", ") || "none"} |`);
  }
  fs.writeFileSync(path.join(dir, "names-table.md"), `${lines.join("\n")}\n`);
  for (const it of out.items) console.log(`${it.simpleLabel.padEnd(17)} ${it.distinctNames.length} name(s): ${it.surfacesThatDisagreeWithTheMenu.join(" | ") || "all agree"}`);
  console.log(`create button above the menu: "${out.createButton}"`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
