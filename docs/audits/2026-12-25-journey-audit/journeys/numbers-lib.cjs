// Shared helpers for the "numbers" pass: for every number on the Overview and
// in the sidebar badges, read three things and compare them:
//   1. what the screen shows (read from the page, never from the API),
//   2. what the bridge's API answers (harness/bridge.sh),
//   3. what the matching command prints (harness/auditenv.sh <i> patchwork ...).
//
// Nothing in this file clicks. Readers only.
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const HARNESS = process.env.HARNESS || path.join(__dirname, "..", "harness");
const lib = require(path.join(HARNESS, "lib.cjs"));

const DAY = 86400000;
// The six lifecycle events the Overview hides as "plumbing"
// (read: dashboard/src/lib/activityNoise.ts).
const NOISE_EVENTS = new Set([
  "claude_connected",
  "claude_disconnected",
  "grace_started",
  "grace_expired",
  "extension_connected",
  "extension_disconnected",
]);

function evidenceDir(instance, tag) {
  const dir = path.join(lib.auditRoot(), "evidence", "numbers", instance, tag);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function workspace(instance) {
  return path.join(lib.homeDir(instance), "projects", "demo-app");
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, { env: process.env, ...opts });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("close", (code) => resolve({ exit: code, ms: Date.now() - t0, stdout, stderr }));
    child.on("error", (e) => resolve({ exit: -1, ms: Date.now() - t0, stdout, stderr: String(e) }));
  });
}

/** Ask the instance's bridge directly. For checking, never for acting on a journey. */
async function bridge(instance, method, route, body) {
  const args = [instance, method, route];
  if (body) args.push(body);
  const r = await run(path.join(HARNESS, "bridge.sh"), args);
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { parseError: true, httpBody: (r.stdout || "").slice(0, 400), stderr: (r.stderr || "").slice(0, 300), exit: r.exit };
  }
}

