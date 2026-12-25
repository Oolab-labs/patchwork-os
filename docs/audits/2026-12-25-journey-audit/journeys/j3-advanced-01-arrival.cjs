#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900.
// Criterion (a) and (b): the operator is on another page when a request arrives.
// What changes on that page, how soon, and how many clicks to the request?
//
//   node j3-advanced-01-arrival.cjs <instance> <dashboard-url> [Recipes|Runs|Overview] [nav|bell]
//
// The page is opened from the sidebar and left idle before the agent asks, so
// the page is in the state a person who has been sitting on it would have.
// The request is left waiting for the next script (02-decide).
// AUDIT_IDLE_MS (default 35000) and AUDIT_WATCH_MS (default 60000) set the waits.
const path = require("node:path");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

(async () => {
  const [instance, base, pageLabel = "Recipes", via = "nav"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-01-arrival.cjs <instance> <dashboard-url> [Recipes|Runs|Overview] [nav|bell]");
    process.exit(2);
  }
  const idleMs = Number(process.env.AUDIT_IDLE_MS ?? "35000");
  const watchMs = Number(process.env.AUDIT_WATCH_MS ?? "60000");
  const walk = `01-arrival-${pageLabel.toLowerCase()}`;
  const dir = c.evidenceDir(instance, walk);
  const { page, context, record, close } = await c.openOperator(dir, walk);
  await c.watchOutOfPageAlerts(context);
  const result = { instance, base, pageLabel, via, startedAt: new Date().toISOString() };

  // The dashboard's own requests for the pending list: this is how often the page looks.
  const polls = [];
  page.on("request", (r) => {
    const u = r.url();
    if (/\/api\/bridge\/approvals(\?|$)/.test(u)) polls.push({ at: Date.now(), kind: "list" });
    else if (/\/api\/bridge\/(approvals\/)?stream/.test(u)) polls.push({ at: Date.now(), kind: `stream ${u.split("/api/bridge/")[1]}` });
  });

  if (c.pendingFromBridge(instance).length > 0) {
    console.error("a request is already waiting on this instance; decide it first (02-decide) so the arrival is a real arrival");
    await close();
    process.exit(2);
  }

  await lib.signIn(page, base, instance);
  await lib.settle(page);
  result.menu = await c.menuState(page);
  result.fullMenuShowing =
    result.menu.toggleText === "Advanced" && result.menu.links.includes("Traces") && result.menu.links.includes("Runs");
  await lib.snap(page, record, dir, "00-signed-in", "signed in; the sidebar is the Advanced menu");

  if (pageLabel !== "Overview") {
    await c.click(
      page,
      record,
      page.locator("aside.app-sidebar a.app-nav-link", { hasText: new RegExp(`^\\s*${pageLabel}\\s*$`) }),
      `sidebar link "${pageLabel}"`,
    );
  }
  await lib.settle(page);
  result.operatorPageUrl = page.url();
  await page.waitForTimeout(idleMs);
  result.before = await c.signals(page);
  await lib.snap(page, record, dir, "01-idle-before", `on ${pageLabel}, idle for ${idleMs} ms, nothing waiting`);
  result.pollsWhileIdle = polls.filter((p) => p.kind === "list").map((p) => p.at);

  // The agent asks.
  const clicksBeforeSeed = record.clicks.length;
  const seed = c.seedApproval(instance);
  if (!seed.request) {
    console.error("the bridge did not hold a request after seeding:", seed.seedOutput);
    await close();
    process.exit(1);
  }
  result.request = seed.request;
  const t0 = seed.request.requestedAt;
  result.requestedAt = new Date(t0).toISOString();

  // Watch the idle page. Nothing is clicked, moved or typed.
  const firstChange = {};
  const samples = [];
  const shotsAt = [3000, 10000, 20000, 40000, watchMs - 500];
  // On Overview the page body carries a ticking clock, so its own count and row are watched instead.
  const keys =
    pageLabel === "Overview"
      ? ["badgeText", "badgeAria", "bellAria", "bellTitle", "bellDot", "title", "icon", "header", "overviewApprovals", "overviewDecisionRows"]
      : ["badgeText", "badgeAria", "bellAria", "bellTitle", "bellDot", "title", "icon", "header", "mainText"];
  const start = Date.now();
  while (Date.now() - start < watchMs) {
    const s = await c.signals(page);
    for (const k of keys) {
      if (firstChange[k] === undefined && JSON.stringify(s[k]) !== JSON.stringify(result.before[k])) {
        firstChange[k] = { afterRequestMs: s.at - t0, from: result.before[k], to: s[k] };
        if (k === "mainText" || k === "header") {
          firstChange[k].from = String(result.before[k]).slice(0, 200);
          firstChange[k].to = String(s[k]).slice(0, 200);
        }
      }
    }
    if (s.toasts.length && firstChange.toast === undefined) firstChange.toast = { afterRequestMs: s.at - t0, text: s.toasts };
    if (s.notifications.length && firstChange.notification === undefined)
      firstChange.notification = { afterRequestMs: s.at - t0, calls: s.notifications };
    if (s.sounds.length && firstChange.sound === undefined) firstChange.sound = { afterRequestMs: s.at - t0, calls: s.sounds };
    samples.push({ ms: s.at - t0, badge: s.badgeText, bellDot: s.bellDot, title: s.title });
    if (shotsAt.length && Date.now() - start >= shotsAt[0]) {
      const ms = shotsAt.shift();
      await lib.snap(page, record, dir, `02-watch-${String(Math.round(ms / 1000)).padStart(2, "0")}s`, `idle on ${pageLabel}, about ${Math.round(ms / 1000)} s after the agent asked`);
    }
    await page.waitForTimeout(250);
  }
  result.watchedMs = watchMs;
  result.firstChange = firstChange;
  result.after = await c.signals(page);
  result.after.mainText = result.after.mainText.slice(0, 600);
  result.before.mainText = result.before.mainText.slice(0, 600);
  result.clicksDuringWatch = record.clicks.length - clicksBeforeSeed;
  result.pollGapsMs = polls
    .filter((p) => p.kind === "list")
    .map((p, i, a) => (i ? p.at - a[i - 1].at : null))
    .filter((x) => x !== null);
  result.streams = [...new Set(polls.filter((p) => p.kind !== "list").map((p) => p.kind))];
  result.firstPollAfterRequestMs = (polls.find((p) => p.kind === "list" && p.at >= t0) || {}).at - t0 || null;

  // Close-ups, so the size of each signal can be judged by eye.
  await page.screenshot({ path: path.join(dir, "03-closeup-sidebar-desktop.png"), clip: { x: 0, y: 360, width: 240, height: 140 } });
  await page.screenshot({ path: path.join(dir, "03-closeup-topbar-desktop.png"), clip: { x: 1020, y: 0, width: 420, height: 56 } });
  result.badgeBox = await page.evaluate(() => {
    const b = document.querySelector("aside.app-sidebar a.app-nav-link .nav-badge");
    const d = document.querySelector("a.topbar-bell .topbar-bell-dot");
    const box = (e) => {
      if (!e) return null;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), bg: s.backgroundColor, color: s.color, font: s.fontSize };
    };
    return { badge: box(b), dot: box(d) };
  });

  // Reach the request.
  const clicksBeforeReach = record.clicks.length;
  if (via === "bell") {
    await c.click(page, record, page.locator("a.topbar-bell"), `top-bar bell ("${result.after.bellAria}")`);
  } else {
    await c.click(
      page,
      record,
      page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Approvals/ }),
      `sidebar link "${result.after.navText}"`,
    );
  }
  await page.waitForURL(/\/approvals/, { timeout: 15000 });
  await page.locator("article.apc").first().waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
  await lib.settle(page);
  result.clicksToReach = record.clicks.length - clicksBeforeReach;
  result.queueUrl = page.url();
  await lib.snap(page, record, dir, "04-queue", `clicked ${via === "bell" ? "the bell" : "Approvals in the sidebar"}; the queue page`);
  result.queue = await page.evaluate(() => {
    const txt = (el) => (el ? el.innerText.trim() : null);
    return {
      h1: txt(document.querySelector("h1")),
      sub: txt(document.querySelector(".editorial-sub")),
      cards: [...document.querySelectorAll("article.apc")].map((a) => ({
        text: txt(a),
        linksToDetail: [...a.querySelectorAll("a[href]")].map((l) => ({ text: txt(l), href: l.getAttribute("href") })),
      })),
    };
  });
  result.cardControls = await c.controls(page, "article.apc");
  result.detailLinksAnywhereOnQueuePage = await page.evaluate((id) =>
    [...document.querySelectorAll("a[href]")]
      .filter((a) => a.getAttribute("href").includes(id))
      .map((a) => ({ text: a.innerText.trim(), href: a.getAttribute("href") })),
  seed.request.callId);

  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();

  const fc = result.firstChange;
  const say = (k) => (fc[k] ? `${fc[k].afterRequestMs} ms` : `no change in ${watchMs} ms`);
  console.log(`[${instance}] full Advanced menu showing: ${result.fullMenuShowing} (toggle reads "${result.menu.toggleText}", ${result.menu.links.length} links)`);
  const body = pageLabel === "Overview" ? `Overview's own "approvals:" count: ${say("overviewApprovals")}; Overview's decision row: ${say("overviewDecisionRows")}` : `page body: ${say("mainText")}`;
  console.log(`[${instance}] on ${pageLabel} when the agent asked. Sidebar badge: ${say("badgeText")}; bell dot: ${say("bellDot")}; bell label: ${say("bellAria")}; tab title: ${say("title")}; ${body}; top bar: ${say("header")}; toast: ${say("toast")}; desktop notification: ${say("notification")}; sound: ${say("sound")}`);
  console.log(`[${instance}] pending-list polls while watching: gaps ${JSON.stringify(result.pollGapsMs)} ms; streams ${JSON.stringify(result.streams)}`);
  console.log(`[${instance}] clicks from ${pageLabel} to the queue card: ${result.clicksToReach}; links to the request's own page on the card: ${result.queue.cards[0] ? result.queue.cards[0].linksToDetail.length : "no card"}; anywhere on the queue page: ${result.detailLinksAnywhereOnQueuePage.length}`);
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
