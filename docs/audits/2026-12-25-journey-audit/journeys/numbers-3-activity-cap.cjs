#!/usr/bin/env node
// Numbers pass, flag 4: "tool calls · 24h" and "N events in the last 24h".
//
//   node numbers-3-activity-cap.cjs <instance> <dashboard-url> [sessions] [calls-per-session]
//
// With the Overview open, an agent makes read-only tool calls (default 5
// sessions × 50 calls, under the bridge's 60-a-minute limit per session), then
// one recipe run is started. After each step the screen, the bridge's API and
// the bridge's own log files are read together.
//
// CHANGES THE INSTALL: adds activity entries and one run of report-check.
// Writes activity-cap.json and screenshots under
// $AUDIT_ROOT/evidence/numbers/<instance>/activity-cap/.
const path = require("node:path");
const N = require("./numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base, sessions = "5", calls = "50"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-3-activity-cap.cjs <instance> <dashboard-url> [sessions] [calls-per-session]");
    process.exit(2);
  }
  const dir = N.evidenceDir(instance, "activity-cap");
  const out = { instance, startedAt: new Date().toISOString(), readings: [] };
  const p = await N.openOverview(instance, base);
  const { page, record } = p;
  const reading = async (label) => {
    await page.waitForTimeout(7000); // one full 5 s poll
    const [s, api] = await Promise.all([N.read(page), N.apiSnapshot(instance)]);
    const disk = N.activityFilesOnDisk(instance);
    const r = {
      label,
      at: new Date().toISOString(),
      screen: { toolCalls24h: s.vitals.toolCalls, eventsInLast24h: s.vitals.heatmapCount, plumbing: s.tail.plumbing, sessions: s.vitals.sessions, sessionsRow: s.vitals.rows.sessions?.text, rateBudget: s.vitals.rateBudget, okErr: s.statusline.runsText, halts: s.statusline.halts },
      api: { activityReturned: api.activity.returned, activityCount: api.activity.count, toolEntries: api.activity.tool, analytics24hToolCalls: api.analytics24hToolCalls, nonNoiseIn24h: api.activity.nonNoiseIn24h, oldestEntry: api.activity.oldest },
      disk: { toolCallsIn24h: disk.toolIn24hAllFiles, files: disk.files.map((f) => ({ file: f.file, lines: f.lines, tool: f.toolIn24h })) },
    };
    out.readings.push(r);
    await page.locator('section.td-pane[data-pane-index="5"]').scrollIntoViewIfNeeded();
    await lib.snap(page, record, dir, label, label);
    console.log(`${label}: screen "tool calls · 24h" ${r.screen.toolCalls24h}, "${r.screen.eventsInLast24h} events in the last 24h" · API /activity returned ${r.api.activityReturned} (${r.api.toolEntries} tool), /analytics 24h ${r.api.analytics24hToolCalls} · log files: ${r.disk.toolCallsIn24h} tool calls in 24 h`);
    return r;
  };
  try {
    await reading("1-before");
    const burst = await N.run("node", [path.join(__dirname, "numbers-seed.cjs"), instance, "agent-burst", sessions, calls]);
    out.burst = burst.stdout.trim();
    console.log(out.burst);
    await reading("2-after-agent-tool-calls");
    const runOne = await N.run("node", [path.join(__dirname, "numbers-seed.cjs"), instance, "run", "report-check", "30"]);
    out.run = runOne.stdout.trim();
    console.log(out.run);
    await reading("3-after-one-more-recipe-run");
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e).slice(0, 1200);
    console.log(out.error);
  }
  await p.close();
  lib.writeResult(path.join(dir, "activity-cap.json"), out);
  console.log(`evidence: ${path.join(dir, "activity-cap.json")}`);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
