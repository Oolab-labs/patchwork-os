#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900, keyboard only.
// Side checks around criterion (f) that do not fit the main keyboard walk:
//
//   A. On Overview: Tab to a link or a button and press Enter. Does Enter do
//      what the focused control says, and only that?
//   B. The "Jump to anything" chord shown in the top bar: does it open with the
//      keys a person on this machine has, and how many presses to the queue?
//   C. The "?" cheatsheet.
//   D. (only with the word "decide") On Overview with a request waiting: Tab to
//      the row's Approve button and press Enter. One request is consumed.
//
//   node j3-advanced-06-keyboard-extras.cjs <instance> <dashboard-url> [decide]
const path = require("node:path");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

const short = (u) => u.replace(/^https?:\/\/[^/]+/, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (m) => `${m.slice(0, 8)}…`);

async function active(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { none: true, label: "(nothing focused: body)" };
    const where = el.closest("aside.app-sidebar") ? "sidebar" : el.closest(".app-header") ? "top bar" : el.closest('[role="dialog"]') ? "dialog" : el.closest("main") ? "page" : "other";
    const text = (el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("placeholder") || "").trim().replace(/\s+/g, " ").slice(0, 80);
    return { tag: el.tagName.toLowerCase(), where, text, href: el.getAttribute("href"), label: `${where}: <${el.tagName.toLowerCase()}> "${text}"` };
  });
}

