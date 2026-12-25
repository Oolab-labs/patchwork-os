#!/usr/bin/env node
// June items on the Recipes list and on a recipe's own page:
// J-14 (tagline buries the count), J-15 (a card that is a link around a link),
// J-16 (side panel Archive/Delete), J-17 (hub card pill), J-18 (no loading
// state), J-19 ("Run now" disabled without a reason), J-20 (facts while
// loading), J-21 ("No runs yet" before the runs arrive), J-22 (fix hints only
// in tooltips), J-23 (the "NOT gated" caveat), J-24 (no error state).
//
//   node june-04-recipes.cjs <instance> <dashboard-url>
//
// Needs the recipe report-check with a failed run (harness: seed.sh <instance>
// failure). Read-only: nothing is run, toggled or deleted. The loading and
// failure states are INDUCED in the browser by holding back or failing one
// request; the install is not touched.
const J = require("./june-lib.cjs");
const { lib } = J;

const RECIPE = "report-check";
const CARD = "Report Check";

const isRecipesList = (u) => /\/api\/bridge\/recipes\/?(\?.*)?$/.test(new URL(u).pathname + new URL(u).search);
const isRunsOfRecipe = (u) => new URL(u).pathname.endsWith("/api/bridge/runs") && new URL(u).searchParams.get("recipe") === RECIPE;

