#!/usr/bin/env node
// 200% zoom on the approvals queue and on Butler (WCAG 2.2 success criterion
// 1.4.4, resize text): is anything cut off or drawn over something else?
//
//   node a11y-perf-07-zoom.cjs <instance> <dashboard-url>
//
// "200%" means different things in practice, so four are measured, each
// against the same screen at 100%:
//
//   page-zoom-200       the browser's own zoom at 200% in a 1440x900 window:
//                       a 720x450 CSS-pixel viewport at 2 device pixels each.
//                       This is exactly what Ctrl-plus does in Chromium.
//   browser-font-32     the browser's font-size setting doubled (default font
//                       16 → 32 px), by the engine's own setting. Shows
//                       whether the dashboard's text follows that setting.
//   text-only-200       text-only zoom at 200%, EMULATED: every element's
//                       computed font size and line height is doubled in
//                       place, and nothing else changes. That is what
//                       Firefox's "Zoom text only" does; this machine has no
//                       Firefox, so it is an emulation in Chromium.
//   phone-text-only-200 the text-only emulation at 390x844.
//
// Not measured: a phone with the system text size set to 200%. The engine
// setting for it (accessibilityFontScaleFactor=2 with text autosizing on) was
// tried and changed nothing, not even on a plain test page, in this browser
// build, so it would have measured nothing.
//
// Before each variant the same engine settings are tried on a plain test page
// with no styles, to show whether the setting itself took effect.
//
// Fresh profile (Simple menu), default theme. Nothing is approved or rejected.
//
// Writes evidence/a11y-perf/<instance>/07-zoom/: zoom.json, zoom.md, and two
// pictures (screen, whole page) per variant and screen.
const fs = require("node:fs");
const path = require("node:path");
const ap = require("./a11y-perf-lib.cjs");

const VARIANTS = [
  { key: "desktop-100", base: null, width: 1440, height: 900, scale: 1, mobile: false, size: "desktop" },
  { key: "page-zoom-200", base: "desktop-100", width: 720, height: 450, scale: 2, mobile: false, size: "phone" },
  { key: "browser-font-32", base: "desktop-100", width: 1440, height: 900, scale: 1, mobile: false, size: "desktop", launchArgs: ["--blink-settings=defaultFontSize=32,defaultFixedFontSize=26"] },
  { key: "text-only-200", base: "desktop-100", width: 1440, height: 900, scale: 1, mobile: false, size: "desktop", textOnly: 2 },
  { key: "phone-100", base: null, width: 390, height: 844, scale: 1, mobile: true, size: "phone" },
  { key: "phone-text-only-200", base: "phone-100", width: 390, height: 844, scale: 1, mobile: true, size: "phone", textOnly: 2 },
];

function scaleText(factor) {
  // Many controls animate every style change ("transition: all"). A size read
  // back while such an animation runs is a size in between, so animations of
  // style changes are switched off for the measurement.
  if (!document.getElementById("a11y-no-transition")) {
    const st = document.createElement("style");
    st.id = "a11y-no-transition";
    st.textContent = "*, *::before, *::after { transition: none !important; }";
    document.head.appendChild(st);
  }
  // Undo an earlier call first: the menu and top bar stay in the page from one
  // screen to the next, and must not be doubled twice.
  for (const [el, size, line] of window.__a11yScaled || []) {
    if (size === null) el.style.removeProperty("font-size");
    else el.style.setProperty("font-size", size);
    if (line === null) el.style.removeProperty("line-height");
    else el.style.setProperty("line-height", line);
  }
  window.__a11yScaled = [];
  const els = [...document.querySelectorAll("body *")];
  const before = els.map((el) => {
    const cs = getComputedStyle(el);
    return [Number.parseFloat(cs.fontSize), cs.lineHeight];
  });
  els.forEach((el, i) => {
    const [size, line] = before[i];
    window.__a11yScaled.push([el, el.style.getPropertyValue("font-size") || null, el.style.getPropertyValue("line-height") || null]);
    if (size) el.style.setProperty("font-size", `${size * factor}px`, "important");
    if (line?.endsWith("px")) el.style.setProperty("line-height", `${Number.parseFloat(line) * factor}px`, "important");
  });
  return els.length;
}

