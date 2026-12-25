#!/usr/bin/env node
// Target size (WCAG 2.2 success criterion 2.5.8, minimum 24 by 24 CSS pixels).
//
//   node a11y-perf-05-targets.cjs <instance> <dashboard-url>
//
// Measures every control a person can hit on the approvals queue (one request
// waiting), on Butler and on the automations list (the screen where axe-core
// reports its target-size rule), at 1440x900 and at 390x844, and on the
// phone's bottom bar and its "More" sheet. Fresh profile (Simple menu), default theme.
// Nothing is pressed except the menu items that lead to the screens and the
// "More" button.
//
// For each control: its size in CSS pixels, and when it is under 24 in either
// direction, whether the criterion's spacing exception saves it (a circle 24
// px across, centred on the control, touches no other control and no other
// small control's circle; a small control inside a larger pressable thing
// fails it, because the space round it belongs to the larger one) or its
// inline exception (a link inside a sentence).
//
// Writes evidence/a11y-perf/<instance>/05-targets/: targets.json, targets.md
// and one picture per screen.
const fs = require("node:fs");
const path = require("node:path");
const ap = require("./a11y-perf-lib.cjs");

function targets() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const sel =
    "a[href], button, input:not([type='hidden']), select, textarea, summary, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='tab'], [role='menuitem'], [role='option'], [tabindex]:not([tabindex='-1'])";
  const region = (el) => {
    if (el.closest("nav.mobile-bottom-nav")) return "bottom bar";
    if (el.closest("#mobile-more-sheet")) return "More sheet";
    if (el.closest("aside.app-sidebar")) return "side menu";
    if (el.closest("header")) return "top bar";
    if (el.closest("article.apc")) return "request card";
    if (el.closest("main.butler")) return "Butler";
    return "page";
  };
  const short = (el) => {
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    return el.tagName.toLowerCase() + (cls.length ? `.${cls.join(".")}` : "");
  };
  const all = [];
  for (const el of document.querySelectorAll(sel)) {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.right <= 0 || r.bottom <= 0 || r.left >= vw + 2000) continue;
    const cs = getComputedStyle(el);
    const parent = el.parentElement;
    const siblingsText = parent
      ? [...parent.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim().length > 1)
      : false;
    all.push({
      el,
      name: (el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("title") || el.getAttribute("placeholder") || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60),
      what: short(el),
      region: region(el),
      w: Math.round(r.width * 10) / 10,
      h: Math.round(r.height * 10) / 10,
      x: Math.round(r.left),
      y: Math.round(r.top + window.scrollY),
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      disabled: el.matches(":disabled, [aria-disabled='true']"),
      inline: cs.display === "inline" && siblingsText,
      onScreenWidth: Math.max(0, Math.round(Math.min(r.right, vw) - Math.max(r.left, 0))),
      small: r.width < 24 || r.height < 24,
    });
  }
  const circleHitsRect = (cx, cy, rad, q) => {
    const dx = Math.max(q.left - cx, 0, cx - q.right);
    const dy = Math.max(q.top - cy, 0, cy - q.bottom);
    return dx * dx + dy * dy < rad * rad;
  };
  for (const t of all) {
    if (!t.small) {
      t.verdict = "24 by 24 or larger";
      continue;
    }
    if (t.inline) {
      t.verdict = "under 24, exempt: link inside a sentence";
      continue;
    }
    let clash = null;
    for (const o of all) {
      if (o === t || t.el.contains(o.el)) continue;
      if (o.el.contains(t.el)) {
        // A small control inside a larger thing that is itself pressable: the
        // space round the small one belongs to the larger one.
        clash = { with: o.name || o.what, kind: "it sits inside another control" };
        break;
      }
      if (o.small) {
        const d = Math.hypot(o.cx - t.cx, o.cy - t.cy);
        if (d < 24) {
          clash = { with: o.name || o.what, gap: Math.round(d * 10) / 10, kind: "another small control's circle" };
          break;
        }
      } else if (circleHitsRect(t.cx, t.cy, 12, o.rect)) {
        clash = { with: o.name || o.what, kind: "another control" };
        break;
      }
    }
    t.verdict = clash ? "under 24 and too close to its neighbour" : "under 24, passes by spacing";
    if (clash) t.clash = clash;
  }
  return all.map(({ el, rect, cx, cy, ...keep }) => keep);
}