function bridgeSync(instance, method, route, body) {
  const args = [instance, method, route];
  if (body) args.push(body);
  const r = spawnSync(path.join(HARNESS, "bridge.sh"), args, { encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { parseError: true, httpBody: (r.stdout || "").slice(0, 400), stderr: (r.stderr || "").slice(0, 300), exit: r.status };
  }
}

const SECRET_KEY = /token|secret|password|authorization/i;
function redact(o) {
  if (Array.isArray(o)) return o.map(redact);
  if (o && typeof o === "object") {
    const out = {};
    for (const [k, v] of Object.entries(o)) out[k] = SECRET_KEY.test(k) ? "<redacted>" : redact(v);
    return out;
  }
  return o;
}

/** Run the product's CLI as the install's own user, in its workspace. extraEnv e.g. "TZ=Pacific/Auckland". */
async function cli(instance, args, extraEnv = "") {
  const env = { ...process.env };
  if (extraEnv) env.AUDIT_EXTRA_ENV = extraEnv;
  const r = await run(path.join(HARNESS, "auditenv.sh"), [instance, "patchwork", ...args], { cwd: workspace(instance), env });
  return { command: `${extraEnv ? `${extraEnv} ` : ""}patchwork ${args.join(" ")}`, ...r };
}

/** The terminal dashboard, printed once because stdout is not a terminal. Colour codes stripped. */
async function cliTerminalDashboard(instance) {
  const r = await run(path.join(HARNESS, "auditenv.sh"), [instance, "bash", "-c", "patchwork </dev/null | cat"], { cwd: workspace(instance) });
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal colour codes
  const text = r.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  return { command: "patchwork </dev/null | cat", ...r, stdout: text };
}

const num = (re, s) => {
  const m = re.exec(s || "");
  return m ? Number(m[1]) : null;
};

/** Every bridge answer the Overview's numbers are built from, taken together. */
async function apiSnapshot(instance) {
  const t0 = Date.now();
  const routes = {
    status: "/status",
    health: "/health",
    killSwitch: "/kill-switch",
    approvals: "/approvals",
    recipes: "/recipes",
    runsDefault: "/runs",
    runs500: "/runs?limit=500",
    halt24h: "/runs/halt-summary?sinceMs=86400000",
    haltDefault: "/runs/halt-summary",
    activity: "/activity?last=500",
    analytics24h: "/analytics?windowHours=24",
    inbox: "/inbox",
    outcomesPending: "/outcomes/pending",
    workersShadow: "/workers/shadow",
    gateDecisions: "/gate/decisions?limit=6",
    connections: "/connections",
  };
  const keys = Object.keys(routes);
  const answers = await Promise.all(keys.map((k) => bridge(instance, "GET", routes[k])));
  const raw = {};
  keys.forEach((k, i) => {
    raw[k] = answers[i];
  });
  const now = Date.now();
  const runsDefault = raw.runsDefault.runs || [];
  const runs500 = raw.runs500.runs || [];
  const in24 = (rows) => rows.filter((r) => now - (r.startedAt ?? r.createdAt ?? 0) < DAY);
  const tally = (rows) => {
    const t = { rows: rows.length, done: 0, doneClean: 0, doneWithStepErrors: 0, doneWithAssertionFailures: 0, error: 0, cancelled: 0, interrupted: 0, running: 0, agentRows: 0, replayRows: 0, recipeRuns: 0 };
    for (const r of rows) {
      const agent = /:agent$/.test(r.recipeName || "");
      if (agent) t.agentRows++;
      else t.recipeRuns++;
      if (r.replay) t.replayRows++;
      if (r.status === "done") {
        t.done++;
        if (r.hadStepErrors) t.doneWithStepErrors++;
        else t.doneClean++;
        if (Array.isArray(r.assertionFailures) && r.assertionFailures.length) t.doneWithAssertionFailures++;
      } else if (Object.hasOwn(t, r.status)) t[r.status]++;
    }
    return t;
  };
  const events = raw.activity.events || [];
  const at = (e) => (typeof e.at === "number" ? e.at : Date.parse(e.timestamp));
  const toolEvents = events.filter((e) => e.kind === "tool");
  const nonNoise = events.filter((e) => !(e.kind === "lifecycle" && NOISE_EVENTS.has(e.event)));
  const recipes = raw.recipes.recipes || [];
  const approvals = Array.isArray(raw.approvals) ? raw.approvals : [];
  const inboxItems = raw.inbox.items || [];
  const pending = raw.outcomesPending.pending || [];
  const connectors = raw.connections.connectors || (Array.isArray(raw.connections) ? raw.connections : []);
  const d = {
    takenAt: new Date(t0).toISOString(),
    tookMs: Date.now() - t0,
    port: raw.status?.patchwork?.port ?? null,
    uptimeMs: raw.status?.uptimeMs ?? null,
    healthUptimeMs: raw.health?.uptimeMs ?? null,
    activeSessions: raw.status?.activeSessions ?? null,
    healthConnections: raw.health?.connections ?? null,
    healthActiveSessions: raw.health?.activeSessions ?? null,
    toolRateLimit: raw.status?.toolRateLimit ?? null,
    statusVersion: raw.status?.patchwork?.version ?? null,
    statusHasVersionKey: Boolean(raw.status?.patchwork && Object.hasOwn(raw.status.patchwork, "version")),
    scheduleTimezone: raw.status?.patchwork?.timezone ?? null,
    scheduleTimezoneSource: raw.status?.patchwork?.timezoneSource ?? null,
    killSwitch: raw.killSwitch,
    approvals: approvals.map((a) => ({ callId: a.callId, toolName: a.toolName, tier: a.tier, requestedAt: a.requestedAt, expiresAt: a.expiresAt, sessionId: a.sessionId })),
    approvalsCount: approvals.length,
    recipes: recipes.map((r) => ({ name: r.name, trigger: r.trigger, schedule: r.schedule ?? null, enabled: r.enabled, nextRunAt: r.nextRunAt ?? null })),
    recipesTotal: recipes.length,
    recipesEnabled: recipes.filter((r) => r.enabled !== false).length,
    runsDefaultRows: runsDefault.length,
    runsDefault24h: tally(in24(runsDefault)),
    runs500Rows: runs500.length,
    runs50024h: tally(in24(runs500)),
    runRows: runs500.map((r) => ({
      seq: r.seq,
      recipeName: r.recipeName,
      trigger: r.trigger,
      status: r.status,
      hadStepErrors: r.hadStepErrors ?? null,
      assertionFailures: Array.isArray(r.assertionFailures) ? r.assertionFailures.length : 0,
      replay: r.replay ?? false,
      startedAt: r.startedAt,
      doneAt: r.doneAt ?? null,
      durationMs: r.durationMs ?? null,
      hasRunLevelHaltReason: Object.hasOwn(r, "haltReason"),
      steps: (r.stepResults || []).map((s) => ({ id: s.id, status: s.status, haltCategory: s.haltCategory ?? null })),
    })),
    halt24h: { total: raw.halt24h.total ?? null, byCategory: raw.halt24h.byCategory ?? null, recentSeqs: (raw.halt24h.recent || []).map((h) => h.runSeq) },
    haltDefaultWindow: { total: raw.haltDefault.total ?? null },
    activity: {
      count: raw.activity.count ?? null,
      returned: events.length,
      tool: toolEvents.length,
      toolIn24h: toolEvents.filter((e) => now - at(e) < DAY).length,
      noise: events.length - nonNoise.length,
      nonNoiseIn24h: nonNoise.filter((e) => now - at(e) < DAY && at(e) <= now).length,
      oldest: events.length ? new Date(Math.min(...events.map(at))).toISOString() : null,
      newest: events.length ? new Date(Math.max(...events.map(at))).toISOString() : null,
    },
    analytics24hToolCalls: (raw.analytics24h.topTools || []).reduce((s, t) => s + (t.calls || 0), 0),
    analytics24hTools: (raw.analytics24h.topTools || []).length,
    inboxItems: inboxItems.map((i) => ({ name: i.name, modifiedAt: i.modifiedAt })),
    inboxCount: inboxItems.length,
    outcomesPending: pending.length,
    workers: (raw.workersShadow.workers || []).map((w) => ({ name: w.name, workerId: w.workerId, autonomyCeiling: w.autonomyCeiling, agreed: w.agreed, compared: w.compared })),
    workersCount: (raw.workersShadow.workers || []).length,
    gateDecisions: (raw.gateDecisions.decisions || []).length,
    connectorsListed: connectors.length,
    connectorsConnected: connectors.filter((c) => c.status === "connected" || c.connected === true).length,
    errors: Object.fromEntries(Object.entries(raw).filter(([, v]) => v && v.parseError).map(([k, v]) => [k, v])),
  };
  return d;
}

/**
 * What the install itself wrote to disk about tool calls: every activity log
 * the bridge has kept for this home, whatever port it was listening on.
 * (read: src/bridge.ts — the log is `<~/.claude>/ide/activity-<port>.jsonl`.)
 */
function activityFilesOnDisk(instance) {
  const dir = path.join(lib.homeDir(instance), ".claude", "ide");
  const now = Date.now();
  const files = [];
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => /^activity-\d+\.jsonl$/.test(f));
  } catch {
    names = [];
  }
  for (const f of names) {
    let lines = [];
    try {
      lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean);
    } catch {
      lines = [];
    }
    let tool = 0;
    let toolIn24h = 0;
    let first = null;
    let last = null;
    for (const line of lines) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const t = Date.parse(e.timestamp);
      if (Number.isFinite(t)) {
        if (first === null || t < first) first = t;
        if (last === null || t > last) last = t;
      }
      if (e.kind === "tool") {
        tool++;
        if (Number.isFinite(t) && now - t < DAY) toolIn24h++;
      }
    }
    files.push({ file: f, port: Number(/(\d+)/.exec(f)[1]), lines: lines.length, tool, toolIn24h, first: first && new Date(first).toISOString(), last: last && new Date(last).toISOString() });
  }
  return {
    files,
    toolIn24hAllFiles: files.reduce((s, f) => s + f.toolIn24h, 0),
    patchworkActivityPathExists: fs.existsSync(path.join(lib.homeDir(instance), ".patchwork", "activity")),
  };
}

