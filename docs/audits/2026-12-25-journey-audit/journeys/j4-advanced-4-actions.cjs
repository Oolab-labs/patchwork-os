#!/usr/bin/env node
// Journey 4, criterion (d): what the screen offers as the next thing to do,
// and what each offered control really does.
//
//   node j4-advanced-4-actions.cjs <instance> <dashboard-url> [phase ...]
//
// THIS SCRIPT CHANGES THE INSTALL. It presses the controls the failure screens
// offer and then asks the bridge what was recorded. Run the read-only walk and
// the counts first.
//
// Phases (default: retry replay mute diagnose live):
//   retry      Overview → "↻ Retry" on the attention item
//   replay     run page of the failed scheduled run → "Replay (mocked)"
//   mute       Overview → "Mute 24h"
//   diagnose   Overview → "Doctor" → "Run diagnosis"
//   live       sidebar "Live": what the event feed says after a failure that
//              happened while this bridge was up
//   fix-retry  put the missing input file back (as the operator would, outside
//              the dashboard), then Overview → "↻ Retry", and look at what the
//              dashboard says once the recipe has succeeded
//
// Writes actions-<phases>.json and screenshots under
// $AUDIT_ROOT/evidence/j4-advanced/<instance>/actions/.
const fs = require("node:fs");
const path = require("node:path");
const J = require("./j4-advanced-lib.cjs");
const { lib } = J;

