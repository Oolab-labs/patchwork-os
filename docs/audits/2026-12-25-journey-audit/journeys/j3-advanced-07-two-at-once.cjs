#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900. Edge walk:
// two requests wait at once, from two different agents:
//   - delete notes/old-draft.md           (the usual seed)
//   - git commit with message "Tidy notes"
// Can the operator tell them apart, and decide one without the other?
//
//   node j3-advanced-07-two-at-once.cjs <instance> <dashboard-url>
//
// The commit request is rejected on the queue page (with a reason), then the
// delete request is approved on its own page. Both requests are consumed.
const path = require("node:path");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

const REASON = "Not this week: notes are frozen for the release";

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-07-two-at-once.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const walk = "07-two-at-once";
  const dir = c.evidenceDir(instance, walk);
  const { page, record, close } = await c.openOperator(dir, walk);
  const result = { instance, base, startedAt: new Date().toISOString() };
  c.onDialogs(page, record, (d) => (d.type === "prompt" ? { accept: true, text: REASON } : { accept: true }));
  const nav = (label) => c.click(page, record, page.locator("aside.app-sidebar a.app-nav-link", { hasText: new RegExp(`^\\s*${label}`) }), `sidebar link "${label}"`);
  const badge = () => page.locator('aside.app-sidebar a.app-nav-link[href$="/approvals"] .nav-badge').innerText().catch(() => null);

  if (c.pendingFromBridge(instance).length > 0) {
    console.error("requests are already waiting on this instance; decide them first");
    await close();
    process.exit(2);
  }
  await lib.signIn(page, base, instance);
  await lib.settle(page);
  await nav("Recipes");
  await lib.settle(page);

  // Two agents ask.
  const del = c.seedApproval(instance);
  const commit = c.seedOther(instance, "gitCommit", { message: "Tidy notes" }, 900);
  if (!del.request || !commit.request) {
    console.error("could not get two requests held", Boolean(del.request), Boolean(commit.request));
    await close();
    process.exit(1);
  }
  result.requests = {
    delete: { id: `${del.request.callId.slice(0, 8)}…`, tool: del.request.toolName, tier: del.request.tier, actionClass: del.request.actionClass, session: del.request.sessionId.slice(0, 8), requestedAt: new Date(del.request.requestedAt).toISOString() },
    commit: { id: `${commit.request.callId.slice(0, 8)}…`, tool: commit.request.toolName, tier: commit.request.tier, actionClass: commit.request.actionClass, session: commit.request.sessionId.slice(0, 8), requestedAt: new Date(commit.request.requestedAt).toISOString() },
  };

  // How does the idle page count them?
  const t0 = Date.now();
  const seen = [];
  while (Date.now() - t0 < 70000) {
    const b = await badge();
    if (seen.length === 0 || seen[seen.length - 1].badge !== b) seen.push({ afterSecondRequestMs: Date.now() - commit.request.requestedAt, badge: b });
    if (b === "2") break;
    await page.waitForTimeout(500);
  }
  result.badgeOnIdlePage = seen;
  await lib.snap(page, record, dir, "01-recipes-two-waiting", "idle on Recipes with two requests waiting");

  // The queue.
  await nav("Approvals");
  await page.locator("article.apc").nth(1).waitFor({ state: "visible", timeout: 20000 });
  await lib.settle(page);
  await lib.snap(page, record, dir, "02-queue-two-cards", "queue page, two cards");
  await page.screenshot({ path: path.join(dir, "02-queue-two-cards-fullpage-desktop.png"), fullPage: true });
  result.queue = await page.evaluate(() => {
    const txt = (e) => (e ? e.innerText.trim().replace(/\s+/g, " ") : null);
    return {
      h1: txt(document.querySelector("h1")),
      sortNote: txt([...document.querySelectorAll("main p, main div")].find((e) => /^Sorted by/.test(e.innerText.trim()) && e.children.length === 0)),
      cards: [...document.querySelectorAll("article.apc")].map((a, i) => ({
        position: i + 1,
        title: txt(a.querySelector(".apc-title")),
        sentence: txt(a.querySelector(".apc-considered-sentence")),
        reversibilityBadge: txt(a.querySelector(".apc-blast-badge, [class*='blast']")),
        risk: txt(a.querySelector("[aria-label$=' risk']")),
        session: txt(a.querySelector(".pill.muted")),
        countdown: txt(a.querySelector(".countdown, [class*='countdown']")),
        approveButton: txt(a.querySelector(".apc-approve-btn")),
        approveDisabled: a.querySelector(".apc-approve-btn").disabled,
        lockHint: txt(a.querySelector(".apc-evidence-gate-hint")),
        keyboardFocus: a.getAttribute("data-kbd-focus") === "true",
        text: a.innerText.replace(/\n+/g, " | ").slice(0, 700),
      })),
    };
  });

  // Selecting one: what does the batch bar offer?
  const firstBox = page.locator("article.apc input[type=checkbox]").first();
  await c.click(page, record, firstBox, `checkbox "${await firstBox.getAttribute("aria-label")}"`);
  await page.waitForTimeout(600);
  result.batchBar = await page.evaluate(() => {
    const b = document.querySelector(".approval-batch-bar");
    return b ? { text: b.innerText.replace(/\s+/g, " ").trim(), inViewport: b.getBoundingClientRect().top < window.innerHeight } : null;
  });
  await lib.snap(page, record, dir, "03-one-selected", "first card ticked: the batch bar");
  await c.click(page, record, firstBox, "untick the same checkbox");

  // The Overview with two waiting.
  await nav("Overview");
  await page.locator(".td-today-row").first().waitFor({ state: "visible", timeout: 30000 });
  await lib.settle(page, 1500);
  await lib.snap(page, record, dir, "04-overview-two-waiting", "Overview with two requests waiting");
  result.overview = await page.evaluate(() => {
    const txt = (e) => (e ? e.innerText.trim().replace(/\s+/g, " ") : null);
    return {
      statusline: txt(document.querySelector(".td-statusline")),
      decisionRows: [...document.querySelectorAll(".td-today-row")].map(txt),
      attentionItems: [...document.querySelectorAll(".td-attention-item")].map(txt),
      attentionLinks: [...document.querySelectorAll(".td-pane[data-pane-index='0'] a")].map(txt),
      rowsNameATarget: [...document.querySelectorAll(".td-today-row")].map((r) => /old-draft|Tidy notes/.test(r.innerText)),
    };
  });

  // Decide ONE: reject the commit on the queue page.
  await nav("Approvals");
  await page.locator("article.apc").nth(1).waitFor({ state: "visible", timeout: 20000 });
  await lib.settle(page);
  const commitCard = page.locator("article.apc", { hasText: "gitCommit" }).first();
  const rejectBtn = commitCard.locator("button.apc-deny-btn");
  await c.click(page, record, rejectBtn, `"${(await rejectBtn.innerText()).replace(/\s+/g, " ").trim()}" on the gitCommit card`);
  await page.waitForTimeout(700);
  result.afterReject = { toasts: await page.evaluate(() => [...document.querySelectorAll("[data-toast-viewport] > div")].map((e) => e.innerText.replace(/\s+/g, " ").trim())) };
  await lib.snap(page, record, dir, "05-commit-rejected", "just after rejecting the commit request");
  await page.waitForTimeout(2500);
  result.afterReject.h1 = await page.locator("h1").first().innerText();
  result.afterReject.cardsLeft = await page.evaluate(() => [...document.querySelectorAll("article.apc .apc-title")].map((e) => e.innerText.trim()));
  result.afterReject.bridgePending = c.pendingFromBridge(instance).map((a) => a.toolName);
  result.afterReject.commitAgentGot = JSON.stringify(c.readOutcome(instance, commit.outFile)).slice(0, 300);
  result.afterReject.deleteAgent = JSON.stringify(c.readOutcome(instance)).slice(0, 120);
  result.afterReject.badge = await badge();

  // Decide the OTHER on its own page: Sessions > card > Open detail > row.
  const clicksBefore = record.clicks.length;
  await nav("Sessions");
  await lib.settle(page);
  await lib.snap(page, record, dir, "06-sessions", "Sessions page");
  result.sessionsPageCards = await page.evaluate(() => (document.querySelector("main") || document.body).innerText.replace(/\n+/g, " | ").slice(0, 600));
  await c.click(page, record, page.locator("main").getByText(del.request.sessionId.slice(0, 8)).first(), `session card "${del.request.sessionId.slice(0, 8)}"`);
  await lib.settle(page, 800);
  await c.click(page, record, page.getByRole("link", { name: /Open detail/ }), 'link "Open detail →"');
  await lib.settle(page);
  await c.click(page, record, page.locator(`main a[href*="${del.request.callId}"]`).first(), 'row under "Pending approvals"');
  await page.waitForURL(new RegExp(`/approvals/${del.request.callId}`), { timeout: 15000 });
  await lib.settle(page);
  result.clicksToRequestPage = record.clicks.length - clicksBefore;
  await lib.snap(page, record, dir, "07-request-page", "the delete request's own page");
  result.requestPage = {
    text: (await page.locator("main").innerText()).replace(/\n+/g, " | ").slice(0, 1200),
    saysIrreversible: /irreversib|cannot be undone|can't be undone/i.test(await page.locator("main").innerText()),
    lockOrGateText: (await page.locator("main").innerText()).match(/[^\n]*(locked|unlocks|open the)[^\n]*/gi) || [],
  };
  const dialogsBefore = record.dialogs.length;
  const approveBtn = page.locator("button.detail-approve-cta");
  result.requestPage.approveDisabled = await approveBtn.isDisabled();
  await c.click(page, record, approveBtn, `"${(await approveBtn.innerText()).trim()}" on the request's own page`);
  await page.waitForTimeout(800);
  await lib.snap(page, record, dir, "08-after-approve-on-request-page", "0.8 s after Approve on the request's own page");
  await page.waitForTimeout(3000);
  result.afterApprove = {
    dialogsRaisedByThisClick: record.dialogs.slice(dialogsBefore).map((d) => ({ type: d.type, message: d.message })),
    clicksOnThatPageBeforeTheActionRan: 1,
    landedOn: page.url().replace(/^https?:\/\/[^/]+/, ""),
    h1: await page.locator("h1").first().innerText(),
    toasts: await page.evaluate(() => [...document.querySelectorAll("[data-toast-viewport] > div")].map((e) => e.innerText.replace(/\s+/g, " ").trim())),
    bridgePending: c.pendingFromBridge(instance).length,
    deleteAgentGot: JSON.stringify(c.readOutcome(instance)).slice(0, 300),
    draftExists: c.draftExists(instance),
  };
  await lib.snap(page, record, dir, "09-settled", "a few seconds later");

  result.dialogs = record.dialogs;
  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();

  console.log(`[${instance}] two held: ${JSON.stringify(result.requests)}`);
  console.log(`[${instance}] idle-page badge after the second request: ${JSON.stringify(result.badgeOnIdlePage)}`);
  console.log(`[${instance}] queue: ${result.queue.h1}; cards: ${JSON.stringify(result.queue.cards.map((x) => ({ pos: x.position, title: x.title, badge: x.reversibilityBadge, risk: x.risk, approve: x.approveButton, locked: x.approveDisabled, kbd: x.keyboardFocus })))}`);
  console.log(`[${instance}] batch bar when one is ticked: ${JSON.stringify(result.batchBar)}`);
  console.log(`[${instance}] Overview rows: ${JSON.stringify(result.overview.decisionRows)}; name a target: ${JSON.stringify(result.overview.rowsNameATarget)}; attention pane: ${JSON.stringify(result.overview.attentionItems)} ${JSON.stringify(result.overview.attentionLinks)}`);
  console.log(`[${instance}] reject on queue: dialogs ${JSON.stringify(record.dialogs.filter((d) => d.type === "prompt").map((d) => d.message))}; then ${JSON.stringify(result.afterReject)}`);
  console.log(`[${instance}] approve on the request's own page (${result.clicksToRequestPage} clicks to get there): ${JSON.stringify(result.afterApprove)}; page said irreversible: ${result.requestPage.saysIrreversible}`);
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
