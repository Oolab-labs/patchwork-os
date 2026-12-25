#!/usr/bin/env node
// Journey 3, daily operator, Advanced menu, 1440x900.
// Criterion (g): after a decision, find the record of WHO decided and WHEN,
// using the dashboard alone. Then compare with the command line and with the
// bridge's own record.
//
//   node j3-advanced-04-who-decided.cjs <instance> <dashboard-url>
//
// Needs at least one decided request on the instance (run 02-decide first).
// It decides nothing. It times the shortest on-screen route to the fullest
// record the dashboard has, and quotes what every candidate page says.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const c = require("./j3-advanced-_common.cjs");
const { lib } = c;

const WHO = /\b(by|approver|approved by|decided by|actor|member|user|who|anon|you|your|channel|dashboard|local@|signed in|operator|owner)\b/i;

function durableRows(instance) {
  try {
    return fs
      .readFileSync(path.join(lib.homeDir(instance), ".patchwork", "approval_log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

async function quote(page, target) {
  return page.evaluate(
    ({ whoSrc, target }) => {
      const who = new RegExp(whoSrc, "i");
      const main = document.querySelector("main") || document.body;
      const text = main.innerText;
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      return {
        h1: (document.querySelector("h1") || {}).innerText || null,
        whoLines: lines.filter((l) => who.test(l)).slice(0, 25),
        decisionLines: lines.filter((l) => /approved|rejected|allow|deny|denied|decision/i.test(l)).slice(0, 25),
        showsTarget: text.includes(target),
        showsTool: text.includes("deleteFile"),
        text: text.slice(0, 2500),
        hoverTitles: [...main.querySelectorAll("[title]")]
          .map((e) => ({ text: e.innerText.trim().slice(0, 50), title: e.getAttribute("title") }))
          .filter((t) => /\d{4}-\d{2}-\d{2}T|approv|who|by /i.test(t.title))
          .map((t) => ({ text: t.text, title: t.title.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (m) => `${m.slice(0, 8)}…`) })),
      };
    },
    { whoSrc: WHO.source, target },
  );
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node j3-advanced-04-who-decided.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const walk = "04-who-decided";
  const dir = c.evidenceDir(instance, walk);
  const rows = durableRows(instance);
  const approved = rows.filter((r) => r.kind === "decision" && r.decision === "approved");
  if (approved.length === 0) {
    console.error("no approved request on this instance yet; run j3-advanced-02-decide.cjs first");
    process.exit(2);
  }
  const callId = approved[0].callId;
  const requestRow = rows.find((r) => r.kind === "request" && r.callId === callId) || {};
  const target = (requestRow.params && requestRow.params.filePath) || "notes/old-draft.md";
  const { page, record, close } = await c.openOperator(dir, walk);
  const result = { instance, base, startedAt: new Date().toISOString(), lookingFor: { callId: `${callId.slice(0, 8)}…`, tool: requestRow.toolName, target }, surfaces: {} };
  const nav = async (label) => {
    const t0 = Date.now();
    await c.click(page, record, page.locator("aside.app-sidebar a.app-nav-link", { hasText: new RegExp(`^\\s*${label}`) }), `sidebar link "${label}"`);
    return t0;
  };

  await lib.signIn(page, base, instance);
  await lib.settle(page);
  const avatar = page.locator("a.topbar-avatar");
  result.signedInAs = {
    avatarText: (await avatar.innerText().catch(() => null)) || null,
    avatarHoverTitle: await avatar.getAttribute("title").catch(() => null),
    avatarAccessibleName: await avatar.getAttribute("aria-label").catch(() => null),
    avatarGoesTo: await avatar.getAttribute("href").catch(() => null),
  };
  await avatar.hover().catch(() => {});
  await page.screenshot({ path: path.join(dir, "00-avatar-closeup-desktop.png"), clip: { x: 1020, y: 0, width: 420, height: 56 } });

  // ---- The shortest on-screen route to the fullest record, timed. ----
  const timed = { steps: [], machineWaitMs: 0 };
  let t0 = await nav("Live");
  const row = page.locator(`main a[href*="/approvals/${callId}"]`).first();
  await row.waitFor({ state: "visible", timeout: 20000 });
  timed.steps.push({ step: 'click "Live" in the sidebar', waitMs: Date.now() - t0 });
  await lib.settle(page, 500);
  await lib.snap(page, record, dir, "01-live", "Live: the event table");
  result.surfaces.live = await quote(page, target);
  result.surfaces.live.columns = await page.evaluate(() => [...document.querySelectorAll("main table thead th")].map((th) => th.innerText.trim()));
  result.surfaces.live.rows = await page.evaluate(() => [...document.querySelectorAll("main table tbody tr")].map((tr) => tr.innerText.replace(/\s+/g, " ").trim()).slice(0, 12));

  t0 = Date.now();
  await c.click(page, record, row, `row "${(await row.innerText()).replace(/\s+/g, " ").trim()}"`);
  await page.getByRole("heading", { name: "Decision" }).first().waitFor({ state: "visible", timeout: 20000 });
  timed.steps.push({ step: "click the approval_decision row", waitMs: Date.now() - t0 });
  await lib.settle(page, 500);
  const pill = page.locator("main [title]").filter({ hasText: /ago|just now/ }).first();
  t0 = Date.now();
  await pill.hover().catch(() => {});
  timed.steps.push({ step: 'rest the pointer on the "… ago" pill for the exact time', waitMs: Date.now() - t0 });
  timed.machineWaitMs = timed.steps.reduce((a, s) => a + s.waitMs, 0);
  timed.clicks = 2;
  timed.hovers = 1;
  result.shortestRoute = timed;
  await lib.snap(page, record, dir, "02-request-page-after-decision", "the request's own page after the decision");
  await page.screenshot({ path: path.join(dir, "02-request-page-after-decision-fullpage-desktop.png"), fullPage: true });
  result.surfaces.requestPage = await quote(page, target);
  result.surfaces.requestPage.rows = await page.evaluate(() =>
    [...document.querySelectorAll("main .card, main section")].map((s) => s.innerText.replace(/\n+/g, " | ").trim()).filter(Boolean).slice(0, 10),
  );

  // ---- Every other place a person would look, by its sidebar link. ----
  await nav("Approvals");
  await lib.settle(page);
  await lib.snap(page, record, dir, "03-queue", "the queue page: any history of decided requests?");
  result.surfaces.queue = await quote(page, target);
  result.surfaces.queue.linksOffered = await page.evaluate(() =>
    [...document.querySelectorAll("main a[href]")].map((a) => `${a.innerText.trim()} -> ${a.getAttribute("href")}`).slice(0, 20),
  );

  await nav("Traces");
  await lib.settle(page, 2000);
  const traceRow = page.locator("main").getByText(/:deleteFile/).first();
  if (await traceRow.count()) {
    await c.click(page, record, traceRow, `trace row "${(await traceRow.innerText()).trim()}"`);
    await page.waitForTimeout(1200);
  }
  await lib.snap(page, record, dir, "04-traces", "Traces, first row opened");
  await page.screenshot({ path: path.join(dir, "04-traces-fullpage-desktop.png"), fullPage: true });
  result.surfaces.traces = await quote(page, target);
  result.surfaces.traces.rowLabels = await page.evaluate(() => {
    const lines = (document.querySelector("main") || document.body).innerText.split("\n").map((l) => l.trim());
    return { keys: lines.filter((l) => /:deleteFile$/.test(l)), statuses: lines.filter((l) => /^(running|done|error|approved|rejected)$/.test(l)) };
  });

  await nav("Knowledge");
  await lib.settle(page, 2000);
  await lib.snap(page, record, dir, "05-knowledge", "Knowledge");
  result.surfaces.knowledge = await quote(page, target);

  await nav("Approval Insights");
  await lib.settle(page, 2000);
  await lib.snap(page, record, dir, "06-approval-insights", "Approval Insights");
  result.surfaces.insights = await quote(page, target);

  await nav("Overview");
  await lib.settle(page, 2500);
  await lib.snap(page, record, dir, "07-overview", "Overview");
  result.surfaces.overview = await quote(page, target);

  await nav("Settings");
  await lib.settle(page, 2000);
  await lib.snap(page, record, dir, "08-settings", "Settings (where the avatar leads)");
  result.surfaces.settings = await quote(page, target);

  // ---- Outside the dashboard: the command line and the bridge's own record. ----
  const cli = spawnSync("bash", [path.join(c.HARNESS, "auditenv.sh"), instance, "patchwork", "approvals"], { env: process.env, encoding: "utf8", timeout: 60000 });
  result.cli = { command: "patchwork approvals", output: (cli.stdout || cli.stderr || "").trim().slice(0, 1500) };
  const b = c.bridgeGet(instance, `/approvals/${callId}`);
  result.bridgeRecord = {
    route: "GET /approvals/<callId>",
    pending: b.pending,
    decisionEvent: b.decision ? b.decision.event : null,
    decisionTimestamp: b.decision ? b.decision.timestamp : null,
    metadataKeys: b.decision && b.decision.metadata ? Object.keys(b.decision.metadata).sort() : null,
    channel: b.decision && b.decision.metadata ? b.decision.metadata.channel : null,
    actor: b.decision && b.decision.metadata ? (b.decision.metadata.actor ?? "(absent)") : null,
    hasParams: Boolean(b.decision && b.decision.metadata && b.decision.metadata.params),
  };
  const mine = rows.filter((r) => r.callId === callId);
  result.durableLog = {
    file: "~/.patchwork/approval_log.jsonl",
    rowsForThisRequest: mine.map((r) => ({ kind: r.kind, keys: Object.keys(r).sort() })),
    attributionRowsInFile: rows.filter((r) => r.kind === "attribution").length,
    decisionRowsInFile: rows.filter((r) => r.kind === "decision").length,
    requestRowHoldsTarget: Boolean(requestRow.params && requestRow.params.filePath),
    decidedAt: (mine.find((r) => r.kind === "decision") || {}).decidedAt ? new Date(mine.find((r) => r.kind === "decision").decidedAt).toISOString() : null,
  };
  result.membersFile = fs.existsSync(path.join(lib.homeDir(instance), ".patchwork", "members.json")) ? "present" : "absent";

  result.record = record;
  result.finishedAt = new Date().toISOString();
  lib.writeResult(path.join(dir, `${walk}.json`), result);
  await close();

  const rp = result.surfaces.requestPage;
  console.log(`[${instance}] signed in as: avatar "${result.signedInAs.avatarText}", hover title "${result.signedInAs.avatarHoverTitle}"`);
  console.log(`[${instance}] shortest route (Live > row > hover): ${timed.clicks} clicks + ${timed.hovers} hover, machine wait ${timed.machineWaitMs} ms ${JSON.stringify(timed.steps.map((s) => s.waitMs))}`);
  console.log(`[${instance}] the request's page after the decision: ${JSON.stringify(rp.rows)}`);
  console.log(`[${instance}]   says who: ${JSON.stringify(rp.whoLines)}; exact time on hover: ${JSON.stringify(rp.hoverTitles)}; still names the target: ${rp.showsTarget}`);
  for (const [k, s] of Object.entries(result.surfaces)) {
    if (k === "requestPage") continue;
    console.log(`[${instance}] ${k}: names the target ${s.showsTarget}; who-ish lines ${JSON.stringify(s.whoLines.slice(0, 6))}`);
  }
  console.log(`[${instance}] bridge record: ${JSON.stringify(result.bridgeRecord)}`);
  console.log(`[${instance}] durable log: ${JSON.stringify(result.durableLog)}; members.json ${result.membersFile}`);
  console.log(`[${instance}] CLI: ${result.cli.output.split("\n").slice(0, 6).join(" / ")}`);
  console.log(`evidence: ${dir}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
