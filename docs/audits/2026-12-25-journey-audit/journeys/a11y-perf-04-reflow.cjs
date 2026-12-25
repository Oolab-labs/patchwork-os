#!/usr/bin/env node
// Reflow at 320 CSS pixels wide (WCAG 2.2 success criterion 1.4.10).
//
//   node a11y-perf-04-reflow.cjs <instance> <dashboard-url> [zoom|phone] [width=320]
//
// "zoom" (the default) is a desktop browser 1280 pixels wide zoomed to 400%,
// which is the case the criterion is written for: a 320x568 CSS-pixel
// viewport, no touch. "phone" is the same width with phone emulation and
// touch. Fresh profile, default theme; the screens are reached through the
// bottom bar, as a person at that width would.
//
// For every journey screen it measures:
//   - how far the page scrolls sideways (asked to scroll far right, where it stops);
//   - how far content reaches past the right edge, and whether that content
//     can be reached at all: by scrolling the page, by scrolling a box of its
//     own (a table or code block), or not at all (clipped);
//   - runs of text and controls that are wholly or partly past the edge and
//     cannot be reached;
//   - text squeezed to about one character per line.
//
// Writes evidence/a11y-perf/<instance>/04-reflow/<mode>-<width>/: one JSON and
// two pictures (the screen, the whole page) per screen, and reflow.json/.md.
const fs = require("node:fs");
const path = require("node:path");
const ap = require("./a11y-perf-lib.cjs");

(async () => {
  const { instance, base, rest } = ap.args();
  const mode = rest[0] === "phone" ? "phone" : "zoom";
  const width = Number(rest[1] || 320);
  const dir = ap.evidenceDir(instance, "04-reflow", `${mode}-${width}`);
  const waiting = await ap.ensurePending(instance);
  const failed = ap.failedRun(instance);
  // First the same screens at 1440 wide: text that is already shortened there
  // is not something the narrow width took away.
  const wide = {};
  {
    const w = await ap.openProfile("desktop");
    const wctx = { base, instance, size: "desktop", menu: "simple", callId: waiting.callId, failedSeq: failed.seq };
    try {
      for (const screen of ap.SCREENS) {
        try {
          if (screen.key === "overview") await ap.lib.signIn(w.page, base, instance);
          else await ap.reach(w.page, screen.key, wctx);
          await ap.lib.settle(w.page, 1500);
          const m = await w.page.evaluate(ap.layoutLoss);
          wide[screen.key] = new Set([...m.textCutOff, ...m.textTruncatedInBox].map((t) => t.text));
        } catch {
          wide[screen.key] = new Set();
        }
      }
    } finally {
      await w.close();
    }
  }
  const prof = await ap.openAt({ width, height: 568, mobile: mode === "phone", label: `${mode}-${width}` });
  const ctx = { base, instance, size: "phone", menu: "simple", callId: waiting.callId, failedSeq: failed.seq };
  const rows = [];
  try {
    for (const screen of ap.SCREENS) {
      const row = { screen: screen.key, screenName: screen.name };
      try {
        if (screen.key === "overview") {
          await ap.lib.signIn(prof.page, base, instance);
          row.reachedBy = "signed in (the form lands on Overview)";
        } else row.reachedBy = await ap.reach(prof.page, screen.key, ctx);
      } catch (e) {
        row.reachError = String(e).split("\n")[0].slice(0, 200);
      }
      await ap.lib.settle(prof.page, 1800);
      row.url = ap.appPathOf(prof.page.url(), base);
      Object.assign(row, await prof.page.evaluate(ap.layoutLoss));
      const already = wide[screen.key] || new Set();
      // Lost at this width: cut off past the edge, or clipped inside a box with
      // no ellipsis, and shown whole at 1440.
      row.textLostHere = [...row.textCutOff, ...row.textClippedInBoxNoEllipsis].filter((t) => !t.ellipsis && !already.has(t.text));
      row.textShortenedHere = [...row.textCutOff, ...row.textTruncatedInBox].filter((t) => t.ellipsis && !already.has(t.text));
      row.screenshot = path.join(dir, `${screen.key}.png`);
      await prof.page.screenshot({ path: row.screenshot });
      row.fullPage = path.join(dir, `${screen.key}-whole-page.png`);
      await prof.page.screenshot({ path: row.fullPage, fullPage: true });
      ap.lib.writeResult(path.join(dir, `${screen.key}.json`), row);
      rows.push(row);
      console.log(
        `${screen.key}: page scrolls sideways ${row.pageScrollsSidewaysBy}px; content reaches ${row.contentPastEdgePx}px past the edge; ` +
          `lost here (shown whole at 1440): ${row.textLostHere.length} text runs, ${row.controlsCutOff.length} controls; shortened with an ellipsis here: ${row.textShortenedHere.length}; squeezed: ${row.textSqueezed.length}; own scroll boxes: ${row.scrollBoxes.length}` +
          (row.reachError ? `  [route failed: ${row.reachError}]` : ""),
      );
    }
  } finally {
    await prof.close();
  }
  ap.lib.writeResult(path.join(dir, "reflow.json"), { instance, base, mode, width, at: new Date().toISOString(), rows });
  const md = [
    `Reflow at ${width} CSS px (${mode === "zoom" ? "desktop browser at 400% zoom" : "phone emulation"}), default theme. "Lost" = cut off past the screen edge or clipped inside a box with no ellipsis, and shown whole at 1440 wide.`,
    "",
    "| Screen | Page scrolls sideways (px) | Content past the right edge (px) | Text runs lost | Controls partly or wholly off screen | Shortened with an ellipsis (not at 1440) | Text squeezed to ~1 char a line | Boxes with their own sideways scroll |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.screenName} | ${r.pageScrollsSidewaysBy} | ${r.contentPastEdgePx} | ${r.textLostHere.length}${r.textLostHere[0] ? ` (e.g. "${r.textLostHere[0].text}", ${r.textLostHere[0].wholly ? "wholly" : `${r.textLostHere[0].hiddenPx} px`} hidden)` : ""} | ${r.controlsCutOff.length}${r.controlsCutOff[0] ? ` (e.g. "${r.controlsCutOff[0].name}", ${r.controlsCutOff[0].onScreenWidth} of ${r.controlsCutOff[0].width}px on screen)` : ""} | ${r.textShortenedHere.length} | ${r.textSqueezed.length}${r.textSqueezed[0] ? ` ("${r.textSqueezed[0].text}", ${r.textSqueezed[0].squeezed.charsPerLine} characters a line)` : ""} | ${r.scrollBoxes.map((b) => `${b.kind === "other" ? b.box : b.kind} +${b.scrollsBy}px`).join(", ") || "0"} |`,
    ),
  ].join("\n");
  fs.writeFileSync(path.join(dir, "reflow.md"), `${md}\n`);
  console.log("");
  console.log(md);
})().catch((e) => {
  console.error(String(e).slice(0, 600));
  process.exit(2);
});
