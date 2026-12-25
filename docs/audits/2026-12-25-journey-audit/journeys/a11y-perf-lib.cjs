// Shared helpers for the accessibility and performance measurements
// (a11y-perf-*.cjs) and their checks (findings/a11y-*.cjs). Not a journey.
//
// These scripts measure screens; they decide nothing on them. No script here
// presses Approve, Reject, Run, Retry or any other control that changes the
// install. Screens are reached through visible menu items wherever a person
// has one; the one screen with no on-screen route while a request is waiting
// (the request's own page) is opened by its address, and every record says
// how its screen was reached.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const HARNESS = path.resolve(__dirname, "..", "harness");
const lib = require(path.join(HARNESS, "lib.cjs"));
const { chromium } = require("playwright");

const KEY = "a11y-perf";

/** WCAG 2.2 AA = these axe-core tags. */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** The journey screens, in the order one profile visits them. */
const SCREENS = [
  { key: "sign-in", name: "Sign-in" },
  { key: "overview", name: "Overview" },
  { key: "butler", name: "Butler" },
  { key: "automations", name: "Automations list" },
  { key: "automation-page", name: "One automation's page (Report Check)" },
  { key: "inbox", name: "Inbox" },
  { key: "approvals", name: "Approvals queue, one request waiting" },
  { key: "approval-request", name: "The waiting request's own page" },
  { key: "activity", name: "Activity" },
  { key: "failed-run", name: "The failed run's page" },
  { key: "runs", name: "Runs list" },
];

function toolsDir() {
  return path.join(lib.auditRoot(), "work", "tools", "node_modules");
}

function axeSource() {
  return fs.readFileSync(path.join(toolsDir(), "axe-core", "axe.min.js"), "utf8");
}

function axeVersion() {
  return JSON.parse(fs.readFileSync(path.join(toolsDir(), "axe-core", "package.json"), "utf8")).version;
}

