#!/usr/bin/env node
// Journey 2, step 5: a recipe's own page.
//
//   node j2-simple-03-recipe-page.cjs <instance> <dashboard-url> [--size desktop|phone] [--no-reset]
//
// From a fresh install, at each audit size, it opens "Daily Status" by clicking
// its name on the Automations page and records, on screen:
//
//   (a) whether anything on the page can start a run, and what the page tells
//       the person to use;
//   (b) whether "Recipe not found" is shown while the page loads: on the click
//       from the list, on a reload, and (induced, labelled as such) when the
//       bridge answers slowly or not at all;
//   (c) every link on the page whose address lacks the /dashboard prefix, and
//       where a click on each one lands;
//   (d) what the page says the recipe needs, before and after the recipe has
//       run successfully with nothing connected.
//
// It starts one run of Daily Status from the list (for d). Evidence:
// $AUDIT_ROOT/evidence/j2-simple/<instance>/03-*.png and 03-recipe-page-<size>.json.
const fs = require("node:fs");
const path = require("node:path");
const J = require("./j2-simple-lib.cjs");
const { lib } = J;

const argv = process.argv.slice(2);
const [instance, base] = argv;
if (!instance || !base) {
  console.error("usage: node j2-simple-03-recipe-page.cjs <instance> <dashboard-url> [--size desktop|phone] [--no-reset]");
  process.exit(2);
}
const sizeArg = argv.includes("--size") ? argv[argv.indexOf("--size") + 1] : null;
const sizes = sizeArg ? [sizeArg] : ["desktop", "phone"];
const doReset = !argv.includes("--no-reset");
const outDir = J.evidenceDir(instance);
const DISPLAY = "Daily Status";
const SLUG = "daily-status";

