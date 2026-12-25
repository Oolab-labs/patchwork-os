#!/usr/bin/env node
// State 1, three closer looks. One bridge stop, restarted at the end.
//
//   node states-1c-bridge-down-details.cjs <instance> <dashboard-url>
//
//   A  "does it ever say so": seven screens opened fresh with the bridge down
//      (each in a profile of its own) and captured twice, about 5 seconds and
//      about 50 seconds after opening, to tell a loading sign that ends from
//      one that does not.
//   B  "what if I decide anyway": Butler, the approvals queue and the request's
//      own page are opened while a request is waiting; the bridge is stopped;
//      20 seconds later the person presses the approving control on each.
//      Native dialogs are recorded verbatim and answered OK.
//   C  "the banner is gone": at 390x844 the person taps Dismiss on the offline
//      banner, then visits five screens. What on each first screen still says
//      the bridge cannot be reached?
//
// Output: $AUDIT_ROOT/evidence/states/<instance>/1c-bridge-down-details/.
const path = require("node:path");
const h = require("./states-lib.cjs");

const KEY = "1c-bridge-down-details";

async function notices(page) {
  return page.evaluate(() => {
    const flat = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const vh = window.innerHeight;
    const seen = [];
    const sel = '[role="alert"], [role="status"], [data-sonner-toast], [class*="toast" i], .alert-err';
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      const t = flat(el.innerText);
      if (t && r.width > 0 && r.height > 0) seen.push(t.slice(0, 220));
    }
    // Words on the first screen that say the bridge cannot be reached.
    const words = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const s = flat(n.nodeValue);
      if (!s || !/(offline|unreachable|not running|couldn.t|could not|reconnecting|failed)/i.test(s)) continue;
      const el = n.parentElement;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width < 1 || r.height < 1 || cs.visibility === "hidden" || cs.display === "none") continue;
      if (r.bottom > 0 && r.top < vh) words.push(`${s.slice(0, 90)} [${Math.round(parseFloat(cs.fontSize))}px]`);
    }
    return { notices: [...new Set(seen)].slice(0, 8), offlineWordsOnFirstScreen: [...new Set(words)].slice(0, 8) };
  });
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-1c-bridge-down-details.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  h.ensurePopulated(instance);
  const waiting = await h.ensureApproval(instance);
  const ids = h.pickIds(instance);
  const before = h.truth(instance);
  const dir = h.evidenceDir(instance, KEY);
  const record = { instance, base, state: KEY, truth: { before }, A: [], B: [], C: [] };
  const browser = await h.chromium.launch();
  try {
    // One sign-in per size, shared by that size's profiles.
    const signed = {};
    for (const size of ["desktop", "phone"]) {
      const first = await h.openCtx(size, { browser });
      await h.signIn(first.page, base, instance);
      await h.settle(first.page, 1200);
      signed[size] = await first.context.storageState();
      await first.close();
    }

    // ── B, before the stop: three screens showing the waiting request.
    const B = [];
    for (const screen of ["03-butler", "07-approvals", "08-request"]) {
      const tab = await h.openCtx("desktop", { browser, storageState: signed.desktop, dialogs: "accept" });
      await tab.page.goto(base, { waitUntil: "domcontentloaded" });
      await h.settle(tab.page, 800);
      const reached = await h.goTo(tab, base, screen, ids);
      await h.settle(tab.page, 1500);
      B.push({ screen, tab, reached });
    }
    // The queue's Approve is locked until the person opens the parameters.
    const queue = B.find((b) => b.screen === "07-approvals").tab.page;
    const unlock = queue.getByText(/Full params/).first();
    if ((await unlock.count()) > 0) await unlock.click().catch(() => {});
    for (const b of B) {
      await b.tab.page.bringToFront();
      await b.tab.page.waitForTimeout(300);
      record.B.push(await h.capture(b.tab, dir, `B-${b.screen}-1-bridge-up`, { screen: b.screen, moment: "bridge up, request waiting", reached: b.reached }));
    }

    h.sh(path.join(h.HARNESS, "instance.sh"), ["stop-bridge", instance]);
    const stoppedAt = Date.now();
    record.truth.afterStop = h.truth(instance);

    // ── A: fresh loads with the bridge down.
    const A = [];
    for (const screen of ["04-automations", "06-inbox", "07-approvals", "08-request", "09-runs", "10-run", "11-activity"]) {
      const tab = await h.openCtx("desktop", { browser, storageState: signed.desktop });
      await tab.page.goto(base, { waitUntil: "domcontentloaded" });
      await tab.page.waitForTimeout(600);
      const reached = await h.goTo(tab, base, screen, ids);
      A.push({ screen, tab, reached, openedAt: Date.now() });
    }
    for (const a of A) {
      const wait = 5000 - (Date.now() - a.openedAt);
      if (wait > 0) await a.tab.page.waitForTimeout(wait);
      await a.tab.page.bringToFront();
      record.A.push({ ...(await h.capture(a.tab, dir, `A-${a.screen}-1-early`, { screen: a.screen, reached: a.reached, afterMs: Date.now() - a.openedAt })), ...(await notices(a.tab.page)) });
    }

    // ── B, at least 20 s after the stop: decide anyway.
    const left = 20000 - (Date.now() - stoppedAt);
    if (left > 0) await h.sleep(left);
    const press = {
      "03-butler": (pg) => pg.getByRole("button", { name: /Yes, go ahead/ }).first(),
      "07-approvals": (pg) => pg.getByRole("button", { name: /^Approve/ }).first(),
      "08-request": (pg) => pg.getByRole("button", { name: /Approve/ }).first(),
    };
    for (const b of B) {
      const pg = b.tab.page;
      await pg.bringToFront();
      const control = press[b.screen](pg);
      let pressed = "control not on screen";
      if ((await control.count()) > 0) {
        const label = (await control.innerText()).replace(/\s+/g, " ").trim();
        const disabled = await control.isDisabled();
        if (disabled) pressed = `"${label}" is disabled`;
        else {
          await control.click({ timeout: 5000 }).catch((e) => (pressed = `press failed: ${String(e).slice(0, 80)}`));
          if (pressed === "control not on screen") pressed = `pressed "${label}"`;
        }
      }
      await pg.waitForTimeout(1500);
      const soon = await notices(pg);
      await pg.screenshot({ path: path.join(dir, `B-${b.screen}-2-just-after-press-desktop.png`) });
      await pg.waitForTimeout(6000);
      record.B.push({
        ...(await h.capture(b.tab, dir, `B-${b.screen}-3-after-press`, {
          screen: b.screen,
          moment: `bridge stopped ${Math.round((Date.now() - stoppedAt) / 1000)} s earlier; ${pressed}`,
          reached: b.reached,
        })),
        pressed,
        dialogs: b.tab.net.dialogs.splice(0),
        noticesJustAfter: soon,
        ...(await notices(pg)),
      });
    }

    // ── C: phone, banner dismissed.
    const phone = await h.openCtx("phone", { browser, storageState: signed.phone });
    await phone.page.goto(base, { waitUntil: "domcontentloaded" });
    await h.settle(phone.page, 2500);
    await h.goTo(phone, base, "02-overview", ids);
    await h.settle(phone.page, 2500);
    record.C.push({ ...(await h.capture(phone, dir, "C-02-overview-1-banner", { screen: "02-overview", moment: "bridge down, banner on screen" })), ...(await notices(phone.page)) });
    const dismiss = phone.page.getByRole("button", { name: /Dismiss bridge-offline banner|Dismiss/ }).first();
    let dismissed = "no Dismiss control on screen";
    if ((await dismiss.count()) > 0) {
      await dismiss.tap();
      dismissed = 'tapped "Dismiss"';
    }
    await phone.page.waitForTimeout(800);
    record.C.push({ ...(await h.capture(phone, dir, "C-02-overview-2-dismissed", { screen: "02-overview", moment: dismissed })), ...(await notices(phone.page)) });
    for (const screen of ["07-approvals", "06-inbox", "03-butler", "09-runs", "04-automations", "11-activity"]) {
      const reached = await h.goTo(phone, base, screen, ids);
      await h.settle(phone.page, 3500);
      record.C.push({ ...(await h.capture(phone, dir, `C-${screen}-dismissed`, { screen, moment: "banner dismissed earlier", reached })), ...(await notices(phone.page)) });
    }
    // The drawer behind the top-left button.
    const drawer = phone.page.locator(".app-header button").first();
    if ((await drawer.count()) > 0) {
      await drawer.tap().catch(() => {});
      await phone.page.waitForTimeout(800);
      record.C.push({ ...(await h.capture(phone, dir, "C-drawer-open", { screen: "menu drawer", moment: "banner dismissed earlier" })), ...(await notices(phone.page)) });
    }
    await phone.close();

    // ── A again, at least 50 s after each was opened.
    for (const a of A) {
      const wait = 50000 - (Date.now() - a.openedAt);
      if (wait > 0) await a.tab.page.waitForTimeout(wait);
      await a.tab.page.bringToFront();
      await a.tab.page.waitForTimeout(400);
      record.A.push({ ...(await h.capture(a.tab, dir, `A-${a.screen}-2-late`, { screen: a.screen, reached: a.reached, afterMs: Date.now() - a.openedAt })), ...(await notices(a.tab.page)) });
    }
  } finally {
    await browser.close().catch(() => {});
    h.sh(path.join(h.HARNESS, "instance.sh"), ["restart-bridge", instance]);
  }
  record.waiting = { toolName: waiting.toolName, tier: waiting.tier };
  h.writeResult(path.join(dir, `${KEY}.json`), record);

  console.log("== A: opened with the bridge down (early, then 50 s or more)");
  for (const c of record.A) {
    console.log(`${c.screen} @${Math.round(c.afterMs / 1000)}s  loading: ${[...c.busy.filter((b) => b.inView).map((b) => b.cls.slice(0, 22)), ...c.loadingWords.filter((b) => b.inView).map((b) => b.text)].slice(0, 4).join(" | ") || "none"}\n   says: ${c.offlineWordsOnFirstScreen.join(" · ").slice(0, 300)}\n   text: ${c.mainText.slice(0, 260)}`);
  }
  console.log("== B: deciding after the bridge stopped");
  for (const c of record.B) {
    console.log(`${c.screen}  ${c.moment}\n   dialogs: ${JSON.stringify(c.dialogs ?? [])}\n   just after: ${JSON.stringify(c.noticesJustAfter?.notices ?? [])}\n   notices: ${JSON.stringify(c.notices ?? [])}\n   text: ${c.mainText.slice(0, 300)}`);
  }
  console.log("== C: phone, banner dismissed");
  for (const c of record.C) {
    console.log(`${c.screen}  (${c.moment})\n   words on the first screen saying it cannot be reached: ${c.offlineWordsOnFirstScreen.join(" · ") || "NONE"}`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