function evidenceDir(...parts) {
  const dir = path.join(lib.auditRoot(), "evidence", KEY, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function args() {
  const [instance, base, ...rest] = process.argv.slice(2);
  if (!instance || !base) {
    console.error(`usage: node ${path.basename(process.argv[1])} <instance> <dashboard-url>`);
    process.exit(2);
  }
  return { instance, base: base.replace(/\/$/, ""), rest };
}

function sh(file, argv, extraEnv = {}) {
  return execFileSync(file, argv, {
    env: { ...process.env, AUDIT_ROOT: lib.auditRoot(), ...extraEnv },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Ask the instance's bridge. Only to learn the starting state, never to act for a person. */
function bridge(instance, method, route) {
  const out = sh(path.join(HARNESS, "bridge.sh"), [instance, method, route]);
  try {
    return JSON.parse(out);
  } catch {
    return { unparsed: out.slice(0, 300) };
  }
}

function pending(instance) {
  const list = bridge(instance, "GET", "/approvals");
  return Array.isArray(list) ? list : [];
}

/**
 * The starting state every measurement needs: one request waiting. If none is
 * waiting, the harness seed asks for one (an agent asks to delete
 * notes/old-draft.md). Returns the waiting request.
 */
async function ensurePending(instance) {
  let list = pending(instance);
  if (list.length === 0) {
    sh(path.join(HARNESS, "seed.sh"), [instance, "approval"]);
    for (let i = 0; i < 20 && list.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 500));
      list = pending(instance);
    }
  }
  if (list.length === 0) throw new Error(`no request is waiting on ${instance} and the seed did not produce one`);
  return list[0];
}

/** The run a "failed run" screen shows: the newest run with status error. */
function failedRun(instance) {
  const d = bridge(instance, "GET", "/runs");
  const runs = Array.isArray(d) ? d : d.runs || [];
  const failed = runs.filter((r) => r.status === "error").sort((a, b) => b.seq - a.seq);
  return failed[0] || null;
}

/**
 * A failed run to look at. If the install has none, the harness seed makes one
 * (three scheduled successes, then one scheduled failure; about five minutes).
 */
function ensureFailedRun(instance) {
  let run = failedRun(instance);
  if (!run) {
    execFileSync(path.join(HARNESS, "seed.sh"), [instance, "failure"], {
      env: { ...process.env, AUDIT_ROOT: lib.auditRoot() },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 600000,
    });
    run = failedRun(instance);
  }
  if (!run) throw new Error(`no failed run on ${instance} and the seed did not produce one`);
  return run;
}

function loadAverage() {
  try {
    return fs.readFileSync("/proc/loadavg", "utf8").trim().split(" ").slice(0, 3).map(Number);
  } catch {
    return null;
  }
}

/**
 * localStorage a profile starts with. The two keys are the ones the top bar's
 * own controls write: the menu control writes patchwork.navMode, the theme
 * control writes patchwork.theme (observed: journeys/a11y-perf-00-controls.cjs).
 * "dark" is the default theme, so nothing is stored for it.
 */
function storageFor({ menu, theme }) {
  const s = {};
  if (menu) s["patchwork.navMode"] = menu;
  if (theme && theme !== "dark") s["patchwork.theme"] = theme;
  return s;
}

/**
 * A browser profile at any size. Same recording as harness/lib.cjs openProfile,
 * which only knows the two audit sizes.
 *   opts.width, opts.height, opts.scale, opts.mobile (phone emulation with touch),
 *   opts.storage (initial localStorage), opts.launchArgs (extra Chromium flags).
 */
async function openAt(opts) {
  const browser = await chromium.launch({ args: opts.launchArgs || [] });
  const context = await browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    deviceScaleFactor: opts.scale ?? 1,
    isMobile: Boolean(opts.mobile),
    hasTouch: Boolean(opts.mobile),
    reducedMotion: "reduce",
  });
  if (opts.storage && Object.keys(opts.storage).length) {
    await context.addInitScript((entries) => {
      for (const [k, v] of Object.entries(entries)) {
        if (window.localStorage.getItem(k) === null) window.localStorage.setItem(k, v);
      }
    }, opts.storage);
  }
  const page = await context.newPage();
  const record = { size: opts.label || `${opts.width}x${opts.height}`, navigations: [], consoleErrors: [], failed: [], steps: [] };
  page.on("response", (r) => {
    if (r.request().isNavigationRequest()) record.navigations.push({ status: r.status(), url: r.url() });
    else if (r.status() >= 400) record.failed.push({ status: r.status(), method: r.request().method(), url: r.url() });
  });
  page.on("console", (m) => {
    if (m.type() === "error") record.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => record.consoleErrors.push(`pageerror: ${String(e).slice(0, 300)}`));
  // A measuring script never answers a dialog "yes": anything that asks is dismissed and recorded.
  record.dialogs = [];
  page.on("dialog", async (d) => {
    record.dialogs.push({ type: d.type(), message: d.message() });
    await d.dismiss().catch(() => {});
  });
  return { browser, context, page, record, close: () => browser.close() };
}

const SIZES = {
  desktop: { width: 1440, height: 900, mobile: false, label: "desktop" },
  phone: { width: 390, height: 844, mobile: true, label: "phone" },
};

/** One of the two audit sizes, with a chosen menu and theme. */
function openProfile(size, { menu, theme, scale } = {}) {
  return openAt({ ...SIZES[size], scale, storage: storageFor({ menu, theme }) });
}

function appPathOf(url, base) {
  const b = new URL(base);
  const u = new URL(url);
  const basePath = b.pathname.replace(/\/$/, "");
  let p = u.pathname;
  if (p === basePath || p === `${basePath}/`) return "/";
  if (p.startsWith(`${basePath}/`)) p = p.slice(basePath.length);
  return p.replace(/\/$/, "") || "/";
}

async function waitPath(page, base, test, ms = 15000) {
  await page.waitForURL((u) => test(appPathOf(u.toString(), base)), { timeout: ms });
}

/** Click a side-menu item by its visible label (desktop). */
async function sideMenu(page, labels) {
  for (const label of labels) {
    const link = page
      .locator("aside.app-sidebar a.app-nav-link")
      .filter({ has: page.getByText(label, { exact: true }) })
      .first();
    if (await link.count()) {
      await link.click();
      return `side menu "${label}"`;
    }
  }
  throw new Error(`no side-menu item called ${labels.join(" or ")}`);
}

/** Tap a bottom-bar item, or "More" and then an item of its sheet (phone). */
async function bottomBar(page, label) {
  const bar = page.locator("nav.mobile-bottom-nav a.mobile-bottom-nav-item").filter({ hasText: label }).first();
  if (await bar.count()) {
    await bar.click();
    return `bottom bar "${label}"`;
  }
  await page.locator("nav.mobile-bottom-nav button.mobile-bottom-nav-item").first().click();
  await page.waitForTimeout(350);
  const item = page
    .locator("#mobile-more-sheet a")
    .filter({ hasText: new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`) })
    .first();
  await item.click();
  return `bottom bar "More" → "${label}"`;
}

/**
 * Bring `page` to one journey screen the way a person at that size and in
 * that menu would. Returns the words for how it got there.
 *   ctx: { base, instance, size: "desktop"|"phone", menu: "simple"|"advanced", callId, failedSeq }
 */
async function reach(page, key, ctx) {
  const { base, size, menu } = ctx;
  const phone = size === "phone";
  const is = (p) => (x) => x === p;
  switch (key) {
    case "sign-in": {
      await page.goto(base, { waitUntil: "domcontentloaded" });
      await waitPath(page, base, is("/login"));
      return "typed the dashboard address";
    }
    case "overview": {
      const how = phone ? await bottomBar(page, "Overview") : await sideMenu(page, ["Overview"]);
      await waitPath(page, base, is("/"));
      return how;
    }
    case "butler": {
      const how = phone ? await bottomBar(page, "Butler") : await sideMenu(page, ["Butler"]);
      await waitPath(page, base, is("/butler"));
      return how;
    }
    case "automations": {
      const how = phone ? await bottomBar(page, "Recipes") : await sideMenu(page, ["Automations", "Recipes"]);
      await waitPath(page, base, is("/recipes"));
      await page.locator(".recipes-gallery-card").first().waitFor({ timeout: 15000 });
      return how;
    }
    case "automation-page": {
      if (appPathOf(page.url(), base) !== "/recipes") await reach(page, "automations", ctx);
      await page.locator(".recipes-gallery-card a.rgc-name").filter({ hasText: "Report Check" }).first().click();
      await waitPath(page, base, (p) => p.startsWith("/recipes/report-check"));
      return 'automations list → card name "Report Check"';
    }
    case "inbox": {
      const how = phone ? await bottomBar(page, "Inbox") : await sideMenu(page, ["Inbox"]);
      await waitPath(page, base, is("/inbox"));
      return how;
    }
    case "approvals": {
      const how = phone ? await bottomBar(page, "Approvals") : await sideMenu(page, ["Approvals"]);
      await waitPath(page, base, is("/approvals"));
      await page.locator("article.apc").first().waitFor({ timeout: 15000 });
      return how;
    }
    case "approval-request": {
      // No visible control leads here while the request is waiting (observed by
      // the journey-3 walks); a notification link would. Opened by address.
      await page.goto(`${base}/approvals/${ctx.callId}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: /Approve/ }).first().waitFor({ timeout: 15000 });
      return "by its address (no on-screen route while the request is waiting)";
    }
    case "activity": {
      const how = phone ? await bottomBar(page, "Live") : await sideMenu(page, ["Activity", "Live"]);
      await waitPath(page, base, is("/activity"));
      return how;
    }
    case "failed-run": {
      if (appPathOf(page.url(), base) !== "/activity") await reach(page, "activity", ctx);
      const halts = page.locator('section[aria-labelledby="recent-halts-heading"]');
      await halts.getByRole("link", { name: new RegExp(`^#${ctx.failedSeq}$`) }).first().click();
      await waitPath(page, base, is(`/runs/${ctx.failedSeq}`));
      return `Activity → "Recent halts" → "#${ctx.failedSeq}"`;
    }
    case "runs": {
      let how;
      if (phone) how = await bottomBar(page, "Runs");
      else if (menu === "advanced") how = await sideMenu(page, ["Runs"]);
      else {
        // Simple menu has no Runs item; the Activity page's own tab strip does.
        if (appPathOf(page.url(), base) !== "/activity") await reach(page, "activity", ctx);
        await page.locator("nav.cluster-tabs a.cluster-tab").filter({ hasText: /^\s*Runs\s*$/ }).first().click();
        how = 'Activity → tab "Runs"';
      }
      await waitPath(page, base, is("/runs"));
      // The rows are a table at desktop size and cards at phone size; both are in the page.
      await page.locator("tr.runs-tr").first().waitFor({ state: "attached", timeout: 15000 });
      return how;
    }
    default:
      throw new Error(`unknown screen ${key}`);
  }
}

