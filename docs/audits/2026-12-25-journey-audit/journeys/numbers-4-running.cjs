#!/usr/bin/env node
// Numbers pass, flags 1, 12 and 13: a run in progress, a browser reload while
// it runs, and a run stopped by the operator.
//
//   node numbers-4-running.cjs <instance> <dashboard-url> [stop|finish]
//
// With the Overview open, one run of the audit-slow fixture is started (eight
// agent steps, about 20 s). The page is read every second. After about 5 s the
// browser is reloaded. With "stop" (default) the operator then presses
// "■ Stop" on the Overview and confirms; with "finish" the run is left to end.
//
// CHANGES THE INSTALL: adds one run of audit-slow and its agent-step rows.
// Needs: numbers-seed.cjs <instance> install audit-slow
// Writes running-<mode>.json and screenshots under
// $AUDIT_ROOT/evidence/numbers/<instance>/running/.
const path = require("node:path");
const N = require("./numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base, mode = "stop"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-4-running.cjs <instance> <dashboard-url> [stop|finish]");
    process.exit(2);
  }
  const dir = N.evidenceDir(instance, "running");
  const out = { instance, mode, startedAt: new Date().toISOString(), samples: [] };
  const p = await N.openOverview(instance, base, { trace: path.join(dir, `running-${mode}.trace.zip`) });
  const { page, record } = p;
  const sample = async (label) => {
    const [s, runs] = await Promise.all([N.read(page), N.bridge(instance, "GET", "/runs?limit=30")]);
    const rows = (runs.runs || []).filter((r) => /^audit-slow/.test(r.recipeName));
    const newestMain = rows.filter((r) => r.recipeName === "audit-slow")[0];
    const r = {
      label,
      at: new Date().toISOString(),
      screen: {
        runs: s.statusline.runsText,
        halts: s.statusline.halts,
        attentionHead: s.attention.head,
        attentionListed: s.attention.listed,
        wire: s.attention.wire,
        runsBadge: s.sidebar.runsBadge,
        liveBadge: s.sidebar.liveBadge?.text ?? null,
        liveRunsStrip: s.banners.liveRunsStrip,
        fleetAuditSlow: s.fleet.rows.find((x) => /Audit Slow/.test(x.name || "")) ?? null,
        toasts: await page.locator("[data-toast-viewport] > div").allInnerTexts().catch(() => []),
      },
      api: {
        running: (runs.runs || []).filter((x) => x.status === "running").map((x) => `#${x.seq} ${x.recipeName}`),
        auditSlowRows: rows.map((x) => `#${x.seq} ${x.recipeName} ${x.status}`),
        newestMain: newestMain ? { seq: newestMain.seq, status: newestMain.status, hadStepErrors: newestMain.hadStepErrors ?? null, steps: (newestMain.stepResults || []).map((x) => `${x.id}:${x.status}`) } : null,
      },
    };
    out.samples.push(r);
    console.log(`${label}: screen runs "${r.screen.runs}", wire "${r.screen.wire}", Runs badge ${r.screen.runsBadge ? r.screen.runsBadge.text : "none"}, strip "${(r.screen.liveRunsStrip || "").slice(0, 50)}" · API running: ${r.api.running.join(", ") || "none"}`);
    return r;
  };
  try {
    await sample("0-before");
    const start = await N.run("node", [path.join(__dirname, "numbers-seed.cjs"), instance, "start", "audit-slow"]);
    out.start = start.stdout.trim();
    const t0 = Date.now();
    for (let i = 1; i <= 4; i++) {
      await page.waitForTimeout(1000);
      await sample(`1-running-${i}s`);
    }
    await lib.snap(page, record, dir, `${mode}-1-running`, "Overview while the run is in progress, page open since before it started");
    // ── reload while the run is still going ────────────────────────────────
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".td-statusline").waitFor({ timeout: 15000 });
    await page.waitForTimeout(3000);
    out.reloadedAfterMs = Date.now() - t0;
    await sample("2-after-reload");
    await lib.snap(page, record, dir, `${mode}-2-after-reload`, "same run, after reloading the browser");
    if (mode === "stop") {
      const stop = page.locator('section[aria-label="Needs your attention"]').getByRole("button", { name: /Stop/ }).first();
      out.stopButtonVisible = await stop.isVisible().catch(() => false);
      if (out.stopButtonVisible) {
        await stop.click();
        await page.getByRole("button", { name: "Stop run" }).waitFor({ timeout: 5000 });
        out.dialogText = (await page.getByRole("dialog").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
        await lib.snap(page, record, dir, `${mode}-3-stop-dialog`, "pressed ■ Stop");
        await page.getByRole("button", { name: "Stop run" }).click();
        out.stoppedAfterMs = Date.now() - t0;
      }
      await page.waitForTimeout(1500);
      await sample("3-just-after-stop");
      await lib.snap(page, record, dir, `${mode}-4-just-after-stop`, "confirmed Stop run");
    }
    // let the run end (or stay stopped) and the page settle
    const end = Date.now() + 40000;
    while (Date.now() < end) {
      await page.waitForTimeout(2500);
      const runs = await N.bridge(instance, "GET", "/runs?limit=30");
      if (!(runs.runs || []).some((x) => x.status === "running")) break;
    }
    await page.waitForTimeout(8000);
    await sample("4-settled");
    await lib.snap(page, record, dir, `${mode}-5-settled`, "after the run ended");
    await page.screenshot({ path: path.join(dir, `${mode}-5-settled-full.png`), fullPage: true });
    // 35 s later: has anything that was left over cleared?
    await page.waitForTimeout(35000);
    await sample("5-settled-plus-35s");
    await lib.snap(page, record, dir, `${mode}-6-settled-plus-35s`, "35 s after that");
    const term = await N.cliTerminalDashboard(instance);
    out.terminalRecent = term.stdout.split("\n").filter((l) => /ago\]/.test(l)).map((l) => l.replace(/\s+/g, " ").trim().slice(0, 110));
    const cliHalts = await N.cli(instance, ["halts", "--window", "24h"]);
    out.cliHalts24h = N.num(/^Total:\s*(\d+)/m, cliHalts.stdout);
    out.apiHalts24h = (await N.bridge(instance, "GET", "/runs/halt-summary?sinceMs=86400000")).total;
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e).slice(0, 1200);
    console.log(out.error);
    await lib.snap(page, record, dir, `${mode}-error`, "script failed here").catch(() => {});
  }
  out.dialogs = p.dialogs;
  await p.close();
  lib.writeResult(path.join(dir, `running-${mode}.json`), out);
  console.log(`halts 24h: API ${out.apiHalts24h}, CLI ${out.cliHalts24h}`);
  console.log(`evidence: ${path.join(dir, `running-${mode}.json`)}`);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
