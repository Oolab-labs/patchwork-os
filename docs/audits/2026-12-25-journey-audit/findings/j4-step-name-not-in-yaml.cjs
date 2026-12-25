#!/usr/bin/env node
// The run page names the failed step after the recipe's `into:` key, and its
// own "open in recipe YAML" link then reports that the step is not in the file.
//
//   node j4-step-name-not-in-yaml.cjs <instance> <dashboard-url>
//
// Starting state: a failed run of report-check (made with
// `harness/seed.sh <instance> failure` when there is none). The recipe's first
// step is written `id: read_export` … `into: export` (harness/seeds/report-check.yaml).
//
// Exit 1 while following the failed step's "open in recipe YAML" link ends on
// "Step `…` not found in current YAML."; 0 once the editor finds the step.
const fs = require("node:fs");
const path = require("node:path");
const J = require("../journeys/j4-advanced-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-step-name-not-in-yaml.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  J.ensureFailedRun(instance);
  const yaml = fs.readFileSync(path.join(J.HARNESS, "seeds", "report-check.yaml"), "utf8");
  const yamlId = /-\s+id:\s*(\S+)/.exec(yaml)?.[1];
  const yamlInto = /into:\s*(\S+)/.exec(yaml)?.[1];
  const p = await J.openLanding(instance, base);
  await J.openFailedRunPage(p.page, "report-check");
  await p.page.getByText(/in step ".+" threw/).first().click();
  await p.page.waitForTimeout(800);
  const shown = await p.page.evaluate(() => ({
    stepIdLabel: Array.from(document.querySelectorAll("span")).find((s) => /^step id:/.test(s.innerText))?.innerText ?? null,
    reason: document.querySelector('.rd-step-row [title="halt reason"]')?.innerText ?? null,
  }));
  const link = p.page.getByText(/open in recipe YAML/).first();
  if (!(await link.count())) {
    await p.close();
    console.log(`the failed step shows no "open in recipe YAML" link (step label: ${shown.stepIdLabel})`);
    process.exit(2);
  }
  await link.click();
  await J.lib.settle(p.page, 2500);
  const banner = await p.page.evaluate(
    () =>
      Array.from(document.querySelectorAll("div,p,span"))
        .filter((e) => /(not found in current YAML|highlighted at line)/.test(e.innerText || ""))
        .sort((a, b) => a.innerText.length - b.innerText.length)[0]
        ?.innerText.replace(/\s+/g, " ")
        .trim() ?? null,
  );
  const dir = J.evidenceDir(instance, "checks");
  await J.lib.snap(p.page, p.record, dir, "step-name-not-in-yaml", 'followed "open in recipe YAML" from the failed step');
  await p.close();
  console.log(`recipe file: id: ${yamlId}, into: ${yamlInto} · run page: "${shown.stepIdLabel}" · reason names step "${/in step "([^"]+)"/.exec(shown.reason || "")?.[1]}"`);
  console.log(`editor after "→ open in recipe YAML": "${banner}"`);
  const present = /not found in current YAML/.test(banner || "");
  console.log(present ? "PRESENT: the dashboard's name for the failed step is not a step id in the recipe file" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
