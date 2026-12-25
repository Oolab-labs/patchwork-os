#!/usr/bin/env node
// Finding: a recipe's own page cannot start a run.
//
//   node recipe-page-has-no-run-control.cjs <instance> <dashboard-url> [--size phone]
//
// Opens "Daily Status" by clicking its name on the Automations page and looks
// for any button or link on that page whose name is Run / Run now / Run recipe.
// Exits 1 while there is none. Also reports whether the page tells the person
// to use one.
const { check, openRecipePage } = require("./j2-simple-check.cjs");

check("recipe-page-has-no-run-control.cjs", async ({ page, size }) => {
  await openRecipePage(page, size, "Daily Status");
  const seen = await page.evaluate(() => {
    const main = document.querySelector("main");
    const t = (e) => e.innerText.replace(/\s+/g, " ").trim();
    const controls = [...main.querySelectorAll("button, a")].map(t).filter(Boolean);
    return {
      run: controls.filter((c) => /^(▶\s*)?run( now| recipe)?$/i.test(c)),
      all: [...main.querySelectorAll("button, a.btn")].map(t).filter(Boolean),
      instruction: /Use Run now in the rail/.exec(main.innerText)?.[0] ?? null,
      enabled: /\benabled\b/.test(main.innerText),
    };
  });
  return {
    present: seen.run.length === 0,
    saw:
      `run controls on the recipe page: ${seen.run.length ? JSON.stringify(seen.run) : "none"}; ` +
      `buttons shown: ${JSON.stringify(seen.all)}; ` +
      `page text tells the person: ${seen.instruction ? `"${seen.instruction} to start one."` : "(no instruction shown; the recipe already has runs)"}`,
  };
});
