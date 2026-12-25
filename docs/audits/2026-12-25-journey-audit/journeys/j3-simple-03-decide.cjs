#!/usr/bin/env node
// Journey 3, Simple menu, criteria (d) and (e), the four places a request can
// be decided, and edge (i).
//
// Each walk: one fresh seed (an agent asks to delete notes/old-draft.md, not to
// the trash), one fresh browser profile, one decision taken through visible
// controls at one place. The script records
//   - everything that stands between the first press and the decision being
//     sent (locked buttons, native dialogs with their words, extra presses),
//   - what the screen says afterwards, with times, for 14 seconds,
//   - what really happened, read outside the dashboard: the answer the waiting
//     agent got, whether the file still exists, and the bridge's pending list.
//
//   node j3-simple-03-decide.cjs <instance> <dashboard-url> [walk-name ...]
//
// With no walk names, every walk in WALKS runs. Results:
// $AUDIT_ROOT/evidence/j3-simple/<instance>/03-decide/<walk>.json and
// 03-decide.json (all walks).
const fs = require("node:fs");
const path = require("node:path");
const h = require("./j3-simple-lib.cjs");

// place: where the decision is taken. decision: approve | reject.
// prompt: what the person does with the "why are you rejecting" box.
const WALKS = [
  { name: "queue-approve-desktop", place: "queue", decision: "approve", size: "desktop" },
  { name: "queue-reject-desktop", place: "queue", decision: "reject", size: "desktop", prompt: "type" },
  { name: "queue-approve-phone", place: "queue", decision: "approve", size: "phone" },
  { name: "queue-reject-phone", place: "queue", decision: "reject", size: "phone", prompt: "type" },
  { name: "overview-approve-desktop", place: "overview", decision: "approve", size: "desktop" },
  { name: "overview-reject-phone", place: "overview", decision: "reject", size: "phone", prompt: "type" },
  { name: "butler-approve-desktop", place: "butler", decision: "approve", size: "desktop" },
  { name: "butler-reject-desktop", place: "butler", decision: "reject", size: "desktop" },
  { name: "butler-approve-phone", place: "butler", decision: "approve", size: "phone" },
  { name: "butler-reject-phone", place: "butler", decision: "reject", size: "phone" },
  { name: "ownpage-approve-desktop", place: "own-page", decision: "approve", size: "desktop" },
  { name: "ownpage-reject-phone", place: "own-page", decision: "reject", size: "phone" },
  // edge (i): the agent gives up after 20 s; the person approves afterwards
  { name: "edge-agent-gave-up-queue-approve-desktop", place: "queue", decision: "approve", size: "desktop", agentGivesUp: true },
  { name: "edge-agent-gave-up-butler-approve-phone", place: "butler", decision: "approve", size: "phone", agentGivesUp: true },
  // the same, but the person comes 150 s after the agent left: past the bridge's
  // 2-minute reconnect grace, when it holds no session for the caller at all
  { name: "edge-agent-gone-150s-queue-approve-desktop", place: "queue", decision: "approve", size: "desktop", agentGivesUp: true, abandonedFor: 150 },
  { name: "edge-agent-gone-150s-butler-approve-phone", place: "butler", decision: "approve", size: "phone", agentGivesUp: true, abandonedFor: 150 },
  // the person presses Reject and then cancels the "why" box
  { name: "queue-reject-cancel-prompt-desktop", place: "queue", decision: "reject", size: "desktop", prompt: "cancel" },
];