/** What the page says about itself: theme, menu length, heading, size. */
async function pageState(page) {
  return page.evaluate(() => ({
    theme: document.documentElement.getAttribute("data-theme"),
    menuItems: document.querySelectorAll("aside.app-sidebar a.app-nav-link").length,
    menuControl: document.querySelector("button.nav-mode-toggle")?.textContent.trim() ?? null,
    title: document.title,
    h1: document.querySelector("h1")?.innerText.replace(/\s+/g, " ").trim().slice(0, 100) ?? null,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    path: location.pathname,
  }));
}

/**
 * Run axe-core in the page against the WCAG 2.2 AA tags. `rules` narrows it to
 * named rules (the finding checks use this). Returns violations and the
 * results axe could not decide ("incomplete"), each node with its selector,
 * its on-screen text and, for colour contrast, the measured numbers.
 */
async function runAxe(page, { rules } = {}) {
  await page.evaluate(axeSource());
  return page.evaluate(
    async ({ tags, rules }) => {
      const options = rules
        ? { runOnly: { type: "rule", values: rules }, resultTypes: ["violations", "incomplete"] }
        : { runOnly: { type: "tag", values: tags }, resultTypes: ["violations", "incomplete"] };
      const r = await window.axe.run(document, options);
      const last = (t) => (Array.isArray(t) ? last(t[t.length - 1]) : t);
      const pick = (list) =>
        list.map((v) => ({
          id: v.id,
          impact: v.impact,
          tags: v.tags.filter((t) => /^wcag\d/.test(t)),
          help: v.help,
          nodes: v.nodes.map((n) => {
            let el = null;
            try {
              el = document.querySelector(last(n.target));
            } catch {
              el = null;
            }
            const b = el ? el.getBoundingClientRect() : null;
            const checks = [...n.any, ...n.all, ...n.none];
            const cc = checks.find((c) => c.id === "color-contrast");
            return {
              target: n.target.map((t) => (Array.isArray(t) ? t.join(" >>> ") : t)).join(" | "),
              html: n.html.replace(/\s+/g, " ").slice(0, 240),
              text: el
                ? (el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || el.value || "")
                    .replace(/\s+/g, " ")
                    .trim()
                    .slice(0, 100)
                : null,
              box: b ? { w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 } : null,
              impact: n.impact,
              checks: checks.map((c) => c.id),
              contrast: cc?.data
                ? {
                    ratio: cc.data.contrastRatio,
                    required: Number.parseFloat(cc.data.expectedContrastRatio),
                    fg: cc.data.fgColor,
                    bg: cc.data.bgColor,
                    fontSize: cc.data.fontSize,
                    fontWeight: cc.data.fontWeight,
                    messageKey: cc.data.messageKey ?? null,
                  }
                : null,
              targetSize: checks.find((c) => c.id === "target-size")?.data ?? null,
              summary: (n.failureSummary || "").replace(/\s+/g, " ").slice(0, 300),
            };
          }),
        }));
      return {
        engine: r.testEngine.version,
        violations: pick(r.violations),
        incomplete: pick(r.incomplete),
        passes: r.passes.length,
        inapplicable: r.inapplicable.length,
      };
    },
    { tags: AXE_TAGS, rules: rules || null },
  );
}

