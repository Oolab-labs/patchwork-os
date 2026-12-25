#!/usr/bin/env node
// Journey: simple-premise-crawl
//
// Question: from each page in the Simple menu, where can one click take a
// person? Inside the Simple menu's own set of pages, or outside it?
//
//   node simple-premise-crawl.cjs <instance> <dashboard-url>
//
// For each size (desktop 1440x900, phone 390x844), in a fresh profile that is
// left to choose its own mode:
//   A. open every page of the menu by clicking its menu item; list every
//      visible link and button in the page body and the top bar;
//   B. follow each destination outside the menu once, by clicking the link,
//      and record that page's heading and which menu item is highlighted;
//   C. in a second fresh profile, click every button that is not an action on
//      the install (approve, run, delete, save, ...) to see whether it
//      navigates or reveals more links. While doing so every request that is
//      not a GET is refused in the browser, and native dialogs are dismissed,
//      so that the crawl cannot change the install.
//
// Writes crawl.json, crawl-table.md and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/crawl/.
const fs = require("node:fs");
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

// Buttons whose label says they act on the install. Never clicked here.
// The verb has to open the label ("▶ Run", "Disable x"), so that a filter
// such as "When tests run (1)" is still tried.
const ACTS = [
  /^[^a-z]*(approve|deny|reject|retry|run|install|uninstall|save|sync|archive|replay|connect|disconnect|subscribe|unsubscribe|delete|remove|erase|forget|disable|enable|send|mute|set primary|open config file|review in terminal|open in terminal|copy|re-auth|reset|restart|stop|kill|engage|release|revoke|test)\b/i,
  /\b(go ahead|leave it alone|sign out|log out)\b/i,
];
const DISMISS = /^(✕|×|x)$|dismiss|close/i;

/** Every visible link and button outside the menu, as a person would meet them. */
async function inventory(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const label = (el) =>
      clean(el.innerText) || clean(el.getAttribute("aria-label")) || clean(el.getAttribute("title")) || "(no text)";
    const region = (el) =>
      el.closest("header.app-header")
        ? "top bar"
        : el.closest("aside.app-sidebar")
          ? "menu"
          : el.closest("nav.mobile-bottom-nav")
            ? "bottom bar"
            : el.closest("#mobile-more-sheet")
              ? "more sheet"
              : el.closest("main#main-content")
                ? "page"
                : "overlay";
    const firstScreen = (el) => {
      const r = el.getBoundingClientRect();
      return r.top < window.innerHeight && r.bottom > 0 && r.left < window.innerWidth && r.right > 0;
    };
    for (const el of document.querySelectorAll("[data-sp-b]")) el.removeAttribute("data-sp-b");
    const links = [];
    for (const a of document.querySelectorAll("a[href]")) {
      if (!visible(a)) continue;
      const where = region(a);
      if (where === "menu" || where === "bottom bar" || where === "more sheet") continue;
      links.push({
        region: where,
        text: label(a).slice(0, 90),
        ariaLabel: a.getAttribute("aria-label"),
        title: a.getAttribute("title"),
        href: a.getAttribute("href"),
        resolved: a.href,
        newTab: a.getAttribute("target") === "_blank",
        firstScreen: firstScreen(a),
      });
    }
    const buttons = [];
    const seen = new Map();
    let i = 0;
    for (const b of document.querySelectorAll("button, [role='button'], input[type='button'], input[type='submit']")) {
      if (b.tagName === "A") continue;
      if (!visible(b)) continue;
      const where = region(b);
      if (where === "menu" || where === "bottom bar" || where === "more sheet") continue;
      const text = label(b).slice(0, 90);
      const k = `${where}|${text}`;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      b.setAttribute("data-sp-b", String(i));
      buttons.push({
        index: i,
        key: `${k}|${n}`,
        region: where,
        text,
        ariaLabel: b.getAttribute("aria-label"),
        title: b.getAttribute("title"),
        cls: typeof b.className === "string" ? b.className : "",
        disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true",
        firstScreen: firstScreen(b),
      });
      i++;
    }
    return { links, buttons };
  });
}

