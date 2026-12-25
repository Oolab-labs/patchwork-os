#!/usr/bin/env node
// axe-core against WCAG 2.2 AA on every journey screen.
//
//   node a11y-perf-01-axe.cjs <instance> <dashboard-url> [size] [theme] [menu]
//
// Eleven screens x two sizes (1440x900, 390x844) x two themes (dark, the
// default; paper, the other one the top bar offers) x two menus (Simple,
// Advanced) = 88 scans. Give a size, theme and menu to run one profile only.
//
// Each profile signs in through the form and reaches every screen by its
// visible menu item (see a11y-perf-lib.cjs `reach`). axe-core's source is
// injected into the page; the run is limited to the tags wcag2a, wcag2aa,
// wcag21a, wcag21aa, wcag22aa. Nothing is approved, rejected or run.
//
// Writes, under evidence/a11y-perf/<instance>/01-axe/:
//   cells/<size>-<theme>-<menu>-<screen>.json   one scan
//   shots/<size>-<theme>-<menu>-<screen>.png    the screen as scanned
//   axe-matrix.json                             all scans
//   axe-by-rule.json, axe-by-rule.md            the table by rule
const fs = require("node:fs");
const path = require("node:path");
const ap = require("./a11y-perf-lib.cjs");

const SIZES = ["desktop", "phone"];
const THEMES = ["dark", "paper"];
const MENUS = ["simple", "advanced"];

async function scanProfile({ instance, base, size, theme, menu, dir, ctx }) {
  const cells = [];
  const prof = await ap.openProfile(size, { menu, theme });
  const { page } = prof;
  try {
    for (const screen of ap.SCREENS) {
      const cell = { size, theme, menu, screen: screen.key, screenName: screen.name };
      const t0 = Date.now();
      try {
        if (screen.key === "overview") {
          // Signing in lands on Overview; that is how a person first gets there.
          await ap.lib.signIn(page, base, instance);
          cell.reachedBy = "signed in (the form lands on Overview)";
        } else {
          cell.reachedBy = await ap.reach(page, screen.key, { ...ctx, base, instance, size, menu });
        }
      } catch (e) {
        cell.reachError = String(e).split("\n")[0].slice(0, 200);
      }
      await ap.lib.settle(page, 1800);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(150);
      cell.state = await ap.pageState(page);
      cell.url = ap.appPathOf(page.url(), base);
      const name = `${size}-${theme}-${menu}-${screen.key}`;
      cell.screenshot = path.join(dir, "shots", `${name}.png`);
      await page.screenshot({ path: cell.screenshot, fullPage: false });
      const axe = await ap.runAxe(page);
      Object.assign(cell, axe);
      // Second pass, colour contrast only, with the three decorative background
      // layers switched off so that axe gives a verdict (see a11y-perf-lib.cjs).
      const flat = await ap.runAxeContrastFlat(page);
      cell.contrastFlat = {
        failing: flat.violations[0]?.nodes ?? [],
        undecided: (flat.incomplete[0]?.nodes ?? []).reduce((m, n) => {
          const k = n.contrast?.messageKey ?? "other";
          m[k] = (m[k] || 0) + 1;
          return m;
        }, {}),
      };
      cell.ms = Date.now() - t0;
      cell.at = new Date().toISOString();
      ap.lib.writeResult(path.join(dir, "cells", `${name}.json`), cell);
      cells.push(cell);
      const v = cell.violations.reduce((n, x) => n + x.nodes.length, 0);
      console.log(
        `${name}: ${cell.violations.length} rule(s), ${v} element(s); contrast with decoration off: ${cell.contrastFlat.failing.length} failing` +
          (cell.reachError ? `  [route failed: ${cell.reachError}]` : "") +
          `  (${cell.state.theme}, ${cell.state.menuItems} menu items, ${cell.url})`,
      );
    }
  } finally {
    await prof.close();
  }
  return cells;
}

