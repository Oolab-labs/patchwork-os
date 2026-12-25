#!/usr/bin/env node
// Finding check: on the request's own page (/approvals/<id>), one click on
// "Approve" runs an irreversible action. The queue page locks Approve until
// the parameters are opened and then asks "This cannot be undone"; this page
// does neither, and does not say the action cannot be undone.
//
//   node j3a-request-page-one-click-approve.cjs <instance> <dashboard-url>
//
// Exits 1 while the problem is present, 0 when absent, 2 if it could not run.
// The page is reached the way the screen offers while a request is pending:
// Sessions > the session card > Open detail > the row under Pending approvals.
// Any dialog is CANCELLED, as a careful person would, so a guarded page leaves
// the request waiting; it is then rejected on the queue page.
const c = require("../journeys/j3-advanced-_common.cjs");

c.runCheck("j3a-request-page-one-click-approve", async ({ instance, page, record }) => {
  let cancel = true;
  c.onDialogs(page, record, (d) => (cancel ? { accept: false } : d.type === "prompt" ? { accept: true, text: "check finished" } : { accept: true }));
  if (c.pendingFromBridge(instance).length > 0) throw new Error("a request is already waiting; decide it first");
  const seeded = c.seedApproval(instance);
  const req = seeded.request;
  if (!req) throw new Error("seeding produced no held request");
  const irreversible = req.actionClass && req.actionClass.reversibility === "irreversible";
  await page.locator("aside.app-sidebar a.app-nav-link", { hasText: /^\s*Sessions/ }).click();
  await c.lib.settle(page);
  await page.locator("main").getByText(req.sessionId.slice(0, 8)).first().click();
  await page.getByRole("link", { name: /Open detail/ }).click();
  await c.lib.settle(page);
  await page.locator(`main a[href*="${req.callId}"]`).first().click();
  await page.waitForURL(new RegExp(`/approvals/${req.callId}`), { timeout: 15000 });
  await c.lib.settle(page);
  const text = await page.locator("main").innerText();
  const saysCannotBeUndone = /irreversib|cannot be undone|can't be undone|permanent/i.test(text);
  const approve = page.locator("button.detail-approve-cta");
  const lockedAtFirst = await approve.isDisabled();
  if (!lockedAtFirst) await approve.click();
  await page.waitForTimeout(3000);
  const stillWaiting = c.pendingFromBridge(instance).some((a) => a.callId === req.callId);
  const dialogs = record.dialogs.length;
  const present = !stillWaiting && dialogs === 0 && !lockedAtFirst;
  if (stillWaiting) {
    cancel = false;
    await c.rejectOnQueue(page, record, "check finished");
  }
  return {
    present,
    bridgeClassedItIrreversible: irreversible,
    saysCannotBeUndone,
    dialogs,
    fileStillExists: c.draftExists(instance),
    saw: present
      ? `one click on "✓ Approve" on the request's own page ran ${req.toolName} on ${req.params.filePath}: ${dialogs} dialogs, no lock; the page ${saysCannotBeUndone ? "did" : "did not"} say it cannot be undone; file still exists: ${c.draftExists(instance)}`
      : `the request's own page did not approve on one click (locked at first: ${lockedAtFirst}; dialogs raised: ${dialogs}); request left waiting was rejected on the queue page`,
  };
});