/**
 * The dashboard paints three decorative layers behind every screen: a faint
 * glow on .app-shell and on main.app-main (radial gradients at 3-4% opacity)
 * and a grid texture and a second glow in main.app-main's ::before / ::after.
 * axe-core's colour-contrast rule gives no verdict for any text that sits on
 * a gradient or on a pseudo-element ("bgGradient", "pseudoContent"), which
 * here is nearly all text. With these three layers switched off axe can
 * decide. The numbers it then gives are for the flat colours underneath; the
 * colours as actually painted are measured by `paintedText` below.
 */
const DECORATION_OFF_CSS =
  ".app-shell, main.app-main { background-image: none !important } main.app-main::before, main.app-main::after { display: none !important }";

async function withStyle(page, css, fn) {
  const tag = await page.addStyleTag({ content: css });
  try {
    return await fn();
  } finally {
    await tag.evaluate((n) => n.remove()).catch(() => {});
  }
}

/** axe-core's colour-contrast rule with the decorative layers switched off. */
function runAxeContrastFlat(page) {
  return withStyle(page, DECORATION_OFF_CSS, () => runAxe(page, { rules: ["color-contrast"] }));
}

const FREEZE_CSS = "*, *::before, *::after { caret-color: transparent !important; }";

/**
 * Bring every running animation to its last frame (or hold it where it is, if
 * it never ends), so that two pictures taken a moment apart show the same
 * thing. Switching animations off in CSS is not safe here: rows that fade in
 * (the runs list) start invisible and would stay invisible.
 */
function finishAnimations(page) {
  return page.evaluate(() => {
    for (const a of document.getAnimations()) {
      try {
        a.finish();
      } catch {
        try {
          a.pause();
        } catch {
          // nothing to hold
        }
      }
    }
  });
}
const TEXT_OFF_CSS =
  "*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; } ::placeholder { color: transparent !important; }";

/**
 * Text contrast as painted, measured from pixels, with nothing on the page
 * switched off.
 *
 * The page is photographed twice at `dsf` device pixels per CSS pixel, with
 * the viewport stretched to the whole document: once as it is, once with
 * every text colour made transparent. Inside each run of text, the pixels
 * that changed most between the two pictures are the solid middles of the
 * letters. Their colour in the first picture is the text colour as painted;
 * the colour of the same pixels in the second picture is the background
 * directly behind the letters. The ratio of those two is "painted".
 *
 * As a cross-check, "computed" is the ratio between the element's computed
 * text colour (laid over the measured background) and that background.
 * Anti-aliasing can only make "painted" too low, never too high, so the
 * ratio reported for an element is the HIGHER of the two: a failure is only
 * claimed when both methods put it under the line.
 *
 * Required: 4.5:1, or 3:1 for large text (24 px and up, or 18.66 px and up in
 * bold), WCAG 2.2 success criterion 1.4.3.
 *
 * Returns { docHeight, capturedHeight, dsf, items: [...] }.
 */
