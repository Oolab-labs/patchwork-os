#!/usr/bin/env node
// Numbers pass, flags 8 and 9: the "Coming up" countdown of a recipe scheduled
// every N minutes, and the recipe counts after one recipe is switched off.
//
//   node numbers-5-countdown.cjs <instance> <dashboard-url>
//
// Installs the audit-every-45 fixture (cron "*/45 * * * *", one file read, no
// writes), watches its "Coming up" row for 40 s against the bridge's own next
// run time, then switches the recipe off and compares the recipe counts on the
// screen, in the API and in the two commands. Leaves the recipe installed and
// off (remove it with: numbers-seed.cjs <instance> remove audit-every-45).
//
// Writes countdown.json and screenshots under
// $AUDIT_ROOT/evidence/numbers/<instance>/countdown/.
const path = require("node:path");
const N = require("./numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-5-countdown.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = N.evidenceDir(instance, "countdown");
  const out = { instance, startedAt: new Date().toISOString(), samples: [] };
  const seed = (...args) => N.run("node", [path.join(__dirname, "numbers-seed.cjs"), instance, ...args]);
  out.install = (await seed("install", "audit-every-45")).stdout.trim();
  out.enable = (await seed("enable", "audit-every-45")).stdout.trim();
  const p = await N.openOverview(instance, base);
  const { page, record } = p;
  try {
    for (let i = 0; i < 9; i++) {
      const [s, recipes] = await Promise.all([N.read(page), N.bridge(instance, "GET", "/recipes")]);
      const row = s.next.rows.find((r) => /Audit Every 45/i.test(r.name || ""));
      const api = (recipes.recipes || []).find((r) => r.name === "audit-every-45");
      const secs = api?.nextRunAt ? Math.round((api.nextRunAt - Date.now()) / 1000) : null;
      const sample = { at: new Date().toISOString(), screen: row?.when ?? null, apiNextRunAt: api?.nextRunAt ? new Date(api.nextRunAt).toISOString() : null, apiSecondsAway: secs, apiAsCountdown: secs == null ? null : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` };
      out.samples.push(sample);
      console.log(`${sample.at.slice(11, 19)}  screen "${sample.screen}"  ·  bridge next run ${sample.apiNextRunAt} = ${sample.apiAsCountdown} away`);
      if (i === 4) {
        await page.locator('section.td-pane[data-pane-index="3"]').scrollIntoViewIfNeeded();
        await lib.snap(page, record, dir, "1-coming-up", "Coming up, with a recipe scheduled every 45 minutes");
      }
      await page.waitForTimeout(5000);
    }
    // ── one recipe switched off ────────────────────────────────────────────
    out.disable = (await seed("disable", "audit-every-45")).stdout.trim();
    await page.waitForTimeout(9000);
    const [s, api, cli] = await Promise.all([N.read(page), N.apiSnapshot(instance), N.cliSnapshot(instance)]);
    await lib.snap(page, record, dir, "2-one-recipe-off", "after one recipe was switched off");
    out.oneOff = {
      screen: { fleetHead: `${s.fleet.on}/${s.fleet.total} on`, vitals: s.vitals.recipesEnabled, comingUpOffLink: s.next.offLink, comingUpRows: s.next.rows },
      api: { enabled: api.recipesEnabled, total: api.recipesTotal },
      cli: { recipeListEnabled: cli.recipeList.enabled, recipeListDisabled: cli.recipeList.disabled, recipeListTotal: cli.recipeList.total, terminalHeader: cli.terminal.header, terminalRecipesActive: cli.terminal.recipesActive },
    };
    console.log(`one recipe off → screen "${out.oneOff.screen.fleetHead}", vitals "${out.oneOff.screen.vitals}", link "${out.oneOff.screen.comingUpOffLink}" · API ${api.recipesEnabled}/${api.recipesTotal} · recipe list ${cli.recipeList.enabled} enabled, ${cli.recipeList.disabled} disabled, "${cli.recipeList.total} recipe(s)." · terminal "${cli.terminal.header}"`);
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e).slice(0, 1200);
    console.log(out.error);
  }
  await p.close();
  lib.writeResult(path.join(dir, "countdown.json"), out);
  console.log(`evidence: ${path.join(dir, "countdown.json")}`);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