(async () => {
  const [instance, base, ...phaseArgs] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-advanced-4-actions.cjs <instance> <dashboard-url> [phase ...]");
    process.exit(2);
  }
  const phases = phaseArgs.length ? phaseArgs : ["retry", "replay", "mute", "diagnose", "live"];
  const tag = phases.join("+");
  const dir = J.evidenceDir(instance, "actions");
  const out = { instance, phases, at: new Date().toISOString(), loadAverage: J.loadAverage(), dialogs: [], writes: [] };
  const { page, record, close } = await lib.openProfile("desktop", {
    storage: { "patchwork.navMode": "advanced" },
    trace: path.join(dir, `actions-${tag}-trace.zip`),
  });
  page.on("dialog", async (d) => {
    out.dialogs.push({ type: d.type(), message: d.message(), at: new Date().toISOString() });
    await d.accept();
  });
  // Every request that is not a read: this is what a control really does.
  page.on("request", (r) => {
    if (r.method() !== "GET") out.writes.push({ at: new Date().toISOString(), method: r.method(), url: r.url().replace(base, ""), body: (r.postData() || "").slice(0, 300) });
  });
  page.on("response", async (r) => {
    if (r.request().method() === "GET") return;
    const w = [...out.writes].reverse().find((x) => r.url().endsWith(x.url) && x.status === undefined);
    if (w) {
      w.status = r.status();
      w.response = (await r.text().catch(() => "")).slice(0, 400);
    }
  });
  const attention = page.locator('section[aria-label="Needs your attention"]');
  const sidebar = page.locator("aside.app-sidebar");
  const norm = (l) => l.replace(/\d+/g, "#");
  const bodyLines = async () =>
    (await page.evaluate(() => document.body.innerText))
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  /** Do something, then record every line of text that appears on screen afterwards. */
  const watch = async (action, totalMs) => {
    const before = new Set((await bodyLines()).map(norm));
    const seen = new Map();
    const t0 = Date.now();
    await action();
    while (Date.now() - t0 < totalMs) {
      for (const l of await bodyLines()) {
        const k = norm(l);
        if (!before.has(k) && !seen.has(k)) seen.set(k, { afterMs: Date.now() - t0, line: l });
      }
      await page.waitForTimeout(200);
    }
    return [...seen.values()];
  };
  const toLanding = async () => {
    await sidebar.getByRole("link", { name: "Overview" }).click();
    await attention.locator(".td-attention-item, .td-empty-line, .td-attention-foot, .td-attention-wire").first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
  };
  const overview = () => page.evaluate(J.readOverviewInPage);
  const phase = async (name, fn) => {
    const p = { bridgeBefore: J.bridgeCounts(instance), writesBefore: out.writes.length };
    out[name] = p;
    try {
      await fn(p);
    } catch (e) {
      p.error = String(e).slice(0, 600);
      await lib.snap(page, record, dir, `${name}-error`, `phase ${name} failed here`).catch(() => {});
    }
    p.bridgeAfter = J.bridgeCounts(instance);
    p.writes = out.writes.slice(p.writesBefore);
    const before = p.bridgeBefore.byRecipeTriggerStatus;
    const after = p.bridgeAfter.byRecipeTriggerStatus;
    p.runLogDelta = Object.fromEntries(
      [...new Set([...Object.keys(before), ...Object.keys(after)])].map((k) => [k, (after[k] || 0) - (before[k] || 0)]).filter(([, d]) => d !== 0),
    );
    p.haltsDelta = (p.bridgeAfter.haltSummary24h.total ?? 0) - (p.bridgeBefore.haltSummary24h.total ?? 0);
  };

  await lib.signIn(page, base, instance);
  await attention.locator(".td-attention-item, .td-empty-line").first().waitFor({ timeout: 20000 }).catch(() => {});
  await lib.settle(page, 1500);

  for (const name of phases) {
    if (name === "retry" || name === "fix-retry") {
      await phase(name === "retry" ? "retry" : "fixRetry", async (p) => {
        if (name === "fix-retry") {
          // The operator repairs the cause outside the dashboard: the file is back.
          const file = path.join(J.workspace(instance), "reports", "latest.csv");
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, "region,orders\nnorth,12\nsouth,9\n");
          p.inputFileRestored = file.replace(lib.homeDir(instance), "~");
          p.bridgeBefore = J.bridgeCounts(instance);
        }
        await toLanding();
        p.overviewBefore = await overview();
        await lib.snap(page, record, dir, `${name}-0-before`, "Overview before pressing Retry");
        p.buttonLabelBefore = await attention.getByRole("button", { name: /Retry/ }).first().innerText();
        p.newTextAfterClick = await watch(() => attention.getByRole("button", { name: /Retry/ }).first().click(), 12000);
        await lib.snap(page, record, dir, `${name}-1-after-12s`, "12 seconds after pressing Retry");
        p.overviewAfter12s = await overview();
        // An approval may now be waiting (a governed install gates some writes).
        p.approvalsWaiting = J.bridge(instance, "GET", "/approvals");
        await page.waitForTimeout(35000);
        p.overviewAfter47s = await overview();
        await lib.snap(page, record, dir, `${name}-2-after-47s`, "47 seconds after pressing Retry");
        await page.screenshot({ path: path.join(dir, `${name}-2-after-47s-full.png`), fullPage: true });
        const runs = J.bridge(instance, "GET", "/runs?recipe=report-check&limit=5");
        p.newestRunsOfRecipe = (runs.runs || []).map((r) => ({
          seq: r.seq,
          trigger: r.trigger,
          status: r.status,
          replay: r.replay ?? false,
          startedAt: new Date(r.startedAt).toISOString(),
          errorMessage: r.errorMessage ?? null,
          steps: (r.stepResults || []).map((s) => `${s.id}:${s.status}`),
        }));
      });
    }

    if (name === "replay") {
      await phase("replay", async (p) => {
        await toLanding();
        await page.getByRole("link", { name: "Open Needs your attention" }).click();
        await page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 });
        await lib.settle(page, 800);
        p.failedRowsListed = (await page.evaluate(J.readRunsListInPage)).rows;
        await lib.snap(page, record, dir, "replay-0-runs-filtered", "runs filtered to failures, before Replay");
        // the scheduled failure, not the manual retry
        await page.getByRole("button", { name: /Run of report-check.*error, cron trigger/ }).last().getByText("error", { exact: true }).first().click();
        await page.getByRole("link", { name: /Open full run/ }).first().click();
        await page.locator(".rd-step-row").first().waitFor({ timeout: 15000 });
        p.runPageUrl = page.url();
        const btn = page.getByRole("button", { name: "Replay (mocked)" });
        p.buttonTooltip = await btn.getAttribute("title");
        await btn.click();
        await page.getByText("Replay this run?").waitFor({ timeout: 10000 });
        await page.waitForTimeout(1500);
        p.confirmDialog = await page.evaluate(() => {
          const h = Array.from(document.querySelectorAll("h1,h2,h3")).find((x) => /Replay this run/.test(x.innerText));
          const box = h?.parentElement;
          return { text: box?.innerText ?? null, buttons: Array.from(box?.querySelectorAll("button") ?? []).map((b) => b.innerText) };
        });
        await lib.snap(page, record, dir, "replay-1-dialog", 'pressed "Replay (mocked)": the confirmation');
        // The confirmation's own button carries the same words as the button that opened it.
        const confirm = page.getByText("Replay this run?").locator("xpath=..").getByRole("button", { name: "Replay (mocked)" });
        p.confirmButtonUsed = await confirm.innerText();
        p.newTextAfterConfirm = await watch(() => confirm.click(), 10000);
        await lib.snap(page, record, dir, "replay-2-after", "10 seconds after confirming the replay");
        p.runPageAfter = await J.dumpMain(page);
        p.replayBanner = await page.evaluate(() => {
          const el = Array.from(document.querySelectorAll('[role="status"]')).find((x) => /Replay/.test(x.innerText));
          return el ? { text: el.innerText, className: el.className, links: Array.from(el.querySelectorAll("a")).map((a) => ({ text: a.innerText, href: a.getAttribute("href") })) } : null;
        });
        const rows = J.bridge(instance, "GET", "/runs?recipe=report-check&limit=5");
        p.newestRunsOfRecipe = (rows.runs || []).map((r) => ({
          seq: r.seq,
          trigger: r.trigger,
          status: r.status,
          replay: r.replay ?? false,
          manualRunId: r.manualRunId,
          startedAt: new Date(r.startedAt).toISOString(),
          errorMessage: r.errorMessage ?? null,
        }));
        // Does the runs list tell a replay from a real run?
        await sidebar.getByRole("link", { name: /^Runs/ }).click();
        await page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 });
        await lib.settle(page, 1000);
        p.runsListAfter = await page.evaluate(J.readRunsListInPage);
        await lib.snap(page, record, dir, "replay-3-runs-list", "runs list after the replay");
      });
    }

    if (name === "mute") {
      await phase("mute", async (p) => {
        await toLanding();
        p.overviewBefore = await overview();
        p.newTextAfterClick = await watch(() => attention.getByRole("button", { name: "Mute 24h" }).click(), 4000);
        p.overviewAfter = await overview();
        p.attentionControlsAfter = await attention.evaluate((el) => Array.from(el.querySelectorAll("a,button")).map((n) => n.innerText));
        p.storage = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => /mute/i.test(k)).map((k) => [k, localStorage.getItem(k)])));
        await lib.snap(page, record, dir, "mute-1-after", 'pressed "Mute 24h"');
        await page.reload({ waitUntil: "domcontentloaded" });
        await attention.waitFor({ timeout: 15000 });
        await lib.settle(page, 2500);
        p.overviewAfterReload = await overview();
        await lib.snap(page, record, dir, "mute-2-after-reload", "reloaded the page after muting");
      });
    }

    if (name === "diagnose") {
      await phase("diagnose", async (p) => {
        await toLanding();
        // After a mute the attention item is hidden; reach the recipe by the runs list instead.
        if (await attention.getByRole("link", { name: "Doctor" }).count()) {
          p.reachedBy = "Doctor on the attention item";
          await attention.getByRole("link", { name: "Doctor" }).click();
        } else {
          p.reachedBy = "runs list → run page → Diagnose (the attention item is muted)";
          await page.getByRole("link", { name: "Open Needs your attention" }).click();
          await page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 });
          await page.getByRole("button", { name: /Run of report-check.*error/ }).first().getByText("error", { exact: true }).first().click();
          await page.getByRole("link", { name: /Open full run/ }).first().click();
          await page.locator(".rd-step-row").first().waitFor({ timeout: 15000 });
          await page.getByRole("link", { name: "Diagnose" }).click();
        }
        await page.getByRole("button", { name: "Run diagnosis" }).waitFor({ timeout: 15000 });
        await page.waitForTimeout(2500);
        p.url = page.url();
        p.scrollYOnArrival = await page.evaluate(() => Math.round(window.scrollY));
        const panel = () =>
          page.evaluate(() => {
            const b = Array.from(document.querySelectorAll("button")).find((x) => x.innerText.trim() === "Run diagnosis");
            const card = b?.closest("section, .card, .hub-card") ?? b?.parentElement?.parentElement;
            const r = b?.getBoundingClientRect();
            return { text: card?.innerText ?? null, buttonTopPx: r ? Math.round(r.top) : null, viewportHeight: window.innerHeight };
          });
        p.panelOnArrival = await panel();
        await lib.snap(page, record, dir, "diagnose-0-arrival", "arrived on the recipe page; nothing scrolled");
        await page.getByRole("button", { name: "Run diagnosis" }).scrollIntoViewIfNeeded();
        p.newTextAfterClick = await watch(() => page.getByRole("button", { name: "Run diagnosis" }).click(), 6000);
        p.panelAfterClick = await panel();
        await lib.snap(page, record, dir, "diagnose-1-after", 'pressed "Run diagnosis"');
        p.needsYou = await page.evaluate(() => {
          const h = Array.from(document.querySelectorAll("h1,h2,h3,div")).find((x) => x.childElementCount === 0 && x.innerText?.trim() === "Needs you");
          return h?.closest(".hub-card, section, div")?.parentElement?.innerText.slice(0, 300) ?? null;
        });
      });
    }

    if (name === "live") {
      await phase("live", async (p) => {
        await sidebar.getByRole("link", { name: /^Live/ }).click();
        await page.getByText(/Recent halts|events ·/).first().waitFor({ timeout: 15000 });
        await lib.settle(page, 2000);
        p.header = await page.evaluate(() => ({
          h1: document.querySelector("h1")?.innerText ?? null,
          sub: document.querySelector(".editorial-sub")?.innerText ?? null,
          recentHalts: document.querySelector('section[aria-labelledby="recent-halts-heading"]')?.innerText ?? null,
          recentHaltsLinks: Array.from(document.querySelectorAll('section[aria-labelledby="recent-halts-heading"] a')).map((a) => ({ text: a.innerText, href: a.getAttribute("href") })),
          errorRowsInTable: Array.from(document.querySelectorAll("table tbody tr")).filter((tr) => /error|fail/i.test(tr.innerText)).map((tr) => tr.innerText.replace(/\s+/g, " ").trim()).slice(0, 8),
          rowsInTable: document.querySelectorAll("table tbody tr").length,
        }));
        await lib.snap(page, record, dir, "live-1", "Live after the retry and the replay");
        await page.screenshot({ path: path.join(dir, "live-1-full.png"), fullPage: true });
      });
    }
  }

  out.httpFailures = record.failed;
  out.consoleErrors = record.consoleErrors;
  await close();
  lib.writeResult(path.join(dir, `actions-${tag}.json`), out);
  const brief = {};
  for (const k of ["retry", "replay", "mute", "diagnose", "live", "fixRetry"]) {
    if (!out[k]) continue;
    brief[k] = { runLogDelta: out[k].runLogDelta, haltsDelta: out[k].haltsDelta, writes: out[k].writes.map((w) => `${w.method} ${w.url} → ${w.status}`), error: out[k].error ?? null };
  }
  console.log(JSON.stringify({ dialogs: out.dialogs, ...brief }, null, 1));
  console.log(`evidence: ${path.join(dir, `actions-${tag}.json`)}`);
})();
