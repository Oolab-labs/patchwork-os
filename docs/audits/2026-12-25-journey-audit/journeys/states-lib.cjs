// Helpers for the "states" pass: every screen that sits on a journey, captured
// in five states at two sizes.
//
// Nothing here changes the product. The harness sets a state (bridge stopped,
// recipes set aside, seeds); the browser then goes from screen to screen by
// pressing what is on screen, and where a screen cannot be reached that way in
// a given state (an empty list has no row to press) it is opened by the address
// a person would still have in a bookmark or a restored tab. How each screen
// was reached is written into the record.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

const HARNESS = path.resolve(__dirname, "..", "harness");
const lib = require(path.join(HARNESS, "lib.cjs"));

const SCREENS = [
  { key: "01-signin", title: "Sign-in page" },
  { key: "02-overview", title: "Overview" },
  { key: "03-butler", title: "Butler" },
  { key: "04-automations", title: "Automations list" },
  { key: "05-automation", title: "One automation's page" },
  { key: "06-inbox", title: "Inbox" },
  { key: "07-approvals", title: "Approvals queue" },
  { key: "08-request", title: "One request's page" },
  { key: "09-runs", title: "Runs list" },
  { key: "10-run", title: "One run's page" },
  { key: "11-activity", title: "Activity" },
];

// The dashboard routes that are answered by asking the bridge.
const BRIDGE_ROUTE = /\/dashboard\/api\/(bridge|inbox|connections|connector-requests)(\/|\?|$)/;

function auditRoot() {
  return lib.auditRoot();
}

