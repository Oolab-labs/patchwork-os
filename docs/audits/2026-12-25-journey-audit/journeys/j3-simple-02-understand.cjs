#!/usr/bin/env node
// Journey 3, Simple menu, criterion (c), and edge (ii).
//
// One request is waiting (an agent asks to delete notes/old-draft.md, not to
// the trash). For each place the dashboard shows it, at each size, write down
// what a person can read from the request as shown: which action, on what
// target, whether it can be undone, who is asking, what happens if they do
// nothing and by when. At phone size also: does the page scroll sideways, is
// anything needed for (c) cut off, and where do the two buttons sit.
//
// Nothing is decided in this script.
//
//   node j3-simple-02-understand.cjs <instance> <dashboard-url>
//
// Places: "queue" (menu item Approvals), "overview" (first-visit landing),
// "butler" (second-visit landing), "own-page" (/approvals/<id>, opened by
// address because no visible control leads to it while the request is pending;
// the script records that search too).
const path = require("node:path");
const h = require("./j3-simple-lib.cjs");

const PHRASES = {
  toolName: "deleteFile",
  target: "old-draft.md",
  project: "demo-app",
  useTrash: "useTrash",
  irreversibleWord: "irreversible",
  cannotBeUndone: "be undone",
  remaining: "remaining",
  highRisk: "HIGH",
  session: "session",
};

