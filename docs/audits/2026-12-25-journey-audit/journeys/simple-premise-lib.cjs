// Shared helpers for the simple-premise journeys. Not a journey itself.
//
// Everything here reads the menu and the mode off the running page, so the
// journeys keep working if the menu's contents change: nothing about which
// pages are "in Simple" is written down in these scripts.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const HARNESS = path.resolve(__dirname, "../harness");
const lib = require(path.join(HARNESS, "lib.cjs"));

const KEY = "simple-premise";

function evidenceDir(sub) {
  const dir = path.join(lib.auditRoot(), "evidence", KEY, sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function args() {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error(`usage: node ${path.basename(process.argv[1])} <instance> <dashboard-url>`);
    process.exit(2);
  }
  return { instance, base: base.replace(/\/$/, "") };
}

/** Path under the dashboard, without the base path: "/", "/recipes", ... */
function appPath(href, base) {
  const b = new URL(base);
  const u = new URL(href, `${base}/`);
  if (u.origin !== b.origin) return null;
  let p = u.pathname;
  const basePath = b.pathname.replace(/\/$/, "");
  if (p === basePath || p === `${basePath}/`) return "/";
  if (basePath && p.startsWith(`${basePath}/`)) p = p.slice(basePath.length);
  else if (basePath) return `(outside ${basePath}) ${p}`;
  if (p.length > 1) p = p.replace(/\/$/, "");
  return p;
}

/**
 * The menu as the page has it now: section headings, labels and destinations,
 * in order, plus which item is highlighted. At phone size the same element is
 * the slide-in drawer.
 */
async function readMenu(page, base) {
  const raw = await page.evaluate(() => {
    const out = [];
    const nav = document.querySelector("aside.app-sidebar nav.app-nav");
    if (!nav) return out;
    for (const group of nav.children) {
      const section = group.querySelector(".app-nav-section-label")?.textContent.trim() ?? "";
      for (const a of group.querySelectorAll("a.app-nav-link")) {
        const spans = [...a.querySelectorAll(":scope > span")].filter(
          (s) => !s.classList.contains("app-nav-link-icon") && !s.classList.contains("nav-badge"),
        );
        const badge = a.querySelector(".nav-badge");
        out.push({
          section,
          label: spans.map((s) => s.textContent.trim()).join(" "),
          href: a.getAttribute("href"),
          highlighted: a.classList.contains("is-active"),
          badge: badge ? badge.textContent.trim() : null,
          badgeLabel: badge ? badge.getAttribute("aria-label") : null,
        });
      }
    }
    return out;
  });
  return raw.map((r) => ({ ...r, path: appPath(r.href, base) }));
}

/** What the shell says the mode is, and whether a person can see the control. */
async function modeState(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const b = document.querySelector("button.nav-mode-toggle");
    const cookie = document.cookie
      .split("; ")
      .find((c) => c.startsWith("patchwork.navMode="));
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
    return {
      path: location.pathname + location.search + location.hash,
      toggleText: b ? b.textContent.trim() : null,
      toggleVisible: visible(b),
      toggleTitle: b ? b.getAttribute("title") : null,
      menuLinks: document.querySelectorAll("aside.app-sidebar a.app-nav-link").length,
      menuLabels: [...document.querySelectorAll("aside.app-sidebar a.app-nav-link > span:not(.app-nav-link-icon):not(.nav-badge)")].map((s) => s.textContent.trim()),
      highlighted: [...document.querySelectorAll("aside.app-sidebar a.app-nav-link.is-active > span:not(.app-nav-link-icon):not(.nav-badge)")].map((s) => s.textContent.trim()),
      cookieMode: cookie ? cookie.split("=")[1] : null,
      storedMode: localStorage.getItem("patchwork.navMode"),
      storageKeys: keys.sort(),
    };
  });
}