function evidenceDir(instance, ...parts) {
  const dir = path.join(auditRoot(), "evidence", "states", instance, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sh(file, args, extraEnv = {}) {
  return execFileSync(file, args, {
    env: { ...process.env, AUDIT_ROOT: auditRoot(), ...extraEnv },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Ask the instance's bridge directly. Only to set a state or to check afterwards. */
function bridge(instance, method, route, body) {
  const args = [instance, method, route];
  if (body !== undefined) args.push(JSON.stringify(body));
  let out = "";
  try {
    out = sh(path.join(HARNESS, "bridge.sh"), args);
  } catch (e) {
    return { failed: String(e.stderr || e.message).slice(0, 200) };
  }
  try {
    return JSON.parse(out);
  } catch {
    return { unparsed: out.slice(0, 300) };
  }
}

function bridgeRunning(instance) {
  const ide = path.join(lib.homeDir(instance), ".claude", "ide");
  let locks = [];
  try {
    locks = fs.readdirSync(ide).filter((f) => /^\d+\.lock$/.test(f));
  } catch {
    return false;
  }
  if (locks.length === 0) return false;
  const r = bridge(instance, "GET", "/runs");
  return !r.failed;
}

/** What the bridge holds, in counts. The truth each screen is judged against. */
function truth(instance) {
  if (!bridgeRunning(instance)) return { bridge: "not running" };
  const runs = bridge(instance, "GET", "/runs");
  const recipes = bridge(instance, "GET", "/recipes");
  const approvals = bridge(instance, "GET", "/approvals");
  const inbox = bridge(instance, "GET", "/inbox");
  const runList = Array.isArray(runs) ? runs : (runs.runs ?? []);
  const byStatus = {};
  for (const r of runList) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  return {
    bridge: "running",
    recipes: (recipes.recipes ?? []).map((r) => r.name),
    runs: runList.length,
    runsByStatus: byStatus,
    runSeqs: runList.map((r) => ({ seq: r.seq, recipe: r.recipeName, status: r.status })),
    approvals: (Array.isArray(approvals) ? approvals : []).map((a) => ({
      callId: a.callId,
      toolName: a.toolName,
      tier: a.tier,
    })),
    inboxItems: (inbox.items ?? []).length,
  };
}

/**
 * A fresh browser profile at one of the two audit sizes. Same settings as the
 * harness's openProfile; the one addition is `blockServiceWorkers`, used only
 * where requests are answered inside the browser, so that every one of them is
 * seen by the interception.
 */
async function openCtx(size, opts = {}) {
  const dims = lib.SIZES[size];
  if (!dims) throw new Error(`unknown size ${size}`);
  // opts.browser: put this profile in an already running browser (each context
  // is still its own profile, with its own cookies and its own connections).
  // opts.storageState: start signed in, with what another profile saved.
  const browser = opts.browser ?? (await chromium.launch());
  const context = await browser.newContext({
    viewport: { width: dims.width, height: dims.height },
    deviceScaleFactor: opts.scale ?? 1,
    isMobile: Boolean(dims.isMobile),
    hasTouch: Boolean(dims.hasTouch),
    reducedMotion: "reduce",
    serviceWorkers: opts.blockServiceWorkers ? "block" : "allow",
    storageState: opts.storageState,
  });
  if (opts.storage) {
    await context.addInitScript((entries) => {
      for (const [k, v] of Object.entries(entries)) {
        if (window.localStorage.getItem(k) === null) window.localStorage.setItem(k, v);
      }
    }, opts.storage);
  }
  const page = await context.newPage();
  const net = { api: [], consoleErrors: [], dialogs: [] };
  const watch = (pg) => {
    pg.on("response", (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith("/dashboard/api/")) {
        net.api.push({ status: r.status(), method: r.request().method(), path: u.pathname + u.search });
      }
    });
    pg.on("requestfailed", (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith("/dashboard/api/")) {
        net.api.push({ status: `failed: ${r.failure()?.errorText}`, method: r.method(), path: u.pathname + u.search });
      }
    });
    pg.on("console", (m) => {
      if (m.type() === "error") net.consoleErrors.push(m.text().slice(0, 240));
    });
    pg.on("pageerror", (e) => net.consoleErrors.push(`pageerror: ${String(e).slice(0, 240)}`));
    pg.on("dialog", async (d) => {
      // Recorded verbatim. Dismissed unless the walk says the person presses OK.
      net.dialogs.push({ type: d.type(), message: d.message(), answered: opts.dialogs === "accept" ? "OK" : "Cancel" });
      if (opts.dialogs === "accept") await d.accept().catch(() => {});
      else await d.dismiss().catch(() => {});
    });
  };
  watch(page);
  const close = () => (opts.browser ? context.close() : browser.close());
  return { browser, context, page, net, watch, size, close };
}

/**
 * Answer the dashboard's bridge routes inside the browser.
 * mode "500": every such request is answered 500 with the JSON body the
 *   dashboard's own proxy sends when the bridge answers 500.
 * mode "slow": every such request is held for `delayMs` and then let through.
 * Returns a counter of what was intercepted.
 */
async function simulateBridge(context, mode, delayMs = 10000) {
  const seen = { mode, intercepted: 0, paths: {} };
  await context.route(
    (url) => BRIDGE_ROUTE.test(url.pathname),
    async (route) => {
      seen.intercepted += 1;
      const p = new URL(route.request().url()).pathname.replace(/^\/dashboard\/api\//, "");
      seen.paths[p] = (seen.paths[p] ?? 0) + 1;
      try {
        if (mode === "500") {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Bridge returned 500" }),
          });
        } else {
          await new Promise((r) => setTimeout(r, delayMs));
          await route.continue();
        }
      } catch {
        // The page moved on while the request was held.
      }
    },
  );
  return seen;
}

/** Everything about the current screen that can be read without judging it. */
async function readScreen(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const shown = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
    };
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
    };
    const flat = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const texts = (sel) =>
      [...document.querySelectorAll(sel)].filter(shown).map((e) => flat(e.innerText)).filter(Boolean);

    // Things that say "still loading".
    const busy = [];
    const busySel =
      '[aria-busy="true"], [role="progressbar"], [class*="skeleton" i], [class*="spinner" i], [class*="shimmer" i], [class*="loading" i]';
    for (const el of document.querySelectorAll(busySel)) {
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      busy.push({
        cls: String(el.className).slice(0, 60),
        text: flat(el.innerText).slice(0, 80),
        inView: inView(el),
        box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      });
    }
    const loadingWords = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n = walker.nextNode();
    while (n) {
      const s = flat(n.nodeValue);
      if (s && /(loading|connecting|fetching|waiting for|please wait|working)\b.{0,3}(…|\.\.\.)|^(loading|connecting)\b/i.test(s)) {
        const el = n.parentElement;
        if (el && shown(el)) loadingWords.push({ text: s.slice(0, 100), inView: inView(el) });
      }
      n = walker.nextNode();
    }

    // Sideways overflow.
    const doc = document.documentElement;
    const overflowX = Math.max(doc.scrollWidth, document.body.scrollWidth) - vw;
    const past = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!shown(el) || !inView(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 2 || r.left < -2) {
        // Is it inside something a person can scroll sideways?
        let scrollable = false;
        let clipped = false;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const ox = getComputedStyle(a).overflowX;
          if (ox === "auto" || ox === "scroll") {
            scrollable = true;
            break;
          }
          if (ox === "hidden" || ox === "clip") {
            clipped = true;
            break;
          }
        }
        const own = flat(
          [...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.nodeValue).join(" "),
        );
        if (own || el.tagName === "BUTTON" || el.tagName === "A" || el.tagName === "INPUT") {
          past.push({
            tag: el.tagName.toLowerCase(),
            text: (own || flat(el.innerText)).slice(0, 70),
            left: Math.round(r.left),
            right: Math.round(r.right),
            top: Math.round(r.top),
            inScroller: scrollable,
            clippedByAncestor: clipped,
          });
        }
      }
    }
    // Text cut short with an ellipsis.
    const cut = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!shown(el) || !inView(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) {
        cut.push(flat(el.innerText).slice(0, 80));
      }
    }

    const main = document.querySelector("main");
    return {
      title: document.title,
      headings: texts("h1, h2").slice(0, 12),
      pill: texts(".identity-pill").join(" | "),
      sidebarBridge: texts(".app-sidebar-bridge").join(" | "),
      offlineBanner: texts('#main-content > [role="status"]').join(" | "),
      bellDot: document.querySelectorAll(".topbar-bell-dot").length,
      navBadges: texts(".app-nav a").filter((t) => /\d/.test(t)),
      alerts: texts('[role="alert"]').slice(0, 8),
      busy: busy.slice(0, 12),
      loadingWords: loadingWords.slice(0, 12),
      overflowX,
      past: past.slice(0, 14),
      cut: [...new Set(cut)].slice(0, 14),
      scrollHeight: doc.scrollHeight,
      mainText: flat(main ? main.innerText : document.body.innerText).slice(0, 7000),
      bodyTextHead: flat(document.body.innerText).slice(0, 600),
    };
  });
}

