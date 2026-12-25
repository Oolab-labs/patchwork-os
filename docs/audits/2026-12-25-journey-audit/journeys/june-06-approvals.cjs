#!/usr/bin/env node
// June items on the Approvals queue and on a request's own page:
// J-35 (heading buries the count), J-36 (fetch error with no retry), J-37
// (risk shown twice), J-38 (batch bar below the fold), J-39 and J-43 ("Unknown"
// and an empty page while loading), J-40 (button names carry the glyph), J-41
// (parameters block has no height limit), J-42 (parameters injected as HTML),
// J-44 (row dividers).
//
//   node june-06-approvals.cjs <instance> <dashboard-url>
//
// Starting state, made here with the harness's agent: five more requests are
// held (two commits, one naming 60 files and one whose message is an HTML tag;
// three deletes of files that do not exist), next to whatever was
// already waiting. Nothing is approved. At the end the five are rejected
// through the bridge API (a reset, not part of the walk) and their agents are
// stopped; requests that were waiting before are left as they were.
// The error and loading states are INDUCED in the browser by failing or
// holding back one request.
const J = require("./june-lib.cjs");
const { lib } = J;

// A long payload. A multi-line STRING stays one (very wide) line once shown as
// JSON, so the length is given as a list: one line per entry on screen.
const LONG_FILES = Array.from({ length: 60 }, (_, i) => `notes/section-${String(i + 1).padStart(2, "0")}.md`);
const LONG = { message: "Rework the release notes", files: LONG_FILES };
const TAG = "<img src=x onerror=alert(1)> <b>bold</b>";

const isQueueFetch = (u) => /\/api\/bridge\/approvals\/?$/.test(new URL(u).pathname);

