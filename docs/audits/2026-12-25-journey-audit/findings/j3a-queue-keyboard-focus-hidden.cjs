#!/usr/bin/env node
// Finding check: on the Approvals queue page, a keyboard operator loses sight
// of focus on the way to the request card: some Tab stops sit under the sticky
// top bar, one press leaves nothing focused, and pressing the advertised "E"
// while Approve is locked changes nothing a sighted person can see.
//
//   node j3a-queue-keyboard-focus-hidden.cjs <instance> <dashboard-url>
//
// Exits 1 while any Tab stop between arriving on the queue page and the card's
// first control cannot be seen, 0 when every stop can, 2 if it could not run.
// Seeds one request, reaches the queue by Tab + Enter from Recipes, and rejects
// the request on the queue page afterwards.
const c = require("../journeys/j3-advanced-_common.cjs");

async function stop(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { seen: false, what: "(nothing focused)", why: "nothing has focus" };
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const name = (el.getAttribute("aria-label") || el.innerText || "").trim().replace(/\s+/g, " ").slice(0, 50);
    const what = `<${el.tagName.toLowerCase()}> "${name}"`;
    const ring = s.outlineStyle !== "none" && s.outlineWidth !== "0px";
    const inView = r.bottom > 0 && r.top < innerHeight;
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const covered = top && top !== el && !el.contains(top) && !top.contains(el) ? top.closest(".app-header, header") : null;
    const tiny = r.width < 8 || r.height < 8;
    const why = !ring ? "no ring drawn" : !inView ? "off screen" : covered ? "under the sticky top bar" : tiny ? `${Math.round(r.width)}x${Math.round(r.height)} px` : null;
    return { seen: !why, what, why, inCard: Boolean(el.closest("article.apc")) };
  });
}

c.runCheck("j3a-queue-keyboard-focus-hidden", async ({ instance, page, record }) => {
  c.onDialogs(page, record, (d) => (d.type === "prompt" ? { accept: true, text: "check finished" } : { accept: true }));
  if (c.pendingFromBridge(instance).length > 0) throw new Error("a request is already waiting; decide it first");
  await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Recipes/ }).click();
  await c.lib.settle(page);
  const seeded = c.seedApproval(instance);
  if (!seeded.request) throw new Error("seeding produced no held request");
  await page.reload({ waitUntil: "domcontentloaded" });
  await c.lib.settle(page);

  // Tab to the sidebar link, Enter.
  let toLink = 0;
  for (; toLink < 80; ) {
    await page.keyboard.press("Tab");
    toLink++;
    const on = await page.evaluate(() => {
      const el = document.activeElement;
      return Boolean(el && el.closest("aside.app-sidebar") && /\/approvals$/.test(el.getAttribute("href") || ""));
    });
    if (on) break;
  }
  await page.keyboard.press("Enter");
  await page.locator("article.apc").first().waitFor({ state: "visible", timeout: 20000 });
  await c.lib.settle(page);

  // The advertised shortcut while Approve is locked.
  const strip = (t) => t.replace(/\d+m \d+s remaining/g, "").replace(/oldest [^\n]*/g, "").replace(/\d+[smh] ago/g, "");
  // Text a sighted person can read: the page body without its screen-reader-only regions.
  const seeable = () =>
    page.evaluate(() => {
      const m = document.querySelector("main").cloneNode(true);
      for (const e of m.querySelectorAll(".sr-only")) e.remove();
      document.body.appendChild(m);
      const t = m.innerText;
      m.remove();
      return t;
    });
  const before = strip(await seeable());
  await page.keyboard.press("e");
  await page.waitForTimeout(800);
  const eVisible = strip(await seeable()) !== before || (await page.locator("[data-toast-viewport] > div").count()) > 0;
  const eSpoken = await page.evaluate(() => [...document.querySelectorAll(".sr-only[aria-live], .sr-only[role=status]")].map((e) => e.innerText).filter(Boolean).join(" "));

  // Tab on to the card's first control.
  const hidden = [];
  let toCard = 0;
  for (; toCard < 70; ) {
    await page.keyboard.press("Tab");
    toCard++;
    const s = await stop(page);
    if (!s.seen) hidden.push(`${toCard}: ${s.what} (${s.why})`);
    if (s.inCard) break;
  }
  const cleanup = await c.rejectOnQueue(page, record, "check finished");
  const left = c.pendingFromBridge(instance).length;
  return {
    present: hidden.length > 0,
    tabsToSidebarLink: toLink,
    tabsFromLinkToCard: toCard,
    stopsNotSeen: hidden,
    ePressedWhileLocked: { anythingVisibleChanged: eVisible, screenReaderOnlyText: eSpoken },
    leftWaiting: left,
    saw: `${toLink} Tab + Enter to the queue, then ${toCard} more Tab presses to the card's first control; focus could not be seen at ${hidden.length} of them${hidden.length ? `: ${hidden.join("; ")}` : ""}. "E" while locked changed ${eVisible ? "something visible" : "nothing visible"}${eSpoken ? ` (screen-reader-only text: "${eSpoken}")` : ""} (cleanup: rejected, ${left} left waiting, ${cleanup.dialogs.length} dialog)`,
  };
});
