#!/usr/bin/env node
// `patchwork halts` (no flags) prints "Halts — since 6pm yesterday". Once the
// operator's clock has passed 18:00 it counts only since 6pm TODAY, so a run
// that halted that afternoon is missing from a total whose label includes it,
// while the Overview's "halts:" still shows it.
//
//   node numbers-halts-command-says-since-6pm-yesterday.cjs <instance> <dashboard-url>
//
// Starting state: at least one halt in the last 24 hours (made with
// `harness/seed.sh <instance> failure` when there is none; about five minutes).
// The check then runs the command and the browser in the time zone where it is
// 18-something right now, which is the operator's evening. The bridge is not
// touched and nothing is changed.
//
// Reads all three: the screen (Overview "halts: N"), the bridge (halt summary
// for 24 hours, and for the window the label names: since 18:00 the previous
// day in that zone) and the command (`patchwork halts`, and with --window 24h).
//
// Exit 1 while the command's total under "since 6pm yesterday" is not the
// bridge's total for that window; 0 when they agree; 2 if it cannot be shown
// now (every halt is younger than the minutes since 18:00 in that zone).
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const N = require("../journeys/numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-halts-command-says-since-6pm-yesterday.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  let h24 = await N.bridge(instance, "GET", "/runs/halt-summary?sinceMs=86400000");
  let seeded = false;
  if (!h24.total) {
    spawnSync(path.join(N.HARNESS, "seed.sh"), [instance, "failure"], { encoding: "utf8", env: process.env, timeout: 900000 });
    seeded = true;
    h24 = await N.bridge(instance, "GET", "/runs/halt-summary?sinceMs=86400000");
  }
  // The zone in which the clock reads 18:mm now.
  const now = new Date();
  const off = (18 - now.getUTCHours() + 24) % 24; // hours east of UTC
  const zone = off === 0 ? "Etc/UTC" : off <= 14 ? `Etc/GMT-${off}` : `Etc/GMT+${24 - off}`;
  const sinceSixTodayMs = (now.getUTCMinutes() * 60 + now.getUTCSeconds()) * 1000 + now.getUTCMilliseconds();
  const labelWindowMs = sinceSixTodayMs + N.DAY; // since 18:00 yesterday there

  const p = await N.openOverview(instance, base, { tz: zone });
  const s = await N.read(p.page);
  const [apiLabel, apiToday, cliDefault, cli24] = await Promise.all([
    N.bridge(instance, "GET", `/runs/halt-summary?sinceMs=${labelWindowMs}`),
    N.bridge(instance, "GET", `/runs/halt-summary?sinceMs=${sinceSixTodayMs}`),
    N.cli(instance, ["halts"], `TZ=${zone}`),
    N.cli(instance, ["halts", "--window", "24h"], `TZ=${zone}`),
  ]);
  const dir = lib.evidenceDir() || N.evidenceDir(instance, "checks");
  await lib.snap(p.page, p.record, dir, "numbers-halts-evening", `Overview with the browser clock at ${s.statusline.clock} (${zone})`);
  await p.close();
  const label = (/^Halts\s+—\s+(.+)$/m.exec(cliDefault.stdout) || [])[1]?.trim() ?? null;
  const total = N.num(/^Total:\s*(\d+)/m, cliDefault.stdout);
  const total24 = N.num(/^Total:\s*(\d+)/m, cli24.stdout);
  const localTime = now.toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
  console.log(
    `operator's clock ${localTime} (${zone}) · screen: "halts: ${s.statusline.halts}" · bridge: 24 h = ${h24.total}; since 18:00 yesterday there = ${apiLabel.total}; since 18:00 today there (${Math.round(sinceSixTodayMs / 60000)} min) = ${apiToday.total} · command: \`patchwork halts\` → "Halts — ${label}" Total: ${total}; \`--window 24h\` → Total: ${total24}${seeded ? " · (the check made the failed run)" : ""}`,
  );
  if (apiLabel.total === apiToday.total) {
    console.log(`cannot be shown at this minute: no halt lies between 18:00 yesterday and 18:00 today in ${zone}`);
    process.exit(2);
  }
  const present = /6pm yesterday/.test(label || "") && total !== apiLabel.total;
  console.log(present ? `PRESENT: the command says ${total} "since 6pm yesterday"; the bridge has ${apiLabel.total} in that window and the screen shows ${s.statusline.halts}` : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