async function paintedText(page, { dsf, only } = {}) {
  const original = page.viewportSize();
  const freeze = await page.addStyleTag({ content: FREEZE_CSS });
  await page.evaluate(() => window.scrollTo(0, 0));
  const maxCss = Math.floor(16000 / dsf);
  let docHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
  let capturedHeight = original.height;
  // Stretch the viewport to the whole document. Some screens grow a little
  // when the viewport grows, so repeat until the height settles.
  for (let i = 0; i < 4; i++) {
    const want = Math.min(Math.max(docHeight, original.height), maxCss);
    if (want === capturedHeight && i > 0) break;
    capturedHeight = want;
    await page.setViewportSize({ width: original.width, height: capturedHeight });
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo(0, 0));
    docHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
  }

  await finishAnimations(page);
  const items = await page.evaluate(
    ({ only }) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const cssPath = (el) => {
        const parts = [];
        let e = el;
        for (let i = 0; e && e.nodeType === 1 && i < 4; i++) {
          if (e.id) {
            parts.unshift(`#${e.id}`);
            break;
          }
          const cls = typeof e.className === "string" ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
          parts.unshift(e.tagName.toLowerCase() + (cls.length ? `.${cls.join(".")}` : ""));
          e = e.parentElement;
        }
        return parts.join(" > ");
      };
      const opacityOf = (el) => {
        let o = 1;
        for (let e = el; e; e = e.parentElement) o *= Number.parseFloat(getComputedStyle(e).opacity || "1");
        return o;
      };
      const describe = (el, text, rects, color) => {
        const cs = getComputedStyle(el);
        return {
          text: text.slice(0, 90),
          selector: cssPath(el),
          tag: el.tagName.toLowerCase(),
          cls: typeof el.className === "string" ? el.className.trim() : "",
          color,
          opacity: Math.round(opacityOf(el) * 1000) / 1000,
          fontSize: Math.round(Number.parseFloat(cs.fontSize) * 100) / 100,
          fontWeight: Number(cs.fontWeight) || 400,
          disabled: Boolean(el.closest(":disabled, [aria-disabled='true'], [inert]")),
          ariaHidden: Boolean(el.closest("[aria-hidden='true']")),
          logotype: Boolean(el.closest(".topbar-brand")),
          symbolOnly: !/[\p{L}\p{N}]/u.test(text),
          only: only ? only.findIndex((s) => el.matches(s) || el.closest(s)) : -1,
          rects: rects.map((r) => ({ x: r.left, y: r.top, w: r.width, h: r.height })),
        };
      };
      // The part of a text box that its ancestors let through: boxes that
      // clip or scroll hide what lies outside them, and what lies outside
      // them is painted with something else (or with nothing: screen-reader-
      // only text is clipped to a single pixel).
      const shown = (el, r) => {
        let left = r.left;
        let right = r.right;
        let top = r.top;
        let bottom = r.bottom;
        for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.display === "inline" || cs.display === "contents") continue;
          const b = a.getBoundingClientRect();
          if (cs.overflowX !== "visible") {
            left = Math.max(left, b.left + a.clientLeft);
            right = Math.min(right, b.left + a.clientLeft + a.clientWidth);
          }
          if (cs.overflowY !== "visible") {
            top = Math.max(top, b.top + a.clientTop);
            bottom = Math.min(bottom, b.top + a.clientTop + a.clientHeight);
          }
          if ((cs.clip && cs.clip !== "auto") || (cs.clipPath && cs.clipPath !== "none")) {
            if (b.width <= 2 || b.height <= 2) return null;
          }
        }
        if (right - left < 2 || bottom - top < 4) return null;
        return { left, top, right, bottom, width: right - left, height: bottom - top };
      };
      const out = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.nodeValue.replace(/\s+/g, " ").trim();
        if (!text) continue;
        const el = n.parentElement;
        if (!el || ["SCRIPT", "STYLE", "NOSCRIPT", "OPTION"].includes(el.tagName)) continue;
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        // Emoji are pictures with colours of their own, and they vanish with
        // the text colour too. Measure only the stretches between them.
        const raw = n.nodeValue;
        const rects = [];
        const emoji = /\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*/gu;
        let from = 0;
        const stretch = (a, b) => {
          while (a < b && /\s/.test(raw[a])) a++;
          while (b > a && /\s/.test(raw[b - 1])) b--;
          if (b <= a) return;
          const range = document.createRange();
          range.setStart(n, a);
          range.setEnd(n, b);
          for (const r of range.getClientRects()) {
            const c = shown(el, r);
            if (c && c.right > 0 && c.bottom > 0 && c.left < vw && c.top < vh) rects.push(c);
          }
        };
        for (let m = emoji.exec(raw); m; m = emoji.exec(raw)) {
          stretch(from, m.index);
          from = m.index + m[0].length;
        }
        stretch(from, raw.length);
        if (!rects.length) continue;
        const words = raw.replace(emoji, " ").replace(/\s+/g, " ").trim();
        if (!words) continue;
        out.push(describe(el, words, rects.slice(0, 6), getComputedStyle(el).color));
      }
      for (const el of document.querySelectorAll("input, textarea")) {
        if (["hidden", "checkbox", "radio", "range", "file", "color"].includes(el.type)) continue;
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const text = el.value || el.placeholder;
        if (!text) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 4 || r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) continue;
        const color = el.value ? getComputedStyle(el).color : getComputedStyle(el, "::placeholder").color;
        const d = describe(el, text, [r], color);
        d.placeholder = !el.value;
        out.push(d);
      }
      return out;
    },
    { only: only || null },
  );

  await finishAnimations(page);
  const shotA = await page.screenshot({ fullPage: false, type: "png" });
  const off = await page.addStyleTag({ content: TEXT_OFF_CSS });
  const shotB = await page.screenshot({ fullPage: false, type: "png" });
  await off.evaluate((n) => n.remove()).catch(() => {});
  await freeze.evaluate((n) => n.remove()).catch(() => {});
  await page.setViewportSize(original);

  const helper = await page.context().newPage();
  let measured;
  try {
    await helper.goto("about:blank");
    measured = await helper.evaluate(
      async ({ a, b, boxes, dsf }) => {
        const load = async (b64) => {
          const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
          const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
          const c = new OffscreenCanvas(bmp.width, bmp.height);
          const ctx = c.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
          ctx.drawImage(bmp, 0, 0);
          return { ctx, w: bmp.width, h: bmp.height };
        };
        const A = await load(a);
        const B = await load(b);
        return boxes.map((rects) =>
          rects.map((r) => {
            const x = Math.max(0, Math.floor(r.x * dsf));
            const y = Math.max(0, Math.floor(r.y * dsf));
            const w = Math.min(A.w - x, Math.ceil(r.w * dsf));
            const h = Math.min(A.h - y, Math.ceil(r.h * dsf));
            if (w < 2 || h < 2) return null;
            const da = A.ctx.getImageData(x, y, w, h).data;
            const db = B.ctx.getImageData(x, y, w, h).data;
            const n = w * h;
            const d = new Uint16Array(n);
            let max = 0;
            for (let i = 0; i < n; i++) {
              const k = i * 4;
              const v = Math.abs(da[k] - db[k]) + Math.abs(da[k + 1] - db[k + 1]) + Math.abs(da[k + 2] - db[k + 2]);
              d[i] = v;
              if (v > max) max = v;
            }
            if (max < 24) return { max, core: 0 };
            const th = max * 0.92;
            let core = 0;
            const f = [0, 0, 0];
            const g = [0, 0, 0];
            for (let i = 0; i < n; i++) {
              if (d[i] < th) continue;
              const k = i * 4;
              core++;
              for (let c = 0; c < 3; c++) {
                f[c] += da[k + c];
                g[c] += db[k + c];
              }
            }
            return { max, core, fg: f.map((v) => v / core), bg: g.map((v) => v / core) };
          }),
        );
      },
      { a: shotA.toString("base64"), b: shotB.toString("base64"), boxes: items.map((i) => i.rects), dsf },
    );
  } finally {
    await helper.close();
  }

  const round = (x) => Math.round(x * 100) / 100;
  const hex = (c) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const large = it.fontSize >= 24 || (it.fontSize >= 18.66 && it.fontWeight >= 700);
    it.required = large ? 3 : 4.5;
    let worst = null;
    for (const m of measured[i]) {
      if (!m || m.core < 3) continue;
      const painted = contrast(m.fg, m.bg);
      const c = parseColor(it.color);
      let computed = null;
      if (c) {
        const eff = over([c[0], c[1], c[2], (c[3] ?? 1) * it.opacity], m.bg);
        computed = contrast(eff, m.bg);
      }
      const ratio = computed === null ? painted : Math.max(painted, computed);
      if (!worst || ratio < worst.ratio) {
        worst = { ratio, painted, computed, fg: hex(m.fg), bg: hex(m.bg), corePixels: m.core };
      }
      // The two methods should agree. Where they do not, something other than
      // the text colour is being painted there; the element is flagged.
      if (computed !== null && Math.abs(painted - computed) / computed > 0.12) it.methodsDisagree = true;
    }
    if (worst) {
      it.ratio = round(worst.ratio);
      it.painted = round(worst.painted);
      it.computed = worst.computed === null ? null : round(worst.computed);
      it.fg = worst.fg;
      it.bg = worst.bg;
      it.corePixels = worst.corePixels;
      it.fails = it.ratio < it.required;
    } else {
      it.unmeasured = true;
    }
    const r0 = it.rects[0];
    it.box = { x: Math.round(r0.x), y: Math.round(r0.y), w: Math.round(r0.w), h: Math.round(r0.h) };
    delete it.rects;
  }
  return { docHeight, capturedHeight, dsf, items };
}

