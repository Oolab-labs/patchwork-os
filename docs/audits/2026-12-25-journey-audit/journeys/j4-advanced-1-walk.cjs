#!/usr/bin/env node
// Journey 4, daily operator, Advanced menu, 1440x900.
// "A run failed overnight: find out which, and why."
//
//   node j4-advanced-1-walk.cjs <instance> <dashboard-url> [evidence-folder]
//
// READ-ONLY. It signs in with a fresh profile whose only preset is the Advanced
// menu, and then only looks and follows links. It presses no button that starts,
// replays, mutes or changes anything, so it can be repeated without changing
// the counts it reads. The mutating controls are tried in j4-advanced-4-actions.cjs.
//
// Starting state it expects (made by `harness/seed.sh <i> failure` and
// `first-run`): several scheduled runs that succeeded and one scheduled run of
// report-check that failed.
//
// Writes screenshots, a Playwright trace and walk.json under
// $AUDIT_ROOT/evidence/j4-advanced/<instance>/walk/ (or the folder named as the
// third argument, so that a later run does not replace the first walk).
const path = require("node:path");
const J = require("./j4-advanced-lib.cjs");
const { lib } = J;

(async () => {
  const [instance, base, folder = "walk"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-advanced-1-walk.cjs <instance> <dashboard-url> [evidence-folder]");
    process.exit(2);
  }
  const dir = J.evidenceDir(instance, folder);
  const { page, context, record, close } = await lib.openProfile("desktop", {
    storage: { "patchwork.navMode": "advanced" },
    trace: path.join(dir, "walk-trace.zip"),
  });
  record.instance = instance;
  record.base = base;
  record.loadAverageAtStart = J.loadAverage();
  record.bridgeBefore = J.bridgeCounts(instance);
  record.dialogs = [];
  record.clicks = [];
  page.on("dialog", async (d) => {
    record.dialogs.push({ type: d.type(), message: d.message(), at: new Date().toISOString() });
    await d.dismiss();
  });
  const sidebar = page.locator("aside.app-sidebar");
  const attention = page.locator('section[aria-label="Needs your attention"]');
  const click = (what) => record.clicks.push({ what, url: page.url(), at: new Date().toISOString() });
  const stage = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      record.stageErrors = record.stageErrors || [];
      record.stageErrors.push({ stage: name, error: String(e).slice(0, 500) });
      await lib.snap(page, record, dir, `error-${name}`, `stage ${name} failed`).catch(() => {});
    }
  };

  // Log every change of the landing page's failure-related text, from the very
  // first paint, so the length of any false first state is measured, not guessed.
  await context.addInitScript(() => {
    const log = [];
    window.__j4paintLog = log;
    const read = () => {
      const flat = (el) => (el ? el.innerText.replace(/\s+/g, " ").trim() : null);
      const s = JSON.stringify({
        statusline: flat(document.querySelector(".td-statusline")),
        strip: flat(document.querySelector(".td-today, .td-today-done")),
        attention: flat(document.querySelector('section[aria-label="Needs your attention"] .td-pane-body'))?.slice(0, 90) ?? null,
        offlineBanner: Boolean(document.body?.innerText.includes("Bridge offline")),
      });
      if (!log.length || log[log.length - 1].s !== s) log.push({ ms: Math.round(performance.now()), wall: Date.now(), s });
    };
    setInterval(read, 50);
  });

  // ── 1. Sign in and land ────────────────────────────────────────────────
  await stage("sign-in", async () => {
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await lib.snap(page, record, dir, "00-login", "opened the dashboard address; the login page");
    await page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
    record.signInClickedAt = Date.now();
    click("Sign in");
    await Promise.all([
      page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 }),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    record.landedUrl = page.url();
    await lib.snap(page, record, dir, "01-first-paint", "signed in; the first paint of the landing page, before it settles");
    // Wait for the landing page to show real data: the attention pane has an item
    // or says nothing needs you.
    const t0 = Date.now();
    await attention
      .locator(".td-attention-item, .td-empty-line")
      .first()
      .waitFor({ timeout: 20000 })
      .catch(() => {});
    record.msFromLandingToAttentionContent = Date.now() - t0;
    record.msFromSignInClickToAttentionContent = Date.now() - record.signInClickedAt;
    await lib.settle(page);
    await lib.snap(page, record, dir, "02-landed", "landing page, settled");
    await page.screenshot({ path: path.join(dir, "02-landed-full.png"), fullPage: true });
    record.landing = await page.evaluate(J.readOverviewInPage);
    record.landingFullText = await page.evaluate(() => document.body.innerText);
    record.paintLog = await page.evaluate(() => window.__j4paintLog.map((e) => ({ ms: e.ms, wall: e.wall, ...JSON.parse(e.s) })));
    record.attentionControls = await attention.evaluate((el) =>
      Array.from(el.querySelectorAll("a,button,summary")).map((n) => ({
        tag: n.tagName.toLowerCase(),
        text: n.innerText,
        href: n.getAttribute("href"),
        ariaLabel: n.getAttribute("aria-label"),
        title: n.getAttribute("title"),
        widthPx: Math.round(n.getBoundingClientRect().width),
        heightPx: Math.round(n.getBoundingClientRect().height),
      })),
    );
    record.statuslineControls = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".td-statusline a, .td-statusline button")).map((n) => n.innerText),
    );
    record.fleetControls = await page.evaluate(() =>
      Array.from(document.querySelectorAll('section[aria-label="Your automations"] a, section[aria-label="Your automations"] button')).map((n) => ({
        text: n.innerText,
        href: n.getAttribute("href"),
      })),
    );
  });

  // ── 2. Stay on the landing page for 45 s: does anything change or appear? ──
  await stage("landing-45s", async () => {
    await page.waitForTimeout(45000);
    record.landingAfter45s = await page.evaluate(J.readOverviewInPage);
    await lib.snap(page, record, dir, "02b-landed-after-45s", "same page 45 seconds later, nothing clicked");
  });

  // ── 3. Which recipe, which run: what the attention item itself lets you open ──
  await stage("click-recipe-name", async () => {
    const before = page.url();
    click('the words "Report Check" in the attention item');
    await attention.locator(".td-attention-item strong").first().click();
    await page.waitForTimeout(1500);
    record.clickOnRecipeNameInAttentionItem = { before, after: page.url(), navigated: before !== page.url() };
    const before2 = page.url();
    click('the "halted" pill in the attention item');
    await attention.locator(".td-attention-item .td-pill").first().click();
    await page.waitForTimeout(1000);
    record.clickOnHaltedPill = { before: before2, after: page.url(), navigated: before2 !== page.url() };
  });

  // ── 4. Path A: the arrow in the attention pane's header ──────────────────
  await stage("path-a-arrow", async () => {
    await J.timedStep(
      record,
      "A1 landing → click the arrow in the attention header → runs list shows the failed row",
      async () => {
        click('"→" link in the attention pane header (accessible name "Open Needs your attention")');
        await page.getByRole("link", { name: "Open Needs your attention" }).click();
      },
      () => page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 }),
    );
    await lib.settle(page, 800);
    record.runsViaArrow = await page.evaluate(J.readRunsListInPage);
    await lib.snap(page, record, dir, "03-runs-via-arrow", "clicked the arrow in the attention pane header");
    await J.timedStep(
      record,
      "A2 runs list → click the failed row → error text shown under it",
      async () => {
        click('the failed row in the runs list (on its "error" pill)');
        await page.getByRole("button", { name: /Run of report-check.*error/ }).first().getByText("error", { exact: true }).first().click();
      },
      () => page.getByRole("link", { name: /Open full run/ }).first().waitFor({ timeout: 10000 }),
    );
    record.runsRowExpanded = await J.dumpMain(page);
    await lib.snap(page, record, dir, "04-row-expanded", "clicked the failed row; it expands in place");
    await J.timedStep(
      record,
      "A3 expanded row → click “Open full run →” → run page shows the failed step",
      async () => {
        click('"Open full run →"');
        await page.getByRole("link", { name: /Open full run/ }).first().click();
      },
      () => page.locator(".rd-step-row").first().waitFor({ timeout: 15000 }),
    );
    await lib.settle(page, 800);
    record.runPage = await J.dumpMain(page);
    record.runPageStepRows = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".rd-step-row")).map((el) => ({
        domId: el.id,
        text: el.innerText,
        haltReason: el.querySelector('[title="halt reason"]')?.innerText ?? null,
        suggestedFix: el.querySelector('[title="suggested fix"]')?.innerText ?? null,
      })),
    );
    record.runPageErrorCard = await page.evaluate(() => document.querySelector(".rd-error-card")?.innerText ?? null);
    await lib.snap(page, record, dir, "05-run-page", "the run page reached from the runs list");
    await page.screenshot({ path: path.join(dir, "05-run-page-full.png"), fullPage: true });
  });

  await stage("run-page-details", async () => {
    click("the failed step row on the run page");
    await page.getByText(/in step ".+" threw/).first().click();
    await page.waitForTimeout(800);
    record.runPageStepExpandedText = await page.evaluate(() => document.querySelector(".rd-step-row")?.parentElement?.innerText ?? null);
    await lib.snap(page, record, dir, "05b-step-clicked", "clicked the failed step row");
    click('"Execution Plan" tab on the run page');
    await page.getByRole("button", { name: "Execution Plan" }).click();
    await lib.settle(page, 1200);
    record.runPageExecutionPlan = await J.dumpMain(page);
    await lib.snap(page, record, dir, "05c-execution-plan", "clicked the Execution Plan tab");
    await page.screenshot({ path: path.join(dir, "05c-execution-plan-full.png"), fullPage: true });
    record.runPageMentionsYamlId = {
      read_export: record.runPageExecutionPlan.text.includes("read_export") || record.runPage.text.includes("read_export"),
      export: record.runPage.text.includes("export"),
    };
  });

  // ── 5. Path B: the "Doctor" button on the attention item ─────────────────
  await stage("path-b-doctor", async () => {
    click('"Overview" in the sidebar');
    await sidebar.getByRole("link", { name: "Overview" }).click();
    await attention.locator(".td-attention-item").first().waitFor({ timeout: 15000 });
    await J.timedStep(
      record,
      "B1 landing → click “Doctor” → recipe page is shown",
      async () => {
        click('"Doctor" on the attention item');
        await attention.getByRole("link", { name: "Doctor" }).click();
      },
      () => page.getByRole("link", { name: "Halts →", exact: true }).waitFor({ timeout: 15000 }),
    );
    // "Needs you … See what happened" is shown only while the recipe's newest run is a failure.
    await page.getByRole("link", { name: "See what happened" }).waitFor({ timeout: 4000 }).catch(() => {});
    record.needsYouShownOnRecipePage = (await page.getByRole("link", { name: "See what happened" }).count()) > 0;
    // The button is called Doctor: is the doctor's result on screen where the page stops?
    const t0 = Date.now();
    await page.getByText(/needs attention|looks healthy|no problems/i).first().waitFor({ timeout: 15000 }).catch(() => {});
    record.msUntilDiagnosisTextInDom = Date.now() - t0;
    await page.waitForTimeout(1500);
    record.doctorPage = await J.dumpMain(page);
    record.doctorPanel = await page.evaluate(() => {
      const heads = Array.from(document.querySelectorAll("h1,h2,h3,h4,div,span")).filter((e) => e.childElementCount === 0 && e.innerText?.trim() === "Check for problems");
      const el = heads[0];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const card = el.closest("section, .card, .hub-card, div[id]") ?? el.parentElement;
      return {
        headingTopPx: Math.round(r.top),
        viewportHeight: window.innerHeight,
        inViewport: r.top >= 0 && r.top < window.innerHeight,
        scrollY: Math.round(window.scrollY),
        hash: location.hash,
        anchorExists: Boolean(document.getElementById("doctor")),
        text: (card?.innerText ?? "").slice(0, 900),
      };
    });
    await lib.snap(page, record, dir, "06-doctor", "clicked Doctor on the attention item; what the screen shows without scrolling");
    await page.screenshot({ path: path.join(dir, "06-doctor-full.png"), fullPage: true });
    record.doctorPageHasRunNow = /Run now/.test(record.doctorPage.text);
    if (record.needsYouShownOnRecipePage) {
      await J.timedStep(
        record,
        "B2 recipe page → click “See what happened” → run page shows the failed step",
        async () => {
          click('"See what happened"');
          await page.getByRole("link", { name: "See what happened" }).click();
        },
        () => page.locator(".rd-step-row").first().waitFor({ timeout: 15000 }),
      );
      record.runPageViaDoctorUrl = page.url();
      await lib.snap(page, record, dir, "07-run-page-via-doctor", "clicked See what happened");
      await page.goBack();
      await page.getByRole("link", { name: "Halts →", exact: true }).waitFor({ timeout: 15000 });
    } else {
      record.runPageViaDoctorUrl = null;
    }
  });

  await stage("recipe-rail-links", async () => {
    const rail = page.getByRole("link", { name: "Halts →", exact: true });
    record.railHaltsHref = await rail.getAttribute("href");
    click('"Halts →" in the recipe page\'s left rail');
    const navs = record.navigations.length;
    await rail.click();
    await lib.settle(page, 1500);
    record.railHaltsResult = {
      url: page.url(),
      navigationStatuses: record.navigations.slice(navs),
      title: await page.title(),
      text: (await page.evaluate(() => document.body.innerText)).slice(0, 600),
    };
    await lib.snap(page, record, dir, "08-rail-halts", 'clicked "Halts →" in the recipe rail');
    await page.goBack();
    await lib.settle(page, 800);
    const rail2 = page.getByRole("link", { name: "Runs for this recipe →", exact: true });
    record.railRunsHref = await rail2.getAttribute("href").catch(() => null);
    if (record.railRunsHref) {
      click('"Runs for this recipe →" in the recipe page\'s left rail');
      const navs2 = record.navigations.length;
      await rail2.click();
      await lib.settle(page, 1500);
      record.railRunsResult = {
        url: page.url(),
        navigationStatuses: record.navigations.slice(navs2),
        text: (await page.evaluate(() => document.body.innerText)).slice(0, 600),
      };
      await lib.snap(page, record, dir, "08b-rail-runs", 'clicked "Runs for this recipe →" in the recipe rail');
      await page.goBack();
      await lib.settle(page, 800);
    }
  });

  // ── 6. Path C: the badge on "Live" in the sidebar ────────────────────────
  await stage("path-c-live", async () => {
    if (!(await sidebar.count())) await page.goto(base, { waitUntil: "domcontentloaded" });
    click('"Overview" in the sidebar');
    await sidebar.getByRole("link", { name: "Overview" }).click();
    await attention.locator(".td-attention-item").first().waitFor({ timeout: 15000 });
    await lib.settle(page, 500);
    record.navBadgesBeforeLive = (await page.evaluate(J.readOverviewInPage)).navBadges;
    await J.timedStep(
      record,
      "C1 landing → click “Live” (the sidebar item with the badge) → “Recent halts” shows the reason",
      async () => {
        click('"Live" in the sidebar');
        await sidebar.getByRole("link", { name: /^Live/ }).click();
      },
      () => page.getByText(/Recent halts/).first().waitFor({ timeout: 15000 }),
    );
    await lib.settle(page, 1500);
    record.livePage = await J.dumpMain(page);
    record.livePageHeader = await page.evaluate(() => ({
      h1: document.querySelector("h1")?.innerText ?? null,
      sub: document.querySelector(".editorial-sub")?.innerText ?? null,
      recentHalts: document.querySelector('section[aria-labelledby="recent-halts-heading"]')?.innerText ?? null,
      recentHaltsLinks: Array.from(document.querySelectorAll('section[aria-labelledby="recent-halts-heading"] a')).map((a) => ({ text: a.innerText, href: a.getAttribute("href") })),
      infoCard: Array.from(document.querySelectorAll("aside, section, div")).find((e) => e.innerText?.startsWith("✦\nWhat's the Activity stream?") || e.innerText?.startsWith("What's the Activity stream?"))?.innerText ?? null,
    }));
    record.navBadgesOnLive = await page.evaluate(() =>
      Array.from(document.querySelectorAll("a.app-nav-link")).filter((a) => a.querySelector(".nav-badge")).map((a) => a.innerText.replace(/\n/g, " ")),
    );
    await lib.snap(page, record, dir, "09-live", "clicked Live in the sidebar");
    await page.screenshot({ path: path.join(dir, "09-live-full.png"), fullPage: true });
    await J.timedStep(
      record,
      "C2 Live → click the run number in “Recent halts” → run page shows the failed step",
      async () => {
        click("the run number (#N) in Recent halts");
        await page.locator('section[aria-labelledby="recent-halts-heading"]').getByRole("link", { name: /^#\d+$/ }).first().click();
      },
      () => page.locator(".rd-step-row").first().waitFor({ timeout: 15000 }),
    );
    record.runPageViaLiveUrl = page.url();
    await lib.snap(page, record, dir, "10-run-page-via-live", "clicked the run number in Recent halts");
  });

  // ── 7. Back on the landing page after having looked ──────────────────────
  await stage("overview-after-live", async () => {
    click('"Overview" in the sidebar');
    await sidebar.getByRole("link", { name: "Overview" }).click();
    await attention.locator(".td-attention-item").first().waitFor({ timeout: 15000 });
    await lib.settle(page, 1000);
    record.landingAfterLive = await page.evaluate(J.readOverviewInPage);
    await lib.snap(page, record, dir, "11-overview-after-live", "back on Overview after visiting Live");
  });

  // ── 8. The runs list on its own, and its time windows ────────────────────
  await stage("runs-list", async () => {
    click('"Runs" in the sidebar');
    await sidebar.getByRole("link", { name: /^Runs/ }).click();
    await page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 });
    await lib.settle(page, 800);
    record.runsAll = await page.evaluate(J.readRunsListInPage);
    await lib.snap(page, record, dir, "12-runs-all", "clicked Runs in the sidebar");
    click('"✗ Errored" card');
    await page.getByRole("button", { name: /Filter: errored runs/ }).click();
    await lib.settle(page, 800);
    record.runsErroredAnyTime = await page.evaluate(J.readRunsListInPage);
    await lib.snap(page, record, dir, "13-runs-errored", "clicked the Errored card");
    for (const label of ["Last 24h", "Since 6pm yesterday", "Last hour", "Last 7 days"]) {
      click(`Time window → ${label}`);
      await page.getByLabel("Time window").selectOption({ label });
      await lib.settle(page, 1200);
      record[`runsErrored_${label.replace(/\W+/g, "_")}`] = await page.evaluate(J.readRunsListInPage);
    }
    await lib.snap(page, record, dir, "14-runs-errored-last-7-days", "Errored card with the Last 7 days window");
  });

  record.bridgeAfter = J.bridgeCounts(instance);
  record.unchangedByWalk =
    JSON.stringify(record.bridgeBefore.byRecipeTriggerStatus) === JSON.stringify(record.bridgeAfter.byRecipeTriggerStatus);
  record.loadAverageAtEnd = J.loadAverage();
  lib.writeResult(path.join(dir, "walk.json"), record);
  await close();
  console.log(
    JSON.stringify(
      {
        instance,
        landed: record.landedUrl,
        statusline: record.landing?.statusline,
        morningStrip: record.landing?.morningStrip,
        attentionHeader: record.landing?.attentionHeader,
        attentionItems: record.landing?.attentionItems,
        navBadges: record.landing?.navBadges,
        timedSteps: record.timedSteps,
        stageErrors: record.stageErrors ?? [],
        unchangedByWalk: record.unchangedByWalk,
        evidence: dir,
      },
      null,
      1,
    ),
  );
})();
