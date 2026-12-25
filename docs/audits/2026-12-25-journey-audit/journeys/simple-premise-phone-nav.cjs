#!/usr/bin/env node
// Journey: simple-premise-phone-nav
//
// Question: at phone size, what do the bottom bar and its "More" sheet offer,
// in the words used; how does that compare with the Simple menu; and can the
// person see or change the mode at all?
//
//   node simple-premise-phone-nav.cjs <instance> <dashboard-url>
//
// Fresh profile at 390x844, mode left to the dashboard. Every move is a tap on
// a visible control. Writes phone-nav.json and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/phone-nav/.
const path = require("node:path");
const { chromium } = require("playwright");
const sp = require("./simple-premise-lib.cjs");

/** A pattern that matches a label exactly, whatever characters it holds. */
function exactly(text) {
  return new RegExp("^" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
}

async function bottomBar(page) {
  return page.evaluate(() => {
    const visible = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
    const bar = document.querySelector("nav.mobile-bottom-nav");
    if (!bar || !visible(bar)) return null;
    return [...bar.querySelectorAll(".mobile-bottom-nav-item")].map((el) => ({
      text: (el.innerText || "").replace(/\s+/g, " ").trim(),
      kind: el.tagName === "A" ? "link" : "button",
      href: el.getAttribute("href"),
      ariaLabel: el.getAttribute("aria-label"),
      highlighted: el.classList.contains("is-active"),
    }));
  });
}

async function moreSheet(page) {
  return page.evaluate(() => {
    const sheet = document.querySelector("#mobile-more-sheet");
    if (!sheet) return null;
    return [...sheet.querySelectorAll("a")].map((a) => ({
      text: (a.innerText || "").replace(/\s+/g, " ").trim(),
      href: a.getAttribute("href"),
      highlighted: a.classList.contains("is-active"),
    }));
  });
}

/** Any visible words on screen that name the mode, or a control that changes it. */
async function modeWords(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const hits = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const t = walker.currentNode.nodeValue.replace(/\s+/g, " ").trim();
      if (!t) continue;
      if (!/\b(simple|advanced)\b/i.test(t) && !/\b(full|shorter|simpler) menu\b/i.test(t)) continue;
      const el = walker.currentNode.parentElement;
      if (!el || !visible(el)) continue;
      hits.push({ text: t.slice(0, 120), tag: el.tagName.toLowerCase(), cls: typeof el.className === "string" ? el.className.slice(0, 60) : "" });
    }
    const toggle = document.querySelector("button.nav-mode-toggle");
    return {
      visibleWords: hits,
      togglePresentInPage: !!toggle,
      toggleVisible: !!toggle && visible(toggle),
      toggleDisplay: toggle ? getComputedStyle(toggle).display : null,
      toggleText: toggle ? toggle.textContent.trim() : null,
    };
  });
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("phone-nav");
  const out = { journey: "simple-premise-phone-nav", instance, base, at: new Date().toISOString() };

  const prof = await sp.openProfile("phone", { trace: path.join(dir, "trace-phone.zip") });
  const { page, record } = prof;
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  out.landing = await sp.modeState(page);
  await sp.snap(page, record, dir, "01-landing", "signed in on a phone-sized screen");

  // The bottom bar, as shown.
  out.bottomBar = await bottomBar(page);
  out.modeOnLanding = await modeWords(page);

  // The menu behind the top-left button.
  await page.getByRole("button", { name: "Open navigation" }).first().click();
  await page.waitForTimeout(500);
  await sp.snap(page, record, dir, "02-drawer-open", "tapped the top-left menu button");
  out.drawerMenu = await sp.readMenu(page, base);
  out.modeInDrawer = await modeWords(page);
  out.drawerExtras = await page.evaluate(() => {
    const aside = document.querySelector("aside.app-sidebar");
    return {
      text: (aside?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 400),
      buttons: [...(aside?.querySelectorAll("button") ?? [])].map((b) => (b.innerText || b.getAttribute("aria-label") || "").trim()),
    };
  });
  // The button that opened the drawer is now underneath it. Is it reachable?
  out.drawerCoversItsOwnButton = await page.evaluate(() => {
    const b = document.querySelector("button.mobile-menu-btn");
    const r = b.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { buttonLabel: b.getAttribute("aria-label"), elementOnTop: top ? `${top.tagName.toLowerCase()}.${String(top.className).split(" ")[0]} "${(top.innerText || "").trim().slice(0, 30)}"` : null, covered: !!top && !b.contains(top) };
  });
  out.drawerClosedByTappingBeside = await sp.closeDrawer(page);
  out.drawerOpenAfterTap = (await page.locator("button.mobile-menu-btn[aria-expanded='true']").count()) > 0;

  // The "More" sheet.
  await page.locator("nav.mobile-bottom-nav button.mobile-bottom-nav-item").first().click();
  await page.waitForTimeout(500);
  await sp.snap(page, record, dir, "03-more-sheet", 'tapped "More" in the bottom bar');
  out.moreSheet = await moreSheet(page);
  out.modeInMoreSheet = await modeWords(page);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // Compare the three lists by destination.
  const simple = out.drawerMenu;
  const bar = (out.bottomBar ?? []).filter((b) => b.kind === "link").map((b) => ({ ...b, path: sp.appPath(b.href, base) }));
  const more = (out.moreSheet ?? []).map((m) => ({ ...m, path: sp.appPath(m.href, base) }));
  out.comparison = {
    simpleItems: simple.map((s) => {
      const inBar = bar.find((b) => b.path === s.path);
      const inMore = more.find((m) => m.path === s.path);
      return {
        simpleLabel: s.label,
        path: s.path,
        bottomBarLabel: inBar ? inBar.text : null,
        moreSheetLabel: inMore ? inMore.text : null,
        sameWords: (inBar ? inBar.text : inMore ? inMore.text : null) === s.label,
      };
    }),
    phoneOnlyItems: [...bar, ...more]
      .filter((x) => !simple.some((s) => s.path === x.path))
      .map((x) => ({ where: bar.includes(x) ? "bottom bar" : "More sheet", label: x.text, path: x.path })),
  };
  out.counts = {
    simpleMenu: simple.length,
    bottomBarLinks: bar.length,
    moreSheet: more.length,
    phoneItemsNotInSimpleMenu: out.comparison.phoneOnlyItems.length,
    simpleItemsUnderOtherWords: out.comparison.simpleItems.filter((x) => !x.sameWords).length,
  };

  // Tap every bottom-bar and More item once: where it lands, in its own words.
  out.destinations = [];
  for (const b of bar) {
    await page.locator("nav.mobile-bottom-nav a.mobile-bottom-nav-item").filter({ hasText: b.text }).first().click();
    await sp.settle(page, 1200);
    const heads = await sp.headings(page);
    const mode = await sp.modeState(page);
    out.destinations.push({ via: "bottom bar", tapped: b.text, arrivedAt: mode.path, tabTitle: heads.tabTitle, heading: heads.h1[0] ?? heads.firstHeading, bottomBarHighlighted: ((await bottomBar(page)) ?? []).filter((x) => x.highlighted).map((x) => x.text) });
  }
  let shot = 4;
  for (const m of more) {
    await page.locator("nav.mobile-bottom-nav button.mobile-bottom-nav-item").first().click();
    await page.waitForTimeout(350);
    await page.locator("#mobile-more-sheet a").filter({ hasText: exactly(m.text) }).first().click();
    await sp.settle(page, 1200);
    const heads = await sp.headings(page);
    const mode = await sp.modeState(page);
    const entry = { via: "More sheet", tapped: m.text, arrivedAt: mode.path, tabTitle: heads.tabTitle, heading: heads.h1[0] ?? heads.firstHeading, inSimpleMenu: simple.some((s) => s.path === m.path), bottomBarHighlighted: ((await bottomBar(page)) ?? []).filter((x) => x.highlighted).map((x) => x.text) };
    if (!entry.inSimpleMenu && shot < 9) {
      entry.screenshot = await sp.snap(page, record, dir, `${String(shot).padStart(2, "0")}-more-${m.text.replace(/\W+/g, "-").toLowerCase()}`, `More → "${m.text}"`);
      shot++;
    }
    out.destinations.push(entry);
  }

  // Settings is where a person would look for a preference. Does it name the mode?
  await sp.clickMenu(page, "phone", simple[simple.length - 1].label);
  await sp.settle(page, 1200);
  out.modeOnSettings = await modeWords(page);
  out.settingsPageMentionsMode = await page.evaluate(() => /\b(simple|advanced) (mode|menu|navigation)\b/i.test(document.querySelector("main#main-content")?.innerText ?? ""));
  await page.screenshot({ path: path.join(dir, "10-settings-phone-full.png"), fullPage: true });
  out.modeAtEnd = await sp.modeState(page);
  out.record = { consoleErrors: record.consoleErrors.slice(0, 10), failed: record.failed.slice(0, 10) };
  await prof.close();

  // At which widths can the control be seen? An ordinary window, resized.
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const wp = await ctx.newPage();
  await sp.signIn(wp, base, instance);
  await sp.waitForMenu(wp);
  await sp.settle(wp);
  out.widths = [];
  for (const [w, h] of [[1440, 900], [1024, 768], [900, 800], [861, 800], [860, 800], [844, 390], [800, 800], [769, 800], [768, 800], [600, 800], [390, 844]]) {
    await wp.setViewportSize({ width: w, height: h });
    await wp.waitForTimeout(300);
    const s = await wp.evaluate(() => {
      const visible = (el) => !!el && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
      const aside = document.querySelector("aside.app-sidebar");
      const r = aside ? aside.getBoundingClientRect() : null;
      return {
        modeControlVisible: visible(document.querySelector("button.nav-mode-toggle")),
        sideMenuOnScreen: !!r && r.right > 1 && r.left < window.innerWidth && visible(aside),
        bottomBarVisible: visible(document.querySelector("nav.mobile-bottom-nav")),
        jumpToAnythingVisible: visible(document.querySelector("button.topbar-search")),
        menuButtonVisible: visible(document.querySelector("button.mobile-menu-btn")),
      };
    });
    out.widths.push({ width: w, height: h, ...s });
    if (w === 800 || w === 844) await wp.screenshot({ path: path.join(dir, `11-width-${w}.png`) });
  }
  await browser.close();

  sp.writeResult(path.join(dir, "phone-nav.json"), out);
  console.log(`bottom bar: ${(out.bottomBar ?? []).map((b) => b.text).join(" | ")}`);
  console.log(`More sheet (${more.length}): ${more.map((m) => m.text).join(", ")}`);
  console.log(`Simple menu (${simple.length}): ${simple.map((s) => s.label).join(", ")}`);
  console.log(`phone items not in the Simple menu: ${out.counts.phoneItemsNotInSimpleMenu}; Simple items under other words on the phone: ${out.counts.simpleItemsUnderOtherWords}`);
  console.log(`mode control visible at 390 wide: ${out.modeOnLanding.toggleVisible}; words naming the mode on screen: landing ${out.modeOnLanding.visibleWords.length}, drawer ${out.modeInDrawer.visibleWords.length}, More ${out.modeInMoreSheet.visibleWords.length}, Settings ${out.modeOnSettings.visibleWords.length}`);
  console.log(`widths where the control is visible: ${out.widths.filter((w) => w.modeControlVisible).map((w) => w.width).join(", ")}; hidden: ${out.widths.filter((w) => !w.modeControlVisible).map((w) => w.width).join(", ")}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
