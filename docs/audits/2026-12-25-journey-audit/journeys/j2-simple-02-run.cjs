#!/usr/bin/env node
// Journey 2: run a first recipe that needs no connectors, and see its result.
//
//   node j2-simple-02-run.cjs <instance> <dashboard-url> [--walk A|B] [--size desktop|phone] [--no-reset]
//
// Four walks, each from a fresh install (j2-simple-00-reset.cjs) and a fresh
// browser profile, in the Simple menu a new profile gets by itself:
//
//   A  "Daily Status"     the recipe `init` and the README name as the first one
//   B  "Ambient Journal"  the first Run button on the page, taking the list's own
//                         words literally ("Hit Run on any recipe"); it is
//                         triggered by a git commit
//
// each at 1440x900 and at 390x844. A walk is:
//
//   sign in -> landing page -> "Open recipes →" in the Get started list
//   -> "Run" on the card -> "Run recipe" in the dialog -> watch the screen 45 s
//   -> "Inbox" in the menu (where the list said results land)
//   -> back to Overview -> a second Run, to follow the toast's "View run".
//
// It acts only on visible text. The bridge API and the instance's files are
// read afterwards, to compare what the screen said with what happened.
// Evidence: $AUDIT_ROOT/evidence/j2-simple/<instance>/02<walk>-*.png and
// 02-run-<walk>-<size>.json.
const fs = require("node:fs");
const path = require("node:path");
const J = require("./j2-simple-lib.cjs");
const { lib } = J;

const argv = process.argv.slice(2);
const [instance, base] = argv;
if (!instance || !base) {
  console.error(
    "usage: node j2-simple-02-run.cjs <instance> <dashboard-url> [--walk A|B] [--size desktop|phone] [--no-reset]",
  );
  process.exit(2);
}
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const WALKS = {
  A: { display: "Daily Status", slug: "daily-status", trigger: "cron" },
  B: { display: "Ambient Journal", slug: "ambient-journal", trigger: "git_hook" },
};
const walks = opt("--walk") ? [opt("--walk")] : ["A", "B"];
const sizes = opt("--size") ? [opt("--size")] : ["desktop", "phone"];
const doReset = !argv.includes("--no-reset");
const outDir = J.evidenceDir(instance);
const WATCH_SECONDS = 45;

async function timeTo(page, locator, timeout = 15000) {
  const t = Date.now();
  await locator.first().waitFor({ state: "visible", timeout });
  return Date.now() - t;
}