function byRule(cells) {
  const rules = new Map();
  for (const c of cells) {
    if (c.contrastFlat?.failing.length) {
      const key = "flat:color-contrast";
      if (!rules.has(key)) {
        rules.set(key, {
          kind: "decoration-off",
          id: "color-contrast",
          impact: "serious",
          tags: ["wcag143"],
          help: "Colour contrast, measured by axe with the decorative page background switched off",
          hits: [],
        });
      }
      for (const n of c.contrastFlat.failing) {
        rules.get(key).hits.push({ screen: c.screen, size: c.size, theme: c.theme, menu: c.menu, ...n });
      }
    }
    for (const kind of ["violations", "incomplete"]) {
      for (const v of c[kind]) {
        const key = `${kind}:${v.id}`;
        if (!rules.has(key)) {
          rules.set(key, { kind, id: v.id, impact: v.impact, tags: v.tags, help: v.help, hits: [] });
        }
        for (const n of v.nodes) {
          rules.get(key).hits.push({ screen: c.screen, size: c.size, theme: c.theme, menu: c.menu, ...n });
        }
      }
    }
  }
  const out = [];
  for (const r of rules.values()) {
    const uniq = (f) => [...new Set(r.hits.map(f))];
    const perScreen = {};
    for (const s of uniq((h) => h.screen)) {
      perScreen[s] = new Set(r.hits.filter((h) => h.screen === s).map((h) => h.target)).size;
    }
    const cellsHit = uniq((h) => `${h.size}/${h.theme}/${h.menu}/${h.screen}`).length;
    const count = (pred) => new Set(r.hits.filter(pred).map((h) => `${h.screen}|${h.target}`)).size;
    const example = r.hits.find((h) => h.text) || r.hits[0];
    const ratios = r.hits.filter((h) => h.contrast?.ratio).map((h) => h.contrast);
    out.push({
      kind: r.kind,
      id: r.id,
      impact: r.impact,
      wcag: r.tags.filter((t) => /^wcag\d{3,4}$/.test(t)),
      help: r.help,
      screens: Object.keys(perScreen).length,
      screensList: Object.keys(perScreen),
      elements: Object.values(perScreen).reduce((a, b) => a + b, 0),
      distinctSelectors: uniq((h) => h.target).length,
      cellsHit,
      perScreen,
      byTheme: { dark: count((h) => h.theme === "dark"), paper: count((h) => h.theme === "paper") },
      bySize: { desktop: count((h) => h.size === "desktop"), phone: count((h) => h.size === "phone") },
      byMenu: { simple: count((h) => h.menu === "simple"), advanced: count((h) => h.menu === "advanced") },
      example: example
        ? {
            screen: example.screen,
            size: example.size,
            theme: example.theme,
            menu: example.menu,
            selector: example.target,
            text: example.text,
            box: example.box,
            contrast: example.contrast,
            summary: example.summary,
          }
        : null,
      contrast: ratios.length
        ? {
            lowest: Math.min(...ratios.map((c) => c.ratio)),
            highest: Math.max(...ratios.map((c) => c.ratio)),
            required: [...new Set(ratios.map((c) => c.required))],
          }
        : null,
    });
  }
  const order = { critical: 0, serious: 1, moderate: 2, minor: 3 };
  const kinds = { violations: 0, "decoration-off": 1, incomplete: 2 };
  out.sort((a, b) => kinds[a.kind] - kinds[b.kind] || (order[a.impact] ?? 9) - (order[b.impact] ?? 9) || b.elements - a.elements);
  return out;
}

function markdown(rules, cells) {
  const lines = [];
  lines.push(`axe-core ${cells[0]?.engine ?? "?"}, tags ${ap.AXE_TAGS.join(", ")}; ${cells.length} scans.`);
  lines.push("");
  lines.push("| Rule | Kind | Impact | WCAG | Screens (of 11) | Elements (per screen, any size/theme/menu) | dark / paper | desktop / phone | Example |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  for (const r of rules) {
    const ex = r.example;
    const c = ex?.contrast ? ` — ${ex.contrast.ratio}:1 against ${ex.contrast.required}:1 (${ex.contrast.fg} on ${ex.contrast.bg}, ${ex.contrast.fontSize})` : "";
    lines.push(
      `| ${r.id} | ${r.kind === "violations" ? "violation" : r.kind === "decoration-off" ? "violation with decoration off" : "undecided"} | ${r.impact ?? "—"} | ${r.wcag.join(" ")} | ${r.screens} | ${r.elements} | ${r.byTheme.dark} / ${r.byTheme.paper} | ${r.bySize.desktop} / ${r.bySize.phone} | \`${ex?.selector}\` "${ex?.text ?? ""}" on ${ex?.screen} (${ex?.size}, ${ex?.theme})${c} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

(async () => {
  const { instance, base, rest } = ap.args();
  const dir = ap.evidenceDir(instance, "01-axe");
  const waiting = await ap.ensurePending(instance);
  const failed = ap.failedRun(instance);
  if (!failed) throw new Error(`no failed run on ${instance}; seed one with harness/seed.sh ${instance} failure`);
  const ctx = { callId: waiting.callId, failedSeq: failed.seq };
  const sizes = rest[0] ? [rest[0]] : SIZES;
  const themes = rest[1] ? [rest[1]] : THEMES;
  const menus = rest[2] ? [rest[2]] : MENUS;
  const partial = rest.length > 0;
  let cells = [];
  for (const size of sizes) {
    for (const theme of themes) {
      for (const menu of menus) {
        cells = cells.concat(await scanProfile({ instance, base, size, theme, menu, dir, ctx }));
      }
    }
  }
  if (partial) {
    // A one-profile run adds to what is on disk; the tables are rebuilt from every cell file.
    cells = fs
      .readdirSync(path.join(dir, "cells"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, "cells", f), "utf8")));
  }
  const rules = byRule(cells);
  ap.lib.writeResult(path.join(dir, "axe-matrix.json"), {
    instance,
    base,
    at: new Date().toISOString(),
    axe: ap.axeVersion(),
    tags: ap.AXE_TAGS,
    scans: cells.length,
    cells,
  });
  ap.lib.writeResult(path.join(dir, "axe-by-rule.json"), rules);
  fs.writeFileSync(path.join(dir, "axe-by-rule.md"), markdown(rules, cells));
  console.log("");
  console.log(`${cells.length} scans; ${rules.filter((r) => r.kind === "violations").length} rule(s) violated; table: ${path.join(dir, "axe-by-rule.md")}`);
  for (const r of rules.filter((x) => x.kind === "violations")) {
    console.log(`  ${r.id} [${r.impact}] ${r.wcag.join(" ")}: ${r.screens} screen(s), ${r.elements} element(s)`);
  }
})().catch((e) => {
  console.error(String(e).slice(0, 500));
  process.exit(2);
});
