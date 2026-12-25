#!/usr/bin/env node
// Finding: "Hit Run on any recipe" — Run on a recipe that is triggered by an
// event runs it with no event, and the screen reports success.
//
//   node run-on-event-recipe-reports-done.cjs <instance> <dashboard-url> [--size phone]
//
// It presses Run on "Ambient Journal" (triggered by a git commit; the first Run
// button on the Automations page) and waits for the screen's verdict. Exits 1
// while the screen says Done AND the line the run appended to the journal has
// no commit in it AND nothing reached the inbox. Exits 0 when Run is not
// offered for this recipe, when it asks for the event's data first, or when
// the run no longer writes an empty record. It adds one run and one journal
// line to the instance.
const fs = require("node:fs");
const path = require("node:path");
const { J, check, openAutomations, pressRun } = require("./j2-simple-check.cjs");

check("run-on-event-recipe-reports-done.cjs", async ({ page, instance, size }) => {
  const journalDir = path.join(J.patchworkDir(instance), "journal");
  const readJournal = () =>
    fs.existsSync(journalDir)
      ? fs.readdirSync(journalDir).map((f) => fs.readFileSync(path.join(journalDir, f), "utf8")).join("")
      : "";
  const before = readJournal();
  const inboxBefore = (J.api(instance, "/inbox").items ?? []).length;

  await openAutomations(page, size);
  const firstRunCard = await page.evaluate(
    () => document.querySelector(".recipes-gallery-card .rgc-name")?.childNodes[0]?.textContent ?? null,
  );
  const cardText = (await J.card(page, "Ambient Journal").innerText()).replace(/\s+/g, " ");
  const t0 = await pressRun(page, "Ambient Journal");
  if (t0 === null) {
    return { present: false, saw: `Run is not offered on the Ambient Journal card ("${cardText.slice(0, 80)}").` };
  }
  const dialogStillOpen = await page.getByRole("dialog").count();
  if (dialogStillOpen) {
    const text = (await page.getByRole("dialog").first().innerText()).replace(/\s+/g, " ");
    return { present: false, saw: `Run opened a dialog that did not start the run: "${text.slice(0, 160)}"` };
  }
  const strip = page.locator(".global-live-runs-strip");
  await strip.waitFor({ timeout: 20000 });
  await page.waitForTimeout(2500);
  const verdict = (await strip.innerText()).replace(/\s+/g, " ").trim();
  const appended = readJournal().slice(before.length).trim();
  const inboxAfter = (J.api(instance, "/inbox").items ?? []).length;
  const emptyRecord = /committed\s+—\s*$/.test(appended);
  return {
    present: /Done/.test(verdict) && emptyRecord && inboxAfter === inboxBefore,
    saw:
      `first Run button on the page belongs to "${firstRunCard}"; screen verdict: "${verdict}"; ` +
      `line appended to ~/.patchwork/journal: "${appended}"; inbox items ${inboxBefore} -> ${inboxAfter}.`,
  };
});
