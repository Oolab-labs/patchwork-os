#!/usr/bin/env node
// Journey 2, step 6: the "Required connectors" block on the Automations page.
//
//   node j2-simple-04-connectors.cjs <instance> <dashboard-url> [--size desktop|phone]
//
// On an install with no connector connected, it records what the block says,
// which recipe cards carry the word it appears to refer to, and where its
// "Connect" button leads. Afterwards it reads, from the instance, whether any
// installed recipe has a step that uses a calendar tool and how many
// connectors the bridge reports as connected.
//
// Read-only. Evidence: $AUDIT_ROOT/evidence/j2-simple/<instance>/04-*.png and
// 04-connectors-<size>.json.
const fs = require("node:fs");
const path = require("node:path");
const J = require("./j2-simple-lib.cjs");
const { lib } = J;

const argv = process.argv.slice(2);
const [instance, base] = argv;
if (!instance || !base) {
  console.error("usage: node j2-simple-04-connectors.cjs <instance> <dashboard-url> [--size desktop|phone]");
  process.exit(2);
}
const sizeArg = argv.includes("--size") ? argv[argv.indexOf("--size") + 1] : null;
const sizes = sizeArg ? [sizeArg] : ["desktop", "phone"];
const outDir = J.evidenceDir(instance);

function truth() {
  const dir = path.join(J.patchworkDir(instance), "recipes");
  const recipes = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const perRecipe = recipes.map((f) => {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const tools = text
      .split("\n")
      .map((l) => /^\s*-?\s*tool:\s*(\S+)/.exec(l)?.[1])
      .filter(Boolean);
    const description = /^description:\s*(.+)$/m.exec(text)?.[1] ?? "";
    return {
      file: f,
      tools,
      usesCalendarTool: tools.some((t) => /calendar/i.test(t)),
      descriptionSaysCalendar: /calendar/i.test(description),
      description,
    };
  });
  const c = J.api(instance, "/connections").connectors ?? [];
  return {
    perRecipe,
    anyRecipeUsesACalendarTool: perRecipe.some((r) => r.usesCalendarTool),
    recipesWhoseDescriptionSaysCalendar: perRecipe.filter((r) => r.descriptionSaysCalendar).map((r) => r.file),
    connectorsListed: c.length,
    connectorsConnected: c.filter((x) => x.status === "connected").length,
    googleCalendarStatus: c.find((x) => /calendar/i.test(`${x.id ?? ""}${x.name ?? ""}`))?.status ?? null,
  };
}

async function walk(size) {
  const out = { instance, base, size, at: new Date().toISOString() };
  const { page, record, close } = await lib.openProfile(size, { scale: size === "phone" ? 2 : 1 });
  out.record = record;
  try {
    await lib.signIn(page, base, instance);
    await lib.settle(page, 1500);
    const openRecipes = page.getByRole("link", { name: /Open recipes/ });
    if (await openRecipes.count()) await openRecipes.click();
    else await J.menu(page, size, "Automations");
    await page.getByRole("heading", { name: /Recipes/ }).waitFor();
    await lib.settle(page, 1500);
    const block = page.locator(".recipes-connectors-section");
    out.blockPresent = (await block.count()) > 0;
    if (out.blockPresent) {
      out.screensBelowTheTop = await block.evaluate((el) => +(el.getBoundingClientRect().top / window.innerHeight).toFixed(2));
      await block.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await lib.snap(page, record, outDir, "04-01-required-connectors", "the Required connectors block on the Automations page");
      out.blockText = (await block.innerText()).replace(/\s+/g, " ").trim();
      out.blockNamesARecipe = await page.evaluate(() => {
        const names = [...document.querySelectorAll(".rgc-name")].map((a) => a.childNodes[0]?.textContent ?? "");
        const text = document.querySelector(".recipes-connectors-section")?.innerText ?? "";
        return names.some((n) => n && text.includes(n));
      });
      out.cardsMentioningCalendar = await page.evaluate(() =>
        [...document.querySelectorAll(".recipes-gallery-card")]
          .filter((c) => /calendar/i.test(c.innerText))
          .map((c) => c.innerText.replace(/\s+/g, " ").trim().slice(0, 160)),
      );
      await block.getByRole("link", { name: "Connect" }).click();
      await lib.settle(page, 2000);
      await lib.snap(page, record, outDir, "04-02-connect-landing", 'where "Connect" in that block leads');
      out.connect = await page.evaluate(() => {
        const main = document.querySelector("main");
        const cal = [...main.querySelectorAll("*")].find(
          (e) => e.children.length === 0 && /^Google Calendar$/i.test(e.innerText?.trim() ?? ""),
        );
        const r = cal?.getBoundingClientRect();
        return {
          landedOn: location.pathname + location.hash,
          h1: main.querySelector("h1")?.innerText.replace(/\s+/g, " ").trim(),
          emptyState: /No connections yet/.test(main.innerText),
          filters: [...main.querySelectorAll("button")].map((b) => b.innerText.trim()).filter((t) => /\[\d+\]/.test(t)),
          googleCalendarCardOnPage: Boolean(cal),
          googleCalendarCardInFirstScreen: r ? r.top < window.innerHeight && r.bottom > 0 : false,
          googleCalendarScreensDown: r ? +(r.top / window.innerHeight).toFixed(1) : null,
        };
      });
    }
    out.truth = truth();
  } catch (e) {
    out.error = String(e).slice(0, 800);
    await lib.snap(page, record, outDir, "04-zz-error", "script error").catch(() => {});
  } finally {
    await close();
  }
  lib.writeResult(path.join(outDir, `04-connectors-${size}.json`), out);
  return out;
}

(async () => {
  for (const size of sizes) {
    const o = await walk(size);
    const { record, ...rest } = o;
    console.log(JSON.stringify(rest, null, 1));
  }
})();
