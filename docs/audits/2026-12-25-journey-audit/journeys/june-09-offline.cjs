#!/usr/bin/env node
// June item J-07: the banner shown when the bridge cannot be reached is
// announced politely (role="status") while the kill-switch banner is an alert.
//
//   node june-09-offline.cjs <instance> <dashboard-url>
//
// This STOPS the instance's bridge with the harness, watches the open page, and
// starts the bridge again. Requests that agents were waiting on do not survive
// that; run it last, and re-seed afterwards if a waiting request is needed.
const J = require("./june-lib.cjs");
const { lib } = J;

const banner = (page) =>
  page.evaluate(() => {
    const main = document.querySelector("main#main-content") || document.querySelector("main");
    const el = [...main.querySelectorAll("[role='status'], [role='alert']")].find((e) => /offline/i.test(e.innerText) && e.querySelector("code"));
    if (!el) return null;
    const cs = getComputedStyle(el);
    const btn = el.querySelector("button");
    const r = el.getBoundingClientRect();
    return {
      role: el.getAttribute("role"),
      ariaLive: el.getAttribute("aria-live"),
      text: el.innerText.replace(/\s+/g, " ").trim(),
      command: (el.querySelector("code") || {}).innerText,
      button: btn && { text: btn.innerText.trim(), ariaLabel: btn.getAttribute("aria-label") },
      background: cs.backgroundColor,
      top: Math.round(r.top),
      height: Math.round(r.height),
      firstInMain: main.firstElementChild === el || main.firstElementChild.contains(el),
    };
  });

(async () => {
  const { instance, base } = J.args("june-09-offline.cjs");
  const c = J.collector(instance, "june-09-offline");
  const waitingBefore = J.pending(instance).length;
  const p = await J.open(c, instance, base, "desktop", "advanced");
  const { page, record } = p;
  await lib.snap(page, record, c.dir, "01-before", "signed in, bridge running");
  const realPort = JSON.parse(lib.harness("instance.sh", ["info", instance])).bridgePort;

  let seen = null;
  let appearedMs = null;
  let restartedPort = null;
  try {
    const t0 = Date.now(); // the harness call below returns about 2 s after it has ended the bridge
    lib.harness("instance.sh", ["stop-bridge", instance]);
    c.data.stopCallMs = Date.now() - t0;
    while (Date.now() - t0 < 90000) {
      seen = await banner(page);
      if (seen) {
        appearedMs = Date.now() - t0;
        break;
      }
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(1500);
    seen = (await banner(page)) || seen;
    await lib.snap(page, record, c.dir, "02-bridge-stopped", "the bridge was stopped with the harness; the page was left alone");
    c.data.whileOffline = await page.evaluate(() => ({
      alerts: [...document.querySelectorAll("[role='alert']")].filter((e) => e.checkVisibility()).map((e) => e.innerText.replace(/\s+/g, " ").slice(0, 100)),
      statuses: [...document.querySelectorAll("[role='status']")].filter((e) => e.checkVisibility()).map((e) => `${e.getAttribute("aria-label") || ""}: ${e.innerText.replace(/\s+/g, " ").slice(0, 80)}`),
      topRight: [...document.querySelectorAll(".app-header-right *")].filter((e) => e.children.length === 0 && /Connected|Disconnected|offline/i.test(e.innerText || "")).map((e) => e.innerText.trim()),
    }));
  } finally {
    const info = JSON.parse(lib.harness("instance.sh", ["restart-bridge", instance]));
    restartedPort = info.bridgePort;
  }
  const t1 = Date.now();
  let goneMs = null;
  while (Date.now() - t1 < 90000) {
    if (!(await banner(page))) {
      goneMs = Date.now() - t1;
      break;
    }
    await page.waitForTimeout(500);
  }
  await lib.settle(page, 1500);
  await lib.snap(page, record, c.dir, "03-bridge-back", "the bridge was started again; the page was left alone");
  await p.close();

  c.item(
    "J-07",
    !seen ? "not observable" : seen.role === "status" ? "still present" : "fixed",
    seen
      ? `Within ${Math.round(appearedMs / 100) / 10} s of asking the harness to stop the bridge (the stop itself took ${Math.round(c.data.stopCallMs / 100) / 10} s), a banner at the top of the page reads "${seen.text}" with role="${seen.role}" aria-live="${seen.ariaLive}" (a polite announcement, not an alert). It names the command "${seen.command}" while this bridge was on port ${realPort}. After the bridge came back (port ${restartedPort}) the banner left by itself in ${goneMs === null ? "more than 90" : Math.round(goneMs / 100) / 10} s.`
      : "No offline banner appeared within 90 s of the bridge stopping.",
    { banner: seen, appearedMs, goneMs, realPort, restartedPort, whileOffline: c.data.whileOffline },
  );
  const waitingAfter = J.pending(instance).length;
  c.note(`Requests waiting before the bridge was stopped: ${waitingBefore}; after it was started again: ${waitingAfter}.`);
  c.save();
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