function makeClassifier(base, menu) {
  const origin = new URL(base).origin;
  return (href, resolved) => {
    if (href.startsWith("#")) return { verdict: "in", dest: href, why: "same page" };
    let u;
    try {
      u = new URL(resolved);
    } catch {
      return { verdict: "out", dest: href, why: "not an address" };
    }
    if (u.origin !== origin) return { verdict: "out", dest: `${u.origin}${u.pathname}`, why: "another site", external: true };
    const p = sp.appPath(resolved, base);
    const dest = `${p}${u.search}${u.hash}`;
    const exact = menu.find((m) => m.path === p);
    if (exact) return { verdict: "in", dest, why: `menu page "${exact.label}"`, path: p };
    const parent = menu.find((m) => m.path !== "/" && p.startsWith(`${m.path}/`));
    if (parent) return { verdict: "in", dest, why: `below "${parent.label}"`, path: p, below: parent.label };
    if (p.startsWith("/api/")) return { verdict: "out", dest, why: "not a page", path: p };
    return { verdict: "out", dest, why: "page not in the Simple menu", path: p };
  };
}

async function enter(page, size, label, other) {
  // Leave and come back, so the page is rebuilt the way a fresh click builds it.
  if (other) {
    await sp.clickMenu(page, size, other);
    await page.waitForTimeout(400);
  }
  await sp.clickMenu(page, size, label);
  await sp.settle(page, 1200);
}

