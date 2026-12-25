#!/usr/bin/env node
// Runs the repository's own CI steps locally, in the order .github/workflows/ci.yml
// runs them, for the steps that need no secret, no install and no other
// operating system. Every command goes through the audit's clean environment
// (a throwaway home), so nothing touches the caller's own home.
//
//   node gates-ci-steps.cjs [instance] [dashboard-url]      (both ignored)
//
//   GATES_ONLY=<regex>   run only the steps whose name matches
//   GATES_COVERAGE=1     also run the coverage step (a second full run of the unit suite)
//   GATES_HOME=<name>    throwaway home to use (default: gates)
//
// Expects dependencies to be installed already (root and dashboard/); it never
// installs. For each step it writes <name>.log (command, exit code, wall-clock
// seconds, last 30 lines) and, at the end, ci-steps.json, under
// $AUDIT_ROOT/evidence/gates/rerun/. Exits 1 if any step exited non-zero.
//
// Two things to know when reading a red result:
//   - run as root, one unit test fails (it relies on a read-only directory,
//     which does not bind uid 0);
//   - audit-in-flight needs a GitHub credential, which the clean environment
//     strips; under CI=true it fails for that reason alone.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const auditRoot = process.env.AUDIT_ROOT;
if (!auditRoot) {
  console.log("set AUDIT_ROOT (source the audit's env.sh first)");
  process.exit(2);
}
const repo = path.resolve(__dirname, "..", "..", "..", "..");
const dash = path.join(repo, "dashboard");
const auditenv = path.resolve(__dirname, "..", "harness", "auditenv.sh");
const home = process.env.GATES_HOME || "gates";
const outDir = path.join(auditRoot, "evidence", "gates", "rerun");
fs.mkdirSync(outDir, { recursive: true });
const only = process.env.GATES_ONLY ? new RegExp(process.env.GATES_ONLY) : null;
const progress = path.join(outDir, "vitest-progress");

const AUDITS = [
  "lsp-tools", "generated-schemas", "shape-safety", "intellij-parity", "parity-xfails",
  "docs-wired", "docs-drift", "in-flight", "version-drift", "business-content",
  "patchwork-home", "connector-test-isolation", "tool-classification", "doc-links",
  "skill-parity", "real-ips", "shipped-identifiers", "cli-commands",
  "third-party-licenses", "production-cves",
];
const REPORTERS =
  "--reporter=dot --reporter=github-actions --reporter=./scripts/vitest-progress-reporter.mjs";
// The guard step of the ci job, body verbatim (ci.yml "Guard against optional-chaining on prompt variables").
const GUARD = `node -e "
  const fs = require('fs');
  const src = fs.readFileSync('src/automation.ts', 'utf8');
  const bad1 = /cfg\\.prompt\\?\\..*replace\\(/.test(src);
  const bad2 = /^\\s+\\?\\.replace\\(/m.test(src);
  if (bad1 || bad2) { console.error('ERROR: optional-chain .replace() on prompt variable'); process.exit(1); }
"`;

