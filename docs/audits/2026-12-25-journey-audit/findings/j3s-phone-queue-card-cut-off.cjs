#!/usr/bin/env node
// Finding check: at phone size (390x844) the request card on the Approvals
// page is wider than the screen, the page cannot be scrolled sideways, and the
// card's title is drawn one character per line.
//
//   node j3s-phone-queue-card-cut-off.cjs <instance> <dashboard-url>
//
// Exit 1 while the card reaches past the right edge of a page that does not
// scroll sideways. Exit 0 when the whole card is within the screen (or the
// page scrolls).
const h = require("../journeys/j3-simple-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3s-phone-queue-card-cut-off.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  await h.seedOne(instance);
  const { page, close } = await h.openProfile("phone");
  let code = 2;
  try {
    await h.signIn(page, base, instance);
    await h.settle(page, 2000);
    await page.locator("nav.mobile-bottom-nav").getByRole("link", { name: /Approvals/ }).first().click();
    await h.settle(page, 2500);
    const m = await page.evaluate(() => {
      const vw = window.innerWidth;
      const card = document.querySelector("article.apc");
      if (!card) return { noCard: true };
      const r = card.getBoundingClientRect();
      const title = card.querySelector("h3.apc-title");
      const tr = title.getBoundingClientRect();
      const lineH = Number.parseFloat(getComputedStyle(title).lineHeight) || Number.parseFloat(getComputedStyle(title).fontSize) * 1.4;
      const offRight = (sel) => {
        const el = card.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { text: el.innerText.replace(/\s+/g, " ").trim().slice(0, 30), left: Math.round(b.left), right: Math.round(b.right), wholly: b.left >= vw };
      };
      window.scrollBy(400, 0);
      return {
        viewportWidth: vw,
        cardRight: Math.round(r.right),
        cardWidth: Math.round(r.width),
        pageScrollsSideways: document.documentElement.scrollWidth > vw + 1 || window.scrollX > 0,
        titleText: title.innerText,
        titleWidth: Math.round(tr.width),
        titleLines: Math.round(tr.height / lineH),
        countdown: offRight(".countdown"),
        riskChip: offRight(".chip"),
        approveLabelRight: (() => {
          const b = card.querySelector("button.apc-approve-btn");
          return b ? Math.round(b.getBoundingClientRect().right) : null;
        })(),
        scrollYOnArrival: Math.round(window.scrollY),
      };
    });
    if (m.noCard) {
      console.log("no request card on the Approvals page; check could not run");
    } else {
      const cut = m.cardRight > m.viewportWidth + 1 && !m.pageScrollsSideways;
      console.log(
        `phone ${m.viewportWidth}px: card is ${m.cardWidth}px wide and ends at x=${m.cardRight}; page scrolls sideways: ${m.pageScrollsSideways}; title "${m.titleText}" is ${m.titleWidth}px wide on ${m.titleLines} lines`,
      );
      console.log(
        `off the right edge: countdown ${JSON.stringify(m.countdown)}, risk chip ${JSON.stringify(m.riskChip)}; Approve button ends at x=${m.approveLabelRight}; page opened scrolled to y=${m.scrollYOnArrival}`,
      );
      code = cut ? 1 : 0;
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  await close();
  process.exit(code);
})();
