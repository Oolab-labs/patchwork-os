#!/usr/bin/env node
// "Doctor" on a halted recipe opens the recipe page. The links in that page's
// left rail ("Runs for this recipe →", "Halts →", …) open "Not found."
//
//   node j4-recipe-rail-links-not-found.cjs <instance> <dashboard-url>
//
// Starting state: the recipe report-check is installed and has a failed run
// (made with `harness/seed.sh <instance> failure` when there is none).
//
// Exit 1 while any rail link ends on the dashboard's "Not found." page; 0 once
// every one of them opens a real page.
const J = require("../journeys/j4-advanced-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-recipe-rail-links-not-found.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  J.ensureFailedRun(instance);
  const p = await J.openLanding(instance, base);
  const { page, record } = p;
  // The recipe page, reached the way the failure screens offer it.
  const doctor = p.attention.getByRole("link", { name: "Doctor" });
  if (await doctor.count()) {
    await doctor.click();
  } else {
    await J.openFailedRunPage(page, "report-check");
    await page.getByRole("link", { name: "Diagnose" }).click();
  }
  await page.getByRole("link", { name: "Halts →", exact: true }).waitFor({ timeout: 15000 });
  const recipeUrl = page.url();
  const labels = await page.evaluate(() => Array.from(document.querySelectorAll(".rd-links a")).map((a) => ({ label: a.innerText.trim(), href: a.getAttribute("href") })));
  const results = [];
  const dir = J.evidenceDir(instance, "checks");
  for (const l of labels) {
    const navs = record.navigations.length;
    await page.getByRole("link", { name: l.label, exact: true }).click();
    await J.lib.settle(page, 1200);
    const notFound = await page.evaluate(() => /Not found\./.test(document.body.innerText) && /couldn.t find that page/.test(document.body.innerText));
    const status = record.navigations.slice(navs).map((n) => n.status);
    results.push({ ...l, endedAt: page.url().replace(/^https?:\/\/[^/]+/, ""), status, notFound });
    if (notFound && results.filter((r) => r.notFound).length === 1) await J.lib.snap(page, record, dir, "recipe-rail-links-not-found", `clicked "${l.label}" in the recipe rail`);
    await page.goto(recipeUrl, { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Halts →", exact: true }).waitFor({ timeout: 15000 });
  }
  await p.close();
  const broken = results.filter((r) => r.notFound);
  console.log(`recipe page rail: ${results.map((r) => `"${r.label}" → ${r.endedAt} [${r.status.join(",") || "client"}]${r.notFound ? " NOT FOUND" : ""}`).join(" · ")}`);
  console.log(broken.length ? `PRESENT: ${broken.length} of ${results.length} rail links open "Not found."` : "ABSENT");
  process.exit(broken.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
