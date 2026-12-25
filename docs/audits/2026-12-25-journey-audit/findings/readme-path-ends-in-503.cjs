#!/usr/bin/env node
// The README's dashboard instructions end at an error page.
//
// `init` saves the dashboard's two credentials in ~/.patchwork/.env. The README
// then has the reader build the dashboard and run `npm start`, which never
// reads that file. This check starts the dashboard exactly that way for an
// install whose `init` has already run, and asks for the front page.
//
//   node readme-path-ends-in-503.cjs <instance>
//
// Exit 1 while the front page answers 503 "auth not configured"; 0 once the
// documented path reaches a page a person can use.
const fs = require("node:fs");
const path = require("node:path");
const lib = require("../harness/lib.cjs");

(async () => {
  const instance = process.argv[2];
  if (!instance) {
    console.error("usage: node readme-path-ends-in-503.cjs <instance>");
    process.exit(2);
  }
  const home = lib.homeDir(instance);
  if (!fs.existsSync(path.join(home, ".patchwork", ".env"))) {
    console.error(`${instance}: init has not saved credentials; nothing to check`);
    process.exit(2);
  }
  const port = Number(process.env.CHECK_PORT ?? "3291");
  const dashboard = path.join(lib.auditRoot(), "dashboard-shared");
  // The README's command is `npm start`, which is `next start -p 3200`. Only the
  // port differs here, so that the check cannot collide with a real install.
  const server = lib.startInHome(instance, dashboard, `npx next start -p ${port}`);
  let status = 0;
  let body = "";
  try {
    await lib.waitForHttp(`http://localhost:${port}/dashboard`);
    const res = await fetch(`http://localhost:${port}/dashboard`);
    status = res.status;
    body = (await res.text()).slice(0, 300);
    const dir = lib.evidenceDir();
    if (dir) {
      const p = await lib.openProfile("desktop");
      await p.page.goto(`http://localhost:${port}`, { waitUntil: "load" });
      await lib.snap(p.page, p.record, dir, "j1-07-readme-path-first-load", "opened the address the README gives");
      await p.close();
    }
  } finally {
    server.stop();
  }
  const present = status === 503 && /auth not configured/i.test(body);
  console.log(`GET /dashboard -> ${status}: ${body.replace(/\s+/g, " ").slice(0, 160)}`);
  console.log(present ? "PRESENT: the documented start command serves an error page" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
