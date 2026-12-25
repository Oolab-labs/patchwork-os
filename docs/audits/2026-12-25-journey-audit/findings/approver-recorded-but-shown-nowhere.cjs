#!/usr/bin/env node
// A named member approves a request. The ledger records who. No page does.
//
// Needs an instance that has a member with a login: run
// `harness/member-login.sh <instance>` first.
//
//   node approver-recorded-but-shown-nowhere.cjs <instance> <dashboard-url>
//
// Exit 1 while the approval log names the approver and none of the pages an
// operator would open shows that name; 0 once a page does. Exit 2 if the
// ledger did not record the approver (then there is nothing to show).
const fs = require("node:fs");
const path = require("node:path");
const lib = require("../harness/lib.cjs");

const NAME = /Dana Reviewer|\bdana\b/i;

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node approver-recorded-but-shown-nowhere.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const password = fs.readFileSync(path.join(lib.auditRoot(), "work", "member-password"), "utf8").trim();
  const p = await lib.openProfile("desktop", { storage: { "patchwork.navMode": "advanced" } });
  const { page, record } = p;
  page.on("dialog", (d) => d.accept());
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.getByLabel(/member/i).first().fill("dana");
  await page.getByLabel(/password/i).last().fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 });

  lib.harness("seed.sh", [instance, "approval"]);
  await page.goto(`${base}/approvals`, { waitUntil: "domcontentloaded" });
  await lib.settle(page, 3000);
  await page.getByText("Full params").first().click();
  await page.getByRole("button", { name: /^Approve/ }).first().click();
  await page.waitForTimeout(3500);

  const log = fs
    .readFileSync(path.join(lib.homeDir(instance), ".patchwork", "approval_log.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const decided = log.filter((r) => r.kind === "decision").pop();
  const recorded = log.some((r) => r.kind === "attribution" && r.callId === decided?.callId && r.actor?.id === "dana");

  const shownOn = [];
  const pages = [
    ["the request's own page", `/approvals/${decided?.callId}`],
    ["Approvals", "/approvals"],
    ["Live", "/activity"],
    ["Traces", "/traces"],
    ["Knowledge", "/decisions"],
    ["Approval Insights", "/insights"],
    ["Overview", "/"],
  ];
  for (const [label, route] of pages) {
    await page.goto(base + route, { waitUntil: "domcontentloaded" });
    await lib.settle(page, 2000);
    const text = await page.evaluate(() => document.querySelector("main")?.innerText ?? "");
    if (NAME.test(text)) shownOn.push(label);
    if (label === "the request's own page" && lib.evidenceDir()) {
      await lib.snap(page, record, lib.evidenceDir(), "decided-request-page-named-member", "the decided request's own page, signed in as the approver");
    }
  }
  await p.close();
  console.log(`ledger names the approver: ${recorded} · pages that show the name: ${shownOn.length ? shownOn.join(", ") : "none of 7"}`);
  if (!recorded) process.exit(2);
  const present = shownOn.length === 0;
  console.log(present ? "PRESENT: the record exists and no page shows it" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
