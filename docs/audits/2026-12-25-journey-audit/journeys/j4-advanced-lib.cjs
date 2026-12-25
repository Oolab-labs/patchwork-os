// Shared helpers for the journey 4 (Advanced menu, desktop) scripts.
//
// Everything here either READS what is on screen or calls the harness to check,
// after the fact, what the bridge and the command line say. Nothing in this
// file clicks anything: the journey scripts do that, by visible text or role.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HARNESS = process.env.HARNESS || path.join(__dirname, "..", "harness");
const lib = require(path.join(HARNESS, "lib.cjs"));

function evidenceDir(instance, tag) {
  const dir = path.join(lib.auditRoot(), "evidence", "j4-advanced", instance, tag);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function workspace(instance) {
  return path.join(lib.homeDir(instance), "projects", "demo-app");
}

/** Ask the instance's bridge directly. For checking afterwards, never for acting. */
function bridge(instance, method, route, body) {
  const args = [instance, method, route];
  if (body) args.push(body);
  const r = spawnSync(path.join(HARNESS, "bridge.sh"), args, {
    encoding: "utf8",
    env: process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { parseError: true, stdout: (r.stdout || "").slice(0, 2000), stderr: (r.stderr || "").slice(0, 2000), status: r.status };
  }
}

/** Run the product's CLI as the install's own user, in its workspace. */
function cli(instance, args) {
  const t0 = Date.now();
  const r = spawnSync(path.join(HARNESS, "auditenv.sh"), [instance, "patchwork", ...args], {
    encoding: "utf8",
    env: process.env,
    cwd: workspace(instance),
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    command: `patchwork ${args.join(" ")}`,
    exit: r.status,
    ms: Date.now() - t0,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
  };
}

/** The bridge's own view of the run log, reduced to counts. */
function bridgeCounts(instance) {
  const d = bridge(instance, "GET", "/runs?limit=500");
  const runs = Array.isArray(d) ? d : d.runs || [];
  const now = Date.now();
  const in24h = runs.filter((r) => now - (r.startedAt ?? r.createdAt ?? 0) < 86400000);
  const by = {};
  for (const r of runs) {
    const k = `${r.recipeName}|${r.trigger}|${r.status}${r.replay ? "|replay" : ""}`;
    by[k] = (by[k] || 0) + 1;
  }
  const halt24 = bridge(instance, "GET", "/runs/halt-summary?sinceMs=86400000");
  const haltDefault = bridge(instance, "GET", "/runs/halt-summary");
  return {
    at: new Date().toISOString(),
    rows: runs.length,
    rowsIn24h: in24h.length,
    errorRuns: runs.filter((r) => r.status === "error").length,
    errorRuns24h: in24h.filter((r) => r.status === "error").length,
    doneRuns24h: in24h.filter((r) => r.status === "done").length,
    byRecipeTriggerStatus: by,
    errorRows: runs
      .filter((r) => r.status === "error")
      .map((r) => ({
        seq: r.seq,
        recipeName: r.recipeName,
        trigger: r.trigger,
        replay: r.replay ?? false,
        manualRunId: r.manualRunId,
        startedAt: new Date(r.startedAt ?? r.createdAt).toISOString(),
        errorMessage: r.errorMessage,
        steps: (r.stepResults || []).map((s) => ({ id: s.id, tool: s.tool, status: s.status, haltCategory: s.haltCategory })),
        hasRunLevelHaltReason: Object.hasOwn(r, "haltReason"),
      })),
    haltSummary24h: { total: halt24.total, byCategory: halt24.byCategory, recentSeqs: (halt24.recent || []).map((h) => h.runSeq) },
    haltSummaryDefaultWindow: { total: haltDefault.total, byCategory: haltDefault.byCategory },
  };
}

/** `Total: N` from `patchwork halts`, with the window label the CLI printed. */
function cliHalts(instance, windowArgs = []) {
  const r = cli(instance, ["halts", ...windowArgs]);
  const total = /^Total:\s*(\d+)/m.exec(r.stdout);
  const label = /^Halts\s+—\s+(.+)$/m.exec(r.stdout);
  return {
    command: r.command,
    exit: r.exit,
    ms: r.ms,
    windowLabel: label ? label[1].trim() : null,
    total: total ? Number(total[1]) : r.stdout.includes("nothing halted") ? 0 : null,
    stdout: r.stdout,
    stderr: r.stderr.slice(0, 500),
  };
}

/** What the Overview shows, read from the page (run inside page.evaluate). */
function readOverviewInPage() {
  const flat = (s) => (s == null ? null : s.replace(/\s+/g, " ").trim());
  const pane = document.querySelector('section[aria-label="Needs your attention"]');
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const today = document.querySelector(".td-today, .td-today-done");
  const fleetRows = Array.from(document.querySelectorAll(".td-fleet-row")).map((r) => flat(r.innerText));
  return {
    statusline: Array.from(document.querySelectorAll(".td-statusline .td-seg")).map((s) => flat(s.innerText)),
    statuslineRect: rect(document.querySelector(".td-statusline")),
    morningStrip: today ? flat(today.innerText) : null,
    morningStripRect: rect(today),
    morningStripFontPx: today ? getComputedStyle(today).fontSize : null,
    attentionHeader: pane ? flat(pane.querySelector(".td-pane-head")?.innerText) : null,
    attentionRect: rect(pane),
    attentionItems: pane ? Array.from(pane.querySelectorAll(".td-attention-item")).map((i) => flat(i.innerText)) : [],
    attentionReasonLines: pane ? Array.from(pane.querySelectorAll(".td-attention-reason")).map((i) => flat(i.innerText)) : [],
    attentionBody: pane ? flat(pane.querySelector(".td-pane-body")?.innerText) : null,
    fleetRows,
    navBadges: Array.from(document.querySelectorAll("a.app-nav-link"))
      .filter((a) => a.querySelector(".nav-badge"))
      .map((a) => ({
        label: a.innerText.split("\n")[0],
        badge: a.querySelector(".nav-badge").innerText,
        ariaLabel: a.querySelector(".nav-badge").getAttribute("aria-label"),
      })),
    bell: document.querySelector(".topbar-bell")?.getAttribute("aria-label") ?? document.querySelector(".topbar-bell")?.getAttribute("title") ?? null,
    offlineBannerVisible: Boolean(document.body?.innerText.includes("Bridge offline")),
    headerPill: flat(document.querySelector(".app-header")?.innerText),
    viewport: { w: window.innerWidth, h: window.innerHeight },
    scrollY: Math.round(window.scrollY),
  };
}

/** What the Runs list shows, read from the page. */
function readRunsListInPage() {
  const flat = (s) => (s == null ? null : s.replace(/\s+/g, " ").trim());
  const sel = (label) => {
    const el = document.querySelector(`select[aria-label="${label}"]`);
    return el ? el.options[el.selectedIndex]?.text : null;
  };
  return {
    url: location.href,
    subtitle: flat(document.querySelector(".editorial-sub")?.innerText),
    haltsBand: flat(document.querySelector(".runs-summary-band")?.innerText),
    cards: Array.from(document.querySelectorAll("button.runs-stat-card")).map((b) => ({
      text: flat(b.innerText),
      ariaLabel: b.getAttribute("aria-label"),
      pressed: b.getAttribute("aria-pressed"),
      variant: b.getAttribute("data-variant"),
    })),
    triggerFilter: sel("Trigger type"),
    windowFilter: sel("Time window"),
    recipeFilter: document.querySelector('input[aria-label="Filter by recipe"]')?.value ?? null,
    rows: Array.from(document.querySelectorAll("tr.runs-tr")).map((tr) => ({
      ariaLabel: tr.getAttribute("aria-label"),
      status: tr.getAttribute("data-status"),
      text: flat(tr.innerText),
    })),
  };
}

/** Time one on-screen step: from the action to the moment its answer is visible. */
async function timedStep(record, label, action, until) {
  const t0 = Date.now();
  let error = null;
  try {
    await action();
    if (until) await until();
  } catch (e) {
    error = String(e).slice(0, 400);
  }
  const entry = { label, waitMs: Date.now() - t0, error, at: new Date().toISOString() };
  record.timedSteps = record.timedSteps || [];
  record.timedSteps.push(entry);
  return entry;
}

/** Visible text of <main>, and every visible control in it with its tooltip. */
async function dumpMain(page) {
  return page.evaluate(() => {
    const root = document.querySelector("main") ?? document.body;
    const flat = (s) => (s == null ? null : s.replace(/\s+/g, " ").trim());
    return {
      url: location.href,
      scrollY: Math.round(window.scrollY),
      text: root.innerText,
      controls: Array.from(root.querySelectorAll("a,button,select,input,[role=button],[role=link],summary"))
        .filter((n) => n.offsetParent !== null)
        .map((n) => ({
          tag: n.tagName.toLowerCase(),
          text: flat(n.innerText || n.value || "").slice(0, 100),
          href: n.getAttribute("href"),
          ariaLabel: n.getAttribute("aria-label"),
          title: n.getAttribute("title"),
          disabled: n.disabled ?? null,
        })),
    };
  });
}

function loadAverage() {
  try {
    return fs.readFileSync("/proc/loadavg", "utf8").trim();
  } catch {
    return null;
  }
}

// ── Starting states for the finding checks, made with the harness ──────────

const DAY = 86400000;
const recentFailures = (counts, recipe = "report-check") =>
  counts.errorRows.filter((r) => r.recipeName === recipe && Date.now() - Date.parse(r.startedAt) < DAY);

/**
 * At least one failed run of report-check in the last 24 hours. When there is
 * none, `harness/seed.sh <instance> failure` makes one (about five minutes).
 */
function ensureFailedRun(instance) {
  let counts = bridgeCounts(instance);
  if (recentFailures(counts).length > 0) return { created: false, counts };
  spawnSync(path.join(HARNESS, "seed.sh"), [instance, "failure"], { encoding: "utf8", env: process.env, timeout: 900000 });
  counts = bridgeCounts(instance);
  return { created: true, counts };
}

/**
 * A failed run of report-check FOLLOWED BY a successful one: the operator has
 * repaired the cause and the recipe has run cleanly since. When the newest run
 * is not a success, the input file is put back and one run is started through
 * the bridge, the way `patchwork recipe run` does.
 */
function ensureFailureThenSuccess(instance) {
  ensureFailedRun(instance);
  const newest = () => (bridge(instance, "GET", "/runs?recipe=report-check&limit=5").runs || []).filter((r) => r.recipeName === "report-check");
  let rows = newest();
  let created = false;
  if (!(rows[0] && rows[0].status === "done" && rows.some((r) => r.status === "error"))) {
    const file = path.join(workspace(instance), "reports", "latest.csv");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "region,orders\nnorth,12\nsouth,9\n");
    bridge(instance, "POST", "/recipes/report-check/run", "{}");
    created = true;
    for (let i = 0; i < 30; i++) {
      spawnSync("sleep", ["1"]);
      rows = newest();
      if (rows[0] && rows[0].status === "done") break;
    }
  }
  return {
    created,
    newest: rows.slice(0, 4).map((r) => ({ seq: r.seq, status: r.status, trigger: r.trigger, replay: r.replay ?? false, startedAt: new Date(r.startedAt).toISOString() })),
  };
}

/** A fresh Advanced-menu profile, signed in and settled on the landing page. */
async function openLanding(instance, base, opts = {}) {
  const profile = await lib.openProfile("desktop", { storage: { "patchwork.navMode": "advanced" }, ...opts });
  profile.page.on("dialog", (d) => d.dismiss().catch(() => {}));
  await lib.signIn(profile.page, base, instance);
  const attention = profile.page.locator('section[aria-label="Needs your attention"]');
  await attention.locator(".td-attention-item, .td-empty-line").first().waitFor({ timeout: 20000 }).catch(() => {});
  await lib.settle(profile.page, 1500);
  return { ...profile, attention, sidebar: profile.page.locator("aside.app-sidebar") };
}

/** From any page: the run page of the newest failed run of a recipe, by clicking. */
async function openFailedRunPage(page, recipe = "report-check") {
  await page.locator("aside.app-sidebar").getByRole("link", { name: /^Runs/ }).click();
  await page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 });
  await page
    .getByRole("button", { name: new RegExp(`Run of ${recipe}.*error`) })
    .first()
    .getByText("error", { exact: true })
    .first()
    .click();
  await page.getByRole("link", { name: /Open full run/ }).first().click();
  await page.locator(".rd-step-row").first().waitFor({ timeout: 15000 });
}

module.exports = {
  HARNESS,
  lib,
  evidenceDir,
  workspace,
  bridge,
  cli,
  bridgeCounts,
  cliHalts,
  readOverviewInPage,
  readRunsListInPage,
  timedStep,
  dumpMain,
  loadAverage,
  recentFailures,
  ensureFailedRun,
  ensureFailureThenSuccess,
  openLanding,
  openFailedRunPage,
};
