#!/usr/bin/env node
// June items on the Runs list and on a run's page:
// J-25 (halt pills look like the static judge pills), J-26 (no Status filter),
// J-27 (three stat cards, no "running" card), J-28 (phone cards omit assertion
// failures), J-29 (sticky header lets text show through), J-30 (loading box),
// J-31 (tabs without tab roles), J-32 (step rows: mouse only, output on hover
// only), J-33 (judge pill colours), J-34 (fix-list rule).
//
//   node june-05-runs.cjs <instance> <dashboard-url>
//
// Needs: a failed run of report-check (harness: seed.sh <instance> failure) and
// the two runs made by june-00-seed.cjs (an assertion failure; judge verdicts).
// It starts ONE more run of draft-review from the command line, to watch a run
// in flight on the list (J-27). Everything else is read-only; the loading state
// is INDUCED in the browser by holding back one request.
const { spawn } = require("node:child_process");
const path = require("node:path");
const J = require("./june-lib.cjs");
const { lib } = J;

/** Compare two PNG buffers of the same size inside the browser. */
async function pixelDiff(context, a, b) {
  const pg = await context.newPage();
  const r = await pg.evaluate(
    async ([ua, ub]) => {
      const load = (u) =>
        new Promise((res, rej) => {
          const i = new Image();
          i.onload = () => res(i);
          i.onerror = rej;
          i.src = u;
        });
      const [ia, ib] = await Promise.all([load(ua), load(ub)]);
      const w = Math.min(ia.width, ib.width);
      const h = Math.min(ia.height, ib.height);
      const px = (img) => {
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const cx = cv.getContext("2d");
        cx.drawImage(img, 0, 0);
        return cx.getImageData(0, 0, w, h).data;
      };
      const da = px(ia);
      const db = px(ib);
      let max = 0;
      let changed = 0;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]));
        if (d > max) max = d;
        if (d >= 4) changed++;
      }
      return { width: w, height: h, maxChannelDelta: max, shareOfPixelsChanged: Math.round((changed / (w * h)) * 10000) / 100 };
    },
    [`data:image/png;base64,${a.toString("base64")}`, `data:image/png;base64,${b.toString("base64")}`],
  );
  await pg.close();
  return r;
}

const paint = (el) => {
  const cs = getComputedStyle(el);
  return {
    tag: el.tagName.toLowerCase(),
    text: el.innerText.replace(/\s+/g, " ").trim(),
    cursor: cs.cursor,
    background: cs.backgroundColor,
    border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
    color: cs.color,
    fontSize: cs.fontSize,
    radius: cs.borderTopLeftRadius,
    textDecoration: cs.textDecorationLine,
  };
};

/** From the Runs list: expand rows of `recipe` until one offers run `seq`, then open it. */
async function openRun(page, recipe, seq) {
  await page.waitForSelector("table tbody tr");
  const rows = page.locator("table tbody tr", { hasText: recipe });
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i);
    if (!(await row.locator("td").count())) continue;
    await row.click();
    await page.waitForTimeout(350);
    const link = page.getByRole("link", { name: /Open full run/ }).first();
    if (await link.count()) {
      const href = (await link.getAttribute("href")) || "";
      if (new RegExp(`/runs/${seq}(\\?|$)`).test(href)) {
        await link.click();
        await page.waitForSelector(".rd-step-row", { timeout: 15000 });
        return true;
      }
    }
    await row.click();
    await page.waitForTimeout(200);
  }
  return false;
}