/** What the screen says, sampled: toasts, the request's block, headings, Butler's lines. */
async function screenState(page) {
  return page.evaluate(() => {
    const txt = (el) => (el ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const q = (s) => document.querySelector(s);
    const visibleBox = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        w: Math.round(r.width),
        h: Math.round(r.height),
        x: Math.round(r.left),
        y: Math.round(r.top),
        clip: cs.clip,
        clipPath: cs.clipPath,
        overflow: cs.overflow,
        position: cs.position,
      };
    };
    const ann = q(".butlerAnnounce");
    return {
      url: location.pathname + location.search,
      toasts: Array.from(document.querySelectorAll("[data-toast-viewport] > div")).map((t) => txt(t)),
      h1: txt(q("main h1")),
      sub: txt(q(".editorial-sub")),
      queueCards: document.querySelectorAll("article.apc").length,
      queueCardText: txt(q("article.apc"))?.slice(0, 300) ?? null,
      queueEmpty: /All caught up/.test(q("main")?.innerText ?? "") ? "All caught up!" : null,
      overviewTitle: txt(q(".td-today-title")),
      overviewDecisions: txt(q(".td-today-sec:nth-of-type(3)")) ?? null,
      statuslineApprovals: (txt(q(".td-statusline"))?.match(/approvals: \d+/) ?? [null])[0],
      butlerStatus: txt(q("p.butlerStatus")),
      butlerAsk: txt(q('section[aria-labelledby="butler-ask"]')),
      butlerAnnounce: ann ? { text: txt(ann), box: visibleBox(ann) } : null,
      butlerOther: Array.from(document.querySelectorAll("main.butler section"))
        .map((s) => txt(s)?.slice(0, 200))
        .filter(Boolean),
      detailPills: Array.from(document.querySelectorAll(".page-head .pill, .page-head .chip, .detail-head .pill")).map((p) => txt(p)),
      detailCards: Array.from(document.querySelectorAll("main .card h2, main .card h3")).map((x) => txt(x)),
      detailDecide: txt(Array.from(document.querySelectorAll("main .card")).find((c) => /^Decide/.test(c.innerText.trim())) ?? null)?.slice(0, 300) ?? null,
      detailDecision: txt(Array.from(document.querySelectorAll("main .card")).find((c) => /^Decision/.test(c.innerText.trim())) ?? null)?.slice(0, 400) ?? null,
      bellLabel: q("a.topbar-bell")?.getAttribute("aria-label") ?? null,
      bellDot: Boolean(q("a.topbar-bell span.topbar-bell-dot")),
      navBadge: txt(q('a.app-nav-link[href$="/approvals"] span.nav-badge')),
    };
  });
}

/** Sample the screen for `seconds`; keep each distinct state with the time it first showed. */
async function watchAfter(page, seconds, pressedAt) {
  const states = [];
  let last = "";
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    let s;
    try {
      s = await screenState(page);
    } catch {
      await page.waitForTimeout(200);
      continue;
    }
    // the countdown ticks every second; leave it out of the comparison
    const key = JSON.stringify(s).replace(/\d+m \d+s remaining/g, "").replace(/\d+s ago|\d+m ago|just now/g, "");
    if (key !== last) {
      states.push({ msAfterPress: Date.now() - pressedAt, ...s });
      last = key;
    }
    await page.waitForTimeout(200);
  }
  return states;
}

