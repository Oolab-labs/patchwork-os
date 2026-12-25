#!/usr/bin/env node
// Finding check: the agent that asked gives up and disconnects, yet its
// request stays on the Approvals page looking exactly like a live one, and the
// person can still approve it.
//
//   node j3s-abandoned-request-still-runs.cjs <instance> <dashboard-url>
//
// Starting state (made here with the harness): the agent asks to delete
// notes/old-draft.md and stops waiting after 20 seconds.
//
// ABANDONED_FOR_SECONDS says how long after that the person looks (default 5).
// What approving then does depends on it, and the check prints which:
//   - a few seconds after: the file is deleted, with nobody waiting;
//   - 150 (past the bridge's 2-minute reconnect grace): the page says
//     "Approved" and nothing is deleted.
//
// Exit 1 while the abandoned request is still offered with no sign that the
// caller has gone. Exit 0 when the card is withdrawn, or says so.
const h = require("../journeys/j3-simple-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3s-abandoned-request-still-runs.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  await h.seedOne(instance, { waitSeconds: 20 });
  for (let i = 0; i < 45 && h.agentOutcome(instance).state !== "agent gave up"; i++) await h.sleep(1000);
  const waited = Number(process.env.ABANDONED_FOR_SECONDS ?? "5");
  await h.sleep(waited * 1000);
  const agent = h.agentOutcome(instance);
  const status = h.bridge(instance, "GET", "/status");
  const sessions = `bridge sessions: ${status.activeSessions} active, ${status.sessionsInGrace} in grace`;
  const { page, close } = await h.openProfile("desktop");
  let code = 2;
  try {
    const dialogs = [];
    page.on("dialog", async (d) => {
      dialogs.push(d.message());
      await d.accept();
    });
    await h.signIn(page, base, instance);
    await h.settle(page, 2000);
    await page.locator("aside.app-sidebar").getByRole("link", { name: /Approvals/ }).first().click();
    await h.settle(page, 2500);
    const card = page.locator("article.apc").first();
    if ((await card.count()) === 0) {
      console.log(`agent: ${agent.state}, ${waited} s ago; ${sessions}. The Approvals page no longer offers the request: "${(await page.locator("main h1").first().innerText()).trim()}"`);
      code = 0;
    } else {
      const text = (await card.innerText()).replace(/\s+/g, " ");
      const marked = /No waiting caller|expired|gave up|disconnected|nobody is waiting|no longer waiting/i.test(text);
      const toggle = card.locator("button.approval-params-toggle");
      if (await toggle.count()) await toggle.first().click();
      await page.waitForTimeout(400);
      const approve = card.locator("button.apc-approve-btn");
      const canPress = (await approve.count()) > 0 && !(await approve.first().isDisabled());
      let toast = "";
      if (canPress) {
        await approve.first().click();
        await page.waitForTimeout(1200);
        toast = (await page.locator("[data-toast-viewport]").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      }
      await page.waitForTimeout(2500);
      const t = h.truth(instance);
      console.log(
        `agent: ${agent.state} (${agent.error ?? ""}), ${waited} s ago; ${sessions}. Card still offered ${marked ? "WITH" : "with no"} sign the caller has gone: "${text.slice(0, 100)}"`,
      );
      console.log(
        `approve pressed: ${canPress}; asked: ${JSON.stringify(dialogs)}; page said: "${toast}"; file still exists: ${t.fileExists}; agent told anything: ${t.agent.state === "agent answered" ? "yes" : "no"}`,
      );
      code = marked ? 0 : 1;
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  await close();
  process.exit(code);
})();
