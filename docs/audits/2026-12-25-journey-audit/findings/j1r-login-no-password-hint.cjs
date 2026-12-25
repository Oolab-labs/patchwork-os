#!/usr/bin/env node
// Finding (journey 1, re-run): the dashboard's sign-in page asks for "the
// dashboard password" and says nothing about where that password is. It was
// printed once by `patchwork-os init` and saved in ~/.patchwork/.env. A person
// who did not run init (Reader N), or who ran it last week, has nothing on
// the page to go on.
//
//   node j1r-login-no-password-hint.cjs <instance|published|main> [dashboard-url]
//
// With a dashboard URL that answers, looks at that dashboard's sign-in page.
// Without one (or with "-"), makes the throwaway home chk-j1r-login and serves
// the dashboard on port 3295, then removes both.
// Exits 1 while nothing a person can see or hear on the sign-in page says
// where the password comes from; exits 0 when something does. Exits 2 if the
// check itself could not run.
const path = require("node:path");
const lib = require("./j1r-lib.cjs");
const harness = require("../harness/lib.cjs");

const NAME = "chk-j1r-login";
const PORT = 3295;
// Words that would tell a person where to look or whom to ask.
const POINTER = /patchwork(-os)? init|\.patchwork|\.env\b|printed|terminal|command line|installed|set (it )?up|forgot|where (to|do)|ask (the|your|who)/i;

let cleanup = () => 0;

async function answers(url) {
  try {
    const u = new URL(url);
    return await lib.portOpen(Number(u.port || 80), u.hostname === "localhost" ? "127.0.0.1" : u.hostname);
  } catch {
    return false;
  }
}

async function main() {
  const variant = lib.variantOf(process.argv[2]);
  let base = process.argv[3] && process.argv[3] !== "-" ? process.argv[3] : null;
  if (base && !(await answers(base))) base = null;
  if (!base) {
    lib.freshHome(NAME, variant);
    cleanup = () => lib.removeHome(NAME);
    const { command } = lib.dashboardStartCommand(PORT);
    const log = path.join(lib.evidenceDir(), `login-hint-${variant}.log`);
    lib.start(NAME, lib.dashboardDir(), `set -a; . ~/.patchwork/.env; set +a; ${command}`, log);
    const up = await lib.waitFor(() => lib.portOpen(PORT), 40000);
    if (!up) lib.abort([`the dashboard did not listen on ${PORT} within 40 s; see ${log}`], cleanup);
    base = `http://127.0.0.1:${PORT}`;
  }

  const { page, close } = await harness.openProfile("desktop");
  let seen;
  try {
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await harness.settle(page, 1000);
    if (!page.url().includes("/login")) {
      await close();
      lib.abort([`${base} did not offer a sign-in page (landed on ${page.url()})`], cleanup);
    }
    seen = await page.evaluate(() => {
      const text = document.body.innerText;
      const attrs = [];
      for (const el of document.querySelectorAll("[title],[aria-label],[placeholder],[aria-describedby]")) {
        for (const name of ["title", "aria-label", "placeholder"]) {
          const v = el.getAttribute(name);
          if (v) attrs.push(v);
        }
      }
      const links = [...document.querySelectorAll("a[href]")].map((a) => a.textContent.trim()).filter(Boolean);
      return { text, attrs, links };
    });
    seen.first = seen.text.replace(/\s+/g, " ").trim().slice(0, 160);
    await page.screenshot({ path: path.join(lib.evidenceDir(), `login-hint-${variant}.png`) });
    // A person who does not know the password guesses. Does the page help then?
    await page.getByLabel("Dashboard password").fill("a-wrong-guess");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForTimeout(2500);
    const after = await page.evaluate(() => document.body.innerText);
    seen.afterWrongGuess = after.replace(seen.text, "").replace(/\s+/g, " ").trim() || after.replace(/\s+/g, " ").trim().slice(-80);
    seen.text = `${seen.text}\n${after}`;
    await page.screenshot({ path: path.join(lib.evidenceDir(), `login-hint-wrong-guess-${variant}.png`) });
  } finally {
    await close();
  }
  const everything = [seen.text, ...seen.attrs].join("\n");
  const pointer = POINTER.exec(everything);
  lib.finish(
    !pointer,
    [
      `[${variant}] sign-in page at ${base} says: "${seen.first}"; links: ${seen.links.length ? seen.links.join(", ") : "none besides the page itself"}`,
      `after a wrong guess it adds: "${seen.afterWrongGuess}"; words that say where the password comes from: ${pointer ? `"${pointer[0]}"` : "none"}`,
    ],
    cleanup,
  );
}

main().catch((e) => lib.abort([`check could not complete: ${String(e).slice(0, 300)}`], cleanup));
