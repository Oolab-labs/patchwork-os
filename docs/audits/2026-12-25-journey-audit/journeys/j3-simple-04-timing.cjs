#!/usr/bin/env node
// Journey 3, Simple menu: three timings that decide whether a person notices.
//
//  A. First paint. One request is already waiting. After sign-in, for how long
//     does the landing page say the opposite ("You're clear", "approvals: 0",
//     "Bridge offline", the long menu) before the real state shows?
//  B. The page is already open when a request arrives. How long until each
//     thing on Overview, on Butler and on the queue says so? Watched 45 s.
//  C. After the person decides in the queue, how long do the sidebar badge and
//     the bell keep saying one is pending? Watched 60 s.
//  D. Does the Simple menu survive one visit to "Activity"?
//
//   node j3-simple-04-timing.cjs <instance> <dashboard-url> [A B C D]
const path = require("node:path");
const h = require("./j3-simple-lib.cjs");

async function sample(page) {
  return page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const t = (el) => (el ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const main = q("main")?.innerText ?? "";
    return {
      path: location.pathname,
      youreClear: /You're clear/.test(main) ? t(q(".td-today-done")) ?? "You're clear" : null,
      todayTitle: t(q(".td-today-title")),
      statusline: (t(q(".td-statusline"))?.match(/(offline|bridge \S+)|approvals: \d+/g) ?? []).join(" | ") || null,
      attentionPane: t(q('section.td-pane[data-pane-index="0"]'))?.slice(0, 120) ?? null,
      offlineBanner: /Bridge offline/.test(document.body.innerText),
      sidebarLinks: document.querySelectorAll("aside.app-sidebar a.app-nav-link").length,
      toggle: t(q("button.nav-mode-toggle")),
      bellDot: vis(q("a.topbar-bell span.topbar-bell-dot")),
      bellLabel: q("a.topbar-bell")?.getAttribute("aria-label") ?? null,
      navBadge: t(q('a.app-nav-link[href$="/approvals"] span.nav-badge')),
      butlerStatus: t(q("p.butlerStatus")),
      butlerAsk: vis(q("#butler-ask")),
      queueH1: /approvals$/.test(location.pathname) ? t(q("main h1")) : null,
      queueCards: document.querySelectorAll("article.apc").length,
    };
  });
}

/** Sample every `everyMs` for `seconds`; keep each change with its time. */
async function timeline(page, seconds, everyMs, t0) {
  const out = [];
  let last = "";
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    let s;
    try {
      s = await sample(page);
    } catch {
      await page.waitForTimeout(everyMs);
      continue;
    }
    const key = JSON.stringify(s);
    if (key !== last) {
      out.push({ ms: Date.now() - t0, ...s });
      last = key;
    }
    await page.waitForTimeout(everyMs);
  }
  return out;
}

const firstWhen = (tl, pred) => {
  const hit = tl.find(pred);
  return hit ? hit.ms : null;
};

async function partA(instance, base, dir) {
  await h.seedOne(instance);
  const out = [];
  for (const size of ["desktop", "phone"]) {
    for (let run = 1; run <= 3; run++) {
      const { page, record, close } = await h.openProfile(size, { scale: size === "phone" ? 2 : 1 });
      await page.goto(base, { waitUntil: "domcontentloaded" });
      await page.getByLabel("Dashboard password").fill(h.dashboardPassword(instance));
      const t0 = Date.now();
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 });
      const landedMs = Date.now() - t0;
      const shots = [];
      // screenshots at fixed moments after landing, while the timeline samples
      const shooter = (async () => {
        for (const at of [150, 600, 1200, 2500, 5000]) {
          const wait = at - (Date.now() - t0 - landedMs);
          if (wait > 0) await page.waitForTimeout(wait);
          const f = path.join(dir, `A-first-paint-${size}-run${run}-${at}ms.png`);
          await page.screenshot({ path: f }).catch(() => {});
          shots.push(f);
        }
      })();
      const tl = await timeline(page, 9, 100, t0 + landedMs);
      await shooter;
      out.push({
        size,
        run,
        signInToLandingMs: landedMs,
        // all times below: ms after the landing page's address showed
        saidYoureClearFrom: firstWhen(tl, (s) => s.youreClear),
        saidYoureClearUntil: firstWhen(tl, (s) => !s.youreClear && tl.indexOf(s) > tl.findIndex((x) => x.youreClear)),
        youreClearWords: tl.find((s) => s.youreClear)?.youreClear ?? null,
        offlineBannerUntil: firstWhen(tl, (s) => !s.offlineBanner && tl.some((x) => x.offlineBanner && x.ms < s.ms)),
        longMenuUntil: firstWhen(tl, (s) => s.sidebarLinks > 0 && s.sidebarLinks < 15 && tl.some((x) => x.sidebarLinks >= 15 && x.ms < s.ms)),
        firstSaysApprovals1: firstWhen(tl, (s) => /approvals: 1/.test(s.statusline ?? "")),
        firstTodayTitleDecision: firstWhen(tl, (s) => /decision/.test(s.todayTitle ?? "")),
        firstBellDot: firstWhen(tl, (s) => s.bellDot),
        firstNavBadge: firstWhen(tl, (s) => s.navBadge),
        timeline: tl,
        shots,
        consoleErrors: record.consoleErrors.slice(0, 5),
      });
      await close();
    }
  }
  return out;
}