/** WCAG relative luminance and contrast ratio for two "rgb(r, g, b)" / "#rrggbb" colours. */
function parseColor(c) {
  if (!c) return null;
  const hex = /^#([0-9a-f]{6})$/i.exec(c.trim());
  if (hex) return [0, 2, 4].map((i) => Number.parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const m = /rgba?\(([^)]+)\)/.exec(c);
  if (!m) return null;
  const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
}

function luminance([r, g, b]) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Composite a possibly translucent colour over an opaque one. */
function over(top, under) {
  const a = top[3] ?? 1;
  return [0, 1, 2].map((i) => Math.round(top[i] * a + under[i] * (1 - a))).concat(1);
}

/**
 * What a screen loses at its current width: runs in the page. How far the
 * page scrolls sideways; how far content reaches past the right edge and
 * whether it can be reached (page scroll, a box of its own that scrolls, or
 * not at all); text and controls cut off; text squeezed to about one
 * character a line; text drawn over other text; boxes that hide part of
 * their own text. Self-contained: it is passed to page.evaluate.
 */
function layoutLoss() {
  const vw = document.documentElement.clientWidth;
  const y = window.scrollY;
  window.scrollTo(100000, y);
  const maxScrollX = Math.round(window.scrollX);
  window.scrollTo(0, y);
  const short = (el) => {
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    return el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + (cls.length ? `.${cls.join(".")}` : "");
  };
  const visible = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  // Where the right-hand limit of what can be seen lies for an element, and
  // whether a box of its own scrolls sideways. For a run of text the element
  // that holds it counts too (`self`): a line shortened with an ellipsis is
  // clipped by its own element.
  const bounds = (el, self) => {
    let limit = Number.POSITIVE_INFINITY;
    let clipper = null;
    let scrollBox = null;
    let ellipsis = false;
    for (let a = self ? el : el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const ox = cs.overflowX;
      if (ox === "visible" || cs.display === "inline" || cs.display === "contents") continue;
      const r = a.getBoundingClientRect();
      const right = r.left + a.clientLeft + a.clientWidth;
      if ((ox === "auto" || ox === "scroll") && a.scrollWidth > a.clientWidth + 1) {
        scrollBox = scrollBox || a;
        continue;
      }
      if (right < limit) {
        limit = right;
        clipper = a;
        ellipsis = cs.textOverflow === "ellipsis";
      }
    }
    return { limit, clipper, scrollBox, ellipsis };
  };
  // "truncated inside its box": a box that ends short of the screen edge clips
  // it. "cut off past the screen edge": it runs past the edge of the screen and
  // the page does not scroll far enough to bring the rest into view.
  const fate = (el, right, self) => {
    const b = bounds(el, self);
    if (b.scrollBox) return { fate: "own scroll box", box: short(b.scrollBox) };
    const past = right - vw;
    if (b.limit < vw - 1 || past <= 1) {
      const hiddenPx = Math.round(right - b.limit);
      if (hiddenPx > 1) return { fate: "truncated inside its box", hidden: hiddenPx, hiddenPx, ellipsis: b.ellipsis, clippedBy: short(b.clipper) };
      return null;
    }
    const reach = Math.min(b.limit, vw + maxScrollX);
    const hiddenPx = Math.round(right - reach);
    if (hiddenPx <= 1) return { fate: "page scroll", past: Math.round(past) };
    return { fate: "cut off past the screen edge", past: Math.round(past), hiddenPx, ellipsis: b.ellipsis, clippedBy: b.clipper ? short(b.clipper) : "the page (it does not scroll that far)" };
  };

  const text = [];
  const lines = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.nodeValue.replace(/\s+/g, " ").trim();
    if (!t) continue;
    const el = n.parentElement;
    if (!el || !visible(el) || ["SCRIPT", "STYLE", "NOSCRIPT", "OPTION"].includes(el.tagName)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) continue;
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    // Text parked off-screen on purpose (screen-reader-only text, closed drawers).
    if (right <= 0 || rects.every((r) => r.width <= 1 || r.height <= 1)) continue;
    // Screen-reader-only text: its box (or its parent's) is clipped to a pixel or two.
    const own = el.getBoundingClientRect();
    const up = el.parentElement ? el.parentElement.getBoundingClientRect() : own;
    if ((own.width <= 2 && own.height <= 2) || (up.width <= 2 && up.height <= 2)) continue;
    const f = fate(el, right, true);
    const cs = getComputedStyle(el);
    for (const r of rects) {
      if (r.width > 2 && r.height > 2) lines.push({ el, t, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    const fontSize = Number.parseFloat(cs.fontSize);
    const lineHeight = Number.parseFloat(cs.lineHeight) || fontSize * 1.3;
    const box = el.getBoundingClientRect();
    // Squeezed: the text is broken over many lines of a few characters each
    // (a title one or two letters wide, a message in a column six letters wide).
    const perLine = t.length / rects.length;
    const squeezed = t.length >= 12 && rects.length >= 4 && perLine <= 6.5;
    if (f || squeezed) {
      text.push({
        text: t.slice(0, 70),
        in: short(el),
        left: Math.round(left),
        right: Math.round(right),
        wholly: left >= vw,
        squeezed: squeezed ? { width: Math.round(Math.max(...rects.map((r) => r.width))), lines: rects.length, charsPerLine: Math.round(perLine * 10) / 10 } : null,
        ...(f || { fate: "squeezed only" }),
      });
    }
  }

  const controls = [];
  for (const el of document.querySelectorAll("a[href], button, input, select, textarea, summary, [role='button'], [role='link'], [role='checkbox'], [role='tab']")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1 || r.right <= 0) continue;
    const f = fate(el, r.right, false);
    if (f && (f.fate === "cut off past the screen edge" || f.fate === "truncated inside its box")) {
      const shownWidth = Math.max(0, Math.round(r.right - f.hiddenPx - Math.max(r.left, 0)));
      controls.push({
        name: (el.getAttribute("aria-label") || el.innerText || el.value || el.title || "").replace(/\s+/g, " ").trim().slice(0, 50),
        in: short(el),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        onScreenWidth: shownWidth,
        wholly: shownWidth <= 0,
        ...f,
      });
    }
  }

  // The widest thing on the page that is not inside a sideways-scrolling box of its own.
  let widest = { right: vw, el: null };
  for (const el of document.body.querySelectorAll("*")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if (r.right > widest.right && !bounds(el, false).scrollBox) widest = { right: r.right, el };
  }
  const scrollBoxes = [...document.body.querySelectorAll("*")]
    .filter((el) => visible(el) && ["auto", "scroll"].includes(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1)
    .map((el) => ({
      box: short(el),
      // A table or a block of code may scroll sideways under the criterion; other content may not need to.
      kind: el.matches("pre, code") ? "code" : el.matches("table") || el.querySelector("table") ? "table" : "other",
      width: el.clientWidth,
      content: el.scrollWidth,
      scrollsBy: el.scrollWidth - el.clientWidth,
      text: el.innerText.replace(/\s+/g, " ").trim().slice(0, 40),
    }));

  // Runs of text drawn on top of each other: two lines of text from different
  // elements whose boxes share at least 3 px each way, where both are in the
  // paint stack at the middle of the shared area. Bars that are fixed to the
  // screen (content scrolls under them by design) are left out.
  const pinned = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const p = getComputedStyle(a).position;
      if (p === "fixed" || p === "sticky") return true;
    }
    return false;
  };
  const overlaps = [];
  for (let i = 0; i < lines.length && overlaps.length < 40; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i];
      const b = lines[j];
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ix < 3 || iy < 3) continue;
      if (pinned(a.el) !== pinned(b.el)) continue;
      const cx = Math.max(a.left, b.left) + ix / 2;
      const cy = Math.max(a.top, b.top) + iy / 2;
      if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) {
        // Off the visible screen: cannot ask what is painted there; count it by geometry.
        overlaps.push({ a: a.t.slice(0, 40), b: b.t.slice(0, 40), inA: short(a.el), inB: short(b.el), sharedPx: `${Math.round(ix)}x${Math.round(iy)}`, checkedPaint: false });
        continue;
      }
      const stack = document.elementsFromPoint(cx, cy);
      const has = (el) => stack.some((s) => s === el || el.contains(s));
      if (has(a.el) && has(b.el)) {
        overlaps.push({ a: a.t.slice(0, 40), b: b.t.slice(0, 40), inA: short(a.el), inB: short(b.el), sharedPx: `${Math.round(ix)}x${Math.round(iy)}`, checkedPaint: true });
      }
    }
  }
  // Boxes that hide part of their own text below their bottom edge.
  const clippedVertically = [...document.body.querySelectorAll("*")]
    .filter((el) => {
      if (!visible(el)) return false;
      const cs = getComputedStyle(el);
      if (!["hidden", "clip"].includes(cs.overflowY)) return false;
      if (el.scrollHeight <= el.clientHeight + 2 || el.clientHeight < 4) return false;
      return el.innerText && el.innerText.trim().length > 0 && el.getBoundingClientRect().width > 1;
    })
    .map((el) => ({ box: short(el), shows: el.clientHeight, needs: el.scrollHeight, text: el.innerText.replace(/\s+/g, " ").trim().slice(0, 50) }))
    .slice(0, 30);

  const by = (k) => text.filter((t) => t.fate === k);
  return {
    viewportWidth: vw,
    innerWidth: window.innerWidth,
    visualViewportScale: window.visualViewport ? Math.round(window.visualViewport.scale * 100) / 100 : null,
    documentWidth: document.documentElement.scrollWidth,
    pageScrollsSidewaysBy: maxScrollX,
    contentPastEdgePx: Math.round(widest.right - vw),
    widestThing: widest.el ? short(widest.el) : null,
    textCutOff: by("cut off past the screen edge"),
    textByPageScroll: by("page scroll"),
    textInOwnScrollBox: by("own scroll box").length,
    textTruncatedInBox: by("truncated inside its box"),
    textClippedInBoxNoEllipsis: by("truncated inside its box").filter((t) => !t.ellipsis),
    textShortenedWithEllipsis: by("truncated inside its box").filter((t) => t.ellipsis),
    textSqueezed: text.filter((t) => t.squeezed),
    controlsCutOff: controls,
    textOverlapping: overlaps,
    textClippedVertically: clippedVertically,
    scrollBoxes,
    pageHeight: document.documentElement.scrollHeight,
    scrolledOnArrival: Math.round(y),
  };
}

