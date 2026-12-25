#!/usr/bin/env node
// The landing page names the halted recipe but cannot say why: the attention
// item has no reason line, and the page's own assistant, asked the question
// its placeholder suggests, answers that it sees no recent halt.
//
//   node j4-landing-cannot-say-why.cjs <instance> <dashboard-url>
//
// Starting state: a failed run of report-check in the last 24 hours (made with
// `harness/seed.sh <instance> failure` when there is none).
//
// Exit 1 while the attention item shows no reason, or the assistant denies a
// halt the bridge holds; 0 once both give the reason.
const J = require("../journeys/j4-advanced-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-landing-cannot-say-why.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const state = J.ensureFailedRun(instance);
  const failure = J.recentFailures(state.counts)[0];
  const p = await J.openLanding(instance, base);
  await p.page.waitForTimeout(11000); // two polls of the Overview
  const o = await p.page.evaluate(J.readOverviewInPage);
  const input = p.page.getByLabel("Copilot chat input");
  const placeholder = await input.getAttribute("placeholder");
  const before = await p.page.locator(".td-copilot-msg-bot").count();
  await input.fill("why did report-check halt");
  await input.press("Enter");
  let reply = null;
  try {
    await p.page.waitForFunction((n) => document.querySelectorAll(".td-copilot-msg-bot").length > n, before, { timeout: 30000 });
    reply = (await p.page.locator(".td-copilot-msg-bot").last().innerText()).replace(/\s+/g, " ").trim();
  } catch {
    reply = null;
  }
  await p.page.locator(".td-copilot").scrollIntoViewIfNeeded();
  const dir = J.evidenceDir(instance, "checks");
  await J.lib.snap(p.page, p.record, dir, "landing-cannot-say-why", "assistant reply, with the attention pane's state recorded beside it");
  await p.close();
  const itemShown = o.attentionItems.length > 0;
  const noReason = itemShown && o.attentionReasonLines.length === 0;
  const denies = /don.t see a recent halt|no recent halts/i.test(reply || "");
  console.log(`bridge: run #${failure?.seq} of report-check failed (${failure?.steps?.[0]?.haltCategory}) · attention item: "${o.attentionItems[0] ?? ""}" · reason lines on it: ${o.attentionReasonLines.length}`);
  console.log(`placeholder: "${placeholder}" · asked "why did report-check halt" · reply: "${reply}"`);
  const present = noReason || denies;
  console.log(present ? "PRESENT: the landing page does not give the reason the bridge holds" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
