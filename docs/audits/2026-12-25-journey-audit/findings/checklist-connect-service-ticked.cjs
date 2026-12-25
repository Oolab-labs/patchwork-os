#!/usr/bin/env node
// The "Get started" list ticks "Connect a service" on an install with none.
//
//   node checklist-connect-service-ticked.cjs <instance> <dashboard-url>
//
// Exit 1 while the step is shown done and the bridge reports no connected
// service; 0 otherwise. Exit 2 if the list is not on screen (dismissed, or
// every step is done).
const lib = require("../harness/lib.cjs");

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node checklist-connect-service-ticked.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const listed = JSON.parse(lib.harness("bridge.sh", [instance, "GET", "/connections"]));
  const services = Array.isArray(listed) ? listed : (listed.connectors ?? []);
  const connected = services.filter((s) => s.status === "connected" || s.connected === true).length;

  const p = await lib.openProfile("desktop");
  await lib.signIn(p.page, base, instance);
  await p.page.goto(base, { waitUntil: "domcontentloaded" });
  await lib.settle(p.page, 3000);
  const steps = await p.page.evaluate(() =>
    [...document.querySelectorAll(".first-run-step")].map((li) => ({
      state: li.getAttribute("data-state"),
      label: li.querySelector(".first-run-step-label")?.textContent?.trim() ?? "",
    })),
  );
  const dir = lib.evidenceDir();
  if (dir) await lib.snap(p.page, p.record, dir, "j1-11-get-started-list", "Overview, connected, fresh install");
  await p.close();
  if (steps.length === 0) {
    console.log("the Get started list is not on screen");
    process.exit(2);
  }
  const step = steps.find((s) => /connect a service/i.test(s.label));
  console.log(`bridge lists ${services.length} services, ${connected} connected · list shows "Connect a service" as: ${step?.state}`);
  const present = step?.state === "done" && connected === 0;
  console.log(present ? "PRESENT: the step is ticked with nothing connected" : "ABSENT");
  process.exit(present ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
