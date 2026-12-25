#!/usr/bin/env node
// Journey 1 (independent re-run), browser half: type the address the README
// gives, sign in with the password `init` printed, and record what the first
// dashboard page shows a newcomer about their own install.
//
//   node j1-rerun-01-sign-in.cjs <instance> <dashboard-url> [label] [wait-seconds]
//
// <dashboard-url> is what the person types: the README says http://localhost:3200.
// [label] names this pass in the evidence directory (default "signin").
// [wait-seconds] is how long to keep watching the landing page (default 45).
//
// Nothing is pre-set in the browser profile. The password is read from the
// install's own .env by the harness and is never printed or recorded.
const path = require("node:path");
const lib = require("../harness/lib.cjs");

const [instance, base, label = "signin", waitArg = "45"] = process.argv.slice(2);
if (!instance || !base) {
  console.error(
    "usage: node j1-rerun-01-sign-in.cjs <instance> <dashboard-url> [label] [wait-seconds]",
  );
  process.exit(2);
}
const waitSeconds = Number(waitArg);
const outDir = path.join(lib.auditRoot(), "evidence", "j1-rerun");

async function visibleText(page) {
  return page.evaluate(() => (document.body ? document.body.innerText : ""));
}

async function walk(size) {
  // No Playwright trace on purpose: a trace stores every value typed, and the
  // one value typed here is the install's password.
  const { page, record, close } = await lib.openProfile(size, { scale: 1 });
  const out = { size, typed: base, events: [] };
  const note = (what, extra = {}) =>
    out.events.push({ at: new Date().toISOString(), what, ...extra });
  try {
    // 1. Type the address.
    const response = await page.goto(base, { waitUntil: "domcontentloaded" });
    note("typed the address", { status: response?.status(), landedOn: page.url() });
    await lib.snap(page, record, outDir, `${label}-1-address`, "typed the address");

    if (!page.url().includes("/login")) {
      out.reachedLogin = false;
      out.firstPageText = (await visibleText(page)).slice(0, 600);
      note("no sign-in page was offered");
      return { out, record };
    }
    out.reachedLogin = true;
    out.loginText = (await visibleText(page)).slice(0, 600);

    // 2. Type the password init printed, and press Sign in.
    await page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
    const t0 = Date.now();
    await Promise.all([
      page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 }),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    note("pressed Sign in", { landedOn: page.url(), ms: Date.now() - t0 });

    // 3. First paint, before the page has asked the bridge anything.
    await lib.snap(page, record, outDir, `${label}-2-first-paint`, "first paint after sign-in");
    out.firstPaintText = (await visibleText(page)).slice(0, 1500);

    // 4. Settled.
    await lib.settle(page, 2500);
    await lib.snap(page, record, outDir, `${label}-3-settled`, "landing page, settled");
    out.settledUrl = page.url();
    out.settledTitle = await page.title();
    out.settledText = (await visibleText(page)).slice(0, 4000);

    // 5. Keep watching: the page refreshes on timers.
    const samples = [];
    const until = Date.now() + waitSeconds * 1000;
    while (Date.now() < until) {
      await page.waitForTimeout(5000);
      const text = await visibleText(page);
      samples.push({
        secondsAfterSettle: Math.round((Date.now() - (until - waitSeconds * 1000)) / 1000),
        offlineWords: /offline|unreachable|not running|can't reach|cannot reach|disconnected/i.test(text),
        head: text.slice(0, 200).replace(/\s+/g, " "),
      });
    }
    out.samples = samples;
    await lib.snap(page, record, outDir, `${label}-4-after-${waitSeconds}s`, `landing page after ${waitSeconds}s`);
    out.finalText = (await visibleText(page)).slice(0, 4000);
    // The whole page, for reading what is below the first screen.
    await page.screenshot({
      path: path.join(outDir, `${label}-5-full-page-${size}.png`),
      fullPage: true,
    });
    return { out, record };
  } finally {
    await close();
  }
}

(async () => {
  const result = { instance, base, label, waitSeconds, runs: [] };
  for (const size of ["desktop", "phone"]) {
    const { out, record } = await walk(size);
    result.runs.push({ ...out, navigations: record.navigations, consoleErrors: record.consoleErrors.slice(0, 30), failed: record.failed.slice(0, 40), steps: record.steps });
  }
  const file = path.join(outDir, `${label}.json`);
  lib.writeResult(file, result);
  for (const r of result.runs) {
    console.log(`${r.size}: login offered=${r.reachedLogin}; landed on ${r.settledUrl ?? "(no landing)"}`);
  }
  console.log(`record: ${file}`);
})().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
