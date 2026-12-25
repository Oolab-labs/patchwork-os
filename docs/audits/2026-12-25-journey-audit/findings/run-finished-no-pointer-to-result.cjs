#!/usr/bin/env node
// Finding: when a run finishes, the screen it was started from does not say
// where the result is, and its "Done" goes away by itself.
//
//   node run-finished-no-pointer-to-result.cjs <instance> <dashboard-url> [--size phone]
//
// Presses Run on "Daily Status" on the Automations page and watches that page
// for 45 seconds. Exits 1 while, in that time, no link to the inbox (other than
// the menu's own item) and no mention of the inbox appears in the toast, the
// run strip or the card, although the run delivered a note there. Also reports
// how long the word Done stayed, whether the menu's Inbox item changed, and
// where "View run" points. It adds one run to the instance.
const { J, check, openAutomations, pressRun } = require("./j2-simple-check.cjs");
const fs = require("node:fs");
const path = require("node:path");

check("run-finished-no-pointer-to-result.cjs", async ({ page, instance, size }) => {
  await openAutomations(page, size);
  const t0 = await pressRun(page, "Daily Status");
  if (t0 === null) return { present: false, saw: "Run is not offered on the Daily Status card." };
  const dir = path.join(J.evidenceDir(instance), "check-run-finished");
  fs.mkdirSync(dir, { recursive: true });
  const changes = await J.watch(page, { slug: "daily-status", seconds: 45, t0, dir, label: "w", size });
  const s = J.signals(changes);
  const delivered = J.runs(instance)
    .filter((r) => r.recipeName === "daily-status" && r.status === "done")
    .some((r) => (r.inboxOutputs ?? []).length > 0);
  const stillSaysDone = await page.evaluate(() =>
    /\bDone\b/.test(
      `${document.querySelector(".global-live-runs-strip")?.innerText ?? ""} ${document.querySelector('[data-recipe-row="daily-status"]')?.innerText ?? ""}`,
    ),
  );
  const pointer = s.inboxLinkEverShown || s.wordInboxInRunSignals;
  return {
    present: delivered && !pointer,
    saw:
      `finished signal: ${s.finished ? `"${s.finished.text}" at ${(s.finished.ms / 1000).toFixed(1)} s` : "none in 45 s"}; ` +
      `the word Done left the page at ${s.finishedWordGone ? `${((s.finishedWordGone.cardMs ?? s.finishedWordGone.stripMs) / 1000).toFixed(0)} s` : "—"} (still shown after 45 s: ${stillSaysDone}); ` +
      `toast: ${s.startedToast ? `"${s.startedToast.text}" for ${((s.startedToast.goneMs - s.startedToast.shownMs) / 1000).toFixed(1)} s` : "none"}; ` +
      `link or wording pointing to the inbox on this page during the 45 s: ${pointer ? JSON.stringify(s.inboxLinks) : "none"}; ` +
      `menu item stayed "${s.inboxMenuTexts.join('" / "')}"; the run delivered a note to the inbox: ${delivered}.`,
  };
});
