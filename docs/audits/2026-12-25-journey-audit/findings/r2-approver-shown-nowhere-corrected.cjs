// Corrected check for V29. The original reads each page as it loads and never
// opens a row. This one also opens the approval's row on Traces (flat and tree
// use the same expand button) and then its "actor" line, and reports, per
// place, whether the name of the recorded approver is on screen.
//   node corrected-check.cjs <instance> <dashboard-url>
// Exit 1 while the request's own page does not name the approver; 0 once it does; 2 could not run.
// Whether Traces shows it (collapsed / row opened / "actor" opened) is printed either way.
const fs = require("fs"), path = require("path");
const lib = require(__dirname + "/../harness/lib.cjs");
(async () => {
  const [i, base] = process.argv.slice(2);
  const rows = fs.readFileSync(path.join(lib.homeDir(i), ".patchwork/approval_log.jsonl"), "utf8").split("\n").filter(Boolean).map(JSON.parse);
  const a = rows.filter((r) => r.kind === "attribution").pop();
  if (!a) { console.log("no attribution row"); process.exit(2); }
  const pw = fs.readFileSync(path.join(lib.auditRoot(), "work/member-password"), "utf8").trim();
  const p = await lib.openProfile("desktop", { storage: { "patchwork.navMode": "advanced" } });
  const { page } = p;
  await page.goto(base);
  await page.getByLabel(/member/i).first().fill("dana");
  await page.getByLabel(/password/i).last().fill(pw);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.includes("/login"));
  const seen = () => page.evaluate((n) => (document.querySelector("main")?.innerText ?? "").includes(n), a.actor.displayName);
  await page.goto(`${base}/approvals/${a.callId}`); await lib.settle(page, 3000);
  const own = await seen();
  await page.goto(base); await lib.settle(page, 2000);
  await page.locator('aside.app-sidebar a[href="/dashboard/traces"]').first().click(); await lib.settle(page, 4000);
  const collapsed = await seen();
  await page.locator("main .traces-expand-btn").first().click(); await page.waitForTimeout(800);
  const opened = await seen();
  const words = (await page.evaluate(() => document.querySelector(".traces-detail-panel")?.innerText ?? "")).replace(/\s+/g, " ").slice(0, 260);
  const actor = page.locator("main summary", { hasText: "actor" }).first();
  let actorOpen = false;
  if (await actor.count()) { await actor.click(); await page.waitForTimeout(500); actorOpen = await seen(); }
  if (lib.evidenceDir()) await lib.snap(page, p.record, lib.evidenceDir(), "traces-actor-opened", "");
  await p.close();
  console.log(`approver's name on: the request's own page ${own}; Traces as it loads ${collapsed}; Traces with the row opened ${opened}; with its "actor" line opened too ${actorOpen}`);
  console.log(`opened row reads: "${words}"`);
  console.log(own ? "ABSENT" : actorOpen ? "PRESENT (narrower): the request's own page does not name the approver; only Traces > row > actor does" : "PRESENT");
  process.exit(own ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
