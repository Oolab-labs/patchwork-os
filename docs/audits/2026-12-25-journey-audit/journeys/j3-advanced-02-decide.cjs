#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900, with a mouse.
// Criteria (b) to (e): reach the request, say what it will do, decide, and see
// what then happened to the action.
//
//   node j3-advanced-02-decide.cjs <instance> <dashboard-url> [approve|reject] [queue|detail] [Recipes|Runs|...]
//
// queue  = decide on the Approvals queue page (one click from anywhere).
// detail = decide on the request's own page, reached the only way the screen
//          offers while it is pending: Sessions > the session card > Open
//          detail > the row under "Pending approvals".
// If nothing is waiting, the script seeds one request after the operator's page
// is open. One request is consumed.
const fs = require("node:fs");
const path = require("node:path");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

const REASON = "Still referenced by the release plan";

async function mainText(page) {
  return page.evaluate(() => (document.querySelector("main") || document.body).innerText);
}

/** Everything that appears after a decision, sampled for a while. */
async function watchAfter(page, record, dir, tag, ms) {
  const seen = { toasts: [], announcements: [], h1: [], bell: [], badge: [] };
  const push = (arr, v) => {
    if (v !== null && v !== undefined && v !== "" && arr[arr.length - 1] !== v) arr.push(v);
  };
  const start = Date.now();
  const shots = [800, 4000, ms - 300];
  while (Date.now() - start < ms) {
    const s = await page.evaluate(() => {
      const txt = (el) => (el ? el.innerText.trim().replace(/\s+/g, " ") : null);
      // The toast viewport is position:fixed, so offsetParent cannot be used to test visibility.
      const toasts = [...document.querySelectorAll("[data-toast-viewport] > div")].map(txt).filter(Boolean);
      const live = [...document.querySelectorAll('[aria-live], [role="status"], [role="alert"]')]
        .map((e) => ({ hidden: e.classList.contains("sr-only"), text: txt(e) }))
        .filter((e) => e.text);
      const bell = document.querySelector("a.topbar-bell");
      const badge = document.querySelector('aside.app-sidebar a.app-nav-link[href$="/approvals"] .nav-badge');
      return { toasts, live, h1: txt(document.querySelector("h1")), bell: bell ? bell.getAttribute("title") : null, badge: badge ? txt(badge) : "(no badge)" };
    });
    push(seen.toasts, s.toasts.join(" || "));
    push(seen.announcements, s.live.filter((l) => l.hidden).map((l) => l.text).join(" || "));
    push(seen.h1, s.h1);
    push(seen.bell, s.bell);
    push(seen.badge, s.badge);
    if (shots.length && Date.now() - start >= shots[0]) {
      const at = shots.shift();
      await lib.snap(page, record, dir, `${tag}-${String(Math.round(at / 1000)).padStart(2, "0")}s`, `about ${Math.round(at / 1000)} s after the decision`);
    }
    await page.waitForTimeout(200);
  }
  return seen;
}

