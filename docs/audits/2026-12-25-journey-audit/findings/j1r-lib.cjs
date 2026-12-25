// Shared helpers for the journey-1 re-run checks (findings/j1r-*.cjs).
//
// A first-run finding cannot be checked on an install that is already set up,
// so each check makes its own throwaway home named chk-<slug>, does what a
// newcomer does in it, and removes it again. Every product command goes
// through harness/auditenv.sh, so nothing touches the real home.
//
// Needs AUDIT_ROOT in the environment (source the audit's env.sh first).
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn, spawnSync } = require("node:child_process");

const HARNESS = path.join(__dirname, "..", "harness");
const REPO = path.join(__dirname, "..", "..", "..", "..");

function auditRoot() {
  const root = process.env.AUDIT_ROOT;
  if (!root) throw new Error("set AUDIT_ROOT to the audit scratch directory (source env.sh)");
  return root;
}

function homeDir(name) {
  return path.join(auditRoot(), "homes", name);
}

function strip(text) {
  // Terminal colour codes out, so the product's words can be matched as printed.
  return String(text).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r/g, "");
}

/**
 * Which pairing to check. The first argument of a check is an instance name;
 * the literal words "published" and "main" are accepted too. Anything else
 * (or an instance with no recorded variant) means published.
 */
function variantOf(instance) {
  if (instance === "main" || instance === "published") return instance;
  if (instance) {
    try {
      const v = fs.readFileSync(path.join(homeDir(instance), ".audit-variant"), "utf8").trim();
      if (v === "main" || v === "published") return v;
    } catch {
      // no recorded variant
    }
  }
  return "published";
}

function packageSpec(variant) {
  if (process.env.PATCHWORK_SPEC) return process.env.PATCHWORK_SPEC;
  if (variant === "main") {
    const dir = path.join(auditRoot(), "work", "main-pack");
    const tgz = fs.readdirSync(dir).find((f) => f.endsWith(".tgz"));
    if (!tgz) throw new Error(`no packed tarball in ${dir}`);
    return path.join(dir, tgz);
  }
  return `patchwork-os@${process.env.PUBLISHED_VERSION ?? "1.2.7"}`;
}

/** Run one command to completion in the newcomer environment of <home>. */
function run(home, cwd, command, timeoutMs = 180000) {
  const r = spawnSync(path.join(HARNESS, "auditenv.sh"), [home, "bash", "-c", command], {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    code: r.status,
    timedOut: r.error?.code === "ETIMEDOUT",
    out: strip(`${r.stdout ?? ""}${r.stderr ?? ""}`),
  };
}

/** Start a command that keeps running; its output goes to <logFile>. */
function start(home, cwd, command, logFile) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, "w");
  const child = spawn(path.join(HARNESS, "auditenv.sh"), [home, "bash", "-c", command], {
    cwd,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  child.unref();
  fs.closeSync(fd);
  return child;
}

/** Processes whose environment carries this throwaway HOME. Read-only. */
function list(home) {
  const want = `HOME=${homeDir(home)}`;
  const found = [];
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const env = fs.readFileSync(`/proc/${entry}/environ`, "utf8").split("\0");
      if (!env.includes(want)) continue;
      const cmd = fs.readFileSync(`/proc/${entry}/cmdline`, "utf8").replace(/\0+/g, " ").trim();
      found.push({ pid: Number(entry), cmd });
    } catch {
      // gone, or not ours to read
    }
  }
  return found;
}

/** Stop everything that belongs to <home>, through the harness, until none is left. */
function stopAll(home) {
  for (let pass = 0; pass < 6 && list(home).length > 0; pass++) {
    spawnSync(path.join(HARNESS, "procs.sh"), [home, "stop"], { env: process.env, encoding: "utf8" });
  }
  return list(home).length;
}

function assertChk(name) {
  if (!/^chk-[a-z0-9-]+$/.test(name)) throw new Error(`refusing to touch a home not named chk-*: ${name}`);
}

/** Stop and delete a chk-* home. */
function removeHome(name) {
  assertChk(name);
  const left = stopAll(name);
  fs.rmSync(homeDir(name), { recursive: true, force: true });
  return left;
}

/**
 * A machine that has never had the product, then the README's two install
 * lines: `npm install -g patchwork-os` and `patchwork-os init`.
 */