/**
 * Painted contrast of the text inside the elements matching `selectors`, on the
 * screen `page` is showing. One line per distinct run of text, lowest first.
 */
async function contrastOf(page, dsf, selectors) {
  const m = await paintedText(page, { dsf, only: selectors });
  const seen = new Set();
  return m.items
    .filter((it) => it.only >= 0 && !it.unmeasured && !it.disabled && !it.symbolOnly)
    .filter((it) => {
      const k = `${it.selector}|${it.text}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => a.ratio - b.ratio);
}

function contrastLine(it) {
  return `"${it.text.slice(0, 60)}" ${it.ratio}:1, needs ${it.required}:1 (${it.fg} on ${it.bg}, ${it.fontSize}px${it.fontWeight >= 600 ? " bold" : ""})`;
}

/**
 * Run one finding check: `body` gets { instance, base } and returns
 * { present, saw: string[] } or { couldNotRun }. Exit 1 while the problem is
 * present, 0 when it is absent, 2 when the check could not run.
 */
async function check(name, body) {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error(`usage: node ${name} <instance> <dashboard-url>`);
    process.exit(2);
  }
  let code = 2;
  try {
    const r = await body({ instance, base: base.replace(/\/$/, "") });
    for (const line of r.saw || []) console.log(line);
    if (r.couldNotRun) console.log(`CHECK COULD NOT RUN: ${r.couldNotRun}`);
    else {
      console.log(r.present ? "PRESENT" : "ABSENT");
      code = r.present ? 1 : 0;
    }
  } catch (e) {
    console.log(`CHECK COULD NOT RUN: ${String(e).split("\n")[0].slice(0, 300)}`);
  }
  process.exit(code);
}

module.exports = {
  KEY,
  AXE_TAGS,
  SCREENS,
  SIZES,
  lib,
  toolsDir,
  axeSource,
  axeVersion,
  evidenceDir,
  args,
  sh,
  bridge,
  pending,
  ensurePending,
  failedRun,
  ensureFailedRun,
  loadAverage,
  storageFor,
  openAt,
  openProfile,
  appPathOf,
  waitPath,
  sideMenu,
  bottomBar,
  reach,
  pageState,
  runAxe,
  DECORATION_OFF_CSS,
  withStyle,
  runAxeContrastFlat,
  paintedText,
  contrastOf,
  contrastLine,
  layoutLoss,
  parseColor,
  luminance,
  contrast,
  over,
  check,
};

if (require.main === module) {
  console.error("a11y-perf-lib.cjs is shared code for the a11y-perf-*.cjs measurements; run one of those.");
  process.exit(2);
}