(async () => {
  const [instance, base, mode] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-06-keyboard-extras.cjs <instance> <dashboard-url> [decide]");
    process.exit(2);
  }
  const walk = mode === "decide" ? "06-keyboard-overview-approve" : "06-keyboard-extras";
  const dir = c.evidenceDir(instance, walk);
  const { page, record, close } = await c.openOperator(dir, walk);
  const result = { instance, base, mode: mode || "checks", startedAt: new Date().toISOString() };
  c.onDialogs(page, record, () => ({ accept: true }));
  const framenavs = [];
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) framenavs.push({ at: Date.now(), url: short(f.url()) });
  });
  let presses = 0;
  const press = async (key, why) => {
    presses++;
    record.keys.push({ n: presses, key, why, url: short(page.url()) });
    await page.keyboard.press(key);
    await page.waitForTimeout(150);
  };
  const tabTo = async (test, max = 80) => {
    for (let i = 0; i < max; i++) {
      await press("Tab", "tab");
      const a = await active(page);
      if (!a.none && test(a)) return { reached: true, tabs: i + 1, on: a.label };
    }
    return { reached: false, tabs: max, on: (await active(page)).label };
  };
  const openOverview = async () => {
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await lib.settle(page, 2500);
  };

  await lib.signIn(page, base, instance);
  await lib.settle(page);
  result.menu = await c.menuState(page);
  result.overviewFooterHint = await page.locator(".td-footer").innerText().catch(() => null);

  if (mode !== "decide") {
    // ---- A1. Overview: Enter on the focused sidebar "Approvals" link ----
    await openOverview();
    let t = await tabTo((a) => a.where === "sidebar" && /^Approvals/.test(a.text));
    await lib.snap(page, record, dir, "A1-approvals-link-focused", "Overview: sidebar Approvals link focused by Tab");
    let navBefore = framenavs.length;
    await press("Enter", 'Enter on the focused sidebar link "Approvals"');
    await page.waitForTimeout(4000);
    await lib.snap(page, record, dir, "A1-after-enter", "4 s after Enter on the Approvals link");
    result.A1_enterOnSidebarLink = {
      tabsFromTopOfOverview: t.tabs,
      focused: t.on,
      linkSaysItGoesTo: "/dashboard/approvals",
      landedOn: short(page.url()),
      h1: await page.locator("h1").first().innerText().catch(() => null),
      mainFrameNavigations: framenavs.slice(navBefore).map((n) => n.url),
    };

    // ---- A2. Overview: Enter on the focused sidebar "Recipes" link ----
    await openOverview();
    t = await tabTo((a) => a.where === "sidebar" && /^Recipes/.test(a.text));
    navBefore = framenavs.length;
    await press("Enter", 'Enter on the focused sidebar link "Recipes"');
    await page.waitForTimeout(4000);
    result.A2_enterOnAnotherLink = { focused: t.on, linkSaysItGoesTo: "/dashboard/recipes", landedOn: short(page.url()), mainFrameNavigations: framenavs.slice(navBefore).map((n) => n.url) };

    // ---- A3. Overview: Enter on a focused button (the palette opener) ----
    await openOverview();
    t = await tabTo((a) => a.where === "top bar" && /command palette/i.test(a.text));
    navBefore = framenavs.length;
    await press("Enter", 'Enter on the focused button "Open command palette"');
    await page.waitForTimeout(4000);
    await lib.snap(page, record, dir, "A3-after-enter-on-button", "4 s after Enter on the palette button");
    result.A3_enterOnButton = {
      focused: t.on,
      buttonSays: "Open command palette",
      landedOn: short(page.url()),
      paletteOpen: await page.locator("#cmdk-listbox").isVisible().catch(() => false),
      mainFrameNavigations: framenavs.slice(navBefore).map((n) => n.url),
    };

    // ---- A4. The same Enter on the same link from another page (control) ----
    await openOverview();
    await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Runs/ }).click();
    await lib.settle(page);
    await page.reload({ waitUntil: "domcontentloaded" });
    await lib.settle(page);
    t = await tabTo((a) => a.where === "sidebar" && /^Approvals/.test(a.text));
    navBefore = framenavs.length;
    await press("Enter", 'control: Enter on "Approvals" from the Runs page');
    await page.waitForTimeout(3000);
    result.A4_controlFromRuns = { focused: t.on, landedOn: short(page.url()), mainFrameNavigations: framenavs.slice(navBefore).map((n) => n.url) };

    // ---- B. The chord shown in the top bar ----
    const hint = await page.locator("button.topbar-search").innerText().catch(() => "");
    const tryChord = async (chord) => {
      await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Recipes/ }).click();
      await lib.settle(page);
      await page.reload({ waitUntil: "domcontentloaded" });
      await lib.settle(page);
      const start = presses;
      await press(chord, "the palette chord");
      await page.waitForTimeout(600);
      const open = await page.locator("#cmdk-listbox").isVisible().catch(() => false);
      const out = { chord, opened: open };
      if (open) {
        out.focusInPalette = (await active(page)).label;
        out.optionsBeforeTyping = await page.locator('#cmdk-listbox [role="option"]').count();
        for (const ch of "appr") await press(ch, "type into the palette");
        await page.waitForTimeout(400);
        out.optionsAfterTyping = await page.evaluate(() => [...document.querySelectorAll('#cmdk-listbox [role="option"]')].map((o) => o.innerText.replace(/\s+/g, " ").trim()));
        out.highlighted = await page.evaluate(() => {
          const o = document.querySelector('#cmdk-listbox [role="option"][aria-selected="true"]');
          return o ? o.innerText.replace(/\s+/g, " ").trim() : null;
        });
        await lib.snap(page, record, dir, `B-palette-${chord.replace("+", "-")}`, `palette after typing "appr"`);
        await press("Enter", "Enter on the highlighted palette row");
        await page.waitForTimeout(2500);
        out.landedOn = short(page.url());
        out.focusAfter = (await active(page)).label;
        out.pressesToQueue = presses - start;
        if (/\/approvals/.test(page.url()) && (await page.locator("article.apc").count())) {
          const tt = await tabTo((a) => /Full params/.test(a.text), 60);
          out.tabsFromThereToFullParams = tt.reached ? tt.tabs : `not reached in ${tt.tabs}`;
        } else {
          out.tabsFromThereToFullParams = "no request card on screen (nothing pending)";
        }
      }
      return out;
    };
    result.B_palette = {
      chordShownInTopBar: hint.replace(/\s+/g, " ").trim(),
      platform: await page.evaluate(() => navigator.platform),
      control: await tryChord("Control+k"),
      meta: await tryChord("Meta+k"),
    };

    // ---- C. The "?" cheatsheet ----
    await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Approvals/ }).click();
    await lib.settle(page);
    await page.reload({ waitUntil: "domcontentloaded" });
    await lib.settle(page);
    const advertised = await page.evaluate(() => /\?\s*(for|to)?\s*(help|shortcuts|cheatsheet)/i.test(document.body.innerText) || Boolean([...document.querySelectorAll("kbd")].find((k) => k.innerText.trim() === "?")));
    await press("?", "the cheatsheet key");
    await page.waitForTimeout(700);
    const sheet = page.locator('[role="dialog"]').filter({ hasText: "Keyboard shortcuts" });
    const sheetOpen = await sheet.isVisible().catch(() => false);
    if (sheetOpen) await lib.snap(page, record, dir, "C-cheatsheet", 'after pressing "?"');
    const sheetText = sheetOpen ? (await sheet.innerText()).replace(/\n+/g, " | ") : null;
    const focusInSheet = sheetOpen ? (await active(page)).label : null;
    if (sheetOpen) await press("Escape", "close the cheatsheet");
    await page.waitForTimeout(400);
    result.C_cheatsheet = {
      questionMarkShownAnywhereOnQueuePage: advertised,
      opened: sheetOpen,
      text: sheetText,
      focusWhileOpen: focusInSheet,
      closedByEscape: sheetOpen ? !(await sheet.isVisible().catch(() => false)) : null,
      focusAfterClose: (await active(page)).label,
    };
  } else {
    // ---- D. Overview, a request waiting: Enter on the row's Approve button ----
    let request = c.pendingFromBridge(instance)[0] || null;
    if (!request) request = c.seedApproval(instance).request;
    result.request = { callId: `${request.callId.slice(0, 8)}…`, tool: request.toolName };
    await openOverview();
    await page.locator(".td-today-row").first().waitFor({ state: "visible", timeout: 30000 });
    await lib.snap(page, record, dir, "D0-overview-with-request", "Overview with one request waiting");
    result.D_rowText = (await page.locator(".td-today-row").first().innerText()).replace(/\s+/g, " ").trim();
    result.D_rowNamesTarget = /old-draft/.test(result.D_rowText);
    const t = await tabTo((a) => a.where === "page" && /^Approve$/.test(a.text));
    await lib.snap(page, record, dir, "D1-approve-focused", "Overview: the row's Approve button focused by Tab");
    const navBefore = framenavs.length;
    const failedBefore = record.failed.length;
    await press("Enter", 'Enter on the focused "Approve" button');
    await page.waitForTimeout(600);
    await lib.snap(page, record, dir, "D2-just-after-enter", "0.6 s after Enter on Approve");
    await page.waitForTimeout(4000);
    await lib.snap(page, record, dir, "D3-after-enter", "about 5 s after Enter on Approve");
    result.D_enterOnApprove = {
      tabsFromTopOfOverview: t.tabs,
      focused: t.on,
      dialogs: record.dialogs.map((d) => ({ type: d.type, message: d.message, answered: d.answered })),
      landedOn: short(page.url()),
      h1: await page.locator("h1").first().innerText().catch(() => null),
      mainFrameNavigations: framenavs.slice(navBefore).map((n) => n.url),
      toastsNow: await page.evaluate(() => [...document.querySelectorAll("[data-toast-viewport] > div")].map((e) => e.innerText.trim())),
      requestsCutOff: record.failed.slice(failedBefore).map((f) => `${f.error || f.status} ${f.method} ${short(f.url)}`),
      stillPending: c.pendingFromBridge(instance).length,
      agentOutcome: JSON.stringify(c.readOutcome(instance)).slice(0, 240),
      draftExists: c.draftExists(instance),
    };
  }

  result.totalKeyPresses = presses;
  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();
  for (const [k, v] of Object.entries(result)) {
    if (/^[A-D]\d?_/.test(k)) console.log(`[${instance}] ${k}: ${JSON.stringify(v)}`);
  }
  console.log(`[${instance}] Overview footer hint: ${JSON.stringify(result.overviewFooterHint)}`);
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
