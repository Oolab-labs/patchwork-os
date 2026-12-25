// Shared helpers for the journey-3 Advanced-menu operator walks (key: j3-advanced).
// Not a journey on its own: the scripts beside it require() this file.
//
// Everything the walks do in the browser goes through visible controls. The
// harness and the bridge API are used only to create a starting state and to
// check afterwards what really happened.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HARNESS =
  process.env.HARNESS || path.join(__dirname, "..", "harness");
const lib = require(path.join(HARNESS, "lib.cjs"));

function evidenceDir(instance, walk) {
  const dir = path.join(lib.auditRoot(), "evidence", "j3-advanced", `${walk}-${instance}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sh(script, args, extraEnv = {}, timeoutMs = 120000) {
  const r = spawnSync("bash", [path.join(HARNESS, script), ...args], {
    env: { ...process.env, ...extraEnv },
    encoding: "utf8",
    timeout: timeoutMs,
  });
  return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

/** Ask the bridge directly. Used only to check what really happened. */
function bridgeGet(instance, route) {
  const r = sh("bridge.sh", [instance, "GET", route]);
  try {
    return JSON.parse(r.out);
  } catch {
    return { unparsed: r.out.slice(0, 300), err: r.err.slice(0, 300) };
  }
}

/** Pending requests as the bridge holds them, without anything secret. */
function pendingFromBridge(instance) {
  const list = bridgeGet(instance, "/approvals");
  if (!Array.isArray(list)) return [];
  return list.map((a) => ({
    callId: a.callId,
    toolName: a.toolName,
    tier: a.tier,
    requestedAt: a.requestedAt,
    expiresAt: a.expiresAt,
    sessionId: a.sessionId,
    summary: a.summary,
    owned: a.owned,
    actionClass: a.actionClass,
    params: a.params,
    preparedBy: a.preparedBy,
    keys: Object.keys(a).sort(),
  }));
}

/**
 * An agent asks to delete notes/old-draft.md. Returns once the bridge holds the
 * request (or after 15 s without one).
 */
function seedApproval(instance, waitSeconds) {
  const before = new Set(pendingFromBridge(instance).map((a) => a.callId));
  const calledAt = Date.now();
  const r = sh(
    "seed.sh",
    [instance, "approval"],
    waitSeconds ? { APPROVAL_WAIT_SECONDS: String(waitSeconds) } : {},
  );
  let fresh = null;
  for (let i = 0; i < 30 && !fresh; i++) {
    fresh = pendingFromBridge(instance).find((a) => !before.has(a.callId)) || null;
    if (!fresh) spawnSync("sleep", ["0.5"]);
  }
  return { calledAt, seedOutput: r.out, request: fresh };
}

/** A second, different agent call held for approval (stays in the background). */
function seedOther(instance, tool, args, seconds) {
  const before = new Set(pendingFromBridge(instance).map((a) => a.callId));
  const outFile = path.join(lib.homeDir(instance), `approval-outcome-${tool}.json`);
  try {
    fs.unlinkSync(outFile);
  } catch {
    // nothing to remove
  }
  const out = fs.openSync(outFile, "w");
  const { spawn } = require("node:child_process");
  const child = spawn(
    "node",
    [path.join(HARNESS, "agent-call.cjs"), instance, "call", tool, JSON.stringify(args), String(seconds)],
    { env: process.env, detached: true, stdio: ["ignore", out, out] },
  );
  child.unref();
  let fresh = null;
  for (let i = 0; i < 30 && !fresh; i++) {
    fresh = pendingFromBridge(instance).find((a) => !before.has(a.callId)) || null;
    if (!fresh) spawnSync("sleep", ["0.5"]);
  }
  return { outFile, request: fresh };
}

function readOutcome(instance, file) {
  const f = file || path.join(lib.homeDir(instance), "approval-outcome.json");
  try {
    const text = fs.readFileSync(f, "utf8").trim();
    if (!text) return { state: "agent still waiting (no output yet)" };
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text.slice(0, 600) };
    }
  } catch {
    return { state: "no outcome file" };
  }
}

function draftExists(instance) {
  return fs.existsSync(
    path.join(lib.homeDir(instance), "projects", "demo-app", "notes", "old-draft.md"),
  );
}

/** The operator's browser: Advanced menu, desktop size, a trace of the walk. */
async function openOperator(dir, name) {
  const p = await lib.openProfile("desktop", {
    storage: { "patchwork.navMode": "advanced" },
    trace: path.join(dir, `${name}.trace.zip`),
  });
  p.record.dialogs = [];
  p.record.clicks = [];
  p.record.keys = [];
  return p;
}

/** What the sidebar says about the menu mode, read from the screen. */
async function menuState(page) {
  return page.evaluate(() => {
    const txt = (el) => (el ? el.innerText.trim().replace(/\s+/g, " ") : null);
    const toggle = document.querySelector("button.nav-mode-toggle");
    return {
      sections: [...document.querySelectorAll("aside.app-sidebar .app-nav-section-label")].map(txt),
      links: [...document.querySelectorAll("aside.app-sidebar a.app-nav-link")].map(txt),
      toggleText: txt(toggle),
      toggleTitle: toggle ? toggle.getAttribute("title") : null,
    };
  });
}

/** Everything on a page that could tell the operator a request is waiting. */
async function signals(page) {
  return page.evaluate(() => {
    const txt = (el) => (el ? el.innerText.trim().replace(/\s+/g, " ") : null);
    const navLink = [...document.querySelectorAll("aside.app-sidebar a.app-nav-link")].find((a) =>
      (a.getAttribute("href") || "").endsWith("/approvals"),
    );
    const badge = navLink ? navLink.querySelector(".nav-badge") : null;
    const bell = document.querySelector("a.topbar-bell");
    const dot = bell ? bell.querySelector(".topbar-bell-dot") : null;
    // The toast viewport is position:fixed, so offsetParent cannot be used to test visibility.
    const toasts = [...document.querySelectorAll("[data-toast-viewport] > div")].map((e) => txt(e)).filter(Boolean);
    const main = document.querySelector("main") || document.body;
    const header = document.querySelector(".app-header");
    const icon = document.querySelector('link[rel~="icon"]');
    return {
      at: Date.now(),
      navText: txt(navLink),
      badgeText: txt(badge),
      badgeAria: badge ? badge.getAttribute("aria-label") : null,
      bellAria: bell ? bell.getAttribute("aria-label") : null,
      bellTitle: bell ? bell.getAttribute("title") : null,
      bellDot: Boolean(dot),
      title: document.title,
      icon: icon ? icon.getAttribute("href") : null,
      header: txt(header),
      toasts,
      mainText: txt(main),
      // Overview only: its own count and its own row for a waiting request.
      overviewApprovals: txt([...document.querySelectorAll(".td-statusline .td-seg")].find((e) => /^approvals:/.test(e.innerText.trim())) || null),
      overviewDecisionRows: document.querySelectorAll(".td-today-row").length,
      notifications: window.__auditNotifications || [],
      sounds: window.__auditSounds || [],
    };
  });
}

/** Record any attempt to alert the person outside the page (desktop notification, sound). */
async function watchOutOfPageAlerts(context) {
  await context.addInitScript(() => {
    window.__auditNotifications = [];
    window.__auditSounds = [];
    try {
      const Real = window.Notification;
      if (Real) {
        const Fake = function (title, opts) {
          window.__auditNotifications.push({ at: Date.now(), title, body: opts && opts.body });
          return new Real(title, opts);
        };
        Fake.requestPermission = (...a) => {
          window.__auditNotifications.push({ at: Date.now(), requestPermission: true });
          return Real.requestPermission(...a);
        };
        Object.defineProperty(Fake, "permission", { get: () => Real.permission });
        window.Notification = Fake;
      }
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...a) {
        window.__auditSounds.push({ at: Date.now(), src: this.currentSrc || this.src });
        return play.apply(this, a);
      };
    } catch {
      // instrumentation only
    }
  });
}

/** Native dialogs are part of what the person sees: record them, then answer. */
function onDialogs(page, record, answer) {
  page.on("dialog", async (d) => {
    const entry = {
      at: new Date().toISOString(),
      type: d.type(),
      message: d.message(),
      defaultValue: d.defaultValue(),
    };
    const a = answer(entry);
    entry.answered = a.accept ? `accepted${a.text !== undefined ? ` with "${a.text}"` : ""}` : "dismissed";
    record.dialogs.push(entry);
    if (a.accept) await d.accept(a.text);
    else await d.dismiss();
  });
}

async function click(page, record, locator, what) {
  record.clicks.push({ at: new Date().toISOString(), what, url: page.url() });
  await locator.click();
}

/** Visible controls inside a region: what a person could press, by its on-screen name. */
async function controls(page, selector) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return null;
    const txt = (el) => el.innerText.trim().replace(/\s+/g, " ");
    return [...root.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [tabindex]')]
      .filter((e) => e.offsetParent !== null)
      .map((e) => ({
        tag: e.tagName.toLowerCase(),
        type: e.getAttribute("type"),
        text: txt(e).slice(0, 120),
        aria: e.getAttribute("aria-label"),
        title: e.getAttribute("title"),
        href: e.getAttribute("href"),
        disabled: e.disabled === true || e.getAttribute("aria-disabled") === "true",
        tabindex: e.getAttribute("tabindex"),
      }));
  }, selector);
}

/** Clear a waiting request the way a person would: Reject on the queue page, with a reason. */
async function rejectOnQueue(page, record, reason) {
  const before = record.dialogs.length;
  await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Approvals/ }).click();
  const card = page.locator("article.apc").first();
  await card.waitFor({ state: "visible", timeout: 20000 });
  await card.locator("button.apc-deny-btn").click();
  await page.waitForTimeout(2500);
  return { dialogs: record.dialogs.slice(before), reason };
}

/**
 * Frame for one findings check. `fn` returns { present, saw }.
 * Exit 1 while the problem is present, 0 when it is absent, 2 when the check
 * itself could not run (that is not a verdict either way).
 */
async function runCheck(slug, fn) {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error(`usage: node ${slug}.cjs <instance> <dashboard-url>`);
    process.exit(2);
  }
  const dir = evidenceDir(instance, `check-${slug}`);
  let p;
  let code = 2;
  try {
    p = await openOperator(dir, slug);
    await lib.signIn(p.page, base, instance);
    await lib.settle(p.page);
    const out = await fn({ instance, base, dir, page: p.page, context: p.context, record: p.record });
    code = out.present ? 1 : 0;
    console.log(`${out.present ? "PRESENT" : "ABSENT"} [${instance}] ${slug}: ${out.saw}`);
    lib.writeResult(path.join(dir, `${slug}.json`), { instance, base, at: new Date().toISOString(), exitCode: code, ...out, dialogs: p.record.dialogs });
  } catch (e) {
    console.log(`COULD NOT RUN [${instance}] ${slug}: ${String(e).split("\n")[0].slice(0, 240)}`);
  }
  if (p) await p.close().catch(() => {});
  process.exit(code);
}

module.exports = {
  rejectOnQueue,
  runCheck,
  HARNESS,
  lib,
  evidenceDir,
  sh,
  bridgeGet,
  pendingFromBridge,
  seedApproval,
  seedOther,
  readOutcome,
  draftExists,
  openOperator,
  menuState,
  signals,
  watchOutOfPageAlerts,
  onDialogs,
  click,
  controls,
};

if (require.main === module) {
  console.error("helper module for the j3-advanced-*.cjs journey scripts; run one of those instead");
  process.exit(2);
}
