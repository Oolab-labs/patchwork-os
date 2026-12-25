#!/usr/bin/env node
// Numbers pass, step 4: what each number does when its source goes away.
//
//   node numbers-6-outage.cjs <instance> <dashboard-url> bridge-stop [seconds] [label]
//       With the Overview open, the instance's bridge is stopped for [seconds]
//       (default 20) and started again. The screen is read every second from
//       5 s before to 75 s after. CHANGES THE INSTALL (the bridge restarts on a
//       new port; an agent's waiting request does not survive).
//
//   node numbers-6-outage.cjs <instance> <dashboard-url> one-fetch [http|abort] [label] [only=<key>,<key>]
//       With the Overview open and the bridge running, exactly ONE request to
//       one dashboard API path is made to fail in the browser (http: the
//       dashboard's own "bridge unreachable" answer, status 502; abort: the
//       request never completes). The next request to that path goes through.
//       Repeated for each path the Overview reads. Changes nothing.
//
// For every number the output says what it showed before, what it showed while
// its source was failing, for how long, and what told the reader (if anything).
// Writes outage-<mode>-<label>.json and screenshots under
// $AUDIT_ROOT/evidence/numbers/<instance>/outage/.
const path = require("node:path");
const N = require("./numbers-lib.cjs");
const { lib } = N;

const stripAges = (s) =>
  s == null
    ? s
    : s
        .replace(/\b\d+h \d+m ago\b|\b\d+m \d+s ago\b|\b\d+s ago\b/g, "<ago>")
        .replace(/started <ago>|halted <ago>|filed <ago>/g, (m) => m)
        .replace(/\b\d\d:\d\d:\d\d\b/g, "<time>");

/** Every number on the page as a flat map, with ages and clock times blanked so that only real changes show. */
function fingerprint(s) {
  const bridge = s.statusline.bridgeText || "";
  return {
    "statusline port": s.statusline.segs[0] ?? null,
    "statusline bridge": /offline/.test(bridge) ? "● offline" : bridge.replace(/bridge .+$/, "bridge <uptime>"),
    "statusline runs 24h": s.statusline.runsText,
    "statusline approvals": s.statusline.approvals,
    "statusline halts": s.statusline.halts,
    "statusline kill switch": s.statusline.killSwitch,
    "statusline clock": s.statusline.clockIsStaleWarning ? stripAges(s.statusline.clock) : "<clock ticking>",
    "top bar pill": s.header.pill,
    "top bar bell": s.header.bellTitle,
    "sidebar Approvals badge": s.sidebar.approvalsBadge?.text ?? "(none)",
    "sidebar Runs badge": s.sidebar.runsBadge?.text ?? "(none)",
    "sidebar Live badge": s.sidebar.liveBadge?.text ?? "(none)",
    "sidebar Bridge block": `${s.sidebar.bridgeDot} ${s.sidebar.bridgeVersionSlot} ${s.sidebar.bridgePortSlot}`,
    "banner: bridge offline": s.banners.offline ? stripAges(s.banners.offline).replace(/Last attempt [^.]*\./, "Last attempt <when>.").slice(0, 160) : "(none)",
    "banner: data may be old": s.banners.staleness ? stripAges(s.banners.staleness).slice(0, 120) : "(none)",
    "banner: kill switch": s.banners.killSwitch ? s.banners.killSwitch.slice(0, 80) : "(none)",
    "morning strip": s.morning?.title ?? null,
    "attention header": stripAges(s.attention.head),
    "attention items listed": s.attention.listed.length,
    "attention body note": s.attention.errorRow ?? s.attention.empty ?? "(items)",
    "attention footer": stripAges(`${s.attention.foot ?? ""} | ${s.attention.wire ?? ""}`),
    "tail rows": s.tail.errorRow ?? s.tail.empty ?? `${s.tail.rows.length} rows`,
    "tail plumbing": s.tail.plumbing,
    "fleet header": (/· .+ on/.exec(s.fleet.head || "") || [null])[0],
    "fleet rows": s.fleet.errorRow ?? s.fleet.empty ?? `${s.fleet.rows.length} rows: ${s.fleet.rows.map((r) => (typeof r.pct === "number" ? `${r.pct}%` : r.pct)).join(" ")}`,
    "coming up": s.next.errorRow ?? s.next.empty ?? `${s.next.rows.length} rows`,
    workers: (s.workers.body || "").slice(0, 80),
    "vitals sessions": s.vitals.rows.sessions?.text ?? null,
    "vitals tool calls · 24h": s.vitals.toolCalls,
    "vitals kill switch": s.vitals.killSwitch,
    "vitals approvals": s.vitals.approvals,
    "vitals recipes enabled": s.vitals.recipesEnabled,
    "vitals rate budget": s.vitals.rateBudget ?? "(row absent)",
    "vitals events in 24h": s.vitals.heatmapText ?? "(block absent)",
    "inbox header": (/· .+ unread/.exec(s.inbox.head || "") || [null])[0],
    "inbox rows": s.inbox.errorRow ?? s.inbox.empty ?? `${s.inbox.rows.length} rows`,
  };
}