/**
 * Does an engine setting passed at launch do anything at all? On a plain test
 * page with no styles of its own: the size the browser gives unstyled text,
 * and the width it draws a fixed string at.
 */
async function controlPage(page) {
  await page.goto("data:text/html,<!doctype html><meta name=viewport content='width=device-width, initial-scale=1'><p id=plain>The quick brown fox jumps over the lazy dog and keeps going for a while longer than one line would hold on a phone.</p><p id=px style='font-size:16px'>The quick brown fox</p>");
  return page.evaluate(() => {
    const plain = document.getElementById("plain");
    const range = document.createRange();
    range.selectNodeContents(plain);
    const lines = range.getClientRects();
    return {
      unstyledTextComputedSize: getComputedStyle(plain).fontSize,
      unstyledTextLineHeightPx: lines.length ? Math.round(lines[0].height * 10) / 10 : null,
      unstyledTextLines: lines.length,
    };
  });
}

function fontFacts() {
  const px = (sel) => {
    const el = document.querySelector(sel);
    return el ? getComputedStyle(el).fontSize : null;
  };
  const root = getComputedStyle(document.documentElement);
  return {
    html: root.fontSize,
    body: getComputedStyle(document.body).fontSize,
    textSizeAdjust: root.getPropertyValue("text-size-adjust") || root.getPropertyValue("-webkit-text-size-adjust") || null,
    h1: px("h1"),
    cardTitle: px("h3.apc-title"),
    cardSummary: px(".apc-summary"),
    approveButton: px("button.apc-approve-btn"),
    butlerStatus: px("p.butlerStatus"),
    butlerButton: px("button.butlerButton"),
  };
}

