#!/usr/bin/env node
// Journey 3, Simple menu, criteria (a) and (b).
//
// One request is waiting. A newcomer opens the dashboard in a fresh browser
// profile and signs in. What on the FIRST screen says something is waiting,
// where is it, how large, in what words? Then the same person comes back later
// (a new tab in the same profile, address typed or bookmarked) and we ask the
// same of the screen they land on that time. Then: how many clicks or taps from
// each first screen to the request, using only what is visible.
//
//   node j3-simple-01-notice.cjs <instance> <dashboard-url>
//
// Writes screenshots, traces and 01-notice.json under
// $AUDIT_ROOT/evidence/j3-simple/<instance>/01-notice/.
const path = require("node:path");
const h = require("./j3-simple-lib.cjs");

const KNOWN = {
  bellDot: "a.topbar-bell span.topbar-bell-dot",
  bell: "a.topbar-bell",
  sidebarBadge: 'a.app-nav-link[href$="/approvals"] span.nav-badge',
  statusline: ".td-statusline",
  attentionPane: 'section.td-pane[data-pane-index="0"]',
  todayDecisions: ".td-today-row",
  butlerStatus: "p.butlerStatus",
  butlerAsk: "#butler-ask",
  bottomNav: "nav.mobile-bottom-nav",
};

async function knownState(page) {
  const out = {};
  for (const [k, sel] of Object.entries(KNOWN)) {
    const loc = page.locator(sel);
    const n = await loc.count();
    if (n === 0) {
      out[k] = { present: false };
      continue;
    }
    const first = loc.first();
    const visible = await first.isVisible().catch(() => false);
    out[k] = {
      present: true,
      visible,
      box: visible ? await h.boxOf(loc) : null,
      text: visible ? (await first.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 400) : undefined,
      ariaLabel: (await first.getAttribute("aria-label").catch(() => null)) ?? undefined,
      title: (await first.getAttribute("title").catch(() => null)) ?? undefined,
    };
  }
  out.menu = await page.evaluate(() => {
    const t = document.querySelector("button.nav-mode-toggle");
    const links = Array.from(document.querySelectorAll("aside.app-sidebar a.app-nav-link"));
    const visibleLinks = links.filter((a) => {
      const r = a.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > 0 && r.left < window.innerWidth;
    });
    return {
      toggleText: t ? t.textContent.trim() : null,
      toggleVisible: t ? getComputedStyle(t).display !== "none" && t.getBoundingClientRect().width > 0 : false,
      sidebarLinks: links.map((a) => a.textContent.replace(/\s+/g, " ").trim()),
      sidebarLinksOnScreen: visibleLinks.length,
      bottomTabs: Array.from(document.querySelectorAll("nav.mobile-bottom-nav .mobile-bottom-nav-item"))
        .filter((a) => a.getBoundingClientRect().width > 0)
        .map((a) => a.textContent.replace(/\s+/g, " ").trim()),
      cookieNavMode: (document.cookie.match(/patchwork\.navMode=([a-z]+)/) ?? [])[1] ?? null,
      storedNavMode: window.localStorage.getItem("patchwork.navMode"),
      title: document.title,
      h1: Array.from(document.querySelectorAll("h1")).map((x) => x.innerText.trim()),
    };
  });
  out.requestOnScreen = await requestOnScreen(page);
  return out;
}