async function walk(key, size) {
  const recipe = WALKS[key];
  const tag = `02${key}`;
  const out = {
    instance,
    base,
    walk: key,
    recipe,
    size,
    startedAt: new Date().toISOString(),
    actions: [],
    waits: {},
    dialogs: [],
    runResponses: [],
  };
  if (doReset) out.reset = J.reset(instance);
  const { page, context, record, close } = await lib.openProfile(size, {
    trace: path.join(outDir, `${tag}-${size}.trace.zip`),
    scale: size === "phone" ? 2 : 1,
  });
  out.record = record;
  page.on("dialog", async (d) => {
    out.dialogs.push({ type: d.type(), message: d.message() });
    await d.accept();
  });
  page.on("response", async (r) => {
    if (r.request().method() === "POST" && /\/api\/bridge\/recipes\/.+\/run$/.test(r.url())) {
      let body = null;
      try {
        body = await r.json();
      } catch {
        // not JSON
      }
      out.runResponses.push({ status: r.status(), body });
    }
  });
  const act = (what) => out.actions.push({ n: out.actions.length + 1, what, at: new Date().toISOString() });
  const d = (name, note, o) => J.dump(page, record, outDir, `${tag}-${name}`, note, o);

  try {
    // ── Start: the landing page of a first visit ───────────────────────────
    await lib.signIn(page, base, instance);
    await d("00-landing", "signed in; the page the dashboard lands on");
    out.landing = await page.evaluate(() => {
      const c = document.querySelector("section.first-run-checklist");
      const vh = window.innerHeight;
      return {
        url: location.pathname,
        checklistHeading: c?.querySelector("h2")?.innerText.replace(/\s+/g, " ").trim() ?? null,
        steps: c
          ? [...c.querySelectorAll("li.first-run-step")].map((li) => ({
              state: li.getAttribute("data-state"),
              text: li.innerText.replace(/\s+/g, " ").trim(),
            }))
          : [],
        checklistFillsFirstScreen: c ? c.getBoundingClientRect().bottom / vh : null,
        toggle: document.querySelector("button.nav-mode-toggle")?.innerText ?? null,
      };
    });

    // ── Action 1: the link the Get started list offers for "Run a recipe" ──
    const openRecipes = page.getByRole("link", { name: /Open recipes/ });
    if (await openRecipes.count()) {
      await openRecipes.click();
      act('clicked "Open recipes →" in the Get started list');
    } else {
      act(`used the ${await J.menu(page, size, "Automations")} (no Get started list shown)`);
    }
    out.waits.recipesPageMs = await timeTo(page, page.getByRole("heading", { name: /Recipes/ }));
    await d("01-recipes", "the page 'Open recipes →' leads to");
    out.recipesPage = await page.evaluate(() => {
      const vh = window.innerHeight;
      const cards = [...document.querySelectorAll(".recipes-gallery-card")].map((c) => {
        const btn = c.querySelector("button.recipe-run-btn");
        const r = btn.getBoundingClientRect();
        return {
          name: c.querySelector(".rgc-name")?.childNodes[0]?.textContent ?? "",
          trigger: c.querySelector(".chip")?.innerText ?? "",
          description: c.querySelector(".rgc-desc")?.innerText ?? "",
          runButtonInFirstScreen: r.top >= 0 && r.bottom <= vh,
          runButtonTop: Math.round(r.top),
        };
      });
      return {
        url: location.pathname,
        h1: document.querySelector("h1")?.innerText.replace(/\s+/g, " ").trim(),
        cards,
        screensToScrollPerCard: cards.map((c) => +(c.runButtonTop / vh).toFixed(2)),
        requiredConnectors:
          document.querySelector(".recipes-connectors-section")?.innerText.replace(/\s+/g, " ").trim() ?? null,
        hint: document.querySelector("aside[role='note']")?.innerText.replace(/\s+/g, " ").trim() ?? null,
      };
    });

    // ── Action 2: Run on the card ──────────────────────────────────────────
    const runBtn = J.card(page, recipe.display).getByRole("button", { name: "Run" });
    await runBtn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await runBtn.click();
    act(`clicked "Run" on the ${recipe.display} card`);
    await page.waitForTimeout(600);
    await d("02-dialog", "what Run opens", { settle: 200, full: false });
    out.dialogText = await page
      .getByRole("dialog")
      .first()
      .innerText()
      .catch(() => null);

    // ── Action 3: confirm ─────────────────────────────────────────────────
    const confirm = page.getByRole("button", { name: "Run recipe" });
    let t0 = Date.now();
    if (await confirm.count()) {
      await confirm.click();
      t0 = Date.now();
      act('clicked "Run recipe" in the dialog');
    }
    out.runClickedAt = new Date(t0).toISOString();
    out.changes = await J.watch(page, {
      slug: recipe.slug,
      seconds: WATCH_SECONDS,
      t0,
      dir: outDir,
      label: `${tag}-03w`,
      size,
    });
    out.signals = J.signals(out.changes);
    out.waits.runFinishedMs = out.signals.finished?.ms ?? null;
    out.recipesAfterText = await d("04-recipes-after", `${WATCH_SECONDS} s after starting the run, still on the Recipes page`);

    // ── Action 4: Inbox, where the Get started list said results land ─────
    act(`opened Inbox with the ${await J.menu(page, size, "Inbox")}`);
    out.waits.inboxPageMs = await timeTo(page, page.getByRole("heading", { name: /Inbox/ }));
    await d("05-inbox", "Inbox after the run");
    out.inbox = await page.evaluate(() => {
      const reader = document.querySelector(".inbox-reader-content");
      const r = reader?.getBoundingClientRect();
      return {
        url: location.pathname + location.search,
        items: [...document.querySelectorAll("button.inbox-item")].map((b) => b.innerText.replace(/\s+/g, " ").trim()),
        readerShown: Boolean(reader),
        readerInView: r ? r.top < window.innerHeight && r.bottom > 0 : false,
        readerText: reader?.innerText ?? null,
        byline: document.querySelector(".inbox-reader-byline")?.innerText ?? null,
        provenance: document.querySelector(".inbox-reader-content")?.parentElement?.innerText.split("\n").slice(0, 8) ?? null,
        emptyText:
          [...document.querySelectorAll(".empty, .empty-state, .inbox-empty, [class*='empty']")]
            .map((e) => e.innerText.replace(/\s+/g, " ").trim())
            .filter(Boolean)[0] ?? null,
        mainText: document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim().slice(0, 900),
      };
    });
    out.actionsToResult = out.inbox.readerShown ? out.actions.length : null;

    // ── What really happened (checked afterwards, not part of the walk) ───
    const rows = J.runs(instance);
    const files = J.producedFiles(instance);
    const agentRow = rows.find((r) => r.recipeName === `${recipe.slug}:agent`);
    const parent = rows.find((r) => r.recipeName === recipe.slug);
    const inboxFile = Object.entries(files).find(([p]) => p.includes("/inbox/"));
    out.truth = {
      runRows: rows.map((r) => ({
        seq: r.seq,
        recipeName: r.recipeName,
        status: r.status,
        trigger: r.trigger,
        durationMs: r.durationMs,
        inboxOutputs: r.inboxOutputs,
        steps: (r.stepResults ?? []).map((s) => ({
          id: s.id,
          tool: s.tool,
          status: s.status,
          error: s.error,
          output: typeof s.output === "object" ? s.output : String(s.output ?? "").slice(0, 200),
        })),
      })),
      runsThePersonStarted: 1,
      runRowsRecorded: rows.length,
      files,
      agentReply: agentRow?.outputTail ?? null,
      agentReplyFirstLine: agentRow?.outputTail?.split("\n")[0] ?? null,
      inboxFileBodyFirstLine: inboxFile ? J.noteBody(inboxFile[1]).split("\n")[0] : null,
      readerFirstLine: out.inbox.readerText?.trim().split("\n")[0] ?? null,
      parentRunStatus: parent?.status ?? null,
    };
    if (out.truth.agentReplyFirstLine) {
      out.truth.agentFirstLineReachedInboxFile = Boolean(
        inboxFile && inboxFile[1].includes(out.truth.agentReplyFirstLine),
      );
      out.truth.agentFirstLineShownInReader = Boolean(
        out.inbox.readerText && out.inbox.readerText.includes(out.truth.agentReplyFirstLine),
      );
    }

    // ── Back to the landing page: what does it say now? ───────────────────
    await J.menu(page, size, "Overview");
    await d("06-overview-after", "Overview after the run");
    out.overviewAfter = await page.evaluate(() => {
      const c = document.querySelector("section.first-run-checklist");
      const t = (s) => document.querySelector(s)?.innerText.replace(/\s+/g, " ").trim() ?? null;
      return {
        checklistHeading: c?.querySelector("h2")?.innerText.replace(/\s+/g, " ").trim() ?? null,
        steps: c
          ? [...c.querySelectorAll("li.first-run-step")].map((li) => ({
              state: li.getAttribute("data-state"),
              text: li.innerText.replace(/\s+/g, " ").trim(),
            }))
          : [],
        statusline: t(".td-statusline"),
        attention: t("section.td-pane[data-pane-index='0']"),
        fleet: t("section.td-pane[data-pane-index='2']"),
        inboxPane: t("section.td-pane[data-pane-index='6']"),
        vitals: t("section.td-pane[data-pane-index='5']"),
      };
    });

    // ── A second Run, to follow the one link the screen offers: "View run" ─
    await J.menu(page, size, "Automations");
    await timeTo(page, page.getByRole("heading", { name: /Recipes/ }));
    await page.waitForTimeout(800);
    const runBtn2 = J.card(page, recipe.display).getByRole("button", { name: "Run" });
    await runBtn2.scrollIntoViewIfNeeded();
    await runBtn2.click();
    await page.waitForTimeout(500);
    out.secondRunAskedAgain = (await page.getByRole("button", { name: "Run recipe" }).count()) > 0;
    if (out.secondRunAskedAgain) await page.getByRole("button", { name: "Run recipe" }).click();
    const viewRun = page.getByRole("button", { name: "View run" });
    await viewRun.waitFor({ timeout: 8000 });
    await lib.snap(page, record, outDir, `${tag}-07-toast`, "the toast after a second Run");
    await viewRun.click();
    await d("08-view-run", "where 'View run' leads", { settle: 2500 });
    out.viewRun = {
      landedOn: page.url().replace(base, ""),
      isARunPage: /\/runs\/\d+/.test(page.url()),
      heading: await page.evaluate(() => document.querySelector("h1")?.innerText.replace(/\s+/g, " ").trim() ?? null),
      menuItemHighlighted: await page.evaluate(
        () =>
          document.querySelector("aside.app-sidebar a.is-active, nav.mobile-bottom-nav [aria-current='page']")?.innerText.trim() ??
          null,
      ),
    };
    if (!out.viewRun.isARunPage) {
      const first = page.locator("main a[href*='/runs/']").first();
      if (await first.count()) {
        await first.click();
        await d("09-run-detail", "the newest run, opened from the list 'View run' led to", { settle: 2500 });
      }
    } else {
      await d("09-run-detail", "the run page", { settle: 500 });
    }
    out.runDetail = await page.evaluate(() => {
      const main = document.querySelector("main");
      const text = main?.innerText ?? "";
      return {
        url: location.pathname,
        isRunPage: /\/runs\/\d+/.test(location.pathname),
        deliveredToInbox: /Delivered to inbox/.test(text),
        inboxLinks: [...(main?.querySelectorAll("a[href*='/inbox']") ?? [])].map(
          (a) => `${a.innerText.trim()} -> ${a.getAttribute("href")}`,
        ),
        // The path of a file the run wrote, as text on the page (the recipe's
        // own name contains "journal", so match the path, not the word).
        outputPathShown: /\.patchwork\/(journal|inbox)\/[\w.-]+\.md/.test(text),
        connectorTags: [...(main?.querySelectorAll(".chip, .pill, span") ?? [])]
          .map((e) => e.innerText.trim())
          .filter((x) => x === "connector").length,
        text: text.replace(/\s+/g, " ").slice(0, 1500),
      };
    });
    // Can the run page be made to say where the output went? Expand, then
    // (with a mouse) hover the first step, and read what appears.
    if (out.runDetail.isRunPage) {
      await page.getByRole("button", { name: "Expand all" }).click().catch(() => {});
      await page.waitForTimeout(600);
      const row = page.locator(".rd-step-row").first();
      if (size === "desktop" && (await row.count())) {
        await row.hover();
        await page.waitForTimeout(1200);
        await lib.snap(page, record, outDir, `${tag}-10-run-detail-hover`, "run page: Expand all, then hovering the first step");
      }
      out.runDetail.afterExpandAndHover = await page.evaluate(() => {
        const text = document.body.innerText;
        return {
          outputPathShown: /\.patchwork\/(journal|inbox)\/[\w.-]+\.md/.test(text),
          captureNote: /Step capture unavailable[^\n]*/.exec(text)?.[0] ?? null,
        };
      });
    }
    out.finalRunRows = J.runs(instance).map((r) => `${r.seq}:${r.recipeName}:${r.status}`);
  } catch (e) {
    out.error = String(e).slice(0, 900);
    await lib.snap(page, record, outDir, `${tag}-zz-error`, "script error").catch(() => {});
  } finally {
    await close();
  }
  out.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(outDir, `02-run-${key}-${size}.json`), out);
  return out;
}

