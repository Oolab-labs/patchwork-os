#!/usr/bin/env node
// Finding check: at phone size, tapping a dotted-underlined word in an
// explainer card does not leave its explanation on screen.
//
//   node sp-dotted-words-do-not-open-on-tap.cjs <instance> <dashboard-url>
//
// Fresh profile at 390x844 with touch. Opens menu pages in turn until one
// shows an explainer card with a dotted word, taps that word once, and looks
// for the explanation half a second later. Also reports for how long the
// explanation was open, if it opened at all.
// Exit 1 while no explanation is on screen after the tap. Exit 0 when one is.
const c = require("./sp-check.cjs");

c.run("sp-dotted-words-do-not-open-on-tap.cjs", async ({ instance, base }) => {
  const prof = await c.fresh("phone", instance, base);
  const { page } = prof;
  const simple = await c.menu(page, base);
  const word = page.locator("main#main-content aside[role='note'] button[aria-expanded]").first();
  let on = null;
  for (const item of simple) {
    await c.go(page, "phone", item.label);
    if (await word.count()) {
      on = item.label;
      break;
    }
  }
  if (!on) {
    await prof.close();
    return { saw: ["no explainer card with a dotted word on any menu page"], couldNotRun: "nothing to tap" };
  }
  const text = (await word.innerText()).trim();
  await page.evaluate(() => {
    const b = document.querySelector("main#main-content aside[role='note'] button[aria-expanded]");
    window.__open = { at: null, ms: 0 };
    new MutationObserver(() => {
      const now = performance.now();
      if (b.getAttribute("aria-expanded") === "true") window.__open.at = now;
      else if (window.__open.at !== null) window.__open.ms += now - window.__open.at;
    }).observe(b, { attributes: true, attributeFilter: ["aria-expanded"] });
  });
  await word.tap();
  await page.waitForTimeout(600);
  const shown = await page.evaluate(() => {
    const tip = document.querySelector("[role='tooltip']");
    return !!tip && tip.checkVisibility();
  });
  const open = await page.evaluate(() => window.__open);
  await prof.close();
  const saw = [
    `phone, "${on}": tapped the dotted word "${text}"; explanation on screen half a second later: ${shown}` +
      (shown ? "" : open.at === null ? "; it never opened" : `; it opened and closed again within ${Math.max(1, Math.round(open.ms))} ms`),
  ];
  return { saw, present: !shown };
});
