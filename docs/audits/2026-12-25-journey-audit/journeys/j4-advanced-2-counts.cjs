#!/usr/bin/env node
// Journey 4, criterion (e): does the dashboard's count of failures agree with
// the command line's, and with the bridge's own answer?
//
//   node j4-advanced-2-counts.cjs <instance> <dashboard-url> [label]
//
// READ-ONLY. One fresh Advanced profile reads three numbers the way a person
// would (landing page, runs list filtered to failures, sidebar badge); the
// harness then asks the bridge and the CLI the same question. Run it before
// and after anything that adds runs, with a different label each time.
//
// Writes counts-<label>.json and screenshots under
// $AUDIT_ROOT/evidence/j4-advanced/<instance>/counts/.
const path = require("node:path");
const J = require("./j4-advanced-lib.cjs");
const { lib } = J;

const num = (re, s) => {
  const m = re.exec(s || "");
  return m ? Number(m[1]) : null;
};

(async () => {
  const [instance, base, label = "now"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-advanced-2-counts.cjs <instance> <dashboard-url> [label]");
    process.exit(2);
  }
  const dir = J.evidenceDir(instance, "counts");
  const out = { instance, label, at: new Date().toISOString(), loadAverage: J.loadAverage() };

  // ── the bridge's own answer ──────────────────────────────────────────────
  out.bridge = J.bridgeCounts(instance);
  const dflt = J.bridge(instance, "GET", "/runs");
  out.bridge.defaultRunsResponseRows = (dflt.runs || []).length;

  // ── the command line ─────────────────────────────────────────────────────
  out.cli = {
    halts: J.cliHalts(instance, []),
    halts24h: J.cliHalts(instance, ["--window", "24h"]),
    haltsAny: J.cliHalts(instance, ["--window", "any"]),
  };
  const json24 = J.cli(instance, ["halts", "--window", "24h", "--json"]);
  try {
    const j = JSON.parse(json24.stdout);
    out.cli.halts24hJson = { total: j.total, byCategory: j.byCategory, recentSeqs: (j.recent || []).map((h) => h.runSeq) };
  } catch {
    out.cli.halts24hJson = { unparsed: json24.stdout.slice(0, 300) };
  }
  out.cli.localTime = new Date().toString();

  // ── the dashboard, as a person reads it ──────────────────────────────────
  const { page, record, close } = await lib.openProfile("desktop", {
    storage: { "patchwork.navMode": "advanced" },
  });
  page.on("dialog", (d) => d.dismiss());
  const attention = page.locator('section[aria-label="Needs your attention"]');
  try {
    await lib.signIn(page, base, instance);
    await attention.locator(".td-attention-item, .td-empty-line").first().waitFor({ timeout: 20000 }).catch(() => {});
    await lib.settle(page, 2500);
    // The sidebar badge is fetched on its own timer: give it a full minute
    // before saying it shows nothing.
    const t0 = Date.now();
    let overview = await page.evaluate(J.readOverviewInPage);
    while (overview.navBadges.length === 0 && Date.now() - t0 < 70000) {
      await page.waitForTimeout(5000);
      overview = await page.evaluate(J.readOverviewInPage);
    }
    out.waitedForSidebarBadgeMs = Date.now() - t0;
    await lib.snap(page, record, dir, `${label}-1-landing`, "landing page");
    const statusText = overview.statusline.join(" | ");
    out.landing = {
      statusline: overview.statusline,
      morningStrip: overview.morningStrip,
      attentionHeader: overview.attentionHeader,
      attentionItemsShown: overview.attentionItems,
      errRuns24h: num(/·\s*(\d+)\s*err/, statusText),
      okRuns24h: num(/runs 24h:\s*(\d+)\s*ok/, statusText),
      halts24h: num(/halts:\s*(\d+)/, statusText),
      attentionHeaderItems: num(/·\s*(\d+)\s*items?/, overview.attentionHeader),
      attentionItemCount: overview.attentionItems.length,
    };
    out.sidebar = {
      badges: overview.navBadges,
      liveBadge: num(/^(\d+)/, overview.navBadges.find((b) => b.label === "Live")?.badge ?? ""),
      liveBadgeAriaLabel: overview.navBadges.find((b) => b.label === "Live")?.ariaLabel ?? null,
      runsBadge: overview.navBadges.find((b) => b.label === "Runs")?.badge ?? null,
    };

    await page.getByRole("link", { name: "Open Needs your attention" }).click();
    await page.locator("tr.runs-tr, .empty-state, .empty").first().waitFor({ timeout: 15000 }).catch(() => {});
    await lib.settle(page, 1200);
    const viaArrow = await page.evaluate(J.readRunsListInPage);
    await lib.snap(page, record, dir, `${label}-2-runs-filtered`, "runs list reached by the attention arrow");
    const card = (list, variant) => num(/(\d+)/, (list.cards.find((c) => c.variant === variant)?.text ?? "").replace(/^[^\d]*/, ""));
    const summarise = (list) => ({
      url: list.url,
      window: list.windowFilter,
      subtitle: list.subtitle,
      haltsBand: list.haltsBand,
      haltsBandTotal: num(/halts \([^)]*\):\s*(\d+)/, list.haltsBand),
      erroredCard: card(list, "error"),
      allRunsCard: card(list, "all"),
      successfulCard: card(list, "done"),
      rowsListed: list.rows.length,
      errorRowsListed: list.rows.filter((r) => r.status === "error").length,
      rows: list.rows.map((r) => r.text),
    });
    out.runsFiltered = { anyTime: summarise(viaArrow) };
    for (const [key, optionLabel] of [
      ["last24h", "Last 24h"],
      ["since6pmYesterday", "Since 6pm yesterday"],
    ]) {
      await page.getByLabel("Time window").selectOption({ label: optionLabel });
      await lib.settle(page, 1500);
      out.runsFiltered[key] = summarise(await page.evaluate(J.readRunsListInPage));
    }
    // the badge again, now from a page other than Overview and before any visit to Live
    out.sidebar.liveBadgeOnRunsPage = await page.evaluate(
      () => Array.from(document.querySelectorAll("a.app-nav-link")).find((a) => a.innerText.startsWith("Live"))?.querySelector(".nav-badge")?.innerText ?? null,
    );
  } catch (e) {
    out.error = String(e).slice(0, 500);
    await lib.snap(page, record, dir, `${label}-error`, "counts script failed here").catch(() => {});
  }
  out.httpFailures = record.failed;
  await close();

  // ── side by side ─────────────────────────────────────────────────────────
  out.table = [
    { where: "Landing statusline “N err”", unit: "runs", window: "24h by start time, newest 100 rows", value: out.landing?.errRuns24h },
    { where: "Landing statusline “halts: N”", unit: "halts", window: "24h", value: out.landing?.halts24h },
    { where: "Landing attention header “· N items”", unit: "mixed", window: "24h", value: out.landing?.attentionHeaderItems },
    { where: "Landing attention items listed", unit: "rows", window: "newest failed run only", value: out.landing?.attentionItemCount },
    { where: "Sidebar badge on “Live”", unit: "halts", window: "since last visit to Live, at most 24h", value: out.sidebar?.liveBadge },
    { where: "Runs list, failures (attention arrow) “✗ Errored”", unit: "runs", window: "Any time", value: out.runsFiltered?.anyTime.erroredCard },
    { where: "Runs list, failures, rows listed", unit: "runs", window: "Any time", value: out.runsFiltered?.anyTime.rowsListed },
    { where: "Runs list band “halts (any time): N”", unit: "halts", window: "Any time", value: out.runsFiltered?.anyTime.haltsBandTotal },
    { where: "Runs list “✗ Errored”", unit: "runs", window: "Last 24h", value: out.runsFiltered?.last24h?.erroredCard },
    { where: "Runs list “✗ Errored”", unit: "runs", window: "Since 6pm yesterday", value: out.runsFiltered?.since6pmYesterday?.erroredCard },
    { where: "Bridge GET /runs, status error", unit: "runs", window: "all rows held (max 500)", value: out.bridge.errorRuns },
    { where: "Bridge GET /runs/halt-summary?sinceMs=86400000 total", unit: "halts", window: "24h", value: out.bridge.haltSummary24h.total },
    { where: "Bridge GET /runs/halt-summary total (no window sent)", unit: "halts", window: "bridge default", value: out.bridge.haltSummaryDefaultWindow.total },
    { where: `CLI patchwork halts → “${out.cli.halts.windowLabel}”`, unit: "halts", window: "since the most recent 18:00 local", value: out.cli.halts.total },
    { where: `CLI patchwork halts --window 24h → “${out.cli.halts24h.windowLabel}”`, unit: "halts", window: "24h", value: out.cli.halts24h.total },
    { where: `CLI patchwork halts --window any → “${out.cli.haltsAny.windowLabel}”`, unit: "halts", window: "no window sent", value: out.cli.haltsAny.total },
  ];
  const failureNumbers = out.table.filter((r) => !/attention/.test(r.where)).map((r) => r.value);
  out.allFailureCountsAgree = failureNumbers.every((v) => v === failureNumbers[0]);
  out.attentionHeaderAgreesWithFailedRuns = out.landing?.attentionHeaderItems === out.bridge.errorRuns24h;
  lib.writeResult(path.join(dir, `counts-${label}.json`), out);
  for (const r of out.table) console.log(`${String(r.value).padStart(4)}  ${r.where}  [${r.unit}; ${r.window}]`);
  console.log(`all failure counts agree: ${out.allFailureCountsAgree}; attention header equals failed runs: ${out.attentionHeaderAgreesWithFailedRuns}`);
  console.log(`evidence: ${path.join(dir, `counts-${label}.json`)}`);
})();
