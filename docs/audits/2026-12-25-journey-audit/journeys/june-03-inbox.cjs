#!/usr/bin/env node
// June items on the Inbox: J-10 (tagline in the heading, counts apart), J-11
// (the ✕ on the phone-delivery banner is small and faint), J-12 (messages are
// toggle buttons with no list around them), J-13 (Archive and Delete confirm
// through the browser's own dialog).
//
//   node june-03-inbox.cjs <instance> <dashboard-url>
//
// Needs at least one inbox item (harness: seed.sh <instance> first-run).
// Archive and Delete are pressed and then CANCELLED in the dialog, so nothing
// is removed.
const J = require("./june-lib.cjs");
const { lib } = J;

const read = (page) =>
  page.evaluate(() => {
    const box = (e) => {
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
    };
    const h1 = document.querySelector("h1");
    const accent = h1 && h1.querySelector("span.accent");
    const pills = [...document.querySelectorAll(".inbox-head-pill")];
    const list = document.querySelector(".inbox-list-scroll");
    const items = list ? [...list.children] : [];
    const banner = [...document.querySelectorAll("aside[role='note']")].find((a) => /Get your inbox on your phone/.test(a.innerText));
    const x = document.querySelector("button[aria-label='Dismiss inbox delivery hint']");
    const reader = document.querySelector(".inbox-action-danger");
    return {
      vw: innerWidth,
      vh: innerHeight,
      h1: h1 && { text: h1.innerText, cls: h1.className, box: box(h1) },
      tagline: accent && { text: accent.innerText, fontStyle: getComputedStyle(accent).fontStyle, fontFamily: getComputedStyle(accent).fontFamily.split(",")[0], box: box(accent) },
      pills: pills.map((p) => ({ text: p.innerText, box: box(p), parent: p.parentElement.className })),
      sub: [...document.querySelectorAll(".editorial-sub")].map((e) => e.innerText),
      list: list && {
        tag: list.tagName.toLowerCase(),
        role: list.getAttribute("role"),
        ariaLabel: list.getAttribute("aria-label"),
        children: items.map((k) => ({ tag: k.tagName.toLowerCase(), role: k.getAttribute("role"), pressed: k.getAttribute("aria-pressed"), selected: k.getAttribute("aria-selected"), current: k.getAttribute("aria-current") })),
        firstItemBox: box(items[0]),
      },
      listSemanticsAnywhere: document.querySelectorAll("main [role='listbox'], main [role='option'], main [role='list'], .inbox-list-scroll ul, .inbox-list-scroll ol").length,
      categoryChips: [...document.querySelectorAll(".inbox-cat-btn")].map((b) => ({ text: b.innerText, pressed: b.getAttribute("aria-pressed") })),
      banner: banner && { box: box(banner), text: banner.innerText.replace(/\s+/g, " ").slice(0, 200) },
      dismiss: x && { box: box(x), text: x.innerText, padding: getComputedStyle(x).padding, fontSize: getComputedStyle(x).fontSize },
      readerActionsBox: box(reader),
      readerTitle: (document.querySelector(".inbox-reader h2, .inbox-reader h1, .inbox-reader-title") || {}).innerText || null,
    };
  });

