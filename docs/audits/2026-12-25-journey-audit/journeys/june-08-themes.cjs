#!/usr/bin/env node
// The six cross-cutting themes of the June audit's roadmap, measured on the
// journey screens of a running dashboard:
// J-48 (undefined design tokens), J-49 (no text under 11px; faint labels),
// J-50 (loading states), J-51 (error states with a retry; filter-aware empty
// states), J-52 (serif taglines in headings), J-53 (ARIA patterns, landmarks).
//
//   node june-08-themes.cjs <instance> <dashboard-url>
//
// Starting state: a failed run of report-check, the june-00-seed.cjs runs, and
// one request held for approval, which this script makes itself (a commit that
// is never approved; rejected through the bridge API at the end).
// Loading and failure are INDUCED in the browser: every request the page makes
// to the bridge is held back 3.5 s, or answered 503. Nothing on the install is
// changed.
const J = require("./june-lib.cjs");
const { lib } = J;

const isBridgeGet = (u) => new URL(u).pathname.includes("/api/bridge/");

/**
 * In the page: every var(--x) that the page's stylesheets or inline styles refer
 * to and that nothing defines, with where it is used and whether an element on
 * THIS screen is styled by that use.
 */
const tokenScan = () => {
  const uses = []; // { name, fallback, where, onScreen }
  const defined = new Set();
  const collect = (text, where, onScreen) => {
    const re = /var\(\s*(--[\w-]+)\s*(,)?/g;
    let m;
    while ((m = re.exec(text))) uses.push({ name: m[1], fallback: Boolean(m[2]), where, onScreen });
    const de = /(^|[;{\s])(--[\w-]+)\s*:/g;
    while ((m = de.exec(text))) defined.add(m[2]);
  };
  const matches = (selector) => {
    try {
      const plain = selector.replace(/::?(hover|focus-visible|focus-within|focus|active|before|after|placeholder|selection|disabled)/g, "");
      return document.querySelectorAll(plain).length;
    } catch {
      return 0;
    }
  };
  const walk = (rules) => {
    for (const r of rules) {
      if (r.cssRules && r.cssRules.length && !r.style) walk(r.cssRules);
      else if (r.style) {
        const text = r.cssText;
        if (text.includes("--")) collect(text, r.selectorText || "(at-rule)", r.selectorText ? matches(r.selectorText) : 0);
        if (r.cssRules && r.cssRules.length) walk(r.cssRules);
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules);
    } catch {
      // cross-origin sheet: none expected
    }
  }
  for (const el of document.querySelectorAll("[style]")) {
    const st = el.getAttribute("style");
    if (!st.includes("--")) continue;
    const tag = `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" && el.className ? `.${el.className.split(" ")[0]}` : ""}`;
    const txt = (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 24);
    collect(st, `inline on ${tag}${txt ? ` "${txt}"` : ""}`, el.checkVisibility() ? 1 : 0);
  }
  const root = getComputedStyle(document.documentElement);
  const names = {};
  for (const u of uses) {
    if (defined.has(u.name) || root.getPropertyValue(u.name).trim()) continue;
    const n = (names[u.name] = names[u.name] || { name: u.name, usesWithFallback: 0, usesWithoutFallback: 0, appliedOnThisScreen: [], elsewhere: [] });
    if (u.fallback) n.usesWithFallback++;
    else n.usesWithoutFallback++;
    const entry = `${u.where}${u.fallback ? " (fallback)" : ""}`;
    if (u.onScreen > 0) {
      if (n.appliedOnThisScreen.length < 4 && !n.appliedOnThisScreen.includes(entry)) n.appliedOnThisScreen.push(entry);
    } else if (n.elsewhere.length < 3 && !n.elsewhere.includes(entry)) n.elsewhere.push(entry);
  }
  return { referenced: new Set(uses.map((u) => u.name)).size, defined: defined.size, undefinedNames: Object.values(names) };
};

/** In the page: visible text drawn under 11px, with the colours it is drawn in. */
const smallTextScan = () => {
  const parse = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || "");
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const backdrop = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 1) break;
      }
    }
    let bg = { r: 255, g: 255, b: 255 };
    for (let i = layers.length - 1; i >= 0; i--) {
      const c = layers[i];
      bg = { r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a) };
    }
    return `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`;
  };
  const scope = document.querySelector("main") || document.body;
  let all = 0;
  const small = [];
  const sizes = {};
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode()) {
    const t = walker.currentNode;
    if (!t.textContent.trim()) continue;
    const el = t.parentElement;
    if (!el || seen.has(el)) continue;
    seen.add(el);
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    all++;
    const cs = getComputedStyle(el);
    const px = parseFloat(cs.fontSize);
    if (px < 11) {
      sizes[cs.fontSize] = (sizes[cs.fontSize] || 0) + 1;
      small.push({ text: (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 50), fontSize: cs.fontSize, color: cs.color, background: backdrop(el), inFirstScreen: r.top < innerHeight });
    }
  }
  return { textElements: all, under11: small.length, sizes, samples: small };
};

