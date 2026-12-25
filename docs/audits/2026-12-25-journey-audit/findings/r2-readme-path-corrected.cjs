#!/usr/bin/env node
// V01, corrected check (second reviewer).
//
// Of the two checks filed for V01, `j1r-readme-dashboard-503.cjs` asserts the
// claim. `readme-path-ends-in-503.cjs` asserts something next to it: it starts
// the server with `npx next start`, not with the dashboard package's own
// `start` script, so if the start script is changed to load the credentials
// (the proposed change) that check keeps answering 503 and stays at exit 1.
// This is that second check with the flaw removed, and with a real browser in
// place of a bare request, so that what is judged is what a person gets.
//
//   node corrected-check.cjs <instance> [dashboard-url]
//
// <instance> is an existing audit install whose `init` has run (it holds
// ~/.patchwork/.env). The dashboard package's `start` script is run in that
// install's clean environment, with nothing added, on a port in the checks'
// range (3200 in the script is rewritten; PORT is exported as well). Then the
// address the README gives is opened in a fresh browser profile.
//
// Exit 1 while the browser ends on the "Dashboard auth not configured" page
//   AND neither the README's Install section nor what `init` prints about the
//   dashboard says how the credentials reach it.
// Exit 0 when the browser reaches a sign-in page or the dashboard, or when the
//   missing step is written where the reader is looking.
// Exit 2 when the check itself could not run, or the page is something else.
//
// DASHBOARD_DIR: a built dashboard to test (default: the audit's shared build).
// CHECK_PORT: default 3299.
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const lib = require(__dirname + "/../harness/lib.cjs");

const instance = process.argv[2];
if (!instance) {
  console.log("usage: node corrected-check.cjs <instance> [dashboard-url]");
  process.exit(2);
}
const PORT = Number(process.env.CHECK_PORT ?? "3299");
const dash = process.env.DASHBOARD_DIR ?? path.join(lib.auditRoot(), "dashboard-shared");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function tcpOpen() {
  return new Promise((resolve) => {
    const s = net.connect({ port: PORT, host: "127.0.0.1" });
    const done = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(800, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
}

(async () => {
  if (!fs.existsSync(path.join(lib.homeDir(instance), ".patchwork", ".env"))) {
    console.log(`${instance}: init has not saved credentials; nothing to check`);
    process.exit(2);
  }
  if (!fs.existsSync(path.join(dash, ".next", "BUILD_ID"))) {
    console.log(`no built dashboard at ${dash}`);
    process.exit(2);
  }
  if (await tcpOpen()) {
    console.log(`port ${PORT} is already in use; set CHECK_PORT`);
    process.exit(2);
  }
  const script = JSON.parse(fs.readFileSync(path.join(dash, "package.json"), "utf8")).scripts?.start;
  if (!script) {
    console.log("the dashboard package has no start script");
    process.exit(2);
  }
  const moved = script.replace(/\b3200\b/g, String(PORT));
  const server = lib.startInHome(instance, dash, `export PATH="$PWD/node_modules/.bin:$PATH" PORT=${PORT}; ${moved}`);
  let seen = null;
  try {
    let up = false;
    for (let i = 0; i < 130 && !up; i++) {
      up = await tcpOpen();
      if (!up) await sleep(300);
    }
    if (!up) {
      console.log(`the start script (${script}) did not listen on ${PORT} within 40 s`);
      server.stop(); // process.exit does not run the finally block below
      await sleep(1500);
      process.exit(2);
    }
    await sleep(600);
    const p = await lib.openProfile("desktop");
    await p.page.goto(`http://localhost:${PORT}`, { waitUntil: "load", timeout: 30000 });
    await lib.settle(p.page, 1000);
    seen = {
      chain: p.record.navigations.map((n) => `${n.status} ${new URL(n.url).pathname}`),
      lastStatus: p.record.navigations.length ? p.record.navigations[p.record.navigations.length - 1].status : 0,
      text: (await p.page.evaluate(() => (document.body ? document.body.innerText : ""))).replace(/\s+/g, " ").trim(),
      signIn: (await p.page.getByLabel("Dashboard password").count()) > 0 || (await p.page.getByLabel("Password").count()) > 0,
      shell: (await p.page.getByRole("link", { name: "Overview" }).count()) > 0,
    };
    const dir = lib.evidenceDir();
    if (dir) await lib.snap(p.page, p.record, dir, "v01-corrected-first-open", "opened the address the README gives");
    await p.close();
  } finally {
    server.stop();
    for (let i = 0; i < 40 && (await tcpOpen()); i++) await sleep(300);
  }

  // Is the missing step written where the reader is looking?
  const named = /DASHBOARD_PASSWORD|DASHBOARD_SESSION_SECRET|\.patchwork\/\.env|\.env\.local/;
  const readmeFile = [path.join(dash, "..", "README.md"), path.join(__dirname, "../../../../README.md")].find(
    (f) => fs.existsSync(f) && /Patchwork OS/.test(fs.readFileSync(f, "utf8")),
  );
  const readme = readmeFile ? fs.readFileSync(readmeFile, "utf8") : "";
  const install = (/^## Install\b[\s\S]*?(?=^## )/m.exec(readme) ?? [""])[0];
  const readmeSays = named.test(install);
  const initLog = path.join(lib.auditRoot(), "logs", `${instance}-init.log`);
  const initOut = fs.existsSync(initLog) ? fs.readFileSync(initLog, "utf8") : null;
  const initDashboardLines = initOut ? initOut.slice(Math.max(0, initOut.indexOf("The web dashboard"))) : "";
  const initSays = initOut === null ? null : named.test(initDashboardLines);

  const errorPage = seen.lastStatus === 503 && /auth not configured/i.test(seen.text);
  const reached = seen.signIn || seen.shell;
  console.log(
    `[${instance}] start script (${script}) in a home where init has run: ${seen.chain.join(" -> ")} — ${
      reached ? (seen.signIn ? "a sign-in page" : "the dashboard") : `"${seen.text.slice(0, 130)}"`
    }`,
  );
  console.log(
    `README Install section names the credentials or where they are: ${readmeSays ? "yes" : "no"}; init's lines about the dashboard do: ${
      initSays === null ? "init output not kept for this install" : initSays ? "yes" : "no"
    }`,
  );
  if (reached) {
    console.log("ABSENT: the README's start command reaches a page a person can use");
    process.exit(0);
  }
  if (!errorPage) {
    console.log("neither the error page nor a usable page: not judged");
    process.exit(2);
  }
  const present = !readmeSays && initSays !== true;
  console.log(present ? "PRESENT: the README's start command ends on the error page and the step past it is not written where the reader is" : "ABSENT: the step is written down");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.log(`could not complete: ${String(e).slice(0, 300)}`);
  process.exit(2);
});