(async () => {
  const [instance, base, decision = "approve", surface = "queue", pageLabel = "Recipes"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-02-decide.cjs <instance> <dashboard-url> [approve|reject] [queue|detail] [Recipes|Runs|...]");
    process.exit(2);
  }
  const walk = `02-decide-${surface}-${decision}`;
  const dir = c.evidenceDir(instance, walk);
  const { page, record, close } = await c.openOperator(dir, walk);
  const result = { instance, base, decision, surface, pageLabel, startedAt: new Date().toISOString() };
  c.onDialogs(page, record, (d) => (d.type === "prompt" ? { accept: true, text: REASON } : { accept: true }));

  await lib.signIn(page, base, instance);
  await lib.settle(page);
  result.menu = await c.menuState(page);
  await c.click(page, record, page.locator("aside.app-sidebar a.app-nav-link", { hasText: new RegExp(`^\\s*${pageLabel}`) }), `sidebar link "${pageLabel}"`);
  await lib.settle(page);

  let request = c.pendingFromBridge(instance)[0] || null;
  result.seededHere = !request;
  if (!request) {
    request = c.seedApproval(instance).request;
    // The operator has no way to know yet; wait for the badge as a person would.
    await page.locator('aside.app-sidebar a.app-nav-link[href$="/approvals"] .nav-badge').waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  }
  if (!request) {
    console.error("no request is waiting and seeding did not produce one");
    await close();
    process.exit(1);
  }
  result.request = request;
  result.draftExistsBefore = c.draftExists(instance);
  await lib.snap(page, record, dir, "00-operator-page", `on ${pageLabel}; one request is waiting`);

  // (b) reach the request
  const clicksBefore = record.clicks.length;
  const tReach = Date.now();
  if (surface === "queue") {
    await c.click(page, record, page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Approvals/ }), 'sidebar link "Approvals"');
    await page.locator("article.apc").first().waitFor({ state: "visible", timeout: 20000 });
  } else {
    await c.click(page, record, page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Sessions/ }), 'sidebar link "Sessions"');
    await lib.settle(page);
    await lib.snap(page, record, dir, "01a-sessions", "Sessions page");
    await c.click(page, record, page.locator("main").getByText(request.sessionId.slice(0, 8)).first(), `session card "${request.sessionId.slice(0, 8)}"`);
    await lib.settle(page, 800);
    await lib.snap(page, record, dir, "01b-session-selected", "session card selected");
    await c.click(page, record, page.getByRole("link", { name: /Open detail/ }), 'link "Open detail →"');
    await lib.settle(page);
    await lib.snap(page, record, dir, "01c-session-page", "the session's own page");
    await c.click(page, record, page.locator(`main a[href*="${request.callId}"]`).first(), 'row under "Pending approvals"');
    await page.waitForURL(new RegExp(`/approvals/${request.callId}`), { timeout: 15000 });
  }
  await lib.settle(page);
  result.clicksToReach = record.clicks.length - clicksBefore;
  result.reachMs = Date.now() - tReach;
  result.reachedUrl = page.url().replace(request.callId, `${request.callId.slice(0, 8)}…`);
  await lib.snap(page, record, dir, "02-reached", `the request, ${result.clicksToReach} click(s) from ${pageLabel}`);
  await page.screenshot({ path: path.join(dir, "02-reached-fullpage-desktop.png"), fullPage: true });

  // (c) every fact and every control shown about the request
  const scope = surface === "queue" ? "article.apc" : "main";
  result.factsText = await page.evaluate((sel) => document.querySelector(sel).innerText, scope);
  result.controls = await c.controls(page, scope);
  result.says = {
    action: /deleteFile/.test(result.factsText),
    target: /notes\/old-draft\.md/.test(result.factsText),
    undoWords: (result.factsText.match(/[^\n]*(irreversib|undone|undo|cannot be|can't be|permanent|trash)[^\n]*/gi) || []).slice(0, 6),
    askedWhen: (result.factsText.match(/[^\n]*(ago|requested|filed)[^\n]*/gi) || []).slice(0, 4),
    expires: (result.factsText.match(/[^\n]*(remaining|expires|expired)[^\n]*/gi) || []).slice(0, 4),
    whoAsked: (result.factsText.match(/[^\n]*(session|agent|worker|recipe)[^\n]*/gi) || []).slice(0, 6),
  };

  // (d) decide
  if (surface === "queue") {
    const approve = page.locator("article.apc button.apc-approve-btn").first();
    const reject = page.locator("article.apc button.apc-deny-btn").first();
    if (decision === "approve") {
      const locked = await approve.isDisabled();
      result.approveLockedAtFirst = locked;
      result.approveLabelAtFirst = (await approve.innerText()).replace(/\s+/g, " ").trim();
      result.lockHint = await page.locator("article.apc .apc-evidence-gate-hint").first().innerText().catch(() => null);
      if (locked) {
        // A person clicks the button they came for. Nothing guards a real mouse.
        const box = await approve.boundingBox();
        const dialogsBefore = record.dialogs.length;
        record.clicks.push({ at: new Date().toISOString(), what: `"${result.approveLabelAtFirst}" (looks disabled)`, url: page.url() });
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(1200);
        await approve.hover({ force: true });
        await page.waitForTimeout(900);
        result.lockedClick = {
          dialogs: record.dialogs.length - dialogsBefore,
          stillPending: c.pendingFromBridge(instance).some((a) => a.callId === request.callId),
          tooltip: await approve.getAttribute("title"),
          textAfter: (await page.locator("article.apc").first().innerText()).includes("Approve (locked)"),
        };
        await lib.snap(page, record, dir, "03-clicked-locked-approve", "clicked the locked Approve; pointer resting on it");
        // The hint names "the draft or the run". Which control on the card is that?
        result.controlsNamedDraftOrRun = result.controls.filter((x) => /draft|\brun\b/i.test(`${x.text} ${x.aria ?? ""}`)).map((x) => x.text || x.aria);
        await c.click(page, record, page.locator("article.apc button.approval-params-toggle").first(), '"▸ Full params"');
        await page.waitForTimeout(700);
        result.afterFullParams = {
          approveEnabled: !(await approve.isDisabled()),
          approveLabel: (await approve.innerText()).replace(/\s+/g, " ").trim(),
          paramsShown: await page.locator("article.apc pre.approval-params-json").first().innerText().catch(() => null),
        };
        await lib.snap(page, record, dir, "04-full-params-open", "opened Full params; Approve unlocked");
      }
      await c.click(page, record, approve, `"${(await approve.innerText()).replace(/\s+/g, " ").trim()}"`);
    } else {
      await c.click(page, record, reject, `"${(await reject.innerText()).replace(/\s+/g, " ").trim()}"`);
    }
  } else {
    const btn = page.locator(decision === "approve" ? "button.detail-approve-cta" : "button.detail-deny-cta");
    await c.click(page, record, btn, `"${(await btn.innerText()).trim()}"`);
  }
  result.decidedAt = new Date().toISOString();

  // (e) what the screen then shows
  result.after = await watchAfter(page, record, dir, "05-after", 16000);
  result.afterText = (await mainText(page)).slice(0, 3000);
  await page.screenshot({ path: path.join(dir, "05-after-fullpage-desktop.png"), fullPage: true });
  result.afterSays = {
    decisionWords: (result.afterText.match(/[^\n]*(approved|rejected|denied|allow|deny|decision)[^\n]*/gi) || []).slice(0, 8),
    outcomeWords: (result.afterText.match(/[^\n]*(deleted|removed|ran |executed|completed|succeeded|blocked|not run|did not|nothing was)[^\n]*/gi) || []).slice(0, 8),
    whoWords: (result.afterText.match(/[^\n]*(\bby\b|approver|decided by|actor|member|you )[^\n]*/gi) || []).slice(0, 8),
  };

  // What really happened, checked outside the browser.
  await page.waitForTimeout(1500);
  result.truth = {
    agentOutcome: c.readOutcome(instance),
    draftExistsAfter: c.draftExists(instance),
    stillPending: c.pendingFromBridge(instance).length,
  };
  try {
    const rows = fs
      .readFileSync(path.join(lib.homeDir(instance), ".patchwork", "approval_log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((r) => r.callId === request.callId);
    result.truth.durableLog = rows.map((r) => ({ kind: r.kind, decision: r.decision, keys: Object.keys(r).sort(), hasActor: "actor" in r, decidedAt: r.decidedAt }));
  } catch (e) {
    result.truth.durableLog = `unreadable: ${String(e).slice(0, 80)}`;
  }

  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();

  console.log(`[${instance}] reached the request in ${result.clicksToReach} click(s) (${result.reachMs} ms) at ${result.reachedUrl}`);
  console.log(`[${instance}] shown before deciding: action ${result.says.action}, target ${result.says.target}, undo wording ${JSON.stringify(result.says.undoWords)}`);
  if (result.approveLockedAtFirst !== undefined) {
    console.log(`[${instance}] Approve at first: "${result.approveLabelAtFirst}" locked=${result.approveLockedAtFirst}; hint: ${JSON.stringify(result.lockHint)}; controls named draft or run: ${JSON.stringify(result.controlsNamedDraftOrRun)}; after Full params: ${JSON.stringify(result.afterFullParams && result.afterFullParams.approveLabel)}`);
  }
  console.log(`[${instance}] dialogs: ${JSON.stringify(record.dialogs.map((d) => ({ type: d.type, message: d.message, answered: d.answered })))}`);
  console.log(`[${instance}] after the decision the screen showed: toasts ${JSON.stringify(result.after.toasts)}; h1 ${JSON.stringify(result.after.h1)}; outcome wording ${JSON.stringify(result.afterSays.outcomeWords)}`);
  console.log(`[${instance}] really happened: file still exists=${result.truth.draftExistsAfter}; agent got ${JSON.stringify(result.truth.agentOutcome).slice(0, 300)}`);
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
