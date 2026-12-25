#!/usr/bin/env node
// With the kill switch engaged and the bridge running, the Overview's status
// line and its "System status" pane read "released" for part of every minute.
//
//   node numbers-kill-switch-shown-released-while-engaged.cjs <instance> <dashboard-url>
//
// Starting state, made with the harness: the kill switch is engaged with the
// product's own command, then released again when the check ends (also on
// failure). Nothing else is changed.
//
// Reads all three: the screen (status line, System status row and the red
// banner, sampled four times a second for 70 s), the bridge (GET /kill-switch)
// and the command (patchwork kill-switch status).
//
// Exit 1 while any sample of the screen says "released" although the bridge
// and the command both say engaged; 0 once the screen never contradicts them;
// 2 if the check could not run.
const path = require("node:path");
const N = require("../journeys/numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-kill-switch-shown-released-while-engaged.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const before = await N.bridge(instance, "GET", "/kill-switch");
  if (before.engaged === true) {
    console.error("the kill switch is already engaged on this instance; release it first");
    process.exit(2);
  }
  let present = null;
  let line = "";
  const engage = await N.cli(instance, ["kill-switch", "engage", "--reason", "audit check: numbers pass"]);
  try {
    const p = await N.openOverview(instance, base, { settleMs: 3000 });
    const samples = [];
    let shot = false;
    const dir = lib.evidenceDir() || N.evidenceDir(instance, "checks");
    const t0 = Date.now();
    while (Date.now() - t0 < 70000) {
      const s = await p.page.evaluate(() => {
        const flat = (x) => (x || "").replace(/\s+/g, " ");
        return {
          statusline: (/kill switch:\s*(\w+)/.exec(flat(document.querySelector(".td-statusline")?.innerText)) || [])[1] ?? null,
          vitals: Array.from(document.querySelectorAll(".td-kv-row")).find((r) => /kill switch/.test(r.innerText))?.querySelector("strong")?.innerText ?? null,
          banner: /kill-switch is ENGAGED/.test(document.querySelector("main")?.innerText || ""),
        };
      });
      samples.push(s);
      if (!shot && s.statusline === "released" && Date.now() - t0 > 8000) {
        shot = true;
        await lib.snap(p.page, p.record, dir, "numbers-kill-switch-says-released", "status line says released while the kill switch is engaged");
      }
      await p.page.waitForTimeout(250);
    }
    const [api, cli] = await Promise.all([N.bridge(instance, "GET", "/kill-switch"), N.cli(instance, ["kill-switch", "status"])]);
    await p.close();
    const pct = (f) => Math.round((samples.filter(f).length / samples.length) * 100);
    const released = pct((s) => s.statusline === "released");
    const vitalsReleased = pct((s) => s.vitals === "released");
    const bannerMissing = pct((s) => !s.banner);
    const cliEngaged = /ENGAGED/.test(cli.stdout);
    line = `screen, ${samples.length} samples over 70 s: status line "kill switch: released" in ${released}%, System status "released" in ${vitalsReleased}%, red banner absent in ${bannerMissing}% · bridge /kill-switch engaged=${api.engaged} · command: "${cli.stdout.trim()}" (engage said: "${engage.stdout.trim().split("\n")[0].trim()}")`;
    if (api.engaged !== true || !cliEngaged) {
      console.log(line);
      console.log("could not run: the kill switch did not stay engaged");
      present = null;
    } else present = released > 0 || vitalsReleased > 0;
  } finally {
    const rel = await N.cli(instance, ["kill-switch", "release"]);
    const after = await N.bridge(instance, "GET", "/kill-switch");
    line += ` · afterwards released again: ${after.engaged === false} (${rel.stdout.trim().split("\n")[0].trim()})`;
  }
  console.log(line);
  if (present === null) process.exit(2);
  console.log(present ? "PRESENT: the screen says released while the bridge and the command say engaged" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
