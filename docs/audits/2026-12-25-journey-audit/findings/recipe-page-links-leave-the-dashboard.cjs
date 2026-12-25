#!/usr/bin/env node
// Finding: links on a recipe's own page lead to "Not found".
//
//   node recipe-page-links-leave-the-dashboard.cjs <instance> <dashboard-url> [--size phone]
//
// Opens "Daily Status" by clicking its name, then clicks each link in the
// page's list of related places ("Runs for this recipe →", "Halts →",
// "Traces →", "Inbox →", "Approvals →", "Compare versions →",
// "Connector: … →") and records where it lands. Exits 1 while any of them
// lands on a page the server answers with 404.
const { lib, check, openRecipePage } = require("./j2-simple-check.cjs");

check("recipe-page-links-leave-the-dashboard.cjs", async ({ page, record, size }) => {
  await openRecipePage(page, size, "Daily Status");
  const recipeUrl = page.url();
  const labels = await page.evaluate(() =>
    [...document.querySelectorAll("main .rd-links a")].map((a) => a.innerText.replace(/\s+/g, " ").trim()),
  );
  const broken = [];
  const fine = [];
  for (const label of labels) {
    const before = record.navigations.length;
    await page.locator("main .rd-links a", { hasText: label }).first().click();
    await lib.settle(page, 1000);
    const statuses = record.navigations.slice(before).map((n) => n.status);
    const says = await page.evaluate(() => document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim().slice(0, 60) ?? "");
    const landed = page.url().replace(/^https?:\/\/[^/]+/, "");
    if (statuses.includes(404) || /^Not found\./i.test(says)) broken.push(`"${label}" -> ${landed} (${statuses.join(",") || "no response"})`);
    else fine.push(label);
    await page.goto(recipeUrl, { waitUntil: "domcontentloaded" });
    await lib.settle(page, 800);
  }
  return {
    present: broken.length > 0,
    saw: `${broken.length} of ${labels.length} related links on the recipe page land on "Not found": ${broken.join("; ") || "none"}${fine.length ? `; working: ${fine.join(", ")}` : ""}`,
  };
});
