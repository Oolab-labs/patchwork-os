#!/usr/bin/env node
// Finding (journey 1, re-run): the README's dashboard line, typed after the
// README's two install lines and nothing else, serves an HTTP 503 text page
// ("Dashboard auth not configured. Set DASHBOARD_PASSWORD and
// DASHBOARD_SESSION_SECRET ..."). `init` did create both values, in
// ~/.patchwork/.env, but the dashboard does not read that file and the README
// does not say to load it.
//
//   node j1r-readme-dashboard-503.cjs <instance|published|main> [dashboard-url]
//
// Exits 1 while the README's own start command ends at the 503 AND the README
// still says nothing about the credentials; exits 0 when either the command
// reaches a sign-in page or the README names the missing step. Exits 2 if the
// check itself could not run.
// Makes and removes the throwaway home chk-j1r-503; serves on port 3291.
const http = require("node:http");
const path = require("node:path");
const lib = require("./j1r-lib.cjs");

const NAME = "chk-j1r-503";
const PORT = 3291;
const cleanup = () => lib.removeHome(NAME);

function get(url, hops = 0, chain = []) {
  return new Promise((resolve, reject) => {
    http
      // Ask as a browser does: without this the dashboard answers a script with JSON.
      .get(url, { headers: { accept: "text/html,application/xhtml+xml" } }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => {
          chain.push(`${res.statusCode} ${new URL(url).pathname}`);
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 6) {
            resolve(get(new URL(res.headers.location, url).toString(), hops + 1, chain));
          } else {
            resolve({ status: res.statusCode, url, body, chain });
          }
        });
      })
      .on("error", reject);
  });
}

async function main() {
  const variant = lib.variantOf(process.argv[2]);
  lib.freshHome(NAME, variant);
  const dir = lib.dashboardDir();
  const { script, command } = lib.dashboardStartCommand(PORT);
  const log = path.join(lib.evidenceDir(), `readme-dashboard-503-${variant}.log`);
  lib.start(NAME, dir, command, log);
  const up = await lib.waitFor(() => lib.portOpen(PORT), 40000);
  if (!up) {
    lib.abort([`the dashboard's start script (${script}) did not listen on ${PORT} within 40 s; see ${log}`], cleanup);
  }
  const res = await get(`http://127.0.0.1:${PORT}/`);
  const offersSignIn = res.status === 200 && /\/login/.test(res.url);
  const readme = lib.readmeText();
  const readmeSaysHow = /DASHBOARD_PASSWORD|DASHBOARD_SESSION_SECRET|\.patchwork\/\.env/.test(readme.text);
  const said = res.body.replace(/\s+/g, " ").trim().slice(0, 140);
  lib.finish(
    !offersSignIn && !readmeSaysHow,
    [
      `[${variant}] after "npm install -g" + "patchwork-os init", the dashboard's own start script (${script}) answers: ${res.chain.join(" -> ")}${offersSignIn ? " (a sign-in page)" : ` "${said}"`}`,
      `README names the credentials or ~/.patchwork/.env: ${readmeSaysHow ? "yes" : "no"} (${readme.file})`,
    ],
    cleanup,
  );
}

main().catch((e) => lib.abort([`check could not complete: ${String(e).slice(0, 300)}`], cleanup));
