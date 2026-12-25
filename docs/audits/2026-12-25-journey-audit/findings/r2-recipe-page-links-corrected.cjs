#!/usr/bin/env node
// V11, second sub-claim — corrected check (second reviewer).
//
// The first reviewer's check (findings/recipe-page-links-leave-the-dashboard.cjs)
// clicks only the links inside the rail's list of related places
// ("main .rd-links a"). The claim also says the "google-calendar" chip does the
// same, and the proposed change names the chip component; a fix to the rail
// alone would turn that check green with the chip still broken.
//
// This one clicks EVERY link in the recipe page's body whose address is written
// without the dashboard's base path (rail links and chips alike) and exits 1
// while any of them lands on "Not found". It also clicks the page's correctly
// addressed links to the same places and reports them, so a reader can see the
// difference is the address and not the destination.
//
//   node corrected-check.cjs <instance> <dashboard-url> [--size phone]
//
// Read-only: it starts no run and changes nothing on the instance.
const AUDIT = require("node:path").join(__dirname, "..");
const { lib, check, openRecipePage } = require(`${AUDIT}/findings/j2-simple-check.cjs`);

check("corrected-check.cjs", async ({ page, record, size }) => {
  await openRecipePage(page, size, "Daily Status");
  const recipeUrl = page.url();
  const basePath = new URL(recipeUrl).pathname.replace(/\/recipes\/.*$/, ""); // "/dashboard"
  const list = await page.evaluate((bp) => {
    const seen = new Map();
    return [...document.querySelectorAll("main a[href]")].map((a) => {
      const href = a.getAttribute("href");
      const nth = seen.get(href) ?? 0;
      seen.set(href, nth + 1);
      return {
        href,
        nth,
        text: a.innerText.replace(/\s+/g, " ").trim(),
        where: a.closest(".rd-links") ? "rail" : "page",
        outside: href.startsWith("/") && href !== bp && !href.startsWith(`${bp}/`),
      };
    });
  }, basePath);
  const outside = list.filter((l) => l.outside);
  // correctly addressed links that go to the same kinds of place, for contrast
  const inside = list.filter((l) => !l.outside && /\/(runs|inbox|connections)(\?|#|$)/.test(l.href)).slice(0, 3);

  const follow = async (l) => {
    await page.goto(recipeUrl, { waitUntil: "domcontentloaded" });
    await page.locator("main .rd-links a").first().waitFor({ timeout: 15000 });
    await lib.settle(page, 800);
    const before = record.navigations.length;
    const a = page.locator(`main a[href="${l.href.replace(/"/g, '\\"')}"]`).nth(l.nth);
    await a.scrollIntoViewIfNeeded();
    await a.click();
    await lib.settle(page, 1000);
    const statuses = record.navigations.slice(before).map((n) => n.status);
    const says = await page.evaluate(() => document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim().slice(0, 40) ?? "");
    return { ...l, landed: page.url().replace(/^https?:\/\/[^/]+/, ""), statuses, notFound: statuses.includes(404) || /^Not found\./i.test(says) };
  };

  const results = [];
  for (const l of outside) results.push(await follow(l));
  const contrast = [];
  for (const l of inside) contrast.push(await follow(l));

  const broken = results.filter((r) => r.notFound);
  const fmt = (r) => `${r.where} "${r.text}" -> ${r.landed} (${r.statuses.join(",") || "in-app"})`;
  return {
    present: broken.length > 0,
    saw:
      `${outside.length} link(s) in the recipe page are addressed outside ${basePath}; ${broken.length} of them land on "Not found": ` +
      `${broken.map(fmt).join("; ") || "none"}. ` +
      `Correctly addressed links on the same page: ${contrast.map((r) => `${fmt(r)}${r.notFound ? " NOT FOUND" : " ok"}`).join("; ") || "none found"}.`,
  };
});