async function partB(instance, base, dir) {
  const out = [];
  for (const where of ["overview", "butler", "queue"]) {
    // empty queue first
    for (const a of h.pending(instance)) h.bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit reset between walks" });
    await h.sleep(800);
    const { context, page: first, close } = await h.openProfile("desktop");
    await h.signIn(first, base, instance);
    await h.settle(first, 2500);
    let page = first;
    if (where === "butler") {
      page = await context.newPage();
      await page.goto(base, { waitUntil: "domcontentloaded" });
      await h.settle(page, 2500);
    } else if (where === "queue") {
      await page.locator("aside.app-sidebar").getByRole("link", { name: /Approvals/ }).first().click();
      await h.settle(page, 2500);
    }
    // wait out the first poll cycles so the page is in its steady state
    await page.waitForTimeout(8000);
    const before = await sample(page);
    await page.screenshot({ path: path.join(dir, `B-${where}-before.png`) });
    const t0 = Date.now();
    await h.seedOne(instance);
    const seededMs = Date.now() - t0;
    const tl = await timeline(page, 45, 250, t0);
    await page.screenshot({ path: path.join(dir, `B-${where}-after-45s.png`) });
    out.push({
      openPage: where,
      url: page.url(),
      seedTookMs: seededMs,
      before,
      // ms after the seed command started (the request exists about 2 s before it returns)
      firstBellDot: firstWhen(tl, (s) => s.bellDot),
      firstNavBadge: firstWhen(tl, (s) => s.navBadge),
      firstStatuslineApprovals1: firstWhen(tl, (s) => /approvals: 1/.test(s.statusline ?? "")),
      firstAttentionApprove: firstWhen(tl, (s) => /Approve/.test(s.attentionPane ?? "")),
      firstTodayTitleDecision: firstWhen(tl, (s) => /decision/.test(s.todayTitle ?? "")),
      firstButlerAsk: firstWhen(tl, (s) => s.butlerAsk),
      butlerStatusAt45s: tl[tl.length - 1]?.butlerStatus ?? before.butlerStatus,
      firstQueueCard: firstWhen(tl, (s) => s.queueCards > 0),
      after45s: await sample(page),
      timeline: tl,
    });
    await close();
  }
  return out;
}

async function partC(instance, base, dir) {
  await h.seedOne(instance);
  const { page, record, close } = await h.openProfile("desktop");
  h.watchDialogs(page, record, (d) => (d.type() === "prompt" ? { accept: true, text: "not needed any more" } : { accept: true }));
  await h.signIn(page, base, instance);
  await h.settle(page, 2000);
  await page.locator("aside.app-sidebar").getByRole("link", { name: /Approvals/ }).first().click();
  await h.settle(page, 2500);
  await page.waitForTimeout(6000);
  const t0 = Date.now();
  await page.locator("article.apc button.apc-deny-btn").first().click();
  const tl = await timeline(page, 60, 250, t0);
  await page.screenshot({ path: path.join(dir, "C-queue-60s-after-reject.png") });
  const out = {
    decided: "rejected in the queue",
    queueSaysZeroAt: firstWhen(tl, (s) => /0 waiting/.test(s.queueH1 ?? "")),
    navBadgeGoneAt: firstWhen(tl, (s) => !s.navBadge && tl.some((x) => x.navBadge && x.ms < s.ms)),
    bellDotGoneAt: firstWhen(tl, (s) => !s.bellDot && tl.some((x) => x.bellDot && x.ms < s.ms)),
    bellLabelWhileStale: tl.find((s) => /0 waiting/.test(s.queueH1 ?? "") && s.bellDot)?.bellLabel ?? null,
    at60s: await sample(page),
    timeline: tl,
    dialogs: record.dialogs,
  };
  await close();
  return out;
}

