#!/usr/bin/env node
// V03, corrected check (second reviewer).
//
// The claim: "After approving, no page says what happened to the action, and
// it reads the same whether the action ran or failed."
//
// The first reviewer's j3s-no-word-on-what-happened.cjs asserts something
// narrower and, in one respect, something else:
//   - it walks two of the three places a Simple-menu newcomer decides (the
//     queue and Butler) and leaves out the Overview, where a first visit lands;
//   - it throws away everything inside the top bar before looking, so the one
//     strip that does change after the tool call ("deleteFile (7ms)", or
//     "deleteFile · error (...)" in red) can never be seen by it;
//   - it only ever approves a request that runs, so "reads the same whether
//     the action ran or failed" is not tested at all.
//
// This check looks at every surface a person has in front of them, keeps two
// columns apart, and tests both halves of the claim:
//   WORDS  = the page body and the notices, where the person decided: does it
//            name the file or say in a word that the action ran / failed?
//   SIGNS  = operator shorthand elsewhere on the same screen (the top-bar
//            strip, the Overview's "Live activity" rows). Reported, not judged.
//
//   . <audit>/env.sh && node corrected-check.cjs <instance> <dashboard-url>
//   (about five minutes: the failed case waits out the bridge's reconnect grace)
//
// Exit 1 while any place where the person decided gives no WORDS about an
// action that really ran, or the queue's WORDS after an approval that ran
// nothing are the same as after one that ran. Exit 0 when every place says
// what happened and the two cases read differently. Exit 2 if it could not run.
const path = require("node:path");

const HARNESS = process.env.HARNESS || __dirname + "/../harness";
if (!HARNESS || !process.env.AUDIT_ROOT) {
  console.error("source the audit env.sh first (HARNESS and AUDIT_ROOT)");
  process.exit(2);
}
const h = require(path.join(HARNESS, "..", "journeys", "j3-simple-lib.cjs"));

const OUTCOME = /old-draft\.md|\b(deleted|removed|ran|executed|succeeded|completed|finished|failed|error|done|carried out|did not run|nothing ran)\b/i;
// numbers that tick on their own are not "new words"
const TICKING = /^\d{1,2}:\d{2}(:\d{2})?$|\b\d+\s*(s|m|h)\s+ago\b|oldest \d+|^\d+m \d+s remaining$|^● bridge|^\d+$/;

/** Text a person can read in the body and the notices (not the top bar, not the menu). */
async function words(page) {
  return page.evaluate(() => {
    const out = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const n = w.currentNode;
      const s = n.textContent.trim();
      if (!s) continue;
      const el = n.parentElement;
      if (!el || el.closest("header, aside.app-sidebar, nav, script, style, .td-tail, .activity-ticker")) continue;
      let hidden = false;
      for (let p = el; p && !hidden; p = p.parentElement) {
        const ps = getComputedStyle(p);
        const pr = p.getBoundingClientRect();
        if (ps.display === "none" || ps.visibility === "hidden" || pr.width <= 2 || pr.height <= 2) hidden = true;
      }
      if (!hidden) out.push(s);
    }
    return out;
  });
}

/** Operator shorthand on the same screen: the top-bar strip and the Overview's live rows. */
async function signs(page) {
  return page.evaluate(() => {
    const t = (el) => el.innerText.replace(/\s+/g, " ").trim();
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && getComputedStyle(el).display !== "none";
    };
    const strip = document.querySelector(".activity-ticker");
    const stripItems = strip && vis(strip) ? [...strip.querySelectorAll("li")].map(t) : [];
    const tail = [...document.querySelectorAll(".td-tail .td-tail-row, .td-tail > *")].map(t).filter((s) => /deleteFile/.test(s));
    return { strip: stripItems.filter((s) => /deleteFile/.test(s)), liveRows: tail.slice(-2) };
  });
}

