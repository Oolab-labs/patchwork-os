#!/usr/bin/env node
// The README's dashboard step (`npm install` in dashboard/) ends by printing a
// count of known vulnerabilities. This asks the registry the same question npm
// asks at the end of that install, from the tracked lockfile, without
// installing anything.
//
//   node gates-dashboard-install-critical-advisories.cjs [instance] [dashboard-url]
//
// Both arguments are ignored: the dashboard is built from the default branch in
// either pairing. Needs the npm registry. Exit 1 while the full dependency tree
// (what `npm install` installs) carries a high or critical advisory; 0 when it
// carries none; 2 if the registry returned no audit report.
//
// CHECK_REPO=<dir> reads another checkout. With AUDIT_ROOT set, npm runs in a
// throwaway home through the audit harness.
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repo = process.env.CHECK_REPO || path.resolve(__dirname, "..", "..", "..", "..");
const cwd = path.join(repo, "dashboard");
const auditenv = path.resolve(__dirname, "..", "harness", "auditenv.sh");

function audit(extra) {
  const args = ["audit", "--json", ...extra];
  const r = process.env.AUDIT_ROOT
    ? spawnSync(auditenv, ["chk-npm-audit", "npm", ...args], { encoding: "utf8", env: process.env, cwd })
    : spawnSync("npm", args, { encoding: "utf8", cwd });
  try {
    const report = JSON.parse(r.stdout);
    return report.metadata?.vulnerabilities ? report : null;
  } catch {
    return null;
  }
}

const all = audit([]);
const prod = audit(["--omit=dev"]);
if (process.env.AUDIT_ROOT) {
  // The throwaway home only ever held npm's cache and logs.
  require("node:fs").rmSync(path.join(process.env.AUDIT_ROOT, "homes", "chk-npm-audit"), {
    recursive: true,
    force: true,
  });
}
if (!all || !prod) {
  console.log("npm audit returned no report (registry unreachable?): nothing was checked");
  process.exit(2);
}
const c = all.metadata.vulnerabilities;
const inProd = new Set(Object.keys(prod.vulnerabilities));
const rank = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
const list = Object.values(all.vulnerabilities)
  .sort((a, b) => rank[a.severity] - rank[b.severity] || a.name.localeCompare(b.name))
  .map(
    (v) =>
      `${v.name} (${v.severity}, ${inProd.has(v.name) ? "also in the production tree" : "development only"}, fix ${v.fixAvailable === true ? "available without a breaking change" : v.fixAvailable ? "needs a breaking upgrade" : "not available"})`,
  );
console.log(
  `what the README's npm install reports: ${c.total} vulnerabilities (${c.low} low, ${c.moderate} moderate, ${c.high} high, ${c.critical} critical); production tree alone: ${prod.metadata.vulnerabilities.high} high, ${prod.metadata.vulnerabilities.critical} critical`,
);
console.log(list.join("; "));
const present = c.high + c.critical > 0;
console.log(present ? "PRESENT: a newcomer's first install prints high or critical advisories" : "ABSENT");
process.exit(present ? 1 : 0);