/** Screenshot of the first screen and of the whole page, plus the reading. */
async function capture(session, dir, name, meta) {
  const { page, net, size } = session;
  const file = path.join(dir, `${name}-${size}.png`);
  await page.screenshot({ path: file, fullPage: false });
  let full = null;
  try {
    full = path.join(dir, "full", `${name}-${size}-full.png`);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    await page.screenshot({ path: full, fullPage: true });
  } catch {
    full = null;
  }
  const read = await readScreen(page);
  const api = net.api.splice(0, net.api.length);
  const consoleErrors = net.consoleErrors.splice(0, net.consoleErrors.length);
  const tally = {};
  for (const a of api) {
    const k = `${a.status} ${a.method} ${a.path.replace(/^\/dashboard\/api\//, "").replace(/\?.*$/, "")}`;
    tally[k] = (tally[k] ?? 0) + 1;
  }
  return {
    ...meta,
    size,
    url: page.url(),
    at: new Date().toISOString(),
    screenshot: file,
    fullPage: full,
    ...read,
    api: tally,
    consoleErrors: [...new Set(consoleErrors)].slice(0, 8),
  };
}

/** Press a menu entry by where it leads, as a person presses it by its label. */
async function pressMenu(session, href) {
  const { page, size } = session;
  const target = `/dashboard${href === "/" ? "" : href}`;
  if (size === "desktop") {
    const link = page.locator(`aside.app-sidebar a[href="${target}"]`).first();
    if ((await link.count()) > 0 && (await link.isVisible())) {
      const label = (await link.innerText()).replace(/\s+/g, " ").trim();
      await link.click();
      return `pressed "${label}" in the side menu`;
    }
    return null;
  }
  const tab = page.locator(`nav.mobile-bottom-nav a[href="${target}"]`).first();
  if ((await tab.count()) > 0 && (await tab.isVisible())) {
    const label = (await tab.innerText()).replace(/\s+/g, " ").trim();
    await tab.tap();
    return `tapped "${label}" in the bottom bar`;
  }
  const more = page.locator("nav.mobile-bottom-nav button", { hasText: "More" }).first();
  if ((await more.count()) > 0 && (await more.isVisible())) {
    await more.tap();
    const item = page.locator(`#mobile-more-sheet a[href="${target}"]`).first();
    try {
      await item.waitFor({ state: "visible", timeout: 3000 });
      const label = (await item.innerText()).replace(/\s+/g, " ").trim();
      await item.tap();
      return `tapped "More", then "${label}"`;
    } catch {
      await page.keyboard.press("Escape").catch(() => {});
      return null;
    }
  }
  return null;
}