/** From a series of timed fingerprints: for each number, the values it took and when. */
function transitions(series) {
  const out = {};
  const keys = Object.keys(series[0].fp);
  for (const k of keys) {
    const steps = [];
    for (const point of series) {
      const v = point.fp[k];
      if (steps.length === 0 || JSON.stringify(steps[steps.length - 1].value) !== JSON.stringify(v)) steps.push({ t: point.t, value: v });
    }
    if (steps.length > 1) out[k] = steps;
  }
  return out;
}

const fmtSteps = (steps) => steps.map((s) => `${s.t >= 0 ? "+" : ""}${s.t.toFixed(1)}s ${JSON.stringify(s.value)}`).join("  →  ");

// The dashboard API paths the Overview and the sidebar read, and what each feeds.
const PATHS = [
  { key: "status", re: /\/api\/bridge\/status(\?|$)/, feeds: "port, uptime, sessions, rate budget, connection pill, sidebar Bridge block" },
  { key: "kill-switch", re: /\/api\/bridge\/kill-switch(\?|$)/, feeds: "kill switch (status line, vitals, banner)" },
  { key: "approvals", re: /\/api\/bridge\/approvals(\?|$)/, feeds: "approvals (status line, vitals, attention, morning strip), sidebar badge, bell" },
  { key: "recipes", re: /\/api\/bridge\/recipes(\?|$)/, feeds: "fleet, coming up, recipes enabled" },
  { key: "activity", re: /\/api\/bridge\/activity\?/, feeds: "tail, tool calls · 24h, events in 24h" },
  { key: "runs", re: /\/api\/bridge\/runs(\?|$)/, feeds: "runs 24h ok/err, attention item, fleet percentages, last finished" },
  { key: "halt-summary", re: /\/api\/bridge\/runs\/halt-summary\?sinceMs=86400000/, feeds: "halts (status line), attention count" },
  { key: "inbox", re: /\/api\/inbox(\?|$)/, feeds: "inbox pane, unread" },
  { key: "outcomes", re: /\/api\/bridge\/outcomes\/pending/, feeds: "verdicts (none on this install)" },
  { key: "workers", re: /\/api\/bridge\/workers\/shadow/, feeds: "workers pane" },
  { key: "gate", re: /\/api\/bridge\/gate\/decisions/, feeds: "gate activity" },
];

