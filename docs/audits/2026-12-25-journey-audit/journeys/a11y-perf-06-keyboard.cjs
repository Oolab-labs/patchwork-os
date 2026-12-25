#!/usr/bin/env node
// Keyboard basics in the Simple menu, 1440x900.
//
//   node a11y-perf-06-keyboard.cjs <instance> <dashboard-url> [theme=dark]
//
// Part A, "Skip to main content": on each signed-in journey screen the page is
// reloaded (so that the keyboard starts at the top, as it does after any full
// load), Tab is pressed once, and then Enter. Recorded: what the first stop
// is, whether it can be seen, where focus is after Enter, whether the page
// changed address, and where the next Tab lands.
//
// Part B, every stop: on the automations list, the approvals queue (one
// request waiting), the request's own page, the failed run's page and Butler,
// Tab is pressed until focus comes round to the first stop again. At each
// stop: the control's role and accessible name as the browser's accessibility
// tree gives them; whether it is on screen and whether something covers it;
// and whether focus can be seen. "Seen" is measured, not read from the style
// sheet: the area round the control is photographed with focus on it and
// again after focus is taken away, and the pixels that differ are counted.
// The colour of those pixels against what was there before is the focus
// mark's contrast (WCAG 1.4.11 asks 3:1).
//
// Keys pressed: Tab and, in part A, Enter on the skip link only. Nothing is
// approved, rejected or run.
//
// Writes evidence/a11y-perf/<instance>/06-keyboard/<theme>/: keyboard.json,
// keyboard.md, a picture of every stop that was flagged, and the skip-link
// pictures.
const fs = require("node:fs");
const path = require("node:path");
const ap = require("./a11y-perf-lib.cjs");

const DSF = 2;
const SKIP_SCREENS = ["overview", "butler", "automations", "automation-page", "inbox", "approvals", "approval-request", "activity", "failed-run", "runs"];
const WALK_SCREENS = ["automations", "approvals", "approval-request", "failed-run", "butler"];

function stopInfo() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  window.__a11yStop = el;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const short = (e) => {
    const cls = typeof e.className === "string" ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    return e.tagName.toLowerCase() + (e.id ? `#${e.id}` : "") + (cls.length ? `.${cls.join(".")}` : "");
  };
  const path = [];
  for (let e = el, i = 0; e && e.nodeType === 1 && i < 4; e = e.parentElement, i++) path.unshift(short(e));
  let shown = 0;
  let off = 0;
  let cover = null;
  for (const [fx, fy] of [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.8], [0.85, 0.8]]) {
    const x = r.left + r.width * fx;
    const y = r.top + r.height * fy;
    if (x < 0 || y < 0 || x >= vw || y >= vh) {
      off++;
      continue;
    }
    const top = document.elementFromPoint(x, y);
    if (top && (top === el || el.contains(top) || top.contains(el))) shown++;
    else if (top) cover = cover || short(top);
  }
  const region = el.closest("aside.app-sidebar") ? "side menu" : el.closest("header") ? "top bar" : el.closest("main") ? "main" : "other";
  return {
    signature: `${path.join(">")}|${(el.innerText || el.getAttribute("aria-label") || "").slice(0, 30)}|${el.getAttribute("href") || ""}`,
    what: short(el),
    path: path.join(" > "),
    region,
    text: (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60),
    ariaLabel: el.getAttribute("aria-label"),
    href: el.getAttribute("href"),
    box: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
    pointsOnScreen: 5 - off,
    pointsShown: shown,
    coveredBy: cover,
    outline: cs.outlineStyle === "none" ? "none" : `${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}`,
    boxShadow: cs.boxShadow === "none" ? null : cs.boxShadow.slice(0, 90),
    scrollY: Math.round(window.scrollY),
  };
}