async function byAddress(session, base, pathPart, why) {
  await session.page.goto(`${base}${pathPart}`, { waitUntil: "domcontentloaded" });
  return `opened by address (${why})`;
}

/**
 * Go to one of the eleven screens. `ids` carries the automation, request and
 * run to open when no row can be pressed.
 */
async function goTo(session, base, key, ids = {}) {
  const { page } = session;
  const menu = async (href, fallbackWhy) =>
    (await pressMenu(session, href)) ?? (await byAddress(session, base, href === "/" ? "" : href, fallbackWhy));
  switch (key) {
    case "02-overview":
      return menu("/", "no menu entry found");
    case "03-butler":
      return menu("/butler", "no menu entry found");
    case "04-automations":
      return menu("/recipes", "no menu entry found");
    case "06-inbox":
      return menu("/inbox", "no menu entry found");
    case "07-approvals":
      return menu("/approvals", "no menu entry found");
    case "11-activity":
      return menu("/activity", "no menu entry found");
    case "09-runs": {
      const direct = await pressMenu(session, "/runs");
      if (direct) return direct;
      const how = await menu("/activity", "no menu entry found");
      await lib.settle(page, 800);
      const tab = page.locator('nav.cluster-tabs a[href="/dashboard/runs"]').first();
      if ((await tab.count()) > 0 && (await tab.isVisible())) {
        await tab.click();
        return `${how}, then pressed the "Runs" tab`;
      }
      return byAddress(session, base, "/runs", "the Runs tab was not on screen");
    }
    case "05-automation": {
      const how = await menu("/recipes", "no menu entry found");
      const want = ids.recipe ?? "daily-status";
      const card = page.locator(`main a[href="/dashboard/recipes/${want}"]`).first();
      try {
        await card.waitFor({ state: "visible", timeout: ids.listWaitMs ?? 3000 });
        await card.click();
        return `${how}, then pressed the "${want}" card`;
      } catch {
        // No card on screen in this state.
      }
      return byAddress(session, base, `/recipes/${want}`, "no card to press in this state; a bookmark or a restored tab");
    }
    case "10-run": {
      const direct = await pressMenu(session, "/runs");
      let how = direct;
      if (!how) {
        how = await menu("/activity", "no menu entry found");
        await lib.settle(page, 800);
        const tab = page.locator('nav.cluster-tabs a[href="/dashboard/runs"]').first();
        if ((await tab.count()) > 0 && (await tab.isVisible())) {
          await tab.click();
          how = `${how}, then pressed the "Runs" tab`;
        }
      }
      if (ids.runSeq !== undefined) {
        // A row opens in place; "Open full run" inside it leads to the run's page.
        const row = page.locator(`main [data-run-row$="-${ids.runSeq}"]`).first();
        try {
          await row.waitFor({ state: "visible", timeout: ids.listWaitMs ?? 3000 });
          await row.click();
          const open = page.getByRole("link", { name: /Open full run/ }).first();
          await open.waitFor({ state: "visible", timeout: 5000 });
          await open.click();
          await page.waitForURL((u) => /\/runs\/[^/?]+/.test(u.pathname), { timeout: 8000 });
          return `${how}, then pressed the row of run #${ids.runSeq} and "Open full run" inside it`;
        } catch {
          // No such row on screen in this state.
        }
      }
      return byAddress(session, base, `/runs/${ids.runSeq ?? 1}`, "no row to press in this state; a bookmark or a restored tab");
    }
    case "08-request":
      return byAddress(
        session,
        base,
        `/approvals/${ids.callId ?? "00000000-0000-4000-8000-000000000000"}`,
        "the queue has no link to a request's own page; this is the address a notification carries",
      );
    default:
      throw new Error(`unknown screen ${key}`);
  }
}

