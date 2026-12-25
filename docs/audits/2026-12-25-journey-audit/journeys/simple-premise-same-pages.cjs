#!/usr/bin/env node
// Journey: simple-premise-same-pages
//
// Question: does the mode change anything a person sees INSIDE a page, or only
// the menu around it? Each of the nine pages of the Simple menu is opened in
// Simple, then the mode control is clicked once and the same nine are opened
// in Advanced, and the two are compared: headings, every link, every button,
// and the page's text with clock times and counters-of-time blanked.
//
//   node simple-premise-same-pages.cjs <instance> <dashboard-url>
//
// Desktop only (the control cannot be seen at phone size). Fresh profile, mode
// left to the dashboard until the one click on the control. Writes
// same-pages.json and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/same-pages/.
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

async function pageFace(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    // Blank what changes with the clock, so two visits a minute apart compare equal.
    const still = (s) =>
      clean(s)
        .replace(/\b\d{1,2}:\d{2}(:\d{2})?( ?[AP]M)?\b/g, "<time>")
        .replace(/\b\d+(d|h|m|s)( \d+(h|m|s))? ago\b/g, "<ago>")
        .replace(/\bbridge \d+(d|h|m|s)( \d+(h|m|s))?\b/g, "bridge <uptime>")
        .replace(/\b(halted|started|filed|last finished) <ago>/g, "$1 <ago>")
        .replace(/\bhalted \d+(h|m|s)( \d+(m|s))?\b/g, "halted <ago>")
        .replace(/\bjust now\b/g, "<ago>")
        // Any remaining running clock: "204m 36s remaining", "Uptime: 35m 35s".
        .replace(/\b\d+(d|h|m|s)( \d+(h|m|s))*\b/g, "<duration>");
    const main = document.querySelector("main#main-content");
    const header = document.querySelector("header.app-header");
    const list = (root, sel, f) => [...root.querySelectorAll(sel)].filter(visible).map(f);
    return {
      headings: list(main, "h1, h2, h3", (h) => `${h.tagName.toLowerCase()}: ${still(h.innerText)}`),
      links: list(main, "a[href]", (a) => `${still(a.innerText) || a.getAttribute("aria-label") || "(no text)"} → ${a.getAttribute("href")}`),
      buttons: list(main, "button, [role='button']", (b) => still(b.innerText) || b.getAttribute("aria-label") || "(no text)"),
      text: still(main.innerText),
      topBarLinks: list(header, "a[href]", (a) => `${still(a.innerText) || a.getAttribute("aria-label")} → ${a.getAttribute("href")}`),
      topBarButtons: list(header, "button", (b) => still(b.innerText) || b.getAttribute("aria-label")),
      tabTitle: document.title,
    };
  });
}

const diff = (a, b) => {
  const count = (xs) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());
  const ca = count(a);
  const cb = count(b);
  const onlyA = [];
  const onlyB = [];
  for (const [k, n] of ca) if ((cb.get(k) ?? 0) < n) onlyA.push(k);
  for (const [k, n] of cb) if ((ca.get(k) ?? 0) < n) onlyB.push(k);
  return { onlyInSimple: onlyA, onlyInAdvanced: onlyB };
};

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("same-pages");
  const out = { journey: "simple-premise-same-pages", instance, base, at: new Date().toISOString(), pages: [] };
  const prof = await sp.openProfile("desktop");
  const { page, record } = prof;
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  const simpleMenu = await sp.readMenu(page, base);
  out.simple = { control: (await sp.modeState(page)).toggleText, menu: simpleMenu.map((m) => `${m.section} / ${m.label} → ${m.path}`) };

  const faces = {};
  for (const item of simpleMenu) {
    await sp.clickMenu(page, "desktop", item.label);
    await sp.settle(page, 2200);
    faces[item.path] = { simple: await pageFace(page) };
    await page.screenshot({ path: path.join(dir, `${item.path === "/" ? "overview" : item.path.slice(1)}-simple.png`) });
  }

  // One click on the control.
  await page.locator("button.nav-mode-toggle").click();
  await page.waitForTimeout(500);
  const advMenu = await sp.readMenu(page, base);
  out.advanced = { control: (await sp.modeState(page)).toggleText, menu: advMenu.map((m) => `${m.section} / ${m.label} → ${m.path}`) };
  await sp.snap(page, record, dir, "menu-after-one-click-on-the-control", "clicked the mode control once");

  for (const item of simpleMenu) {
    const adv = advMenu.find((m) => m.path === item.path);
    await sp.clickMenu(page, "desktop", adv.label);
    await sp.settle(page, 2200);
    faces[item.path].advanced = await pageFace(page);
    await page.screenshot({ path: path.join(dir, `${item.path === "/" ? "overview" : item.path.slice(1)}-advanced.png`) });
    const s = faces[item.path].simple;
    const a = faces[item.path].advanced;
    const d = {
      headings: diff(s.headings, a.headings),
      links: diff(s.links, a.links),
      buttons: diff(s.buttons, a.buttons),
      topBarLinks: diff(s.topBarLinks, a.topBarLinks),
      topBarButtons: diff(s.topBarButtons, a.topBarButtons),
    };
    const same = (x) => x.onlyInSimple.length === 0 && x.onlyInAdvanced.length === 0;
    out.pages.push({
      simpleLabel: item.label,
      advancedLabel: adv.label,
      path: item.path,
      tabTitleSame: s.tabTitle === a.tabTitle,
      headingsSame: same(d.headings),
      linksSame: same(d.links),
      buttonsSame: same(d.buttons),
      textSame: s.text === a.text,
      counts: { headings: s.headings.length, links: s.links.length, buttons: s.buttons.length, textLength: s.text.length },
      differences: Object.fromEntries(Object.entries(d).filter(([, v]) => !same(v))),
      firstTextDifference:
        s.text === a.text
          ? null
          : (() => {
              let i = 0;
              while (i < s.text.length && s.text[i] === a.text[i]) i++;
              return { simple: s.text.slice(Math.max(0, i - 40), i + 60), advanced: a.text.slice(Math.max(0, i - 40), i + 60) };
            })(),
    });
  }
  out.pagesWhoseBodyDiffersByMode = out.pages.filter((p) => !(p.headingsSame && p.linksSame && p.buttonsSame)).map((p) => p.simpleLabel);
  out.topBarDiffers = out.pages.some((p) => p.differences.topBarButtons || p.differences.topBarLinks);
  await prof.close();
  sp.writeResult(path.join(dir, "same-pages.json"), out);
  for (const p of out.pages) {
    console.log(`${p.simpleLabel.padEnd(17)} (${p.advancedLabel} in Advanced): headings ${p.headingsSame ? "same" : "DIFFER"}, links ${p.linksSame ? "same" : "DIFFER"} (${p.counts.links}), buttons ${p.buttonsSame ? "same" : "DIFFER"} (${p.counts.buttons}), text ${p.textSame ? "same" : "differs"}`);
    for (const [k, v] of Object.entries(p.differences)) console.log(`     ${k}: only in Simple ${JSON.stringify(v.onlyInSimple).slice(0, 200)} | only in Advanced ${JSON.stringify(v.onlyInAdvanced).slice(0, 200)}`);
  }
  console.log(`pages whose body differs by mode: ${out.pagesWhoseBodyDiffersByMode.join(", ") || "none"}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