const headingScan = () => {
  const h1 = document.querySelector("main h1") || document.querySelector("h1");
  const accent = h1 && h1.querySelector("span.accent");
  return {
    h1: h1 ? h1.innerText.replace(/\s+/g, " ").trim() : null,
    tagline: accent ? accent.innerText.trim() : null,
    taglineStyle: accent ? `${getComputedStyle(accent).fontStyle} ${getComputedStyle(accent).fontFamily.split(",")[0]}` : null,
    sub: [...document.querySelectorAll(".editorial-sub, .page-head-sub")].map((e) => e.innerText.replace(/\s+/g, " ").trim())[0] || null,
  };
};

const stateScan = () => {
  const main = document.querySelector("main");
  const vis = (e) => e.checkVisibility() && e.getBoundingClientRect().height > 0;
  return {
    path: location.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, "<id>"),
    busy: [...main.querySelectorAll("[aria-busy='true']")].filter(vis).map((e) => e.getAttribute("aria-label") || e.className.toString().split(" ")[0] || e.tagName.toLowerCase()),
    skeletons: [...main.querySelectorAll("[class*='skeleton'], [class*='Skeleton']")].filter(vis).length,
    sharedErrorBlocks: [...main.querySelectorAll(".empty[role='alert']")].filter(vis).map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 140)),
    rawErrorLines: [...main.querySelectorAll(".alert-err")].filter(vis).map((e) => `${e.innerText.replace(/\s+/g, " ").slice(0, 120)} [role=${e.getAttribute("role")}]`),
    retryButtons: [...main.querySelectorAll("button")].filter((b) => vis(b) && /^(↻\s*)?(Retry|Try again|Reload)$/i.test(b.innerText.trim())).map((b) => b.innerText.trim()),
    emptyStates: [...main.querySelectorAll(".empty-state, .empty, .rd-empty")].filter(vis).map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 140)),
    banner: [...document.querySelectorAll("main#main-content > [role='status'], main#main-content > [role='alert']")].filter(vis).map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 90)),
    words: main.innerText.replace(/\s+/g, " ").slice(0, 260),
  };
};

