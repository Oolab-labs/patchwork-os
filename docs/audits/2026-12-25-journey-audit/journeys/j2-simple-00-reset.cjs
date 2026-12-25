#!/usr/bin/env node
// Journey 2 starting state: put an instance back to "installed, initialised,
// bridge running, nothing ever run".
//
//   node j2-simple-00-reset.cjs <instance> [dashboard-url]
//
// It stops the instance's bridge with the harness, removes everything under the
// instance's ~/.patchwork that `patchwork-os init` did not create (run log, run
// steps, inbox items, journal lines, per-run stores, approval and activity
// logs), and starts the bridge again with the harness. `.env`, `config.json`,
// `tokens/` and the five seeded recipe files are kept as they are; if a
// snapshot taken at install time exists (<home>/.audit-fresh-patchwork.tar) the
// recipe files are restored from it, so an edit or a toggle made during a walk
// does not leak into the next one.
//
// It touches one throwaway home and nothing else. It prints no secret.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const [instance] = process.argv.slice(2);
if (!instance) {
  console.error("usage: node j2-simple-00-reset.cjs <instance> [dashboard-url]");
  process.exit(2);
}
const root = process.env.AUDIT_ROOT;
if (!root) {
  console.error("set AUDIT_ROOT (source the audit env.sh first)");
  process.exit(2);
}
const harness = path.join(__dirname, "..", "harness");
const home = path.join(root, "homes", instance);
const pw = path.join(home, ".patchwork");
if (!fs.existsSync(path.join(pw, "config.json"))) {
  console.error(`${instance}: no initialised install at ${pw}`);
  process.exit(1);
}

const sh = (file, args) =>
  execFileSync(file, args, { env: process.env, stdio: ["ignore", "pipe", "pipe"] }).toString();

sh(path.join(harness, "instance.sh"), ["stop-bridge", instance]);

const KEEP = new Set([".env", "config.json", "tokens", "recipes"]);
const removed = [];
for (const entry of fs.readdirSync(pw)) {
  if (KEEP.has(entry)) continue;
  fs.rmSync(path.join(pw, entry), { recursive: true, force: true });
  removed.push(entry);
}
fs.mkdirSync(path.join(pw, "inbox"), { recursive: true });
fs.mkdirSync(path.join(pw, "journal"), { recursive: true });

// Recipes: back to exactly what init copied.
const snapshot = path.join(home, ".audit-fresh-patchwork.tar");
if (fs.existsSync(snapshot)) {
  fs.rmSync(path.join(pw, "recipes"), { recursive: true, force: true });
  sh("tar", ["-xf", snapshot, "-C", home, ".patchwork/recipes"]);
}

// The activity log is kept per bridge port beside the lock files.
const ide = path.join(home, ".claude", "ide");
if (fs.existsSync(ide)) {
  for (const f of fs.readdirSync(ide)) {
    if (/^activity-.*\.jsonl$/.test(f) || /^(checkpoint|tasks)-.*\.json$/.test(f)) {
      fs.rmSync(path.join(ide, f), { force: true });
    }
  }
}

// The demo project: drop anything a walk left behind that is not committed.
const project = path.join(home, "projects", "demo-app");
if (fs.existsSync(path.join(project, ".git"))) {
  try {
    execFileSync("git", ["-C", project, "clean", "-fdq"], { stdio: "ignore" });
    execFileSync("git", ["-C", project, "checkout", "-q", "--", "."], { stdio: "ignore" });
  } catch {
    // A project a walk has not touched needs nothing.
  }
}

sh(path.join(harness, "instance.sh"), ["restart-bridge", instance]);

const get = (route) => sh(path.join(harness, "bridge.sh"), [instance, "GET", route]);
let runs = "?";
let items = "?";
for (let i = 0; i < 20; i++) {
  try {
    runs = (JSON.parse(get("/runs")).runs ?? []).length;
    items = (JSON.parse(get("/inbox")).items ?? []).length;
    break;
  } catch {
    execFileSync("sleep", ["0.5"]);
  }
}
console.log(
  `${instance}: reset to a fresh install (removed: ${removed.join(", ") || "nothing"}); bridge restarted; runs=${runs} inbox items=${items}`,
);
process.exit(runs === 0 && items === 0 ? 0 : 1);