(async () => {
  const summary = [];
  for (const key of walks) {
    for (const size of sizes) {
      const o = await walk(key, size);
      const s = o.signals ?? {};
      summary.push({
        walk: `${key} ${o.recipe.display}`,
        size,
        error: o.error ?? null,
        landing: o.landing?.url,
        checklist: o.landing?.checklistHeading,
        actionsToResult: o.actionsToResult,
        actions: o.actions.map((a) => a.what),
        started: s.started,
        finished: s.finished,
        finishedWordGone: s.finishedWordGone,
        startedToast: s.startedToast,
        errorToast: s.errorToast,
        linkToInboxShownDuringRun: s.inboxLinkEverShown,
        inboxMenuTexts: s.inboxMenuTexts,
        inboxItems: o.inbox?.items?.length,
        readerShown: o.inbox?.readerShown,
        agentFirstLineReachedInboxFile: o.truth?.agentFirstLineReachedInboxFile,
        runRows: o.truth?.runRowsRecorded,
        files: Object.keys(o.truth?.files ?? {}),
        checklistAfter: o.overviewAfter?.checklistHeading,
        statuslineAfter: o.overviewAfter?.statusline,
        viewRun: o.viewRun?.landedOn,
        runDetail: o.runDetail && {
          url: o.runDetail.url,
          deliveredToInbox: o.runDetail.deliveredToInbox,
          outputPathShown: o.runDetail.outputPathShown,
          afterExpandAndHover: o.runDetail.afterExpandAndHover,
        },
        waits: o.waits,
      });
    }
  }
  lib.writeResult(path.join(outDir, `02-run-summary${opt("--walk") ? `-${opt("--walk")}` : ""}${opt("--size") ? `-${opt("--size")}` : ""}.json`), summary);
  console.log(JSON.stringify(summary, null, 1));
})();
