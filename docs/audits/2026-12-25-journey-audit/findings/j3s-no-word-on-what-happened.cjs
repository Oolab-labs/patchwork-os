#!/usr/bin/env node
// Finding check: after a person approves, the page they are on says that THEY
// approved, and never says what then happened to the action.
//
//   node j3s-no-word-on-what-happened.cjs <instance> <dashboard-url>
//
// Walks the two places a Simple-menu newcomer decides: the Approvals queue and
// Butler. For 12 seconds after each approval it collects every visible word in
// the page body and in notifications, and looks for any statement of the
// outcome (the file's name, or a word such as deleted / done / ran / failed).
// Exit 1 while either place shows none although the file was really deleted.
// Exit 0 when both say what happened.
const h = require("../journeys/j3-simple-lib.cjs");

const OUTCOME = /old-draft\.md|\b(deleted|removed|ran|executed|succeeded|completed|finished|failed|done|carried out)\b/i;

async function visibleWords(page) {
  return page.evaluate(() => {
    const out = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const n = w.currentNode;
      const s = n.textContent.trim();
      if (!s) continue;
      const el = n.parentElement;
      if (!el || el.closest("header, aside.app-sidebar, nav, script, style")) continue;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      // a 1px clipped box is not something a person can read
      let hidden = cs.display === "none" || cs.visibility === "hidden" || r.width <= 2 || r.height <= 2;
      for (let p = el; p && !hidden; p = p.parentElement) {
        const ps = getComputedStyle(p);
        const pr = p.getBoundingClientRect();
        if (ps.display === "none" || ps.visibility === "hidden" || (ps.overflow === "hidden" && (pr.width <= 2 || pr.height <= 2))) hidden = true;
      }
      if (!hidden) out.push(s);
    }
    return out.join(" | ");
  });
}

async function collect(page, seconds) {
  const seen = new Set();
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    try {
      for (const part of (await visibleWords(page)).split(" | ")) seen.add(part);
    } catch {
      // navigating
    }
    await page.waitForTimeout(250);
  }
  return [...seen];
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3s-no-word-on-what-happened.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const results = [];
  let code = 2;
  try {
    for (const place of ["queue", "butler"]) {
      await h.seedOne(instance);
      const { context, page: first, close } = await h.openProfile("desktop");
      await h.signIn(first, base, instance);
      await h.settle(first, 2000);
      let page = first;
      let before = [];
      if (place === "queue") {
        page.on("dialog", (d) => d.accept());
        await page.locator("aside.app-sidebar").getByRole("link", { name: /Approvals/ }).first().click();
        await h.settle(page, 2500);
        await page.locator("article.apc button.approval-params-toggle").first().click();
        await page.waitForTimeout(400);
        before = (await visibleWords(page)).split(" | ");
        await page.locator("article.apc button.apc-approve-btn").first().click();
      } else {
        page = await context.newPage();
        page.on("dialog", (d) => d.accept());
        await page.goto(base, { waitUntil: "domcontentloaded" });
        await h.settle(page, 2500);
        before = (await visibleWords(page)).split(" | ");
        await page.locator('section[aria-labelledby="butler-ask"]').getByRole("button", { name: "Yes, go ahead" }).click();
      }
      const after = await collect(page, 12);
      const fresh = after.filter((s) => !before.includes(s));
      const said = fresh.filter((s) => OUTCOME.test(s));
      const t = h.truth(instance);
      results.push({ place, fileDeleted: !t.fileExists, newWords: fresh.slice(0, 12), outcomeWords: said });
      await close();
    }
    for (const r of results) {
      console.log(
        `${r.place}: file really deleted: ${r.fileDeleted}; new words on the page in the 12 s after approving: ${JSON.stringify(r.newWords)}; words about the outcome: ${r.outcomeWords.length ? JSON.stringify(r.outcomeWords) : "none"}`,
      );
    }
    code = results.some((r) => r.fileDeleted && r.outcomeWords.length === 0) ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  }
  process.exit(code);
})();