(async () => {
  const { instance, base } = ap.args();
  const dir = ap.evidenceDir(instance, "07-zoom");
  const waiting = await ap.ensurePending(instance);
  const rows = [];
  const controls = {};
  for (const v of VARIANTS) {
    const prof = await ap.openAt({ width: v.width, height: v.height, scale: v.scale, mobile: v.mobile, launchArgs: v.launchArgs, label: v.key });
    const ctx = { base, instance, size: v.size, menu: "simple", callId: waiting.callId };
    try {
      const control = await controlPage(prof.page);
      controls[v.key] = control;
      await ap.lib.signIn(prof.page, base, instance);
      await ap.lib.settle(prof.page, 1500);
      for (const key of ["approvals", "butler"]) {
        const row = { variant: v.key, comparedWith: v.base, screen: key, deviceScale: v.scale, viewport: `${v.width}x${v.height} @${v.scale}x${v.mobile ? ", phone emulation" : ""}` };
        row.reachedBy = await ap.reach(prof.page, key, ctx);
        await ap.lib.settle(prof.page, 1800);
        await prof.page.evaluate(() => window.scrollTo(0, 0));
        if (v.textOnly) {
          row.elementsScaled = await prof.page.evaluate(scaleText, v.textOnly);
          await prof.page.waitForTimeout(400);
        }
        row.fonts = await prof.page.evaluate(fontFacts);
        row.controlPage = control;
        Object.assign(row, await prof.page.evaluate(ap.layoutLoss));
        row.screenshot = path.join(dir, `${v.key}-${key}.png`);
        await prof.page.screenshot({ path: row.screenshot });
        row.fullPage = path.join(dir, `${v.key}-${key}-whole-page.png`);
        await prof.page.screenshot({ path: row.fullPage, fullPage: true });
        rows.push(row);
      }
    } finally {
      await prof.close();
    }
  }
  // What each variant loses that the same screen at 100% does not.
  const keyOf = (t) => `${t.in}|${t.text}`;
  for (const r of rows) {
    const b = rows.find((x) => x.variant === r.comparedWith && x.screen === r.screen);
    if (!b) continue;
    const fresh = (list, baseList, k) => {
      const had = new Set(baseList.map(k));
      return list.filter((t) => !had.has(k(t)));
    };
    r.vsBaseline = {
      // On-screen growth: CSS size times device pixels per CSS pixel, against the same at 100%.
      textGrewBy: r.fonts.h1 && b.fonts.h1 ? Math.round(((Number.parseFloat(r.fonts.h1) * r.deviceScale) / (Number.parseFloat(b.fonts.h1) * b.deviceScale)) * 100) / 100 : null,
      bodyTextGrewBy:
        (r.fonts.cardTitle || r.fonts.butlerStatus) && (b.fonts.cardTitle || b.fonts.butlerStatus)
          ? Math.round(((Number.parseFloat(r.fonts.cardTitle || r.fonts.butlerStatus) * r.deviceScale) / (Number.parseFloat(b.fonts.cardTitle || b.fonts.butlerStatus) * b.deviceScale)) * 100) / 100
          : null,
      newlyCutOff: fresh(r.textCutOff, b.textCutOff, keyOf),
      newlyTruncated: fresh(r.textTruncatedInBox, b.textTruncatedInBox, keyOf),
      newlyClippedVertically: fresh(r.textClippedVertically, b.textClippedVertically, (t) => `${t.box}|${t.text}`),
      newlyOverlapping: fresh(r.textOverlapping, b.textOverlapping, (t) => `${t.a}|${t.b}`),
      newControlsCutOff: fresh(r.controlsCutOff, b.controlsCutOff, (t) => `${t.in}|${t.name}`),
    };
  }
  ap.lib.writeResult(path.join(dir, "zoom.json"), { instance, base, at: new Date().toISOString(), controlPages: controls, rows });
  for (const [k, c] of Object.entries(controls)) {
    console.log(`control page, ${k}: unstyled text is ${c.unstyledTextComputedSize} (line ${c.unstyledTextLineHeightPx}px high, ${c.unstyledTextLines} lines)`);
  }
  const md = [
    "| Variant | Screen | Heading on screen vs 100% (CSS size) | Body text vs 100% | Page scrolls sideways (px) | Text cut off, unreachable | Controls cut off | Text squeezed | Text over text | Newly truncated in its box | Newly hidden below its box |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    const d = r.vsBaseline;
    md.push(
      `| ${r.variant} (${r.viewport}) | ${r.screen} | ${d ? `${d.textGrewBy}x` : "—"} (${r.fonts.h1}) | ${d ? `${d.bodyTextGrewBy}x` : "—"} | ${r.pageScrollsSidewaysBy} | ${r.textCutOff.length} | ${r.controlsCutOff.length} | ${r.textSqueezed.length} | ${r.textOverlapping.length} | ${d ? d.newlyTruncated.length : "—"} | ${d ? d.newlyClippedVertically.length : "—"} |`,
    );
    console.log(
      `${r.variant} ${r.screen}: h1 ${r.fonts.h1}${d ? ` (${d.textGrewBy}x on screen, body text ${d.bodyTextGrewBy}x)` : ""}; sideways scroll ${r.pageScrollsSidewaysBy}px; cut off ${r.textCutOff.length} text / ${r.controlsCutOff.length} controls; squeezed ${r.textSqueezed.length}; overlapping ${r.textOverlapping.length}` +
        (d ? `; new vs 100%: ${d.newlyCutOff.length} cut off, ${d.newlyTruncated.length} truncated, ${d.newlyClippedVertically.length} hidden below box, ${d.newlyOverlapping.length} overlapping` : ""),
    );
  }
  fs.writeFileSync(path.join(dir, "zoom.md"), `${md.join("\n")}\n`);
})().catch((e) => {
  console.error(String(e).slice(0, 600));
  process.exit(2);
});
