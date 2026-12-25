#!/usr/bin/env node
// Finding check: the Simple menu a newcomer is given without asking does not
// survive ordinary use. Nobody touches the Simple/Advanced control.
//
//   node sp-default-simple-is-lost.cjs <instance> <dashboard-url>
//
// Three walks, each from a fresh profile:
//   1. desktop: click "Activity" in the menu, then reload the page;
//   2. desktop: click the colour-theme control in the top bar, then reload;
//   3. phone:   open the drawer, tap "Activity", then reload.
// Exit 1 while any of them ends with the menu in Advanced. Exit 0 when all
// three are still in Simple.
const c = require("./sp-check.cjs");

async function walk(size, instance, base, what, act) {
  const prof = await c.fresh(size, instance, base);
  const { page } = prof;
  const start = await c.mode(page);
  await act(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await c.menuSettled(page);
  await c.lib.settle(page, 1000);
  const end = await c.mode(page);
  await prof.close();
  return { size, what, start, end };
}

c.run("sp-default-simple-is-lost.cjs", async ({ instance, base }) => {
  const viaActivity = (size) => async (page) => {
    const m = await c.menu(page, base);
    const activity = m.find((x) => x.path === "/activity");
    await c.go(page, size, activity.label);
  };
  const walks = [
    await walk("desktop", instance, base, 'clicked "Activity", reloaded', viaActivity("desktop")),
    await walk("desktop", instance, base, "clicked the colour-theme control, reloaded", async (page) => {
      await page.locator("button.theme-toggle").first().click();
      await page.waitForTimeout(400);
    }),
    await walk("phone", instance, base, 'tapped "Activity" in the drawer, reloaded', viaActivity("phone")),
  ];
  const saw = walks.map(
    (w) =>
      `${w.size}: started "${w.start.control}" (${w.start.items} menu items); ${w.what}: "${w.end.control}" (${w.end.items} items)${w.size === "phone" ? `; control visible: ${w.end.controlVisible}` : ""}`,
  );
  if (walks.some((w) => w.start.control !== "Simple")) return { saw, couldNotRun: "a fresh profile did not start in Simple" };
  return { saw, present: walks.some((w) => w.end.control !== "Simple") };
});