/** Wait until the shell has decided its mode (the menu stops changing). */
async function waitForMenu(page) {
  await page.waitForSelector("aside.app-sidebar a.app-nav-link", { state: "attached", timeout: 15000 });
  let last = -1;
  for (let i = 0; i < 20; i++) {
    const n = await page.locator("aside.app-sidebar a.app-nav-link").count();
    if (n === last) return n;
    last = n;
    await page.waitForTimeout(250);
  }
  return last;
}

/**
 * Go to a menu page the way a person does: click its item in the side menu
 * (desktop) or open the drawer with the top-left button and tap it (phone).
 */
async function clickMenu(page, size, label) {
  const link = page
    .locator("aside.app-sidebar a.app-nav-link")
    .filter({ has: page.getByText(label, { exact: true }) })
    .first();
  if (size === "phone") {
    const opener = page.getByRole("button", { name: "Open navigation" });
    if (await opener.count()) {
      await opener.first().click();
      await page.waitForTimeout(350);
    }
  }
  await link.click();
  await page.waitForTimeout(250);
  // Tapping the page you are already on leaves the drawer open.
  if (size === "phone") await closeDrawer(page);
}

/**
 * Close the phone-size menu drawer the way a person can: tap the dimmed strip
 * beside it. The top-left button that opened it is underneath the drawer.
 */
async function closeDrawer(page) {
  const open = page.locator("button.mobile-menu-btn[aria-expanded='true']");
  if (!(await open.count())) return false;
  const vp = page.viewportSize();
  await page.touchscreen.tap(vp.width - 16, Math.round(vp.height / 2)).catch(() => page.mouse.click(vp.width - 16, Math.round(vp.height / 2)));
  await page.waitForTimeout(350);
  return true;
}

/** First visible heading and the tab title, as a person would read them. */
async function headings(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const text = (el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    const main = document.querySelector("main#main-content") ?? document.body;
    const of = (sel) => [...main.querySelectorAll(sel)].filter(visible).map(text).filter(Boolean);
    const crumbs = [...document.querySelectorAll("nav[aria-label*='readcrumb' i], [class*='breadcrumb' i]")]
      .filter(visible)
      .map((el) => ({ where: el.closest("header.app-header") ? "top bar" : "page", text: text(el) }));
    return {
      tabTitle: document.title,
      h1: of("h1"),
      h2: of("h2").slice(0, 8),
      firstHeading: of("h1, h2, h3, [role='heading']")[0] ?? null,
      breadcrumbs: crumbs,
    };
  });
}

/** Counts from the bridge, for checking afterwards that a script changed nothing. */
function instanceState(instance) {
  const get = (route) => {
    try {
      return JSON.parse(
        execFileSync("bash", [path.join(HARNESS, "bridge.sh"), instance, "GET", route], {
          encoding: "utf8",
          env: { ...process.env, AUDIT_ROOT: lib.auditRoot() },
        }),
      );
    } catch (e) {
      return { error: String(e).slice(0, 120) };
    }
  };
  const runs = get("/runs");
  const approvals = get("/approvals");
  const recipes = get("/recipes");
  const inbox = get("/inbox");
  const list = (x, k) => (Array.isArray(x) ? x : (x && x[k]) || []);
  return {
    runs: list(runs, "runs").length,
    runsFailed: list(runs, "runs").filter((r) => r.status === "error").length,
    approvalsWaiting: list(approvals, "approvals").length,
    recipes: list(recipes, "recipes").length,
    recipesEnabled: list(recipes, "recipes").filter((r) => r.enabled !== false).length,
    inboxItems: list(inbox, "items").length,
  };
}

module.exports = {
  ...lib,
  HARNESS,
  KEY,
  args,
  appPath,
  evidenceDir,
  readMenu,
  modeState,
  waitForMenu,
  clickMenu,
  closeDrawer,
  headings,
  instanceState,
};

if (require.main === module) {
  console.error("simple-premise-lib.cjs is a helper for the simple-premise-*.cjs journeys; run one of those.");
  process.exit(2);
}