async function collect(page, seconds, before) {
  const seen = new Set();
  let sign = { strip: [], liveRows: [] };
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    try {
      for (const s of await words(page)) if (!before.has(s) && !TICKING.test(s)) seen.add(s);
      const now = await signs(page);
      if (now.strip.length) sign.strip = now.strip;
      if (now.liveRows.length) sign.liveRows = now.liveRows;
    } catch {
      // navigating
    }
    await page.waitForTimeout(250);
  }
  return { fresh: [...seen], sign };
}

async function decideAt(place, instance, base) {
  const { context, page: first, close } = await h.openProfile("desktop");
  try {
    await h.signIn(first, base, instance);
    await h.settle(first, 2000);
    let page = first;
    page.on("dialog", (d) => d.accept());
    let before;
    if (place === "overview") {
      await h.settle(page, 1500);
      before = new Set(await words(page));
      await page.locator(".td-today-row").first().getByRole("button", { name: "Approve" }).click();
    } else if (place === "queue") {
      await page.locator("aside.app-sidebar").getByRole("link", { name: /Approvals/ }).first().click();
      await h.settle(page, 2500);
      await page.locator("article.apc button.approval-params-toggle").first().click();
      await page.waitForTimeout(400);
      before = new Set(await words(page));
      await page.locator("article.apc button.apc-approve-btn").first().click();
    } else {
      page = await context.newPage();
      page.on("dialog", (d) => d.accept());
      await page.goto(base, { waitUntil: "domcontentloaded" });
      await h.settle(page, 2500);
      if (!page.url().includes("/butler")) throw new Error("a second visit did not land on Butler");
      before = new Set(await words(page));
      await page.locator('section[aria-labelledby="butler-ask"]').getByRole("button", { name: "Yes, go ahead" }).click();
    }
    const got = await collect(page, 12, before);
    return { place, ...got, said: got.fresh.filter((s) => OUTCOME.test(s)), fileDeleted: !h.truth(instance).fileExists };
  } finally {
    await close();
  }
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node corrected-check.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  let code = 2;
  try {
    const ran = [];
    for (const place of ["overview", "queue", "butler"]) {
      await h.seedOne(instance);
      ran.push(await decideAt(place, instance, base));
    }
    // the same approval when nothing runs: the agent has gone and the bridge's grace has passed
    await h.seedOne(instance, { waitSeconds: 12 });
    for (let i = 0; i < 45 && h.agentOutcome(instance).state !== "agent gave up"; i++) await h.sleep(1000);
    const graceMs = Number(h.bridge(instance, "GET", "/status").gracePeriodMs) || 120000;
    await h.sleep(graceMs + 15000);
    const notRan = await decideAt("queue", instance, base);

    for (const r of ran) {
      console.log(
        `${r.place}, action ran (file deleted: ${r.fileDeleted}): WORDS about the outcome: ${r.said.length ? JSON.stringify(r.said) : "none"} (new text: ${JSON.stringify(r.fresh.slice(0, 6))}); SIGNS: strip ${JSON.stringify(r.sign.strip)}${r.place === "overview" ? `, live rows ${JSON.stringify(r.sign.liveRows)}` : ""}`,
      );
    }
    const queueRan = ran.find((r) => r.place === "queue");
    const same = JSON.stringify([...queueRan.fresh].sort()) === JSON.stringify([...notRan.fresh].sort());
    console.log(
      `queue, action did NOT run (file deleted: ${notRan.fileDeleted}): WORDS about the outcome: ${notRan.said.length ? JSON.stringify(notRan.said) : "none"}; new text the same as when it ran: ${same}; SIGNS: strip ${JSON.stringify(notRan.sign.strip)}`,
    );
    const silent = ran.filter((r) => r.fileDeleted && r.said.length === 0).map((r) => r.place);
    const sameWhenFailed = !notRan.fileDeleted && same;
    code = silent.length > 0 || sameWhenFailed ? 1 : 0;
    console.log(code ? `PRESENT: no words about the outcome at: ${silent.join(", ") || "-"}; reads the same when nothing ran: ${sameWhenFailed}` : "ABSENT: every place says what happened, and a failed approval reads differently");
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 240)}`);
  }
  process.exit(code);
})();