/** Put several screenshots side by side in one image, each with a caption. */
async function contactSheet(files, out, opts = {}) {
  const cols = opts.cols ?? 3;
  const width = opts.width ?? 640;
  const items = files.filter((f) => f && fs.existsSync(f.file));
  if (items.length === 0) return null;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: cols * (width + 12) + 12, height: 800 } });
  const cells = items
    .map((f) => {
      const b64 = fs.readFileSync(f.file).toString("base64");
      return `<figure><figcaption>${f.caption.replace(/</g, "&lt;")}</figcaption><img src="data:image/png;base64,${b64}" width="${width}"></figure>`;
    })
    .join("");
  await page.setContent(
    `<html><body style="margin:6px;background:#fff;font:13px/1.3 sans-serif;display:grid;grid-template-columns:repeat(${cols},${width}px);gap:12px">
     <style>figure{margin:0;border:1px solid #999}figcaption{padding:3px 6px;background:#222;color:#fff;font-weight:600}img{display:block}</style>${cells}</body></html>`,
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: out, fullPage: true });
  await browser.close();
  return out;
}


/**
 * Visit the eleven screens in one state at the given sizes and record each.
 *
 * opts.simulate   "500" | "slow": answer the bridge routes inside the browser
 * opts.times      capture at these many milliseconds after arriving (default:
 *                 once, after the page has settled)
 * opts.ids        { recipe, runSeq, callId } to open when no row can be pressed
 * opts.screens    limit to these screen keys
 */
async function walk(instance, base, stateKey, opts = {}) {
  const dir = evidenceDir(instance, stateKey);
  const cells = [];
  const sims = {};
  const wanted = (k) => !opts.screens || opts.screens.includes(k);
  const shoot = async (s, key, reached) => {
    if (opts.times) {
      const t0 = Date.now();
      for (const t of opts.times) {
        const left = t - (Date.now() - t0);
        if (left > 0) await s.page.waitForTimeout(left);
        cells.push(
          await capture(s, dir, `${key}-t${Math.round(t / 1000)}s`, {
            screen: key,
            state: stateKey,
            reached,
            afterMs: Date.now() - t0,
          }),
        );
      }
    } else {
      const t0 = Date.now();
      await lib.settle(s.page, opts.settleMs ?? 2500);
      cells.push(await capture(s, dir, key, { screen: key, state: stateKey, reached, afterMs: Date.now() - t0 }));
    }
  };
  for (const size of opts.sizes ?? ["desktop", "phone"]) {
    const s = await openCtx(size, { blockServiceWorkers: Boolean(opts.simulate), storage: opts.storage });
    try {
      if (opts.simulate) sims[size] = await simulateBridge(s.context, opts.simulate, opts.delayMs);
      await s.page.goto(base, { waitUntil: "domcontentloaded" });
      if (wanted("01-signin")) {
        await shoot(s, "01-signin", "typed the dashboard's address; it sent the browser to the sign-in page");
      }
      await s.page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
      await Promise.all([
        s.page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 20000 }),
        s.page.getByRole("button", { name: "Sign in" }).click(),
      ]);
      if (wanted("02-overview")) {
        const landed = new URL(s.page.url()).pathname;
        if (landed === "/dashboard" || landed === "/dashboard/") {
          await shoot(s, "02-overview", "signed in; the dashboard landed here");
        } else {
          const how = await goTo(s, base, "02-overview", opts.ids);
          await shoot(s, "02-overview", `signed in, landed on ${landed}; ${how}`);
        }
      }
      for (const { key } of SCREENS) {
        if (key === "01-signin" || key === "02-overview" || !wanted(key)) continue;
        let how;
        try {
          how = await goTo(s, base, key, opts.ids);
        } catch (e) {
          how = `could not be reached: ${String(e).slice(0, 160)}`;
        }
        await shoot(s, key, how);
      }
    } finally {
      await s.close();
    }
  }
  const record = {
    instance,
    base,
    state: stateKey,
    note: opts.note ?? null,
    simulated: opts.simulate ? sims : null,
    truth: opts.truth ?? truth(instance),
    cells,
  };
  lib.writeResult(path.join(dir, `${stateKey}.json`), record);
  return record;
}