// Records, frame by frame, the spans of time during which the page shows the
// words "Recipe not found". Installed before the page's own scripts run.
const SAMPLER = () => {
  if (window.__nfInstalled) return;
  window.__nfInstalled = true;
  window.__nf = [];
  const t0 = performance.now();
  const tick = () => {
    const b = document.body;
    if (b) {
      const has = /Recipe not found/.test(b.innerText);
      const last = window.__nf[window.__nf.length - 1];
      if (!last || last.has !== has) window.__nf.push({ t: Math.round(performance.now() - t0), has });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
const readSampler = (page) => page.evaluate(() => window.__nf ?? []);
const shownFor = (spans, endT) => {
  let ms = 0;
  for (let i = 0; i < spans.length; i++) {
    if (spans[i].has) ms += (spans[i + 1]?.t ?? endT ?? spans[i].t) - spans[i].t;
  }
  return ms;
};

async function inventory(page) {
  return page.evaluate(() => {
    const main = document.querySelector("main");
    const t = (e) => e.innerText.replace(/\s+/g, " ").trim();
    const cardByHeading = (re) => {
      const h = [...main.querySelectorAll("h1,h2,h3")].find((x) => re.test(x.innerText));
      const box = h?.closest(".hub-card, .card, section, div");
      return box ? t(box).slice(0, 400) : null;
    };
    return {
      url: location.pathname,
      buttons: [...main.querySelectorAll("button, a.btn")].map(t).filter(Boolean),
      runControls: [...main.querySelectorAll("button, a")].map(t).filter((x) => /\brun now\b|^▶|^run$|^run recipe$|^resume$|^pause$/i.test(x)),
      hasRailActions: Boolean(main.querySelector(".rd-rail-actions")),
      hasRailFacts: Boolean(main.querySelector(".rd-facts")),
      rail: main.querySelector("aside.rd-rail") ? t(main.querySelector("aside.rd-rail")) : null,
      needsYou: cardByHeading(/^Needs you/),
      runHistory: cardByHeading(/^Run history/),
      connectorsRequired: cardByHeading(/^Connectors required/),
      latestOutput: cardByHeading(/^Latest output/),
      whatItDoesFirstLines: main.querySelector("pre")?.innerText.split("\n").slice(0, 3) ?? null,
      yamlLinesShown: main.querySelector("pre")?.innerText.split("\n").length ?? 0,
      notFound: /Recipe not found/.test(main.innerText),
      linksWithoutPrefix: [...main.querySelectorAll("a[href^='/']")]
        .filter((a) => !a.getAttribute("href").startsWith("/dashboard"))
        .map((a) => ({ text: t(a), href: a.getAttribute("href"), inRail: Boolean(a.closest(".rd-links")) })),
      linksWithPrefix: [...main.querySelectorAll("a[href^='/dashboard']")].map((a) => ({ text: t(a), href: a.getAttribute("href") })),
    };
  });
}

async function walk(size) {
  const out = { instance, base, size, startedAt: new Date().toISOString() };
  if (doReset) out.reset = J.reset(instance);
  const { page, context, record, close } = await lib.openProfile(size, {
    trace: path.join(outDir, `03-recipe-page-${size}.trace.zip`),
    scale: size === "phone" ? 2 : 1,
  });
  out.record = record;
  await context.addInitScript(SAMPLER);
  const d = (name, note, o) => J.dump(page, record, outDir, `03-${name}`, note, o);
  const openFromList = async () => {
    await J.menu(page, size, "Automations");
    await page.getByRole("heading", { name: /Recipes/ }).waitFor();
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      window.__nf = [];
    });
    await page.getByRole("link", { name: new RegExp(`^${DISPLAY}`) }).first().click();
    await page.waitForURL(/\/recipes\/daily-status/);
  };
  try {
    await lib.signIn(page, base, instance);
    await lib.settle(page, 1500);

    // (b1) the click from the list
    await openFromList();
    await page.waitForTimeout(2500);
    out.notFoundOnClickFromList = { spans: await readSampler(page) };
    out.notFoundOnClickFromList.shownMs = shownFor(out.notFoundOnClickFromList.spans, 2500);
    await d("01-fresh", `${DISPLAY}'s own page on a fresh install, reached by clicking its name`);
    out.fresh = await inventory(page);

    // (b2) a reload of the same page
    const recipeUrl = page.url();
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    out.notFoundOnReload = { spans: await readSampler(page) };
    out.notFoundOnReload.shownMs = shownFor(out.notFoundOnReload.spans, 3000);
    const html = await (await context.request.get(recipeUrl)).text();
    out.serverHtml = {
      status: 200,
      containsRecipeNotFound: /Recipe not found/.test(html),
      bytes: html.length,
    };

    // (b3) INDUCED: the bridge answers the recipe list 4 s late
    await page.route("**/api/bridge/recipes", async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue().catch(() => {});
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1800);
    await lib.snap(page, record, outDir, "03-02-slow-bridge-1800ms", "INDUCED: recipe list delayed 4 s; the page 1.8 s after a reload");
    out.slowBridge = {
      at1800ms: await page.evaluate(() => document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim().slice(0, 300)),
    };
    await page.waitForTimeout(4500);
    out.slowBridge.spans = await readSampler(page);
    out.slowBridge.shownMs = shownFor(out.slowBridge.spans, 6300);
    out.slowBridge.afterAnswer = await page.evaluate(() => /Recipe not found/.test(document.body.innerText));
    await page.unroute("**/api/bridge/recipes");

    // (b4) INDUCED: the recipe-list request fails
    await page.route("**/api/bridge/recipes", (route) => route.abort().catch(() => {}));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(8000);
    await lib.snap(page, record, outDir, "03-03-failed-bridge-8s", "INDUCED: recipe list request fails; the page 8 s after a reload");
    out.failedBridge = {
      at8s: await page.evaluate(() => document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim().slice(0, 300)),
      offersRetry: await page.evaluate(() => /retry/i.test(document.querySelector("main")?.innerText ?? "")),
    };
    await page.unroute("**/api/bridge/recipes");
    await page.reload({ waitUntil: "domcontentloaded" });
    await lib.settle(page, 1500);

    // (c) links whose address lacks /dashboard: click each, then go back
    out.linkClicks = [];
    const targets = (await inventory(page)).linksWithoutPrefix;
    const seen = new Set();
    for (const link of targets) {
      const key = `${link.text}|${link.href}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const navBefore = record.navigations.length;
      const loc = page.locator(`main a[href="${link.href}"]`).filter({ hasText: link.text.replace(/ →$/, "") }).first();
      if (!(await loc.count()) || !(await loc.isVisible())) {
        out.linkClicks.push({ ...link, skipped: "not visible at this size" });
        continue;
      }
      await loc.scrollIntoViewIfNeeded();
      await loc.click();
      await lib.settle(page, 1200);
      const landed = page.url();
      const text = await page.evaluate(() => document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim().slice(0, 160) ?? "");
      const entry = {
        ...link,
        landedOn: landed.replace(/^https?:\/\/[^/]+/, ""),
        httpStatus: record.navigations.slice(navBefore).map((n) => n.status),
        notFoundPage: /Not found\./i.test(text) || /couldn.t find that page/i.test(text),
        pageSays: text,
      };
      out.linkClicks.push(entry);
      if (out.linkClicks.filter((l) => l.notFoundPage).length === 1 && entry.notFoundPage) {
        await lib.snap(page, record, outDir, "03-04-rail-link-404", `clicked "${link.text}" on the recipe page`);
      }
      if (link.text.startsWith("Inbox") && entry.notFoundPage) {
        await lib.snap(page, record, outDir, "03-04-rail-inbox-404", 'clicked "Inbox →" on the recipe page');
      }
      await page.goto(recipeUrl, { waitUntil: "domcontentloaded" });
      await lib.settle(page, 1000);
    }

    // (d) what the page says the recipe needs: the band's own button
    const connectBtn = page.getByRole("link", { name: /^Connect Google/ });
    if (await connectBtn.count()) {
      await connectBtn.first().click();
      await lib.settle(page, 1500);
      out.connectButton = {
        landedOn: page.url().replace(/^https?:\/\/[^/]+/, ""),
        pageSays: await page.evaluate(() => document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim().slice(0, 400)),
      };
      await lib.snap(page, record, outDir, "03-05-connect-button", 'clicked "Connect Google-calendar" on the recipe page');
    }

    // Run it from the list with nothing connected, then read the page again.
    await J.menu(page, size, "Automations");
    await page.getByRole("heading", { name: /Recipes/ }).waitFor();
    await page.waitForTimeout(800);
    const runBtn = J.card(page, DISPLAY).getByRole("button", { name: "Run" });
    await runBtn.scrollIntoViewIfNeeded();
    await runBtn.click();
    await page.getByRole("button", { name: "Run recipe" }).click();
    await page.locator(".global-live-runs-strip", { hasText: "Done" }).waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.getByRole("link", { name: new RegExp(`^${DISPLAY}`) }).first().click();
    await page.waitForURL(/\/recipes\/daily-status/);
    await d("06-after-run", `${DISPLAY}'s own page after it ran successfully with nothing connected`);
    out.afterRun = await inventory(page);
    out.truth = {
      runRows: J.runs(instance).map((r) => `${r.seq}:${r.recipeName}:${r.status}`),
      connections: (() => {
        const c = J.api(instance, "/connections").connectors ?? [];
        return {
          listed: c.length,
          connected: c.filter((x) => x.status === "connected").length,
          googleCalendar: c.find((x) => /calendar/i.test(x.id ?? x.name ?? ""))?.status ?? null,
        };
      })(),
      recipeFileMentionsCalendarTool: /^\s*-?\s*tool:\s*\S*calendar/im.test(
        fs.readFileSync(path.join(J.patchworkDir(instance), "recipes", "daily-status.yaml"), "utf8"),
      ),
      recipeFileSteps: fs
        .readFileSync(path.join(J.patchworkDir(instance), "recipes", "daily-status.yaml"), "utf8")
        .split("\n")
        .filter((l) => /^\s*-\s*(tool|agent):/.test(l))
        .map((l) => l.trim()),
    };
  } catch (e) {
    out.error = String(e).slice(0, 900);
    await lib.snap(page, record, outDir, "03-zz-error", "script error").catch(() => {});
  } finally {
    await close();
  }
  lib.writeResult(path.join(outDir, `03-recipe-page-${size}.json`), out);
  return out;
}

(async () => {
  for (const size of sizes) {
    const o = await walk(size);
    console.log(
      JSON.stringify(
        {
          size,
          error: o.error ?? null,
          fresh: o.fresh && {
            runControls: o.fresh.runControls,
            hasRailActions: o.fresh.hasRailActions,
            hasRailFacts: o.fresh.hasRailFacts,
            needsYou: o.fresh.needsYou,
            runHistory: o.fresh.runHistory,
            connectorsRequired: o.fresh.connectorsRequired,
            yamlLinesShown: o.fresh.yamlLinesShown,
            buttons: o.fresh.buttons,
          },
          notFoundOnClickFromList: o.notFoundOnClickFromList,
          notFoundOnReload: o.notFoundOnReload,
          serverHtml: o.serverHtml,
          slowBridge: o.slowBridge && { at1800ms: o.slowBridge.at1800ms, shownMs: o.slowBridge.shownMs, afterAnswer: o.slowBridge.afterAnswer },
          failedBridge: o.failedBridge,
          linkClicks: (o.linkClicks ?? []).map((l) => `${l.text} [${l.href}] -> ${l.skipped ?? `${l.landedOn} ${JSON.stringify(l.httpStatus)} notFound=${l.notFoundPage}`}`),
          connectButton: o.connectButton,
          afterRun: o.afterRun && { needsYou: o.afterRun.needsYou, runHistory: o.afterRun.runHistory, runControls: o.afterRun.runControls },
          truth: o.truth,
        },
        null,
        1,
      ),
    );
  }
})();