async function accessible(client) {
  const { result } = await client.send("Runtime.evaluate", { expression: "document.activeElement" });
  if (!result.objectId) return { role: null, name: "" };
  try {
    const { nodes } = await client.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
    const n = nodes[0] || {};
    return { role: n.role?.value ?? null, name: (n.name?.value ?? "").trim(), ignored: Boolean(n.ignored) };
  } catch (e) {
    return { role: null, name: "", error: String(e).slice(0, 80) };
  } finally {
    await client.send("Runtime.releaseObject", { objectId: result.objectId }).catch(() => {});
  }
}

/** Count the pixels that differ between two pictures of the same area, and their colours. */
async function compare(helper, a, b) {
  return helper.evaluate(
    async ({ a, b }) => {
      const load = async (b64) => {
        const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
        const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none" });
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const ctx = c.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        return ctx.getImageData(0, 0, bmp.width, bmp.height);
      };
      const A = await load(a);
      const B = await load(b);
      const n = Math.min(A.data.length, B.data.length) / 4;
      const ring = [[], [], []];
      const back = [[], [], []];
      let changed = 0;
      for (let i = 0; i < n; i++) {
        const k = i * 4;
        const d = Math.abs(A.data[k] - B.data[k]) + Math.abs(A.data[k + 1] - B.data[k + 1]) + Math.abs(A.data[k + 2] - B.data[k + 2]);
        if (d < 36) continue;
        changed++;
        if (changed <= 20000) {
          for (let c = 0; c < 3; c++) {
            ring[c].push(A.data[k + c]);
            back[c].push(B.data[k + c]);
          }
        }
      }
      const med = (xs) => {
        if (!xs.length) return null;
        const s = xs.slice().sort((x, y) => x - y);
        return s[Math.floor(s.length / 2)];
      };
      return { changed, total: n, ring: ring.map(med), backdrop: back.map(med) };
    },
    { a: a.toString("base64"), b: b.toString("base64") },
  );
}

function clipFor(box, vp) {
  const pad = 8;
  const x = Math.max(0, Math.floor(box.x - pad));
  const y = Math.max(0, Math.floor(box.y - pad));
  const right = Math.min(vp.width, Math.ceil(box.x + box.w + pad));
  const bottom = Math.min(vp.height, Math.ceil(box.y + box.h + pad));
  if (right - x < 2 || bottom - y < 2) return null;
  return { x, y, width: right - x, height: bottom - y };
}