const steps = [
  // job: ci
  { name: "ci-typecheck", cwd: repo, cmd: "nice -n 19 npm run typecheck" },
  { name: "ci-typecheck-tests-core", cwd: repo, cmd: "nice -n 19 npm run typecheck:tests:core" },
  { name: "ci-lint", cwd: repo, cmd: "nice -n 19 npm run lint" },
  { name: "ci-audit-test-fixtures", cwd: repo, cmd: "node scripts/audit-test-fixtures.mjs" },
  { name: "ci-guard-optional-chain", cwd: repo, cmd: GUARD },
  { name: "ci-build", cwd: repo, cmd: "nice -n 19 npm run build" },
  {
    name: "ci-unit-tests",
    cwd: repo,
    env: `CI=true VITEST_PROGRESS_FILE=${path.join(progress, "test.jsonl")}`,
    cmd: `nice -n 19 timeout --kill-after=30 1500 npm test -- ${REPORTERS}`,
  },
  ...(process.env.GATES_COVERAGE === "1"
    ? [
        {
          name: "ci-coverage",
          cwd: repo,
          env: `CI=true VITEST_PROGRESS_FILE=${path.join(progress, "coverage.jsonl")}`,
          cmd: `nice -n 19 timeout --kill-after=30 1500 npm run test:coverage -- ${REPORTERS} --coverage.reportsDirectory=${path.join(outDir, "coverage")}`,
        },
      ]
    : []),
  // job: lsp-audit (20 gates, workflow order), then job: schema-audit
  ...AUDITS.map((a) => ({ name: `audit-${a}`, cwd: repo, env: "CI=true", cmd: `node scripts/audit-${a}.mjs` })),
  { name: "audit-schema-changes", cwd: repo, env: "CI=true", cmd: "node scripts/audit-schema-changes.mjs" },
  // job: smoke (POSIX)
  {
    name: "smoke-suite",
    cwd: repo,
    env: `CI=true BRIDGE=${path.join(repo, "scripts", "smoke", "bridge")}`,
    cmd: "nice -n 19 timeout --kill-after=20 180 node scripts/smoke/run-all.mjs",
  },
  // job: dashboard (workflow order), then the one ratchet no workflow runs
  { name: "dash-typecheck", cwd: dash, env: "CI=true NEXT_TELEMETRY_DISABLED=1", cmd: "nice -n 19 npm run typecheck" },
  { name: "dash-lint", cwd: dash, env: "CI=true NEXT_TELEMETRY_DISABLED=1", cmd: "nice -n 19 npm run lint" },
  { name: "dash-tokens-check", cwd: dash, cmd: "npm run tokens:check" },
  { name: "dash-lint-inline-fontsize", cwd: dash, cmd: "npm run lint:inline-fontsize" },
  { name: "dash-test", cwd: dash, env: "CI=true", cmd: "nice -n 19 timeout --kill-after=20 1200 npm test" },
  { name: "dash-lint-vocabulary (not in CI)", cwd: dash, cmd: "npm run lint:vocabulary" },
];

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r/g, "\n");
const tracked = () =>
  spawnSync("git", ["--no-optional-locks", "status", "--porcelain=v1"], { cwd: repo, encoding: "utf8" })
    .stdout.split("\n")
    .filter((l) => l && !l.startsWith("??") && !l.includes("docs/audits/"))
    .sort()
    .join("\n");

const before = tracked();
const record = [];
for (const s of steps) {
  if (only && !only.test(s.name)) continue;
  const t0 = Date.now();
  const r = spawnSync(auditenv, [home, "bash", "-c", s.cmd], {
    cwd: s.cwd,
    encoding: "utf8",
    env: { ...process.env, AUDIT_TTY: "0", AUDIT_EXTRA_ENV: s.env ?? "" },
    maxBuffer: 512 * 1024 * 1024,
  });
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  const tail = strip(`${r.stdout ?? ""}${r.stderr ?? ""}`).trimEnd().split("\n").slice(-30);
  const file = path.join(outDir, `${s.name.replace(/[^A-Za-z0-9._-]+/g, "-")}.log`);
  fs.writeFileSync(
    file,
    [`# check: ${s.name}`, `# command: ${s.cmd.replace(/\n\s*/g, " ")}`, `# cwd: ${s.cwd}`, `# extra env: ${s.env ?? "(none)"}`, `# exit_code: ${r.status}`, `# seconds: ${seconds}`, "# ---- last 30 lines ----", ...tail, ""].join("\n"),
  );
  record.push({ name: s.name, command: s.cmd.replace(/\n\s*/g, " "), cwd: s.cwd, exit_code: r.status, seconds, log: file, last_line: tail[tail.length - 1] ?? "" });
  console.log(`${String(r.status).padStart(3)}  ${String(seconds).padStart(7)}s  ${s.name}`);
}
const after = tracked();
const changed = before === after ? [] : after.split("\n").filter((l) => !before.split("\n").includes(l));
fs.writeFileSync(
  path.join(outDir, "ci-steps.json"),
  JSON.stringify({ ran_at: new Date().toISOString(), repo, home, steps: record, tracked_files_changed_by_the_run: changed }, null, 2),
);
if (changed.length) console.log(`TRACKED FILES CHANGED by the run (restore them):\n${changed.join("\n")}`);
const failed = record.filter((s) => s.exit_code !== 0);
console.log(`${record.length - failed.length} of ${record.length} step(s) exited 0${failed.length ? `; non-zero: ${failed.map((s) => s.name).join(", ")}` : ""}`);
process.exit(failed.length ? 1 : 0);
