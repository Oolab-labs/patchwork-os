#!/usr/bin/env node
// Finding: the dashboard says the zero-connector recipe needs Google Calendar.
//
//   node recipe-says-it-needs-google-calendar.cjs <instance> <dashboard-url> [--size phone]
//
// Exits 1 while either screen states a calendar connector is required
// (Automations: "Required connectors … googleCalendar"; the recipe's own page:
// "It needs Google-calendar connected before it can run.") AND no installed
// recipe file has a step that uses a calendar tool. Exits 0 when neither screen
// says so, or when a recipe really does use one.
const fs = require("node:fs");
const path = require("node:path");
const { J, check, openAutomations, openRecipePage } = require("./j2-simple-check.cjs");

check("recipe-says-it-needs-google-calendar.cjs", async ({ page, instance, size }) => {
  await openAutomations(page, size);
  const block = (await page.locator(".recipes-connectors-section").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  await openRecipePage(page, size, "Daily Status");
  const main = await page.locator("main").innerText();
  const band = /It needs [^.]*calendar[^.]* connected before it can run\./i.exec(main)?.[0] ?? null;

  const dir = path.join(J.patchworkDir(instance), "recipes");
  const calendarSteps = fs
    .readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) =>
      fs
        .readFileSync(path.join(dir, f), "utf8")
        .split("\n")
        .filter((l) => /^\s*-?\s*tool:\s*\S*(calendar|gcal)/i.test(l))
        .map((l) => `${f}: ${l.trim()}`),
    );
  const done = J.runs(instance).some((r) => r.recipeName === "daily-status" && r.status === "done");
  const screenSaysRequired = /calendar/i.test(block) || Boolean(band);
  return {
    present: screenSaysRequired && calendarSteps.length === 0,
    saw:
      `Automations block: ${block ? `"${block}"` : "not shown"}; recipe page: ${band ? `"${band}"` : "no such sentence"}; ` +
      `steps using a calendar tool in the installed recipes: ${calendarSteps.length}; ` +
      `daily-status has ${done ? "already run to done" : "not been run yet"} on this install.`,
  };
});