(async () => {
  const { instance, base } = J.args("june-05-runs.cjs");
  const c = J.collector(instance, "june-05-runs");
  const runs = (() => {
    const d = J.bridgeJson(instance, "/runs");
    return Array.isArray(d) ? d : d?.runs || [];
  })();
  const failed = runs.find((r) => r.recipeName === "report-check" && r.status === "error");
  const asserted = runs.find((r) => (r.assertionFailures || []).length > 0);
  const judged = runs.find((r) => (r.stepResults || []).some((s) => s.judgeVerdict && s.judgeVerdict.verdict === "request_changes"));
  if (!failed || !asserted || !judged) {
    console.error("starting state missing: need a failed report-check run and the june-00-seed.cjs runs");
    process.exit(2);
  }

  // =============== Desktop, operator
  const p = await J.open(c, instance, base, "desktop", "advanced");
  const { page, record } = p;
  await J.menu(p, "Runs");
  await page.waitForSelector(".runs-stat-grid");
  await lib.snap(page, record, c.dir, "01-runs-list", "Runs from the side menu");

  // ---- J-25
  const pills = await page.evaluate((paintSrc) => {
    const paint = new Function(`return (${paintSrc})`)();
    return {
      band: [...document.querySelectorAll(".runs-summary-band")].map((e) => e.innerText.replace(/\s+/g, " ")),
      halt: [...document.querySelectorAll(".runs-summary-band .runs-halt-pill")].map(paint),
      judge: [...document.querySelectorAll(".runs-judge-pill")].map(paint),
    };
  }, paint.toString());
  let hover = null;
  const hp = page.locator(".runs-summary-band .runs-halt-pill").first();
  if (await hp.count()) {
    const band = await page.locator(".runs-summary-band").first().boundingBox();
    await page.screenshot({ path: `${c.dir}/02-halt-and-judge-pills-at-rest-desktop.png`, clip: { x: band.x, y: band.y - 6, width: Math.min(band.width, 1100), height: band.height + 12 } });
    await hp.hover();
    await page.waitForTimeout(350);
    hover = await hp.evaluate(new Function(`return (${paint.toString()})`)());
    await page.screenshot({ path: `${c.dir}/02-halt-pill-hovered-desktop.png`, clip: { x: band.x, y: band.y - 6, width: Math.min(band.width, 1100), height: band.height + 12 } });
    await page.mouse.move(5, 5);
  }
  // "Looks like a static pill": same box (background, border, corner) as a judge
  // pill, no underline, and nothing in its label but the words and the count.
  const sameBox = (a, b) => a && b && a.background === b.background && a.border === b.border && a.radius === b.radius;
  const twin = pills.halt[0] ? pills.judge.find((j) => sameBox(pills.halt[0], j)) : null;
  const plainLabel = pills.halt[0] ? /^[a-z ]+ · \d+$/i.test(pills.halt[0].text) && pills.halt[0].textDecoration === "none" : null;
  const noSignAtRest = pills.halt.length && pills.judge.length ? Boolean(twin) && plainLabel : null;
  const hoverChanges = hover && pills.halt[0] && (hover.background !== pills.halt[0].background || hover.border !== pills.halt[0].border);
  c.item(
    "J-25",
    !pills.halt.length || noSignAtRest === null ? "not observable" : noSignAtRest ? "still present" : "fixed",
    pills.halt.length
      ? `At rest the clickable halt pill "${pills.halt[0].text}" (a button; ${pills.halt[0].color}, ${pills.halt[0].fontSize}) has ${twin ? `the same box as the static judge pill "${twin.text}" (a span; ${twin.color}, ${twin.fontSize}): background ${twin.background}, border ${twin.border}, corner ${twin.radius}` : "a box of its own"}; no underline, no arrow, label only. ${hoverChanges ? `Only under a mouse pointer does it change: background ${hover.background}, border ${hover.border}, cursor ${hover.cursor}. A touch screen never shows that.` : "It does not change under the pointer."}`
      : "No halt pill on the list.",
    { atRest: pills, hovered: hover, twin, plainLabel, hoverChanges },
  );

  // ---- J-26, J-27
  const bar = await page.evaluate(() => {
    const b = document.querySelector(".runs-filter-bar");
    return {
      inputs: [...b.querySelectorAll("input")].map((i) => i.placeholder || i.getAttribute("aria-label")),
      selects: [...b.querySelectorAll("select")].map((s) => ({ label: s.getAttribute("aria-label"), options: [...s.options].map((o) => o.text) })),
      tabs: b.querySelectorAll("[role='tab']").length,
      cards: [...document.querySelectorAll(".runs-stat-grid .runs-stat-card")].map((e) => ({ variant: e.getAttribute("data-variant"), text: e.innerText.replace(/\s+/g, " ") })),
      sub: [...document.querySelectorAll(".editorial-sub")].map((e) => e.innerText.replace(/\s+/g, " ")),
      h1: document.querySelector("h1").innerText,
    };
  });
  const statusSelect = bar.selects.find((s) => /status/i.test(s.label || "") || s.options.some((o) => /^(errored|error|done|running|successful)$/i.test(o)));
  c.item(
    "J-26",
    statusSelect || bar.tabs ? "fixed" : "still present",
    `The filter bar holds one field ("${bar.inputs.join('", "')}") and ${bar.selects.length} drop-downs: ${bar.selects.map((s) => `"${s.label}" (${s.options.join(" / ")})`).join(" and ")}. None filters by status; that is done with the stat cards above (${bar.cards.map((k) => `"${k.text}"`).join(", ")}).`,
    bar,
  );

  // A run in flight: start one from the command line and watch the list.
  const child = spawn(path.resolve(__dirname, "../harness/auditenv.sh"), [instance, "bash", "-c", "cd ~/projects/demo-app && patchwork recipe run draft-review"], {
    env: process.env,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  let inflight = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    const s = await page.evaluate(() => ({
      inline: [...document.querySelectorAll(".editorial-sub button")].map((b) => b.innerText.trim()),
      cards: [...document.querySelectorAll(".runs-stat-grid .runs-stat-card")].map((e) => e.innerText.replace(/\s+/g, " ")),
      runningRows: [...document.querySelectorAll("table tbody tr")].filter((r) => /\brunning\b/.test(r.innerText)).length,
      sub: [...document.querySelectorAll(".editorial-sub")].map((e) => e.innerText.replace(/\s+/g, " ")),
    }));
    if (s.inline.some((t) => /running/.test(t)) || s.runningRows > 0) {
      inflight = { ...s, afterMs: Date.now() - t0 };
      await lib.snap(page, record, c.dir, "03-runs-list-run-in-flight", "a run of draft-review was started from the command line; the list while it runs");
      break;
    }
    await page.waitForTimeout(400);
  }
  // let it finish before going on
  for (let i = 0; i < 40; i++) {
    const d = J.bridgeJson(instance, "/runs");
    const rs = Array.isArray(d) ? d : d?.runs || [];
    if (!rs.some((r) => r.status === "running")) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  c.item(
    "J-27",
    bar.cards.length === 3 && !bar.cards.some((k) => /running|active/i.test(k.text)) ? "still present" : "fixed",
    `${bar.cards.length} stat cards: ${bar.cards.map((k) => `"${k.text}"`).join(", ")}. ${inflight ? `With a run in flight the cards stayed ${inflight.cards.length} (${inflight.cards.map((k) => `"${k}"`).join(", ")}); "running" appeared as ${inflight.inline.length ? `a text link in the subtitle: ${inflight.inline.map((t) => `"${t}"`).join(", ")}` : "no link"} ("${inflight.sub[0]}"), ${inflight.runningRows} row(s) marked running.` : "No run was caught in flight within 25 s, so the inline \"N running\" link was not seen."}`,
    { cards: bar.cards, inflight },
  );

  // ---- J-28, desktop half: the row with an assertion failure, expanded.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("table tbody tr");
  await lib.settle(page, 800);
  const dRow = page.locator("table tbody tr", { hasText: "export-contract" }).first();
  await dRow.click();
  await page.waitForTimeout(600);
  const dExpanded = await page.evaluate(() => ({
    assertions: [...document.querySelectorAll(".run-expand-assertions li")].map((li) => li.innerText.replace(/\s+/g, " ")),
    body: [...document.querySelectorAll(".run-expand-body")].map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 400)),
  }));
  await lib.snap(page, record, c.dir, "04-runs-list-assertion-row-expanded", "clicked the export-contract row");

  // =============== The run page of the failed run
  await page.locator("table tbody tr", { hasText: "report-check" }).filter({ hasText: "error" }).first().click();
  await page.getByRole("link", { name: /Open full run/ }).first().click();
  await page.waitForSelector(".rd-step-row", { timeout: 15000 });
  await lib.settle(page, 1000);
  await lib.snap(page, record, c.dir, "05-run-page-failed", "the failed report-check row, then Open full run");

  // ---- J-31
  const tabs = await page.evaluate(() =>
    [...document.querySelectorAll("main button")]
      .filter((b) => /^Steps \(\d+\)$|^Execution Plan$/.test(b.innerText.trim()))
      .map((b) => ({ text: b.innerText.trim(), role: b.getAttribute("role"), ariaSelected: b.getAttribute("aria-selected"), ariaPressed: b.getAttribute("aria-pressed"), ariaCurrent: b.getAttribute("aria-current"), wrapperRole: b.parentElement.getAttribute("role"), underline: getComputedStyle(b).borderBottomColor })),
  );
  c.item(
    "J-31",
    tabs.length === 2 && tabs.every((t) => !t.role && t.ariaSelected === null && !t.wrapperRole) ? "still present" : "fixed",
    `"${tabs.map((t) => t.text).join('" and "')}" are plain buttons: role ${tabs.map((t) => t.role).join("/")}, aria-selected ${tabs.map((t) => t.ariaSelected).join("/")}, wrapper role ${tabs.map((t) => t.wrapperRole).join("/")}; the chosen one differs only by its underline colour (${tabs.map((t) => t.underline).join(" vs ")}).`,
    { tabs },
  );

  // ---- J-32
  const rowAtRest = await page.evaluate(() => {
    const row = document.querySelector(".rd-step-row");
    return { tabindex: row.getAttribute("tabindex"), role: row.getAttribute("role"), cursor: getComputedStyle(row).cursor, text: row.innerText.replace(/\s+/g, " "), hoverPanel: document.querySelectorAll(".step-diff-hover").length };
  });
  // keyboard: walk the whole page with Tab and see whether a step row ever takes focus
  await page.locator("main").click({ position: { x: 5, y: 5 } });
  let focusOnRow = 0;
  const focusNames = [];
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    const f = await page.evaluate(() => {
      const a = document.activeElement;
      return { row: !!a && a.classList.contains("rd-step-row"), name: a ? (a.getAttribute("aria-label") || a.innerText || a.tagName).replace(/\s+/g, " ").trim().slice(0, 40) : null, inMain: !!a && !!a.closest("main") };
    });
    if (f.row) focusOnRow++;
    if (f.inMain) focusNames.push(f.name);
  }
  // keyboard: "Expand all" is a button; press it with the keyboard
  await page.getByRole("button", { name: "Expand all" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  const afterExpandAll = await page.evaluate(() => ({ text: document.querySelector(".rd-step-row").innerText.replace(/\s+/g, " "), button: [...document.querySelectorAll("main button")].map((b) => b.innerText.trim()).filter((t) => /Expand/.test(t)) }));
  await lib.snap(page, record, c.dir, "06-run-page-expand-all-by-keyboard", "focused \"Expand all\" and pressed Enter");
  await page.getByRole("button", { name: "Collapse all" }).click();
  await page.waitForTimeout(300);
  // mouse hover: the captured-output panel
  await page.locator(".rd-step-row").first().hover({ position: { x: 300, y: 12 } });
  await page.waitForTimeout(900);
  const hoverPanel = await page.evaluate(() => [...document.querySelectorAll(".step-diff-hover")].map((e) => e.innerText.replace(/\s+/g, " ")));
  await lib.snap(page, record, c.dir, "07-run-page-step-hovered", "rested the pointer on the failed step for 0.9 s");
  await page.mouse.move(5, 5);
  const errShownAtRest = /could not read/.test(rowAtRest.text);
  // The same panel on a run whose steps did capture output (the bridge holds it).
  const withOutput = runs.find((r) => r.recipeName === "daily-status" && (r.stepResults || []).some((s) => s.tool === "file.write" && s.output));
  let okHover = null;
  if (withOutput) {
    await J.menu(p, "Runs");
    if (await openRun(page, "daily-status", withOutput.seq)) {
      await lib.settle(page, 800);
      const w = page.locator(".rd-step-row", { hasText: "file.write" }).first();
      const restText = (await w.innerText()).replace(/\s+/g, " ");
      await w.hover({ position: { x: 300, y: 12 } });
      await page.waitForTimeout(900);
      okHover = {
        run: withOutput.seq,
        rowAtRest: restText,
        panel: await page.evaluate(() => [...document.querySelectorAll(".step-diff-hover")].map((e) => e.innerText.replace(/\s+/g, " "))),
        bridgeHoldsOutput: JSON.stringify(withOutput.stepResults.find((s) => s.tool === "file.write").output).slice(0, 60).replace(/\/tmp[^"]*homes\/[^/]+/, "<home>"),
        inboxLinkOnPage: await page.evaluate(() => /Delivered to inbox/i.test(document.querySelector("main").innerText)),
      };
      await lib.snap(page, record, c.dir, "07b-run-page-ok-step-hovered", "a finished daily-status run; pointer rested on its file.write step");
      await page.mouse.move(5, 5);
    }
    await J.menu(p, "Runs");
    await openRun(page, "report-check", failed.seq);
    await lib.settle(page, 800);
  }
  c.item(
    "J-32",
    rowAtRest.tabindex === null && focusOnRow === 0 ? "still present" : "fixed",
    `A step row cannot take keyboard focus (tabindex ${rowAtRest.tabindex}, role ${rowAtRest.role}; 60 Tab presses, ${focusOnRow} on a row). At rest the failed row already reads "${rowAtRest.text.slice(0, 150)}…"${errShownAtRest ? " — the error message is on screen without expanding" : ""}. "Expand all" is a button and works from the keyboard (row then adds "${afterExpandAll.text.replace(rowAtRest.text, "").trim().slice(0, 90) || afterExpandAll.text.slice(-90)}"). The panel that appears under the pointer has no keyboard or touch way in; on this failed step it reads ${hoverPanel.length ? `"${hoverPanel[0].slice(0, 110)}"` : "(none appeared)"}${okHover ? `, and on the file.write step of finished run #${okHover.run} ${okHover.panel.length ? `"${okHover.panel[0].slice(0, 110)}"` : "(none appeared)"} (the bridge holds that step's output: ${okHover.bridgeHoldsOutput}…; "Delivered to inbox" on the page: ${okHover.inboxLinkOnPage})` : ""}.`,
    { rowAtRest, focusOnRow, focusNames: focusNames.slice(0, 30), afterExpandAll, hoverPanel, okHover },
  );

  // ---- J-29: text under the sticky header
  const sticky = await page.evaluate(() => {
    const card = document.querySelector("section > div.card");
    const cs = getComputedStyle(card);
    const r = card.getBoundingClientRect();
    return { position: cs.position, top: cs.top, backdropFilter: cs.backdropFilter, background: cs.backgroundColor, borderBottom: `${cs.borderBottomWidth} ${cs.borderBottomStyle} ${cs.borderBottomColor}`, boxShadow: cs.boxShadow, box: { x: r.x, y: r.y, w: r.width, h: r.height }, theme: document.documentElement.getAttribute("data-theme"), scrollable: document.documentElement.scrollHeight - innerHeight };
  });
  // Compare the same part of the card at rest and with content scrolled under
  // it. Only the part below the app's own top bar is compared, because the top
  // bar covers the rest once the card sticks.
  const geometry = () =>
    page.evaluate(() => {
      const card = document.querySelector("section > div.card").getBoundingClientRect();
      const bar = document.querySelector(".app-header").getBoundingClientRect();
      return { cardTop: Math.round(card.top), cardH: Math.round(card.height), cardX: Math.round(card.x), cardW: Math.round(card.width), barBottom: Math.round(bar.bottom) };
    });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  const g0 = await geometry();
  await page.screenshot({ path: `${c.dir}/08-sticky-header-at-top-desktop.png`, clip: { x: g0.cardX, y: g0.cardTop, width: g0.cardW, height: g0.cardH } });
  await page.evaluate(() => window.scrollTo(0, 260));
  await page.waitForTimeout(400);
  const g1 = await geometry();
  await page.screenshot({ path: `${c.dir}/08-sticky-header-scrolled-desktop.png`, clip: { x: g1.cardX, y: Math.max(0, g1.cardTop), width: g1.cardW, height: g1.cardH } });
  await lib.snap(page, record, c.dir, "08-run-page-scrolled", "scrolled the run page 260 px");
  const covered = Math.max(0, g1.barBottom - g1.cardTop); // px of the card under the top bar
  const band = { from: covered + 2, h: g1.cardH - covered - 6 };
  const hiddenWords = await page.evaluate((barBottom) => {
    const card = document.querySelector("section > div.card");
    return [...card.querySelectorAll("a, span, h1, h2, button")]
      .filter((e) => e.children.length === 0 && e.innerText.trim())
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.top < barBottom - 2;
      })
      .map((e) => {
        const r = e.getBoundingClientRect();
        return `${e.innerText.trim()}${r.bottom <= barBottom ? "" : " (cut)"}`;
      });
  }, g1.barBottom);
  let bleed = null;
  if (band.h > 8) {
    const a = await page.screenshot({ clip: { x: g1.cardX + 2, y: g1.cardTop + band.from, width: g1.cardW - 4, height: band.h } });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    const b = await page.screenshot({ clip: { x: g0.cardX + 2, y: g0.cardTop + band.from, width: g0.cardW - 4, height: band.h } });
    bleed = await pixelDiff(p.context, b, a);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  const stuck = g1.cardTop;
  const showsThrough = bleed && bleed.maxChannelDelta >= 4;
  c.item(
    "J-29",
    sticky.position !== "sticky" ? "changed" : sticky.backdropFilter === "none" && showsThrough ? "still present" : "fixed",
    `The header card is sticky, backdrop-filter ${sticky.backdropFilter}, background ${sticky.background}. Scrolled, it stops ${stuck}px from the top of the window, under the ${g1.barBottom}px top bar, which then covers its upper ${covered}px (${hiddenWords.length ? hiddenWords.map((w) => `"${w}"`).join(", ") : "nothing"}). In the part still in view, ${bleed ? `${bleed.shareOfPixelsChanged}% of pixels differ by 4 levels or more from the same part at rest (largest difference ${bleed.maxChannelDelta} of 255)` : "nothing could be compared"}: what scrolls underneath shows through faintly.`,
    { sticky, geometryAtRest: g0, geometryScrolled: g1, coveredByTopBarPx: covered, hiddenWords, bleed },
  );

  // ---- J-30: INDUCED slow run fetch, arriving by click from the list
  await page.getByRole("link", { name: "← Runs" }).first().click();
  await page.waitForSelector("table tbody tr");
  const isRunFetch = (u) => /\/api\/bridge\/runs\/(by-task\/[^/]+|\d+)$/.test(new URL(u).pathname);
  let heldRun = 0;
  await page.route(isRunFetch, async (route) => {
    heldRun++;
    await new Promise((r) => setTimeout(r, 4000));
    await route.continue().catch(() => {});
  });
  await page.locator("table tbody tr", { hasText: "report-check" }).filter({ hasText: "error" }).first().click();
  await page.getByRole("link", { name: /Open full run/ }).first().click();
  await page.waitForTimeout(1500);
  const loading = await page.evaluate(() => ({
    path: location.pathname,
    skeleton: [...document.querySelectorAll("main [aria-busy='true']")].map((e) => ({ label: e.getAttribute("aria-label"), blocks: e.querySelectorAll("*").length, h: Math.round(e.getBoundingClientRect().height) })),
    loadingWords: /Loading run…/.test(document.querySelector("main").innerText),
    emptyState: [...document.querySelectorAll("main .empty-state")].map((e) => e.innerText),
    steps: document.querySelectorAll(".rd-step-row").length,
  }));
  await lib.snap(page, record, c.dir, "09-induced-run-late-1500ms", "INDUCED: the run's own request held back 4 s; 1.5 s after Open full run");
  await page.waitForSelector(".rd-step-row", { timeout: 15000 });
  await page.unroute(isRunFetch);
  c.item(
    "J-30",
    heldRun === 0 ? "not observable" : loading.skeleton.some((s) => s.label === "Loading run") && !loading.loadingWords ? "fixed" : "still present",
    heldRun === 0
      ? "The run page made no request that could be held back."
      : `INDUCED (run request held back 4 s): the page shows a placeholder block marked aria-busy, aria-label "${loading.skeleton.map((s) => s.label).join(", ")}" (${loading.skeleton.map((s) => `${s.h}px tall`).join(", ")}); the words "Loading run…" are ${loading.loadingWords ? "there" : "not there"}; dashed boxes: ${loading.emptyState.length}.`,
    { loading, heldRun },
  );

  // =============== The run page with judge verdicts (J-33, J-34), both themes
  await J.menu(p, "Runs");
  const opened = await openRun(page, "draft-review", judged.seq);
  const judge = {};
  if (opened) {
    await page.waitForSelector(".rd-step-row", { timeout: 15000 });
    await lib.settle(page, 1000);
    for (const theme of ["dark", "paper"]) {
      const now = await J.setTheme(page, theme);
      await page.waitForTimeout(400);
      judge[now] = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const pills = [...document.querySelectorAll("main span")].filter((s) => /^judge: /.test(s.innerText.trim()) && s.children.length === 0);
        const fixes = [...document.querySelectorAll("main span")].filter((s) => s.innerText.trim() === "suggested fixes").map((s) => s.parentElement);
        const rowBg = (el) => {
          for (let n = el; n; n = n.parentElement) {
            const c = getComputedStyle(n).backgroundColor;
            if (c && !/rgba\(0, 0, 0, 0\)/.test(c)) return c;
          }
          return null;
        };
        return {
          tokens: { okBg: root.getPropertyValue("--ok-bg").trim(), warnBg: root.getPropertyValue("--warn-bg").trim(), ok: root.getPropertyValue("--ok").trim(), warn: root.getPropertyValue("--warn").trim(), border: root.getPropertyValue("--border").trim(), line2: root.getPropertyValue("--line-2").trim() },
          pills: pills.map((s) => ({ text: s.innerText.trim(), background: getComputedStyle(s).backgroundColor, color: getComputedStyle(s).color, fontSize: getComputedStyle(s).fontSize, behind: rowBg(s.parentElement) })),
          fixLists: fixes.map((d) => ({ text: d.innerText.replace(/\s+/g, " "), borderLeft: `${getComputedStyle(d).borderLeftWidth} ${getComputedStyle(d).borderLeftStyle} ${getComputedStyle(d).borderLeftColor}` })),
        };
      });
      for (const pl of judge[now].pills) pl.contrast = J.contrast(pl.color, pl.background);
      const first = page.locator("main span", { hasText: /^judge: / }).first();
      if (await first.count()) {
        await page.locator(".rd-step-row").last().scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        const steps = await page.locator(".rd-step-row").first().boundingBox();
        const last = await page.locator(".rd-step-row").last().boundingBox();
        const y0 = Math.max(steps.y, 60);
        await page.screenshot({ path: `${c.dir}/10-judge-pills-${now}-desktop.png`, clip: { x: steps.x, y: y0, width: Math.min(steps.width, 1000), height: Math.min(last.y + last.height - y0, 700) } });
      }
      await lib.snap(page, record, c.dir, `10-run-page-judge-${now}`, `the draft-review run in the ${now} theme`);
    }
    await J.setTheme(page, "dark");
  }
  const themes = Object.keys(judge);
  const lightName = themes.find((t) => t !== "dark");
  const bgOf = (theme, word) => (judge[theme]?.pills.find((x) => x.text === `judge: ${word}`) || {}).background;
  const sameInBoth = lightName && bgOf("dark", "approve") === bgOf(lightName, "approve") && bgOf("dark", "request_changes") === bgOf(lightName, "request_changes");
  c.item(
    "J-33",
    !opened || !judge.dark?.pills.length ? "not observable" : sameInBoth && !judge.dark.tokens.okBg ? "still present" : "fixed",
    opened && judge.dark?.pills.length
      ? `In the ${lightName} theme "judge: approve" is drawn ${judge[lightName].pills.find((x) => /approve/.test(x.text))?.color} on ${bgOf(lightName, "approve")} (contrast ${judge[lightName].pills.find((x) => /approve/.test(x.text))?.contrast}:1) and "judge: request_changes" ${judge[lightName].pills.find((x) => /request/.test(x.text))?.color} on ${bgOf(lightName, "request_changes")} (${judge[lightName].pills.find((x) => /request/.test(x.text))?.contrast}:1): the same dark backgrounds as in the dark theme (${bgOf("dark", "approve")}, ${bgOf("dark", "request_changes")}), on a row that is ${judge[lightName].pills[0].behind}. The page defines no --ok-bg ("${judge.dark.tokens.okBg}") and no --warn-bg ("${judge.dark.tokens.warnBg}") in either theme.`
      : "The run with judge verdicts could not be opened.",
    { judge },
  );
  const fl = judge.dark?.fixLists?.[0];
  c.item(
    "J-34",
    !fl ? "not observable" : parseFloat(fl.borderLeft) >= 2 ? "fixed" : "still present",
    fl ? `The block "${fl.text}" has a left rule of ${fl.borderLeft} (dark)${lightName && judge[lightName].fixLists[0] ? ` and ${judge[lightName].fixLists[0].borderLeft} (${lightName})` : ""}.` : "No fix list on the page.",
    { dark: judge.dark?.fixLists, light: lightName ? judge[lightName]?.fixLists : null },
  );
  await p.close();

  // =============== Phone: the same assertion-failure run as a card (J-28)
  const ph = await J.open(c, instance, base, "phone", "simple");
  await ph.page.locator("nav.mobile-bottom-nav button", { hasText: "More" }).click();
  await ph.page.waitForSelector("#mobile-more-sheet a");
  await ph.page.locator("#mobile-more-sheet a", { hasText: /^Runs$/ }).click();
  await ph.page.waitForSelector(".run-card", { timeout: 15000 });
  await lib.settle(ph.page, 800);
  const card = ph.page.locator(".run-card", { hasText: "export-contract" }).first();
  await card.scrollIntoViewIfNeeded();
  const cardAtRest = (await card.innerText()).replace(/\s+/g, " ");
  await card.tap();
  await ph.page.waitForTimeout(600);
  const pExpanded = await ph.page.evaluate(() => ({
    detail: [...document.querySelectorAll(".run-card-detail")].map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 400)),
    assertions: document.querySelectorAll(".run-card .run-expand-assertions, .run-card-detail .run-expand-assertions").length,
    wordAssertion: [...document.querySelectorAll(".run-card-detail")].some((e) => /assertion|Expected output/i.test(e.innerText)),
  }));
  await lib.snap(ph.page, ph.record, c.dir, "11-runs-list-assertion-card-expanded", "phone: More, Runs, tapped the export-contract card");
  // the same on a failed card, to see what a phone card does show
  const pill = ph.page.locator(".runs-summary-band .runs-halt-pill").first();
  let phonePill = null;
  if (await pill.count()) {
    await pill.scrollIntoViewIfNeeded();
    const band = await ph.page.locator(".runs-summary-band").first().boundingBox();
    await ph.page.screenshot({ path: `${c.dir}/12-halt-and-judge-pills-at-rest-phone.png`, clip: { x: 0, y: Math.max(0, band.y - 6), width: 390, height: Math.min(band.height + 12, 400) } });
    phonePill = await pill.evaluate(new Function(`return (${paint.toString()})`)());
  }
  await ph.close();

  c.item(
    "J-28",
    dExpanded.assertions.length > 0 && pExpanded.assertions === 0 && !pExpanded.wordAssertion ? "still present" : pExpanded.assertions > 0 || pExpanded.wordAssertion ? "fixed" : "not observable",
    `Desktop, the export-contract row expanded: "${dExpanded.assertions.join(" | ")}". Phone, the same run's card ("${cardAtRest.slice(0, 80)}") tapped open: "${pExpanded.detail.join(" | ") || "(nothing)"}" — the failed assertion is not in it.`,
    { desktop: dExpanded, phone: pExpanded, cardAtRest, phonePill },
  );

  c.save({ pills, bar, sticky, judge });
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