/** One contact sheet per size for a walked state. */
async function sheets(record, instance) {
  const dir = evidenceDir(instance, record.state);
  const out = [];
  for (const size of ["desktop", "phone"]) {
    const cells = record.cells.filter((c) => c.size === size);
    if (cells.length === 0) continue;
    const files = cells.map((c) => ({
      file: c.screenshot,
      caption: `${path.basename(c.screenshot, ".png")} · ${record.state}`,
    }));
    const per = size === "desktop" ? 6 : 12;
    for (let i = 0; i < files.length; i += per) {
      const file = path.join(dir, `sheet-${size}-${1 + i / per}.png`);
      await contactSheet(files.slice(i, i + per), file, size === "desktop" ? { cols: 2, width: 960 } : { cols: 6, width: 390 });
      out.push(file);
    }
  }
  return out;
}

/** A short table of what the machine could read from each cell. */
function digest(record) {
  const lines = [];
  for (const c of record.cells) {
    const flags = [];
    if (c.offlineBanner) flags.push("offline-banner");
    if (c.busy.some((b) => b.inView) || c.loadingWords.some((b) => b.inView)) flags.push("loading-in-view");
    if (c.overflowX > 2) flags.push(`overflowX+${c.overflowX}`);
    const unreach = c.past.filter((p) => !p.inScroller).length;
    if (unreach) flags.push(`past-edge:${unreach}`);
    if (c.alerts.length) flags.push(`alerts:${c.alerts.length}`);
    lines.push(
      `${c.screen.padEnd(15)} ${c.size.padEnd(7)} ${String(c.afterMs).padStart(6)}ms pill="${c.pill}" ${flags.join(" ")}\n    reached: ${c.reached}\n    url: ${c.url}\n    text: ${c.mainText.slice(0, 330)}`,
    );
  }
  return lines.join("\n");
}

// ── Setting a state with the harness ───────────────────────────────────────

const KEEP_IN_PATCHWORK = new Set([".env", "config.json", "tokens"]);

function asideDir(instance) {
  return path.join(lib.homeDir(instance), ".audit-states-aside");
}

/**
 * "Nothing installed": every recipe file, and anything an earlier run left
 * (run log, inbox items, activity log), is moved to a folder beside the
 * install, and the bridge is restarted. `putBack` reverses it exactly.
 */
