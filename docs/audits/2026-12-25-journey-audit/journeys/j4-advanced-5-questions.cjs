#!/usr/bin/env node
// Journey 4: three questions a daily operator asks, timed on the dashboard
// alone and then answered by the command line.
//
//   node j4-advanced-5-questions.cjs <instance> <dashboard-url> [label]
//
//   Q1  why did this run halt?          CLI: patchwork halts
//   Q2  is the running bridge healthy?  CLI: patchwork doctor
//   Q3  what changed since yesterday?   CLI: patchwork sweep --no-write
//
// READ-ONLY (sweep is run with --no-write). For each question the script
// counts the clicks from the landing page and measures the machine wait from
// each click to the moment the answer text is on screen. The audit machine is
// shared, so the load average is recorded beside every timing.
//
// Writes questions-<label>.json and screenshots under
// $AUDIT_ROOT/evidence/j4-advanced/<instance>/questions/.
const path = require("node:path");
const J = require("./j4-advanced-lib.cjs");
const { lib } = J;

(async () => {
  const [instance, base, label = "now"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j4-advanced-5-questions.cjs <instance> <dashboard-url> [label]");
    process.exit(2);
  }
  const dir = J.evidenceDir(instance, "questions");
  const out = { instance, label, at: new Date().toISOString(), loadAverageAtStart: J.loadAverage(), questions: {} };
  const { page, context, record, close } = await lib.openProfile("desktop", {
    storage: { "patchwork.navMode": "advanced" },
  });
  page.on("dialog", (d) => d.dismiss());
  const attention = page.locator('section[aria-label="Needs your attention"]');
  const sidebar = page.locator("aside.app-sidebar");
  const toLanding = async () => {
    await sidebar.getByRole("link", { name: "Overview" }).click();
    await attention.locator(".td-attention-item, .td-empty-line").first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(400);
  };
  const route = async (name, steps) => {
    const r = { name, clicks: 0, typed: 0, waits: [], machineWaitMs: 0, loadAverage: J.loadAverage() };
    for (const s of steps) {
      const t0 = Date.now();
      let error = null;
      try {
        await s.act();
        await s.until();
      } catch (e) {
        error = String(e).slice(0, 300);
      }
      const ms = Date.now() - t0;
      r.waits.push({ step: s.label, ms, error });
      r.machineWaitMs += ms;
      if (s.kind === "type") r.typed += 1;
      else r.clicks += 1;
    }
    return r;
  };

  try {
    // Landing, timed from the sign-in click to the first real data.
    await context.addInitScript(() => {
      window.__j4first = {};
      const mark = () => {
        const sl = document.querySelector(".td-statusline")?.innerText ?? "";
        if (!window.__j4first.bridgeUp && /●\s*bridge\s+\d/.test(sl)) window.__j4first.bridgeUp = Date.now();
        if (!window.__j4first.attention && document.querySelector('section[aria-label="Needs your attention"] .td-attention-item')) window.__j4first.attention = Date.now();
      };
      setInterval(mark, 25);
    });
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
    const signInAt = Date.now();
    await Promise.all([
      page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 }),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    await attention.locator(".td-attention-item, .td-empty-line").first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(600);
    const firsts = await page.evaluate(() => window.__j4first);
    out.landing = {
      msFromSignInClickToBridgeUpInStatusline: firsts.bridgeUp ? firsts.bridgeUp - signInAt : null,
      msFromSignInClickToFailedRunInAttentionPane: firsts.attention ? firsts.attention - signInAt : null,
    };

    // ── Q1: why did this run halt? ────────────────────────────────────────
    const q1 = { question: "why did this run halt?", routes: [] };
    q1.routes.push(
      await route("sidebar “Live” → Recent halts panel", [
        {
          label: "click “Live”; wait for the halt reason text",
          act: () => sidebar.getByRole("link", { name: /^Live/ }).click(),
          until: () => page.locator('section[aria-labelledby="recent-halts-heading"]').getByText(/threw|failed|halt/i).first().waitFor({ timeout: 15000 }),
        },
      ]),
    );
    q1.answerOnLive = await page.evaluate(() => document.querySelector('section[aria-labelledby="recent-halts-heading"]')?.innerText ?? null);
    await lib.snap(page, record, dir, `${label}-q1-live`, "Q1 by the Live route");
    await toLanding();
    q1.routes.push(
      await route("attention “→” → failed row → “Open full run →”", [
        {
          label: "click the arrow in the attention header; wait for the failed row",
          act: () => page.getByRole("link", { name: "Open Needs your attention" }).click(),
          until: () => page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 }),
        },
        {
          label: "click the failed row; wait for its error text",
          act: () => page.getByRole("button", { name: /Run of report-check.*error/ }).first().getByText("error", { exact: true }).first().click(),
          until: () => page.getByRole("link", { name: /Open full run/ }).first().waitFor({ timeout: 10000 }),
        },
        {
          label: "click “Open full run →”; wait for the failed step",
          act: () => page.getByRole("link", { name: /Open full run/ }).first().click(),
          until: () => page.locator(".rd-step-row").first().waitFor({ timeout: 15000 }),
        },
      ]),
    );
    q1.answerOnRunPage = await page.evaluate(() => ({
      header: document.querySelector("main")?.innerText.split("\n").slice(0, 12).join(" | ") ?? null,
      step: document.querySelector(".rd-step-row")?.innerText ?? null,
      error: document.querySelector(".rd-error-card")?.innerText ?? null,
    }));
    await lib.snap(page, record, dir, `${label}-q1-run-page`, "Q1 by the attention-arrow route");
    await toLanding();
    // "See what happened" is on the recipe page only while the recipe's newest run is a failure.
    await attention.getByRole("link", { name: "Doctor" }).click();
    await page.getByRole("link", { name: "Halts →", exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole("link", { name: "See what happened" }).waitFor({ timeout: 4000 }).catch(() => {});
    q1.seeWhatHappenedOffered = (await page.getByRole("link", { name: "See what happened" }).count()) > 0;
    await toLanding();
    if (q1.seeWhatHappenedOffered) {
      q1.routes.push(
        await route("attention “Doctor” → “See what happened”", [
          {
            label: "click “Doctor”; wait for “See what happened”",
            act: () => attention.getByRole("link", { name: "Doctor" }).click(),
            until: () => page.getByRole("link", { name: "See what happened" }).waitFor({ timeout: 15000 }),
          },
          {
            label: "click “See what happened”; wait for the failed step",
            act: () => page.getByRole("link", { name: "See what happened" }).click(),
            until: () => page.locator(".rd-step-row").first().waitFor({ timeout: 15000 }),
          },
        ]),
      );
    }
    await toLanding();
    const input = page.getByLabel("Copilot chat input");
    const before = await page.locator(".td-copilot-msg-bot").count();
    q1.routes.push(
      await route("on-page assistant: type the question", [
        {
          kind: "type",
          label: "type “why did report-check halt” and press Enter; wait for the reply",
          act: async () => {
            await input.fill("why did report-check halt");
            await input.press("Enter");
          },
          until: () => page.waitForFunction((n) => document.querySelectorAll(".td-copilot-msg-bot").length > n, before, { timeout: 30000 }),
        },
      ]),
    );
    q1.answerFromAssistant = await page.locator(".td-copilot-msg-bot").last().innerText().catch(() => null);
    q1.cli = [J.cli(instance, ["halts"]), J.cli(instance, ["halts", "--window", "24h"]), J.cli(instance, ["recipe", "doctor", "report-check"])];
    out.questions.q1 = q1;

    // ── Q2: is the running bridge healthy? ────────────────────────────────
    await toLanding();
    const q2 = { question: "is the running bridge healthy?", clicksFromLanding: 0 };
    q2.onLanding = await page.evaluate(() => ({
      statusline: Array.from(document.querySelectorAll(".td-statusline .td-seg")).map((s) => s.innerText.replace(/\s+/g, " ").trim()),
      headerPill: Array.from(document.querySelectorAll(".app-header *")).filter((e) => e.childElementCount === 0 && /Connected|Disconnected|this Mac|Bridge reachable/.test(e.innerText || "")).map((e) => e.innerText),
      sidebarBridgeBlock: document.querySelector(".app-sidebar-bridge")?.innerText.replace(/\n/g, " | ") ?? null,
      systemStatusPane: document.querySelector('section[aria-label="System status"]')?.innerText.replace(/\n/g, " | ") ?? null,
      pageMentionsGoverned: /govern/i.test(document.body.innerText),
      pageMentionsVersion: /\b1\.2\.\d+\b/.test(document.body.innerText),
    }));
    await lib.snap(page, record, dir, `${label}-q2-landing`, "Q2: what the landing page says about the bridge");
    const settings = await route("sidebar “Settings”", [
      {
        label: "click “Settings”; wait for the Bridge section",
        act: () => sidebar.getByRole("link", { name: "Settings" }).click(),
        until: () => page.getByText(/Uptime:/).first().waitFor({ timeout: 15000 }),
      },
    ]);
    const settingsText = await page.evaluate(() => (document.querySelector("main") ?? document.body).innerText);
    q2.onSettings = {
      route: settings,
      bridgeLines: settingsText.split("\n").filter((l) => /^(Mode|Sessions|Uptime):|extension offline|extension online/.test(l)),
      mentionsGoverned: /govern/i.test(settingsText),
      mentionsDoctor: /doctor/i.test(settingsText),
      mentionsInstalledBuild: /installed build|build time/i.test(settingsText),
      mentionsVersion: /\b1\.2\.\d+\b/.test(settingsText),
      approvalPolicyOptions: settingsText.split("\n").filter((l) => /^(off|high|all) — /.test(l)),
    };
    await lib.snap(page, record, dir, `${label}-q2-settings`, "Q2: Settings");
    q2.cli = [J.cli(instance, ["doctor"]), J.cli(instance, ["status"])];
    out.questions.q2 = q2;

    // ── Q3: what changed since yesterday? ─────────────────────────────────
    await toLanding();
    const q3 = { question: "what changed since yesterday?" };
    q3.onLanding = await page.evaluate(() => ({
      morningStrip: document.querySelector(".td-today, .td-today-done")?.innerText ?? null,
      inboxPane: document.querySelector('section[aria-label="Inbox"]')?.innerText.replace(/\n/g, " | ") ?? null,
    }));
    q3.route = await route("sidebar “Runs” → Time window “Since 6pm yesterday”", [
      {
        label: "click “Runs”; wait for the list",
        act: () => sidebar.getByRole("link", { name: /^Runs/ }).click(),
        until: () => page.locator("tr.runs-tr").first().waitFor({ timeout: 15000 }),
      },
      {
        label: "choose “Since 6pm yesterday”; wait for the subtitle to say so",
        act: () => page.getByLabel("Time window").selectOption({ label: "Since 6pm yesterday" }),
        until: () => page.getByText(/since 6pm yesterday/).first().waitFor({ timeout: 15000 }),
      },
    ]);
    await page.waitForTimeout(1200);
    q3.onRuns = await page.evaluate(J.readRunsListInPage);
    q3.windowOptionsOffered = await page.getByLabel("Time window").evaluate((el) => Array.from(el.options).map((o) => o.text));
    await lib.snap(page, record, dir, `${label}-q3-runs-overnight`, "Q3: Runs since 6pm yesterday");
    q3.cli = [J.cli(instance, ["sweep", "--no-write"]), J.cli(instance, ["halts"])];
    out.questions.q3 = q3;
  } catch (e) {
    out.error = String(e).slice(0, 600);
    await lib.snap(page, record, dir, `${label}-error`, "questions script failed here").catch(() => {});
  }
  out.httpFailures = record.failed;
  out.loadAverageAtEnd = J.loadAverage();
  await close();
  lib.writeResult(path.join(dir, `questions-${label}.json`), out);

  const line = (r) => `${r.clicks} click(s)${r.typed ? ` + ${r.typed} typed` : ""}, ${(r.machineWaitMs / 1000).toFixed(2)} s machine wait  — ${r.name}`;
  console.log(`load average ${out.loadAverageAtStart} → ${out.loadAverageAtEnd}`);
  console.log("landing:", JSON.stringify(out.landing));
  for (const r of out.questions.q1?.routes ?? []) console.log("Q1", line(r));
  console.log("Q1 assistant reply:", out.questions.q1?.answerFromAssistant);
  for (const c of out.questions.q1?.cli ?? []) console.log(`Q1 CLI ${c.command} → exit ${c.exit}, ${(c.ms / 1000).toFixed(2)} s`);
  console.log("Q2 0 clicks:", JSON.stringify(out.questions.q2?.onLanding?.statusline));
  if (out.questions.q2) console.log("Q2", line(out.questions.q2.onSettings.route), JSON.stringify(out.questions.q2.onSettings.bridgeLines));
  for (const c of out.questions.q2?.cli ?? []) console.log(`Q2 CLI ${c.command} → exit ${c.exit}, ${(c.ms / 1000).toFixed(2)} s`);
  if (out.questions.q3) console.log("Q3", line(out.questions.q3.route), "|", out.questions.q3.onRuns.subtitle, "|", out.questions.q3.onRuns.cards.map((c) => c.text).join(" ; "));
  for (const c of out.questions.q3?.cli ?? []) console.log(`Q3 CLI ${c.command} → exit ${c.exit}, ${(c.ms / 1000).toFixed(2)} s`);
  if (out.error) console.log("ERROR", out.error);
  console.log(`evidence: ${path.join(dir, `questions-${label}.json`)}`);
})();
