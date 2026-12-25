#!/usr/bin/env node
// Numbers pass, step 1: for every number on the Overview and in the sidebar
// badges, record three things at the same moment and compare them:
//   what the screen shows · what the bridge's API answers · what the matching
//   command prints.
//
//   node numbers-1-three-way.cjs <instance> <dashboard-url> [label]
//
// READ-ONLY. The screen is read, then the API and the commands are asked
// together (about two seconds), then the screen is read again. When the two
// screen readings are equal, the three sources describe the same moment.
//
// Optional environment:
//   NUMBERS_TZ=Pacific/Auckland   the operator's time zone: the browser and the
//                                 commands are run in it (the bridge is not touched)
//
// Writes three-way-<label>.json, three-way-<label>.md and a screenshot under
// $AUDIT_ROOT/evidence/numbers/<instance>/three-way/.
const fs = require("node:fs");
const path = require("node:path");
const N = require("./numbers-lib.cjs");
const { lib } = N;

const hhmm = (ms, tz) =>
  new Date(ms).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", timeZone: tz });
const agoLikeOverview = (ms) => {
  if (ms < 0) ms = 0;
  const sec = Math.floor(ms / 1000);
  const mins = Math.floor(sec / 60);
  const hours = Math.floor(mins / 60);
  if (hours > 0) return `${hours}h ${mins % 60}m ago`;
  if (mins > 0) return `${mins}m ${sec % 60}s ago`;
  return `${sec}s ago`;
};
const minutesOf = (text) => {
  // "1h 15m ago" / "12m 3s ago" / "8s ago" / "1h 15m" / "77m 5s" -> minutes
  if (!text) return null;
  const d = /(\d+)d/.exec(text);
  const h = /(\d+)h/.exec(text);
  const m = /(\d+)m/.exec(text);
  return (d ? Number(d[1]) * 1440 : 0) + (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
};

function buildTable(screen, api, cli, disk, ctx) {
  const rows = [];
  const add = (id, what, onScreen, apiValue, cliValue, verdict, note = "") =>
    rows.push({ id, what, screen: onScreen ?? "(not on screen)", api: apiValue ?? "none", cli: cliValue ?? "none", verdict, note });
  const eq = (...v) => v.every((x) => x === v[0]);
  const s = screen;
  const now = s.at;
  const tz = s.timeZone;

  // ── status line ──────────────────────────────────────────────────────────
  add("SL1", "bridge port", `patchwork · local:${s.statusline.port ?? "—"}`, `/status patchwork.port = ${api.port}`, `status → Port: ${cli.status.port}`, eq(s.statusline.port, api.port, cli.status.port) ? "agree" : "DISAGREE");
  {
    const scr = minutesOf(s.statusline.bridgeText);
    const a = Math.floor(api.uptimeMs / 60000);
    const c = cli.status.uptimeMs == null ? null : Math.floor(cli.status.uptimeMs / 60000);
    const ok = scr != null && Math.abs(scr - a) <= 1 && (c == null || Math.abs(c - a) <= 1);
    add("SL2", "bridge uptime", s.statusline.bridgeText, `/status uptimeMs = ${api.uptimeMs} (${N.formatUptimeLikeOverview(api.uptimeMs)})`, `status → Uptime: ${cli.status.uptimeText}`, ok ? "agree" : "DISAGREE", "same quantity, two formats; the screen value moves only when /status is polled (every 30 s while the live stream is open)");
  }
  {
    const t = api.runsDefault24h;
    const sameRule = s.statusline.ok === t.doneClean && s.statusline.err === t.error;
    const recipeRunsDoneClean = api.runRows.filter((r) => now - r.startedAt < N.DAY && r.status === "done" && !r.hadStepErrors && !/:agent$/.test(r.recipeName)).length;
    const left = t.doneWithStepErrors + t.cancelled + t.interrupted + t.running;
    const unitOk = s.statusline.ok === recipeRunsDoneClean && left === 0;
    add(
      "SL3",
      "runs in 24 h, ok and err",
      s.statusline.runsText,
      `/runs: ${t.rows} rows in 24 h = ${t.recipeRuns} recipe runs + ${t.agentRows} agent-step rows; done ${t.done} (clean ${t.doneClean}, with a failed step ${t.doneWithStepErrors}), error ${t.error}, cancelled ${t.cancelled}, interrupted ${t.interrupted}, running ${t.running}`,
      `none (no runs verb). Terminal dashboard: "${cli.terminal.recentHeading}" prints ${cli.terminal.recentLines.length} lines: ${cli.terminal.recentDone} done, ${cli.terminal.recentError} error, ${cli.terminal.recentRunning} running`,
      !sameRule ? "DISAGREE" : unitOk && cli.terminal.recentRunning === t.running ? "agree" : "DISAGREE",
      `screen follows its own rule over the API rows (${sameRule ? "yes" : "no"}). Recipe runs that finished clean: ${recipeRunsDoneClean}; the screen says ${s.statusline.ok} ok. Rows in neither number: ${left}. The terminal lists log lines, two per run, so finished runs also appear as "running".`,
    );
  }
  add("SL4", "requests waiting for approval", `approvals: ${s.statusline.approvals}`, `/approvals length = ${api.approvalsCount}`, `none ("patchwork approvals" prints a decision report: "${cli.approvals.text.slice(0, 70)}…")`, s.statusline.approvals === api.approvalsCount ? "agree" : "DISAGREE", "no command prints the waiting list or its length");
  add(
    "SL5",
    "halts in 24 h",
    `halts: ${s.statusline.halts}`,
    `/runs/halt-summary?sinceMs=86400000 total = ${api.halt24h.total}`,
    `halts --window 24h → "${cli.halts24h.windowLabel}" Total: ${cli.halts24h.total}; halts (default) → "${cli.halts.windowLabel}" Total: ${cli.halts.total}`,
    eq(s.statusline.halts, api.halt24h.total, cli.halts24h.total) && cli.halts.total === cli.halts24h.total ? "agree" : "DISAGREE",
    cli.halts.total === cli.halts24h.total ? "the default command window held the same runs at this hour" : "the command's default window does not hold what the screen's 24 h holds",
  );
  {
    const scr = s.statusline.killSwitch;
    const a = api.killSwitch?.engaged === true ? "engaged" : api.killSwitch?.engaged === false ? "released" : "unknown";
    const c = cli.killSwitch.engaged === true ? "engaged" : cli.killSwitch.engaged === false ? "released" : "unknown";
    add("SL6", "kill switch", `kill switch: ${scr}`, `/kill-switch engaged = ${api.killSwitch?.engaged}`, `kill-switch status → "${cli.killSwitch.text}"`, eq(scr, a, c) ? "agree" : "DISAGREE");
  }
  add("SL7", "clock", s.statusline.clock, "none (browser clock)", "none", "n/a", `browser zone ${tz}`);

  // ── morning strip ────────────────────────────────────────────────────────
  {
    const decisions = api.approvalsCount + api.outcomesPending;
    const m = /(\d+) decisions?/.exec(s.morning?.title || "");
    const scr = m ? Number(m[1]) : /you're clear/i.test(s.morning?.title || "") && !m ? 0 : null;
    add("MS1", "morning strip, decisions", s.morning?.title ?? null, `approvals ${api.approvalsCount} + verdicts ${api.outcomesPending} = ${decisions}`, `outcomes pending → "${cli.outcomesPending.firstLine.slice(0, 60)}" (${cli.outcomesPending.count}); approvals: none`, scr === decisions ? "agree" : "DISAGREE");
    add("MS2", "morning strip, progress dots", s.morning?.progress ?? null, "derived", "none", "n/a", "accessible name only; three dots on screen");
    const w = /(\d+) waiting/.exec((s.morning?.sections || []).join(" "));
    add("MS3", "morning strip, waiting", w ? `${w[1]} waiting · worst first` : null, `= ${decisions}`, "none", w ? (Number(w[1]) === decisions ? "agree" : "DISAGREE") : decisions === 0 ? "agree" : "DISAGREE");
  }

  // ── 0:attention ──────────────────────────────────────────────────────────
  {
    const t = api.runsDefault24h;
    const sum = api.approvalsCount + api.halt24h.total + t.error + api.outcomesPending;
    const failedRuns = t.error + t.cancelled + t.interrupted;
    const distinct = api.approvalsCount + failedRuns + api.outcomesPending;
    add(
      "AT1",
      "attention header count",
      s.attention.items == null ? null : `· ${s.attention.items} item${s.attention.items === 1 ? "" : "s"} (${s.attention.listed.length} listed)`,
      `approvals ${api.approvalsCount} + halts ${api.halt24h.total} + error runs ${t.error} + verdicts ${api.outcomesPending} = ${sum}; distinct things: ${api.approvalsCount} request(s) + ${failedRuns} failed run(s) + ${api.outcomesPending} verdict(s) = ${distinct}`,
      "none",
      (s.attention.items ?? 0) === distinct ? "agree" : "DISAGREE",
      (s.attention.items ?? 0) === sum ? "the header is the sum of four counts; a failed run is in two of them" : "",
    );
    const newestFailed = api.runRows.filter((r) => now - r.startedAt < N.DAY && ["error", "failed", "cancelled", "interrupted"].includes(r.status)).sort((a, b) => b.startedAt - a.startedAt)[0];
    if (newestFailed) {
      const want = agoLikeOverview(now - newestFailed.startedAt);
      add("AT2", "age of the newest failed run", s.attention.haltedAgo ? `halted ${s.attention.haltedAgo}` : null, `run #${newestFailed.seq} startedAt → ${want}; it ended ${newestFailed.doneAt ? `${newestFailed.doneAt - newestFailed.startedAt} ms later` : "(no end time)"}`, "none (halts prints no time)", Math.abs((minutesOf(s.attention.haltedAgo) ?? -9) - minutesOf(want)) <= 1 ? "agree" : "DISAGREE", "measured from the run's start");
    } else add("AT2", "age of the newest failed run", s.attention.haltedAgo ? `halted ${s.attention.haltedAgo}` : null, "no failed run in 24 h", "none", s.attention.haltedAgo ? "DISAGREE" : "agree");
    const running = api.runsDefault24h.running;
    const scrRunning = /(\d+) running/.exec(s.attention.wire || "");
    add(
      "AT8",
      "runs in progress",
      scrRunning ? `${scrRunning[1]} running` : `(none shown; footer: "${s.attention.wire}")`,
      `/runs status running = ${running}`,
      `terminal dashboard: ${cli.terminal.recentRunning} of ${cli.terminal.recentLines.length} recent lines read "⟳ running"`,
      (scrRunning ? Number(scrRunning[1]) : 0) === running && cli.terminal.recentRunning === running ? "agree" : "DISAGREE",
      cli.terminal.recentRunning !== running ? "the terminal prints each run's start line as a run still running" : "",
    );
    const ap = api.approvals.slice().sort((a, b) => a.requestedAt - b.requestedAt)[0];
    const filed = /filed (.+? ago)/.exec(s.attention.body || "");
    add("AT5", "age of the waiting request", filed ? `filed ${filed[1]}` : null, ap ? `requestedAt → ${agoLikeOverview(now - ap.requestedAt)}` : "nothing waiting", "none", !ap && !filed ? "agree" : ap && filed && Math.abs(minutesOf(filed[1]) - minutesOf(agoLikeOverview(now - ap.requestedAt))) <= 1 ? "agree" : "DISAGREE");
    const foot = /(\d+) approvals? pending/.exec(s.attention.foot || "");
    add("AT6", "attention footer, approvals", foot ? `${foot[1]} approval${foot[1] === "1" ? "" : "s"} pending →` : null, `= ${api.approvalsCount}`, "none", (foot ? Number(foot[1]) : 0) === api.approvalsCount ? "agree" : "DISAGREE");
    const ver = /(\d+) verdicts? pending/.exec(s.attention.foot || "");
    add("AT7", "attention footer, verdicts", ver ? `${ver[1]} verdict(s) pending →` : null, `/outcomes/pending = ${api.outcomesPending}`, `outcomes pending → ${cli.outcomesPending.count}`, (ver ? Number(ver[1]) : 0) === api.outcomesPending && api.outcomesPending === cli.outcomesPending.count ? "agree" : "DISAGREE");
    const lastDone = api.runRows.filter((r) => r.status !== "running" && r.doneAt != null).sort((a, b) => b.doneAt - a.doneAt)[0];
    const lf = /last finished (.+? ago) · (.+)$/.exec(s.attention.wire || "");
    add("AT9", "last finished run", s.attention.wire, lastDone ? `#${lastDone.seq} ${lastDone.recipeName} doneAt → ${agoLikeOverview(now - lastDone.doneAt)}` : "no finished run", "none", lastDone && lf ? (Math.abs(minutesOf(lf[1]) - minutesOf(agoLikeOverview(now - lastDone.doneAt))) <= 1 ? "agree" : "DISAGREE") : !lastDone && !lf ? "agree" : "DISAGREE");
  }

  // ── 1:tail ───────────────────────────────────────────────────────────────
  add("TL1", "hidden connection events", s.tail.plumbing == null ? null : `show plumbing (${s.tail.plumbing})`, `/activity?last=500: ${api.activity.noise} of ${api.activity.returned} entries are connection events`, "none", (s.tail.plumbing ?? 0) === api.activity.noise ? "agree" : "DISAGREE");
  add("TL2", "activity rows", `${s.tail.rows.length} rows`, `${api.activity.returned - api.activity.noise} other entries`, "none", "n/a", "at most 7 rows after merging repeats");
  add("TL4", "where the activity log is", (/· (~\/\S+)/.exec(s.tail.head || "") || [])[1] ?? null, "none", `on disk: ~/.patchwork/activity ${disk.patchworkActivityPathExists ? "exists" : "does not exist"}; the bridge wrote ${disk.files.map((f) => `~/.claude/ide/${f.file}`).join(", ")}`, disk.patchworkActivityPathExists ? "agree" : "DISAGREE", "a path, not a count: the label names a place that is not there");

  // ── 2:fleet ──────────────────────────────────────────────────────────────
  add("FL1", "recipes on / installed", s.fleet.on == null ? null : `· ${s.fleet.on}/${s.fleet.total} on`, `/recipes: ${api.recipesEnabled} enabled of ${api.recipesTotal}`, `recipe list → ${cli.recipeList.enabled} enabled, "${cli.recipeList.total} recipe(s)."; terminal dashboard → "${cli.terminal.recipesActive} recipes active"`, eq(s.fleet.on, api.recipesEnabled, cli.recipeList.enabled) && eq(s.fleet.total, api.recipesTotal, cli.recipeList.total) && cli.terminal.recipesActive === api.recipesEnabled ? "agree" : "DISAGREE", cli.terminal.recipesActive !== api.recipesEnabled ? "the terminal counts recipe files, enabled or not" : "");
  {
    const key = (n) => (n || "").replace(/:(agent|cron|webhook)$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const bits = [];
    let all = true;
    for (const row of s.fleet.rows) {
      const mine = api.runRows.filter((r) => key(r.recipeName) === key(row.name));
      const settled = mine.filter((r) => !["running", "queued", "pending"].includes(r.status));
      const ok = settled.filter((r) => r.status === "done").length;
      const pct = settled.length ? Math.round((ok / settled.length) * 100) : null;
      const clean = settled.filter((r) => r.status === "done" && !r.hadStepErrors && !r.assertionFailures).length;
      const agent = mine.filter((r) => /:agent$/.test(r.recipeName)).length;
      if (typeof row.pct === "number") {
        if (row.pct !== pct) all = false;
        bits.push(`${row.name} ${row.pct}% ← ${ok}/${settled.length} rows done${agent ? ` (${agent} agent-step row)` : ""}${clean !== ok ? `, ${clean} without a failed step or broken contract` : ""}`);
      } else bits.push(`${row.name} ${row.pct} ← ${settled.length} rows`);
    }
    add("FL2", "success share per recipe", s.fleet.rows.map((r) => `${r.name} ${typeof r.pct === "number" ? `${r.pct}%` : r.pct}`).join("; "), bits.join("; "), "none", all ? "agree" : "DISAGREE", "share of settled rows inside the newest 100 rows of /runs");
    add("FL3", "average duration and last run", s.fleet.rows.filter((r) => r.meta).map((r) => `${r.name}: ${r.meta}`).join("; "), "mean durationMs and newest startedAt of the same rows", "none", "n/a", "durations under half a second print as 0s");
    const more = /\+(\d+) more/.exec(s.fleet.more || "");
    add("FL4", "recipes not listed", s.fleet.more, `${api.recipesTotal} − ${s.fleet.rows.length} listed = ${api.recipesTotal - s.fleet.rows.length}`, "none", (more ? Number(more[1]) : 0) === api.recipesTotal - s.fleet.rows.length ? "agree" : "DISAGREE");
  }

  // ── 3:next ───────────────────────────────────────────────────────────────
  {
    const key = (n) => (n || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const bits = [];
    let verdict = "agree";
    for (const row of s.next.rows) {
      const r = api.recipes.find((x) => key(x.name) === key(row.name));
      if (!r || !r.nextRunAt) {
        bits.push(`${row.name}: no nextRunAt`);
        continue;
      }
      const real = hhmm(r.nextRunAt, tz);
      const iso = new Date(r.nextRunAt).toISOString().slice(0, 16).replace("T", " ");
      const mmss = /^(\d+):(\d\d)$/.exec(row.when);
      let same;
      let mark = "";
      if (/^\d\d:\d\d [AP]M$/.test(row.when)) same = row.when === real;
      else if (mmss) same = Math.abs(Number(mmss[1]) * 60 + Number(mmss[2]) - (r.nextRunAt - now) / 1000) <= 10;
      else {
        same = true; // schedule text, no time claimed: nothing to disagree with
        mark = " (schedule text shown; the bridge knows the time)";
      }
      if (!same) {
        verdict = "DISAGREE";
        mark = " ✗";
      }
      bits.push(`${row.name}: "${row.when}" vs nextRunAt ${iso}Z = ${real} in ${tz}${mmss ? ` (${Math.round((r.nextRunAt - now) / 1000)} s away)` : ""}${mark}`);
    }
    add("NX1", "next scheduled runs", s.next.rows.map((r) => `${r.name} ${r.when}`).join("; "), bits.join("; "), "none (no command prints a next run)", verdict, `schedules run in ${api.scheduleTimezone} (${api.scheduleTimezoneSource}); the screen computes the time in the browser's zone (${tz})`);
    const off = api.recipes.filter((r) => (r.schedule || r.trigger === "cron") && r.enabled === false).length;
    const m = /(\d+) scheduled recipes? are off/.exec(s.next.offLink || "");
    add("NX2", "scheduled recipes switched off", s.next.offLink, `/recipes: ${off} scheduled and disabled`, `recipe list → ${cli.recipeList.disabled} disabled (any trigger)`, (m ? Number(m[1]) : 0) === off ? "agree" : "DISAGREE");
  }

  // ── 4:workers ────────────────────────────────────────────────────────────
  add("WK1", "workers", s.workers.rows.length ? `${s.workers.rows.length} rows` : `(“${(s.workers.body || "").slice(0, 60)}”)`, `/workers/shadow workers = ${api.workersCount}`, `workers shadow → "${cli.workersShadow.firstLine.slice(0, 70)}"`, s.workers.rows.length === Math.min(6, api.workersCount) ? "agree" : "DISAGREE", api.workersCount === 0 ? "no worker is installed: rows WK2–WK8 (levels, percentages, gate decisions) have nothing to show" : "");
  add("WK7", "gate decisions", s.workers.gate, `/gate/decisions?limit=6 = ${api.gateDecisions}`, "none without a worker id", /no gate decisions yet/.test(s.workers.gate || "") === (api.gateDecisions === 0) ? "agree" : "DISAGREE");

  // ── 5:vitals ─────────────────────────────────────────────────────────────
  add("VT1", "sessions", `sessions ${s.vitals.sessions}`, `/status activeSessions = ${api.activeSessions}; /health connections = ${api.healthConnections}`, `status → Sessions: ${cli.status.sessions} (status --json: connections ${cli.statusJson.connections}, activeSessions ${cli.statusJson.activeSessions})`, eq(Number(s.vitals.sessions), api.activeSessions, cli.status.sessions) ? "agree" : "DISAGREE", "the screen reads activeSessions; the command prints connections under the same word");
  add(
    "VT2",
    "tool calls in 24 h",
    `tool calls · 24h ${s.vitals.toolCalls}`,
    `/activity?last=500 returned ${api.activity.returned} entries (count ${api.activity.count}), ${api.activity.tool} tool calls; /analytics?windowHours=24 = ${api.analytics24hToolCalls}`,
    `none. On disk the bridge logged ${disk.toolIn24hAllFiles} tool calls in the last 24 h (${disk.files.map((f) => `${f.file}: ${f.toolIn24h}`).join(", ")})`,
    s.vitals.toolCalls === disk.toolIn24hAllFiles ? "agree" : "DISAGREE",
    "the screen counts tool entries among what /activity returned; that log starts empty whenever the bridge starts on a new port",
  );
  add("VT3", "kill switch (vitals)", `kill switch ${s.vitals.killSwitch}`, "= SL6", "= SL6", s.vitals.killSwitch === s.statusline.killSwitch ? "agree" : "DISAGREE");
  add("VT4", "approvals (vitals)", `approvals ${s.vitals.approvals}`, `= ${api.approvalsCount}`, "none", Number.parseInt(s.vitals.approvals, 10) === api.approvalsCount ? "agree" : "DISAGREE");
  add("VT5", "recipes enabled (vitals)", `recipes enabled ${s.vitals.recipesEnabled}`, `= ${api.recipesEnabled} / ${api.recipesTotal}`, `= ${cli.recipeList.enabled} / ${cli.recipeList.total}`, s.vitals.recipesEnabled === `${api.recipesEnabled} / ${api.recipesTotal}` ? "agree" : "DISAGREE");
  add("VT6", "rate budget", s.vitals.rateBudget ? `rate budget ${s.vitals.rateBudget}` : null, `/status toolRateLimit = ${JSON.stringify(api.toolRateLimit)}`, "none", Boolean(s.vitals.rateBudget) === Boolean(api.toolRateLimit) ? "agree" : "DISAGREE", "the row exists only while a session is connected");
  add("VT7", "events in 24 h", s.vitals.heatmapText, `/activity: ${api.activity.nonNoiseIn24h} entries in 24 h that are not connection events`, `none. On disk: ${disk.files.reduce((n, f) => n + f.lines, 0)} lines in ${disk.files.length} log file(s)`, (s.vitals.heatmapCount ?? 0) === api.activity.nonNoiseIn24h ? "agree" : "DISAGREE", "same store and cap as VT2");

  // ── 6:inbox ──────────────────────────────────────────────────────────────
  add("IN1", "inbox unread", s.inbox.unread == null ? s.inbox.head : `· ${s.inbox.unread} unread`, `/inbox items = ${api.inboxCount} (the API keeps no read state)`, `terminal dashboard → "${cli.terminal.inboxHeading}"`, s.inbox.unread === api.inboxCount && cli.terminal.inboxCount === api.inboxCount ? "agree" : "DISAGREE", "unread lives in this browser only; the terminal calls the same notes “pending approval”");
  add("IN2", "inbox rows", `${s.inbox.rows.length} rows, ${s.inbox.rows.filter((r) => r.unread).length} marked NEW`, `newest ${Math.min(3, api.inboxCount)} of ${api.inboxCount}`, "none", s.inbox.rows.length === Math.min(3, api.inboxCount) ? "agree" : "DISAGREE");

  // ── first-run list ───────────────────────────────────────────────────────
  add("FR1", "Get started list", s.firstRun.present ? s.firstRun.title : null, `recipes ${api.recipesTotal}, runs ${api.runs500Rows}, inbox ${api.inboxCount}, connectors listed ${api.connectorsListed} (connected ${api.connectorsConnected})`, "none", s.firstRun.present ? "see note" : "n/a", s.firstRun.present ? s.firstRun.steps.map((x) => `${x.state}: ${x.text.slice(0, 30)}`).join(" | ") : "not drawn: all four steps count as done");

  // ── sidebar and top bar ──────────────────────────────────────────────────
  add("SB1", "Approvals badge", s.sidebar.approvalsBadge ? `${s.sidebar.approvalsBadge.text} (“${s.sidebar.approvalsBadge.ariaLabel}”)` : "(no badge)", `/approvals length = ${api.approvalsCount}`, "none", Number(s.sidebar.approvalsBadge?.text ?? 0) === api.approvalsCount ? "agree" : "DISAGREE");
  add("SB2", "Runs badge", s.sidebar.runsBadge ? `${s.sidebar.runsBadge.text} (“${s.sidebar.runsBadge.ariaLabel}”)` : "(no badge)", `/runs status running = ${api.runsDefault24h.running}`, "none", Number(s.sidebar.runsBadge?.text ?? 0) === api.runsDefault24h.running ? "agree" : "DISAGREE");
  add("SB3", "Live badge (halts)", s.sidebar.liveBadge ? `${s.sidebar.liveBadge.text} (“${s.sidebar.liveBadge.ariaLabel}”)` : "(no badge)", `halt-summary, 24 h = ${api.halt24h.total}${ctx.lastSeenHalts ? `; since this browser last opened Live (${ctx.lastSeenHalts.agoText}) = ${ctx.lastSeenHalts.total}` : "; this browser has never opened Live, so the badge window is 24 h"}`, `halts --window 24h → ${cli.halts24h.total}`, Number(s.sidebar.liveBadge?.text ?? 0) === (ctx.lastSeenHalts ? ctx.lastSeenHalts.total : api.halt24h.total) ? "agree" : "DISAGREE", "the badge counts halts since this browser last opened Live");
  add("SB4", "bell", `${s.header.bellDot ? "dot" : "no dot"}; “${s.header.bellTitle}”`, `= ${api.approvalsCount}`, "none", (num(/(\d+) pending/, s.header.bellTitle) ?? 0) === api.approvalsCount ? "agree" : "DISAGREE");
  add(
    "SB5",
    "bridge version",
    `sidebar Bridge block: “${s.sidebar.bridgeVersionSlot}” ${s.sidebar.bridgePortSlot}`,
    `/status patchwork.version = ${api.statusHasVersionKey ? api.statusVersion : "(no such key)"}`,
    `--version → "${cli.version.text}"; terminal dashboard → "${cli.terminal.header}"`,
    /^v\d/.test(s.sidebar.bridgeVersionSlot || "") && cli.version.text.includes((s.sidebar.bridgeVersionSlot || "").slice(1)) && cli.version.text.includes(cli.terminal.version) ? "agree" : "DISAGREE",
    "three answers to “which version is running”",
  );
  add("SB6", "connection pill", `${s.header.pill} (hover: “${s.header.pillTitle}”)`, `/status answered; port ${api.port}`, `status → "${cli.status.text.split("\n")[0]}"`, /Connected/.test(s.header.pill || "") && cli.status.exit === 0 ? "agree" : "DISAGREE", "“this Mac” is fixed text");
  return rows;
}
const num = N.num;

function toMarkdown(rows) {
  const esc = (v) => String(v).replace(/\|/g, "\\|").replace(/\n/g, " ");
  const out = ["| ID | Number | On screen | Bridge API | Command | Verdict | Note |", "|---|---|---|---|---|---|---|"];
  for (const r of rows) out.push(`| ${r.id} | ${esc(r.what)} | ${esc(r.screen)} | ${esc(r.api)} | ${esc(r.cli)} | ${r.verdict === "DISAGREE" ? "**disagree**" : r.verdict} | ${esc(r.note)} |`);
  return out.join("\n");
}

(async () => {
  const [instance, base, label = "now"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-1-three-way.cjs <instance> <dashboard-url> [label]");
    process.exit(2);
  }
  const tz = process.env.NUMBERS_TZ || "";
  const dir = N.evidenceDir(instance, "three-way");
  const out = { instance, label, operatorTimeZone: tz || "(machine: UTC)", startedAt: new Date().toISOString(), loadAverage: N.loadAverage() };
  const p = await N.openOverview(instance, base, { tz: tz || undefined, trace: path.join(dir, `three-way-${label}.trace.zip`) });
  try {
    // The sidebar's halts badge is fetched on its own slower timer.
    const t0 = Date.now();
    let first = await N.read(p.page);
    while (!first.sidebar.liveBadge && first.statusline.halts > 0 && Date.now() - t0 < 70000) {
      await p.page.waitForTimeout(3000);
      first = await N.read(p.page);
    }
    out.waitedForBadgesMs = Date.now() - t0;
    const lastSeenRaw = await p.page.evaluate(() => window.localStorage.getItem("patchwork.haltsLastSeenAt"));
    const [api, cli] = await Promise.all([N.apiSnapshot(instance), N.cliSnapshot(instance, tz ? `TZ=${tz}` : "")]);
    const disk = N.activityFilesOnDisk(instance);
    const second = await N.read(p.page);
    out.screenReadAt = [new Date(first.at).toISOString(), new Date(second.at).toISOString()];
    out.screenUnchangedAcrossReadings = N.stableKey(first) === N.stableKey(second);
    out.secondsBetweenScreenReadings = Math.round((second.at - first.at) / 100) / 10;
    const ctx = {};
    if (lastSeenRaw) {
      const since = Math.min(N.DAY, Date.now() - Number(lastSeenRaw));
      const h = await N.bridge(instance, "GET", `/runs/halt-summary?sinceMs=${since}`);
      ctx.lastSeenHalts = { total: h.total ?? null, agoText: `${Math.round(since / 1000)} s ago` };
    }
    await lib.snap(p.page, p.record, dir, `three-way-${label}`, "Overview at the moment of the three-way reading");
    await p.page.screenshot({ path: path.join(dir, `three-way-${label}-full.png`), fullPage: true });
    out.screen = second;
    out.screenFirstReading = { statusline: first.statusline, attention: { head: first.attention.head }, vitals: first.vitals.rows, sidebar: first.sidebar.badges };
    out.api = api;
    out.cli = cli;
    out.disk = disk;
    out.table = buildTable(second, api, cli, disk, ctx);
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e).slice(0, 1500);
    await lib.snap(p.page, p.record, dir, `three-way-${label}-error`, "script failed here").catch(() => {});
  }
  out.httpFailures = p.record.failed;
  out.consoleErrors = p.record.consoleErrors;
  await p.close();
  lib.writeResult(path.join(dir, `three-way-${label}.json`), out);
  if (out.table) {
    fs.writeFileSync(path.join(dir, `three-way-${label}.md`), `${toMarkdown(out.table)}\n`);
    const dis = out.table.filter((r) => r.verdict === "DISAGREE");
    const agree = out.table.filter((r) => r.verdict === "agree");
    for (const r of out.table) console.log(`${r.verdict.padEnd(8)} ${r.id.padEnd(4)} ${r.what}: ${String(r.screen).slice(0, 90)}`);
    console.log(`\n${agree.length} agree · ${dis.length} disagree · ${out.table.length - agree.length - dis.length} not comparable; screen unchanged across the two readings: ${out.screenUnchangedAcrossReadings} (${out.secondsBetweenScreenReadings} s apart)`);
    for (const r of dis) console.log(`\n✗ ${r.id} ${r.what}\n   screen: ${r.screen}\n   api:    ${r.api}\n   cli:    ${r.cli}\n   note:   ${r.note}`);
  } else console.log(out.error);
  console.log(`\nevidence: ${path.join(dir, `three-way-${label}.json`)}`);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
