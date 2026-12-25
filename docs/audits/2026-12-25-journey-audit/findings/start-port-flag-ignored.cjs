#!/usr/bin/env node
// The dashboard's offline banner and the bridge's own warning both tell the
// reader to run `patchwork start --port <N>`. This runs that command in a
// throwaway install and looks at the port the bridge actually took.
//
//   node start-port-flag-ignored.cjs <published|main>
//
// Exit 1 while the bridge comes up on some other port; 0 once it listens on the
// port it was asked for (or the command refuses a flag it does not know).
const fs = require("node:fs");
const path = require("node:path");
const lib = require("../harness/lib.cjs");

(async () => {
  const variant = process.argv[2] ?? "published";
  const asked = Number(process.env.CHECK_PORT ?? "3297");
  const home = `chk-start-port-${variant}`;
  const dir = lib.homeDir(home);
  fs.rmSync(dir, { recursive: true, force: true });
  const spec =
    variant === "main"
      ? fs
          .readdirSync(path.join(lib.auditRoot(), "work", "main-pack"))
          .filter((f) => f.endsWith(".tgz"))
          .map((f) => path.join(lib.auditRoot(), "work", "main-pack", f))[0]
      : "patchwork-os@1.2.7";
  lib.harness("auditenv.sh", [home, "npm", "install", "-g", spec], { stdio: "ignore" });
  lib.harness("auditenv.sh", [home, "patchwork-os", "init"], { stdio: "ignore" });
  fs.mkdirSync(path.join(dir, "work"), { recursive: true });

  const proc = lib.startInHome(
    home,
    path.join(dir, "work"),
    `patchwork start --port ${asked} --no-dashboard --no-remote`,
  );
  const ide = path.join(dir, ".claude", "ide");
  let got = null;
  const end = Date.now() + 40000;
  while (Date.now() < end && got === null) {
    await new Promise((r) => setTimeout(r, 500));
    if (fs.existsSync(ide)) {
      const lock = fs.readdirSync(ide).find((f) => f.endsWith(".lock"));
      if (lock) got = Number(path.basename(lock, ".lock"));
    }
    if (proc.child.exitCode !== null) break;
  }
  const warned = /pin the bridge instead/.test(proc.output());
  proc.stop();
  await new Promise((r) => setTimeout(r, 1500));
  fs.rmSync(dir, { recursive: true, force: true });

  if (got === null) {
    console.log(`no bridge started (exit ${proc.child.exitCode}); output began: ${proc.output().replace(/\s+/g, " ").slice(0, 200)}`);
    process.exit(proc.child.exitCode ? 0 : 2);
  }
  console.log(`asked for port ${asked}, bridge listening on ${got}${warned ? " · the bridge then recommended the same command again" : ""}`);
  const present = got !== asked;
  console.log(present ? "PRESENT: --port was ignored without a word" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