async function crawlSize(size, instance, base, dir, out) {
  // ---- A and B: one fresh profile, links only ---------------------------
  const prof = await sp.openProfile(size, { trace: path.join(dir, `trace-links-${size}.zip`) });
  const { page, record } = prof;
  const ownWrites = [];
  let currentLabel = "(sign-in)";
  page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().includes("/api/")) {
      ownWrites.push({ on: currentLabel, method: r.method(), path: new URL(r.url()).pathname });
    }
  });
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  const landing = await sp.modeState(page);
  const menu = await sp.readMenu(page, base);
  const classify = makeClassifier(base, menu);
  const res = { size, landing, menu, pages: [], followed: [], subPages: [], probe: [], ownWrites };
  out.sizes[size] = res;
  if (landing.toggleText !== "Simple") {
    res.note = `fresh profile did not come up in Simple (toggle reads ${landing.toggleText})`;
  }

  for (const item of menu) {
    currentLabel = item.label;
    await sp.clickMenu(page, size, item.label);
    await sp.settle(page, 1800);
    const slug = item.label.replace(/\W+/g, "-").toLowerCase();
    await sp.snap(page, record, dir, `page-${slug}`, `clicked "${item.label}" in the menu`);
    await page.screenshot({ path: path.join(dir, `page-${slug}-${size}-full.png`), fullPage: true });
    const inv = await inventory(page);
    const mode = await sp.modeState(page);
    const heads = await sp.headings(page);
    const links = inv.links.map((l) => ({ ...l, ...classify(l.href, l.resolved) }));
    res.pages.push({
      label: item.label,
      path: item.path,
      landedOn: mode.path,
      mode: mode.toggleText,
      modeControlVisible: mode.toggleVisible,
      highlighted: mode.highlighted,
      headings: heads,
      links,
      buttons: inv.buttons.map(({ index, ...b }) => b),
    });
  }

  // ---- B: follow each outside destination once, and a sample of sub-pages
  const outside = new Map();
  const below = new Map();
  for (const p of res.pages) {
    for (const l of p.links) {
      if (l.verdict === "out" && !l.external && l.why !== "not a page") {
        const k = l.dest.replace(/#.*$/, "");
        if (!outside.has(k)) outside.set(k, { from: p.label, link: l });
      }
      if (l.verdict === "in" && l.below) {
        const k = `${p.label}|${l.below}`;
        const list = below.get(k) ?? [];
        if (list.length < 2 && !list.some((x) => x.link.path === l.path)) list.push({ from: p.label, link: l });
        below.set(k, list);
      }
    }
  }
  const follow = async ({ from, link }, bucket, tag) => {
    currentLabel = `${from} -> ${link.dest}`;
    await enter(page, size, from);
    const scope = link.region === "top bar" ? "header.app-header" : "main#main-content";
    const target = page.locator(`${scope} a[href="${link.href.replace(/"/g, '\\"')}"]`).filter({ visible: true }).first();
    const entry = { from, text: link.text, dest: link.dest, clicked: false };
    bucket.push(entry);
    if (!(await target.count())) {
      entry.note = "link no longer on the page when revisited";
      return;
    }
    const before = page.url();
    const box = await target.boundingBox().catch(() => null);
    if (box) entry.linkSize = `${Math.round(box.width)}x${Math.round(box.height)} px`;
    try {
      await target.click({ timeout: 4000 });
      entry.clicked = true;
    } catch (e) {
      entry.note = `could not click: ${String(e).split("\n")[0].slice(0, 120)}`;
      return;
    }
    await page.waitForURL((u) => u.href !== before, { timeout: 5000 }).catch(() => {});
    if (page.url() === before) {
      // The page redraws itself every few seconds; a click can land mid-redraw.
      entry.secondTry = true;
      await target.click({ timeout: 4000 }).catch(() => {});
      await page.waitForURL((u) => u.href !== before, { timeout: 5000 }).catch(() => {});
    }
    await sp.settle(page, 1500);
    const mode = await sp.modeState(page);
    const heads = await sp.headings(page);
    entry.arrivedAt = mode.path;
    entry.tabTitle = heads.tabTitle;
    entry.h1 = heads.h1;
    entry.firstHeading = heads.firstHeading;
    entry.breadcrumbs = heads.breadcrumbs;
    entry.highlightedMenuItems = mode.highlighted;
    entry.menuStill = `${mode.menuLinks} items, control reads "${mode.toggleText}"`;
    const n = bucket.length;
    entry.screenshot = await sp.snap(page, record, dir, `${tag}-${String(n).padStart(2, "0")}`, `from "${from}" clicked "${link.text}"`);
  };
  for (const v of outside.values()) await follow(v, res.followed, "outside");
  for (const list of below.values()) for (const v of list) await follow(v, res.subPages, "below");
  res.record = { navigations: record.navigations.length, consoleErrors: record.consoleErrors.slice(0, 20), failed: record.failed.slice(0, 20) };
  await prof.close();

  // ---- C: buttons, in a second fresh profile, with writes refused -------
  const prof2 = await sp.openProfile(size);
  const p2 = prof2.page;
  await sp.signIn(p2, base, instance);
  await sp.waitForMenu(p2);
  await sp.settle(p2);
  const refused = [];
  let probing = null;
  await prof2.context.route("**/*", (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
      refused.push({ during: probing, kind: "other site", method: req.method(), url: `${u.origin}${u.pathname}` });
      return route.abort();
    }
    if (req.method() !== "GET" && req.method() !== "HEAD" && req.method() !== "OPTIONS") {
      refused.push({ during: probing, kind: "write", method: req.method(), url: u.pathname });
      return route.abort();
    }
    return route.continue();
  });
  const dialogs = [];
  p2.on("dialog", async (d) => {
    dialogs.push({ during: probing, type: d.type(), message: d.message() });
    await d.dismiss().catch(() => {});
  });
  const popups = [];
  prof2.context.on("page", async (np) => {
    if (np === p2) return;
    popups.push({ during: probing, url: np.url() });
    await np.close().catch(() => {});
  });

  const other = (label) => (label === menu[menu.length - 1].label ? menu[menu.length - 2].label : menu[menu.length - 1].label);
  for (const item of menu) {
    const pageRes = { label: item.label, navigating: [], revealing: [], inert: [], notClicked: [] };
    res.probe.push(pageRes);
    const done = new Set();
    let dirty = true;
    for (let guard = 0; guard < 120; guard++) {
      if (dirty) {
        await enter(p2, size, item.label, other(item.label));
        dirty = false;
      }
      const inv = await inventory(p2);
      const baseLinks = new Set(inv.links.map((l) => `${l.text}|${l.href}`));
      const baseButtons = inv.buttons.map((b) => b.key).join("\n");
      let next = null;
      for (const b of inv.buttons) {
        if (done.has(b.key)) continue;
        done.add(b.key);
        let why = null;
        if (b.disabled) why = "disabled";
        else if (/nav-mode-toggle/.test(b.cls)) why = "the Simple/Advanced control (changes the menu; studied separately)";
        else if (/theme-toggle/.test(b.cls)) why = "the colour-theme control";
        else if (/mobile-menu-btn|mobile-scrim/.test(b.cls)) why = "opens or closes the menu drawer (the menu itself is read separately)";
        else if (DISMISS.test(b.text) || DISMISS.test(b.ariaLabel ?? "")) why = "closes or dismisses something";
        else if (ACTS.some((re) => re.test(b.text)) || ACTS.some((re) => re.test(b.ariaLabel ?? ""))) why = "acts on the install";
        if (why) {
          pageRes.notClicked.push({ region: b.region, text: b.text, ariaLabel: b.ariaLabel, why });
          continue;
        }
        next = b;
        break;
      }
      if (!next) break;
      probing = `${item.label} / ${next.text}`;
      const before = p2.url();
      const popBefore = popups.length;
      const dlgBefore = dialogs.length;
      const refBefore = refused.length;
      const entry = { region: next.region, text: next.text, ariaLabel: next.ariaLabel, firstScreen: next.firstScreen };
      const target = p2.locator(`[data-sp-b="${next.index}"]`).first();
      if (size === "desktop") {
        // A pointer resting on the control, before any click.
        try {
          await target.hover({ timeout: 2000 });
          await p2.waitForTimeout(350);
          const hov = await inventory(p2);
          const shown = hov.links.filter((l) => !baseLinks.has(`${l.text}|${l.href}`));
          if (shown.length) entry.onHover = shown.slice(0, 6).map((l) => ({ text: l.text, ...classify(l.href, l.resolved) }));
          // inventory() re-tags the buttons; find this one again by its key.
          const again = hov.buttons.find((b) => b.key === next.key);
          if (again) next.index = again.index;
        } catch {
          /* could not hover; the click below reports it */
        }
      }
      try {
        // A finger at phone size, a mouse button otherwise.
        const el = p2.locator(`[data-sp-b="${next.index}"]`).first();
        if (size === "phone") await el.tap({ timeout: 2500 });
        else await el.click({ timeout: 2500 });
      } catch (e) {
        entry.note = `could not click: ${String(e).split("\n")[0].slice(0, 100)}`;
        pageRes.inert.push(entry);
        dirty = true;
        continue;
      }
      await p2.waitForTimeout(900);
      const after = p2.url();
      const b4 = new URL(before);
      const af = new URL(after);
      if (dialogs.length > dlgBefore) entry.dialog = dialogs.slice(dlgBefore).map((d) => `${d.type}: ${d.message}`);
      if (popups.length > popBefore) entry.newWindow = popups.slice(popBefore).map((x) => x.url);
      if (refused.length > refBefore) entry.refused = refused.slice(refBefore).map((x) => `${x.method} ${x.url}`);
      if (af.pathname !== b4.pathname || af.search !== b4.search) {
        const c = classify(after, after);
        const heads = await sp.headings(p2);
        const mode = await sp.modeState(p2);
        Object.assign(entry, c, { firstHeading: heads.firstHeading, highlightedMenuItems: mode.highlighted });
        pageRes.navigating.push(entry);
        dirty = true;
        continue;
      }
      if (af.hash !== b4.hash) entry.anchor = af.hash;
      const inv2 = await inventory(p2);
      const fresh = inv2.links.filter((l) => !baseLinks.has(`${l.text}|${l.href}`));
      entry.explanationOpenAfterClick = await p2.evaluate(() => {
        const tip = document.querySelector("[role='tooltip']");
        return !!tip && tip.checkVisibility();
      });
      if (fresh.length) entry.reveals = fresh.slice(0, 12).map((l) => ({ text: l.text, ...classify(l.href, l.resolved) }));
      if (fresh.length || entry.onHover) pageRes.revealing.push(entry);
      else pageRes.inert.push(entry);
      // Move the pointer away so a hover explanation does not stay open.
      if (size === "desktop") await p2.mouse.move(2, 2).catch(() => {});
      await p2.keyboard.press("Escape").catch(() => {});
      await p2.waitForTimeout(200);
      const inv3 = await inventory(p2);
      if (inv3.buttons.map((b) => b.key).join("\n") !== baseButtons) dirty = true;
    }
  }
  res.refusedWhileProbing = refused;
  res.dialogsWhileProbing = dialogs;
  await prof2.close();
}