/** Is the request itself (its tool, its target, its decision buttons) on this screen, and inside the viewport? */
async function requestOnScreen(page) {
  return page.evaluate(() => {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const inView = (r) => r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw;
    const where = (needle) => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const hits = [];
      while (w.nextNode()) {
        const n = w.currentNode;
        if (!n.textContent.includes(needle)) continue;
        const el = n.parentElement;
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        hits.push({
          in: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`,
          text: el.innerText.replace(/\s+/g, " ").slice(0, 160),
          y: Math.round(r.top),
          fontPx: Number.parseFloat(getComputedStyle(el).fontSize),
          inViewport: inView(r),
        });
      }
      return hits;
    };
    return {
      tool: where("deleteFile"),
      target: where("old-draft.md"),
      decisionButtons: Array.from(document.querySelectorAll("button"))
        .map((b) => ({ b, r: b.getBoundingClientRect() }))
        .filter(({ b, r }) => r.width > 0 && /approve|deny|reject|go ahead|leave it/i.test(b.textContent))
        .map(({ b, r }) => ({
          text: b.textContent.replace(/\s+/g, " ").trim(),
          disabled: b.disabled,
          box: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
          inViewport: inView(r),
        })),
    };
  });
}

/** Watch one screen for up to `seconds` and note when each known signal first shows. */
async function watchSignals(page, seconds) {
  const firstSeen = {};
  const started = Date.now();
  while (Date.now() - started < seconds * 1000) {
    const t = Math.round((Date.now() - started) / 100) / 10;
    const s = await page.evaluate((KNOWN) => {
      const vis = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
      };
      const text = (sel) => (document.querySelector(sel)?.textContent ?? "").replace(/\s+/g, " ").trim();
      return {
        bellDot: vis(KNOWN.bellDot),
        sidebarBadge: vis(KNOWN.sidebarBadge),
        statuslineApprovals: (text(KNOWN.statusline).match(/approvals: \d+/) ?? [null])[0],
        attentionHasApprove: Array.from(document.querySelectorAll(`${KNOWN.attentionPane} button`)).some((b) => /Approve/.test(b.textContent)),
        todayRow: vis(KNOWN.todayDecisions),
        butlerStatus: text(KNOWN.butlerStatus) || null,
        butlerAsk: vis(KNOWN.butlerAsk),
      };
    }, KNOWN);
    for (const [k, v] of Object.entries(s)) {
      if (v && v !== "approvals: 0" && firstSeen[k] === undefined) firstSeen[k] = { atSeconds: t, value: v };
    }
    await page.waitForTimeout(1000);
  }
  return { watchedSeconds: seconds, firstSeen };
}

async function walk(instance, base, size, dir) {
  const { context, page, record, close } = await h.openProfile(size, {
    trace: path.join(dir, `01-notice-${size}.trace.zip`),
    scale: size === "phone" ? 2 : 1,
  });
  const out = { size, record };
  try {
    // ---- first visit: sign in, and judge the first screen that follows
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await h.snap(page, record, dir, "a0-login", "typed the dashboard address in a fresh profile");
    const signedInAt = Date.now();
    await h.signIn(page, base, instance);
    out.firstVisit = { landedOn: page.url() };
    await h.snap(page, record, dir, "a1-first-paint", "signed in; first paint of the landing page");
    out.firstVisit.firstPaint = await knownState(page);
    await h.settle(page);
    out.firstVisit.settledAfterMs = Date.now() - signedInAt;
    await h.snap(page, record, dir, "a2-first-screen", "the first screen, settled, not scrolled");
    out.firstVisit.settled = await knownState(page);
    out.firstVisit.signals = await h.waitingSignals(page);
    out.firstVisit.timeline = await watchSignals(page, 42);
    await h.snap(page, record, dir, "a3-first-screen-after-42s", "same screen 42 s later, not scrolled");
    out.firstVisit.after42s = await knownState(page);
    out.firstVisit.signalsAfter42s = await h.waitingSignals(page);
    await page.screenshot({ path: path.join(dir, `a4-first-screen-fullpage-${size}.png`), fullPage: true });

    // ---- second fresh visit, same profile: a new tab, address typed again
    const page2 = await context.newPage();
    await page2.goto(base, { waitUntil: "domcontentloaded" });
    out.secondVisit = { landedOn: page2.url() };
    await h.snap(page2, record, dir, "b1-second-first-paint", "new tab in the same profile, same address; first paint");
    out.secondVisit.firstPaint = await knownState(page2);
    await h.settle(page2);
    out.secondVisit.landedOnSettled = page2.url();
    await h.snap(page2, record, dir, "b2-second-screen", "second visit, settled, not scrolled");
    out.secondVisit.settled = await knownState(page2);
    out.secondVisit.signals = await h.waitingSignals(page2);
    out.secondVisit.timeline = await watchSignals(page2, 42);
    await h.snap(page2, record, dir, "b3-second-screen-after-42s", "same screen 42 s later, not scrolled");
    out.secondVisit.after42s = await knownState(page2);
    await page2.screenshot({ path: path.join(dir, `b4-second-screen-fullpage-${size}.png`), fullPage: true });

    // ---- criterion (b): routes from each first screen to the request, visible controls only.
    // Each route starts in a new tab at the typed address (which now lands on the
    // second-visit page). For a route that starts on Overview the person first
    // presses the visible "Overview" link; that press is setup and is not counted.
    out.routes = [];
    const nav = (p) =>
      size === "desktop" ? p.locator("aside.app-sidebar") : p.locator("nav.mobile-bottom-nav");
    const tryRoute = async (name, from, clickFn) => {
      const p = await context.newPage();
      const r = { name, from, clicks: 0, steps: [] };
      try {
        await p.goto(base, { waitUntil: "domcontentloaded" });
        await h.settle(p);
        if (from === "overview" && !/\/dashboard\/?$/.test(new URL(p.url()).pathname)) {
          await nav(p).getByRole("link", { name: /^Overview/ }).first().click();
          await h.settle(p);
        }
        r.startUrl = p.url();
        await clickFn(p, r);
        await h.settle(p);
        r.endUrl = p.url();
        r.requestOnScreen = await requestOnScreen(p);
        const shot = path.join(dir, `c-route-${name}-${size}.png`);
        await p.screenshot({ path: shot });
        r.screenshot = shot;
      } catch (e) {
        r.error = String(e).slice(0, 300);
      }
      await p.close();
      out.routes.push(r);
    };
    const click = async (p, r, locator, label) => {
      const box = await h.boxOf(locator);
      r.steps.push({ click: label, box });
      await locator.first().click();
      r.clicks += 1;
    };
    const navLabel = size === "desktop" ? 'sidebar link "Approvals"' : 'bottom tab "Approvals"';
    for (const from of ["overview", "butler"]) {
      await tryRoute(`${from}-nav-approvals`, from, (p, r) =>
        click(p, r, nav(p).getByRole("link", { name: /Approvals/ }), navLabel),
      );
      await tryRoute(`${from}-bell`, from, (p, r) => click(p, r, p.locator("a.topbar-bell"), "top-bar bell"));
    }
  } catch (e) {
    out.error = String(e).slice(0, 500);
  }
  await close();
  return out;
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-simple-01-notice.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "01-notice");
  const seeded = await h.seedOne(instance);
  const result = {
    journey: "3 (Simple menu) — criteria (a) notice and (b) reach",
    instance,
    base,
    startedAt: new Date().toISOString(),
    seeded: { toolName: seeded.toolName, tier: seeded.tier, params: seeded.params, reversibility: seeded.actionClass?.reversibility },
    walks: [],
  };
  for (const size of ["desktop", "phone"]) {
    result.walks.push(await walk(instance, base, size, dir));
  }
  result.truthAfter = h.truth(instance);
  h.writeResult(path.join(dir, "01-notice.json"), result);
  for (const w of result.walks) {
    const fv = w.firstVisit ?? {};
    const sv = w.secondVisit ?? {};
    console.log(
      `${instance} ${w.size}: first visit -> ${fv.landedOn}; second visit -> ${sv.landedOnSettled}; ` +
        `first-screen timeline ${JSON.stringify(fv.timeline?.firstSeen ?? {})}; second ${JSON.stringify(sv.timeline?.firstSeen ?? {})}` +
        (w.error ? `; ERROR ${w.error}` : ""),
    );
    for (const r of w.routes ?? []) {
      console.log(`  route ${r.name}: ${r.clicks} click(s) ${r.startUrl} -> ${r.endUrl} ${JSON.stringify(r.requestOnScreen ?? r.error)}`);
    }
  }
})();
