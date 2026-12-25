#!/usr/bin/env node
// Journey 2, step 4 in full: "Hit Run on any recipe" — every recipe a fresh
// install has, one after another.
//
//   node j2-simple-05-any-recipe.cjs <instance> <dashboard-url> [--size desktop|phone] [--no-reset]
//
// From a fresh install it presses Run on each card of the Automations page in
// the order the page shows them, and records for each: the dialog's words, the
// screen's verdict (run strip and toasts), and — read afterwards from the
// instance — the run's status, any error, the files it wrote and whether a note
// reached the inbox. Evidence: $AUDIT_ROOT/evidence/j2-simple/<instance>/05-*.png
// and 05-any-recipe-<size>.json.
const path = require("node:path");
const J = require("./j2-simple-lib.cjs");
const { lib } = J;

const argv = process.argv.slice(2);
const [instance, base] = argv;
if (!instance || !base) {
  console.error("usage: node j2-simple-05-any-recipe.cjs <instance> <dashboard-url> [--size desktop|phone] [--no-reset]");
  process.exit(2);
}
const size = argv.includes("--size") ? argv[argv.indexOf("--size") + 1] : "desktop";
const outDir = J.evidenceDir(instance);

(async () => {
  const out = { instance, base, size, at: new Date().toISOString(), recipes: [] };
  if (!argv.includes("--no-reset")) out.reset = J.reset(instance);
  const { page, record, close } = await lib.openProfile(size, { scale: size === "phone" ? 2 : 1 });
  out.record = record;
  try {
    await lib.signIn(page, base, instance);
    await lib.settle(page, 1500);
    await page.getByRole("link", { name: /Open recipes/ }).click();
    await page.getByRole("heading", { name: /Recipes/ }).waitFor();
    await page.waitForTimeout(1200);
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll(".recipes-gallery-card")].map((c) => ({
        display: c.querySelector(".rgc-name")?.childNodes[0]?.textContent ?? "",
        slug: c.getAttribute("data-recipe-row"),
        trigger: c.querySelector(".chip")?.innerText ?? "",
      })),
    );
    for (const c of cards) {
      const filesBefore = J.producedFiles(instance);
      const seqBefore = Math.max(0, ...J.runs(instance).map((r) => r.seq));
      const btn = J.card(page, c.display).getByRole("button", { name: /^Run/ });
      await btn.scrollIntoViewIfNeeded();
      await btn.click();
      await page.waitForTimeout(500);
      const confirm = page.getByRole("button", { name: "Run recipe" });
      const dialog = (await confirm.count())
        ? (await page.getByRole("dialog").first().innerText()).replace(/\s+/g, " ").trim()
        : null;
      if (dialog) await confirm.click();
      const t0 = Date.now();
      const changes = await J.watch(page, { slug: c.slug, seconds: 12, t0, dir: outDir, label: `05-${c.slug}`, size });
      const s = J.signals(changes);
      await lib.snap(page, record, outDir, `05-${c.slug}-after`, `12 s after Run on ${c.display}`);
      const rows = J.runs(instance).filter((r) => r.seq > seqBefore);
      const parent = rows.find((r) => r.recipeName === c.slug);
      const filesAfter = J.producedFiles(instance);
      const written = Object.entries(filesAfter)
        .filter(([p, text]) => filesBefore[p] !== text)
        .map(([p, text]) => ({
          path: p,
          added: (filesBefore[p] ? text.slice(filesBefore[p].length) : J.noteBody(text)).trim().slice(0, 400),
        }));
      out.recipes.push({
        ...c,
        dialog,
        screenVerdict: s.finished?.text ?? null,
        verdictAfterMs: s.finished?.ms ?? null,
        errorToast: s.errorToast?.text ?? null,
        runStatus: parent?.status ?? null,
        runError: parent?.errorMessage ?? null,
        rowsRecordedForOnePress: rows.map((r) => r.recipeName),
        written,
        noteReachedInbox: written.some((w) => w.path.includes("/inbox/")),
      });
      // let the previous run's strip and toasts clear before the next press
      await page.waitForTimeout(1500);
    }
    await J.menu(page, size, "Inbox");
    await page.getByRole("heading", { name: /Inbox/ }).waitFor();
    await lib.settle(page, 1500);
    await lib.snap(page, record, outDir, "05-inbox-after-all", "Inbox after Run on every recipe");
    out.inboxItems = await page.evaluate(() =>
      [...document.querySelectorAll("button.inbox-item")].map((b) => b.innerText.replace(/\s+/g, " ").trim().slice(0, 140)),
    );
    await J.menu(page, size, "Overview");
    await lib.settle(page, 2000);
    await lib.snap(page, record, outDir, "05-overview-after-all", "Overview after Run on every recipe");
    out.statusline = await page.evaluate(() => document.querySelector(".td-statusline")?.innerText.replace(/\s+/g, " ").trim() ?? null);
    out.runsPressed = cards.length;
    out.runRowsRecorded = J.runs(instance).length;
  } catch (e) {
    out.error = String(e).slice(0, 800);
    await lib.snap(page, record, outDir, "05-zz-error", "script error").catch(() => {});
  } finally {
    await close();
  }
  lib.writeResult(path.join(outDir, `05-any-recipe-${size}.json`), out);
  const { record: _r, ...rest } = out;
  console.log(JSON.stringify(rest, null, 1));
})();
