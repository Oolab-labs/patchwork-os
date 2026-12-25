#!/usr/bin/env node
// Finding: the note a recipe delivers is shorter than what its agent step
// wrote — everything before the first list item, heading, quote, table row or
// bold line is dropped on the way to the inbox.
//
//   node agent-reply-loses-its-opening.cjs <instance> <dashboard-url> [--size phone]
//
// Presses Run on "Daily Status", waits for it to finish, and compares three
// things: the reply the bridge recorded for the agent step (the run row named
// daily-status:agent), the note written to ~/.patchwork/inbox, and what the
// Inbox page shows. Exits 1 while the first line of the recorded reply is in
// neither the note nor the page. Exits 0 when it is there, or when the reply
// has nothing before its first markdown line (then this check cannot tell and
// says so). It adds one run to the instance.
//
// On the audit machine the reply comes from the stand-in model CLI, whose text
// is one sentence followed by a numbered list. The stand-in emits the whole
// text; the run row shows the bridge received it whole.
const { J, check, openAutomations, pressRun } = require("./j2-simple-check.cjs");

check("agent-reply-loses-its-opening.cjs", async ({ page, instance, size }) => {
  const seqBefore = Math.max(0, ...J.runs(instance).map((r) => r.seq));
  await openAutomations(page, size);
  const t0 = await pressRun(page, "Daily Status");
  if (t0 === null) return { present: false, saw: "Run is not offered on the Daily Status card." };
  await page.locator(".global-live-runs-strip", { hasText: /Done|Error/ }).waitFor({ timeout: 40000 });
  await page.waitForTimeout(1500);
  const rows = J.runs(instance).filter((r) => r.seq > seqBefore);
  const agent = rows.find((r) => r.recipeName === "daily-status:agent");
  const parent = rows.find((r) => r.recipeName === "daily-status");
  if (!agent?.outputTail) {
    return { present: false, saw: `no recorded agent reply to compare (parent run: ${parent?.status ?? "missing"}).` };
  }
  const replyLines = agent.outputTail.split("\n");
  const firstMarkdown = replyLines.findIndex((l) => /^(#|>|`|\||[-*+] |\d+\. |\*\*)/.test(l.trimStart()));
  const opening = replyLines[0];
  const file = Object.entries(J.producedFiles(instance)).find(([p]) => /inbox\/daily-status-/.test(p));
  const inFile = Boolean(file && file[1].includes(opening));

  await J.menu(page, size, "Inbox");
  await page.getByRole("heading", { name: /Inbox/ }).waitFor();
  await page.waitForTimeout(1500);
  const reader = (await page.locator(".inbox-reader-content").innerText().catch(() => "")) ?? "";
  const onPage = reader.includes(opening);
  if (firstMarkdown <= 0) {
    return {
      present: !inFile,
      saw: `the reply has nothing before its first markdown line, so this run cannot show the drop; opening line in the note: ${inFile}.`,
    };
  }
  return {
    present: !inFile && !onPage,
    saw:
      `agent step replied ${replyLines.length} lines, opening with "${opening}"; ` +
      `the inbox note holds ${file ? J.noteBody(file[1]).trim().split("\n").length : 0} lines and starts "${file ? J.noteBody(file[1]).split("\n")[0] : "(no note)"}"; ` +
      `opening line in the note: ${inFile}; on the Inbox page: ${onPage}; lines dropped: ${firstMarkdown}.`,
  };
});
