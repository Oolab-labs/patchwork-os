#!/usr/bin/env node
// "tool calls · 24h" in the Overview's System status pane is not the number of
// tool calls in the last 24 hours. It is the number of tool entries among the
// newest 200 entries of the log the bridge has kept since it last started, so
// it stops below 200, goes DOWN as other activity arrives, and reads 0 after
// any bridge restart. "N events in the last 24h" under it has the same limits.
//
//   node numbers-tool-calls-24h-is-not-24h.cjs <instance> <dashboard-url>
//
// Starting state: any install whose bridge has logged tool calls. When the
// screen and the logs still agree (a bridge that has never restarted and has
// logged under 200 entries), the check has an agent make 210 read-only tool
// calls through the harness, which changes nothing but the activity log.
//
// Reads all three: the screen ("tool calls · 24h"), the bridge (GET
// /activity?last=500, which is what the page reads, and GET
// /analytics?windowHours=24) and the install's own record: the tool calls the
// bridge wrote to its activity log files in the last 24 hours. No command
// prints this number.
//
// Exit 1 while the screen's number is not the number of tool calls the bridge
// logged in the last 24 hours; 0 when it is; 2 if the check could not run.
const path = require("node:path");
const N = require("../journeys/numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-tool-calls-24h-is-not-24h.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const p = await N.openOverview(instance, base);
  let s = await N.read(p.page);
  let disk = N.activityFilesOnDisk(instance);
  let made = "";
  if (s.vitals.toolCalls === disk.toolIn24hAllFiles) {
    const burst = await N.run("node", [path.join(__dirname, "..", "journeys", "numbers-seed.cjs"), instance, "agent-burst", "5", "42"]);
    made = burst.stdout.trim();
    await p.page.waitForTimeout(8000); // one full poll
    s = await N.read(p.page);
    disk = N.activityFilesOnDisk(instance);
  }
  const api = await N.apiSnapshot(instance);
  const dir = lib.evidenceDir() || N.evidenceDir(instance, "checks");
  await p.page.locator('section.td-pane[data-pane-index="5"]').scrollIntoViewIfNeeded();
  await lib.snap(p.page, p.record, dir, "numbers-tool-calls-24h", "System status pane");
  await p.close();
  if (s.vitals.toolCalls === null) {
    console.log("could not run: the tool-calls row is not on screen");
    process.exit(2);
  }
  console.log(
    `screen: "tool calls · 24h ${s.vitals.toolCalls}"${s.vitals.heatmapText ? `, "${s.vitals.heatmapText}"` : ", no events line"} · bridge: /activity?last=500 returned ${api.activity.returned} entries (${api.activity.tool} tool calls, oldest ${api.activity.oldest ?? "none"}); /analytics?windowHours=24 counts ${api.analytics24hToolCalls} · the bridge's log files for this install, last 24 h: ${disk.toolIn24hAllFiles} tool calls (${disk.files.map((f) => `${f.file}: ${f.toolIn24h}`).join(", ")}) · command: none prints it${made ? ` · (the check made this state: ${made})` : ""}`,
  );
  const present = s.vitals.toolCalls !== disk.toolIn24hAllFiles;
  console.log(present ? `PRESENT: the screen says ${s.vitals.toolCalls} tool calls in 24 h; the bridge logged ${disk.toolIn24hAllFiles}` : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
