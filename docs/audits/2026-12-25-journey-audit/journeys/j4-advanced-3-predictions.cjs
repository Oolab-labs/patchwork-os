#!/usr/bin/env node
// Journey 4: four predictions the failures scout read in source, checked on screen.
//
//   node j4-advanced-3-predictions.cjs <instance> <dashboard-url> [evidence-folder]
//
//   P1  one failed run makes the attention pane's header read "2 items"
//   P2  the attention item has no reason line
//   P3  asking the on-page assistant "why did report-check halt" answers that
//       it sees no recent halt
//   P4  the failed step is named after the recipe's `into:` key, not its `id:`
//
// READ-ONLY apart from typing questions into the on-page assistant, which
// answers and proposes but starts nothing here. The script confirms with the
// bridge afterwards that the run log did not change.
//
// Writes predictions.json and screenshots under
// $AUDIT_ROOT/evidence/j4-advanced/<instance>/predictions/.
const fs = require("node:fs");
const path = require("node:path");
const J = require("./j4-advanced-lib.cjs");
const { lib } = J;

(async () => {
  const [instance, base, folder = "predictions"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-advanced-3-predictions.cjs <instance> <dashboard-url> [evidence-folder]");
    process.exit(2);
  }
  const dir = J.evidenceDir(instance, folder);
  const out = { instance, at: new Date().toISOString(), loadAverage: J.loadAverage() };
  out.bridgeBefore = J.bridgeCounts(instance);
  const seedYaml = fs.readFileSync(path.join(J.HARNESS, "seeds", "report-check.yaml"), "utf8");
  out.recipeYamlFirstStep = {
    id: /-\s+id:\s*(\S+)/.exec(seedYaml)?.[1] ?? null,
    into: /into:\s*(\S+)/.exec(seedYaml)?.[1] ?? null,
  };

  const { page, record, close } = await lib.openProfile("desktop", {
    storage: { "patchwork.navMode": "advanced" },
    trace: path.join(dir, "predictions-trace.zip"),
  });
  page.on("dialog", (d) => d.dismiss());
  const attention = page.locator('section[aria-label="Needs your attention"]');
  const sidebar = page.locator("aside.app-sidebar");
  try {
    await lib.signIn(page, base, instance);
    await attention.locator(".td-attention-item, .td-empty-line").first().waitFor({ timeout: 20000 }).catch(() => {});
    await lib.settle(page, 1500);

    // ── P1 and P2: the attention pane, read now and again after 45 s ───────
    const first = await page.evaluate(J.readOverviewInPage);
    await page.waitForTimeout(45000);
    const later = await page.evaluate(J.readOverviewInPage);
    await lib.snap(page, record, dir, "p1-p2-attention", "landing page after 45 seconds");
    await attention.screenshot({ path: path.join(dir, "p1-p2-attention-pane.png") });
    out.p1 = {
      failedRunsInBridge24h: out.bridgeBefore.errorRuns24h,
      haltsInBridge24h: out.bridgeBefore.haltSummary24h.total,
      attentionHeader: later.attentionHeader,
      headerItems: Number(/·\s*(\d+)\s*items?/.exec(later.attentionHeader || "")?.[1] ?? NaN),
      itemsListed: later.attentionItems.length,
      confirmed: null,
    };
    // The prediction is about ONE failed run. With more, it is not applicable (null);
    // the general form (each failed run counted twice) is reported beside it.
    out.p1.confirmed = out.p1.failedRunsInBridge24h === 1 ? out.p1.headerItems === 2 : null;
    out.p1.headerEqualsHaltsPlusFailedRuns = out.p1.headerItems === out.p1.haltsInBridge24h + out.p1.failedRunsInBridge24h;
    out.p2 = {
      itemTextAtLanding: first.attentionItems,
      itemTextAfter45s: later.attentionItems,
      reasonLinesAfter45s: later.attentionReasonLines,
      showTechnicalDetailsPresent: await attention.getByText("Show technical details").count(),
      waitedSeconds: 45,
      stepHaltReasonInBridge: out.bridgeBefore.errorRows[0]?.steps?.[0] ?? null,
      runRowHasTopLevelHaltReason: out.bridgeBefore.errorRows[0]?.hasRunLevelHaltReason ?? null,
      confirmed: later.attentionItems.length > 0 && later.attentionReasonLines.length === 0,
    };

    // ── P3: the on-page assistant ─────────────────────────────────────────
    const input = page.getByLabel("Copilot chat input");
    out.p3 = { placeholder: await input.getAttribute("placeholder"), questions: [] };
    const ask = async (question) => {
      const before = await page.locator(".td-copilot-msg-bot").count();
      await input.click();
      await input.fill(question);
      const t0 = Date.now();
      await input.press("Enter");
      let reply = null;
      try {
        await page.waitForFunction((n) => document.querySelectorAll(".td-copilot-msg-bot").length > n, before, { timeout: 30000 });
        reply = await page.locator(".td-copilot-msg-bot").last().innerText();
      } catch {
        reply = null;
      }
      const waitMs = Date.now() - t0;
      await page.waitForTimeout(600);
      const panelText = await page.evaluate(() => document.querySelector(".td-copilot")?.innerText ?? null);
      const buttons = await page.evaluate(() => Array.from(document.querySelectorAll(".td-copilot button")).map((b) => b.innerText || b.getAttribute("aria-label")));
      out.p3.questions.push({ question, reply, waitMs, panelText, buttonsInPanel: buttons });
      return reply;
    };
    await ask("why did report-check halt");
    await page.locator(".td-copilot").scrollIntoViewIfNeeded();
    await lib.snap(page, record, dir, "p3-assistant-1", 'asked the assistant "why did report-check halt"');
    await ask("why did Report Check halt");
    await ask("why did it halt");
    await ask("what failed overnight");
    await page.locator(".td-copilot").scrollIntoViewIfNeeded();
    await lib.snap(page, record, dir, "p3-assistant-2", "after four questions");
    await page.locator(".td-copilot").screenshot({ path: path.join(dir, "p3-assistant-panel.png") });
    const r1 = out.p3.questions[0].reply || "";
    out.p3.confirmed = /don't see a recent halt|No recent halts/i.test(r1);
    out.p3.replyNamesTheCause = /could not read|latest\.csv|file\.read/i.test(r1);

    // ── P4: the name of the failed step ───────────────────────────────────
    await sidebar.getByRole("link", { name: /^Runs/ }).click();
    await page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: /Run of report-check.*error/ }).first().getByText("error", { exact: true }).first().click();
    await page.getByRole("link", { name: /Open full run/ }).first().click();
    await page.locator(".rd-step-row").first().waitFor({ timeout: 15000 });
    await page.getByText(/in step ".+" threw/).first().click();
    await page.waitForTimeout(800);
    await lib.snap(page, record, dir, "p4-step-row", "run page, failed step clicked");
    const stepsTab = await page.evaluate(() => {
      const row = document.querySelector(".rd-step-row");
      return {
        rowText: row?.innerText ?? null,
        domId: row?.id ?? null,
        stepIdLabel: Array.from(document.querySelectorAll("span")).find((s) => /^step id:/.test(s.innerText))?.innerText ?? null,
        yamlLink: (() => {
          const a = Array.from(document.querySelectorAll("a")).find((x) => /open in recipe YAML/.test(x.innerText));
          return a ? { text: a.innerText, href: a.getAttribute("href"), ariaLabel: a.getAttribute("aria-label") } : null;
        })(),
      };
    });
    await page.getByRole("button", { name: "Execution Plan" }).click();
    await lib.settle(page, 1200);
    const planText = await page.evaluate(() => (document.querySelector("main") ?? document.body).innerText);
    await lib.snap(page, record, dir, "p4-execution-plan", "run page, Execution Plan tab");
    await page.getByRole("button", { name: /^Steps/ }).click();
    await page.getByText(/in step ".+" threw/).first().click().catch(() => {});
    await page.waitForTimeout(500);
    let editor = null;
    const yamlLink = page.getByText(/open in recipe YAML/).first();
    if (await yamlLink.count()) {
      await yamlLink.click();
      await lib.settle(page, 2500);
      await lib.snap(page, record, dir, "p4-open-in-yaml", 'clicked "open in recipe YAML" on the failed step');
      editor = await page.evaluate(() => ({
        url: location.href,
        notFoundBanner:
          Array.from(document.querySelectorAll("div,p,span"))
            .filter((e) => /not found in current YAML/.test(e.innerText || ""))
            .sort((a, b) => a.innerText.length - b.innerText.length)[0]
            ?.innerText.replace(/\s+/g, " ")
            .trim() ?? null,
        text: (document.querySelector("main") ?? document.body).innerText.slice(0, 1800),
      }));
    }
    out.p4 = {
      yaml: out.recipeYamlFirstStep,
      stepNameOnRunPage: stepsTab,
      executionPlanIds: Array.from(planText.matchAll(/id:\s*(\S+)/g)).map((m) => m[1]),
      openInRecipeYaml: editor,
      confirmed:
        Boolean(stepsTab.rowText) &&
        stepsTab.rowText.includes(`step "${out.recipeYamlFirstStep.into}"`) &&
        !stepsTab.rowText.includes(out.recipeYamlFirstStep.id),
    };
  } catch (e) {
    out.error = String(e).slice(0, 600);
    await lib.snap(page, record, dir, "error", "predictions script failed here").catch(() => {});
  }
  out.httpFailures = record.failed;
  out.consoleErrors = record.consoleErrors;
  await close();
  out.bridgeAfter = J.bridgeCounts(instance);
  out.runLogUnchanged = JSON.stringify(out.bridgeBefore.byRecipeTriggerStatus) === JSON.stringify(out.bridgeAfter.byRecipeTriggerStatus);
  lib.writeResult(path.join(dir, "predictions.json"), out);
  console.log(
    JSON.stringify(
      {
        p1: out.p1,
        p2: out.p2 && { confirmed: out.p2.confirmed, item: out.p2.itemTextAfter45s, reasonLines: out.p2.reasonLinesAfter45s },
        p3: out.p3 && { confirmed: out.p3.confirmed, questions: out.p3.questions.map((q) => ({ q: q.question, reply: q.reply, waitMs: q.waitMs })) },
        p4: out.p4,
        runLogUnchanged: out.runLogUnchanged,
        error: out.error ?? null,
      },
      null,
      1,
    ),
  );
})();