(async () => {
  const [instance, base, mode, a, b, c] = process.argv.slice(2);
  if (!instance || !base || !["bridge-stop", "one-fetch"].includes(mode)) {
    console.error("usage: node numbers-6-outage.cjs <instance> <dashboard-url> bridge-stop [seconds] [label] | one-fetch [http|abort] [label] [only=<key>,...]");
    process.exit(2);
  }
  const dir = N.evidenceDir(instance, "outage");

  if (mode === "bridge-stop") {
    const seconds = Number(a || 20);
    const label = b || "plain";
    const out = { instance, mode, label, stoppedForSeconds: seconds, startedAt: new Date().toISOString() };
    const before = await N.apiSnapshot(instance);
    out.bridgeBefore = { port: before.port, approvals: before.approvalsCount, halts24h: before.halt24h.total, runs24h: before.runsDefault24h, activity: before.activity, sessions: before.activeSessions, killSwitch: before.killSwitch, recipes: `${before.recipesEnabled}/${before.recipesTotal}`, inbox: before.inboxCount };
    const p = await N.openOverview(instance, base, { settleMs: 9000, trace: path.join(dir, `outage-bridge-stop-${label}.trace.zip`) });
    const { page, record } = p;
    const series = [];
    let t0 = null;
    const take = async () => {
      const s = await N.read(page);
      series.push({ t: t0 == null ? -99 : (Date.now() - t0) / 1000, fp: fingerprint(s) });
    };
    try {
      // wait for the sidebar halts badge so that it has a value to lose
      for (let i = 0; i < 20; i++) {
        const s = await N.read(page);
        if (s.sidebar.liveBadge || s.statusline.halts === 0) break;
        await page.waitForTimeout(3000);
      }
      const pre = [];
      for (let i = 0; i < 5; i++) {
        pre.push(await N.read(page));
        await page.waitForTimeout(1000);
      }
      await lib.snap(page, record, dir, `bridge-stop-${label}-0-before`, "Overview, bridge running");
      t0 = Date.now();
      pre.forEach((s, i) => series.push({ t: -(5 - i), fp: fingerprint(s) }));
      lib.harness("instance.sh", ["stop-bridge", instance]);
      out.stopReturnedAfterS = (Date.now() - t0) / 1000;
      let shot5 = false;
      let shot18 = false;
      while ((Date.now() - t0) / 1000 < seconds) {
        await take();
        const t = (Date.now() - t0) / 1000;
        if (!shot5 && t >= 6) {
          shot5 = true;
          await lib.snap(page, record, dir, `bridge-stop-${label}-1-down-6s`, "bridge stopped about 6 s ago");
        }
        if (!shot18 && t >= seconds - 2.5) {
          shot18 = true;
          await lib.snap(page, record, dir, `bridge-stop-${label}-2-down-${Math.round(t)}s`, `bridge stopped about ${Math.round(t)} s ago`);
          await page.screenshot({ path: path.join(dir, `bridge-stop-${label}-2-down-full.png`), fullPage: true });
        }
        await page.waitForTimeout(900);
      }
      const tRestart = (Date.now() - t0) / 1000;
      lib.harness("instance.sh", ["restart-bridge", instance]);
      out.restartCalledAtS = tRestart;
      out.restartReturnedAtS = (Date.now() - t0) / 1000;
      let shotBack = false;
      while ((Date.now() - t0) / 1000 < seconds + 75) {
        await take();
        const t = (Date.now() - t0) / 1000;
        if (!shotBack && t >= out.restartReturnedAtS + 12) {
          shotBack = true;
          await lib.snap(page, record, dir, `bridge-stop-${label}-3-back-12s`, "about 12 s after the bridge came back");
        }
        await page.waitForTimeout(900);
      }
      await lib.snap(page, record, dir, `bridge-stop-${label}-4-back-end`, "75 s after the stop began");
      await page.screenshot({ path: path.join(dir, `bridge-stop-${label}-4-back-full.png`), fullPage: true });
      const after = await N.apiSnapshot(instance);
      out.bridgeAfter = { port: after.port, approvals: after.approvalsCount, halts24h: after.halt24h.total, runs24h: after.runsDefault24h, activity: after.activity, sessions: after.activeSessions, killSwitch: after.killSwitch, recipes: `${after.recipesEnabled}/${after.recipesTotal}`, inbox: after.inboxCount };
      out.diskAfter = N.activityFilesOnDisk(instance);
    } catch (e) {
      out.error = String(e && e.stack ? e.stack : e).slice(0, 1200);
      console.log(out.error);
    }
    out.series = series;
    out.transitions = transitions(series);
    out.unchanged = Object.keys(series[0].fp).filter((k) => !out.transitions[k]);
    out.finalFingerprint = series[series.length - 1].fp;
    out.firstFingerprint = series[0].fp;
    out.httpFailuresByStatus = record.failed.reduce((m, f) => {
      const k = String(f.status ?? f.error);
      m[k] = (m[k] || 0) + 1;
      return m;
    }, {});
    await p.close();
    lib.writeResult(path.join(dir, `outage-bridge-stop-${label}.json`), out);
    console.log(`bridge stopped at 0 s, restart called at +${out.restartCalledAtS?.toFixed(1)} s, back at +${out.restartReturnedAtS?.toFixed(1)} s; port ${out.bridgeBefore.port} → ${out.bridgeAfter?.port}`);
    for (const [k, steps] of Object.entries(out.transitions)) console.log(`\n${k}\n   ${fmtSteps(steps)}`);
    console.log(`\nnever changed: ${out.unchanged.join("; ")}`);
    console.log(`\nevidence: ${path.join(dir, `outage-bridge-stop-${label}.json`)}`);
    return;
  }

  // ── one failed fetch per path ────────────────────────────────────────────
  const kind = a || "http";
  const label = b || kind;
  const only = (c || "").startsWith("only=") ? c.slice(5).split(",") : null;
  const out = { instance, mode, kind, label, startedAt: new Date().toISOString(), results: [] };
  const p = await N.openOverview(instance, base, { settleMs: 9000 });
  const { page, record } = p;
  try {
    for (let i = 0; i < 20; i++) {
      const s = await N.read(page);
      if (s.sidebar.liveBadge || s.statusline.halts === 0) break;
      await page.waitForTimeout(3000);
    }
    for (const target of PATHS) {
      if (only && !only.includes(target.key)) continue;
      let firedAt = null;
      let seen = 0;
      const handler = async (route) => {
        const url = route.request().url();
        if (!target.re.test(url) || firedAt !== null) return route.continue();
        firedAt = Date.now();
        seen++;
        if (kind === "abort") return route.abort("connectionrefused");
        return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Bridge unreachable" }) });
      };
      const series = [];
      const baseline = await N.read(page);
      await page.route("**/api/**", handler);
      const armedAt = Date.now();
      // sample until the one request has failed and 14 more seconds have passed (max 75 s: some paths are read every 15 or 30 s)
      while (Date.now() - armedAt < 75000) {
        const s = await N.read(page);
        series.push({ t: firedAt === null ? -1 : (Date.now() - firedAt) / 1000, fp: fingerprint(s) });
        if (firedAt !== null && Date.now() - firedAt > 14000) break;
        await page.waitForTimeout(400);
      }
      await page.unroute("**/api/**", handler);
      const all = [{ t: -2, fp: fingerprint(baseline) }, ...series];
      const tr = transitions(all);
      const res = { path: target.key, feeds: target.feeds, requestFailed: seen === 1, waitedForRequestS: firedAt ? (firedAt - armedAt) / 1000 : null, transitions: tr };
      out.results.push(res);
      console.log(`\n── one failed request to ${target.key} (${kind}) — feeds ${target.feeds}${firedAt ? "" : " — NO REQUEST SEEN in 75 s"}`);
      if (Object.keys(tr).length === 0) console.log("   nothing on the page changed");
      for (const [k, steps] of Object.entries(tr)) console.log(`   ${k}: ${fmtSteps(steps)}`);
      if (Object.keys(tr).length > 0) {
        // capture the moment for the first path that changes something, and for the ones that matter most
        if (["status", "runs", "approvals", "kill-switch", "recipes", "activity"].includes(target.key)) {
          // re-arm once more only to photograph the changed state
          let fired2 = null;
          const h2 = async (route) => {
            if (!target.re.test(route.request().url()) || fired2 !== null) return route.continue();
            fired2 = Date.now();
            if (kind === "abort") return route.abort("connectionrefused");
            return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Bridge unreachable" }) });
          };
          await page.route("**/api/**", h2);
          const t = Date.now();
          while (fired2 === null && Date.now() - t < 40000) await page.waitForTimeout(150);
          await page.waitForTimeout(700);
          await page.evaluate(() => window.scrollTo(0, 0));
          await lib.snap(page, record, dir, `one-fetch-${label}-${target.key}`, `about 0.7 s after one request to ${target.key} failed`);
          await page.unroute("**/api/**", h2);
          await page.waitForTimeout(12000); // let it recover before the next path
        }
      }
    }
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e).slice(0, 1200);
    console.log(out.error);
  }
  await p.close();
  lib.writeResult(path.join(dir, `outage-one-fetch-${label}.json`), out);
  console.log(`\nevidence: ${path.join(dir, `outage-one-fetch-${label}.json`)}`);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
