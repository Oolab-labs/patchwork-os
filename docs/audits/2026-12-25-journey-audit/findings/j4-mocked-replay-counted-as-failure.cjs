#!/usr/bin/env node
// "Replay (mocked)" on a failed run is counted as one more failed run and one
// more halt on the landing page, in the runs list, in the sidebar badge and by
// `patchwork halts`, although the replay runs nothing.
//
//   node j4-mocked-replay-counted-as-failure.cjs <instance> <dashboard-url>
//
// Starting state: a failed run of report-check (made with
// `harness/seed.sh <instance> failure` when there is none) and one mocked
// replay of it. When the run log holds no replay yet, the check makes one by
// pressing "Replay (mocked)" on the run page. It does not add a second.
//
// Exit 1 while the failure counts on screen and on the command line include
// the replay; 0 once they count only runs that really ran.
const J = require("../journeys/j4-advanced-lib.cjs");

const tally = (instance) => {
  const c = J.bridgeCounts(instance);
  const errors = c.errorRows.filter((r) => Date.now() - Date.parse(r.startedAt) < 86400000);
  return { all: errors.length, replays: errors.filter((r) => r.replay).length, real: errors.filter((r) => !r.replay).length };
};

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-mocked-replay-counted-as-failure.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  J.ensureFailedRun(instance);
  let t = tally(instance);
  const p = await J.openLanding(instance, base);
  const { page, record } = p;
  let pressed = false;
  let banner = null;
  if (t.replays === 0) {
    await J.openFailedRunPage(page, "report-check");
    await page.getByRole("button", { name: "Replay (mocked)" }).click();
    await page.getByText("Replay this run?").waitFor({ timeout: 10000 });
    await page.getByText("Replay this run?").locator("xpath=..").getByRole("button", { name: "Replay (mocked)" }).click();
    await page.getByText(/Replayed as run #\d+|Replay/).first().waitFor({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    banner = await page.evaluate(() => Array.from(document.querySelectorAll('[role="status"]')).find((x) => /Replay/.test(x.innerText))?.innerText ?? null);
    pressed = true;
    t = tally(instance);
    await page.locator("aside.app-sidebar").getByRole("link", { name: "Overview" }).click();
  }
  await p.attention.locator(".td-attention-item, .td-empty-line").first().waitFor({ timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(11000); // two polls of the Overview
  const o = await page.evaluate(J.readOverviewInPage);
  const dir = J.evidenceDir(instance, "checks");
  await J.lib.snap(page, record, dir, "mocked-replay-counted-as-failure", "landing page with a mocked replay in the run log");
  const status = o.statusline.join(" | ");
  const errOnScreen = Number(/·\s*(\d+)\s*err/.exec(status)?.[1] ?? NaN);
  const haltsOnScreen = Number(/halts:\s*(\d+)/.exec(status)?.[1] ?? NaN);
  await page.locator("aside.app-sidebar").getByRole("link", { name: /^Runs/ }).click();
  await page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 });
  await J.lib.settle(page, 800);
  const rows = (await page.evaluate(J.readRunsListInPage)).rows.filter((r) => r.status === "error");
  const rowsSayingReplay = rows.filter((r) => /\breplay\b/i.test(`${r.text} ${r.ariaLabel}`)).length;
  await p.close();
  const cli = J.cliHalts(instance, ["--window", "24h"]);
  console.log(
    `bridge, last 24h: ${t.real} failed run(s) that really ran + ${t.replays} mocked replay(s)${pressed ? ` (replay made now: "${banner}")` : ""} · landing: "${errOnScreen} err", "halts: ${haltsOnScreen}" · patchwork halts --window 24h: Total ${cli.total}`,
  );
  console.log(`runs list: ${rows.length} error row(s), ${rowsSayingReplay} of them marked as a replay in words`);
  if (t.replays === 0) {
    console.log("no mocked replay could be made, so nothing was compared");
    process.exit(2);
  }
  const present = errOnScreen === t.all || haltsOnScreen >= t.all || cli.total >= t.all;
  console.log(present ? "PRESENT: the mocked replay is counted as a failure" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