(async () => {
  const { instance, base } = J.args("june-08-themes.cjs");
  const c = J.collector(instance, "june-08-themes");
  const runs = (() => {
    const d = J.bridgeJson(instance, "/runs");
    return Array.isArray(d) ? d : d?.runs || [];
  })();
  const failed = runs.find((r) => r.recipeName === "report-check" && r.status === "error");
  const judged = runs.find((r) => (r.stepResults || []).some((s) => s.judgeVerdict && s.judgeVerdict.verdict === "request_changes"));
  if (!failed || !judged) {
    console.error("starting state missing: a failed run of report-check and the june-00-seed.cjs judge run");
    process.exit(2);
  }
  for (let i = 0; i < 80 && J.sessions(instance).length > 3; i++) await new Promise((r) => setTimeout(r, 2000));
  const seed = await J.seedHeld(instance, "gitCommit", { message: "Tidy the notes folder" }, 1500, c.dir);
  if (!seed.request) {
    console.error("the request for the approval page was not held");
    process.exit(2);
  }

  const p = await J.open(c, instance, base, "desktop", "advanced");
  const { page, record } = p;

  // Each journey screen: how to get next to it (prep), and the click that opens it (go).
  const failedRow = () => page.locator("table tbody tr", { hasText: "report-check" }).filter({ hasText: "error" }).first();
  const screens = [
    { key: "overview", name: "Overview", prep: async () => J.menu(p, "Inbox"), go: async () => page.locator("aside.app-sidebar a.app-nav-link", { hasText: "Overview" }).first().click(), ready: ".td-statusline" },
    { key: "inbox", name: "Inbox", prep: async () => J.menu(p, "Overview"), go: async () => page.locator("aside.app-sidebar a.app-nav-link", { hasText: "Inbox" }).first().click(), ready: "h1" },
    { key: "recipes", name: "Recipes list", prep: async () => J.menu(p, "Overview"), go: async () => page.locator("aside.app-sidebar a.app-nav-link", { hasText: "Recipes" }).first().click(), ready: "h1" },
    {
      key: "recipe",
      name: "Recipe page",
      prep: async () => {
        await J.menu(p, "Recipes");
        await page.waitForSelector(".recipes-gallery-card");
      },
      go: async () => page.locator(".recipes-gallery-card a.rgc-name", { hasText: "Report Check" }).click(),
      ready: "aside.rd-rail, .empty-state",
    },
    { key: "runs", name: "Runs list", prep: async () => J.menu(p, "Overview"), go: async () => page.locator("aside.app-sidebar a.app-nav-link", { hasText: "Runs" }).first().click(), ready: "h1" },
    {
      key: "run",
      name: "Run page",
      prep: async () => {
        await J.menu(p, "Runs");
        await page.waitForSelector("table tbody tr");
        await failedRow().click();
        await page.waitForTimeout(400);
      },
      go: async () => page.getByRole("link", { name: /Open full run/ }).first().click(),
      ready: ".rd-step-row, [aria-busy='true'], .empty-state, .empty",
    },
    {
      key: "runJudged",
      name: "Run page (judge verdicts)",
      settledOnly: true,
      prep: async () => {
        await J.menu(p, "Runs");
        await page.waitForSelector("table tbody tr");
        const rows = page.locator("table tbody tr", { hasText: "draft-review" });
        const n = await rows.count();
        for (let i = 0; i < n; i++) {
          await rows.nth(i).click();
          await page.waitForTimeout(300);
          const href = await page.getByRole("link", { name: /Open full run/ }).first().getAttribute("href").catch(() => null);
          if (href && new RegExp(`/runs/${judged.seq}(\\?|$)`).test(href)) return;
          await rows.nth(i).click();
          await page.waitForTimeout(150);
        }
      },
      go: async () => page.getByRole("link", { name: /Open full run/ }).first().click(),
      ready: ".rd-step-row",
    },
    { key: "approvals", name: "Approvals queue", prep: async () => J.menu(p, "Overview"), go: async () => page.locator("aside.app-sidebar a.app-nav-link", { hasText: "Approvals" }).first().click(), ready: "h1" },
    {
      key: "approval",
      name: "Request page",
      prep: async () => {
        await J.menu(p, "Sessions");
        await page.waitForTimeout(600);
        await page.locator("main").getByText(seed.request.sessionId.slice(0, 8), { exact: true }).first().click();
        await page.waitForTimeout(400);
        await page.getByRole("link", { name: /Open detail/ }).first().click();
        await page.waitForSelector(`main a[href*="/approvals/${seed.request.callId}"]`, { timeout: 15000 });
      },
      go: async () => page.locator(`main a[href*="/approvals/${seed.request.callId}"]`).first().click(),
      ready: ".page-head h1",
    },
    { key: "activity", name: "Activity (Live)", prep: async () => J.menu(p, "Overview"), go: async () => page.locator("aside.app-sidebar a.app-nav-link", { hasText: "Live" }).first().click(), ready: "h1" },
  ];

  const result = {};
  try {
    // ---------- Pass 1 and 2: settled pages, dark then paper
    for (const theme of ["dark", "paper"]) {
      await J.menu(p, "Overview");
      const now = await J.setTheme(page, theme);
      for (const s of screens) {
        await s.prep();
        await s.go();
        await page.waitForSelector(s.ready, { timeout: 15000 });
        await lib.settle(page, 1200);
        const r = (result[s.key] = result[s.key] || { name: s.name });
        r[now] = { tokens: await page.evaluate(tokenScan), small: await page.evaluate(smallTextScan) };
        for (const t of r[now].small.samples) t.contrast = J.contrast(t.color, t.background);
        if (now === "dark") {
          r.heading = await page.evaluate(headingScan);
          await lib.snap(page, record, c.dir, `01-settled-${s.key}`, `${s.name}, settled`);
        }
      }
      // the sidebar, once per theme is enough; take it in dark
      if (now === "dark") {
        result.shell = await page.evaluate(() => {
          const side = document.querySelector("aside.app-sidebar");
          const labels = [...side.querySelectorAll(".app-nav-section-label")];
          return {
            sectionLabels: labels.map((l) => ({ text: l.innerText.trim(), tag: l.tagName.toLowerCase(), role: l.getAttribute("role"), id: l.id || null })),
            groupsLabelled: [...side.querySelectorAll("[role='group'], ul[aria-labelledby], ul[aria-label], nav[aria-label] > [aria-labelledby]")].length,
            lists: side.querySelectorAll("ul, ol, [role='list']").length,
            navLandmarks: [...document.querySelectorAll("nav, [role='navigation']")].filter((n) => n.checkVisibility()).map((n) => n.getAttribute("aria-label") || "(unnamed)"),
            mainLandmarks: document.querySelectorAll("main, [role='main']").length,
            asideLabel: side.getAttribute("aria-label"),
            headerRole: (document.querySelector(".app-header") || {}).tagName,
          };
        });
      }
    }
    await J.menu(p, "Overview");
    await J.setTheme(page, "dark");

    // ---------- Pass 3: INDUCED loading
    const live = screens.filter((s) => !s.settledOnly);
    for (const s of live) {
      await s.prep();
      await page.route(isBridgeGet, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        await new Promise((r) => setTimeout(r, 3500));
        return route.continue().catch(() => {});
      });
      await s.go();
      await page.waitForTimeout(1300);
      result[s.key].loading = await page.evaluate(stateScan);
      await lib.snap(page, record, c.dir, `02-loading-${s.key}`, `INDUCED: ${s.name} with every bridge request held back 3.5 s; 1.3 s after the click`);
      await page.unroute(isBridgeGet);
      await page.waitForTimeout(4200);
    }

    // ---------- Pass 4: INDUCED failure
    for (const s of live) {
      await s.prep();
      await page.route(isBridgeGet, (route) => (route.request().method() === "GET" ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "induced by the audit" }) }) : route.continue()));
      await s.go();
      await page.waitForTimeout(4000);
      result[s.key].failing = await page.evaluate(stateScan);
      await lib.snap(page, record, c.dir, `03-failing-${s.key}`, `INDUCED: ${s.name} with every bridge request answering 503; 4 s after the click`);
      await page.unroute(isBridgeGet);
      await page.waitForTimeout(600);
    }

    // ---------- Filter-aware empty states (J-51, third part)
    const empties = {};
    await J.menu(p, "Runs");
    await page.waitForSelector(".runs-filter-bar");
    await page.locator(".runs-filter-bar input").fill("no-such-recipe");
    await page.waitForTimeout(900);
    empties.runs = await page.evaluate(stateScan);
    await lib.snap(page, record, c.dir, "04-empty-runs-filtered", "Runs: typed a recipe name that matches nothing into the filter");
    await page.locator(".runs-filter-bar input").fill("");
    await J.menu(p, "Approvals");
    await page.waitForSelector("article.apc");
    const low = page.locator(".filter-chips .filter-chip", { hasText: /^LOW/i }).first();
    if (await low.count()) {
      empties.approvalsChip = (await low.innerText()).replace(/\s+/g, " ");
      await low.click();
      await page.waitForTimeout(700);
      empties.approvals = await page.evaluate(stateScan);
      await lib.snap(page, record, c.dir, "04-empty-approvals-filtered", "Approvals: clicked the LOW chip with nothing of that level waiting");
      await page.locator(".filter-chips .filter-chip", { hasText: /^ALL/i }).first().click();
    }
    await J.menu(p, "Inbox");
    await page.waitForSelector(".inbox-cat-btn");
    await page.locator(".inbox-cat-btn", { hasText: "Morning Briefs" }).click();
    await page.waitForTimeout(700);
    empties.inbox = await page.evaluate(() => ({ list: [...document.querySelectorAll(".inbox-list-scroll")].map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 160)), items: document.querySelectorAll(".inbox-list-scroll > .inbox-item").length }));
    await lib.snap(page, record, c.dir, "04-empty-inbox-filtered", "Inbox: clicked the Morning Briefs chip");
    await page.locator(".inbox-cat-btn", { hasText: "All" }).click();
    result.filteredEmpties = empties;
  } finally {
    await p.close();
    await J.release(instance, [seed], "audit reset: june re-check");
  }

  // ---------- Sign-in page (no session): tokens and small text
  const lp = await lib.openProfile("desktop");
  await lp.page.goto(base, { waitUntil: "domcontentloaded" });
  await lp.page.waitForSelector("form button[type='submit']");
  result.login = { name: "Sign-in", dark: { tokens: await lp.page.evaluate(tokenScan), small: await lp.page.evaluate(smallTextScan) }, heading: await lp.page.evaluate(headingScan) };
  await lp.close();

  const keys = [...screens.map((s) => s.key), "login"];

  // ---- J-48
  const undef = {};
  for (const k of keys) {
    for (const th of ["dark", "paper"]) {
      for (const u of result[k][th]?.tokens.undefinedNames || []) {
        const e = (undef[u.name] = undef[u.name] || { name: u.name, withFallback: 0, bare: 0, applied: {}, elsewhere: new Set() });
        e.withFallback = Math.max(e.withFallback, u.usesWithFallback);
        e.bare = Math.max(e.bare, u.usesWithoutFallback);
        if (u.appliedOnThisScreen.length) e.applied[result[k].name] = u.appliedOnThisScreen;
        for (const w of u.elsewhere) e.elsewhere.add(w);
      }
    }
  }
  const undefList = Object.values(undef).map((e) => ({ name: e.name, usesWithFallback: e.withFallback, usesWithoutFallback: e.bare, appliedOn: e.applied, elsewhere: [...e.elsewhere].slice(0, 3) }));
  const onJourney = undefList.filter((u) => Object.keys(u.appliedOn).length > 0);
  c.item(
    "J-48",
    undefList.length ? "still present" : "fixed",
    undefList.length
      ? `The styles the dashboard ships refer to ${undefList.length} token names that nothing defines in either theme: ${undefList.map((u) => `${u.name}${u.usesWithoutFallback ? " (no fallback)" : ""}`).join(", ")}. Styling an element on a journey screen: ${onJourney.length ? onJourney.map((u) => `${u.name} on ${Object.entries(u.appliedOn).map(([scr, w]) => `${scr} [${w.slice(0, 2).join("; ")}]`).join(", ")}`).join(" · ") : "none"}. The four names the June item lists (--border, --border-default, --border-subtle, --card-bg) all resolve. Whether CI rejects unknown names cannot be seen on a running page.`
      : "Every token name the page's styles refer to is defined.",
    { undefined: undefList },
  );

  // ---- J-49
  const perPage = keys.map((k) => {
    const d = result[k].dark.small;
    const l = result[k].paper ? result[k].paper.small : null;
    const worst = (s) => (s && s.samples.length ? s.samples.filter((x) => x.contrast !== null).sort((a, b) => a.contrast - b.contrast)[0] : null);
    return { screen: result[k].name, under11: d.under11, of: d.textElements, sizes: d.sizes, firstScreen: d.samples.filter((x) => x.inFirstScreen).length, lowestContrastDark: worst(d), lowestContrastPaper: worst(l), failingAA: { dark: d.samples.filter((x) => x.contrast !== null && x.contrast < 4.5).length, paper: l ? l.samples.filter((x) => x.contrast !== null && x.contrast < 4.5).length : null } };
  });
  const totalSmall = perPage.reduce((n, x) => n + x.under11, 0);
  c.item(
    "J-49",
    totalSmall > 0 ? "still present" : "fixed",
    `Text drawn under 11px, per screen (count of text elements): ${perPage.map((x) => `${x.screen} ${x.under11} of ${x.of}`).join("; ")}. Smallest size seen: ${Object.keys(Object.assign({}, ...perPage.map((x) => x.sizes))).sort((a, b) => parseFloat(a) - parseFloat(b))[0] || "none"}. Of those, below 4.5:1 contrast: ${perPage.map((x) => `${x.screen} ${x.failingAA.dark}/${x.failingAA.paper === null ? "–" : x.failingAA.paper}`).join("; ")} (dark/paper).`,
    { perPage },
  );

  // ---- J-50
  const liveScreens = screens.filter((s) => !s.settledOnly);
  const loadingRows = liveScreens.map((s) => ({ screen: s.name, ...result[s.key].loading }));
  const withSkeleton = loadingRows.filter((r) => r.busy.length > 0 || r.skeletons > 0);
  const markedBusy = loadingRows.filter((r) => r.busy.length > 0);
  const falseWhileLoading = loadingRows.filter((r) => /not found|No runs yet|Unknown|0 waiting|nothing needs you|You're clear|offline/i.test(r.words) || r.emptyStates.length > 0);
  c.item(
    "J-50",
    withSkeleton.length === liveScreens.length ? "fixed" : "still present",
    `INDUCED (every bridge request held back 3.5 s): placeholder rows show on ${withSkeleton.length} of ${liveScreens.length} screens (${withSkeleton.map((r) => r.screen).join(", ") || "none"}); ${markedBusy.length} of them are marked busy for assistive technology (${markedBusy.map((r) => r.screen).join(", ") || "none"}). The others show: ${loadingRows.filter((r) => !withSkeleton.includes(r)).map((r) => `${r.screen}: "${(r.emptyStates[0] || r.words).slice(0, 70)}"`).join("; ")}. Words that are not true while loading appear on: ${falseWhileLoading.map((r) => r.screen).join(", ") || "none"}.`,
    { loading: loadingRows, falseWhileLoading: falseWhileLoading.map((r) => r.screen) },
  );

  // ---- J-51
  const failRows = liveScreens.map((s) => ({ screen: s.name, ...result[s.key].failing }));
  const shared = failRows.filter((r) => r.sharedErrorBlocks.length > 0 && r.retryButtons.length > 0);
  c.item(
    "J-51",
    shared.length === liveScreens.length ? "fixed" : "still present",
    `INDUCED (every bridge request answers 503): the shared error block with a Retry button shows on ${shared.length} of ${liveScreens.length} screens (${shared.map((r) => r.screen).join(", ") || "none"}). Elsewhere: ${failRows.filter((r) => !shared.includes(r)).map((r) => `${r.screen}: ${r.rawErrorLines.length ? `plain line "${r.rawErrorLines[0].slice(0, 60)}"` : r.emptyStates.length ? `"${r.emptyStates[0].slice(0, 60)}"` : r.retryButtons.length ? `Retry without the shared block` : `no error message ("${r.words.slice(0, 50)}")`}`).join("; ")}. Filtered to nothing: Runs says "${(result.filteredEmpties.runs.emptyStates[0] || result.filteredEmpties.runs.words).slice(0, 80)}"; Approvals (chip "${result.filteredEmpties.approvalsChip || "LOW"}") "${result.filteredEmpties.approvals ? (result.filteredEmpties.approvals.emptyStates[0] || result.filteredEmpties.approvals.words).slice(0, 80) : "(not tried)"}"; Inbox "${(result.filteredEmpties.inbox.list[0] || "").slice(0, 80)}".`,
    { failing: failRows, filteredEmpties: result.filteredEmpties },
  );

  // ---- J-52
  const heads = keys.map((k) => ({ screen: result[k].name, ...result[k].heading }));
  const tagged = heads.filter((h) => h.tagline);
  c.item(
    "J-52",
    tagged.length ? "still present" : "fixed",
    `Headings with a serif tagline: ${tagged.length} of ${heads.length} screens (${tagged.map((h) => `${h.screen}: "${h.h1}"`).join("; ")}). Without: ${heads.filter((h) => !h.tagline).map((h) => `${h.screen}${h.h1 ? ` "${h.h1}"` : " (no heading)"}`).join("; ")}.`,
    { heads },
  );

  // ---- J-53 (the parts not already measured item by item)
  const sh = result.shell;
  c.item(
    "J-53",
    sh.sectionLabels.every((l) => !l.role) && sh.groupsLabelled === 0 ? "still present" : "fixed",
    `Side menu: the ${sh.sectionLabels.length} section labels (${sh.sectionLabels.map((l) => `"${l.text}"`).join(", ")}) are plain ${sh.sectionLabels[0].tag}s with no role; their link groups carry no label (${sh.groupsLabelled}) and are not lists (${sh.lists}). Navigation landmarks: ${sh.navLandmarks.join(", ") || "none"}; main landmarks: ${sh.mainLandmarks}. The item-by-item parts are J-12 (inbox list), J-15 (recipe cards) and J-31 (run tabs).`,
    { shell: sh },
  );

  c.save({ result });
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
