#!/usr/bin/env node
// The "Install Patchwork as an app" card, which only an ordinary browser
// profile shows.
//
//   node a11y-perf-08-install-card.cjs <instance> <dashboard-url>
//
// Every other script in this audit drives a private browser profile (the
// kind Playwright makes by default). A browser does not offer to install a
// site in a private profile, so none of those walks ever saw this card. A
// person's own Chrome or Edge is not private: Lighthouse, which uses an
// ordinary profile, photographed the card on every page it measured.
//
// This script opens the dashboard in an ordinary profile (a persistent
// profile in full Chromium, created empty and deleted afterwards), at
// 1440x900 and at 390x844, signs in through the form, and on Overview, the
// approvals queue and Butler records: whether the card is there, its words,
// where it is, which controls lie under it, where its buttons come in the Tab
// order, and what axe-core says with it on the page. The card is not
// dismissed and nothing is installed, approved or rejected.
//
// Writes evidence/a11y-perf/<instance>/08-install-card/: install-card.json
// and one picture per screen and size.
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const ap = require("./a11y-perf-lib.cjs");

function card() {
  const box = document.querySelector(".pwa-install-prompt");
  if (!box || !box.checkVisibility()) return null;
  const r = box.getBoundingClientRect();
  const cs = getComputedStyle(box);
  const sel = "a[href], button, input:not([type='hidden']), select, textarea, summary, [role='button'], [tabindex]:not([tabindex='-1'])";
  const focusables = [...document.querySelectorAll(sel)].filter((e) => e.checkVisibility() && !e.matches(":disabled"));
  const under = [];
  for (const el of focusables) {
    if (box.contains(el)) continue;
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) continue;
    const ix = Math.min(b.right, r.right) - Math.max(b.left, r.left);
    const iy = Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top);
    if (ix <= 0 || iy <= 0) continue;
    const cx = b.left + b.width / 2;
    const cy = b.top + b.height / 2;
    const top = document.elementFromPoint(cx, cy);
    under.push({
      control: (el.getAttribute("aria-label") || el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 50),
      size: `${Math.round(b.width)}x${Math.round(b.height)}`,
      coveredPx: `${Math.round(ix)}x${Math.round(iy)}`,
      coveredShare: Math.round(((ix * iy) / (b.width * b.height)) * 100),
      middleIsUnderTheCard: Boolean(top && box.contains(top)),
    });
  }
  const firstButton = box.querySelector("button");
  return {
    words: box.innerText.replace(/\s+/g, " ").trim(),
    role: box.getAttribute("role"),
    accessibleNameAttr: box.getAttribute("aria-label") || box.getAttribute("aria-labelledby"),
    position: cs.position,
    box: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    viewport: { w: window.innerWidth, h: window.innerHeight },
    buttons: [...box.querySelectorAll("button")].map((b) => ({ words: b.innerText.trim(), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) })),
    tabStopsBeforeItsFirstButton: firstButton ? focusables.indexOf(firstButton) : null,
    tabStopsOnPage: focusables.length,
    controlsUnderIt: under,
  };
}

(async () => {
  const { instance, base } = ap.args();
  const dir = ap.evidenceDir(instance, "08-install-card");
  const waiting = await ap.ensurePending(instance);
  const out = { instance, base, at: new Date().toISOString(), profile: "ordinary (persistent, empty, full Chromium)", rows: [] };
  for (const size of ["desktop", "phone"]) {
    const s = ap.SIZES[size];
    const profile = fs.mkdtempSync(path.join(ap.lib.auditRoot(), "work", "a11y-perf-ordinary-profile-"));
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      viewport: { width: s.width, height: s.height },
      isMobile: s.mobile,
      hasTouch: s.mobile,
      reducedMotion: "reduce",
    });
    const page = context.pages()[0] || (await context.newPage());
    const ctx = { base, instance, size, menu: "simple", callId: waiting.callId };
    try {
      await ap.lib.signIn(page, base, instance);
      for (const key of ["overview", "approvals", "butler"]) {
        const row = { size, screen: key };
        if (key !== "overview") row.reachedBy = await ap.reach(page, key, ctx);
        else row.reachedBy = "signed in (the form lands on Overview)";
        const t0 = Date.now();
        await ap.lib.settle(page, 2500);
        await page.evaluate(() => window.scrollTo(0, 0));
        row.card = await page.evaluate(card);
        row.secondsAfterArriving = Math.round((Date.now() - t0) / 100) / 10;
        row.screenshot = path.join(dir, `${key}-${size}.png`);
        await page.screenshot({ path: row.screenshot });
        const axe = await ap.runAxe(page);
        row.axe = axe.violations.map((v) => ({ id: v.id, impact: v.impact, elements: v.nodes.length, inCard: v.nodes.filter((n) => /pwa-install/.test(n.target) || /pwa-install/.test(n.html)).length }));
        out.rows.push(row);
        console.log(
          `${size} ${key}: ${row.card ? `card "${row.card.words}" at x=${row.card.box.x} y=${row.card.box.y}, ${row.card.box.w}x${row.card.box.h}; controls under it: ${row.card.controlsUnderIt.map((c) => `"${c.control}" ${c.coveredShare}%`).join(", ") || "none"}; its first button is Tab stop ${row.card.tabStopsBeforeItsFirstButton + 1} of ${row.card.tabStopsOnPage}` : "no card"}`,
        );
      }
    } finally {
      await context.close();
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
  ap.lib.writeResult(path.join(dir, "install-card.json"), out);
})().catch((e) => {
  console.error(String(e).slice(0, 600));
  process.exit(2);
});
