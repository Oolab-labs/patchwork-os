#!/usr/bin/env node
// Journey 1 (independent re-run), side probe: what a reader gets if they obey
// the warning `npm start` prints
//   ⚠ "next start" does not work with "output: standalone" configuration.
//     Use "node .next/standalone/server.js" instead.
// The caller starts that server; this script opens the address it announced,
// tries to sign in as a person would, and records what happened.
//
//   node j1-rerun-02-obey-start-warning.cjs <instance> <url-the-server-announced> [label]
const path = require("node:path");
const lib = require("../harness/lib.cjs");

const [instance, base, label = "probe-standalone"] = process.argv.slice(2);
if (!instance || !base) {
  console.error("usage: node j1-rerun-02-obey-start-warning.cjs <instance> <url> [label]");
  process.exit(2);
}
const outDir = path.join(lib.auditRoot(), "evidence", "j1-rerun");

(async () => {
  const { page, record, close } = await lib.openProfile("desktop", { scale: 1 });
  const out = { instance, base, label };
  try {
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await lib.settle(page, 1000);
    out.landedOn = page.url();
    await lib.snap(page, record, outDir, `${label}-1-open`, "opened the announced address");
    out.stylesheetsApplied = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    if (page.url().includes("/login")) {
      await page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
      const button = page.getByRole("button", { name: "Sign in" });
      out.signInButtonDisabled = await button.isDisabled();
      if (!out.signInButtonDisabled) await button.click();
      try {
        await page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 10000 });
        out.signedIn = true;
      } catch {
        out.signedIn = false;
      }
      await lib.settle(page, 1500);
      out.afterSignIn = page.url().replace(/password=[^&]*/g, "password=<hidden>");
      await lib.snap(page, record, outDir, `${label}-2-after-sign-in`, "after pressing Sign in");
      out.textAfter = (
        await page.evaluate(() => (document.body ? document.body.innerText : ""))
      ).slice(0, 600);
    }
    const failed = {};
    for (const f of record.failed) {
      const key = `${f.status ?? f.error} ${f.url.replace(/[0-9a-f]{8,}/g, "*").replace(/\?.*$/, "")}`;
      failed[key] = (failed[key] ?? 0) + 1;
    }
    out.failedRequests = failed;
    out.failedTotal = record.failed.length;
    out.steps = record.steps.map((s) => ({ ...s, url: s.url.replace(/password=[^&]*/g, "password=<hidden>") }));
  } finally {
    await close();
  }
  const file = path.join(outDir, `${label}.json`);
  lib.writeResult(file, out);
  console.log(
    `opened ${out.landedOn}; body background ${out.stylesheetsApplied}; sign-in button disabled: ${out.signInButtonDisabled}; signed in: ${out.signedIn}; failed requests: ${out.failedTotal}`,
  );
  console.log(`record: ${file}`);
})().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
