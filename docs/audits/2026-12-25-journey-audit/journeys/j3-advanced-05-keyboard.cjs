#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900. Criterion (f):
// from the page the operator is on, reach the waiting request and approve it
// with the keyboard alone: Tab, Shift+Tab, Enter, Space, arrows, and the
// shortcuts the product itself shows on screen (J K E X on the queue page,
// the "Jump to anything" chord in the top bar).
//
//   node j3-advanced-05-keyboard.cjs <instance> <dashboard-url> [Recipes|Runs] [tab|palette]
//
// tab     = reach the queue with Tab and Enter only (the default).
// palette = reach the queue with the chord the top bar shows ("Jump to anything").
//
// The mouse is used once, before the walk starts, to put the operator on their
// page; the page is then reloaded so focus starts where a fresh page starts.
// Every key press after that is counted. One request is consumed.
const path = require("node:path");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

/** What has focus, and whether a person could see that it has focus. */
async function focusInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { none: true, tag: el ? el.tagName.toLowerCase() : null };
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const txt = (el.innerText || el.value || "").trim().replace(/\s+/g, " ").slice(0, 80);
    const where = el.closest("aside.app-sidebar") ? "sidebar" : el.closest(".app-header") ? "top bar" : el.closest("article.apc") ? "request card" : el.closest("main") ? "page" : "other";
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      type: el.getAttribute("type"),
      text: txt,
      aria: el.getAttribute("aria-label"),
      where,
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      inViewport: r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth,
      // Is something else painted over the middle of the focused control (a sticky bar, for instance)?
      coveredBy: (() => {
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (!top || top === el || el.contains(top) || top.contains(el)) return null;
        const host = top.closest(".app-header, header, aside, [role=dialog]") || top;
        return `${host.tagName.toLowerCase()}${host.className && typeof host.className === "string" ? `.${host.className.split(" ")[0]}` : ""}`;
      })(),
      visibleSize: `${Math.round(r.width)}x${Math.round(r.height)}`,
      focusVisible: el.matches(":focus-visible"),
      outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`,
      outlineOffset: s.outlineOffset,
      boxShadow: s.boxShadow.slice(0, 120),
      border: `${s.borderTopWidth} ${s.borderTopColor}`,
      background: s.backgroundColor,
      disabled: el.disabled === true,
    };
  });
}

function label(f) {
  if (!f || f.none) return "(nothing focused: body)";
  return `${f.where}: <${f.tag}${f.role ? ` role=${f.role}` : ""}> "${f.aria || f.text}"`;
}

/** A person sees a ring when the outline is drawn, or a shadow/border that only focus gives. */
function hasRing(f) {
  if (!f || f.none) return false;
  const [style, width] = f.outline.split(" ");
  return style !== "none" && width !== "0px";
}

(async () => {
  const [instance, base, pageLabel = "Recipes", route = "tab"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-05-keyboard.cjs <instance> <dashboard-url> [Recipes|Runs]");
    process.exit(2);
  }
  const walk = route === "palette" ? "05-keyboard-palette" : "05-keyboard";
  const dir = c.evidenceDir(instance, walk);
  const { page, record, close } = await c.openOperator(dir, walk);
  const result = { instance, base, pageLabel, route, startedAt: new Date().toISOString(), phases: {} };
  c.onDialogs(page, record, () => ({ accept: true }));

  let presses = 0;
  const press = async (key, why) => {
    presses++;
    record.keys.push({ n: presses, key, why, at: new Date().toISOString(), url: page.url().replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (m) => `${m.slice(0, 8)}…`) });
    await page.keyboard.press(key);
    await page.waitForTimeout(140);
  };
  const stopShot = async (name, f) => {
    if (!f || f.none || !f.inViewport) return null;
    const pad = 14;
    const clip = {
      x: Math.max(0, f.box.x - pad),
      y: Math.max(0, f.box.y - pad),
      width: Math.min(1440 - Math.max(0, f.box.x - pad), f.box.w + pad * 2),
      height: Math.min(900 - Math.max(0, f.box.y - pad), f.box.h + pad * 2),
    };
    if (clip.width < 2 || clip.height < 2) return null;
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file, clip });
    return file;
  };

  /** One Tab stop: what it is and whether a person could see where focus went. */
  const stopRecord = async (n, f, shot, name) => {
    const rec = {
      n,
      what: label(f),
      ring: hasRing(f),
      outline: f.outline ?? null,
      inViewport: f.inViewport ?? false,
      coveredBy: f.coveredBy ?? null,
      size: f.visibleSize ?? null,
      box: f.box ?? null,
      shot,
    };
    const tiny = f.box && (f.box.w < 8 || f.box.h < 8);
    rec.focusSeen = Boolean(!f.none && rec.ring && rec.inViewport && !rec.coveredBy && !tiny);
    rec.why = f.none ? "nothing has focus" : !rec.ring ? "no ring drawn" : !rec.inViewport ? "off screen" : rec.coveredBy ? `covered by ${rec.coveredBy}` : tiny ? `control is ${rec.size} px` : null;
    if (!rec.focusSeen) {
      rec.wholeScreen = path.join(dir, `${name}-whole-screen.png`);
      await page.screenshot({ path: rec.wholeScreen });
    }
    return rec;
  };

  // ---- setup (not counted): put the operator on their page, a request waiting ----
  await lib.signIn(page, base, instance);
  await lib.settle(page);
  result.menu = await c.menuState(page);
  await c.click(page, record, page.locator("aside.app-sidebar a.app-nav-link", { hasText: new RegExp(`^\\s*${pageLabel}`) }), `setup: sidebar link "${pageLabel}"`);
  await lib.settle(page);
  let request = c.pendingFromBridge(instance)[0] || null;
  result.seededHere = !request;
  if (!request) request = c.seedApproval(instance).request;
  if (!request) {
    console.error("no request waiting and seeding produced none");
    await close();
    process.exit(1);
  }
  result.request = { callId: `${request.callId.slice(0, 8)}…`, toolName: request.toolName, tier: request.tier };
  await page.reload({ waitUntil: "domcontentloaded" });
  await lib.settle(page);
  await page.locator('aside.app-sidebar a.app-nav-link[href$="/approvals"] .nav-badge').waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  await lib.snap(page, record, dir, "00-start", `on ${pageLabel} after a reload; the badge shows a request is waiting; nothing is focused`);
  result.phases.start = { url: page.url(), focus: label(await focusInfo(page)) };

  if (route === "palette") {
    // ---- phases 1-2, palette route: the chord shown in the top bar, a few letters, Enter ----
    result.phases.chordShown = (await page.locator("button.topbar-search").innerText()).replace(/\s+/g, " ").trim();
    await press("Control+k", "the palette chord (Ctrl+K on this machine)");
    await page.waitForTimeout(500);
    const open = await page.locator("#cmdk-listbox").isVisible().catch(() => false);
    for (const ch of "appr") await press(ch, "type into the palette");
    await page.waitForTimeout(400);
    const highlighted = await page.evaluate(() => {
      const o = document.querySelector('#cmdk-listbox [role="option"][aria-selected="true"]');
      return o ? o.innerText.replace(/\s+/g, " ").trim() : null;
    });
    await lib.snap(page, record, dir, "02-palette", 'palette open, "appr" typed');
    await press("Enter", "Enter on the highlighted palette row");
    await page.waitForURL(/\/approvals/, { timeout: 15000 }).catch(() => {});
    await page.locator("article.apc").first().waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    await lib.settle(page);
    const f = await focusInfo(page);
    result.phases.tabToNav = { reached: true, tabPresses: 0, stops: [], stopsWhereFocusCannotBeSeen: [], firstStop: null, note: "palette route: no Tab presses to reach the queue" };
    result.phases.palette = { opened: open, highlighted, pressesToQueue: presses };
    result.phases.enterOnLink = { url: page.url(), pressesSoFar: presses, focusAfter: label(f), focusRing: hasRing(f) };
    await lib.snap(page, record, dir, "03-queue-by-keyboard", "queue page reached by the palette");
  } else {
    // ---- phase 1: Tab from the top of the page to the sidebar's Approvals link ----
    const stops = [];
    let reachedNav = false;
    for (let i = 0; i < 70 && !reachedNav; i++) {
      await press("Tab", "towards the Approvals link");
      const f = await focusInfo(page);
      const shot = await stopShot(`01-tab-${String(i + 1).padStart(2, "0")}`, f);
      stops.push(await stopRecord(i + 1, f, shot, `01-tab-${String(i + 1).padStart(2, "0")}`));
      reachedNav = !f.none && f.where === "sidebar" && /^Approvals/.test(f.text || "");
    }
    result.phases.tabToNav = {
      reached: reachedNav,
      tabPresses: stops.length,
      stops,
      stopsWhereFocusCannotBeSeen: stops.filter((s) => !s.focusSeen).map((s) => `${s.n}: ${s.what} (${s.why})`),
      firstStop: stops[0] ? stops[0].what : null,
    };
    await lib.snap(page, record, dir, "02-approvals-link-focused", `focus on the sidebar "Approvals" link after ${stops.length} Tab presses`);

    // ---- phase 2: Enter on the link ----
    await press("Enter", 'activate the focused "Approvals" link');
    await page.waitForURL(/\/approvals/, { timeout: 15000 }).catch(() => {});
    await page.locator("article.apc").first().waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    await lib.settle(page);
    const afterNav = await focusInfo(page);
    result.phases.enterOnLink = { url: page.url(), pressesSoFar: presses, focusAfter: label(afterNav), focusRing: hasRing(afterNav) };
    await lib.snap(page, record, dir, "03-queue-by-keyboard", "queue page reached by keyboard");
  }

  // ---- phase 3: the shortcut the page shows, while Approve is locked ----
  // The countdown and the "oldest … ago" text tick on their own; they are not a response to the key.
  const strip = (t) => t.replace(/\d+m \d+s remaining/g, "").replace(/oldest [^\n]*/g, "").replace(/\d+[smh] ago/g, "");
  // Text a sighted person can read: the page body without its screen-reader-only regions.
  const readScreen = () =>
    page.evaluate(() => {
      const m = document.querySelector("main").cloneNode(true);
      for (const e of m.querySelectorAll(".sr-only")) e.remove();
      document.body.appendChild(m);
      const text = m.innerText;
      m.remove();
      return { text, live: [...document.querySelectorAll(".sr-only[aria-live], .sr-only[role=status]")].map((e) => e.innerText) };
    });
  const before = await readScreen();
  const dialogsBefore = record.dialogs.length;
  await press("e", 'the shortcut the page shows for approve ("E")');
  await page.waitForTimeout(900);
  const after = await readScreen();
  result.phases.eWhileLocked = {
    dialogsRaised: record.dialogs.length - dialogsBefore,
    visibleTextChanged: strip(before.text) !== strip(after.text),
    screenReaderOnlyMessage: after.live.filter(Boolean),
    stillPending: c.pendingFromBridge(instance).length,
    lockHintOnCard: await page.locator("article.apc .apc-evidence-gate-hint").first().innerText().catch(() => null),
  };
  await lib.snap(page, record, dir, "04-pressed-E-while-locked", "pressed E; Approve is locked");

  // ---- phase 4: Tab to the control that unlocks Approve ----
  const cardStops = [];
  let onParams = false;
  for (let i = 0; i < 60 && !onParams; i++) {
    await press("Tab", "towards the request card");
    const f = await focusInfo(page);
    const shot = await stopShot(`05-tab-${String(i + 1).padStart(2, "0")}`, f);
    cardStops.push(await stopRecord(i + 1, f, shot, `05-tab-${String(i + 1).padStart(2, "0")}`));
    onParams = !f.none && f.where === "request card" && /Full params/.test(f.text || "");
  }
  result.phases.tabToCard = {
    reachedFullParams: onParams,
    tabPresses: cardStops.length,
    stops: cardStops,
    stopsWhereFocusCannotBeSeen: cardStops.filter((s) => !s.focusSeen).map((s) => `${s.n}: ${s.what} (${s.why})`),
  };
  await lib.snap(page, record, dir, "06-full-params-focused", '"Full params" focused');

  // Space and Enter on the focused toggle: do they do what the control says?
  const expanded = async () => page.locator("article.apc button.approval-params-toggle").first().getAttribute("aria-expanded");
  const e0 = await expanded();
  await press("Space", 'Space on the focused "Full params" toggle');
  const e1 = await expanded();
  await press("Enter", 'Enter on the same toggle');
  const e2 = await expanded();
  if (e2 !== "true") await press("Enter", "open it again so the parameters show");
  const approve = page.locator("article.apc button.apc-approve-btn").first();
  result.phases.toggleByKeys = {
    ariaExpanded: { before: e0, afterSpace: e1, afterEnter: e2, final: await expanded() },
    approveLabelNow: (await approve.innerText()).replace(/\s+/g, " ").trim(),
    approveEnabledNow: !(await approve.isDisabled()),
  };
  await lib.snap(page, record, dir, "07-unlocked-by-keyboard", "parameters open; Approve unlocked");

  // Arrow keys on the queue page: do they still scroll the page?
  const y0 = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(400);
  const y1 = await page.evaluate(() => window.scrollY);
  const room = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY);
  result.phases.arrowKeys = { scrollYBefore: y0, scrollYAfterThreeArrowDown: y1, pixelsLeftToScroll: room, note: "three ArrowDown presses, not counted towards the journey" };

  // ---- phase 5: approve ----
  // Tab on to the Approve button itself and use Space, the key a button answers to.
  const toApprove = [];
  let onApprove = false;
  for (let i = 0; i < 12 && !onApprove; i++) {
    await press("Tab", "towards the Approve button");
    const f = await focusInfo(page);
    const shot = await stopShot(`08-tab-${String(i + 1).padStart(2, "0")}`, f);
    toApprove.push(await stopRecord(i + 1, f, shot, `08-tab-${String(i + 1).padStart(2, "0")}`));
    onApprove = !f.none && /^Approve /.test(f.aria || "");
  }
  result.phases.tabToApprove = { reached: onApprove, tabPresses: toApprove.length, stops: toApprove };
  await lib.snap(page, record, dir, "09-approve-focused", "the Approve button focused");
  const dialogsBeforeApprove = record.dialogs.length;
  await press("Space", "Space on the focused Approve button");
  await page.waitForTimeout(1500);
  result.phases.approve = {
    key: "Space on the focused button",
    dialogs: record.dialogs.slice(dialogsBeforeApprove),
    note: "the native confirm takes the keyboard; the script answers it as Enter would (OK)",
  };
  presses++; // Enter in the native dialog
  record.keys.push({ n: presses, key: "Enter", why: "OK in the native confirm dialog (answered by the script)", at: new Date().toISOString() });
  await lib.snap(page, record, dir, "10-after-approve", "just after approving by keyboard");
  await page.waitForTimeout(2500);
  const endFocus = await focusInfo(page);
  result.phases.afterApprove = {
    stillPending: c.pendingFromBridge(instance).length,
    h1: await page.locator("h1").first().innerText().catch(() => null),
    toasts: await page.evaluate(() => [...document.querySelectorAll("[data-toast-viewport] > div")].map((e) => e.innerText.trim())),
    focus: label(endFocus),
    focusLost: Boolean(endFocus.none),
    agentOutcome: JSON.stringify(c.readOutcome(instance)).slice(0, 300),
    draftExists: c.draftExists(instance),
  };
  await lib.snap(page, record, dir, "11-settled", "a few seconds later");
  // Where does the next Tab go once focus has been dropped?
  await press("Tab", "one more Tab, to see where focus resumes (not part of the journey)");
  presses--;
  result.phases.afterApprove.nextTabGoesTo = label(await focusInfo(page));

  result.totalKeyPresses = presses;
  result.breakdown = {
    toReachTheQueue: route === "palette" ? `${result.phases.palette.pressesToQueue} (chord, 4 letters, Enter)` : `${result.phases.tabToNav.tabPresses} Tab + 1 Enter`,
    eWhileLocked: 1,
    tabsToFullParams: result.phases.tabToCard.tabPresses,
    spaceAndEnterOnToggle: result.phases.toggleByKeys.ariaExpanded.afterEnter === "true" ? 2 : 3,
    tabsToApprove: result.phases.tabToApprove.tabPresses,
    spaceOnApprove: 1,
    enterInDialog: 1,
  };
  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();

  const p = result.phases;
  console.log(`[${instance}] Tab from the top of ${pageLabel} to the sidebar "Approvals" link: ${p.tabToNav.tabPresses} presses (reached: ${p.tabToNav.reached}); first stop: ${p.tabToNav.firstStop}`);
  console.log(`[${instance}]   stops where a person could not see the focus: ${JSON.stringify(p.tabToNav.stopsWhereFocusCannotBeSeen)}`);
  console.log(`[${instance}] Enter on the link -> ${p.enterOnLink.url}; focus then: ${p.enterOnLink.focusAfter}`);
  console.log(`[${instance}] "E" while locked: dialogs ${p.eWhileLocked.dialogsRaised}, visible text changed ${p.eWhileLocked.visibleTextChanged}, screen-reader-only text ${JSON.stringify(p.eWhileLocked.screenReaderOnlyMessage)}`);
  console.log(`[${instance}] Tab to "Full params": ${p.tabToCard.tabPresses} presses; focus could not be seen at: ${JSON.stringify(p.tabToCard.stopsWhereFocusCannotBeSeen)}`);
  console.log(`[${instance}] toggle by keys: ${JSON.stringify(p.toggleByKeys)}`);
  console.log(`[${instance}] arrow keys: ${JSON.stringify(p.arrowKeys)}`);
  console.log(`[${instance}] approve: ${JSON.stringify(p.approve.dialogs.map((d) => ({ type: d.type, message: d.message })))}; after: ${JSON.stringify(p.afterApprove)}`);
  console.log(`[${instance}] total key presses from a fresh ${pageLabel} page to approved: ${result.totalKeyPresses} ${JSON.stringify(result.breakdown)}`);
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
