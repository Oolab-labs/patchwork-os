#!/usr/bin/env node
// Numbers pass, flags 6 and 13: what each approvals number does when the one
// waiting request is decided on the Overview.
//
//   node numbers-7-decided.cjs <instance> <dashboard-url>
//
// Needs one request waiting (harness/seed.sh <instance> approval). The operator
// presses "Deny" in the attention pane and gives a reason; the page is then
// read every half second for 45 s. CHANGES THE INSTALL: the request is rejected.
// Writes decided.json and screenshots under $AUDIT_ROOT/evidence/numbers/<instance>/decided/.
const path = require("node:path");
const N = require("./numbers-lib.cjs");
const { lib } = N;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node numbers-7-decided.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = N.evidenceDir(instance, "decided");
  const out = { instance, startedAt: new Date().toISOString(), dialogs: [], series: [] };
  const profile = await lib.openProfile("desktop", { storage: { "patchwork.navMode": "advanced" } });
  const { page, record } = profile;
  page.on("dialog", (d) => {
    out.dialogs.push({ type: d.type(), message: d.message() });
    if (d.type() === "prompt") d.accept("numbers pass: the asking agent left an hour ago").catch(() => {});
    else d.accept().catch(() => {});
  });
  try {
    await lib.signIn(page, base, instance);
    await lib.settle(page, 8000);
    // wait until the sidebar badge has caught up, so that every number starts at 1
    for (let i = 0; i < 15; i++) {
      const s = await N.read(page);
      if (s.sidebar.approvalsBadge) break;
      await page.waitForTimeout(3000);
    }
    const before = await N.read(page);
    out.before = { statusline: before.statusline.approvals, vitals: before.vitals.approvals, morning: before.morning?.title, attention: before.attention.head, badge: before.sidebar.approvalsBadge?.text ?? null, bell: before.header.bellTitle, api: (await N.bridge(instance, "GET", "/approvals")).length };
    if (out.before.api !== 1) throw new Error(`expected one waiting request, the bridge has ${out.before.api}`);
    await lib.snap(page, record, dir, "0-before", "one request waiting");
    const t0 = Date.now();
    await page.locator('section[aria-label="Needs your attention"]').getByRole("button", { name: "Deny" }).first().click();
    let shot = false;
    while (Date.now() - t0 < 45000) {
      const s = await N.read(page);
      out.series.push({ t: (Date.now() - t0) / 1000, statusline: s.statusline.approvals, vitals: s.vitals.approvals, morning: s.morning?.title, items: s.attention.items, badge: s.sidebar.approvalsBadge?.text ?? "(none)", bell: s.header.bellTitle, bellDot: s.header.bellDot });
      if (!shot && Date.now() - t0 > 3000) {
        shot = true;
        await lib.snap(page, record, dir, "1-three-seconds-after", "3 s after Deny");
      }
      await page.waitForTimeout(500);
    }
    out.apiAfter = (await N.bridge(instance, "GET", "/approvals")).length;
    const firstAt = (key, pred) => out.series.find((p) => pred(p[key]))?.t ?? null;
    out.changedAt = {
      statusline: firstAt("statusline", (v) => v === 0),
      vitals: firstAt("vitals", (v) => /^0/.test(v || "")),
      morning: firstAt("morning", (v) => /You're clear —/.test(v || "")),
      badge: firstAt("badge", (v) => v === "(none)"),
      bell: firstAt("bell", (v) => /No pending/.test(v || "")),
    };
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e).slice(0, 900);
  }
  await profile.close();
  lib.writeResult(path.join(dir, "decided.json"), out);
  console.log(JSON.stringify({ before: out.before, dialogs: out.dialogs, changedAtSeconds: out.changedAt, apiAfter: out.apiAfter, last: out.series[out.series.length - 1], error: out.error }, null, 1));
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
