// Scaffolding for the simple-premise finding checks (sp-*.cjs). Not a check.
//
// A check runs as `node <check>.cjs <instance> <dashboard-url>`, prints one or
// two lines saying what it saw, and exits 1 while the problem is present and 0
// when it is absent. Exit 2 means the check could not run, so it says nothing
// either way.
//
// Every check starts from a fresh browser profile that is left to choose its
// own mode, signs in through the form, and acts only on visible controls.
const path = require("node:path");
const lib = require(path.resolve(__dirname, "../harness/lib.cjs"));

function args(name) {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error(`usage: node ${name} <instance> <dashboard-url>`);
    process.exit(2);
  }
  return { instance, base: base.replace(/\/$/, "") };
}

/** Sign in with a fresh profile at `size` and wait for the menu to settle. */
async function fresh(size, instance, base) {
  const prof = await lib.openProfile(size);
  await lib.signIn(prof.page, base, instance);
  await menuSettled(prof.page);
  await lib.settle(prof.page, 1200);
  return prof;
}

async function menuSettled(page) {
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

/** The menu as the page has it: label, destination under the dashboard, highlighted. */
async function menu(page, base) {
  const basePath = new URL(base).pathname.replace(/\/$/, "");
  return page.evaluate((bp) => {
    const strip = (href) => {
      let p = new URL(href, location.href).pathname;
      if (p === bp || p === `${bp}/`) return "/";
      if (bp && p.startsWith(`${bp}/`)) p = p.slice(bp.length);
      return p.length > 1 ? p.replace(/\/$/, "") : p;
    };
    return [...document.querySelectorAll("aside.app-sidebar a.app-nav-link")].map((a) => ({
      label: [...a.querySelectorAll(":scope > span")]
        .filter((s) => !s.classList.contains("app-nav-link-icon") && !s.classList.contains("nav-badge"))
        .map((s) => s.textContent.trim())
        .join(" "),
      path: strip(a.getAttribute("href")),
      highlighted: a.classList.contains("is-active"),
    }));
  }, basePath);
}

/** What the mode control reads, whether it can be seen, and how long the menu is. */
async function mode(page) {
  return page.evaluate(() => {
    const b = document.querySelector("button.nav-mode-toggle");
    const seen = !!b && b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && b.getBoundingClientRect().width > 1;
    return {
      control: b ? b.textContent.trim() : null,
      controlVisible: seen,
      items: document.querySelectorAll("aside.app-sidebar a.app-nav-link").length,
      path: location.pathname,
    };
  });
}

/** Click a menu item by its label: side menu at desktop, the drawer at phone size. */
async function go(page, size, label) {
  if (size === "phone") {
    const opener = page.getByRole("button", { name: "Open navigation" });
    if (await opener.count()) {
      await opener.first().click();
      await page.waitForTimeout(350);
    }
  }
  await page
    .locator("aside.app-sidebar a.app-nav-link")
    .filter({ has: page.getByText(label, { exact: true }) })
    .first()
    .click();
  await lib.settle(page, 1200);
}

/**
 * Run one check. `body` gets { instance, base } and returns
 * { present: boolean, saw: string[] } or throws.
 */
async function run(name, body) {
  const a = args(name);
  let code = 2;
  try {
    const r = await body(a);
    for (const line of r.saw) console.log(line);
    if (r.couldNotRun) {
      console.log(`CHECK COULD NOT RUN: ${r.couldNotRun}`);
      code = 2;
    } else {
      console.log(r.present ? "PRESENT" : "ABSENT");
      code = r.present ? 1 : 0;
    }
  } catch (e) {
    console.log(`CHECK COULD NOT RUN: ${String(e).split("\n")[0].slice(0, 300)}`);
  }
  process.exit(code);
}

module.exports = { lib, args, fresh, menuSettled, menu, mode, go, run };

if (require.main === module) {
  console.error("sp-check.cjs is scaffolding for the sp-*.cjs checks; run one of those.");
  process.exit(2);
}