(async () => {
  const { instance, base } = J.args("june-06-approvals.cjs");
  const c = J.collector(instance, "june-06-approvals");
  const waitingBefore = J.pending(instance).map((a) => a.callId);

  // The bridge takes five sessions at a time and keeps a closed one for two minutes.
  for (let i = 0; i < 80 && J.sessions(instance).length > 0; i++) await new Promise((r) => setTimeout(r, 2000));
  const seeds = [];
  const plan = [
    ["gitCommit", LONG],
    ["gitCommit", { message: TAG }],
    ["deleteFile", { filePath: "notes/draft-a.md", useTrash: false }],
    ["deleteFile", { filePath: "notes/draft-b.md", useTrash: false }],
    ["deleteFile", { filePath: "notes/draft-c.md", useTrash: false }],
  ];
  for (const [tool, a] of plan) {
    seeds.push(await J.seedHeld(instance, tool, a, 1500, c.dir));
    await new Promise((r) => setTimeout(r, 900));
  }
  const held = seeds.filter((s) => s.request);
  const longReq = seeds[0].request;
  const tagReq = seeds[1].request;
  c.data.seeded = seeds.map((s) => (s.request ? { tool: s.request.toolName, tier: s.request.tier, session: s.request.sessionId.slice(0, 8) } : null));
  const total = J.pending(instance).length;
  console.log(`held by the bridge: ${total} (${waitingBefore.length} before, ${held.length} seeded)`);

  try {
    if (!longReq || !tagReq) throw new Error("the two commit requests were not held; cannot go on");

    // ======================= Desktop, operator
    const p = await J.open(c, instance, base, "desktop", "advanced");
    const { page, record } = p;
    await J.menu(p, "Approvals");
    await page.waitForSelector("article.apc", { timeout: 15000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(400);
    await lib.snap(page, record, c.dir, "01-queue", "Approvals from the side menu, six requests waiting");
    await page.screenshot({ path: `${c.dir}/01-queue-fullpage-desktop.png`, fullPage: true });

    // ---- J-35
    const head = await page.evaluate(() => ({
      h1: document.querySelector("h1").innerText,
      sub: [...document.querySelectorAll(".editorial-sub")].map((e) => e.innerText.replace(/\s+/g, " ")),
      cards: document.querySelectorAll("article.apc").length,
    }));
    c.item(
      "J-35",
      /\d+ waiting/.test(head.h1) ? "fixed" : "still present",
      `Heading reads "${head.h1}"; under it "${head.sub[0]}".`,
      head,
    );

    // ---- J-37
    const risk = await page.evaluate(() =>
      [...document.querySelectorAll("article.apc")].map((a) => {
        const h = a.querySelector(".apc-header");
        const wrap = h.querySelector("div[aria-label$=' risk']");
        const segs = wrap ? [...wrap.querySelectorAll("span[aria-hidden='true'] > span")] : [];
        return {
          title: (h.querySelector(".apc-body") || h).innerText.replace(/\s+/g, " ").slice(0, 50),
          blastBadge: [...h.querySelectorAll(".apc-blast-badge")].map((e) => e.innerText.trim()),
          meterSegments: segs.length,
          meterSegmentSize: segs[0] ? `${Math.round(segs[0].getBoundingClientRect().width)}x${Math.round(segs[0].getBoundingClientRect().height)}` : null,
          chip: wrap ? [...wrap.querySelectorAll(".chip")].map((e) => e.innerText.trim()) : [],
          wrapLabel: wrap ? wrap.getAttribute("aria-label") : null,
        };
      }),
    );
    const hb = await page.locator("article.apc .apc-header").first().boundingBox();
    await page.screenshot({ path: `${c.dir}/02-card-header-closeup-desktop.png`, clip: { x: hb.x, y: hb.y - 4, width: hb.width, height: hb.height + 8 } });
    const r0 = risk[0];
    c.item(
      "J-37",
      r0.meterSegments > 0 && r0.chip.length > 0 ? "still present" : "fixed",
      `Each card header shows the same level twice: a ${r0.meterSegments}-segment bar (${r0.meterSegmentSize} px each) and the word "${r0.chip[0]}" beside it (wrapper labelled "${r0.wrapLabel}"), plus a third marker, "${r0.blastBadge[0]}". Same on all ${risk.length} cards.`,
      { risk },
    );

    // ---- J-38 (desktop): tick the first card without scrolling
    const batchState = (pg) =>
      pg.evaluate(() => {
        const bar = document.querySelector(".approval-batch-bar");
        if (!bar) return { present: false, scrollY: Math.round(scrollY) };
        const r = bar.getBoundingClientRect();
        const nav = document.querySelector("nav.mobile-bottom-nav");
        const navTop = nav && getComputedStyle(nav).display !== "none" ? nav.getBoundingClientRect().top : innerHeight;
        return {
          present: true,
          role: bar.getAttribute("role"),
          position: getComputedStyle(bar).position,
          bottomRule: getComputedStyle(bar).bottom,
          text: bar.innerText.replace(/\s+/g, " "),
          box: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
          viewport: { w: innerWidth, h: innerHeight },
          fullyInView: r.top >= 0 && r.bottom <= navTop + 1 && r.left >= 0 && r.right <= innerWidth + 1,
          scrollY: Math.round(scrollY),
          pageHeight: document.documentElement.scrollHeight,
        };
      });
    const firstBox = page.locator("article.apc input[type='checkbox']").first();
    await firstBox.click();
    await page.waitForTimeout(500);
    const batchDesktop = await batchState(page);
    await lib.snap(page, record, c.dir, "03-batch-bar-first-ticked", "ticked the first card's checkbox without scrolling");
    await firstBox.click();
    await page.waitForTimeout(300);

    // ---- J-42 (queue half) and J-41 (queue observation)
    const dialogsBefore = c.data.dialogs.length;
    const tagCard = page.locator("article.apc", { hasText: "<img src=x" }).first();
    await tagCard.scrollIntoViewIfNeeded();
    await tagCard.getByRole("button", { name: /Full params/ }).click();
    await page.waitForTimeout(500);
    const tagQueue = await tagCard.evaluate((a) => ({
      title: (a.querySelector(".apc-body") || a).innerText.replace(/\s+/g, " ").slice(0, 80),
      preText: [...a.querySelectorAll("pre.approval-params-json")].map((e) => e.innerText),
      imgElements: a.querySelectorAll("img").length,
      boldElements: a.querySelectorAll("pre b").length,
    }));
    await lib.snap(page, record, c.dir, "04-queue-tag-card-full-params", "opened Full params on the commit whose message is an HTML tag");
    const longCard = page.locator("article.apc", { hasText: "Rework the release notes" }).first();
    await longCard.scrollIntoViewIfNeeded();
    await longCard.getByRole("button", { name: /Full params/ }).click();
    await page.waitForTimeout(500);
    const longQueue = await longCard.evaluate((a) => {
      const pre = a.querySelector("pre.approval-params-json");
      const approve = [...a.querySelectorAll("button")].find((b) => /Approve/.test(b.innerText));
      return {
        preHeight: pre ? Math.round(pre.getBoundingClientRect().height) : null,
        preMaxHeight: pre ? getComputedStyle(pre).maxHeight : null,
        preOverflowY: pre ? getComputedStyle(pre).overflowY : null,
        cardHeight: Math.round(a.getBoundingClientRect().height),
        approveBelowCardTopPx: approve ? Math.round(approve.getBoundingClientRect().top - a.getBoundingClientRect().top) : null,
        viewportH: innerHeight,
      };
    });
    await lib.snap(page, record, c.dir, "05-queue-long-card-full-params", "opened Full params on the commit that names 60 files");

    // ---- J-36: INDUCED, the queue's own request fails
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.route(isQueueFetch, (route) => (route.request().method() === "GET" ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "induced by the audit" }) }) : route.continue()));
    let errState = null;
    const tFail = Date.now();
    for (let i = 0; i < 60; i++) {
      errState = await page.evaluate(() => ({
        alertErr: [...document.querySelectorAll(".alert-err")].map((e) => ({ text: e.innerText, role: e.getAttribute("role"), tag: e.tagName.toLowerCase() })),
        sharedErrorState: document.querySelectorAll(".empty[role='alert']").length,
        retry: [...document.querySelectorAll("main button")].filter((b) => /^(Retry|Try again)$/i.test(b.innerText.trim())).length,
        cardsStillListed: document.querySelectorAll("article.apc").length,
        h1: document.querySelector("h1").innerText,
      }));
      if (errState.alertErr.length || errState.sharedErrorState) break;
      await page.waitForTimeout(500);
    }
    errState.appearedAfterMs = Date.now() - tFail;
    await page.evaluate(() => window.scrollTo(0, 0));
    await lib.snap(page, record, c.dir, "06-induced-queue-fetch-fails", "INDUCED: the queue's request answers 503");
    await page.unroute(isQueueFetch);
    const tOk = Date.now();
    let recoveredMs = null;
    for (let i = 0; i < 80; i++) {
      const gone = await page.evaluate(() => document.querySelectorAll(".alert-err").length === 0);
      if (gone) {
        recoveredMs = Date.now() - tOk;
        break;
      }
      await page.waitForTimeout(500);
    }
    c.item(
      "J-36",
      errState.alertErr.length && errState.retry === 0 && errState.sharedErrorState === 0 ? "still present" : errState.sharedErrorState || errState.retry ? "fixed" : "not observable",
      errState.alertErr.length
        ? `INDUCED (queue request answers 503): after ${Math.round(errState.appearedAfterMs / 100) / 10} s a plain ${errState.alertErr[0].tag} reads "${errState.alertErr[0].text}" (role="${errState.alertErr[0].role}"); no "Retry" button (${errState.retry}), not the shared error block (${errState.sharedErrorState}); the ${errState.cardsStillListed} cards stay listed under "${errState.h1}". Once the request works again the line leaves by itself after ${recoveredMs === null ? "more than 40" : Math.round(recoveredMs / 100) / 10} s.`
        : "No error line appeared within 30 s of the request failing.",
      { errState, recoveredMs },
    );

    // ---- The request's own page, by the route the screen offers while pending
    const toOwnPage = async (req, label) => {
      let clicks = 0;
      await J.menu(p, "Sessions");
      clicks++;
      const cardLink = page.locator(`main a[href$="/sessions/${req.sessionId.slice(0, 8)}"]`).first();
      const sessCard = page.locator("main").getByText(req.sessionId.slice(0, 8), { exact: true }).first();
      await page.waitForTimeout(600);
      if (await sessCard.count()) {
        await sessCard.click();
        clicks++;
        await page.waitForTimeout(500);
      }
      const open = page.getByRole("link", { name: /Open detail/ }).first();
      if (await open.count()) {
        await open.click();
      } else {
        await cardLink.click();
      }
      clicks++;
      await page.waitForSelector(`main a[href*="/approvals/${req.callId}"]`, { timeout: 15000 });
      await lib.snap(page, record, c.dir, `07-session-page-${label}`, "Sessions, the session's card, Open detail");
      return clicks;
    };

    // J-39 / J-43: first with nothing induced (how long is "Unknown" on screen?)
    const natural = [];
    let routeClicks = null;
    for (let i = 0; i < 3; i++) {
      routeClicks = await toOwnPage(longReq, "long");
      await page.evaluate(() => {
        const w = window;
        w.__june = { t0: performance.now(), unknown: [], done: false };
        const tick = () => {
          const t = Math.round(performance.now() - w.__june.t0);
          const h = document.querySelector(".page-head h1");
          if (h && h.innerText.trim() === "Unknown") w.__june.unknown.push(t);
          if (t < 3000) requestAnimationFrame(tick);
          else w.__june.done = true;
        };
        requestAnimationFrame(tick);
      });
      await page.locator(`main a[href*="/approvals/${longReq.callId}"]`).first().click();
      await page.waitForFunction(() => window.__june && window.__june.done, null, { timeout: 8000 });
      const u = await page.evaluate(() => window.__june.unknown);
      natural.push(u.length ? u[u.length - 1] - u[0] : 0);
    }
    routeClicks += 1; // the row itself

    // then INDUCED: the request's own fetch held back 4 s
    await toOwnPage(longReq, "long");
    const isOwnFetch = (u) => new URL(u).pathname.endsWith(`/api/bridge/approvals/${longReq.callId}`);
    await page.route(isOwnFetch, async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue().catch(() => {});
    });
    await page.locator(`main a[href*="/approvals/${longReq.callId}"]`).first().click();
    await page.waitForTimeout(1500);
    const loading = await page.evaluate(() => {
      const main = document.querySelector("main");
      return {
        h1: (document.querySelector(".page-head h1") || {}).innerText,
        pills: [...document.querySelectorAll(".page-head .pill, .page-head .chip")].map((e) => e.innerText.trim()),
        busy: main.querySelectorAll("[aria-busy='true']").length,
        skeletons: main.querySelectorAll("[class*='skeleton'], [class*='Skeleton']").length,
        spinners: main.querySelectorAll("[class*='spinner'], [role='progressbar']").length,
        cards: [...main.querySelectorAll(".card h2, .card h3")].map((e) => e.innerText.trim()),
        buttons: [...main.querySelectorAll("button")].map((b) => b.innerText.trim()).filter(Boolean),
        text: main.innerText.replace(/\s+/g, " ").slice(0, 400),
      };
    });
    await lib.snap(page, record, c.dir, "08-induced-own-page-late-1500ms", "INDUCED: the request's own fetch held back 4 s; 1.5 s after clicking its row");
    await page.waitForSelector("pre.detail-json-block", { timeout: 15000 });
    await page.unroute(isOwnFetch);
    await lib.settle(page, 800);
    c.item(
      "J-39",
      loading.h1 === "Unknown" ? "still present" : "fixed",
      `INDUCED (the request's fetch held back 4 s): the heading reads "${loading.h1}", no level pill (${loading.pills.length ? loading.pills.join(", ") : "none"}), until the answer lands. With nothing induced, three arrivals on this machine showed "Unknown" for ${natural.join(", ")} ms. Reaching this page while the request is pending took ${routeClicks} clicks (Sessions, the session's card, Open detail, the row).`,
      { loading, naturalUnknownMs: natural, routeClicks },
    );
    c.item(
      "J-43",
      loading.busy === 0 && loading.skeletons === 0 && loading.spinners === 0 ? "still present" : "fixed",
      `Same wait: nothing on the page says it is loading (aria-busy ${loading.busy}, placeholders ${loading.skeletons}, spinners ${loading.spinners}). What is on it: "${loading.text.slice(0, 220)}"; cards: ${loading.cards.length ? loading.cards.join(", ") : "none"}; buttons: ${loading.buttons.length ? loading.buttons.join(", ") : "none"}.`,
      { loading },
    );

    // ---- settled page of the long request: J-40, J-41, J-44
    await page.screenshot({ path: `${c.dir}/09-own-page-long-fullpage-desktop.png`, fullPage: true });
    await lib.snap(page, record, c.dir, "09-own-page-long", "the request's own page, a commit that names 60 files");
    const own = await page.evaluate(() => {
      const main = document.querySelector("main");
      const pre = document.querySelector("pre.detail-json-block");
      const cards = [...main.querySelectorAll(".card")].map((k) => ({ head: (k.querySelector("h2, h3") || {}).innerText || "", top: Math.round(k.getBoundingClientRect().top + scrollY), h: Math.round(k.getBoundingClientRect().height) }));
      const btns = [...main.querySelectorAll("button.detail-approve-cta, button.detail-deny-cta")].map((b) => ({ cls: b.className.split(" ").find((x) => x.startsWith("detail-")), ariaLabel: b.getAttribute("aria-label"), text: b.innerText.replace(/\s+/g, " ").trim(), ariaHiddenGlyph: b.querySelectorAll("[aria-hidden='true']").length, top: Math.round(b.getBoundingClientRect().top + scrollY) }));
      const probe = document.createElement("div");
      probe.style.borderBottom = "1px solid var(--line-1)";
      document.body.appendChild(probe);
      const line1 = getComputedStyle(probe).borderBottomColor;
      probe.remove();
      const rows = [...main.querySelectorAll(".card div")]
        .filter((d) => d.children.length === 2 && d.style.justifyContent === "space-between" && d.style.borderBottom)
        .map((d) => ({ label: d.children[0].innerText.trim(), value: d.children[1].innerText.trim().slice(0, 60), borderBottom: `${getComputedStyle(d).borderBottomWidth} ${getComputedStyle(d).borderBottomStyle} ${getComputedStyle(d).borderBottomColor}` }));
      return {
        pre: pre && { height: Math.round(pre.getBoundingClientRect().height), maxHeight: getComputedStyle(pre).maxHeight, overflowY: getComputedStyle(pre).overflowY, top: Math.round(pre.getBoundingClientRect().top + scrollY), lines: pre.innerText.split("\n").length },
        pageHeight: document.documentElement.scrollHeight,
        viewportH: innerHeight,
        cards,
        buttons: btns,
        jsonPill: [...main.querySelectorAll(".card")].filter((k) => /Parameters/.test((k.querySelector("h2") || {}).innerText || "")).flatMap((k) => [...k.querySelectorAll(".card-head .pill")].map((e) => e.innerText.trim())),
        line1,
        tokens: { borderSubtle: getComputedStyle(document.documentElement).getPropertyValue("--border-subtle").trim(), line1: getComputedStyle(document.documentElement).getPropertyValue("--line-1").trim() },
        rows,
      };
    });
    const names = [];
    for (const sel of ["button.detail-approve-cta", "button.detail-deny-cta"]) {
      const snap = await page.locator(sel).first().ariaSnapshot().catch(() => null);
      names.push(snap ? snap.trim() : null);
    }
    const below = own.cards.filter((k) => own.pre && k.top > own.pre.top + own.pre.height);
    const decideCard = own.cards.find((k) => /Decide/.test(k.head));
    c.item(
      "J-40",
      own.buttons.length === 2 && own.buttons.every((b) => !b.ariaLabel) && own.buttons.some((b) => /[✓✗]/.test(b.text)) ? "still present" : "fixed",
      `On the request's own page the two buttons have no aria-label and are announced with their glyphs: ${names.map((n) => `${n}`).join(" and ")}. (The queue card's are labelled "Approve gitCommit" / "Reject gitCommit".)`,
      { buttons: own.buttons, ariaSnapshots: names },
    );
    c.item(
      "J-41",
      own.pre && own.pre.maxHeight === "none" ? "still present" : "fixed",
      own.pre
        ? `For a commit that names 60 files the parameters block is ${own.pre.height}px tall (max-height ${own.pre.maxHeight}; ${own.pre.lines} lines) on a ${own.viewportH}px screen; the page is ${own.pageHeight}px. Below it: ${below.length ? below.map((k) => `"${k.head}"`).join(", ") : "nothing"}; the "Decide" card with the two buttons is above it, ${decideCard ? decideCard.top : "?"}px from the top. On the queue card the same parameters, once opened, are ${longQueue.preHeight}px (max-height ${longQueue.preMaxHeight}), and Approve sits ${longQueue.approveBelowCardTopPx}px below the top of its card.`
        : "No parameters block on the page.",
      { own: own.pre, cards: own.cards, queueCard: longQueue },
    );
    const dividers = own.rows.filter((r) => parseFloat(r.borderBottom) >= 1);
    c.item(
      "J-44",
      own.rows.length === 0 ? "not observable" : dividers.length === own.rows.length && dividers.every((r) => r.borderBottom.endsWith(own.line1)) ? "fixed" : "still present",
      own.rows.length
        ? `All ${own.rows.length} label/value rows (${own.rows.slice(0, 3).map((r) => `"${r.label}"`).join(", ")} …) have a bottom rule of ${own.rows[0].borderBottom}; --line-1 resolves to ${own.line1}; the page defines --border-subtle as "${own.tokens.borderSubtle}".`
        : "No label/value rows on the page.",
      { rows: own.rows, line1: own.line1, tokens: own.tokens },
    );

    // ---- J-42: the request whose message is an HTML tag, on its own page
    await toOwnPage(tagReq, "tag");
    await page.locator(`main a[href*="/approvals/${tagReq.callId}"]`).first().click();
    await page.waitForSelector("pre.detail-json-block", { timeout: 15000 });
    await lib.settle(page, 800);
    const tagOwn = await page.evaluate(() => {
      const pre = document.querySelector("pre.detail-json-block");
      const params = [...document.querySelectorAll("main .card")].find((k) => /Parameters/.test((k.querySelector("h2") || {}).innerText || ""));
      return { text: pre.innerText, imgElements: document.querySelectorAll("main img").length, boldInPre: pre.querySelectorAll("b").length, jsonPill: params ? [...params.querySelectorAll(".card-head .pill")].map((e) => e.innerText.trim()) : [] };
    });
    await lib.snap(page, record, c.dir, "10-own-page-tag", "the request's own page, message is an HTML tag");
    const alerts = c.data.dialogs.slice(dialogsBefore).filter((d) => d.type === "alert");
    const literal = tagOwn.text.includes("<img src=x onerror=alert(1)>") && tagQueue.preText.join("").includes("<img src=x onerror=alert(1)>");
    c.item(
      "J-42",
      literal && tagOwn.imgElements === 0 && tagQueue.imgElements === 0 && alerts.length === 0 ? "fixed" : "still present",
      `A commit message of "${TAG}" is shown as those characters on the request's own page and under "Full params" on its queue card; no image element was created (${tagOwn.imgElements + tagQueue.imgElements}), no bold (${tagOwn.boldInPre + tagQueue.boldElements}), no alert box (${alerts.length}). The "Parameters" card head still carries the pill "${tagOwn.jsonPill.join(", ")}".`,
      { tagOwn, tagQueue, alerts },
    );
    await p.close();

    // ======================= Phone: J-38 again
    const ph = await J.open(c, instance, base, "phone", "simple");
    await ph.page.locator("nav.mobile-bottom-nav a", { hasText: "Approvals" }).click();
    await ph.page.waitForSelector("article.apc", { timeout: 15000 });
    await lib.settle(ph.page, 1000);
    const arrivedScroll = await ph.page.evaluate(() => Math.round(scrollY));
    const firstVisible = ph.page.locator("article.apc input[type='checkbox']").first();
    const inView = await firstVisible.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
    });
    if (!inView) await firstVisible.scrollIntoViewIfNeeded();
    await firstVisible.tap();
    await ph.page.waitForTimeout(600);
    const batchPhone = await batchState(ph.page);
    batchPhone.arrivedScrollY = arrivedScroll;
    batchPhone.firstCheckboxWasInView = inView;
    await lib.snap(ph.page, ph.record, c.dir, "11-batch-bar-first-ticked", "phone: Approvals tab, ticked the first card's checkbox");
    await firstVisible.tap();
    await ph.close();

    c.item(
      "J-38",
      !batchDesktop.present ? "not observable" : batchDesktop.position === "sticky" && batchDesktop.fullyInView && batchPhone.present && batchPhone.fullyInView ? "fixed" : "still present",
      batchDesktop.present
        ? `With ${head.cards} cards (page ${batchDesktop.pageHeight}px on a ${batchDesktop.viewport.h}px screen), ticking the first card without scrolling brings up "${batchDesktop.text}" pinned inside the window: ${batchDesktop.box.top}–${batchDesktop.box.bottom}px (position ${batchDesktop.position}). Phone: ${batchPhone.present ? `"${batchPhone.text}" at ${batchPhone.box.top}–${batchPhone.box.bottom}px of ${batchPhone.viewport.h}, ${batchPhone.fullyInView ? "in view above the bottom bar" : "not fully in view"}` : "no bar appeared"}.`
        : "No batch bar appeared after ticking a card.",
      { desktop: batchDesktop, phone: batchPhone },
    );
  } finally {
    await J.release(instance, seeds, "audit reset: june re-check");
    const left = J.pending(instance).map((a) => a.callId);
    c.data.leftWaiting = { count: left.length, sameAsBefore: left.length === waitingBefore.length && left.every((id) => waitingBefore.includes(id)) };
    console.log(`left waiting: ${left.length} (as before: ${c.data.leftWaiting.sameAsBefore})`);
    c.save();
  }
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
