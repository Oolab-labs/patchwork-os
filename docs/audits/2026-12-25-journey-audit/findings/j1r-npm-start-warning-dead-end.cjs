#!/usr/bin/env node
// Finding (journey 1, re-run): the README's `npm start` prints
//   ⚠ "next start" does not work with "output: standalone" configuration.
//     Use "node .next/standalone/server.js" instead.
// and then works. A reader who obeys the warning gets a server on another
// port (3000, not the README's 3200) whose pages have no scripts or styles,
// so the "Sign in" button never becomes usable.
//
//   node j1r-npm-start-warning-dead-end.cjs <instance|published|main> [dashboard-url]
//
// Exits 1 while the dashboard's own start script prints that warning AND the
// command the warning names serves a sign-in page nobody can sign in on.
// Exits 0 when the warning is gone, or when the command it names works.
// Exits 2 if the check itself could not run.
// Makes and removes the throwaway home chk-j1r-warn; serves on ports 3293 and
// 3294 (the command the warning names is given PORT=3294 to stay in the
// checks' range; left alone it announces port 3000).
// CHK_ADVISED_COMMAND replaces the command the warning names, to prove the
// check can pass (`CHK_ADVISED_COMMAND="npx next start"` must exit 0).
const path = require("node:path");
const lib = require("./j1r-lib.cjs");
const harness = require("../harness/lib.cjs");

const NAME = "chk-j1r-warn";
const PORT_README = 3293;
const PORT_ADVISED = 3294;
const cleanup = () => lib.removeHome(NAME);
const WITH_ENV = "set -a; . ~/.patchwork/.env; set +a; ";

async function main() {
  const variant = lib.variantOf(process.argv[2]);
  lib.freshHome(NAME, variant);
  const dir = lib.dashboardDir();
  const { script, command } = lib.dashboardStartCommand(PORT_README);

  const log1 = path.join(lib.evidenceDir(), `npm-start-warning-${variant}.log`);
  lib.start(NAME, dir, WITH_ENV + command, log1);
  const up = await lib.waitFor(() => lib.portOpen(PORT_README), 40000);
  if (!up) lib.abort([`the dashboard's start script (${script}) did not listen within 40 s; see ${log1}`], cleanup);
  await new Promise((r) => setTimeout(r, 800));
  const out = lib.readLog(log1);
  const warning = /^.*does not work with "output: standalone".*$/m.exec(out);
  const advised = /Use "([^"]+)" instead/.exec(out);
  lib.stopAll(NAME);

  if (!warning || !advised) {
    lib.finish(false, [`[${variant}] the dashboard's start script (${script}) prints no "does not work" warning`], cleanup);
  }

  // Do what the warning says.
  const log2 = path.join(lib.evidenceDir(), `npm-start-warning-advised-${variant}.log`);
  const advisedCommand = process.env.CHK_ADVISED_COMMAND ?? advised[1];
  lib.start(NAME, dir, `${WITH_ENV}PORT=${PORT_ADVISED} ${advisedCommand}`, log2);
  const up2 = await lib.waitFor(() => lib.portOpen(PORT_ADVISED), 40000);
  let canSignIn = false;
  let detail = "the command the warning names did not listen within 40 s";
  if (up2) {
    const { page, record, close } = await harness.openProfile("desktop");
    try {
      await page.goto(`http://127.0.0.1:${PORT_ADVISED}/`, { waitUntil: "domcontentloaded" });
      await harness.settle(page, 1000);
      const onLogin = page.url().includes("/login");
      let disabled = null;
      if (onLogin) {
        await page.getByLabel("Dashboard password").fill(harness.dashboardPassword(NAME));
        const button = page.getByRole("button", { name: "Sign in" });
        // Give the page five seconds to come alive.
        for (let i = 0; i < 10; i++) {
          disabled = await button.isDisabled();
          if (!disabled) break;
          await page.waitForTimeout(500);
        }
        if (!disabled) {
          await button.click();
          try {
            await page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 8000 });
            canSignIn = true;
          } catch {
            canSignIn = false;
          }
        }
      }
      const missing = record.failed.filter((f) => f.status === 404 && /_next\/static/.test(f.url)).length;
      await page.screenshot({ path: path.join(lib.evidenceDir(), `npm-start-warning-advised-${variant}.png`) });
      detail = `sign-in page offered: ${onLogin ? "yes" : "no"}; "Sign in" button ${disabled === null ? "not found" : disabled ? "stays disabled" : "usable"}; ${missing} script/style/font requests answered 404; signed in: ${canSignIn ? "yes" : "no"}`;
    } finally {
      await close();
    }
  }
  lib.finish(
    !canSignIn,
    [
      `[${variant}] start script (${script}) prints: ${warning[0].trim().slice(0, 150)}`,
      `ran ${process.env.CHK_ADVISED_COMMAND ? "the stand-in for what it names" : "what it names"} (${advisedCommand}): ${detail}`,
    ],
    cleanup,
  );
}

main().catch((e) => lib.abort([`check could not complete: ${String(e).slice(0, 300)}`], cleanup));