function table(out) {
  const lines = [];
  lines.push("# Simple-menu crawl: where one click goes");
  lines.push("");
  lines.push(`Instance ${out.instance} (${out.base}), run ${out.at}. Fresh profile, mode left to the dashboard.`);
  lines.push("\"in\" = a page of the Simple menu, or a page below one. \"out\" = any other dashboard page, or another site.");
  for (const size of Object.keys(out.sizes)) {
    const s = out.sizes[size];
    lines.push("");
    lines.push(`## ${size}`);
    lines.push("");
    lines.push(`Menu on arrival (${s.landing.menuLinks} items, control reads "${s.landing.toggleText}", control visible: ${s.landing.toggleVisible}): ${s.menu.map((m) => `${m.label} → ${m.path}`).join(" · ")}`);
    lines.push("");
    lines.push("### One-click exits per page");
    lines.push("");
    lines.push("| Page (menu label) | exits to other dashboard pages (controls) | on the first screen | distinct pages reached | to another site | links that stay in |");
    lines.push("|---|---|---|---|---|---|");
    for (const p of s.pages) {
      const probe = s.probe.find((x) => x.label === p.label) ?? { navigating: [] };
      const outApp = p.links.filter((l) => l.verdict === "out" && !l.external && l.region === "page");
      const outBtn = probe.navigating.filter((b) => b.verdict === "out" && !b.external && b.region === "page");
      const ext = p.links.filter((l) => l.external && l.region === "page");
      const first = outApp.filter((l) => l.firstScreen).length + outBtn.filter((b) => b.firstScreen).length;
      const distinct = new Set([...outApp, ...outBtn].map((l) => (l.path ?? l.dest).split("?")[0]));
      const stay = p.links.filter((l) => l.verdict === "in" && l.region === "page").length;
      lines.push(`| ${p.label} | ${outApp.length + outBtn.length} | ${first} | ${distinct.size}${distinct.size ? ` (${[...distinct].join(", ")})` : ""} | ${ext.length} | ${stay} |`);
    }
    const top = s.pages[0].links.filter((l) => l.region === "top bar");
    lines.push("");
    lines.push(`Top bar (same on every page): ${top.map((l) => `"${l.text}" → ${l.dest} (${l.verdict})`).join(" · ")}`);
    lines.push("");
    lines.push("### Every link and navigating button");
    lines.push("");
    lines.push("| Page | Where | Text | Destination | In or out | First screen |");
    lines.push("|---|---|---|---|---|---|");
    for (const p of s.pages) {
      const seen = new Map();
      for (const l of p.links) {
        if (l.region === "top bar" && p !== s.pages[0]) continue;
        if (l.region === "overlay" && l.href === "#main-content") continue;
        const k = `${l.region}|${l.text}|${l.dest}`;
        const prev = seen.get(k);
        if (prev) {
          prev.n++;
          continue;
        }
        seen.set(k, { l, n: 1 });
      }
      for (const { l, n } of seen.values()) {
        lines.push(`| ${p.label} | ${l.region} | ${l.text.replace(/\|/g, "/")}${n > 1 ? ` (×${n})` : ""} | ${l.dest} | ${l.verdict} (${l.why}) | ${l.firstScreen ? "yes" : "no"} |`);
      }
      const probe = s.probe.find((x) => x.label === p.label);
      for (const b of probe?.navigating ?? []) {
        lines.push(`| ${p.label} | ${b.region}, button | ${b.text.replace(/\|/g, "/")} | ${b.dest} | ${b.verdict} (${b.why}) | ${b.firstScreen ? "yes" : "no"} |`);
      }
      for (const b of probe?.revealing ?? []) {
        for (const r of b.reveals ?? []) {
          lines.push(`| ${p.label} | ${b.region}, second click after button "${b.text.replace(/\|/g, "/").slice(0, 40)}" | ${r.text.replace(/\|/g, "/")} | ${r.dest} | ${r.verdict} (${r.why}) | — |`);
        }
        for (const r of b.onHover ?? []) {
          lines.push(`| ${p.label} | ${b.region}, shown while the pointer rests on "${b.text.replace(/\|/g, "/").slice(0, 40)}"${b.explanationOpenAfterClick ? "" : " (clicking the word closes it)"} | ${r.text.replace(/\|/g, "/")} | ${r.dest} | ${r.verdict} (${r.why}) | — |`);
        }
      }
    }
    lines.push("");
    lines.push("### Outside pages, followed once each");
    lines.push("");
    lines.push("| From | Clicked | Arrived at | Tab title | Heading | Menu item highlighted | Menu |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const f of s.followed) {
      lines.push(`| ${f.from} | ${f.text.replace(/\|/g, "/")}${f.linkSize ? ` (${f.linkSize})` : ""} | ${f.arrivedAt ?? f.note} | ${f.tabTitle ?? ""} | ${(f.h1 && f.h1[0]) || f.firstHeading || "(none)"} | ${f.highlightedMenuItems?.length ? f.highlightedMenuItems.join(", ") : "none"} | ${f.menuStill ?? ""} |`);
    }
    lines.push("");
    lines.push("### Pages below a menu page, sampled");
    lines.push("");
    lines.push("| From | Clicked | Arrived at | Tab title | Heading | Page's own trail | Menu item highlighted |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const f of s.subPages) {
      lines.push(`| ${f.from} | ${f.text.replace(/\|/g, "/")} | ${f.arrivedAt ?? f.note} | ${f.tabTitle ?? ""} | ${(f.h1 && f.h1[0]) || f.firstHeading || "(none)"} | ${(f.breadcrumbs ?? []).map((b) => `${b.where}: ${b.text}`).join(" ; ") || "none"} | ${f.highlightedMenuItems?.length ? f.highlightedMenuItems.join(", ") : "none"} |`);
    }
    lines.push("");
    lines.push("### Buttons not clicked");
    lines.push("");
    for (const pr of s.probe) {
      const groups = new Map();
      for (const b of pr.notClicked) groups.set(`${b.text} — ${b.why}`, (groups.get(`${b.text} — ${b.why}`) ?? 0) + 1);
      lines.push(`- ${pr.label}: ${[...groups.entries()].map(([k, n]) => `${k}${n > 1 ? ` (×${n})` : ""}`).join("; ") || "none"}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("crawl");
  const out = { journey: "simple-premise-crawl", instance, base, at: new Date().toISOString(), stateBefore: sp.instanceState(instance), sizes: {} };
  for (const size of ["desktop", "phone"]) await crawlSize(size, instance, base, dir, out);
  out.stateAfter = sp.instanceState(instance);
  out.installUnchanged = JSON.stringify(out.stateBefore) === JSON.stringify(out.stateAfter);
  sp.writeResult(path.join(dir, "crawl.json"), out);
  fs.writeFileSync(path.join(dir, "crawl-table.md"), table(out));
  for (const size of Object.keys(out.sizes)) {
    const s = out.sizes[size];
    console.log(`${size}: menu ${s.landing.menuLinks} items ("${s.landing.toggleText}")`);
    for (const p of s.pages) {
      const probe = s.probe.find((x) => x.label === p.label) ?? { navigating: [] };
      const n = p.links.filter((l) => l.verdict === "out" && !l.external && l.region === "page").length +
        probe.navigating.filter((b) => b.verdict === "out" && !b.external && b.region === "page").length;
      console.log(`  ${p.label.padEnd(18)} one-click exits: ${n}`);
    }
  }
  console.log(`install unchanged by the crawl: ${out.installUnchanged}`);
  console.log(`table: ${path.join(dir, "crawl-table.md")}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
