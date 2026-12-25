#!/usr/bin/env node
// Typing `patchwork` alone prints a terminal dashboard. Four of its numbers
// disagree with the web Overview and with the bridge for the same install:
// finished runs are also listed as "⟳ running", inbox notes are headed
// "pending approval", every recipe file counts as "active", and the version
// is not the installed one.
//
//   node numbers-terminal-dashboard-disagrees-with-overview.cjs <instance> <dashboard-url>
//
// Starting state: at least one finished run and one inbox note (made with
// `harness/seed.sh <instance> first-run` when there is none). Nothing else is
// changed.
//
// Reads all three: the screen (Overview: runs in progress, "approvals: N",
// "· a/b on", the sidebar's version slot), the bridge (GET /runs, /approvals,
// /recipes, /inbox) and the commands (`patchwork` with its output piped, and
// `patchwork --version`).
//
// Exit 1 while the terminal lists a run as running that the bridge does not,
// or heads the inbox with a count of pending approvals that is not the
// bridge's; 0 when both agree; 2 if the check could not run.
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const N = require("../journeys/numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-terminal-dashboard-disagrees-with-overview.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  let api = await N.apiSnapshot(instance);
  let seeded = false;
  if (api.runs500Rows === 0 || api.inboxCount === 0) {
    spawnSync(path.join(N.HARNESS, "seed.sh"), [instance, "first-run"], { encoding: "utf8", env: process.env, timeout: 600000 });
    seeded = true;
  }
  const p = await N.openOverview(instance, base);
  const s = await N.read(p.page);
  const [apiNow, cli] = await Promise.all([N.apiSnapshot(instance), N.cliSnapshot(instance)]);
  api = apiNow;
  const dir = lib.evidenceDir() || N.evidenceDir(instance, "checks");
  await lib.snap(p.page, p.record, dir, "numbers-terminal-vs-overview", "Overview at the moment the terminal dashboard was printed");
  await p.close();
  const screenRunning = Number((/(\d+) running/.exec(s.attention.wire || "") || [0, 0])[1]);
  const apiRunning = api.runRows.filter((r) => r.status === "running").length;
  const t = cli.terminal;
  console.log(
    `screen: ${screenRunning} running ("${s.attention.wire}"), "approvals: ${s.statusline.approvals}", "· ${s.fleet.on}/${s.fleet.total} on", sidebar version slot "${s.sidebar.bridgeVersionSlot}" · bridge: ${apiRunning} running, ${api.approvalsCount} waiting for approval, ${api.recipesEnabled} of ${api.recipesTotal} recipes enabled, ${api.inboxCount} inbox notes, no version in /status · command: "${t.header}"; "${t.recentHeading}" prints ${t.recentLines.length} lines, ${t.recentRunning} of them "⟳ running"; "${t.inboxHeading}"; \`patchwork --version\` → "${cli.version.text}"${seeded ? " · (the check made the first run)" : ""}`,
  );
  if (t.recentLines.length === 0 || t.inboxCount === null) {
    console.log("could not run: the terminal dashboard printed no runs or no inbox heading");
    process.exit(2);
  }
  const runningWrong = t.recentRunning !== apiRunning;
  const approvalsWrong = t.inboxCount !== api.approvalsCount;
  const present = runningWrong || approvalsWrong;
  console.log(
    present
      ? `PRESENT: ${runningWrong ? `terminal shows ${t.recentRunning} run(s) running, bridge and screen ${apiRunning}` : ""}${runningWrong && approvalsWrong ? "; " : ""}${approvalsWrong ? `terminal says ${t.inboxCount} pending approval, bridge and screen ${api.approvalsCount}` : ""}`
      : "ABSENT",
  );
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
