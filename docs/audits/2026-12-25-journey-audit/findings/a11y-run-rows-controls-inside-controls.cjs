#!/usr/bin/env node
// Finding check (WCAG 2.2 AA, 4.1.2 Name, Role, Value): on the runs list every
// run is a button with links inside it. At desktop size the button is the
// table row itself, so the row is no longer a row of the table.
//
//   node a11y-run-rows-controls-inside-controls.cjs <instance> <dashboard-url>
//
// Reaches the runs list as a person in the Simple menu does (Activity → tab
// "Runs"; at phone size, "More" → "Runs"), runs axe-core's nested-interactive
// rule and reads the failed run's row: its role, its accessible name and the
// links inside it. Nothing is pressed.
// Exit 1 while axe reports the rule on any run. Exit 0 when it reports none.
const ap = require("../journeys/a11y-perf-lib.cjs");

ap.check("a11y-run-rows-controls-inside-controls.cjs", async ({ instance, base }) => {
  ap.ensureFailedRun(instance);
  const saw = [];
  let failing = 0;
  let rows = 0;
  for (const size of ["desktop", "phone"]) {
    const prof = await ap.openProfile(size);
    try {
      await ap.lib.signIn(prof.page, base, instance);
      await ap.lib.settle(prof.page, 1500);
      await ap.reach(prof.page, "runs", { base, instance, size, menu: "simple" });
      await ap.lib.settle(prof.page, 1800);
      const row = await prof.page.evaluate(() => {
        const visible = (e) => e.checkVisibility();
        const all = [...document.querySelectorAll("tr.runs-tr, .run-card")].filter(visible);
        const r = all.find((e) => e.getAttribute("data-status") === "error") || all[0];
        if (!r) return null;
        return {
          count: all.length,
          tag: r.tagName.toLowerCase(),
          role: r.getAttribute("role"),
          label: r.getAttribute("aria-label"),
          links: [...r.querySelectorAll("a[href]")].filter(visible).map((a) => (a.getAttribute("aria-label") || a.innerText).trim()),
          tableRows: document.querySelectorAll("table tbody tr").length,
          tableRowsStillRows: document.querySelectorAll("table tbody tr:not([role])").length,
        };
      });
      if (!row) continue;
      rows += row.count;
      const axe = await ap.runAxe(prof.page, { rules: ["nested-interactive"] });
      const n = axe.violations[0]?.nodes.length ?? 0;
      failing += n;
      saw.push(
        `${size}: ${row.count} runs listed; the failed one is a <${row.tag}> with role "${row.role}"${row.label ? `, named "${row.label}"` : ""}, holding ${row.links.length} link(s) (${row.links.map((l) => `"${l}"`).join(", ")})${row.tag === "tr" ? `; ${row.tableRowsStillRows} of the table's ${row.tableRows} rows are still rows` : ""}; axe nested-interactive: ${n} fail`,
      );
    } finally {
      await prof.close();
    }
  }
  if (!rows) return { couldNotRun: "no run found on the runs list" };
  return { present: failing > 0, saw };
});