function setAside(instance) {
  const home = lib.homeDir(instance);
  const pw = path.join(home, ".patchwork");
  const aside = asideDir(instance);
  if (fs.existsSync(aside)) throw new Error(`${aside} already exists: run putBack first`);
  sh(path.join(HARNESS, "instance.sh"), ["stop-bridge", instance]);
  fs.mkdirSync(path.join(aside, "patchwork"), { recursive: true });
  fs.mkdirSync(path.join(aside, "ide"), { recursive: true });
  const moved = [];
  for (const entry of fs.readdirSync(pw)) {
    if (KEEP_IN_PATCHWORK.has(entry)) continue;
    fs.renameSync(path.join(pw, entry), path.join(aside, "patchwork", entry));
    moved.push(entry);
  }
  for (const d of ["recipes", "inbox", "journal"]) fs.mkdirSync(path.join(pw, d), { recursive: true });
  const ide = path.join(home, ".claude", "ide");
  for (const f of fs.existsSync(ide) ? fs.readdirSync(ide) : []) {
    if (/^activity-.*\.jsonl$/.test(f) || /^(checkpoint|tasks)-.*\.json$/.test(f)) {
      fs.renameSync(path.join(ide, f), path.join(aside, "ide", f));
      moved.push(f);
    }
  }
  sh(path.join(HARNESS, "instance.sh"), ["restart-bridge", instance]);
  return moved;
}

function putBack(instance) {
  const home = lib.homeDir(instance);
  const pw = path.join(home, ".patchwork");
  const aside = asideDir(instance);
  if (!fs.existsSync(aside)) return false;
  sh(path.join(HARNESS, "instance.sh"), ["stop-bridge", instance]);
  for (const entry of fs.readdirSync(path.join(aside, "patchwork"))) {
    fs.rmSync(path.join(pw, entry), { recursive: true, force: true });
    fs.renameSync(path.join(aside, "patchwork", entry), path.join(pw, entry));
  }
  const ide = path.join(home, ".claude", "ide");
  for (const f of fs.readdirSync(path.join(aside, "ide"))) {
    fs.renameSync(path.join(aside, "ide", f), path.join(ide, f));
  }
  fs.rmSync(aside, { recursive: true, force: true });
  sh(path.join(HARNESS, "instance.sh"), ["restart-bridge", instance]);
  return true;
}

/** "Populated": the harness's failure seed and first-run seed, once each. */
function ensurePopulated(instance) {
  const done = [];
  let t = truth(instance);
  if (t.bridge !== "running") {
    sh(path.join(HARNESS, "instance.sh"), ["restart-bridge", instance]);
    t = truth(instance);
  }
  const has = (recipe, status) => t.runSeqs.some((r) => r.recipe === recipe && r.status === status);
  if (!has("report-check", "error")) {
    sh(path.join(HARNESS, "seed.sh"), [instance, "failure"]);
    done.push("failure");
    t = truth(instance);
  }
  if (!has("daily-status", "done")) {
    sh(path.join(HARNESS, "seed.sh"), [instance, "first-run"]);
    done.push("first-run");
  }
  return done;
}

/** "Approval pending": exactly one request waiting (the harness's seed). */
async function ensureApproval(instance) {
  let list = bridge(instance, "GET", "/approvals");
  if (Array.isArray(list) && list.length >= 1) return list[0];
  sh(path.join(HARNESS, "seed.sh"), [instance, "approval"]);
  for (let i = 0; i < 30; i++) {
    list = bridge(instance, "GET", "/approvals");
    if (Array.isArray(list) && list.length >= 1) return list[0];
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`the approval seed left nothing waiting on ${instance}`);
}

/** The automation, run and request a person on the journeys would open. */
function pickIds(instance) {
  const t = truth(instance);
  if (t.bridge !== "running") return {};
  const failed = t.runSeqs.filter((r) => r.status === "error" && r.recipe === "report-check");
  const any = t.runSeqs;
  return {
    recipe: t.recipes.includes("daily-status") ? "daily-status" : t.recipes[0],
    runSeq: failed.length ? failed[0].seq : any.length ? any[0].seq : undefined,
    callId: t.approvals.length ? t.approvals[0].callId : undefined,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = {
  ...lib,
  HARNESS,
  chromium,
  SCREENS,
  BRIDGE_ROUTE,
  evidenceDir,
  sh,
  bridge,
  bridgeRunning,
  truth,
  openCtx,
  simulateBridge,
  readScreen,
  capture,
  pressMenu,
  byAddress,
  goTo,
  contactSheet,
  walk,
  sheets,
  digest,
  setAside,
  putBack,
  ensurePopulated,
  ensureApproval,
  pickIds,
  sleep,
};