function freshHome(name, variant) {
  assertChk(name);
  removeHome(name);
  const home = homeDir(name);
  fs.mkdirSync(home, { recursive: true });
  const prep = run(
    name,
    home,
    'git config --global user.name "Sam Newcomer"; git config --global user.email sam@example.test; ' +
      "git config --global init.defaultBranch main; mkdir -p ~/projects/demo-app && cd ~/projects/demo-app && " +
      'git init -q && echo "# demo" > README.md && git add . && git commit -q -m "Start"',
  );
  if (prep.code !== 0) throw new Error(`could not prepare ${name}: ${prep.out.slice(-300)}`);
  const install = run(name, home, `npm install -g ${packageSpec(variant)}`, 300000);
  if (install.code !== 0) throw new Error(`npm install -g failed in ${name}: ${install.out.slice(-400)}`);
  const init = run(name, home, "patchwork-os init", 60000);
  if (init.code !== 0) throw new Error(`patchwork-os init failed in ${name}: ${init.out.slice(-400)}`);
  return { home, project: path.join(home, "projects", "demo-app"), variant };
}

/**
 * A built dashboard from the default branch, which is what the README has a
 * newcomer build. DASHBOARD_DIR overrides; otherwise the re-run's own clone,
 * otherwise the audit's shared build.
 */
function dashboardDir() {
  const candidates = [
    process.env.DASHBOARD_DIR,
    path.join(homeDir("newcomer2"), "patchwork-os", "dashboard"),
    path.join(auditRoot(), "dashboard-shared"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, ".next", "BUILD_ID"))) return dir;
  }
  throw new Error(`no built dashboard found (looked in ${candidates.join(", ")}); set DASHBOARD_DIR`);
}

/** The README a newcomer reads: beside the dashboard they cloned, else this checkout's. */
function readmeText() {
  const beside = path.join(dashboardDir(), "..", "README.md");
  const file = fs.existsSync(beside) && /Patchwork OS/.test(fs.readFileSync(beside, "utf8")) ? beside : path.join(REPO, "README.md");
  return { file, text: fs.readFileSync(file, "utf8") };
}

/**
 * The dashboard package's own `start` script, moved to a port in the checks'
 * range. Reading the script (rather than hard-coding `next start`) means a fix
 * made in that script is picked up by the check.
 */
function dashboardStartCommand(port) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dashboardDir(), "package.json"), "utf8"));
  const script = pkg.scripts?.start;
  if (!script) throw new Error("the dashboard package has no start script");
  const moved = /\b3200\b/.test(script) ? script.replace(/\b3200\b/g, String(port)) : script;
  return {
    script,
    command: `export PATH="$PWD/node_modules/.bin:$PATH" PORT=${port}; ${moved}`,
  };
}

function portOpen(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(800, () => done(false));
    socket.on("connect", () => done(true));
    socket.on("error", () => done(false));
  });
}

async function waitFor(check, timeoutMs, stepMs = 300) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) return null;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

function readLog(file) {
  try {
    return strip(fs.readFileSync(file, "utf8"));
  } catch {
    return "";
  }
}

/** Where a check keeps its own output. */
function evidenceDir() {
  const dir = path.join(auditRoot(), "evidence", "j1-rerun", "checks");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function leave(code, lines, cleanup) {
  let left = 0;
  try {
    left = cleanup ? cleanup() ?? 0 : 0;
  } catch (e) {
    console.log(`cleanup problem: ${String(e).slice(0, 200)}`);
  }
  for (const line of lines) console.log(line);
  if (left > 0) console.log(`warning: ${left} process(es) of the check's home were still running`);
  process.exit(code);
}

/** Print the one or two lines a check owes, clean up, and exit 1 (present) or 0 (absent). */
function finish(present, lines, cleanup) {
  leave(present ? 1 : 0, lines, cleanup);
}

/** The check itself could not run: exit 2, which is neither answer. */
function abort(lines, cleanup) {
  leave(2, lines, cleanup);
}

module.exports = {
  HARNESS,
  REPO,
  auditRoot,
  homeDir,
  strip,
  variantOf,
  packageSpec,
  run,
  start,
  list,
  stopAll,
  removeHome,
  freshHome,
  dashboardDir,
  readmeText,
  dashboardStartCommand,
  portOpen,
  waitFor,
  readLog,
  evidenceDir,
  finish,
  abort,
};
