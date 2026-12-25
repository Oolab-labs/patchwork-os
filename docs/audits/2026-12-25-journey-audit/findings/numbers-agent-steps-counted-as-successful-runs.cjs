#!/usr/bin/env node
// Every agent step is logged as a row of its own, and the Overview counts
// those rows as runs: "runs 24h: N ok" is higher than the number of recipe
// runs that succeeded, and a recipe whose every run failed after its agent
// step shows a success share of 50% or more in "Your automations".
//
//   node numbers-agent-steps-counted-as-successful-runs.cjs <instance> <dashboard-url>
//
// Starting state, made with the harness when missing: the fixture recipe
// audit-agent-then-fail (one agent step, then a read of a file that is not
// there) installed through the bridge, with one run in the last 24 hours.
// That run fails; nothing is written.
//
// Reads all three: the screen (status line "ok", the fixture's row in "Your
// automations"), the bridge (GET /runs) and the command line (the terminal
// dashboard's recent lines; no command prints a count of runs).
//
// Exit 1 while the screen's "ok" is not the number of recipe runs that
// finished clean, or the fixture's percentage is not the share of its runs
// that succeeded; 0 once both agree; 2 if the check could not run.
const path = require("node:path");
const N = require("../journeys/numbers-lib.cjs");
const { lib } = N;

const FIXTURE = "audit-agent-then-fail";

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-agent-steps-counted-as-successful-runs.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const seed = (...args) => N.run("node", [path.join(__dirname, "..", "journeys", "numbers-seed.cjs"), instance, ...args]);
  const fixtureRows = async () => ((await N.bridge(instance, "GET", "/runs?limit=500")).runs || []).filter((r) => (r.recipeName || "").replace(/:agent$/, "") === FIXTURE && Date.now() - r.startedAt < N.DAY);
  let created = false;
  if (!((await N.bridge(instance, "GET", "/recipes")).recipes || []).some((r) => r.name === FIXTURE)) {
    await seed("install", FIXTURE);
    created = true;
  }
  if (!(await fixtureRows()).some((r) => r.recipeName === FIXTURE && r.status === "error")) {
    await seed("run", FIXTURE, "60");
    created = true;
  }
  const p = await N.openOverview(instance, base);
  const s = await N.read(p.page);
  const [runs, term] = await Promise.all([N.bridge(instance, "GET", "/runs"), N.cliTerminalDashboard(instance)]);
  const dir = lib.evidenceDir() || N.evidenceDir(instance, "checks");
  await lib.snap(p.page, p.record, dir, "numbers-agent-steps-counted", "Overview with a recipe whose only run failed after its agent step");
  await p.close();
  const rows = (runs.runs || []).filter((r) => s.at - r.startedAt < N.DAY);
  const agentRows = rows.filter((r) => /:agent$/.test(r.recipeName));
  const recipeRuns = rows.filter((r) => !/:agent$/.test(r.recipeName));
  const cleanRecipeRuns = recipeRuns.filter((r) => r.status === "done" && !r.hadStepErrors).length;
  const mine = rows.filter((r) => (r.recipeName || "").replace(/:agent$/, "") === FIXTURE);
  const myRuns = mine.filter((r) => r.recipeName === FIXTURE);
  const myOk = myRuns.filter((r) => r.status === "done").length;
  const realPct = myRuns.length ? Math.round((myOk / myRuns.length) * 100) : null;
  const fleetRow = s.fleet.rows.find((r) => (r.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "") === FIXTURE.replace(/-/g, ""));
  const termLines = term.stdout.split("\n").filter((l) => l.includes(FIXTURE)).map((l) => l.replace(/\s+/g, " ").trim().replace(/ →.*$/, ""));
  console.log(
    `screen: "${s.statusline.runsText}"; "Your automations": ${fleetRow ? `${fleetRow.name} ${fleetRow.pct}%` : "(fixture row not among the six listed)"} · bridge /runs, last 24 h: ${rows.length} rows = ${recipeRuns.length} recipe runs + ${agentRows.length} agent-step rows; recipe runs that finished clean: ${cleanRecipeRuns}; ${FIXTURE}: ${myRuns.length} run(s), ${myOk} succeeded (${realPct}%), plus ${mine.length - myRuns.length} agent-step row(s) marked done · command: no count of runs; terminal dashboard lists ${termLines.length ? termLines.map((l) => `"${l}"`).join(", ") : "none of them among its last ten lines"}${created ? " · (the check made this state)" : ""}`,
  );
  if (agentRows.length === 0) {
    console.log("could not run: no agent-step row in the last 24 hours");
    process.exit(2);
  }
  const okWrong = s.statusline.ok !== cleanRecipeRuns;
  const pctWrong = fleetRow && typeof fleetRow.pct === "number" && fleetRow.pct !== realPct;
  const present = okWrong || Boolean(pctWrong);
  console.log(present ? `PRESENT: ${okWrong ? `"${s.statusline.ok} ok" for ${cleanRecipeRuns} clean recipe runs` : ""}${okWrong && pctWrong ? "; " : ""}${pctWrong ? `${fleetRow.pct}% shown for a recipe with ${myOk} of ${myRuns.length} runs succeeded` : ""}` : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
