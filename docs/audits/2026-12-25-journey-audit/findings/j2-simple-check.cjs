// Shared scaffolding for the journey-2 finding checks.
//
// A check is run as `node <check>.cjs <instance> <dashboard-url> [--size phone]`,
// prints one or two lines saying what it saw, and exits 1 while the problem is
// present and 0 when it is absent. Exit 2 means the check itself could not run
// (so it says nothing about the problem either way).
const J = require("../journeys/j2-simple-lib.cjs");
const { lib } = J;

function args(usageName) {
  const argv = process.argv.slice(2);
  const [instance, base] = argv;
  if (!instance || !base) {
    console.error(`usage: node ${usageName} <instance> <dashboard-url> [--size desktop|phone]`);
    process.exit(2);
  }
  const size = argv.includes("--size") ? argv[argv.indexOf("--size") + 1] : "desktop";
  return { instance, base, size };
}

/**
 * Sign in with a fresh profile and hand the page to `body`. `body` returns
 * { present: boolean, saw: string }.
 */
async function check(usageName, body) {
  const { instance, base, size } = args(usageName);
  const { page, context, record, close } = await lib.openProfile(size);
  const dialogs = [];
  page.on("dialog", async (d) => {
    dialogs.push(`${d.type()}: ${d.message()}`);
    await d.accept();
  });
  let result;
  try {
    await lib.signIn(page, base, instance);
    await lib.settle(page, 1200);
    result = await body({ page, context, record, instance, base, size, dialogs });
  } catch (e) {
    console.log(`CHECK ERROR (${instance}, ${size}): ${String(e).split("\n")[0].slice(0, 300)}`);
    await close();
    process.exit(2);
  }
  await close();
  console.log(`${result.present ? "PRESENT" : "absent"} (${instance}, ${size}): ${result.saw}`);
  process.exit(result.present ? 1 : 0);
}

/** Open the Automations page the way the Simple menu offers it at this size. */
async function openAutomations(page, size) {
  await J.menu(page, size, "Automations");
  await page.getByRole("heading", { name: /Recipes/ }).waitFor();
  await page.waitForTimeout(1200);
}

/** Open one recipe's own page by clicking its name on its card. */
async function openRecipePage(page, size, display) {
  await openAutomations(page, size);
  await page.getByRole("link", { name: new RegExp(`^${display}`) }).first().click();
  await page.waitForURL(/\/recipes\/[^/?]+$/);
  await lib.settle(page, 1500);
}

/** Press Run on a card and confirm the dialog if one is shown. Returns t0 or null. */
async function pressRun(page, display) {
  const btn = J.card(page, display).getByRole("button", { name: /^Run/ });
  if (!(await btn.count()) || (await btn.isDisabled())) return null;
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  await page.waitForTimeout(500);
  const confirm = page.getByRole("button", { name: "Run recipe" });
  let t0 = Date.now();
  if (await confirm.count()) {
    await confirm.click();
    t0 = Date.now();
    // The dialog reads "Starting…" for a moment, then closes by itself.
    await page.getByRole("dialog").first().waitFor({ state: "hidden", timeout: 8000 }).catch(() => {});
  }
  return t0;
}

module.exports = { J, lib, args, check, openAutomations, openRecipePage, pressRun };