(async () => {
  const { instance, base } = ap.args();
  const dir = ap.evidenceDir(instance, "05-targets");
  const waiting = await ap.ensurePending(instance);
  const out = { instance, base, at: new Date().toISOString(), screens: [] };
  for (const size of ["desktop", "phone"]) {
    const prof = await ap.openProfile(size);
    const ctx = { base, instance, size, menu: "simple", callId: waiting.callId };
    try {
      await ap.lib.signIn(prof.page, base, instance);
      await ap.lib.settle(prof.page, 1500);
      for (const key of ["approvals", "butler", "automations"]) {
        const reachedBy = await ap.reach(prof.page, key, ctx);
        await ap.lib.settle(prof.page, 1800);
        await prof.page.evaluate(() => window.scrollTo(0, 0));
        const list = await prof.page.evaluate(targets);
        const shot = path.join(dir, `${key}-${size}.png`);
        await prof.page.screenshot({ path: shot, fullPage: true });
        out.screens.push({ screen: key, size, reachedBy, viewport: prof.page.viewportSize(), screenshot: shot, targets: list });
      }
      if (size === "phone") {
        // The "More" sheet, opened from the bottom bar on the approvals queue.
        await ap.reach(prof.page, "approvals", ctx);
        await ap.lib.settle(prof.page, 1200);
        await prof.page.locator("nav.mobile-bottom-nav button.mobile-bottom-nav-item").first().click();
        await prof.page.waitForTimeout(500);
        const list = (await prof.page.evaluate(targets)).filter((t) => t.region === "More sheet" || t.region === "bottom bar");
        const shot = path.join(dir, "more-sheet-phone.png");
        await prof.page.screenshot({ path: shot });
        out.screens.push({ screen: "more-sheet", size, reachedBy: 'bottom bar "More"', viewport: prof.page.viewportSize(), screenshot: shot, targets: list });
      }
    } finally {
      await prof.close();
    }
  }
  ap.lib.writeResult(path.join(dir, "targets.json"), out);

  const md = [];
  for (const s of out.screens) {
    const small = s.targets.filter((t) => t.small);
    const failing = s.targets.filter((t) => t.verdict === "under 24 and too close to its neighbour");
    md.push(`### ${s.screen}, ${s.size} (${s.viewport.width}x${s.viewport.height}) — ${s.targets.length} controls, ${small.length} under 24 px, ${failing.length} under 24 px and too close`);
    md.push("");
    md.push("| Region | Control | Width x height (CSS px) | Verdict |");
    md.push("|---|---|---|---|");
    const show = s.targets.filter((t) => t.small || ["request card", "Butler", "bottom bar", "More sheet"].includes(t.region));
    for (const t of show) {
      md.push(
        `| ${t.region} | ${t.name || `(${t.what}, no name)`}${t.disabled ? " (disabled)" : ""} | ${t.w} x ${t.h}${t.onScreenWidth < Math.round(t.w) ? ` (${t.onScreenWidth} px of the width on screen)` : ""} | ${t.verdict}${t.clash ? `: ${t.clash.kind} "${t.clash.with}"${t.clash.gap !== undefined ? `, centres ${t.clash.gap} px apart` : ""}` : ""} |`,
      );
    }
    md.push("");
    console.log(`${s.screen} ${s.size}: ${s.targets.length} controls, ${small.length} under 24 px, ${failing.length} under 24 px and too close to a neighbour`);
    for (const t of failing) console.log(`   ${t.region}: "${t.name || t.what}" ${t.w}x${t.h} — ${t.clash.kind} "${t.clash.with}"`);
  }
  fs.writeFileSync(path.join(dir, "targets.md"), `${md.join("\n")}\n`);
})().catch((e) => {
  console.error(String(e).slice(0, 600));
  process.exit(2);
});