async function runWalk(instance, base, w, dir) {
  const out = { ...w, instance, startedAt: new Date().toISOString(), between: [], requests: [] };
  const seeded = await h.seedOne(instance, w.agentGivesUp ? { waitSeconds: 20 } : {});
  out.seeded = { toolName: seeded.toolName, tier: seeded.tier, params: seeded.params, reversibility: seeded.actionClass?.reversibility };
  if (w.agentGivesUp) {
    for (let i = 0; i < 40 && h.agentOutcome(instance).state !== "agent gave up"; i++) await h.sleep(1000);
    await h.sleep((w.abandonedFor ?? 3) * 1000);
    out.beforeWalk = h.truth(instance);
    const st = h.bridge(instance, "GET", "/status");
    out.bridgeSessionsBeforeWalk = { active: st.activeSessions, inGrace: st.sessionsInGrace };
  }
  const { context, page: first, record, close } = await h.openProfile(w.size, {
    trace: path.join(dir, `${w.name}.trace.zip`),
    scale: w.size === "phone" ? 2 : 1,
  });
  out.record = record;
  const dialogPolicy = (d) => {
    if (d.type() === "confirm") return { accept: true };
    if (d.type() === "prompt") return w.prompt === "cancel" ? { accept: false } : { accept: true, text: "not needed any more" };
    return { accept: true };
  };
  const shot = async (page, name, note) => h.snap(page, record, dir, `${w.name}--${name}`, note);
  const watchNet = (page) =>
    page.on("response", (r) => {
      const u = r.url();
      if (/\/api\/bridge\/(approve|reject)\//.test(u)) {
        out.requests.push({ at: new Date().toISOString(), method: r.request().method(), path: u.replace(/^.*\/api\/bridge/, "").replace(/[0-9a-f-]{36}/, "<callId>"), status: r.status() });
      }
    });
  try {
    await h.signIn(first, base, instance);
    await h.settle(first, 2000);
    let page = first;
    const nav = (p) => (w.size === "desktop" ? p.locator("aside.app-sidebar") : p.locator("nav.mobile-bottom-nav"));
    let pressButton;

    if (w.place === "queue") {
      h.watchDialogs(page, record, dialogPolicy);
      watchNet(page);
      await nav(page).getByRole("link", { name: /Approvals/ }).first().click();
      out.between.push(`pressed "Approvals" in the ${w.size === "desktop" ? "sidebar" : "bottom bar"}`);
      await h.settle(page, 2000);
      await shot(page, "1-at-place", "arrived at the queue");
      out.cardBefore = await page.locator("article.apc").first().innerText();
      out.pills = await page.evaluate(() => Array.from(document.querySelectorAll("article.apc .pill, article.apc .chip")).map((p) => p.innerText.trim()));
      if (w.decision === "approve") {
        const approve = page.locator("article.apc button.apc-approve-btn").first();
        out.approveBefore = { text: (await approve.innerText()).replace(/\s+/g, " "), disabled: await approve.isDisabled(), title: await approve.getAttribute("title") };
        out.lockHint = await page.locator("article.apc .apc-evidence-gate-hint").first().innerText().catch(() => null);
        if (out.approveBefore.disabled) {
          out.between.push(`Approve is disabled: "${out.approveBefore.text}"; hint "${out.lockHint}"`);
          // nothing on the card is called "the draft" or "the run"; the person tries the one disclosure there is
          const toggle = page.locator("article.apc button.approval-params-toggle").first();
          await toggle.scrollIntoViewIfNeeded();
          await toggle.click();
          out.between.push('pressed "▸ Full params" (the only disclosure on the card)');
          await page.waitForTimeout(500);
          out.approveAfterUnlock = { text: (await approve.innerText()).replace(/\s+/g, " "), disabled: await approve.isDisabled() };
          await shot(page, "2-unlocked", 'pressed "Full params"; Approve is now enabled');
        }
        pressButton = approve;
      } else {
        pressButton = page.locator("article.apc button.apc-deny-btn").first();
      }
    } else if (w.place === "overview") {
      h.watchDialogs(page, record, dialogPolicy);
      watchNet(page);
      const row = page.locator(".td-today-row").first();
      await row.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot(page, "1-at-place", "on Overview, at the 'Clear the decisions' row");
      out.cardBefore = await page.locator(".td-today").first().innerText();
      pressButton = w.decision === "approve" ? row.getByRole("button", { name: "Approve" }) : row.getByRole("button", { name: "Deny" });
    } else if (w.place === "butler") {
      page = await context.newPage();
      h.watchDialogs(page, record, dialogPolicy);
      watchNet(page);
      await page.goto(base, { waitUntil: "domcontentloaded" });
      out.between.push("second visit: new tab, same address");
      await h.settle(page, 2000);
      await shot(page, "1-at-place", "second visit lands here");
      out.landedOn = page.url();
      out.cardBefore = await page.locator("main.butler").first().innerText();
      const ask = page.locator('section[aria-labelledby="butler-ask"]');
      pressButton = w.decision === "approve" ? ask.getByRole("button", { name: "Yes, go ahead" }) : ask.getByRole("button", { name: "No, leave it alone" });
    } else if (w.place === "own-page") {
      page = await context.newPage();
      h.watchDialogs(page, record, dialogPolicy);
      watchNet(page);
      await page.goto(`${base}/approvals/${seeded.callId}`, { waitUntil: "domcontentloaded" });
      out.between.push("opened the request's own page by address (no visible control leads to it while pending)");
      await h.settle(page, 2500);
      await shot(page, "1-at-place", "the request's own page");
      out.cardBefore = (await page.locator("main").first().innerText()).slice(0, 1500);
      pressButton = w.decision === "approve" ? page.locator("button.detail-approve-cta") : page.locator("button.detail-deny-cta");
    }

    // ---- the press
    await pressButton.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    out.pressed = { label: (await pressButton.innerText()).replace(/\s+/g, " ").trim(), box: await h.boxOf(pressButton) };
    await shot(page, "3-before-press", `about to press "${out.pressed.label}"`);
    const dialogsBefore = (record.dialogs ?? []).length;
    const pressedAt = Date.now();
    out.pressedAt = new Date(pressedAt).toISOString();
    // press inside the part of the button that is on screen
    const vis = out.pressed.box;
    const vp = page.viewportSize();
    const visibleRight = Math.min(vis.x + vis.w, vp.width);
    await pressButton.click({ position: { x: Math.max(4, Math.min((visibleRight - vis.x) / 2, vis.w - 4)), y: Math.max(2, vis.h / 2) } });
    const afterWatch = watchAfter(page, 14, pressedAt);
    await page.waitForTimeout(700);
    await shot(page, "4-0.7s-after", "0.7 s after the press");
    await page.waitForTimeout(2500);
    await shot(page, "5-3s-after", "about 3 s after the press");
    out.after = await afterWatch;
    await shot(page, "6-14s-after", "14 s after the press");
    out.dialogs = (record.dialogs ?? []).slice(dialogsBefore);
    for (const d of out.dialogs) out.between.push(`native ${d.type}: "${d.message}" — ${d.answered}`);
    out.pressesToDecide = 1;

    // ---- what really happened
    for (let i = 0; i < 10; i++) {
      const t = h.truth(instance);
      if (t.agent.state !== "agent still waiting" || t.pending.length === 0) break;
      await h.sleep(500);
    }
    out.truth = h.truth(instance);
    out.decisionLog = lastDecision(instance);

    // ---- stay 30 s more on the same screen: does it ever say what happened to the action?
    await page.waitForTimeout(w.place === "butler" ? 30000 : 6000);
    out.later = await screenState(page);
    out.laterMainText = (await page.locator("main").first().innerText().catch(() => "")).slice(0, 1800);
    await shot(page, "7-later", `${w.place === "butler" ? 44 : 20} s after the press, same screen`);

    // ---- where would a person look for what happened? "Activity" is in the Simple menu (desktop).
    if (w.size === "desktop" && !w.skipActivity) {
      const side = page.locator("aside.app-sidebar");
      const act = side.getByRole("link", { name: /^(Activity|Live)$/ }).first();
      if (await act.count()) {
        await act.click();
        await h.settle(page, 2500);
        out.activityAfter = {
          url: page.url(),
          rows: await page.evaluate(() =>
            Array.from(document.querySelectorAll("main table tbody tr"))
              .slice(0, 8)
              .map((tr) => tr.innerText.replace(/\s+/g, " ").trim()),
          ),
        };
        await shot(page, "8-activity", 'pressed "Activity" to look for what happened');
      }
    }
  } catch (e) {
    out.error = String(e).slice(0, 600);
    out.truth = h.truth(instance);
  }
  await close();
  return out;
}