async function partD(instance, base, dir) {
  const { context, page, close } = await h.openProfile("desktop");
  await h.signIn(page, base, instance);
  await h.settle(page, 2500);
  const read = async (p) =>
    p.evaluate(() => ({
      toggle: document.querySelector("button.nav-mode-toggle")?.textContent.trim() ?? null,
      sidebarLinks: document.querySelectorAll("aside.app-sidebar a.app-nav-link").length,
      cookie: (document.cookie.match(/patchwork\.navMode=([a-z]+)/) ?? [])[1] ?? null,
      storedMode: window.localStorage.getItem("patchwork.navMode"),
      patchworkKeys: Object.keys(window.localStorage).filter((k) => k.startsWith("patchwork.") || k === "pw-theme"),
      path: location.pathname,
    }));
  const out = { steps: [] };
  out.steps.push({ step: "signed in, first screen", ...(await read(page)) });
  await page.locator("aside.app-sidebar").getByRole("link", { name: /^Activity/ }).first().click();
  await h.settle(page, 2500);
  out.steps.push({ step: 'pressed "Activity" in the Simple sidebar', ...(await read(page)) });
  await page.screenshot({ path: path.join(dir, "D-1-activity-simple-menu.png") });
  await page.reload({ waitUntil: "domcontentloaded" });
  await h.settle(page, 2500);
  out.steps.push({ step: "reloaded the page", ...(await read(page)) });
  await page.screenshot({ path: path.join(dir, "D-2-after-reload.png") });
  const p2 = await context.newPage();
  await p2.goto(base, { waitUntil: "domcontentloaded" });
  await h.settle(p2, 2500);
  out.steps.push({ step: "new tab, typed the address", ...(await read(p2)) });
  await p2.screenshot({ path: path.join(dir, "D-3-new-tab.png") });
  const p3 = await context.newPage();
  await p3.goto(base, { waitUntil: "domcontentloaded" });
  await h.settle(p3, 2500);
  out.steps.push({ step: "another new tab, typed the address", ...(await read(p3)) });
  await p3.screenshot({ path: path.join(dir, "D-4-another-new-tab.png") });
  await close();
  out.menuFlipped = out.steps[0].toggle === "Simple" && out.steps.slice(2).some((s) => s.toggle === "Advanced");
  return out;
}

(async () => {
  const [instance, base, ...parts] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-simple-04-timing.cjs <instance> <dashboard-url> [A B C D]");
    process.exit(2);
  }
  const want = parts.length ? parts : ["A", "B", "C", "D"];
  const dir = h.evidenceDir(instance, "04-timing");
  const file = path.join(dir, "04-timing.json");
  let result = {};
  try {
    result = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
  } catch {
    result = {};
  }
  result.instance = instance;
  result.base = base;
  if (want.includes("A")) {
    result.A = await partA(instance, base, dir);
    for (const r of result.A) {
      console.log(
        `${instance} A ${r.size} run ${r.run}: "${r.youreClearWords}" from ${r.saidYoureClearFrom} ms until ${r.saidYoureClearUntil} ms; offline banner until ${r.offlineBannerUntil} ms; long menu until ${r.longMenuUntil} ms; first "approvals: 1" at ${r.firstSaysApprovals1} ms; bell dot ${r.firstBellDot} ms; badge ${r.firstNavBadge} ms`,
      );
    }
    h.writeResult(file, result);
  }
  if (want.includes("B")) {
    result.B = await partB(instance, base, dir);
    for (const r of result.B) {
      console.log(
        `${instance} B open page ${r.openPage}: bell dot ${r.firstBellDot} ms; sidebar badge ${r.firstNavBadge} ms; statusline ${r.firstStatuslineApprovals1} ms; attention pane ${r.firstAttentionApprove} ms; Butler ask ${r.firstButlerAsk} ms (status after 45 s: "${r.after45s.butlerStatus}"); queue card ${r.firstQueueCard} ms`,
      );
    }
    h.writeResult(file, result);
  }
  if (want.includes("C")) {
    result.C = await partC(instance, base, dir);
    console.log(
      `${instance} C after rejecting in the queue: queue says 0 waiting at ${result.C.queueSaysZeroAt} ms; sidebar badge gone at ${result.C.navBadgeGoneAt} ms; bell dot gone at ${result.C.bellDotGoneAt} ms; bell label meanwhile "${result.C.bellLabelWhileStale}"`,
    );
    h.writeResult(file, result);
  }
  if (want.includes("D")) {
    result.D = await partD(instance, base, dir);
    console.log(`${instance} D menu flipped by itself: ${result.D.menuFlipped}`);
    for (const s of result.D.steps) console.log(`   ${s.step}: toggle "${s.toggle}", ${s.sidebarLinks} links, cookie ${s.cookie}, stored ${s.storedMode}, keys ${JSON.stringify(s.patchworkKeys)}, at ${s.path}`);
    h.writeResult(file, result);
  }
})();
