#!/usr/bin/env node
// The README has a newcomer run `npm install` inside dashboard/. This asks the
// npm on PATH whether that command would write the tracked
// dashboard/package-lock.json back differently, which leaves the clone modified
// and makes the next `git pull` that touches the file stop.
//
// It does not install anything and uses no network: it loads the lockfile with
// npm's own reader and serialises it with npm's own writer, in memory. On npm
// 10.9.9 that output is byte-identical to what a real `npm install` left behind
// in the two clones made while walking the README.
//
//   node gates-readme-install-rewrites-lockfile.cjs [instance] [dashboard-url]
//
// Both arguments are ignored: the dashboard is built from the default branch in
// either pairing. Exit 1 while the README's dashboard step says `npm install`
// AND the npm on PATH would rewrite the lockfile; 0 when either stops being
// true; 2 if npm's own library cannot be loaded.
//
// CHECK_REPO=<dir> reads another checkout. CHECK_README=<file> and
// CHECK_LOCKDIR=<dir holding package.json + package-lock.json> replace one
// input each, which is how the check itself was tested in the passing direction.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repo = process.env.CHECK_REPO || path.resolve(__dirname, "..", "..", "..", "..");
const readme = process.env.CHECK_README || path.join(repo, "README.md");
const lockDir = process.env.CHECK_LOCKDIR || path.join(repo, "dashboard");

function npmRoot() {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const candidate = path.join(dir, "npm");
    if (!fs.existsSync(candidate)) continue;
    // …/npm/bin/npm-cli.js → …/npm
    return path.dirname(path.dirname(fs.realpathSync(candidate)));
  }
  throw new Error("no npm on PATH");
}

function readmeInstallStep() {
  const lines = fs.readFileSync(readme, "utf8").split("\n");
  // The dashboard step is the line that builds and starts it.
  const at = lines.findIndex((l) => /npm run build\s*&&\s*npm start/.test(l));
  if (at === -1) return { line: 0, text: "", usesInstall: false, found: false };
  const text = lines[at].trim();
  return {
    line: at + 1,
    text,
    usesInstall: /\bnpm (install|i)\b/.test(text),
    found: true,
  };
}

(async () => {
  let root;
  let Arborist;
  try {
    root = npmRoot();
    Arborist = require(path.join(root, "node_modules", "@npmcli", "arborist"));
  } catch (e) {
    console.log(`could not load npm's lockfile library: ${e.message}`);
    process.exit(2);
  }
  const npmVersion = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ).version;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lock-roundtrip-"));
  let before;
  let after;
  try {
    for (const f of ["package.json", "package-lock.json"]) {
      fs.copyFileSync(path.join(lockDir, f), path.join(tmp, f));
    }
    before = fs.readFileSync(path.join(tmp, "package-lock.json"), "utf8");
    const tree = await new Arborist({ path: tmp }).loadVirtual();
    after = tree.meta.toString();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const step = readmeInstallStep();
  const rewrites = before !== after;
  const dropped = before.split("\n").length - after.split("\n").length;
  const libcBefore = (before.match(/"libc": \[/g) || []).length;
  const libcAfter = (after.match(/"libc": \[/g) || []).length;

  console.log(
    `npm ${npmVersion} would ${rewrites ? `REWRITE dashboard/package-lock.json (${dropped} line(s) fewer; "libc" blocks ${libcBefore} -> ${libcAfter})` : "leave dashboard/package-lock.json byte-identical"}`,
  );
  console.log(
    step.found
      ? `README.md:${step.line} dashboard step: "${step.text.replace(/\s+#.*$/, "")}" (${step.usesInstall ? "npm install: writes the lockfile" : "does not use npm install"})`
      : "README.md: no dashboard build-and-start step found",
  );
  const present = rewrites && step.usesInstall;
  console.log(
    present
      ? "PRESENT: following the README leaves a tracked file modified"
      : "ABSENT",
  );
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
