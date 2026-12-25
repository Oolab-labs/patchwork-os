#!/usr/bin/env node
// "Coming up" on the Overview prints clock times and countdowns worked out in
// the browser's own time zone. The bridge runs schedules in its configured
// zone, UTC unless someone has set one. For an operator anywhere else, the
// times on screen are not when the recipes will run.
//
//   node numbers-coming-up-times-wrong-outside-utc.cjs <instance> <dashboard-url> [zone]
//
// Starting state: any install with a scheduled recipe (a fresh one has
// daily-status at "0 8 * * *"). The check opens the Overview in a browser set
// to another zone (default America/New_York), the way an operator's own
// browser there would be. Nothing on the install is changed.
//
// Reads all three: the screen ("Coming up" rows), the bridge (GET /recipes
// nextRunAt, GET /status patchwork.timezone) and the command line (no command
// prints a next run: `patchwork recipe list` is recorded to show that).
//
// Exit 1 while a time or countdown on screen differs from the bridge's next
// run, as that browser's clock would show it, by more than two minutes; 0 when
// they agree; 2 if there is no scheduled recipe to compare.
const N = require("../journeys/numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base, zone = "America/New_York"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-coming-up-times-wrong-outside-utc.cjs <instance> <dashboard-url> [zone]");
    process.exit(2);
  }
  const p = await N.openOverview(instance, base, { tz: zone });
  const s = await N.read(p.page);
  const [recipes, status, list] = await Promise.all([N.bridge(instance, "GET", "/recipes"), N.bridge(instance, "GET", "/status"), N.cli(instance, ["recipe", "list"])]);
  const dir = lib.evidenceDir() || N.evidenceDir(instance, "checks");
  await p.page.locator('section.td-pane[data-pane-index="3"]').scrollIntoViewIfNeeded();
  await lib.snap(p.page, p.record, dir, "numbers-coming-up-other-zone", `Overview in a browser set to ${zone}`);
  await p.close();
  const key = (n) => (n || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const hhmm = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", timeZone: zone });
  const rows = [];
  for (const row of s.next.rows) {
    const r = (recipes.recipes || []).find((x) => key(x.name) === key(row.name));
    if (!r || !r.nextRunAt) continue;
    const secondsAway = Math.round((r.nextRunAt - s.at) / 1000);
    const mmss = /^(\d+):(\d\d)$/.exec(row.when);
    let offBySeconds = null;
    if (mmss) offBySeconds = Math.abs(Number(mmss[1]) * 60 + Number(mmss[2]) - secondsAway);
    else if (/^\d\d:\d\d [AP]M$/.test(row.when)) offBySeconds = row.when === hhmm(r.nextRunAt) ? 0 : Number.POSITIVE_INFINITY;
    else continue; // schedule text, no time claimed
    rows.push({ name: row.name, screen: row.when, bridge: `${new Date(r.nextRunAt).toISOString().slice(0, 16)}Z = ${hhmm(r.nextRunAt)} there, ${Math.floor(secondsAway / 3600)}h ${Math.floor((secondsAway % 3600) / 60)}m away`, wrong: offBySeconds > 120 });
  }
  if (rows.length === 0) {
    console.log("no scheduled recipe with a time on screen to compare");
    process.exit(2);
  }
  const printsNextRun = /next/i.test(list.stdout);
  console.log(
    `browser zone ${s.timeZone}, its clock ${s.statusline.clock} · screen "Coming up": ${rows.map((r) => `${r.name} ${r.screen}`).join("; ")} · bridge: schedules run in ${status.patchwork?.timezone} (${status.patchwork?.timezoneSource}); ${rows.map((r) => `${r.name} ${r.bridge}`).join("; ")} · command: \`patchwork recipe list\` ${printsNextRun ? "mentions a next run" : "prints no next run (columns: Name, Trigger, Status, Description)"}`,
  );
  const wrong = rows.filter((r) => r.wrong);
  console.log(wrong.length ? `PRESENT: ${wrong.length} of ${rows.length} times on screen are not when the bridge will run the recipe` : "ABSENT");
  process.exit(wrong.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
