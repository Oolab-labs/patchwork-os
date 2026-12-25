#!/usr/bin/env node
// Finding (journey 1, re-run): `patchwork start --help` ends "For advanced
// flags see: patchwork start-all --help". Typed as shown, that prints no help:
// it starts a whole second stack (a bridge, `claude --ide`,
// `claude remote-control`, a dashboard attempt) in the current directory.
//
//   node j1r-start-all-help-starts-stack.cjs <instance|published|main> [dashboard-url]
//
// Exits 1 while `patchwork start-all --help` starts a bridge instead of
// printing help and returning; exits 0 when it returns without starting one,
// or when `patchwork start --help` no longer sends the reader there. Exits 2
// if the check itself could not run.
// Makes and removes the throwaway home chk-j1r-help. While the problem is
// present a bridge runs for a few seconds on a port it picks itself.
// CHK_HELP_COMMAND replaces the command typed, to prove the check can pass
// (`CHK_HELP_COMMAND="patchwork start --help"` must exit 0).
const path = require("node:path");
const lib = require("./j1r-lib.cjs");

const NAME = "chk-j1r-help";
const cleanup = () => lib.removeHome(NAME);

async function main() {
  const variant = lib.variantOf(process.argv[2]);
  const { home } = lib.freshHome(NAME, variant);
  const help = lib.run(NAME, home, "patchwork start --help", 20000).out;
  const pointer = /patchwork start-all --help/.test(help);

  const log = path.join(lib.evidenceDir(), `start-all-help-${variant}.log`);
  const typed = process.env.CHK_HELP_COMMAND ?? "patchwork start-all --help";
  const child = lib.start(NAME, home, typed, log);
  let exited = null;
  child.on("exit", (code) => {
    exited = code ?? 0;
  });
  // Help returns at once. A stack takes about a second to say "Ready".
  await lib.waitFor(() => exited !== null || /Ready on port \d+/.test(lib.readLog(log)), 20000);
  await new Promise((r) => setTimeout(r, 1000));
  const out = lib.readLog(log);
  const ready = /Ready on port (\d+)/.exec(out);
  const startedClaude = /Starting claude --ide/.test(out);
  const usage = /^\s*Usage:/m.test(out);
  const firstLine = out.split("\n").find((l) => l.trim()) ?? "";

  const startedStack = Boolean(ready) || (exited === null && !usage);
  lib.finish(
    pointer && startedStack,
    [
      `[${variant}] "patchwork start --help" points to "patchwork start-all --help": ${pointer ? "yes" : "no"}`,
      `typed "${typed}": ${usage ? "printed usage" : "printed no usage"}; ${ready ? `a bridge came up ("Ready on port ${ready[1]}")` : "no bridge came up"}${startedClaude ? '; "Starting claude --ide"' : ""}; ${exited === null ? "still running after the wait" : `returned with code ${exited}`}; first line: "${firstLine.trim().slice(0, 70)}"`,
    ],
    cleanup,
  );
}

main().catch((e) => lib.abort([`check could not complete: ${String(e).slice(0, 300)}`], cleanup));