/** The last decision row the bridge wrote for this home (kind and decision only; no ids). */
function lastDecision(instance) {
  try {
    const f = path.join(h.homeDir(instance), ".patchwork", "approval_log.jsonl");
    const rows = fs
      .readFileSync(f, "utf8")
      .trim()
      .split("\n")
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const kinds = {};
    for (const r of rows) kinds[r.kind ?? "?"] = (kinds[r.kind ?? "?"] ?? 0) + 1;
    const last = rows.filter((r) => r.kind === "decision").pop();
    return { rowsByKind: kinds, lastDecision: last ? { decision: last.decision, decidedAt: last.decidedAt ? new Date(last.decidedAt).toISOString() : undefined, hasActor: Boolean(last.actor) } : null };
  } catch (e) {
    return { unreadable: String(e).slice(0, 120) };
  }
}

function summarise(o) {
  const saidToasts = [...new Set((o.after ?? []).flatMap((s) => s.toasts ?? []))];
  const ann = [...new Set((o.after ?? []).map((s) => s.butlerAnnounce?.text).filter(Boolean))];
  const annBox = (o.after ?? []).map((s) => s.butlerAnnounce?.box).filter(Boolean).pop();
  return [
    `${o.instance} ${o.name}${o.error ? ` ERROR ${o.error}` : ""}`,
    `  between press and decision: ${JSON.stringify(o.between)}`,
    `  pressed "${o.pressed?.label}"; decision requests: ${JSON.stringify(o.requests)}`,
    `  screen said (toasts): ${JSON.stringify(saidToasts)}; Butler announcer: ${JSON.stringify(ann)} ${annBox ? `box ${annBox.w}x${annBox.h} clip ${annBox.clip}` : ""}`,
    `  truth: file exists ${o.truth?.fileExists}; agent ${JSON.stringify(o.truth?.agent)}; pending ${o.truth?.pending?.length}${o.bridgeSessionsBeforeWalk ? `; bridge sessions before the walk ${JSON.stringify(o.bridgeSessionsBeforeWalk)}` : ""}`,
  ].join("\n");
}

(async () => {
  const [instance, base, ...names] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-simple-03-decide.cjs <instance> <dashboard-url> [walk-name ...]");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "03-decide");
  const todo = names.length ? WALKS.filter((w) => names.includes(w.name)) : WALKS;
  if (todo.length === 0) {
    console.error(`no such walk; choose from: ${WALKS.map((w) => w.name).join(", ")}`);
    process.exit(2);
  }
  const allFile = path.join(dir, "03-decide.json");
  let all = {};
  try {
    all = JSON.parse(fs.readFileSync(allFile, "utf8"));
  } catch {
    all = {};
  }
  for (const w of todo) {
    const o = await runWalk(instance, base, w, dir);
    h.writeResult(path.join(dir, `${w.name}.json`), o);
    all[w.name] = o;
    h.writeResult(allFile, all);
    console.log(summarise(o));
  }
})();

module.exports = { WALKS };
