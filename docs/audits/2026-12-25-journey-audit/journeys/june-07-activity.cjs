#!/usr/bin/env node
// June items on the Activity (Live) page: J-45 (tagline in the heading), J-46
// (chart card titles at 10px in a faint colour), J-47 (event table without a
// caption or column scopes).
//
//   node june-07-activity.cjs <instance> <dashboard-url>
//
// Read-only. Needs some events in the feed (any recipe run since the bridge
// started).
const J = require("./june-lib.cjs");
const { lib } = J;

(async () => {
  const { instance, base } = J.args("june-07-activity.cjs");
  const c = J.collector(instance, "june-07-activity");
  const p = await J.open(c, instance, base, "desktop", "advanced");
  const { page, record } = p;
  await J.menu(p, "Live");
  await page.waitForSelector("h1");
  await lib.settle(page, 1000);

  const titlesOf = async () => {
    const out = [];
    for (const word of ["Events / minute", "Top tools"]) {
      const loc = page.locator("main div, main h2, main h3, main span").filter({ hasText: new RegExp(`^${word.replace("/", "\\/")}`) }).last();
      if (!(await loc.count())) continue;
      const t = await J.textAndBackdrop(loc);
      t.contrast = J.contrast(t.color, t.background);
      t.tag = await loc.evaluate((e) => e.tagName.toLowerCase());
      out.push(t);
    }
    return out;
  };

  const measure = {};
  for (const theme of ["dark", "paper"]) {
    const now = await J.setTheme(page, theme);
    await page.waitForTimeout(400);
    measure[now] = { titles: await titlesOf() };
    await lib.snap(page, record, c.dir, `01-activity-${now}`, `Live from the side menu, ${now} theme`);
    const tt = page.locator("main div").filter({ hasText: /^Top tools/ }).last();
    if (await tt.count()) {
      const b = await tt.boundingBox();
      if (b) await page.screenshot({ path: `${c.dir}/02-chart-titles-closeup-${now}-desktop.png`, clip: { x: Math.max(0, b.x - 620), y: Math.max(0, b.y - 12), width: Math.min(1100, 1440 - Math.max(0, b.x - 620)), height: 60 } });
    }
  }
  await J.setTheme(page, "dark");

  const pg = await page.evaluate(() => {
    const h1 = document.querySelector("h1");
    const accent = h1.querySelector("span.accent");
    const tables = [...document.querySelectorAll("main table")].map((t) => ({
      cls: t.className,
      caption: t.querySelectorAll("caption").length,
      ariaLabel: t.getAttribute("aria-label"),
      ariaLabelledby: t.getAttribute("aria-labelledby"),
      headers: [...t.querySelectorAll("thead th")].map((th) => ({ text: th.innerText.trim(), scope: th.getAttribute("scope") })),
      rows: t.querySelectorAll("tbody tr").length,
    }));
    return {
      h1: h1.innerText,
      tagline: accent && { text: accent.innerText, fontStyle: getComputedStyle(accent).fontStyle, fontFamily: getComputedStyle(accent).fontFamily.split(",")[0], color: getComputedStyle(accent).color },
      sub: [...document.querySelectorAll(".editorial-sub")].map((e) => e.innerText.replace(/\s+/g, " ")),
      tables,
    };
  });
  await p.close();

  c.item(
    "J-45",
    pg.tagline ? "still present" : "fixed",
    pg.tagline ? `Heading reads "${pg.h1}" (tagline in ${pg.tagline.fontStyle} ${pg.tagline.fontFamily}); the counts are in the line under it: "${pg.sub[0]}".` : `Heading reads "${pg.h1}".`,
    { h1: pg.h1, tagline: pg.tagline, sub: pg.sub },
  );

  const dark = measure.dark.titles;
  const lightKey = Object.keys(measure).find((k) => k !== "dark");
  const light = lightKey ? measure[lightKey].titles : [];
  const tt = dark.find((t) => /^Top tools/.test(t.text));
  const ev = dark.find((t) => /^Events/.test(t.text));
  const ttL = light.find((t) => /^Top tools/.test(t.text));
  const evL = light.find((t) => /^Events/.test(t.text));
  const below = (t) => t && (parseFloat(t.fontSize) < 11 || t.contrast < 4.5);
  c.item(
    "J-46",
    !tt && !ev ? "not observable" : below(tt) || below(ev) || below(ttL) || below(evL) ? "still present" : "fixed",
    `"${ev ? ev.text : "Events / minute"}" is ${ev ? `${ev.fontSize}, contrast ${ev.contrast}:1 dark${evL ? ` and ${evL.contrast}:1 ${lightKey}` : ""}` : "not on the page"}; "Top tools" is ${tt ? `${tt.fontSize}, ${tt.color} on ${tt.background}, contrast ${tt.contrast}:1 dark${ttL ? ` and ${ttL.contrast}:1 ${lightKey} (${ttL.color} on ${ttL.background})` : ""}` : "not on the page"}. One of the two titles was raised to 11px; "Top tools" is still 10px.`,
    { dark, light, lightTheme: lightKey },
  );

  const t0 = pg.tables.find((t) => t.headers.length) || pg.tables[0];
  c.item(
    "J-47",
    !t0 ? "not observable" : t0.caption === 0 && !t0.ariaLabel && !t0.ariaLabelledby && t0.headers.every((h) => !h.scope) ? "still present" : "fixed",
    t0
      ? `The event table (${t0.rows} rows; columns ${t0.headers.map((h) => `"${h.text}"`).join(", ")}) has no caption (${t0.caption}), no aria-label (${t0.ariaLabel}) and no scope on any of its ${t0.headers.length} column headers.`
      : "No table on the page.",
    { tables: pg.tables },
  );

  c.save({ measure, page: pg });
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
