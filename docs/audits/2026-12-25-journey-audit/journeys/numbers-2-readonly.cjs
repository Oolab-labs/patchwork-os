#!/usr/bin/env node
// Numbers pass, read-only probes: differences that can be shown on screen
// without changing the install. One fresh Advanced profile, everything by
// clicking what is visible.
//
//   node numbers-2-readonly.cjs <instance> <dashboard-url> [label]
//
//  a. tooltips: which numbers explain themselves on hover
//  b. the assistant box: its answer to "approvals" and "kill switch"
//  c. Live badge: open Live, come back, compare badge / status line / command
//  d. Inbox unread: read every note on the Inbox page, come back
//  e. Settings: does any page state the schedule time zone or a version
//  f. Runs page: how many "runs" it counts for the same log
//
// Writes readonly-<label>.json and screenshots under
// $AUDIT_ROOT/evidence/numbers/<instance>/readonly/.
const path = require("node:path");
const N = require("./numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base, label = "now"] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-2-readonly.cjs <instance> <dashboard-url> [label]");
    process.exit(2);
  }
  const dir = N.evidenceDir(instance, "readonly");
  const out = { instance, label, startedAt: new Date().toISOString(), steps: {} };
  const p = await N.openOverview(instance, base, { trace: path.join(dir, `readonly-${label}.trace.zip`) });
  const { page, record } = p;
  const sidebar = page.locator("aside.app-sidebar");
  const nav = (name) => sidebar.getByRole("link", { name: new RegExp(`^${name}`) }).first();
  const flat = (s) => (s || "").replace(/\s+/g, " ").trim();
  try {
    // ── a. tooltips ────────────────────────────────────────────────────────
    const first = await N.read(page);
    out.steps.a_tooltips = { overview: first.tooltips, heatmapTitle: first.vitals.heatmapTitle, statusline: first.statusline.segs, paneHeads: first.paneHeads };
    await lib.snap(page, record, dir, `${label}-a-overview`, "settled Overview");

    // ── b. the assistant box ──────────────────────────────────────────────
    const box = page.getByLabel("Copilot chat input");
    const ask = async (q) => {
      const before = await page.locator(".td-copilot-msg-bot").count();
      await box.click();
      await box.fill(q);
      await box.press("Enter");
      await page.waitForFunction((n) => document.querySelectorAll(".td-copilot-msg-bot").length > n, before, { timeout: 15000 }).catch(() => {});
      const all = await page.locator(".td-copilot-msg-bot").allInnerTexts();
      return { asked: q, reply: flat(all[all.length - 1]), url: page.url() };
    };
    out.steps.b_assistant = [await ask("approvals"), await ask("kill switch"), await ask("how many runs failed today")];
    await box.scrollIntoViewIfNeeded();
    await lib.snap(page, record, dir, `${label}-b-assistant`, "assistant answers");
    const apiNow = await N.apiSnapshot(instance);
    out.steps.b_assistant_api = { approvals: apiNow.approvalsCount, killSwitch: apiNow.killSwitch, errorRuns24h: apiNow.runsDefault24h.error };

    // ── c. Live badge ─────────────────────────────────────────────────────
    await page.evaluate(() => window.scrollTo(0, 0));
    const beforeLive = await N.read(page);
    await nav("Live").click();
    await lib.settle(page, 2500);
    const liveText = await page.evaluate(() => document.querySelector("main")?.innerText ?? "");
    await lib.snap(page, record, dir, `${label}-c-live-page`, "clicked Live in the sidebar");
    const onLive = await N.read(page);
    await nav("Overview").click();
    await page.locator(".td-statusline").waitFor({ timeout: 15000 });
    await lib.settle(page, 6500);
    const afterLive = await N.read(page);
    await lib.snap(page, record, dir, `${label}-c-overview-after-live`, "back on Overview after opening Live");
    const cliHalts = await N.cli(instance, ["halts", "--window", "24h"]);
    const badgeSentence = (/[^.\n]*halt badge[^.\n]*\./i.exec(liveText) || [])[0] ?? null;
    out.steps.c_liveBadge = {
      before: { badge: beforeLive.sidebar.liveBadge, statuslineHalts: beforeLive.statusline.halts },
      onLivePage: { badge: onLive.sidebar.liveBadge, sentenceAboutTheBadge: flat(badgeSentence), heading: (/Recent halts[^\n]*/.exec(liveText) || [])[0] ?? null, subtitle: flat((/\d+ events?[^\n]*/.exec(liveText) || [])[0]) },
      after: { badge: afterLive.sidebar.liveBadge, statuslineHalts: afterLive.statusline.halts, attentionHead: afterLive.attention.head },
      api24h: (await N.bridge(instance, "GET", "/runs/halt-summary?sinceMs=86400000")).total,
      cli24h: N.num(/^Total:\s*(\d+)/m, cliHalts.stdout),
    };

    // ── d. Inbox unread ───────────────────────────────────────────────────
    const unreadBefore = afterLive.inbox.unread;
    await nav("Inbox").click();
    await lib.settle(page, 2500);
    const inboxPage1 = flat(await page.evaluate(() => document.querySelector("main")?.innerText ?? "")).slice(0, 600);
    await lib.snap(page, record, dir, `${label}-d-inbox-page`, "clicked Inbox in the sidebar");
    // Open every note the page lists, as a person reading them would.
    // The page lists the notes by title under "Messages"; each click shows the
    // note on the right. Titles come from the bridge's list, shown title-cased.
    const opened = [];
    const names = ((await N.bridge(instance, "GET", "/inbox")).items || []).map((i) => i.name);
    const titles = [...new Set(names.map((n) => n.replace(/-\d{4}-\d{2}-\d{2}.*$/, "").replace(/\.md$/, "").split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ")))];
    for (const title of titles) {
      const entry = page.locator("main").getByText(title, { exact: true }).first();
      if ((await entry.count()) === 0) {
        opened.push({ title, clicked: false });
        continue;
      }
      await entry.click({ timeout: 4000 }).catch(() => {});
      await page.waitForTimeout(900);
      const shown = flat(await page.evaluate(() => document.querySelector("main")?.innerText ?? ""));
      opened.push({ title, clicked: true, noteOnScreen: new RegExp(`${title} Produced by`).test(shown) });
    }
    await lib.snap(page, record, dir, `${label}-d-inbox-read`, "opened each note on the Inbox page");
    const inboxPage2 = flat(await page.evaluate(() => document.querySelector("main")?.innerText ?? "")).slice(0, 400);
    await nav("Overview").click();
    await page.locator(".td-statusline").waitFor({ timeout: 15000 });
    await lib.settle(page, 4000);
    const afterInbox = await N.read(page);
    await page.locator('section.td-pane[data-pane-index="6"]').scrollIntoViewIfNeeded();
    await lib.snap(page, record, dir, `${label}-d-overview-after-inbox`, "back on Overview after reading the notes on the Inbox page");
    const term = await N.cliTerminalDashboard(instance);
    out.steps.d_inboxUnread = {
      unreadBefore,
      inboxPageOnArrival: inboxPage1,
      openedOnInboxPage: opened,
      inboxPageAfterReading: inboxPage2,
      unreadAfterReadingOnInboxPage: afterInbox.inbox.unread,
      rowsStillMarkedNew: afterInbox.inbox.rows.filter((r) => r.unread).length,
      apiItems: (await N.bridge(instance, "GET", "/inbox")).items?.length ?? null,
      terminalHeading: (/^INBOX.*$/m.exec(term.stdout) || [])[0] ?? null,
      seenStoreInBrowser: await page.evaluate(() => window.localStorage.getItem("patchwork.td.inboxSeen")),
    };

    // ── e. Settings ───────────────────────────────────────────────────────
    await nav("Settings").scrollIntoViewIfNeeded().catch(() => {});
    await nav("Settings").click();
    await lib.settle(page, 3000);
    const settingsText = await page.evaluate(() => document.querySelector("main")?.innerText ?? "");
    await page.screenshot({ path: path.join(dir, `${label}-e-settings-full.png`), fullPage: true });
    const grab = (re) => (settingsText.match(re) || []).map(flat).slice(0, 6);
    out.steps.e_settings = {
      mentionsUTC: /\bUTC\b/.test(settingsText),
      mentionsTimeZone: /time ?zone/i.test(settingsText),
      versionLines: grab(/[^\n]*\b(version|v\d+\.\d+\.\d+|\d+\.\d+\.\d+)\b[^\n]*/gi),
      uptimeLines: grab(/[^\n]*(Uptime|Sessions|Mode)[^\n]*/g),
      governedMentioned: /governed/i.test(settingsText),
      length: settingsText.length,
    };

    // ── f. Runs page ──────────────────────────────────────────────────────
    await nav("Runs").click();
    await page.locator("tr.runs-tr, .empty-state").first().waitFor({ timeout: 15000 }).catch(() => {});
    await lib.settle(page, 2000);
    const runsPage = await page.evaluate(() => {
      const flat = (s) => (s || "").replace(/\s+/g, " ").trim();
      return {
        subtitle: flat(document.querySelector(".editorial-sub")?.innerText),
        cards: Array.from(document.querySelectorAll("button.runs-stat-card")).map((b) => flat(b.innerText)),
        haltsBand: flat(document.querySelector(".runs-summary-band")?.innerText),
        rows: Array.from(document.querySelectorAll("tr.runs-tr")).map((tr) => flat(tr.innerText).slice(0, 90)),
        windowOptions: Array.from(document.querySelectorAll('select[aria-label="Time window"] option')).map((o) => o.textContent),
      };
    });
    await lib.snap(page, record, dir, `${label}-f-runs-page`, "clicked Runs in the sidebar");
    out.steps.f_runsPage = { ...runsPage, api: (await N.apiSnapshot(instance)).runsDefault24h };
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e).slice(0, 1500);
    await lib.snap(page, record, dir, `${label}-error`, "script failed here").catch(() => {});
  }
  out.dialogs = p.dialogs;
  out.httpFailures = record.failed;
  out.consoleErrors = record.consoleErrors;
  await p.close();
  lib.writeResult(path.join(dir, `readonly-${label}.json`), out);
  console.log(JSON.stringify({ b: out.steps.b_assistant, c: out.steps.c_liveBadge, d: out.steps.d_inboxUnread, e: out.steps.e_settings, f: out.steps.f_runsPage, error: out.error }, null, 1));
  console.log(`evidence: ${path.join(dir, `readonly-${label}.json`)}`);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
