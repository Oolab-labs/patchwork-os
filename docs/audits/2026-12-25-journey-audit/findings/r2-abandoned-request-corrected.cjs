#!/usr/bin/env node
// V05, corrected check (second reviewer).
//
// The first reviewer's j3s-abandoned-request-still-runs.cjs looks, by default,
// 5 seconds after the agent's connection closed. At that moment the bridge
// still holds the agent's session (its reconnect grace, 120 s on these
// installs), and the tool call's abort signal has not fired: it fires when the
// grace ends (read: src/bridge.ts cleanupSession -> transport.detach()). The
// proposed change hands that signal to the approval wait, so it withdraws the
// card when the grace ends, not before. Run with its default timing, that
// check would therefore still exit 1 after the proposed change.
//
// This check makes both moments explicit in one run and ties the exit code to
// the moment the proposed change is about:
//   - shortly after the agent left (inside the grace): reported, not judged;
//   - after the grace has passed: judged.
//
//   . <audit>/env.sh && node corrected-check.cjs <instance> <dashboard-url>
//   (about three minutes)
//
// Exit 1 while, after the grace has passed, the request is still offered with
// no sign that nobody is waiting, and approving it says plain "Approved" while
// nothing runs. Exit 0 when the card is withdrawn, or the card / the question /
// the notice says that nothing is waiting. Exit 2 if it could not run.
const path = require("node:path");

const HARNESS = process.env.HARNESS || __dirname + "/../harness";
if (!HARNESS || !process.env.AUDIT_ROOT) {
  console.error("source the audit env.sh first (HARNESS and AUDIT_ROOT)");
  process.exit(2);
}
const h = require(path.join(HARNESS, "..", "journeys", "j3-simple-lib.cjs"));

const NO_CALLER = /No waiting caller|nothing (is|was) waiting|nobody is waiting|no longer waiting|caller (has )?(left|gone)|agent has (left|gone|moved on)|does NOT run|recorded only/i;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node corrected-check.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  let code = 2;
  const { page, close } = await h.openProfile("desktop");
  try {
    await h.seedOne(instance, { waitSeconds: 12 });
    for (let i = 0; i < 45 && h.agentOutcome(instance).state !== "agent gave up"; i++) await h.sleep(1000);
    if (h.agentOutcome(instance).state !== "agent gave up") throw new Error("the stand-in agent did not stop waiting");
    const leftAt = Date.now();
    const graceMs = Number(h.bridge(instance, "GET", "/status").gracePeriodMs) || 120000;

    const dialogs = [];
    page.on("dialog", async (d) => {
      dialogs.push(d.message());
      await d.accept();
    });
    await h.signIn(page, base, instance);
    await h.settle(page, 2000);
    const toQueue = async () => {
      await page.locator("aside.app-sidebar").getByRole("link", { name: /Overview/ }).first().click();
      await h.settle(page, 800);
      await page.locator("aside.app-sidebar").getByRole("link", { name: /Approvals/ }).first().click();
      await h.settle(page, 2500);
    };

    // inside the grace: reported only
    await toQueue();
    const early = page.locator("article.apc").first();
    const earlyText = (await early.count()) ? (await early.innerText()).replace(/\s+/g, " ") : "";
    const s1 = h.bridge(instance, "GET", "/status");
    console.log(
      `${Math.round((Date.now() - leftAt) / 1000)} s after the agent left (bridge: ${s1.activeSessions} sessions, ${s1.sessionsInGrace} in grace of ${graceMs / 1000} s): ${earlyText ? `card offered, ${NO_CALLER.test(earlyText) ? "marked as having no caller" : "no sign the agent has gone"}` : "no card"} [reported, not judged: the proposed change acts when the grace ends]`,
    );

    // after the grace: judged
    while (Date.now() - leftAt < graceMs + 15000) await h.sleep(2000);
    await toQueue();
    const s2 = h.bridge(instance, "GET", "/status");
    const waited = Math.round((Date.now() - leftAt) / 1000);
    const card = page.locator("article.apc").first();
    if ((await card.count()) === 0) {
      console.log(`${waited} s after (bridge: ${s2.activeSessions} sessions, ${s2.sessionsInGrace} in grace): the request is no longer offered: "${(await page.locator("main h1").first().innerText()).replace(/\s+/g, " ").trim()}"`);
      code = 0;
    } else {
      const text = (await card.innerText()).replace(/\s+/g, " ");
      const cardSays = NO_CALLER.test(text);
      const countdown = (text.match(/\d+m \d+s remaining/) || ["no countdown"])[0];
      const toggle = card.locator("button.approval-params-toggle");
      if (await toggle.count()) await toggle.first().click();
      await page.waitForTimeout(400);
      let toast = "";
      const approve = card.locator("button.apc-approve-btn");
      if ((await approve.count()) && !(await approve.first().isDisabled())) {
        await approve.first().click();
        await page.waitForTimeout(1200);
        toast = (await page.locator("[data-toast-viewport]").first().innerText().catch(() => "")).replace(/[✓×]/g, "").replace(/\s+/g, " ").trim();
      }
      await page.waitForTimeout(2500);
      const fileStillThere = h.truth(instance).fileExists;
      const questionSays = dialogs.some((d) => NO_CALLER.test(d));
      const toastSays = NO_CALLER.test(toast);
      const told = cardSays || questionSays || toastSays;
      console.log(
        `${waited} s after (bridge: ${s2.activeSessions} sessions, ${s2.sessionsInGrace} in grace): card still offered ("${countdown}"), says nobody is waiting: ${cardSays ? "yes" : "no"}; question asked: ${JSON.stringify(dialogs)}; notice: "${toast}"; file still exists: ${fileStillThere}`,
      );
      code = told ? 0 : 1;
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 240)}`);
  }
  await close();
  process.exit(code);
})();