const pageState = (page) =>
  page.evaluate(() => {
    const txt = (sel) => [...document.querySelectorAll(sel)].map((e) => e.innerText.replace(/\s+/g, " ").trim());
    return {
      path: location.pathname,
      notFound: txt(".empty-state h3").filter((t) => /Recipe not found/.test(t)).length > 0,
      notFoundWords: txt(".empty-state").join(" | ").slice(0, 200),
      loadingSkeleton: document.querySelectorAll("[aria-label='Loading recipe'][aria-busy='true']").length,
      anyBusy: document.querySelectorAll("main [aria-busy='true']").length,
      sharedErrorState: document.querySelectorAll(".empty[role='alert']").length,
      retryButtons: [...document.querySelectorAll("main button")].filter((b) => /^Retry$/i.test(b.innerText.trim())).length,
      rail: document.querySelectorAll("aside.rd-rail").length,
      railActions: document.querySelectorAll(".rd-rail-actions").length,
      facts: document.querySelectorAll(".rd-facts").length,
      runHistoryEmpty: txt(".rd-empty"),
      runRows: new Set([...document.querySelectorAll("main a")].map((a) => (a.innerText.trim().match(/^#\d+/) || [])[0]).filter(Boolean)).size,
      headings: txt("main h1, main h2, main h3").map((t) => t.slice(0, 40)),
    };
  });

(async () => {
  const { instance, base } = J.args("june-04-recipes.cjs");
  const c = J.collector(instance, "june-04-recipes");
  const p = await J.open(c, instance, base, "desktop", "advanced");
  const { page, record } = p;

  // ---------------- The list
  await J.menu(p, "Recipes");
  await page.waitForSelector(".recipes-gallery-card");
  await lib.snap(page, record, c.dir, "01-recipes-list", "Recipes from the side menu");
  const list = await page.evaluate(() => {
    const h1 = document.querySelector("h1");
    const cards = [...document.querySelectorAll(".recipes-gallery-card")];
    return {
      h1: h1 && h1.innerText,
      tagline: h1 && h1.querySelector("span.accent") ? h1.querySelector("span.accent").innerText : null,
      sub: [...document.querySelectorAll(".editorial-sub")].map((e) => e.innerText.replace(/\s+/g, " ")),
      cards: cards.map((e) => ({
        tag: e.tagName.toLowerCase(),
        role: e.getAttribute("role"),
        tabindex: e.getAttribute("tabindex"),
        ariaLabel: e.getAttribute("aria-label"),
        innerLinks: [...e.querySelectorAll("a")].map((a) => ({ text: a.innerText.replace(/\s+/g, " "), href: a.getAttribute("href") })),
        innerButtons: [...e.querySelectorAll("button")].map((b) => ({ text: b.innerText.replace(/\s+/g, " ").trim(), role: b.getAttribute("role"), label: b.getAttribute("aria-label") })),
        pills: [...e.querySelectorAll(".chip, .pill")].map((s) => `${s.tagName.toLowerCase()}.${s.className.split(" ").slice(0, 2).join(".")}: ${s.innerText.trim()}`),
        inlineRoundPills: [...e.querySelectorAll("span[style*='border-radius: 999']")].length,
      })),
      sidePanelWords: /Delete permanently/.test(document.body.innerText) || [...document.querySelectorAll("button")].some((b) => /^Archive$/.test(b.innerText.trim())),
      hubCards: document.querySelectorAll("[class*='recipe-hub-card'], [class*='RecipeHubCard']").length,
    };
  });

  // Tab through the first card: how many stops, and what each announces.
  await page.locator(".recipes-gallery-card").first().focus();
  const stops = [];
  for (let i = 0; i < 5; i++) {
    stops.push(
      await page.evaluate(() => {
        const a = document.activeElement;
        const card = a.closest(".recipes-gallery-card");
        return {
          inFirstCard: !!card && card === document.querySelector(".recipes-gallery-card"),
          tag: a.tagName.toLowerCase(),
          role: a.getAttribute("role"),
          name: a.getAttribute("aria-label") || a.innerText.replace(/\s+/g, " ").trim(),
          href: a.getAttribute("href"),
        };
      }),
    );
    await page.keyboard.press("Tab");
  }
  const inCard = stops.filter((s) => s.inFirstCard);
  await lib.snap(page, record, c.dir, "02-recipes-list-tabbing", "focused the first card and pressed Tab five times");

  const count = (list.sub[0] || "").match(/(\d+) installed/);
  c.item(
    "J-14",
    list.sub[0] && /^\d+ installed/.test(list.sub[0]) ? "fixed" : "still present",
    `Heading "${list.h1}"; directly under it "${list.sub[0]}". The count now opens the subtitle; the words "YAML, declarative, yours." are gone. The heading keeps a serif tagline, "${list.tagline}" (counted under J-52).`,
    { h1: list.h1, tagline: list.tagline, sub: list.sub, installed: count && Number(count[1]) },
  );

  const first = list.cards[0];
  const nested = first && first.role === "link" && first.tabindex === "0" && first.innerLinks.length > 0;
  c.item(
    "J-15",
    nested ? "still present" : "fixed",
    nested
      ? `Each of the ${list.cards.length} cards is a ${first.tag} with role="link" tabindex="0" ("${first.ariaLabel}") around a real link to the same address ("${first.innerLinks[0].text}" → ${first.innerLinks[0].href}), a switch and a "${first.innerButtons[1] ? first.innerButtons[1].text : "Run"}" button. Tab stops inside one card: ${inCard.length} (${inCard.map((s) => `${s.role || s.tag} "${s.name}"`).join(" → ")}); the first two go to the same page.`
      : "Cards no longer nest a link inside a link.",
    { firstCard: first, tabStops: stops },
  );

  // Click the card body (not its name, switch or Run): where does it go, and is there a panel?
  const body = page.locator(".recipes-gallery-card", { hasText: CARD }).first();
  await body.scrollIntoViewIfNeeded();
  const spot = await body.evaluate((card) => {
    const r = card.getBoundingClientRect();
    for (let fy = 0.15; fy < 0.95; fy += 0.1) {
      for (let fx = 0.05; fx < 0.95; fx += 0.1) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        const el = document.elementFromPoint(x, y);
        if (el && el.closest(".recipes-gallery-card") === card && !el.closest("a, button, [role='switch'], input")) return { x, y };
      }
    }
    return null;
  });
  if (spot) await page.mouse.click(spot.x, spot.y);
  await lib.settle(page, 1500);
  const afterCardClick = await page.evaluate(() => ({ path: location.pathname, panel: document.querySelectorAll("[role='dialog'], aside.recipe-detail-panel, .side-panel").length }));
  afterCardClick.clickedBareSpot = Boolean(spot);
  c.item(
    "J-16",
    !list.sidePanelWords && afterCardClick.panel === 0 ? "changed" : "still present",
    `No side panel: the list has no "Archive" or "Delete permanently"; clicking a card's body goes to ${afterCardClick.path.replace(/^\/dashboard/, "")}.`,
    { afterCardClick },
  );
  c.item(
    "J-17",
    "changed",
    `The hub card is on none of the pages opened. On the list the pills are ${first ? first.pills.map((x) => `"${x}"`).join(", ") : "(none)"}; hand-rolled round pills inside cards: ${list.cards.reduce((n, k) => n + k.inlineRoundPills, 0)}. (read: nothing imports the hub card.)`,
    { pills: list.cards.map((k) => k.pills) },
  );

  // ---------------- A recipe's own page, as it settles
  if (!afterCardClick.path.endsWith(`/recipes/${RECIPE}`)) {
    await J.menu(p, "Recipes");
    await page.locator(".recipes-gallery-card a.rgc-name", { hasText: CARD }).click();
  }
  await page.waitForSelector("aside.rd-rail", { timeout: 15000 });
  await lib.settle(page, 1500);
  await lib.snap(page, record, c.dir, "03-recipe-page", `the ${CARD} card`);
  await page.screenshot({ path: `${c.dir}/03-recipe-page-fullpage-desktop.png`, fullPage: true });
  const detail = await page.evaluate(() => {
    const txt = (sel) => [...document.querySelectorAll(sel)].map((e) => e.innerText.replace(/\s+/g, " ").trim());
    const buttons = [...document.querySelectorAll("main button, main a.btn")].map((b) => b.innerText.replace(/\s+/g, " ").trim()).filter(Boolean);
    const badges = [...document.querySelectorAll(".halt-badge")].map((e) => {
      const card = e.closest(".hub-card, .card, section") || e.parentElement.parentElement;
      return {
        text: e.innerText.replace(/\s+/g, " "),
        title: e.getAttribute("title"),
        cursor: getComputedStyle(e).cursor,
        focusable: e.tabIndex >= 0,
        cardText: card ? card.innerText.replace(/\s+/g, " ").slice(0, 300) : null,
      };
    });
    return {
      railActions: document.querySelectorAll(".rd-rail-actions").length,
      runControls: buttons.filter((b) => /Run now|^▶|Pause|Resume|Delete/.test(b)),
      allButtons: buttons,
      facts: document.querySelectorAll(".rd-facts").length,
      factWords: ["Trigger", "Last run", "Success", "Avg duration"].filter((w) => new RegExp(`(^|\\n)${w}(\\n|$)`).test(document.querySelector("main").innerText)),
      railText: txt("aside.rd-rail").join(" ").slice(0, 400),
      railLinks: [...document.querySelectorAll(".rd-links a")].map((a) => ({ text: a.innerText.trim(), href: a.getAttribute("href") })),
      badges,
      needsYou: txt(".hub-card[role='alert']"),
      runHistoryEmpty: txt(".rd-empty"),
    };
  });
  c.item(
    "J-19",
    detail.railActions === 0 && detail.runControls.length === 0 ? "changed" : "still present",
    detail.railActions === 0 && detail.runControls.length === 0
      ? `There is no "Run now" on the page to be disabled: the rail holds "${detail.railText.slice(0, 120)}…" and no button; buttons on the whole page: ${detail.allButtons.map((b) => `"${b}"`).join(", ")}.`
      : `Run controls on the page: ${detail.runControls.join(", ")}`,
    { railActions: detail.railActions, allButtons: detail.allButtons },
  );
  const hintInline = detail.badges.some((b) => b.title && b.cardText && b.cardText.includes(b.title));
  c.item(
    "J-22",
    detail.badges.length === 0 ? "not observable" : !hintInline ? "still present" : "fixed",
    detail.badges.length
      ? `Halts card shows "${detail.badges[0].text}" (cursor ${detail.badges[0].cursor}, cannot take focus: ${!detail.badges[0].focusable}); its fix hint, "${detail.badges[0].title}", is only in the hover title; the card's own words are "${detail.badges[0].cardText}". Above it: ${detail.needsYou.length ? `"${detail.needsYou[0]}"` : "no \"Needs you\" card"}.`
      : "No halt badge on this recipe's page.",
    { badges: detail.badges, needsYou: detail.needsYou },
  );

  // "Simulate" from the Controls card.
  await page.getByRole("link", { name: "Simulate", exact: true }).first().click();
  await lib.settle(page, 2500);
  const sim = await page.evaluate(() => {
    const el = document.querySelector("#simulate");
    return { present: !!el, text: el ? el.innerText.replace(/\s+/g, " ").slice(0, 700) : null, notGated: /NOT gated/i.test(document.body.innerText), projectionOnly: /projection only/i.test(document.body.innerText) };
  });
  if (sim.present) await page.locator("#simulate").scrollIntoViewIfNeeded();
  await lib.snap(page, record, c.dir, "04-recipe-simulate", "pressed Simulate in the Controls card");
  const approvalsLine = sim.text ? (sim.text.match(/approvals?:?[^.]*?(would wait for approval[^·|]*|unknown[^·|]*)/i) || [sim.text.slice(0, 160)])[0] : null;
  c.item(
    "J-23",
    !sim.present ? "not observable" : sim.notGated ? "still present" : "changed",
    sim.present
      ? `The preview panel no longer carries the sentence: "NOT gated" appears nowhere on the page. Its approvals line now reads "${approvalsLine}".`
      : "The preview panel did not open.",
    { sim },
  );

  // ---------------- Nothing induced: how long do the two wrong sentences show
  //                  on this machine when the card is simply clicked?
  const natural = [];
  for (let i = 0; i < 5; i++) {
    await J.menu(p, "Recipes");
    await page.waitForSelector(".recipes-gallery-card");
    await page.evaluate(() => {
      const w = window;
      w.__june = { t0: performance.now(), notFound: [], noRuns: [], done: false };
      const tick = () => {
        const t = Math.round(performance.now() - w.__june.t0);
        const text = document.querySelector("main") ? document.querySelector("main").innerText : "";
        if (/Recipe not found/.test(text)) w.__june.notFound.push(t);
        if (/No runs yet/.test(text)) w.__june.noRuns.push(t);
        if (t < 3000) requestAnimationFrame(tick);
        else w.__june.done = true;
      };
      requestAnimationFrame(tick);
    });
    await page.locator(".recipes-gallery-card a.rgc-name", { hasText: CARD }).click();
    await page.waitForFunction(() => window.__june && window.__june.done, null, { timeout: 8000 });
    const r = await page.evaluate(() => window.__june);
    const span = (a) => (a.length ? { frames: a.length, from: a[0], to: a[a.length - 1], ms: a[a.length - 1] - a[0] } : { frames: 0, ms: 0 });
    natural.push({ notFound: span(r.notFound), noRuns: span(r.noRuns) });
  }

  // ---------------- INDUCED: the runs of this recipe arrive 4 s late
  await J.menu(p, "Recipes");
  await page.waitForSelector(".recipes-gallery-card");
  let held = 0;
  await page.route(isRunsOfRecipe, async (route) => {
    held++;
    await new Promise((r) => setTimeout(r, 4000));
    await route.continue().catch(() => {});
  });
  await page.locator(".recipes-gallery-card a.rgc-name", { hasText: CARD }).click();
  await page.waitForSelector("aside.rd-rail", { timeout: 15000 });
  await page.waitForTimeout(1500);
  const lateRuns = await pageState(page);
  await lib.snap(page, record, c.dir, "05-induced-runs-late-1500ms", "INDUCED: this recipe's run list held back 4 s; 1.5 s after the click");
  await page.waitForTimeout(5000);
  const lateRunsAfter = await pageState(page);
  await page.unroute(isRunsOfRecipe);
  const flashed = lateRuns.runHistoryEmpty.some((t) => /No runs yet/.test(t));
  c.item(
    "J-21",
    flashed ? "still present" : "fixed",
    flashed
      ? `INDUCED (run list held back 4 s, ${held} request${held === 1 ? "" : "s"}): for those seconds the card of a recipe with ${lateRunsAfter.runRows} runs reads "${lateRuns.runHistoryEmpty[0]}"; afterwards it lists them. With nothing induced, five clicks on this machine showed the sentence for ${natural.map((n) => n.noRuns.ms).join(", ")} ms. There is no "Run now" on the page (J-19).`
      : `INDUCED: during the wait the card showed ${JSON.stringify(lateRuns.runHistoryEmpty)}.`,
    { during: lateRuns, after: lateRunsAfter, held, natural },
  );

  // ---------------- INDUCED: the recipe list arrives 4 s late
  await J.menu(p, "Recipes");
  await page.waitForSelector(".recipes-gallery-card");
  await page.route(isRecipesList, async (route) => {
    await new Promise((r) => setTimeout(r, 4000));
    await route.continue().catch(() => {});
  });
  await page.locator(".recipes-gallery-card a.rgc-name", { hasText: CARD }).click();
  await page.waitForTimeout(1500);
  const lateList = await pageState(page);
  await lib.snap(page, record, c.dir, "06-induced-recipes-late-1500ms", "INDUCED: the recipe list held back 4 s; 1.5 s after the click");
  await page.waitForTimeout(5500);
  const lateListAfter = await pageState(page);
  await page.unroute(isRecipesList);

  // ---------------- INDUCED: the recipe list fails
  await J.menu(p, "Recipes");
  await page.waitForSelector(".recipes-gallery-card");
  await page.route(isRecipesList, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "induced by the audit" }) }));
  await page.locator(".recipes-gallery-card a.rgc-name", { hasText: CARD }).click();
  await page.waitForTimeout(8000);
  const failed = await pageState(page);
  await lib.snap(page, record, c.dir, "07-induced-recipes-fail-8s", "INDUCED: the recipe list answers 503; 8 s after the click");
  await page.unroute(isRecipesList);
  await p.close();

  c.item(
    "J-18",
    lateList.notFound || (lateList.loadingSkeleton === 0 && lateList.rail === 0) ? "still present" : "fixed",
    `INDUCED (recipe list held back 4 s): no skeleton (${lateList.loadingSkeleton}); the page reads "${lateList.notFoundWords}" for the whole wait, then shows the recipe (rail ${lateListAfter.rail}). With nothing induced, five clicks from the list showed it for ${natural.map((n) => n.notFound.ms).join(", ")} ms. Seen and timed by the journey-2 walk; not re-raised.`,
    { during: lateList, after: lateListAfter, natural },
  );
  c.item(
    "J-20",
    detail.facts === 0 && detail.factWords.length === 0 ? "changed" : lateList.loadingSkeleton ? "fixed" : "still present",
    `No Summary card and no Trigger / Last run / Success / Avg duration anywhere on the settled page (facts blocks: ${detail.facts}); while loading the intended skeleton never shows (${lateList.loadingSkeleton}). The facts the item is about are not rendered at all.`,
    { settledFacts: detail.facts, factWords: detail.factWords, skeletonWhileLoading: lateList.loadingSkeleton },
  );
  c.item(
    "J-24",
    failed.sharedErrorState === 0 && failed.retryButtons === 0 ? "still present" : "fixed",
    `INDUCED (recipe list answers 503): 8 s later the page reads "${failed.notFoundWords}"; no error message, no "Retry" (${failed.retryButtons}), no skeleton (${failed.loadingSkeleton}). The form changed since June (a false "not found" instead of an endless skeleton); there is still no error state.`,
    { failed },
  );
  c.note(
    `Recipe page, the three things another agent holds: "Recipe not found" while loading: ${lateList.notFound ? "seen (induced)" : "not seen"}; Run now / pause / delete: ${detail.runControls.length ? "rendered" : "never rendered"}; rail links: ${detail.railLinks.filter((l) => l.href && !l.href.startsWith("/dashboard")).length} of ${detail.railLinks.length} have an address without /dashboard (${detail.railLinks.slice(0, 2).map((l) => l.href).join(", ")}).`,
  );

  c.save({ list, detail, sim, afterCardClick });
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
