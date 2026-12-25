// Shared helpers for the journey scripts. CommonJS so that `require("playwright")`
// resolves from a global install without a package.json beside the scripts.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { chromium } = require("playwright");

const HARNESS_DIR = __dirname;

const SIZES = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true },
};

function auditRoot() {
  const root = process.env.AUDIT_ROOT;
  if (!root) throw new Error("set AUDIT_ROOT to the audit scratch directory");
  return root;
}

function homeDir(home) {
  return path.join(auditRoot(), "homes", home);
}

/** The dashboard password `init` generated for this throwaway home. Never printed. */
function dashboardPassword(home) {
  const env = fs.readFileSync(
    path.join(homeDir(home), ".patchwork", ".env"),
    "utf8",
  );
  const m = /^DASHBOARD_PASSWORD=(.+)$/m.exec(env);
  if (!m) throw new Error(`no DASHBOARD_PASSWORD in ${home}'s .patchwork/.env`);
  return m[1].trim();
}

/**
 * A fresh browser profile at one of the two audit sizes, with everything a
 * journey needs to report recorded as it happens.
 *
 * opts.trace: path of a Playwright trace zip to write on close.
 * opts.scale: device scale factor (2 for screenshots a person will look at).
 * opts.storage: an initial localStorage map for the dashboard origin, e.g.
 *   { "patchwork.navMode": "advanced" } for the operator. Leave it out for a
 *   newcomer: an empty profile is the point.
 */
async function openProfile(size, opts = {}) {
  const dims = SIZES[size];
  if (!dims) throw new Error(`unknown size ${size}`);
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: dims.width, height: dims.height },
    deviceScaleFactor: opts.scale ?? Number(process.env.SHOT_SCALE ?? "1"),
    isMobile: Boolean(dims.isMobile),
    hasTouch: Boolean(dims.hasTouch),
    reducedMotion: "reduce",
  });
  if (opts.storage) {
    await context.addInitScript((entries) => {
      for (const [k, v] of Object.entries(entries)) {
        if (window.localStorage.getItem(k) === null) {
          window.localStorage.setItem(k, v);
        }
      }
    }, opts.storage);
  }
  if (opts.trace) {
    await context.tracing.start({ screenshots: true, snapshots: true });
  }
  const page = await context.newPage();
  const record = { size, navigations: [], consoleErrors: [], failed: [], steps: [] };
  page.on("response", (r) => {
    if (r.request().isNavigationRequest()) {
      record.navigations.push({ status: r.status(), url: r.url() });
    } else if (r.status() >= 400) {
      record.failed.push({ status: r.status(), method: r.request().method(), url: r.url() });
    }
  });
  page.on("requestfailed", (r) =>
    record.failed.push({ error: r.failure()?.errorText, method: r.method(), url: r.url() }),
  );
  page.on("console", (m) => {
    if (m.type() === "error") record.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) =>
    record.consoleErrors.push(`pageerror: ${String(e).slice(0, 300)}`),
  );
  const close = async () => {
    if (opts.trace) await context.tracing.stop({ path: opts.trace });
    await browser.close();
  };
  return { browser, context, page, record, close };
}

/**
 * Record one step of a journey: a screenshot of what is on screen, the address,
 * and the first part of the visible text. `note` is what the person just did.
 */
async function snap(page, record, dir, name, note) {
  fs.mkdirSync(dir, { recursive: true });
  // SHOT_FORMAT=jpeg keeps a screenshot that will be committed small.
  const jpeg = process.env.SHOT_FORMAT === "jpeg";
  const file = path.join(dir, `${name}-${record.size}.${jpeg ? "jpg" : "png"}`);
  await page.screenshot(
    jpeg
      ? { path: file, fullPage: false, type: "jpeg", quality: 82 }
      : { path: file, fullPage: false },
  );
  const text = await page.evaluate(() =>
    document.body ? document.body.innerText : "",
  );
  record.steps.push({
    name,
    note,
    url: page.url(),
    screenshot: file,
    text: text.slice(0, 1500),
    at: new Date().toISOString(),
  });
  return file;
}

/** Sign in through the login form, as a person would. */
async function signIn(page, base, home) {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  if (!page.url().includes("/login")) return false;
  await page.getByLabel("Dashboard password").fill(dashboardPassword(home));
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 }),
    page.getByRole("button", { name: "Sign in" }).click(),
  ]);
  return true;
}

/** Wait until the page has stopped fetching, without failing on a live stream. */
async function settle(page, ms = 1500) {
  try {
    await page.waitForLoadState("networkidle", { timeout: 6000 });
  } catch {
    // An open event stream never goes idle. A fixed pause is the fallback.
  }
  await page.waitForTimeout(ms);
}

/** Run one of the harness shell tools and return what it printed. */
function harness(tool, args = [], opts = {}) {
  return execFileSync(path.join(HARNESS_DIR, tool), args, {
    encoding: "utf8",
    env: process.env,
    ...opts,
  });
}

/**
 * Start a long-running command in a throwaway home's clean environment, as a
 * child of the calling script. `stop()` ends the whole process group, so a
 * check can never leave a server behind.
 */
function startInHome(home, cwd, command) {
  const child = spawn(
    path.join(HARNESS_DIR, "auditenv.sh"),
    [home, "bash", "-c", command],
    { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: process.env },
  );
  let output = "";
  child.stdout.on("data", (d) => {
    output += d;
  });
  child.stderr.on("data", (d) => {
    output += d;
  });
  return {
    child,
    output: () => output,
    stop: () => {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // already gone
      }
    },
  };
}

/** Poll an address until it answers with any status, or give up. */
async function waitForHttp(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      return res;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw new Error(`nothing answered at ${url} within ${ms} ms`);
}

/** Where a check should save screenshots, if anywhere. */
function evidenceDir() {
  return process.env.CHECK_EVIDENCE_DIR || null;
}

function writeResult(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

module.exports = {
  SIZES,
  auditRoot,
  homeDir,
  dashboardPassword,
  openProfile,
  snap,
  signIn,
  settle,
  harness,
  startInHome,
  waitForHttp,
  evidenceDir,
  writeResult,
};