(async () => {
  const { instance, base, rest } = ap.args();
  const theme = rest[0] || "dark";
  const dir = ap.evidenceDir(instance, "06-keyboard", theme);
  const waiting = await ap.ensurePending(instance);
  const failed = ap.failedRun(instance);
  const prof = await ap.openAt({ ...ap.SIZES.desktop, scale: DSF, storage: ap.storageFor({ menu: "simple", theme }) });
  const { page } = prof;
  const vp = page.viewportSize();
  const client = await page.context().newCDPSession(page);
  await client.send("Accessibility.enable").catch(() => {});
  const helper = await page.context().newPage();
  await helper.goto("about:blank");
  await page.bringToFront();
  const ctx = { base, instance, size: "desktop", menu: "simple", callId: waiting.callId, failedSeq: failed.seq };
  const out = { instance, base, theme, at: new Date().toISOString(), viewport: vp, skipLink: [], walks: [] };

  const go = async (key) => {
    if (key === "overview") {
      if (ap.appPathOf(page.url(), base) !== "/") await ap.reach(page, "overview", ctx);
      return 'side menu "Overview"';
    }
    return ap.reach(page, key, ctx);
  };

  try {
    // Part A begins on the sign-in page, before signing in.
    {
      const row = { screen: "sign-in", reachedBy: "typed the dashboard address" };
      await ap.reach(page, "sign-in", ctx);
      await ap.lib.settle(page, 1000);
      row.pathBefore = ap.appPathOf(page.url(), base);
      row.focusOnArrival = await page.evaluate(() => {
        const el = document.activeElement;
        return el && el !== document.body ? el.tagName.toLowerCase() + (el.getAttribute("aria-label") ? ` "${el.getAttribute("aria-label")}"` : "") : "nothing";
      });
      await page.keyboard.press("Tab");
      await page.waitForTimeout(200);
      let first = await page.evaluate(stopInfo);
      row.firstTabStop = first ? first.text || first.ariaLabel || first.what : "nothing in the page (focus left it)";
      if (!first || !/skip/i.test(first.text)) {
        // The page puts focus in the password field when it opens, so the skip
        // link is behind the starting point. Walk back to it.
        for (let i = 0; i < 4 && !(first && /skip/i.test(first.text)); i++) {
          await page.keyboard.press("Shift+Tab");
          await page.waitForTimeout(150);
          first = await page.evaluate(stopInfo);
        }
        row.reachedSkipLinkBy = first && /skip/i.test(first.text) ? "Shift+Tab, backwards from the password field" : "not reached";
      } else row.reachedSkipLinkBy = "first Tab";
      row.firstStop = first ? { text: first.text, href: first.href, box: first.box, pointsShown: first.pointsShown } : null;
      await page.screenshot({ path: path.join(dir, "skip-sign-in-1-focused.png") });
      if (first && /skip/i.test(first.text)) {
        row.targetExists = await page.evaluate((h) => Boolean(document.querySelector(h)), first.href);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(600);
        row.afterEnter = await page.evaluate(() => {
          const el = document.activeElement;
          return { hash: location.hash, focusOn: el ? el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + (el.className ? `.${String(el.className).split(" ")[0]}` : "") : null, focusIsMain: Boolean(el && el.matches("main, #main-content")) };
        });
        row.pathAfterEnter = ap.appPathOf(page.url(), base);
        row.addressChanged = row.pathAfterEnter !== row.pathBefore;
        await page.keyboard.press("Tab");
        await page.waitForTimeout(200);
        const next = await page.evaluate(stopInfo);
        row.nextStop = next ? { text: next.text || next.ariaLabel || next.what, region: next.region, what: next.what } : null;
        row.works = row.targetExists && !row.addressChanged;
        if (!row.targetExists) row.why = `the link points at ${first.href}, and the page has no element with that id`;
      } else {
        row.works = false;
        row.why = "the first Tab stop is not the skip link";
      }
      out.skipLink.push(row);
      console.log(
        `skip link, sign-in: focus on arrival: ${row.focusOnArrival}; first Tab: ${row.firstTabStop}; skip link reached by: ${row.reachedSkipLinkBy}; its target ${row.firstStop?.href} exists: ${row.targetExists}; after Enter focus on ${row.afterEnter?.focusOn ?? "?"}; next Tab: "${row.nextStop?.text ?? "?"}" → ${row.works ? "works" : "does not work"}`,
      );
    }
    await ap.lib.signIn(page, base, instance);
    await ap.lib.settle(page, 1500);

    // Part A, signed in.
    for (const key of SKIP_SCREENS) {
      const row = { screen: key };
      try {
        row.reachedBy = await go(key);
        await ap.lib.settle(page, 1200);
        await page.reload({ waitUntil: "domcontentloaded" });
        await ap.lib.settle(page, 1800);
        row.pathBefore = ap.appPathOf(page.url(), base);
        row.menuItems = await page.locator("aside.app-sidebar a.app-nav-link").count();
        row.focusOnArrival = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return "nothing";
          return `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(" ")[0]}` : ""} "${(el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 40)}"`;
        });
        await page.keyboard.press("Tab");
        await page.waitForTimeout(200);
        const first = await page.evaluate(stopInfo);
        row.firstStop = first ? { text: first.text, href: first.href, box: first.box, pointsShown: first.pointsShown } : null;
        row.firstStopName = (await accessible(client)).name;
        await page.screenshot({ path: path.join(dir, `skip-${key}-1-focused.png`) });
        if (first && /skip/i.test(first.text)) {
          await page.keyboard.press("Enter");
          await page.waitForTimeout(900);
          row.afterEnter = await page.evaluate(() => {
            const el = document.activeElement;
            return {
              path: location.pathname,
              hash: location.hash,
              focusOn: el ? el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") : null,
              focusIsMain: Boolean(el && el.matches("main, #main-content")),
              scrollY: Math.round(window.scrollY),
            };
          });
          row.pathAfterEnter = ap.appPathOf(page.url(), base);
          row.addressChanged = row.pathAfterEnter !== row.pathBefore;
          await page.keyboard.press("Tab");
          await page.waitForTimeout(200);
          const next = await page.evaluate(stopInfo);
          row.nextStop = next ? { text: next.text || next.ariaLabel, region: next.region, what: next.what } : null;
          await page.screenshot({ path: path.join(dir, `skip-${key}-2-after-enter-and-tab.png`) });
          row.works = !row.addressChanged && (row.afterEnter.focusIsMain || next?.region === "main") && next?.region === "main";
        } else {
          row.works = false;
          row.why = `the first Tab stop is not the skip link (focus was on ${row.focusOnArrival} when the page had loaded)`;
        }
      } catch (e) {
        row.error = String(e).split("\n")[0].slice(0, 200);
      }
      out.skipLink.push(row);
      console.log(
        `skip link, ${key}: first stop "${row.firstStop?.text ?? "?"}" (${row.firstStop?.pointsShown ?? 0}/5 points shown); after Enter focus on ${row.afterEnter?.focusOn ?? "?"}, address ${row.addressChanged ? `CHANGED to ${row.pathAfterEnter}` : "unchanged"}; next Tab: ${row.nextStop ? `"${row.nextStop.text}" in ${row.nextStop.region}` : "?"} → ${row.works ? "works" : "does not work"}`,
      );
    }

    // Part B: every stop.
    for (const key of WALK_SCREENS) {
      const walk = { screen: key, stops: [] };
      walk.reachedBy = await go(key);
      await ap.lib.settle(page, 1200);
      await page.reload({ waitUntil: "domcontentloaded" });
      await ap.lib.settle(page, 2000);
      walk.path = ap.appPathOf(page.url(), base);
      await page.mouse.move(2, vp.height - 2);
      let firstSig = null;
      for (let i = 1; i <= 260; i++) {
        await page.keyboard.press("Tab");
        await page.waitForTimeout(120);
        const info = await page.evaluate(stopInfo);
        if (!info) {
          // Nothing in the page has focus after this press.
          const before = walk.stops[walk.stops.length - 1];
          walk.stops.push({ n: i, leftThePage: true, after: before ? before.name || before.text : null });
          if (before?.leftThePage) break;
          continue;
        }
        if (firstSig === null) firstSig = info.signature;
        else if (info.signature === firstSig) {
          walk.cameRound = true;
          break;
        }
        const ax = await accessible(client);
        const stop = { n: i, ...info, role: ax.role, name: ax.name };
        delete stop.signature;
        const clip = clipFor(info.box, vp);
        if (clip) {
          const focused = await page.screenshot({ clip });
          await page.evaluate(() => window.__a11yStop && window.__a11yStop.blur());
          await page.waitForTimeout(80);
          const blurred = await page.screenshot({ clip });
          await page.evaluate(() => window.__a11yStop && window.__a11yStop.focus({ preventScroll: true }));
          await page.waitForTimeout(40);
          const d = await compare(helper, focused, blurred);
          await page.bringToFront();
          stop.focusPixelsChanged = d.changed;
          if (d.changed && d.ring[0] !== null) {
            stop.focusMark = `rgb(${d.ring.join(", ")})`;
            stop.focusMarkOn = `rgb(${d.backdrop.join(", ")})`;
            stop.focusMarkContrast = Math.round(ap.contrast(d.ring, d.backdrop) * 100) / 100;
          }
        } else {
          stop.focusPixelsChanged = null;
        }
        stop.flags = [];
        if (!stop.name) stop.flags.push("no accessible name");
        if (stop.box.w < 1 || stop.box.h < 1) stop.flags.push("control has no size");
        if (stop.pointsOnScreen === 0) stop.flags.push("off screen while focused");
        else if (stop.pointsShown === 0) stop.flags.push(`entirely covered by ${stop.coveredBy}`);
        else if (stop.pointsShown < stop.pointsOnScreen) stop.flags.push(`partly covered by ${stop.coveredBy}`);
        if (stop.focusPixelsChanged !== null && stop.focusPixelsChanged < 40) stop.flags.push("no visible change on focus");
        if (stop.focusMarkContrast !== undefined && stop.focusMarkContrast < 3) stop.flags.push(`focus mark contrast ${stop.focusMarkContrast}:1`);
        if (stop.flags.length) {
          stop.screenshot = path.join(dir, `${key}-stop-${String(i).padStart(3, "0")}.png`);
          await page.screenshot({ path: stop.screenshot });
        }
        walk.stops.push(stop);
      }
      const real = walk.stops.filter((s) => !s.leftThePage);
      walk.count = real.length;
      walk.pressesWithNothingFocused = walk.stops.filter((s) => s.leftThePage && s.after).map((s) => ({ press: s.n, after: s.after }));
      walk.flagged = real.filter((s) => s.flags.length).map((s) => ({ n: s.n, name: s.name, text: s.text, region: s.region, flags: s.flags, box: s.box }));
      walk.noName = real.filter((s) => s.flags.includes("no accessible name")).length;
      walk.noVisibleFocus = real.filter((s) => s.flags.includes("no visible change on focus")).length;
      walk.covered = real.filter((s) => s.flags.some((f) => f.startsWith("entirely covered"))).length;
      walk.lowestFocusContrast = Math.min(...real.filter((s) => s.pointsShown > 0).map((s) => s.focusMarkContrast ?? 99));
      out.walks.push(walk);
      console.log(
        `stops, ${key}: ${walk.count} stops${walk.cameRound ? " (came round to the first)" : ""}; presses that left nothing focused: ${walk.pressesWithNothingFocused.length}${walk.pressesWithNothingFocused.length ? ` (after ${walk.pressesWithNothingFocused.map((x) => `"${x.after}"`).join(", ")})` : ""}; no accessible name: ${walk.noName}; no visible change on focus: ${walk.noVisibleFocus}; entirely covered: ${walk.covered}; lowest focus-mark contrast ${walk.lowestFocusContrast}:1`,
      );
      for (const f of walk.flagged) console.log(`   stop ${f.n} [${f.region}] "${f.name || f.text || "(no name)"}" ${f.box.w}x${f.box.h}: ${f.flags.join("; ")}`);
    }
  } finally {
    await prof.close();
  }
  ap.lib.writeResult(path.join(dir, "keyboard.json"), out);
  const md = [];
  md.push(`Keyboard, Simple menu, 1440x900, ${theme} theme.`, "", "| Screen | First Tab stop | After Enter, focus is on | Address changed | Next Tab lands on | Works |", "|---|---|---|---|---|---|");
  for (const r of out.skipLink) {
    md.push(`| ${r.screen} | ${r.firstStop?.text ?? "—"} | ${r.afterEnter?.focusOn ?? "—"} | ${r.addressChanged ? `yes, to ${r.pathAfterEnter}` : "no"} | ${r.nextStop ? `"${r.nextStop.text}" (${r.nextStop.region})` : "—"} | ${r.works ? "yes" : "no"} |`);
  }
  md.push("", "| Screen | Stops | Presses that left nothing focused | No accessible name | No visible change on focus | Entirely covered | Lowest focus-mark contrast (stops not covered) |", "|---|---|---|---|---|---|---|");
  for (const w of out.walks) md.push(`| ${w.screen} | ${w.count} | ${w.pressesWithNothingFocused.length} | ${w.noName} | ${w.noVisibleFocus} | ${w.covered} | ${w.lowestFocusContrast}:1 |`);
  fs.writeFileSync(path.join(dir, "keyboard.md"), `${md.join("\n")}\n`);
})().catch((e) => {
  console.error(String(e).slice(0, 600));
  process.exit(2);
});
