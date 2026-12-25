#!/usr/bin/env node
// Finding check: on Butler (where a Simple-menu newcomer lands from the second
// visit on) a high-risk, irreversible request is asked about with the tool's
// name only, and one press of "Yes, go ahead" carries it out.
//
//   node j3s-butler-one-word-one-tap.cjs <instance> <dashboard-url>
//
// Starting state (made here with the harness): an agent asks to delete
// notes/old-draft.md, not to the trash; the bridge holds it as high risk.
// Exit 1 while the problem is present: the ask does not name the file, or one
// press deletes the file with no second step. Exit 0 when Butler names the
// target and does not act on a single press (or does not offer the press).
const h = require("../journeys/j3-simple-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3s-butler-one-word-one-tap.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  await h.seedOne(instance);
  const { context, page: first, close } = await h.openProfile("desktop");
  let code = 2;
  try {
    await h.signIn(first, base, instance);
    await h.settle(first, 2000);
    // second visit: a new tab, the same address
    const page = await context.newPage();
    const dialogs = [];
    page.on("dialog", async (d) => {
      dialogs.push(`${d.type()}: ${d.message()}`);
      await d.dismiss(); // a person who is shown a question and is unsure says no
    });
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await h.settle(page, 2500);
    if (!page.url().includes("/butler")) {
      await page.locator("aside.app-sidebar").getByRole("link", { name: /^Butler/ }).first().click();
      await h.settle(page, 2500);
    }
    const ask = page.locator('section[aria-labelledby="butler-ask"]');
    const askText = (await ask.count()) ? (await ask.first().innerText()).replace(/\s+/g, " ").trim() : "";
    const namesTarget = /old-draft\.md/.test(askText);
    const saysUndo = /undo|undone|irreversible|permanent/i.test(askText);
    const yes = ask.getByRole("button", { name: "Yes, go ahead" });
    let pressed = false;
    if (await yes.count()) {
      await yes.first().click();
      pressed = true;
      await page.waitForTimeout(3500);
    }
    const t = h.truth(instance);
    const deletedOnOnePress = pressed && dialogs.length === 0 && !t.fileExists;
    const visibleAfter = (await page.locator("main.butler").first().innerText().catch(() => "")).replace(/\s+/g, " ");
    console.log(
      `Butler asked: "${askText.slice(0, 160)}" | names the file: ${namesTarget ? "yes" : "no"} | says it cannot be undone: ${saysUndo ? "yes" : "no"}`,
    );
    console.log(
      `one press of "Yes, go ahead": ${pressed ? "made" : "not offered"}; second step: ${dialogs.length ? dialogs.join(" / ") : "none"}; file still exists: ${t.fileExists}; page then reads: "${visibleAfter.replace(/^Yes\. I will go ahead\. /, "[hidden announcer] ").slice(0, 90)}"`,
    );
    code = !namesTarget || deletedOnOnePress ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  await close();
  process.exit(code);
})();
