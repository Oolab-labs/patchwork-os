#!/usr/bin/env node
// Journey: simple-premise-after-run
//
// Question: the crawl does not press buttons that act on the install. What
// does the product's main action, running an automation, offer as its next
// step in Simple mode, and does that step stay inside the Simple menu?
//
//   node simple-premise-after-run.cjs <instance> <dashboard-url>
//
// THIS JOURNEY CHANGES THE INSTALL: it runs the recipe named in RECIPE once
// (a recipe that needs no account), which adds a run and an inbox item.
// Fresh desktop profile in Simple: click "Automations", press Run on that
// recipe's card, record every link that appears in the next 40 seconds, then
// click the first one that leads to the run. Writes after-run.json and
// screenshots under $AUDIT_ROOT/evidence/simple-premise/after-run/.
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

const RECIPE = process.env.RECIPE ?? "daily-status";

async function linksNow(page) {
  return page.evaluate(() => {
    const seen = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 1;
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const where = (el) => (el.closest("aside.app-sidebar") ? "menu" : el.closest("header.app-header") ? "top bar" : el.closest("main#main-content") ? "page" : "overlay (toast or strip)");
    const links = [...document.querySelectorAll("a[href]")].filter(seen).filter((a) => where(a) !== "menu").map((a) => ({ where: where(a), text: clean(a.innerText) || a.getAttribute("aria-label") || a.getAttribute("title") || "(no text)", href: a.getAttribute("href"), resolved: a.href }));
    const buttons = [...document.querySelectorAll("button")].filter(seen).filter((b) => where(b) === "overlay (toast or strip)").map((b) => clean(b.innerText) || b.getAttribute("aria-label"));
    const toasts = [...document.querySelectorAll("[role='status'], [role='alert'], .toast, [class*='toast']")].filter(seen).map((t) => clean(t.innerText)).filter(Boolean);
    return { links, overlayButtons: buttons, toasts };
  });
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("after-run");
  const out = { journey: "simple-premise-after-run", instance, base, at: new Date().toISOString(), recipe: RECIPE, stateBefore: sp.instanceState(instance) };
  const prof = await sp.openProfile("desktop", { trace: path.join(dir, "trace-desktop.zip") });
  const { page, record } = prof;
  const dialogs = [];
  page.on("dialog", async (d) => {
    dialogs.push(`${d.type()}: ${d.message()}`);
    await d.accept();
  });
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  const menu = await sp.readMenu(page, base);
  out.mode = (await sp.modeState(page)).toggleText;
  const origin = new URL(base).origin;
  const inOrOut = (resolved) => {
    const u = new URL(resolved);
    if (u.origin !== origin) return "out (another site)";
    const p = sp.appPath(resolved, base);
    if (menu.some((m) => m.path === p)) return `in (menu page "${menu.find((m) => m.path === p).label}")`;
    const parent = menu.find((m) => m.path !== "/" && p.startsWith(`${m.path}/`));
    return parent ? `in (below "${parent.label}")` : "out (page not in the Simple menu)";
  };

  const automations = menu.find((m) => m.path === "/recipes");
  await sp.clickMenu(page, "desktop", automations.label);
  await sp.settle(page, 1500);
  const before = await linksNow(page);
  const known = new Set(before.links.map((l) => `${l.text}|${l.href}`));
  await sp.snap(page, record, dir, "01-before-run", `clicked "${automations.label}"`);

  // The card for RECIPE, and its Run button.
  const card = page.locator("main#main-content article, main#main-content .card, main#main-content li, main#main-content div").filter({ has: page.getByText(RECIPE, { exact: true }) }).filter({ has: page.getByRole("button", { name: /Run/ }) }).last();
  const runButton = card.getByRole("button", { name: /Run/ }).first();
  out.runButtonText = (await runButton.innerText()).replace(/\s+/g, " ").trim();
  await runButton.click();
  await page.waitForTimeout(600);
  // The page asks once more, in a panel of its own.
  const confirm = page.getByRole("button", { name: "Run recipe" });
  if (await confirm.count()) {
    out.askedAgain = await page.evaluate(() => {
      const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "Run recipe");
      const panel = b ? b.closest("[role='dialog'], .modal, div[class*='modal']") ?? b.parentElement.parentElement : null;
      return panel ? panel.innerText.replace(/\s+/g, " ").trim().slice(0, 400) : null;
    });
    await sp.snap(page, record, dir, "01b-asked-again", `pressed "${out.runButtonText}"`);
    await confirm.first().click();
  }
  out.appeared = [];
  const started = Date.now();
  let shots = 0;
  while (Date.now() - started < 40000) {
    await page.waitForTimeout(500);
    const now = await linksNow(page);
    for (const l of now.links) {
      const k = `${l.text}|${l.href}`;
      if (known.has(k)) continue;
      known.add(k);
      out.appeared.push({ afterMs: Date.now() - started, where: l.where, text: l.text.slice(0, 80), destination: sp.appPath(l.resolved, base) ?? l.resolved, verdict: inOrOut(l.resolved) });
      if (shots < 4) {
        shots++;
        await page.screenshot({ path: path.join(dir, `02-after-run-${shots}-desktop.png`) });
      }
    }
    for (const t of now.toasts) {
      out.toasts = out.toasts ?? [];
      if (!out.toasts.includes(t.slice(0, 200))) out.toasts.push(t.slice(0, 200));
    }
  }
  await sp.snap(page, record, dir, "03-forty-seconds-later", "waited 40 seconds after pressing Run");
  out.dialogs = dialogs;
  out.pageSaysAfter = await page.evaluate((name) => {
    const cards = [...document.querySelectorAll("main#main-content *")].filter((el) => el.children.length && el.innerText && el.innerText.includes(name) && el.innerText.length < 600);
    return cards.length ? cards[cards.length - 1].innerText.replace(/\s+/g, " ").trim().slice(0, 400) : null;
  }, RECIPE);

  // Follow the first link that leads to the run.
  const toRun = out.appeared.find((l) => /^\/runs/.test(l.destination));
  if (toRun) {
    const link = page.locator(`a[href$="${toRun.destination}"]`).filter({ visible: true }).first();
    if (await link.count()) {
      await link.click();
      await sp.settle(page, 1500);
      const mode = await sp.modeState(page);
      const heads = await sp.headings(page);
      out.followed = { clicked: toRun.text, arrivedAt: mode.path, tabTitle: heads.tabTitle, heading: heads.h1[0] ?? heads.firstHeading, highlightedMenuItems: mode.highlighted, menu: `${mode.menuLinks} items, control reads "${mode.toggleText}"` };
      await sp.snap(page, record, dir, "04-followed-run-link", `clicked "${toRun.text}"`);
    } else {
      out.followed = { note: "the link had gone by the time it was clicked" };
    }
  }
  await prof.close();
  out.stateAfter = sp.instanceState(instance);
  sp.writeResult(path.join(dir, "after-run.json"), out);
  console.log(`mode "${out.mode}"; pressed "${out.runButtonText}" on ${RECIPE}; dialogs: ${dialogs.join(" | ") || "none"}`);
  for (const l of out.appeared) console.log(`  +${Math.round(l.afterMs / 100) / 10}s ${l.where}: "${l.text}" → ${l.destination} — ${l.verdict}`);
  console.log(`toasts: ${(out.toasts ?? []).join(" | ") || "none seen"}`);
  if (out.followed) console.log(`followed: ${JSON.stringify(out.followed)}`);
  console.log(`install before ${JSON.stringify(out.stateBefore)} → after ${JSON.stringify(out.stateAfter)}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
