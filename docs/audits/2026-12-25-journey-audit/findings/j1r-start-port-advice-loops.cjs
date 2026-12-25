#!/usr/bin/env node
// Finding (journey 1, re-run): the dashboard's "Bridge offline" banner shows
// the command `patchwork start --port 3101`. Typed as shown, the bridge comes
// up on an OS-assigned port instead, warns that it is not on 3101, and prints
// as the remedy the same command: `patchwork start --port 3101`.
// `patchwork start --help` lists no --port option.
//
//   node j1r-start-port-advice-loops.cjs <instance|published|main> [dashboard-url]
//
// Types the advised command with the port moved into the checks' range
// (3292). Exits 1 while the bridge does not come up on the port that was asked
// for AND the product's own warning still recommends `patchwork start --port`;
// exits 0 when the flag is honoured or the advice is gone. Exits 2 if the
// check itself could not run.
// Makes and removes the throwaway home chk-j1r-port. While the problem is
// present the bridge picks its own port, outside the checks' range; it is
// stopped within seconds.
const path = require("node:path");
const lib = require("./j1r-lib.cjs");

const NAME = "chk-j1r-port";
const PORT = 3292;
const cleanup = () => lib.removeHome(NAME);

async function main() {
  const variant = lib.variantOf(process.argv[2]);
  const { home, project } = lib.freshHome(NAME, variant);
  const help = lib.run(NAME, home, "patchwork start --help", 20000).out;
  const helpListsPort = /^\s*--port\b/m.test(help);

  const log = path.join(lib.evidenceDir(), `start-port-${variant}.log`);
  lib.start(NAME, project, `patchwork start --port ${PORT}`, log);
  const ready = await lib.waitFor(() => /Ready on port (\d+)/.exec(lib.readLog(log)), 45000);
  if (!ready) {
    lib.abort([`"patchwork start --port ${PORT}" printed no "Ready on port" line within 45 s; see ${log}`], cleanup);
  }
  // Let the lines that follow "Ready" arrive before reading the advice.
  await new Promise((r) => setTimeout(r, 1500));
  const out = lib.readLog(log);
  const gotPort = Number(ready[1]);
  const askedPortOpen = await lib.portOpen(PORT);
  const advice = /^.*\bpatchwork start --port \d+.*$/m.exec(out);
  const advised = advice ? advice[0].replace(/^.*?(patchwork start --port \d+).*$/, "$1") : null;
  const warned = /but this bridge is listening on port \d+/.exec(out);

  const honoured = gotPort === PORT && askedPortOpen;
  lib.finish(
    !honoured && Boolean(advised),
    [
      `[${variant}] typed "patchwork start --port ${PORT}": bridge "Ready on port ${gotPort}"; port ${PORT} ${askedPortOpen ? "answers" : "does not answer"}; "patchwork start --help" lists --port: ${helpListsPort ? "yes" : "no"}`,
      `the same output ${warned ? `warns "${warned[0]}" and ` : ""}${advised ? `recommends "${advised}"` : "recommends no --port command"}`,
    ],
    cleanup,
  );
}

main().catch((e) => lib.abort([`check could not complete: ${String(e).slice(0, 300)}`], cleanup));