(async () => {
  const { instance, base } = J.args("june-03-inbox.cjs");
  const c = J.collector(instance, "june-03-inbox");
  const out = {};

  for (const size of ["desktop", "phone"]) {
    const p = await J.open(c, instance, base, size, size === "desktop" ? "advanced" : "simple");
    const { page, record } = p;
    if (size === "phone") {
      await page.locator("nav.mobile-bottom-nav a", { hasText: "Inbox" }).click();
      await lib.settle(page, 1200);
    } else {
      await J.menu(p, "Inbox");
    }
    await page.waitForSelector("h1");
    await lib.snap(page, record, c.dir, "01-inbox", `${size}: opened Inbox from the ${size === "phone" ? "bottom bar" : "side menu"}`);
    await page.screenshot({ path: `${c.dir}/01-inbox-fullpage-${size}.png`, fullPage: true });
    const m = await read(page);
    const x = page.locator("button[aria-label='Dismiss inbox delivery hint']");
    if (await x.count()) {
      m.dismissPaint = await J.textAndBackdrop(x);
      m.dismissContrast = J.contrast(m.dismissPaint.color, m.dismissPaint.background);
      await x.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      const b = await x.boundingBox();
      if (b) {
        await page.screenshot({
          path: `${c.dir}/02-banner-dismiss-closeup-${size}.png`,
          clip: { x: Math.max(0, b.x - 200), y: Math.max(0, b.y - 30), width: Math.min(260, m.vw - Math.max(0, b.x - 200)), height: 82 },
        });
      }
    }
    out[size] = m;

    if (size === "desktop") {
      // J-13: press each, read the dialog, cancel it.
      const before = c.data.dialogs.length;
      await page.locator(".inbox-action-muted", { hasText: "Archive" }).click();
      await page.waitForTimeout(500);
      await page.locator(".inbox-action-danger", { hasText: "Delete permanently" }).click();
      await page.waitForTimeout(500);
      out.dialogs = c.data.dialogs.slice(before);
      out.inPageDialogAfter = await page.locator("[role='dialog'], [role='alertdialog']").count();
      out.itemsAfterCancel = await page.locator(".inbox-list-scroll > .inbox-item").count();
    }
    await p.close();
  }

  const d = out.desktop;
  const ph = out.phone;

  c.item(
    "J-10",
    d.tagline ? "still present" : "fixed",
    d.tagline
      ? `Heading reads "${d.h1.text}" (tagline "${d.tagline.text}" in ${d.tagline.fontStyle} ${d.tagline.fontFamily}); the count is a separate pill ${d.pills.map((p) => `"${p.text}"`).join(", ")} ${d.pills[0] ? `${d.pills[0].box.x - (d.h1.box.x + d.h1.box.w)}px to the right of the heading and ${d.pills[0].box.y - d.h1.box.y}px below its top` : ""}.`
      : `Heading reads "${d.h1 && d.h1.text}".`,
    { desktop: { h1: d.h1, tagline: d.tagline, pills: d.pills }, phone: { h1: ph.h1, pills: ph.pills } },
  );

  const small = (m) => m.dismiss && (m.dismiss.box.w < 44 || m.dismiss.box.h < 44);
  c.item(
    "J-11",
    d.dismiss ? (small(ph) || small(d) ? "still present" : "fixed") : "changed",
    d.dismiss
      ? `The "✕" on "Get your inbox on your phone" is ${ph.dismiss ? `${ph.dismiss.box.w}×${ph.dismiss.box.h} px at phone size` : "(no banner at phone size)"} and ${d.dismiss.box.w}×${d.dismiss.box.h} px at desktop; drawn ${d.dismissPaint.color} on ${d.dismissPaint.background}, contrast ${d.dismissContrast}:1${ph.dismissContrast ? ` (phone ${ph.dismissContrast}:1)` : ""}.`
      : "The phone-delivery banner is not on the page.",
    { desktop: { dismiss: d.dismiss, paint: d.dismissPaint, contrast: d.dismissContrast, banner: d.banner }, phone: { dismiss: ph.dismiss, paint: ph.dismissPaint, contrast: ph.dismissContrast, banner: ph.banner, firstItemBox: ph.list && ph.list.firstItemBox } },
  );

  const toggles = d.list ? d.list.children.filter((k) => k.tag === "button" && k.pressed !== null).length : 0;
  c.item(
    "J-12",
    d.list && toggles > 0 && !d.list.role && d.listSemanticsAnywhere === 0 ? "still present" : d.list ? "fixed" : "not observable",
    d.list
      ? `${d.list.children.length} messages, each a button with aria-pressed (${d.list.children.map((k) => k.pressed).join(", ")}); their container is a ${d.list.tag} with no role; no list, listbox or option anywhere in the page (${d.listSemanticsAnywhere}). The four category chips above are aria-pressed buttons too.`
      : "No message list on the page.",
    { list: d.list, categoryChips: d.categoryChips },
  );

  const native = (out.dialogs || []).filter((x) => x.type === "confirm");
  c.item(
    "J-13",
    native.length >= 2 ? "still present" : native.length === 0 && out.inPageDialogAfter > 0 ? "fixed" : "still present",
    native.length
      ? `Both buttons raise the browser's own confirm box: ${native.map((x) => `"${x.message}"`).join(" and ")}. Cancelled both; ${out.itemsAfterCancel} messages still listed.`
      : `No native dialog seen (in-page dialogs: ${out.inPageDialogAfter}).`,
    { dialogs: out.dialogs, itemsAfterCancel: out.itemsAfterCancel },
  );

  c.save({ measurements: out });
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
