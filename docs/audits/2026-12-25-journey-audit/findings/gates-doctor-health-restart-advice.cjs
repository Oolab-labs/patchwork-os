#!/usr/bin/env node
// `patchwork doctor --help` sends the reader to `patchwork doctor health` for
// the workspace, git and lock-file checks. This runs it beside a bridge that
// the product's own `status` reports as running, and reads what it advises.
//
//   node gates-doctor-health-restart-advice.cjs <instance> [dashboard-url]
//
// <instance> is an audit install with its bridge up (p1 = published, m1 =
// main). Both commands only read. Exit 1 while `doctor health` reports no lock
// file and tells the reader to restart a bridge that `status` says is running;
// 0 when it no longer does; 2 if the instance has no running bridge to test
// against.
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const auditRoot = process.env.AUDIT_ROOT;
if (!auditRoot) {
  console.log("set AUDIT_ROOT (source the audit's env.sh first)");
  process.exit(2);
}
const instance = process.argv[2] ?? "p1";
const auditenv = path.resolve(__dirname, "..", "harness", "auditenv.sh");
const cwd = path.join(auditRoot, "homes", instance, "projects", "demo-app");

function run(args) {
  const r = spawnSync(auditenv, [instance, "patchwork", ...args], {
    encoding: "utf8",
    env: process.env,
    cwd,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const st = run(["status"]);
const running = /Bridge status:\s*running/.test(st.out);
if (!running) {
  console.log(`\`patchwork status\` does not report a running bridge for ${instance}; nothing to compare`);
  process.exit(2);
}
const health = run(["doctor", "health"]);
const lines = health.out.split("\n");
const at = lines.findIndex((l) => /Lock file/.test(l));
const lockLine = at === -1 ? "" : lines[at].trim();
// The advice belonging to the lock-file check is the "→" line right under it.
const adviceLine = at !== -1 && /^\s*→/.test(lines[at + 1] ?? "") ? lines[at + 1].trim() : "";
const saysRestart = /No bridge lock file found/.test(health.out) && /Restart the bridge/.test(health.out);
console.log(`\`patchwork status\`: "Bridge status: running"; \`patchwork doctor health\` (exit ${health.code}): "${lockLine}"`);
if (adviceLine) console.log(`its advice: "${adviceLine}"`);
console.log(saysRestart ? "PRESENT: a running bridge is reported as having no lock file, with advice to restart it" : "ABSENT");
process.exit(saysRestart ? 1 : 0);
