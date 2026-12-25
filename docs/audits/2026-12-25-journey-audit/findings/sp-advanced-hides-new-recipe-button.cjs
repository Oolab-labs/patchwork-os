#!/usr/bin/env node
// Check (not raised as a finding; outside the simple-premise question): in the
// Advanced menu at 1440x900 the "New recipe" button above the menu is squeezed
// to nothing, and the last menu items are below the bottom of the screen.
//
//   node sp-advanced-hides-new-recipe-button.cjs <instance> <dashboard-url>
//
// Fresh desktop profile. Measures the button in Simple, clicks the mode
// control once, measures it again.
// Exit 1 while the button is under 10 px tall in Advanced. Exit 0 otherwise.
const c = require("./sp-check.cjs");

c.run("sp-advanced-hides-new-recipe-button.cjs", async ({ instance, base }) => {
  const prof = await c.fresh("desktop", instance, base);
  const { page } = prof;
  const measure = () =>
    page.evaluate(() => {
      const a = document.querySelector("a.sidebar-create");
      const links = [...document.querySelectorAll("aside.app-sidebar a.app-nav-link")];
      const below = links.filter((l) => l.getBoundingClientRect().bottom > window.innerHeight).map((l) => l.innerText.trim().split("\n")[0]);
      return { control: document.querySelector("button.nav-mode-toggle")?.textContent.trim(), buttonText: a ? a.innerText.trim() : null, buttonHeight: a ? Math.round(a.getBoundingClientRect().height) : null, items: links.length, belowTheScreen: below, screen: `${window.innerWidth}x${window.innerHeight}` };
    });
  const before = await measure();
  await page.locator("button.nav-mode-toggle").click();
  await page.waitForTimeout(500);
  const after = await measure();
  await prof.close();
  const saw = [
    `${before.screen}: "${before.control}" — "${before.buttonText}" is ${before.buttonHeight} px tall, ${before.items} items, below the screen: ${before.belowTheScreen.join(", ") || "none"}`,
    `after one click on the control: "${after.control}" — "${after.buttonText}" is ${after.buttonHeight} px tall, ${after.items} items, below the screen: ${after.belowTheScreen.join(", ") || "none"}`,
  ];
  if (after.control !== "Advanced") return { saw, couldNotRun: "the control did not switch to Advanced" };
  return { saw, present: after.buttonHeight !== null && after.buttonHeight < 10 };
});
