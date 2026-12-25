#!/usr/bin/env node
// From a phone on the same network, the dashboard cannot be signed in to.
//
// `npm start` prints a network address beside the localhost one. This opens the
// dashboard through that address at phone size, as a phone on the same network
// would, types the right password and presses Sign in.
//
//   node phone-network-address-cannot-sign-in.cjs <instance> <dashboard-url>
//
// Exit 1 while a correct password leaves the person on the sign-in page with no
// session and no message; 0 once they get in, or are told why they cannot.
// Exit 2 if this machine has no address other than loopback.
const os = require("node:os");
const lib = require("../harness/lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node phone-network-address-cannot-sign-in.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const address = Object.values(os.networkInterfaces())
    .flat()
    .find((a) => a && a.family === "IPv4" && !a.internal)?.address;
  if (!address) {
    console.log("this machine has no network address other than loopback");
    process.exit(2);
  }
  const url = new URL(base);
  url.hostname = address;
  const p = await lib.openProfile("phone");
  const { page, record } = p;
  await page.goto(url.toString(), { waitUntil: "domcontentloaded" });
  await page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForTimeout(4000);
  const dir = lib.evidenceDir();
  if (dir) await lib.snap(page, record, dir, "phone-network-address-after-sign-in", "right password, Sign in pressed");
  const stillOnSignIn = new URL(page.url()).pathname.includes("/login");
  const session = (await p.context.cookies()).some((c) => c.name === "patchwork_session");
  const text = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ");
  const explained = /https|secure|not secure|localhost|cookie/i.test(text);
  await p.close();
  console.log(
    `through the network address, plain http: after Sign in the page is ${stillOnSignIn ? "the sign-in page again" : "the dashboard"}; session kept: ${session}; the page says why: ${explained}`,
  );
  const present = stillOnSignIn && !session && !explained;
  console.log(present ? "PRESENT: a correct password silently returns to the sign-in page" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
