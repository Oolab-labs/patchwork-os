#!/usr/bin/env node
// `patchwork init` installs five starter recipes. This asks the product's own
// `recipe doctor` and `recipe lint` about one of them, untouched, and counts
// how often the product warns about the file it has just installed.
//
//   node gates-starter-recipes-warn-apiversion.cjs <instance> [dashboard-url]
//
// <instance> is an existing audit install (p1 = published, m1 = main). Only its
// installed binary is used. Everything happens in a new throwaway home, removed
// afterwards. No bridge is started (`recipe doctor --local`).
//
// Exit 1 while a starter recipe draws the "Recipe missing 'apiVersion'"
// warning; 0 once none does; 2 if a step could not be run.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const auditRoot = process.env.AUDIT_ROOT;
if (!auditRoot) {
  console.log("set AUDIT_ROOT (source the audit's env.sh first)");
  process.exit(2);
}
const instance = process.argv[2] ?? "p1";
const recipe = process.env.CHECK_RECIPE ?? "daily-status";
const auditenv = path.resolve(__dirname, "..", "harness", "auditenv.sh");
const bin = path.join(auditRoot, "homes", instance, ".npm-global", "bin", "patchwork");
const home = `chk-apiversion-${instance}`;
const homeDir = path.join(auditRoot, "homes", home);
const WARNING = /Recipe missing 'apiVersion'/g;

function run(args) {
  const r = spawnSync(auditenv, [home, bin, ...args], {
    encoding: "utf8",
    env: process.env,
    cwd: homeDir,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

if (!fs.existsSync(bin)) {
  console.log(`no installed binary for instance ${instance} at ${bin}`);
  process.exit(2);
}
fs.rmSync(homeDir, { recursive: true, force: true });
fs.mkdirSync(homeDir, { recursive: true });
let exit = 2;
try {
  const init = run(["init"]); // output holds a generated password: never printed
  if (init.code !== 0) throw new Error(`init exited ${init.code}`);
  const dir = path.join(homeDir, ".patchwork", "recipes");
  const starters = fs.readdirSync(dir).filter((f) => f.endsWith(".yaml"));
  const without = starters.filter(
    (f) => !/^apiVersion:/m.test(fs.readFileSync(path.join(dir, f), "utf8")),
  );
  const doctor = run(["recipe", "doctor", recipe, "--local"]);
  const lint = run(["recipe", "lint", path.join(dir, `${recipe}.yaml`)]);
  const nDoctor = (doctor.out.match(WARNING) ?? []).length;
  const nLint = (lint.out.match(WARNING) ?? []).length;
  const verdict = (/Recipe doctor — .*$/m.exec(doctor.out) ?? [""])[0].trim();
  const lintVerdict = (/Valid recipe.*$/m.exec(lint.out) ?? [""])[0].trim();
  console.log(
    `${without.length} of ${starters.length} starter recipes that init installed have no apiVersion line`,
  );
  console.log(
    `recipe doctor ${recipe}: the warning ${nDoctor} time(s), then "${verdict}" (exit ${doctor.code}); recipe lint: the warning ${nLint} time(s), then "${lintVerdict}" (exit ${lint.code})`,
  );
  const present = nDoctor + nLint > 0;
  console.log(
    present
      ? "PRESENT: the product warns about recipes it installed itself"
      : "ABSENT",
  );
  exit = present ? 1 : 0;
} catch (e) {
  console.log(`could not complete: ${e.message}`);
} finally {
  fs.rmSync(homeDir, { recursive: true, force: true });
}
process.exit(exit);
