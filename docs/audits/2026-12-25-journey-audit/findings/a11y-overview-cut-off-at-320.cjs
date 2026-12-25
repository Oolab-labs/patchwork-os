#!/usr/bin/env node
// Finding check (WCAG 2.2 AA, 1.4.10 Reflow): at 320 CSS pixels wide (a
// desktop browser 1280 wide zoomed to 400%, or a small phone), the landing
// page cuts off the badge that says a waiting request cannot be undone, in
// both places where it offers Approve, and the page does not scroll sideways.
//
//   node a11y-overview-cut-off-at-320.cjs <instance> <dashboard-url>
//
// Signs in with a fresh profile in a 320x568 viewport (the form lands on
// Overview). For each badge beside an Approve button it measures how much of
// the badge's text can be seen without scrolling sideways: text past the
// screen edge, text clipped by a box, and text inside a pane that only shows
// it after the pane itself is scrolled sideways all count as not seen.
// It also prints what else `layoutLoss` (journeys/a11y-perf-lib.cjs) finds cut
// off on the page.
// Exit 1 while any such badge is cut. Exit 0 when every badge shows whole.
const ap = require("../journeys/a11y-perf-lib.cjs");

ap.check("a11y-overview-cut-off-at-320.cjs", async ({ instance, base }) => {
  await ap.ensurePending(instance);
  const prof = await ap.openAt({ width: 320, height: 568, mobile: false, label: "zoom-320" });
  try {
    await ap.lib.signIn(prof.page, base, instance);
    await ap.lib.settle(prof.page, 2500);
    const path = ap.appPathOf(prof.page.url(), base);
    if (path !== "/") return { couldNotRun: `signing in landed on ${path}, not on Overview` };
    const badges = await prof.page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      window.scrollTo(100000, window.scrollY);
      const pageScroll = Math.round(window.scrollX);
      window.scrollTo(0, window.scrollY);
      return [...document.querySelectorAll(".apc-blast-badge")]
        .filter((b) => b.checkVisibility())
        .map((b) => {
          const r = b.getBoundingClientRect();
          // The right-hand limit of what shows without sideways scrolling.
          let limit = vw + pageScroll;
          let by = pageScroll ? "the page" : "the edge of the screen (the page does not scroll sideways)";
          for (let a = b.parentElement; a; a = a.parentElement) {
            const cs = getComputedStyle(a);
            if (cs.overflowX === "visible" || cs.display === "inline") continue;
            const right = a.getBoundingClientRect().left + a.clientLeft + a.clientWidth;
            if (right < limit) {
              limit = right;
              by = ["auto", "scroll"].includes(cs.overflowX) ? `a pane that has to be scrolled sideways by ${a.scrollWidth - a.clientWidth} px` : "a box that clips it";
            }
          }
          const where = b.closest("[aria-label='Needs your attention'], .td-pane") ? "attention pane" : "decisions row";
          const row = b.closest(".td-today-row, .td-attention-item, .td-pane-body") || b.parentElement;
          return {
            where,
            text: b.innerText.replace(/\s+/g, " ").trim(),
            width: Math.round(r.width),
            hiddenPx: Math.max(0, Math.round(r.right - limit)),
            by,
            approveBeside: Boolean(row && [...row.querySelectorAll("button")].some((x) => /Approve/.test(x.innerText))),
          };
        });
    });
    if (!badges.length) return { couldNotRun: "no badge found beside an Approve button on Overview" };
    const m = await prof.page.evaluate(ap.layoutLoss);
    const cut = badges.filter((b) => b.hiddenPx > 1);
    const others = [...m.textCutOff, ...m.textClippedInBoxNoEllipsis].filter((t) => !t.ellipsis && !/unclassified|irreversible/.test(t.text));
    return {
      present: cut.length > 0,
      saw: [
        `Overview at ${m.viewportWidth} px; the page scrolls sideways by ${m.pageScrollsSidewaysBy} px. ` +
          badges.map((b) => `${b.where}: "${b.text}" is ${b.width} px wide, ${b.hiddenPx} px of it hidden by ${b.by}`).join("; "),
        `also cut off on the page: ${others.length} other run(s) of text (${others.slice(0, 4).map((t) => `"${t.text.slice(0, 24)}"`).join(", ")}), ${m.controlsCutOff.length} control(s) (${m.controlsCutOff.map((c) => `"${c.name}" ${c.onScreenWidth} of ${c.width} px showing`).join(", ")})`,
      ],
    };
  } finally {
    await prof.close();
  }
});
