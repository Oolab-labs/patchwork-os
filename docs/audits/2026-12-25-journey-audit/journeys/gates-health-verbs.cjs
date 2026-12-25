#!/usr/bin/env node
// What do the product's own health verbs say about a newcomer's install?
// Runs the ten of them twice with one install's binary:
//   fresh — in a new throwaway home, straight after `patchwork init`, before
//           any bridge has been started (removed afterwards);
//   live  — on the instance itself, beside its running bridge. Every verb here
//           only reads (`sweep` is run with --no-write).
//
//   node gates-health-verbs.cjs <instance> [dashboard-url]
//
// <instance> is an audit install (p1 = published, m1 = main). Prints one line
// per verb with both exit codes and the line a person would take away, and
// writes the full output (long hex strings removed) to
// $AUDIT_ROOT/evidence/gates/rerun/health-<instance>.json. Always exits 0: it
// records, it does not judge.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const auditRoot = process.env.AUDIT_ROOT;
if (!auditRoot) {
  console.log("set AUDIT_ROOT (source the audit's env.sh first)");
  process.exit(2);
}
const instance = process.argv[2] ?? "p1";
const auditenv = path.resolve(__dirname, "..", "harness", "auditenv.sh");
const bin = path.join(auditRoot, "homes", instance, ".npm-global", "bin", "patchwork");
const freshHome = `chk-health-${instance}`;
const freshDir = path.join(auditRoot, "homes", freshHome);
const liveCwd = path.join(auditRoot, "homes", instance, "projects", "demo-app");
const outDir = path.join(auditRoot, "evidence", "gates", "rerun");

const VERBS = [
  ["doctor"],
  ["doctor", "--require-governed"],
  ["doctor", "acceptance"],
  ["doctor", "health"],
  ["recipe", "doctor", "daily-status"],
  ["status"],
  ["evidence"],
  ["evidence", "verify"],
  ["sweep", "--no-write"],
  ["profile", "show"],
];
const TAKEAWAY =
  /^(STATUS:.*|ACCEPTED:.*|.*Lock file.*|Recipe doctor — .*|Bridge status:.*|Bridge is not running.*|\s*BASELINE.*|\s*No two ledgers.*|\s*A cross-ledger reader.*)$/m;
const clean = (s) => s.replace(/[0-9a-fA-F]{12,}/g, "<hex>");

function run(home, cwd, args) {
  const r = spawnSync(auditenv, [home, bin, ...args], { encoding: "utf8", env: process.env, cwd });
  const out = clean(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  return {
    exit_code: r.status,
    takeaway: (TAKEAWAY.exec(out) ?? [""])[0].trim(),
    apiVersion_warnings: (out.match(/Recipe missing 'apiVersion'/g) ?? []).length,
    output: out,
  };
}

if (!fs.existsSync(bin)) {
  console.log(`no installed binary for instance ${instance} at ${bin}`);
  process.exit(2);
}
fs.rmSync(freshDir, { recursive: true, force: true });
fs.mkdirSync(freshDir, { recursive: true });
const rows = [];
try {
  const init = spawnSync(auditenv, [freshHome, bin, "init"], { encoding: "utf8", env: process.env, cwd: freshDir });
  if (init.status !== 0) throw new Error(`init exited ${init.status}`);
  for (const verb of VERBS) {
    const fresh = run(freshHome, freshDir, verb);
    const live = run(instance, liveCwd, verb);
    rows.push({ verb: verb.join(" "), fresh, live });
    console.log(
      `${`patchwork ${verb.join(" ")}`.padEnd(38)} fresh exit ${fresh.exit_code}  "${fresh.takeaway.slice(0, 70)}"  |  live exit ${live.exit_code}  "${live.takeaway.slice(0, 70)}"`,
    );
  }
} finally {
  fs.rmSync(freshDir, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `health-${instance}.json`);
fs.writeFileSync(file, JSON.stringify({ ran_at: new Date().toISOString(), instance, verbs: rows }, null, 2));
const nonZero = rows.filter((r) => r.fresh.exit_code !== 0).map((r) => r.verb);
console.log(`on the fresh install ${nonZero.length} of ${rows.length} verbs exit non-zero: ${nonZero.join(", ") || "none"}`);
console.log(`record: ${file}`);