/** Where each phrase is drawn, and whether its box is cut by the right edge of a non-scrolling page. */
async function phraseBoxes(page, scopeSelector) {
  return page.evaluate(
    ({ PHRASES, scopeSelector }) => {
      const vw = window.innerWidth;
      const scope = scopeSelector ? document.querySelector(scopeSelector) : document.body;
      if (!scope) return { scopeMissing: scopeSelector };
      const out = {};
      for (const [key, phrase] of Object.entries(PHRASES)) {
        const hits = [];
        const w = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
        while (w.nextNode()) {
          const n = w.currentNode;
          const i = n.textContent.indexOf(phrase);
          if (i < 0) continue;
          const el = n.parentElement;
          if (!el) continue;
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + phrase.length);
          const rects = Array.from(range.getClientRects());
          if (rects.length === 0) continue;
          const left = Math.min(...rects.map((r) => r.left));
          const right = Math.max(...rects.map((r) => r.right));
          const top = Math.min(...rects.map((r) => r.top));
          hits.push({
            in: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`,
            sentence: el.innerText.replace(/\s+/g, " ").slice(0, 140),
            left: Math.round(left),
            right: Math.round(right),
            top: Math.round(top + window.scrollY),
            lines: rects.length,
            fontPx: Number.parseFloat(cs.fontSize),
            cutOffRight: right > vw + 1,
            whollyOffRight: left >= vw,
          });
        }
        out[key] = hits;
      }
      return out;
    },
    { PHRASES, scopeSelector },
  );
}

/** The plain facts criterion (c) asks for, tested against the text a person can read in `text`. */
function facts(text) {
  const grab = (re) => {
    const m = text.match(re);
    if (!m) return null;
    const i = m.index;
    return text.slice(Math.max(0, i - 50), i + m[0].length + 50).replace(/\s+/g, " ");
  };
  return {
    action_toolName: grab(/deleteFile/),
    action_plainWordDelete: grab(/\b(delete|deletes|deleting|remove|removes|erase)\b/i),
    target_fileName: grab(/old-draft\.md/),
    target_whichProjectOrFolder: grab(/demo-app/),
    undo_statement: grab(/irreversible|can(?:'|’)?t be undone|cannot be undone|can ?not be undone|permanent/i),
    undo_trashFlag: grab(/useTrash[^\n]{0,20}/),
    who_isAsking: grab(/session[^\n]{0,40}|agent[^\n]{0,40}|audit-agent/i),
    deadline: grab(/\d+m \d+s remaining|\d+h \d+m|expires[^\n]{0,30}/i),
    whatIfNothing: grab(/if you do nothing|nobody answers|times? out|will expire|expires|auto-?reject|auto-?deny/i),
    risk: grab(/\bHIGH\b|high[- ]risk|high risk/i),
  };
}

async function place(page, record, dir, size, name, scopeSelector, note) {
  const out = { place: name, url: page.url(), note };
  out.arrival = await page.evaluate(() => ({
    scrollY: Math.round(window.scrollY),
    scrollX: Math.round(window.scrollX),
    documentHeight: document.documentElement.scrollHeight,
    viewport: { w: window.innerWidth, h: window.innerHeight },
  }));
  await h.snap(page, record, dir, `${name}-as-arrived`, note);
  const scope = page.locator(scopeSelector).first();
  if ((await scope.count()) === 0) {
    out.missing = `no element ${scopeSelector}`;
    out.pageText = (await page.evaluate(() => document.querySelector("main")?.innerText ?? document.body.innerText)).slice(0, 1500);
    return out;
  }
  out.text = await scope.innerText();
  out.facts = facts(out.text);
  out.scopeBox = await h.boxOf(scope);
  out.phrases = await phraseBoxes(page, scopeSelector);
  out.sideways = await h.sideways(page);
  out.buttons = await page.evaluate((scopeSelector) => {
    const scope = document.querySelector(scopeSelector);
    const vw = window.innerWidth;
    return Array.from(scope.querySelectorAll("button, a[href]"))
      .map((b) => ({ b, r: b.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
      .map(({ b, r }) => ({
        tag: b.tagName.toLowerCase(),
        text: b.innerText.replace(/\s+/g, " ").trim().slice(0, 60),
        ariaLabel: b.getAttribute("aria-label"),
        title: b.getAttribute("title"),
        href: b.getAttribute("href"),
        disabled: b.disabled ?? null,
        left: Math.round(r.left),
        right: Math.round(r.right),
        topInPage: Math.round(r.top + window.scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
        cutOffRight: r.right > vw + 1,
        visibleWidth: Math.max(0, Math.round(Math.min(r.right, vw) - Math.max(r.left, 0))),
      }));
  }, scopeSelector);
  await scope.screenshot({ path: path.join(dir, `${name}-request-${size}.png`) }).catch(() => {});
  await page.screenshot({ path: path.join(dir, `${name}-fullpage-${size}.png`), fullPage: true });
  return out;
}

/** After scrolling each decision button into view: what is under a thumb at the middle of its visible part? */
async function thumbReach(page, selectors) {
  const out = [];
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    if ((await loc.count()) === 0) {
      out.push({ selector: sel, present: false });
      continue;
    }
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);
    out.push(
      await loc.evaluate((el, sel) => {
        const r = el.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const visL = Math.max(r.left, 0);
        const visR = Math.min(r.right, vw);
        const cx = (visL + visR) / 2;
        const cy = (r.top + r.bottom) / 2;
        const top = document.elementFromPoint(cx, cy);
        const label = el.innerText.replace(/\s+/g, " ").trim();
        // where the label's own text sits
        const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let textLeft = Infinity;
        let textRight = -Infinity;
        while (tw.nextNode()) {
          if (!tw.currentNode.textContent.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(tw.currentNode);
          for (const rr of range.getClientRects()) {
            textLeft = Math.min(textLeft, rr.left);
            textRight = Math.max(textRight, rr.right);
          }
        }
        return {
          selector: sel,
          present: true,
          label,
          box: { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) },
          viewport: { w: vw, h: vh },
          visibleWidth: Math.round(visR - visL),
          fullWidth: Math.round(r.width),
          labelText: { left: Math.round(textLeft), right: Math.round(textRight), cutOffRight: textRight > vw + 1, whollyOffRight: textLeft >= vw },
          tapAtVisibleMiddleHits: top ? (el === top || el.contains(top) ? "the button" : `${top.tagName.toLowerCase()}.${String(top.className).slice(0, 40)}`) : "nothing",
          heightPx: Math.round(r.height),
          distanceFromBottomEdge: Math.round(vh - r.bottom),
        };
      }, sel),
    );
  }
  return out;
}

async function walk(instance, base, size, dir, callId) {
  const { context, page, record, close } = await h.openProfile(size, {
    trace: path.join(dir, `02-understand-${size}.trace.zip`),
    scale: size === "phone" ? 2 : 1,
  });
  h.watchDialogs(page, record, () => ({ accept: false }));
  const out = { size, record, places: [] };
  const nav = () => (size === "desktop" ? page.locator("aside.app-sidebar") : page.locator("nav.mobile-bottom-nav"));
  try {
    await h.signIn(page, base, instance);
    await h.settle(page, 2500);

    // ---- Overview (where the first visit lands)
    const today = await place(page, record, dir, size, "overview-today", ".td-today", "first-visit landing; the 'Clear the decisions' block");
    out.places.push(today);
    const att = await place(page, record, dir, size, "overview-attention", 'section.td-pane[data-pane-index="0"]', "same page; the 'Needs your attention' pane");
    out.places.push(att);
    if (size === "phone") {
      out.overviewThumb = await thumbReach(page, [".td-today-row button.primary", ".td-today-row button.ghost"]);
      await h.snap(page, record, dir, "overview-today-scrolled-to-buttons", "scrolled until the Approve and Deny buttons are on screen");
    }
    // is the request's own page linked from here?
    out.linksToOwnPage = {};
    const ownLinks = async (label) => {
      out.linksToOwnPage[label] = await page.evaluate(
        (callId) =>
          Array.from(document.querySelectorAll("a[href]"))
            .filter((a) => a.getAttribute("href").includes(`/approvals/${callId}`))
            .map((a) => a.innerText.replace(/\s+/g, " ").trim().slice(0, 60)),
        callId,
      );
    };
    await ownLinks("overview");

    // ---- Queue (menu item "Approvals")
    await nav().getByRole("link", { name: /Approvals/ }).first().click();
    await h.settle(page, 2500);
    const queue = await place(page, record, dir, size, "queue", "article.apc", `pressed "Approvals" in the ${size === "desktop" ? "sidebar" : "bottom bar"}; nothing scrolled by hand`);
    queue.pageHeading = await page.evaluate(() => ({
      h1: document.querySelector("h1")?.innerText ?? null,
      sub: document.querySelector(".editorial-sub")?.innerText ?? null,
      h1Top: Math.round(document.querySelector("h1")?.getBoundingClientRect().top ?? -1),
    }));
    out.places.push(queue);
    await ownLinks("queue");
    if (size === "phone") {
      out.queueThumb = await thumbReach(page, ["button.apc-approve-btn", "button.apc-deny-btn"]);
      await h.snap(page, record, dir, "queue-scrolled-to-buttons", "scrolled until Approve and Reject are on screen");
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(300);
      await h.snap(page, record, dir, "queue-top-of-page", "scrolled back to the top of the Approvals page");
      // try to scroll sideways the way a thumb would
      const before = await page.evaluate(() => window.scrollX);
      await page.evaluate(() => window.scrollBy(300, 0));
      await page.mouse.move(200, 500);
      await page.mouse.wheel(300, 0);
      await page.waitForTimeout(400);
      const card = page.locator("article.apc").first();
      out.sidewaysAttempt = {
        windowScrollXBefore: before,
        windowScrollXAfter: await page.evaluate(() => window.scrollX),
        mainScrollLeft: await page.evaluate(() => document.querySelector(".app-main")?.scrollLeft ?? null),
        mainOverflowX: await page.evaluate(() => {
          const m = document.querySelector(".app-main");
          return m ? getComputedStyle(m).overflowX : null;
        }),
        cardLeftAfter: (await h.boxOf(card))?.x ?? null,
      };
    }
    // open "Full params", as a person looking for more would
    const toggle = page.locator("article.apc button.approval-params-toggle").first();
    if (await toggle.count()) {
      await toggle.scrollIntoViewIfNeeded().catch(() => {});
      await toggle.click();
      await page.waitForTimeout(600);
      const opened = { place: "queue-full-params-open", url: page.url() };
      opened.text = await page.locator("article.apc").first().innerText();
      opened.facts = facts(opened.text);
      opened.phrases = await phraseBoxes(page, "article.apc");
      await h.snap(page, record, dir, "queue-full-params-open", 'pressed "Full params" on the card');
      await page.locator("article.apc").first().screenshot({ path: path.join(dir, `queue-full-params-open-request-${size}.png`) }).catch(() => {});
      out.places.push(opened);
    }

    // ---- Activity: is the pending request, or a link to its own page, there?
    if (size === "desktop") {
      await nav().getByRole("link", { name: /^Activity/ }).first().click();
      await h.settle(page, 2500);
      await ownLinks("activity");
      out.activityMentionsRequest = await page.evaluate(() => /deleteFile/.test(document.querySelector("main")?.innerText ?? ""));
      await h.snap(page, record, dir, "activity-while-pending", 'pressed "Activity" in the sidebar while the request is pending');
      await nav().getByRole("link", { name: /^Inbox/ }).first().click();
      await h.settle(page, 2000);
      await ownLinks("inbox");
    }

    // ---- Butler (where a second visit lands): a new tab, the address typed again
    const p2 = await context.newPage();
    h.watchDialogs(p2, record, () => ({ accept: false }));
    await p2.goto(base, { waitUntil: "domcontentloaded" });
    await h.settle(p2, 2500);
    const butler = await place(p2, record, dir, size, "butler", 'section[aria-labelledby="butler-ask"]', "second visit: new tab, same address");
    butler.status = await p2.locator("p.butlerStatus").first().innerText().catch(() => null);
    butler.wholePageText = (await p2.locator("main.butler").first().innerText().catch(() => "")).slice(0, 2000);
    butler.linksOnPage = await p2.evaluate(() => Array.from(document.querySelectorAll("main.butler a[href]")).map((a) => a.innerText.trim()));
    out.places.push(butler);
    if (size === "phone") {
      out.butlerThumb = await thumbReach(p2, ["button.butlerButtonPrimary", 'section[aria-labelledby="butler-ask"] button:not(.butlerButtonPrimary)']);
    }
    await p2
      .evaluate(
        (callId) =>
          Array.from(document.querySelectorAll("a[href]"))
            .filter((a) => a.getAttribute("href").includes(`/approvals/${callId}`))
            .map((a) => a.innerText.trim()),
        callId,
      )
      .then((l) => {
        out.linksToOwnPage.butler = l;
      });
    await p2.close();

    // ---- The request's own page. No visible control leads here while it is pending
    // (see linksToOwnPage), so it is opened by address, which a person would only
    // have from a notification link. Recorded for comparison, not as a journey step.
    const p3 = await context.newPage();
    h.watchDialogs(p3, record, () => ({ accept: false }));
    await p3.goto(`${base}/approvals/${callId}`, { waitUntil: "domcontentloaded" });
    await h.settle(p3, 3000);
    const own = await place(p3, record, dir, size, "own-page", "main#main-content, main.app-main", "opened by address (no on-screen route while pending)");
    out.places.push(own);
    if (size === "phone") {
      out.ownPageThumb = await thumbReach(p3, ["button.detail-approve-cta", "button.detail-deny-cta"]);
    }
    await p3.close();
  } catch (e) {
    out.error = String(e).slice(0, 600);
  }
  await close();
  return out;
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-simple-02-understand.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "02-understand");
  const seeded = await h.seedOne(instance);
  const result = {
    journey: "3 (Simple menu) — criterion (c) understand; edge (ii) phone",
    instance,
    base,
    startedAt: new Date().toISOString(),
    seeded: { toolName: seeded.toolName, tier: seeded.tier, params: seeded.params, actionClass: seeded.actionClass, expiresInMinutes: Math.round((seeded.expiresAt - Date.now()) / 60000), sessionIdPrefix: String(seeded.sessionId).slice(0, 8) },
    walks: [],
  };
  for (const size of ["desktop", "phone"]) {
    result.walks.push(await walk(instance, base, size, dir, seeded.callId));
  }
  result.truthAfter = h.truth(instance);
  h.writeResult(path.join(dir, "02-understand.json"), result);
  for (const w of result.walks) {
    console.log(`\n${instance} ${w.size}${w.error ? ` ERROR ${w.error}` : ""}`);
    for (const p of w.places) {
      const f = p.facts ?? {};
      const yes = Object.entries(f).filter(([, v]) => v).map(([k]) => k);
      const no = Object.entries(f).filter(([, v]) => !v).map(([k]) => k);
      console.log(`  ${p.place}: says [${yes.join(", ")}]; does not say [${no.join(", ")}]${p.missing ? ` (${p.missing})` : ""}`);
      if (p.sideways) console.log(`    page scrolls sideways: ${p.sideways.pageScrollsSideways}; elements past the right edge: ${p.sideways.elementsPastEdge.length}`);
    }
    console.log(`  links to the request's own page: ${JSON.stringify(w.linksToOwnPage)}`);
    for (const k of ["overviewThumb", "queueThumb", "butlerThumb", "ownPageThumb"]) {
      if (w[k]) console.log(`  ${k}: ${JSON.stringify(w[k].map((b) => ({ label: b.label, visibleWidth: b.visibleWidth, fullWidth: b.fullWidth, labelCut: b.labelText?.cutOffRight, labelGone: b.labelText?.whollyOffRight, hits: b.tapAtVisibleMiddleHits })))}`);
    }
    if (w.sidewaysAttempt) console.log(`  sideways attempt on the queue: ${JSON.stringify(w.sidewaysAttempt)}`);
  }
})();
