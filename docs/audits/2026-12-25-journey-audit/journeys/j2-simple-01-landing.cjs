#!/usr/bin/env node
// Journey 2, step 1: where does a newcomer's browser land?
//
//   node j2-simple-01-landing.cjs <instance> <dashboard-url>
//
// A fresh browser profile at each audit size signs in through the login form
// and the script records the page it lands on (first paint, then settled), what
// the "Get started" list says, and where a SECOND visit to the base address in
// the same profile lands (typed address, so no Referer).
//
// Read-only: it changes nothing on the instance. Evidence goes to
// $AUDIT_ROOT/evidence/j2-simple/<instance>/01-*.png and 01-landing.json.
const path = require("node:path");
const lib = require("../harness/lib.cjs");

const [instance, base] = process.argv.slice(2);
if (!instance || !base) {
  console.error("usage: node j2-simple-01-landing.cjs <instance> <dashboard-url>");
  process.exit(2);
}
const outDir = path.join(lib.auditRoot(), "evidence", "j2-simple", instance);

/** What the shell shows right now: menu, mode toggle, banners, storage. */
async function shellState(page, context) {
  const dom = await page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const txt = (el) => (el ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const sidebar = document.querySelector("aside.app-sidebar");
    const toggle = document.querySelector("button.nav-mode-toggle");
    const checklist = document.querySelector("section.first-run-checklist");
    return {
      title: document.title,
      h1: [...document.querySelectorAll("h1")].filter(vis).map(txt),
      sidebarVisible: vis(sidebar),
      sidebarLinks: [...document.querySelectorAll("aside.app-sidebar a.app-nav-link")].map(txt),
      sidebarSections: [...document.querySelectorAll("aside.app-sidebar .app-nav-section-label")].map(txt),
      toggleText: txt(toggle),
      toggleVisible: vis(toggle),
      bottomNav: [...document.querySelectorAll("nav.mobile-bottom-nav .mobile-bottom-nav-item")]
        .filter(vis)
        .map(txt),
      offlineBanner: [...document.querySelectorAll("[role='status']")]
        .filter((el) => vis(el) && /Bridge offline/.test(el.innerText))
        .map(txt),
      identityPill: txt(document.querySelector(".identity-pill")),
      checklist: checklist
        ? {
            visible: vis(checklist),
            heading: txt(checklist.querySelector("h2")),
            steps: [...checklist.querySelectorAll("li.first-run-step")].map((li) => ({
              state: li.getAttribute("data-state"),
              text: txt(li),
              cta: [...li.querySelectorAll("a")].map((a) => ({
                text: txt(a),
                href: a.getAttribute("href"),
              })),
            })),
            buttons: [...checklist.querySelectorAll("button")].map(txt),
          }
        : null,
      localStorageKeys: Object.keys(window.localStorage),
      text: document.body ? document.body.innerText : "",
    };
  });
  const cookies = (await context.cookies())
    .filter((c) => c.name === "patchwork.navMode")
    .map((c) => `${c.name}=${c.value}`);
  return { url: page.url(), cookies, ...dom };
}

async function walk(size) {
  const trace = path.join(outDir, `01-landing-${size}.trace.zip`);
  const { page, context, record, close } = await lib.openProfile(size, {
    trace,
    scale: size === "phone" ? 2 : 1,
  });
  const out = { size, record };
  try {
    // 1. The address the README gives, in a browser that has never been here.
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await lib.settle(page, 500);
    await lib.snap(page, record, outDir, "01a-login", "opened the dashboard address in a fresh profile");
    out.loginUrl = page.url();
    out.loginText = await page.evaluate(() => document.body.innerText);

    // 2. Sign in with the password init printed.
    const navBefore = record.navigations.length;
    await page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
    await Promise.all([
      page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 }),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    await page.waitForLoadState("domcontentloaded");
    await lib.snap(page, record, outDir, "01b-first-paint", "signed in; first paint of the landing page");
    out.firstPaint = await shellState(page, context);
    await lib.settle(page, 2500);
    await lib.snap(page, record, outDir, "01c-landing-settled", "landing page after it settled (first visit)");
    out.firstVisit = await shellState(page, context);
    out.firstVisitChain = record.navigations.slice(navBefore);

    // The whole landing page, top to bottom, as one image for reading.
    await page.screenshot({
      path: path.join(outDir, `01c-landing-settled-full-${size}.png`),
      fullPage: true,
    });

    // 3. A second visit: the same profile opens the base address again, as from
    // a bookmark or a typed address. Playwright's goto sends no Referer.
    const navBefore2 = record.navigations.length;
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await lib.settle(page, 2500);
    await lib.snap(page, record, outDir, "01d-second-visit", "opened the base address a second time in the same profile");
    out.secondVisit = await shellState(page, context);
    out.secondVisitChain = record.navigations.slice(navBefore2);
    await page.screenshot({
      path: path.join(outDir, `01d-second-visit-full-${size}.png`),
      fullPage: true,
    });

    // 4. A third visit, to see whether the second landing is stable.
    const navBefore3 = record.navigations.length;
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await lib.settle(page, 2000);
    out.thirdVisit = { url: page.url(), chain: record.navigations.slice(navBefore3) };
  } catch (e) {
    out.error = String(e).slice(0, 600);
    await lib.snap(page, record, outDir, "01z-error", "script error").catch(() => {});
  } finally {
    await close();
  }
  return out;
}

(async () => {
  const result = { instance, base, at: new Date().toISOString(), walks: [] };
  for (const size of ["desktop", "phone"]) {
    result.walks.push(await walk(size));
  }
  lib.writeResult(path.join(outDir, "01-landing.json"), result);
  for (const w of result.walks) {
    console.log(
      `${instance} ${w.size}: first visit -> ${w.firstVisit?.url} | menu ${w.firstVisit?.toggleText} (${w.firstVisit?.sidebarLinks.length} links) | checklist: ${w.firstVisit?.checklist?.heading ?? "not shown"}`,
    );
    console.log(
      `${instance} ${w.size}: second visit -> ${w.secondVisit?.url} | chain ${JSON.stringify(w.secondVisitChain)}`,
    );
    if (w.error) console.log(`${instance} ${w.size}: ERROR ${w.error}`);
  }
})();
