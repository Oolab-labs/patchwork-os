#!/usr/bin/env node
// Finding (journey 1, re-run): the README says of telemetry "Off by default;
// nothing is sent unless you opt in." The README's own dashboard line runs
// `next build`, which prints "Attention: Next.js now collects completely
// anonymous telemetry regarding usage", writes an anonymous id under
// ~/.config/nextjs-nodejs/, and tries to reach the framework's telemetry host. Nothing in
// the README or the dashboard package turns that off.
//
//   node j1r-dashboard-build-telemetry-on.cjs [instance] [dashboard-url]
//
// Asks the framework, in a home that has never run it and under the
// environment the dashboard's own build script sets, whether its telemetry is
// enabled (`next telemetry status`; no build is run, nothing is sent).
// Exits 1 while it answers "Enabled" AND the README still says nothing is sent
// unless you opt in, without mentioning the framework's telemetry. Exits 0
// when either changes. Exits 2 if the check itself could not run.
// Makes and removes the throwaway home chk-j1r-telemetry; starts no server.
// The dashboard is the same for both pairings, so the arguments are unused.
const fs = require("node:fs");
const path = require("node:path");
const lib = require("./j1r-lib.cjs");

const NAME = "chk-j1r-telemetry";
const cleanup = () => lib.removeHome(NAME);

async function main() {
  lib.removeHome(NAME);
  fs.mkdirSync(lib.homeDir(NAME), { recursive: true });
  const dir = lib.dashboardDir();
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const build = pkg.scripts?.build ?? "next build";
  const bin = 'export PATH="$PWD/node_modules/.bin:$PATH"; ';
  // Anything the package runs before a build (a fix could live there).
  if (pkg.scripts?.prebuild) lib.run(NAME, dir, bin + pkg.scripts.prebuild, 60000);
  // The build script's own environment, with the build swapped for the question.
  const asked = /\bnext build\b/.test(build) ? build.replace(/\bnext build\b.*$/, "next telemetry status") : "next telemetry status";
  const status = lib.run(NAME, dir, bin + asked, 60000);
  const answer = /Status:\s*(Enabled|Disabled)/i.exec(status.out);
  if (!answer) lib.abort([`could not read a telemetry status from "${asked}": ${status.out.slice(0, 200)}`], cleanup);
  const enabled = /enabled/i.test(answer[1]);

  const readme = lib.readmeText();
  const claim = /nothing is sent unless you opt in/i.exec(readme.text);
  const mentionsFramework = /nextjs\.org\/telemetry|NEXT_TELEMETRY_DISABLED|Next\.js[^.\n]*telemetry/i.test(readme.text);

  lib.finish(
    enabled && Boolean(claim) && !mentionsFramework,
    [
      `dashboard build script "${build}" -> "${asked}" in a fresh home answers: Status: ${answer[1]}`,
      `README says "${claim ? claim[0] : "(claim not found)"}" and mentions the framework's telemetry: ${mentionsFramework ? "yes" : "no"}`,
    ],
    cleanup,
  );
}

main().catch((e) => lib.abort([`check could not complete: ${String(e).slice(0, 300)}`], cleanup));
