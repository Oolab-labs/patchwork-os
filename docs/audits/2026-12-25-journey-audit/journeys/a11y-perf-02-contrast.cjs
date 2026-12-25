#!/usr/bin/env node
// Text contrast as painted, on every journey screen, both themes, both sizes.
//
//   node a11y-perf-02-contrast.cjs <instance> <dashboard-url> [size] [theme]
//
// Why this exists beside the axe run: on this dashboard axe-core's
// colour-contrast rule returns no verdict for almost all text, because every
// screen is painted over faint gradient layers (see DECORATION_OFF_CSS in
// a11y-perf-lib.cjs). This script measures the pixels instead, with nothing
// on the page changed. Method and the rule for calling a failure are written
// at `paintedText` in a11y-perf-lib.cjs. WCAG 2.2 success criterion 1.4.3:
// 4.5:1, or 3:1 for large text.
//
// Not counted as failures: text inside a disabled control (the criterion
// exempts inactive controls), the brand wordmark in the top bar (logotype),
// and runs of text with no letter or digit in them (arrows, dots, crosses:
// those are judged as graphics, 3:1, and listed separately).
//
// Writes, under evidence/a11y-perf/<instance>/02-contrast/:
//   cells/<size>-<theme>-<screen>.json   every run of text measured
//   contrast-failing.json                the failing ones
//   contrast-summary.json, contrast-summary.md
const fs = require("node:fs");
const path = require("node:path");
const ap = require("./a11y-perf-lib.cjs");

const SIZES = ["desktop", "phone"];
const THEMES = ["dark", "paper"];
const DSF = { desktop: 3, phone: 2 };

function verdict(it) {
  if (it.unmeasured) return "unmeasured";
  if (it.disabled) return "exempt: disabled control";
  if (it.logotype) return "exempt: logotype";
  if (it.symbolOnly) return it.ratio < 3 ? "symbol under 3:1" : "symbol ok";
  return it.fails ? "fails" : "passes";
}

(async () => {
  const { instance, base, rest } = ap.args();
  const dir = ap.evidenceDir(instance, "02-contrast");
  const waiting = await ap.ensurePending(instance);
  const failed = ap.failedRun(instance);
  const sizes = rest[0] && rest[0] !== "all" ? [rest[0]] : SIZES;
  const themes = rest[1] && rest[1] !== "all" ? [rest[1]] : THEMES;
  for (const size of sizes) {
    for (const theme of themes) {
      const prof = await ap.openAt({ ...ap.SIZES[size], scale: DSF[size], storage: ap.storageFor({ menu: "simple", theme }) });
      const ctx = { base, instance, size, menu: "simple", callId: waiting.callId, failedSeq: failed.seq };
      try {
        for (const screen of ap.SCREENS) {
          const cell = { size, theme, screen: screen.key, screenName: screen.name };
          try {
            if (screen.key === "overview") {
              await ap.lib.signIn(prof.page, base, instance);
              cell.reachedBy = "signed in (the form lands on Overview)";
            } else cell.reachedBy = await ap.reach(prof.page, screen.key, ctx);
          } catch (e) {
            cell.reachError = String(e).split("\n")[0].slice(0, 200);
          }
          await ap.lib.settle(prof.page, 1800);
          cell.state = await ap.pageState(prof.page);
          const m = await ap.paintedText(prof.page, { dsf: DSF[size] });
          cell.docHeight = m.docHeight;
          cell.capturedHeight = m.capturedHeight;
          cell.dsf = m.dsf;
          cell.items = m.items.map((it) => ({ ...it, verdict: verdict(it) }));
          const count = (v) => cell.items.filter((it) => it.verdict === v).length;
          cell.counts = {
            textRuns: cell.items.length,
            fails: count("fails"),
            passes: count("passes"),
            unmeasured: count("unmeasured"),
            exemptDisabled: count("exempt: disabled control"),
            exemptLogotype: count("exempt: logotype"),
            symbolUnder3: count("symbol under 3:1"),
            symbolOk: count("symbol ok"),
          };
          cell.at = new Date().toISOString();
          ap.lib.writeResult(path.join(dir, "cells", `${size}-${theme}-${screen.key}.json`), cell);
          const worst = cell.items.filter((it) => it.verdict === "fails").sort((a, b) => a.ratio - b.ratio)[0];
          console.log(
            `${size}-${theme}-${screen.key}: ${cell.counts.textRuns} runs of text, ${cell.counts.fails} fail, ${cell.counts.unmeasured} unmeasured` +
              (worst ? `; lowest ${worst.ratio}:1 (need ${worst.required}) "${worst.text.slice(0, 40)}"` : "") +
              (cell.capturedHeight < cell.docHeight ? `  [captured ${cell.capturedHeight} of ${cell.docHeight} px]` : "") +
              (cell.reachError ? `  [route failed: ${cell.reachError}]` : ""),
          );
        }
      } finally {
        await prof.close();
      }
    }
  }

  // Tables from every cell on disk.
  const cells = fs
    .readdirSync(path.join(dir, "cells"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, "cells", f), "utf8")));
  const failing = [];
  for (const c of cells) {
    for (const it of c.items) {
      if (it.verdict === "fails") failing.push({ screen: c.screen, size: c.size, theme: c.theme, ...it });
    }
  }
  failing.sort((a, b) => a.ratio - b.ratio);
  ap.lib.writeResult(path.join(dir, "contrast-failing.json"), failing);

  const summary = { instance, base, at: new Date().toISOString(), cells: [], byScreen: {}, byTheme: {} };
  for (const c of cells) {
    const f = c.items.filter((it) => it.verdict === "fails");
    summary.cells.push({ size: c.size, theme: c.theme, screen: c.screen, ...c.counts, lowest: f.length ? Math.min(...f.map((x) => x.ratio)) : null });
  }
  for (const s of ap.SCREENS) {
    const f = failing.filter((x) => x.screen === s.key);
    const distinct = (pred) => new Set(f.filter(pred).map((x) => `${x.selector}|${x.text}`)).size;
    summary.byScreen[s.key] = {
      dark: distinct((x) => x.theme === "dark"),
      paper: distinct((x) => x.theme === "paper"),
      desktop: distinct((x) => x.size === "desktop"),
      phone: distinct((x) => x.size === "phone"),
      lowestDark: Math.min(...f.filter((x) => x.theme === "dark").map((x) => x.ratio), Infinity),
      lowestPaper: Math.min(...f.filter((x) => x.theme === "paper").map((x) => x.ratio), Infinity),
    };
  }
  ap.lib.writeResult(path.join(dir, "contrast-summary.json"), summary);
  const md = [
    "Runs of text under the WCAG 1.4.3 line, as painted (distinct text runs per screen; desktop and phone counted once each).",
    "",
    "| Screen | dark: failing | dark: lowest | paper: failing | paper: lowest |",
    "|---|---|---|---|---|",
    ...ap.SCREENS.map((s) => {
      const b = summary.byScreen[s.key];
      const low = (v) => (Number.isFinite(v) ? `${v}:1` : "—");
      return `| ${s.name} | ${b.dark} | ${low(b.lowestDark)} | ${b.paper} | ${low(b.lowestPaper)} |`;
    }),
  ].join("\n");
  fs.writeFileSync(path.join(dir, "contrast-summary.md"), `${md}\n`);
  console.log("");
  console.log(md);
})().catch((e) => {
  console.error(String(e).slice(0, 600));
  process.exit(2);
});
