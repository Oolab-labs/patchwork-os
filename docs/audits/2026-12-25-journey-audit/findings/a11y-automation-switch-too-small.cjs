#!/usr/bin/env node
// Finding check (WCAG 2.2 AA, 2.5.8 Target Size (Minimum)): on the automations
// list, each card's on/off switch is under 24 CSS pixels high, sits inside a
// card that is itself a link, and has the card's Run button a few pixels away.
//
//   node a11y-automation-switch-too-small.cjs <instance> <dashboard-url>
//
// At 390x844 (and again at 1440x900) it runs axe-core's target-size rule on
// the automations list and measures the first card: the switch, the Run
// button beside it and the gap between them. Nothing is pressed.
// Exit 1 while axe reports the rule on any switch. Exit 0 when it reports none.
const ap = require("../journeys/a11y-perf-lib.cjs");

ap.check("a11y-automation-switch-too-small.cjs", async ({ instance, base }) => {
  const saw = [];
  let failing = 0;
  let found = 0;
  for (const size of ["phone", "desktop"]) {
    const prof = await ap.openProfile(size);
    try {
      await ap.lib.signIn(prof.page, base, instance);
      await ap.lib.settle(prof.page, 1500);
      await ap.reach(prof.page, "automations", { base, instance, size, menu: "simple" });
      await ap.lib.settle(prof.page, 1800);
      const g = await prof.page.evaluate(() => {
        const card = document.querySelector(".recipes-gallery-card");
        const sw = card?.querySelector("[role='switch']");
        if (!card || !sw) return null;
        const run = [...card.querySelectorAll("button")].find((b) => /Run/.test(b.innerText));
        const s = sw.getBoundingClientRect();
        const r = run ? run.getBoundingClientRect() : null;
        return {
          switches: document.querySelectorAll(".recipes-gallery-card [role='switch']").length,
          name: sw.getAttribute("aria-label"),
          size: `${Math.round(s.width)}x${Math.round(s.height)}`,
          run: r ? `${Math.round(r.width * 10) / 10}x${Math.round(r.height)}` : null,
          gap: r ? Math.round((r.left - s.right) * 10) / 10 : null,
          cardIsALink: card.getAttribute("role") === "link" || card.tagName === "A",
        };
      });
      if (!g) continue;
      found += g.switches;
      const axe = await ap.runAxe(prof.page, { rules: ["target-size"] });
      const nodes = (axe.violations[0]?.nodes ?? []).filter((n) => /switch|recipe-toggle|Disable |Enable /.test(n.html + n.target));
      failing += nodes.length;
      saw.push(
        `${size}: ${g.switches} switches; the first ("${g.name}") is ${g.size} px, ${g.gap} px from a Run button of ${g.run} px, inside a card that is ${g.cardIsALink ? "itself a link" : "not a link"}; axe target-size: ${nodes.length} of them fail`,
      );
    } finally {
      await prof.close();
    }
  }
  if (!found) return { couldNotRun: "no switch found on the automations list" };
  return { present: failing > 0, saw };
});
