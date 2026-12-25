#!/usr/bin/env node
// Finding check: the Overview (where a newcomer's first visit lands) offers
// Approve and Deny for a waiting request without naming what it acts on, and
// the confirmation box that follows does not name it either.
//
//   node j3s-overview-approve-without-target.cjs <instance> <dashboard-url>
//
// Exit 1 while neither the Overview row nor its confirmation names the file.
// Exit 0 when either does (or when the Overview no longer offers Approve).
const h = require("../journeys/j3-simple-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3s-overview-approve-without-target.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  await h.seedOne(instance);
  const { page, close } = await h.openProfile("desktop");
  let code = 2;
  try {
    const dialogs = [];
    page.on("dialog", async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });
    await h.signIn(page, base, instance);
    await h.settle(page, 2500);
    const rows = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".td-today-row, .td-attention-item"))
        .filter((r) => Array.from(r.querySelectorAll("button")).some((b) => /^Approve$/.test(b.textContent.trim())))
        .map((r) => r.innerText.replace(/\s+/g, " ").trim()),
    );
    if (rows.length === 0) {
      console.log(`Overview (${page.url()}) offers no Approve button for the waiting request`);
      code = 0;
    } else {
      const rowNames = rows.some((r) => /old-draft\.md/.test(r));
      await page.locator(".td-today-row").first().getByRole("button", { name: "Approve" }).click();
      await page.waitForTimeout(1500);
      const dialogNames = dialogs.some((d) => /old-draft\.md/.test(d));
      const t = h.truth(instance);
      console.log(`Overview rows with an Approve button: ${JSON.stringify(rows)} | names the file: ${rowNames ? "yes" : "no"}`);
      console.log(
        `pressing Approve asks: ${dialogs.length ? JSON.stringify(dialogs) : "nothing"} | names the file: ${dialogNames ? "yes" : "no"} (dismissed; file still exists: ${t.fileExists})`,
      );
      code = rowNames || dialogNames ? 0 : 1;
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  await close();
  process.exit(code);
})();
