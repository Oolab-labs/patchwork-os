#!/usr/bin/env node
// Finding check: the agent that asked gives up and disconnects, yet the
// request stays in the queue looking exactly like a live one, and approving it
// afterwards carries out the action with nobody waiting for the answer.
//
//   node j3s-abandoned-request-still-runs.cjs <instance> <dashboard-url>
//
// Starting state (made here with the harness): the agent asks to delete
// notes/old-draft.md and stops waiting after 20 seconds.
// Exit 1 while the card shows no sign that the caller has gone AND approving
// it deletes the file. Exit 0 when the card is withdrawn or marked, or when
// approving it no longer runs the action.
const h = require("../journeys/j3-simple-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3s-abandoned-request-still-runs.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  await h.seedOne(instance, { waitSeconds: 20 });
  for (let i = 0; i < 45 && h.agentOutcome(instance).state !== "agent gave up"; i++) await h.sleep(1000);
  // ABANDONED_FOR_SECONDS: how long the request has been abandoned before the
  // person looks. Default 5. Use 150 to pass the bridge's 2-minute reconnect
  // grace, after which it holds no session at all for the caller.
  await h.sleep(Number(process.env.ABANDONED_FOR_SECONDS ?? "5") * 1000);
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
      console.log(`agent: ${agent.state}; ${sessions}. The queue shows no card for the abandoned request: "${(await page.locator("main h1").first().innerText()).trim()}"`);
      code = 0;
    } else {
      const text = (await card.innerText()).replace(/\s+/g, " ");
      const marked = /No waiting caller|expired|gave up|disconnected|nobody is waiting|no longer waiting/i.test(text);
      const toggle = card.locator("button.approval-params-toggle");
      if (await toggle.count()) await toggle.first().click();
      await page.waitForTimeout(400);
      const approve = card.locator("button.apc-approve-btn");
      const canPress = (await approve.count()) > 0 && !(await approve.first().isDisabled());
      if (canPress) await approve.first().click();
      await page.waitForTimeout(3500);
      const t = h.truth(instance);
      console.log(
        `agent: ${agent.state} (${agent.error ?? ""}); ${sessions}. Card still shown ${marked ? "WITH" : "with no"} sign the caller has gone; header reads "${text.slice(0, 110)}"`,
      );
      console.log(
        `approve pressed: ${canPress}; confirmation said: ${JSON.stringify(dialogs)}; file still exists: ${t.fileExists}; agent told anything: ${t.agent.state === "agent answered" ? "yes" : "no"}`,
      );
      code = !marked && canPress && !t.fileExists ? 1 : 0;
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  await close();
  process.exit(code);
})();