/** The matching commands, run together. */
async function cliSnapshot(instance, extraEnv = "") {
  const t0 = Date.now();
  const [version, status, statusJson, recipeList, killSwitch, halts, halts24h, halts24hJson, outcomes, approvals, workersShadow, terminal] = await Promise.all([
    cli(instance, ["--version"], extraEnv),
    cli(instance, ["status"], extraEnv),
    cli(instance, ["status", "--json"], extraEnv),
    cli(instance, ["recipe", "list"], extraEnv),
    cli(instance, ["kill-switch", "status"], extraEnv),
    cli(instance, ["halts"], extraEnv),
    cli(instance, ["halts", "--window", "24h"], extraEnv),
    cli(instance, ["halts", "--window", "24h", "--json"], extraEnv),
    cli(instance, ["outcomes", "pending"], extraEnv),
    cli(instance, ["approvals"], extraEnv),
    cli(instance, ["workers", "shadow"], extraEnv),
    cliTerminalDashboard(instance),
  ]);
  let sj = null;
  try {
    sj = redact(JSON.parse(statusJson.stdout));
  } catch {
    sj = null;
  }
  let hj = null;
  try {
    hj = JSON.parse(halts24hJson.stdout);
  } catch {
    hj = null;
  }
  const uptime = /Uptime:\s+(?:(\d+)m\s+)?(\d+)s/.exec(status.stdout);
  const recipeRows = recipeList.stdout
    .split("\n")
    .map((l) => /^(\S+)\s+(\S+)\s+(enabled|disabled)\b/.exec(l))
    .filter(Boolean)
    .map((m) => ({ name: m[1], trigger: m[2], status: m[3] }));
  const termRuns = terminal.stdout
    .split("\n")
    .filter((l) => /✓ done|✗ error|⟳ running|\binterrupted\b|\bcancelled\b/.test(l) && /\[\d+[smhd] ago\]/.test(l))
    .map((l) => l.replace(/\s+/g, " ").trim());
  const haltsOf = (r) => ({
    exit: r.exit,
    windowLabel: (/^Halts\s+—\s+(.+)$/m.exec(r.stdout) || [])[1]?.trim() ?? null,
    total: num(/^Total:\s*(\d+)/m, r.stdout),
    firstLines: r.stdout.split("\n").slice(0, 3).join(" / "),
  });
  return {
    takenAt: new Date(t0).toISOString(),
    tookMs: Date.now() - t0,
    extraEnv: extraEnv || null,
    version: { text: version.stdout.trim(), exit: version.exit },
    status: {
      exit: status.exit,
      text: status.stdout.trim().replace(/\n\s+PID:.*$/m, ""),
      port: num(/Port:\s+(\d+)/, status.stdout),
      uptimeText: (/Uptime:\s+(.+)$/m.exec(status.stdout) || [])[1]?.trim() ?? null,
      uptimeMs: uptime ? (Number(uptime[1] || 0) * 60 + Number(uptime[2])) * 1000 : null,
      sessions: num(/Sessions:\s+(\d+)/, status.stdout),
    },
    statusJson: sj ? { port: Number(sj.port), uptimeMs: sj.uptimeMs, connections: sj.connections, activeSessions: sj.activeSessions } : { unparsed: statusJson.stdout.slice(0, 200) },
    recipeList: {
      exit: recipeList.exit,
      total: num(/^(\d+) recipe\(s\)\./m, recipeList.stdout),
      enabled: recipeRows.filter((r) => r.status === "enabled").length,
      disabled: recipeRows.filter((r) => r.status === "disabled").length,
      rows: recipeRows,
    },
    killSwitch: { exit: killSwitch.exit, text: killSwitch.stdout.trim(), engaged: /ENGAGED/.test(killSwitch.stdout) ? true : /released/.test(killSwitch.stdout) ? false : null },
    halts: haltsOf(halts),
    halts24h: haltsOf(halts24h),
    halts24hJson: hj ? { total: hj.total, byCategory: hj.byCategory } : null,
    outcomesPending: { exit: outcomes.exit, firstLine: outcomes.stdout.trim().split("\n")[0], count: num(/^(\d+) filing/m, outcomes.stdout) ?? (/No filings awaiting/.test(outcomes.stdout) ? 0 : null) },
    approvals: { exit: approvals.exit, text: approvals.stdout.trim().replace(/\s+/g, " ").slice(0, 300) },
    workersShadow: { exit: workersShadow.exit, firstLine: workersShadow.stdout.trim().split("\n")[0].replace(lib.homeDir(instance), "~") },
    terminal: {
      exit: terminal.exit,
      header: terminal.stdout.split("\n")[0].replace(/\s+/g, " ").trim(),
      version: (/Patchwork OS\s+v(\S+)/.exec(terminal.stdout) || [])[1] ?? null,
      recipesActive: num(/(\d+)\s+recipes active/, terminal.stdout),
      recentHeading: (/^RECENT.*$/m.exec(terminal.stdout) || [])[0] ?? null,
      recentLines: termRuns,
      recentRunning: termRuns.filter((l) => /⟳ running/.test(l)).length,
      recentDone: termRuns.filter((l) => /✓ done/.test(l)).length,
      recentError: termRuns.filter((l) => /✗ error/.test(l)).length,
      inboxHeading: (/^INBOX.*$/m.exec(terminal.stdout) || [])[0] ?? null,
      inboxCount: num(/^INBOX \((\d+)/m, terminal.stdout),
    },
  };
}

/** Everything a person can read as a number on the Overview and in the sidebar. Runs inside the page. */
function readNumbersInPage() {
  const flat = (s) => (s == null ? null : s.replace(/\s+/g, " ").trim());
  const txt = (el) => (el ? flat(el.innerText) : null);
  const q = (sel, root = document) => root.querySelector(sel);
  const qa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const n = (re, s) => {
    const m = re.exec(s || "");
    return m ? Number(m[1]) : null;
  };
  const pane = (i) => q(`section.td-pane[data-pane-index="${i}"]`);
  const paneHead = (i) => txt(q(".td-pane-head", pane(i) || document.createElement("div")));
  const paneBody = (i) => txt(q(".td-pane-body", pane(i) || document.createElement("div")));
  const segs = qa(".td-statusline .td-seg").map((s) => flat(s.innerText));
  const statusText = segs.join(" | ");
  const kv = {};
  for (const row of qa(".td-kv-row", pane(5) || document)) {
    const label = txt(q(".td-muted", row));
    const strong = q("strong", row);
    kv[label] = { text: txt(strong), title: q("[title]", row)?.getAttribute("title") ?? null };
  }
  const titled = qa("main [title], aside.app-sidebar [title], header [title]")
    .filter((el) => el.offsetParent !== null || el.getClientRects().length > 0)
    .map((el) => ({ text: flat(el.innerText || "").slice(0, 80), title: el.getAttribute("title") }))
    .filter((t) => t.title && !/^\d+ events?(, \d+ errors?)?, \d+h-\d+h ago$/.test(t.title));
  const heatCells = qa(".td-heatmap .td-heatmap-cell").map((c) => ({ title: c.getAttribute("title"), cls: c.className.replace("td-heatmap-cell", "").trim() }));
  const clock = q(".td-statusline .td-clock");
  const bell = q(".topbar-bell");
  const badges = qa("aside.app-sidebar a.app-nav-link")
    .filter((a) => a.querySelector(".nav-badge"))
    .map((a) => ({ label: flat(a.innerText).replace(/\s*\d+\+?$/, ""), text: txt(a.querySelector(".nav-badge")), ariaLabel: a.querySelector(".nav-badge").getAttribute("aria-label"), live: a.querySelector(".nav-badge").classList.contains("is-live") }));
  const badge = (label) => badges.find((b) => b.label === label) || null;
  // Banners sit in <main> above the page content and carry no class names:
  // read every strip there by its role and its words.
  const strips = Array.from(q("main#main-content")?.children ?? [])
    .filter((el) => !el.classList.contains("app-content"))
    .map((el) => ({ role: el.getAttribute("role"), text: flat(el.innerText || "").slice(0, 320) }))
    .filter((s) => s.text);
  const strip = (re) => strips.find((s) => re.test(s.text))?.text ?? null;
  const today = q(".td-today") || q(".td-today-done");
  return {
    at: Date.now(),
    url: location.pathname + location.search,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    statusline: {
      segs,
      port: n(/local:(\d+)/, statusText),
      bridgeText: segs.find((s) => /^● /.test(s)) ?? null,
      runsText: segs.find((s) => /^runs 24h/.test(s)) ?? null,
      ok: n(/runs 24h:\s*(\d+)\s*ok/, statusText),
      err: n(/·\s*(\d+)\s*err/, statusText),
      approvals: n(/approvals:\s*(\d+)/, statusText),
      halts: n(/halts:\s*(\d+)/, statusText),
      killSwitch: (/kill switch:\s*(\w+)/.exec(statusText) || [])[1] ?? null,
      clock: txt(clock),
      clockIsStaleWarning: clock ? clock.classList.contains("td-warn") : null,
    },
    header: {
      pill: txt(q(".identity-pill")),
      pillTitle: q(".identity-pill")?.getAttribute("title") ?? null,
      bellAriaLabel: bell?.getAttribute("aria-label") ?? null,
      bellTitle: bell?.getAttribute("title") ?? null,
      bellDot: Boolean(q(".topbar-bell-dot")),
      ticker: txt(q(".activity-ticker")) ?? null,
    },
    sidebar: {
      navMode: txt(q("button.nav-mode-toggle")),
      badges,
      approvalsBadge: badge("Approvals"),
      runsBadge: badge("Runs"),
      liveBadge: badge("Live") || badge("Activity"),
      bridgeBlock: txt(q(".app-sidebar-bridge")),
      bridgeVersionSlot: txt(q(".app-sidebar-bridge-version")),
      bridgePortSlot: txt(q(".app-sidebar-bridge-port")),
      bridgeDot: q(".app-sidebar-bridge-dot")?.getAttribute("title") ?? null,
    },
    banners: {
      all: strips,
      offline: strip(/^Bridge offline\./),
      staleness: strip(/^Data as of|may be out of date|reconnecting/i),
      killSwitch: strip(/kill-switch is ENGAGED/i),
      liveRunsStrip: txt(q(".global-live-runs-strip")) ?? null,
    },
    firstRun: (() => {
      const el = q("section.first-run-checklist");
      if (!el) return { present: false };
      return { present: true, title: txt(q(".first-run-title-sub", el)) ?? txt(el).slice(0, 80), steps: qa("li.first-run-step", el).map((li) => ({ state: li.getAttribute("data-state"), text: flat(li.innerText).slice(0, 80) })) };
    })(),
    morning: today
      ? {
          title: txt(q(".td-today-title")) ?? txt(today),
          progress: q(".td-today-progress")?.getAttribute("aria-label") ?? null,
          sections: qa(".td-today-sec").map((s) => txt(s)),
        }
      : null,
    attention: {
      head: paneHead(0),
      items: n(/·\s*(\d+)\s*items?/, paneHead(0)),
      haltedAgo: (/halted (.+? ago)/.exec(paneHead(0) || "") || [])[1] ?? null,
      listed: qa(".td-attention-item", pane(0) || document).map((i) => flat(i.innerText)),
      listedHalted: qa(".td-attention-item", pane(0) || document).filter((i) => i.querySelector(".td-pill-err")).length,
      listedRunning: qa(".td-attention-item.td-attention-live", pane(0) || document).length,
      reasonLines: qa(".td-attention-reason", pane(0) || document).map((i) => flat(i.innerText)),
      foot: txt(q(".td-attention-foot", pane(0) || document)),
      wire: txt(q(".td-attention-wire", pane(0) || document)),
      empty: txt(q(".td-empty-line", pane(0) || document)),
      errorRow: txt(q(".td-error-row", pane(0) || document)),
      mutedRow: txt(q(".td-muted-row", pane(0) || document)),
      body: paneBody(0),
    },
    tail: {
      head: paneHead(1),
      plumbing: n(/show plumbing \((\d+)\)/, paneHead(1)),
      rows: qa(".td-tail-row", pane(1) || document).map((r) => flat(r.innerText)),
      empty: txt(q(".td-empty-line", pane(1) || document)),
      errorRow: txt(q(".td-error-row", pane(1) || document)),
    },
    fleet: {
      head: paneHead(2),
      on: n(/·\s*(\d+)\s*\/\s*\d+\s*on/, paneHead(2)),
      total: n(/·\s*\d+\s*\/\s*(\d+)\s*on/, paneHead(2)),
      rows: qa(".td-fleet-row", pane(2) || document).map((r) => ({
        name: txt(q(".td-fleet-name", r)),
        trigger: txt(q(".td-fleet-trigger", r)),
        bar: (q(".td-fleet-bar", r)?.innerText || "").replace(/\s+/g, ""),
        blocks: qa(".td-fleet-bar span", r).map((b) => b.className.replace("td-blk-", "")),
        pct: (() => {
          const top = txt(q(".td-fleet-row-top", r)) || "";
          const m = /(\d+)%\s*$/.exec(top);
          return m ? Number(m[1]) : /—\s*$/.test(top) ? "—" : /off\s*$/.test(top) ? "off" : null;
        })(),
        meta: txt(q(".td-fleet-meta", r)),
        glyphTitle: q(".td-fleet-glyph", r)?.getAttribute("title") ?? null,
      })),
      more: txt(q(".td-more-link", pane(2) || document)),
      empty: txt(q(".td-empty-line", pane(2) || document)),
      errorRow: txt(q(".td-error-row", pane(2) || document)),
    },
    next: {
      head: paneHead(3),
      rows: qa(".td-next-row", pane(3) || document).map((r) => ({ name: txt(q(".td-next-name", r)), when: txt(q("span.td-muted", r)) })),
      offLink: txt(q(".td-more-link", pane(3) || document)),
      empty: txt(q(".td-empty-line", pane(3) || document)),
      errorRow: txt(q(".td-error-row", pane(3) || document)),
    },
    workers: {
      head: paneHead(4),
      rows: qa(".td-worker-row", pane(4) || document).map((r) => flat(r.innerText)),
      reviewRows: qa(".td-worker-review-row", pane(4) || document).map((r) => flat(r.innerText)),
      gate: txt(q(".td-gate-activity", pane(4) || document)),
      body: paneBody(4),
    },
    vitals: {
      rows: kv,
      sessions: kv.sessions?.text ?? null,
      toolCalls: kv["tool calls · 24h"] ? Number(kv["tool calls · 24h"].text) : null,
      killSwitch: kv["kill switch"]?.text ?? null,
      approvals: kv.approvals?.text ?? null,
      recipesEnabled: kv["recipes enabled"]?.text ?? null,
      rateBudget: kv["rate budget"]?.text ?? null,
      heatmapCount: n(/(\d+) events? in the last 24h/, txt(q(".td-heatmap-count")) || ""),
      heatmapText: txt(q(".td-heatmap-count")),
      heatmapCellsWithEvents: heatCells.filter((c) => !/^0 events/.test(c.title || "")).map((c) => c.title),
      heatmapErrorCells: heatCells.filter((c) => /er/.test(c.cls)).length,
      heatmapTitle: q(".td-heatmap")?.getAttribute("title") ?? null,
    },
    inbox: {
      head: paneHead(6),
      unread: n(/·\s*(\d+)\s*unread/, paneHead(6)),
      rows: qa("a.td-inbox-row", pane(6) || document).map((r) => ({ text: flat(r.innerText), unread: r.classList.contains("td-inbox-row-unread") })),
      more: txt(q(".td-more-link", pane(6) || document)),
      empty: txt(q(".td-empty-line", pane(6) || document)),
      errorRow: txt(q(".td-error-row", pane(6) || document)),
    },
    copilot: { messages: qa(".td-copilot-msg-bot").map((m) => flat(m.innerText)) },
    tooltips: titled,
    paneHeads: [0, 1, 2, 3, 4, 5, 6].map((i) => paneHead(i)),
  };
}

/** A fresh Advanced-menu profile, signed in and settled on the Overview. `tz` sets the browser's time zone. */
async function openOverview(instance, base, opts = {}) {
  const prevTz = process.env.TZ;
  if (opts.tz) process.env.TZ = opts.tz; // Chromium takes its zone from the environment it is launched in
  const profile = await lib.openProfile("desktop", { storage: { "patchwork.navMode": "advanced", ...(opts.storage || {}) }, trace: opts.trace });
  if (opts.tz) {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  }
  profile.dialogs = [];
  profile.page.on("dialog", (d) => {
    profile.dialogs.push({ type: d.type(), message: d.message(), at: new Date().toISOString() });
    d.dismiss().catch(() => {});
  });
  await lib.signIn(profile.page, base, instance);
  await profile.page
    .locator('section[aria-label="Needs your attention"]')
    .locator(".td-attention-item, .td-empty-line, .td-error-row")
    .first()
    .waitFor({ timeout: 20000 })
    .catch(() => {});
  await lib.settle(profile.page, opts.settleMs ?? 6500); // longer than one 5 s poll, so this is never a first-paint reading
  return profile;
}

const read = (page) => page.evaluate(readNumbersInPage);

/** The numbers that should not move by themselves between two readings a few seconds apart. */
function stableKey(s) {
  return JSON.stringify([
    s.statusline.ok,
    s.statusline.err,
    s.statusline.approvals,
    s.statusline.halts,
    s.statusline.killSwitch,
    s.attention.items,
    s.attention.listed.length,
    s.fleet.on,
    s.fleet.total,
    s.fleet.rows.map((r) => r.pct),
    s.vitals.sessions,
    s.vitals.toolCalls,
    s.vitals.heatmapCount,
    s.inbox.unread,
    s.sidebar.badges.map((b) => b.text),
  ]);
}

function loadAverage() {
  try {
    return fs.readFileSync("/proc/loadavg", "utf8").trim();
  } catch {
    return null;
  }
}

function formatUptimeLikeOverview(ms) {
  const sec = Math.floor(ms / 1000);
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${sec}s`;
}

module.exports = {
  HARNESS,
  lib,
  DAY,
  NOISE_EVENTS,
  evidenceDir,
  workspace,
  run,
  bridge,
  bridgeSync,
  redact,
  cli,
  cliTerminalDashboard,
  apiSnapshot,
  activityFilesOnDisk,
  cliSnapshot,
  readNumbersInPage,
  openOverview,
  read,
  stableKey,
  loadAverage,
  formatUptimeLikeOverview,
  num,
};
