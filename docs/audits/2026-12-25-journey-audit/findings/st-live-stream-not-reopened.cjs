#!/usr/bin/env node
// Finding check: a tab that met the dashboard while the bridge was away never
// opens its live stream again. The top bar keeps "Live stream offline" beside
// "Connected", and what arrives only over that stream (a run's "Done") does not
// arrive in that tab.
//
//   node st-live-stream-not-reopened.cjs <instance> <dashboard-url>
//
// Starting state (made here with the harness): bridge stopped. A fresh desktop
// profile signs in (the order the README gives: dashboard first). The bridge is
// then started; the page is not reloaded. The check waits until the top bar
// says "Connected" and then 60 seconds more.
// The bridge is running when the check ends.
//
// Exit 1 while the tab holds no live stream at the end of the wait. Exit 0 when
// it has one. Exit 2 if the check could not run.
// (What this costs a first run is walked in journeys/states-y-run-after-late-bridge.cjs.)
const path = require("node:path");
const h = require("../journeys/states-lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node st-live-stream-not-reopened.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const instanceSh = path.join(h.HARNESS, "instance.sh");
  const dir = h.evidenceDir(instance, "checks");
  let code = 2;
  const s = await h.openCtx("desktop");
  const held = new Set();
  const asked = [];
  s.context.on("request", (r) => {
    if (r.resourceType() === "eventsource") asked.push({ status: "no answer" });
  });
  s.context.on("response", (r) => {
    if (r.request().resourceType() !== "eventsource") return;
    asked[asked.length - 1].status = r.status();
    if (r.status() === 200) held.add(r.request());
  });
  s.context.on("requestfinished", (r) => held.delete(r));
  s.context.on("requestfailed", (r) => held.delete(r));
  try {
    h.sh(instanceSh, ["stop-bridge", instance]);
    await h.signIn(s.page, base, instance);
    await h.settle(s.page, 4000);
    h.sh(instanceSh, ["restart-bridge", instance]);
    const t0 = Date.now();
    let connected = null;
    while (Date.now() - t0 < 90000 && connected === null) {
      const pill = await s.page.evaluate(() => document.querySelector(".identity-pill-host")?.textContent ?? "");
      if (pill === "Connected") connected = Math.round((Date.now() - t0) / 1000);
      else await s.page.waitForTimeout(1000);
    }
    if (connected === null) {
      console.log('check could not run: the top bar never said "Connected" within 90 s of the bridge starting');
    } else {
      await s.page.waitForTimeout(60000);
      const top = await s.page.evaluate(() => {
        const t = (document.querySelector(".app-header")?.innerText ?? "").replace(/\s+/g, " ");
        return { stream: /Live stream offline/.test(t) ? "Live stream offline" : /Listening for events/.test(t) ? "Listening for events…" : "(other)", pill: document.querySelector(".identity-pill")?.innerText.replace(/\s+/g, " ") ?? "" };
      });
      await s.page.screenshot({ path: path.join(dir, "live-stream-not-reopened-desktop.png") });
      console.log(
        `tab opened with the bridge stopped; bridge started; top bar said "Connected" after ${connected} s; 60 s later it reads "${top.stream}" beside "${top.pill}" · ` +
          `live streams held: ${held.size} · stream requests this tab made: ${asked.length} (${asked.map((a) => a.status).join(", ")})`,
      );
      code = held.size === 0 ? 1 : 0;
      console.log(code === 1 ? "PRESENT: the tab never asks for its live stream again" : "ABSENT");
    }
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 200)}`);
  } finally {
    await s.close().catch(() => {});
    if (!h.bridgeRunning(instance)) h.sh(instanceSh, ["restart-bridge", instance]);
  }
  process.exit(code);
})();
