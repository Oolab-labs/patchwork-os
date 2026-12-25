#!/usr/bin/env node
// A consequence of state 1 for journey 2: the dashboard was opened BEFORE the
// bridge was running (the order the README gives), the bridge is then started,
// and the person runs a recipe in that same tab without reloading it.
//
//   node states-y-run-after-late-bridge.cjs <instance> <dashboard-url>
//
// Two fresh desktop profiles, same recipe (daily-status), same presses
// (Automations -> "Run" on the card -> "Run recipe"), the screen watched for
// 45 seconds after each:
//   A  control: the tab is opened while the bridge is running;
//   B  the tab is opened and signed in while the bridge is stopped; the bridge
//      is started with the harness; the script waits, without reloading, until
//      the top bar says "Connected", then runs the recipe.
// Recorded for each: whether the tab holds a live event stream, what the top
// bar says, and when the words that say "started" and "finished" appear.
// The bridge is left running. Each walk adds two rows to the run list.
// Output: $AUDIT_ROOT/evidence/states/<instance>/y-run-after-late-bridge/.
const path = require("node:path");
const h = require("./states-lib.cjs");
const J = require("./j2-simple-lib.cjs");

const SLUG = "daily-status";

async function runOnce(s, base, dir, tag) {
  const { page } = s;
  const how = await h.pressMenu(s, "/recipes");
  const card = page.locator(`[data-recipe-row="${SLUG}"]`).first();
  await card.waitFor({ state: "visible", timeout: 20000 });
  const top = await page.evaluate(() => (document.querySelector(".app-header")?.innerText ?? "").replace(/\s+/g, " "));
  await card.getByRole("button", { name: "Run" }).click();
  await page.waitForTimeout(600);
  const confirm = page.getByRole("button", { name: "Run recipe" });
  let t0 = Date.now();
  if (await confirm.count()) {
    await confirm.click();
    t0 = Date.now();
  }
  const changes = await J.watch(page, { slug: SLUG, seconds: 45, t0, dir, label: tag, size: "desktop" });
  const sig = J.signals(changes);
  await page.screenshot({ path: path.join(dir, `${tag}-45s-after-run-desktop.png`) });
  const cardNow = await card.innerText().then((t) => t.replace(/\s+/g, " ")).catch(() => "");
  return { how, topBarBeforeRun: top, started: sig.started ?? null, finished: sig.finished ?? null, startedToast: sig.startedToast ?? null, cardAfter45s: cardNow.slice(0, 200) };
}

function watchStreams(s) {
  const held = new Set();
  const tries = [];
  s.context.on("request", (r) => {
    if (r.resourceType() === "eventsource") tries.push({ at: new Date().toISOString(), path: new URL(r.url()).pathname });
  });
  s.context.on("response", (r) => {
    if (r.request().resourceType() !== "eventsource") return;
    tries[tries.length - 1].status = r.status();
    if (r.status() === 200) held.add(r.request());
  });
  s.context.on("requestfinished", (r) => held.delete(r));
  s.context.on("requestfailed", (r) => held.delete(r));
  return { held, tries };
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node states-y-run-after-late-bridge.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  const dir = h.evidenceDir(instance, "y-run-after-late-bridge");
  const instanceSh = path.join(h.HARNESS, "instance.sh");
  const record = { instance, base, at: new Date().toISOString() };
  const doneRuns = () => (h.bridge(instance, "GET", "/runs").runs ?? []).filter((r) => r.recipeName === SLUG && r.status === "done").length;

  // A — control.
  if (!h.bridgeRunning(instance)) h.sh(instanceSh, ["restart-bridge", instance]);
  await h.sleep(8000);
  const a = await h.openCtx("desktop");
  const aStreams = watchStreams(a);
  await h.signIn(a.page, base, instance);
  await h.settle(a.page, 4000);
  const before = doneRuns();
  record.A = { liveStreamsHeld: aStreams.held.size, ...(await runOnce(a, base, dir, "A-control")), streamRequests: aStreams.tries };
  record.A.bridgeFinishedRuns = doneRuns() - before;
  await a.close();

  // B — the dashboard first, the bridge afterwards.
  h.sh(instanceSh, ["stop-bridge", instance]);
  const b = await h.openCtx("desktop");
  const bStreams = watchStreams(b);
  await h.signIn(b.page, base, instance);
  await h.settle(b.page, 5000);
  await b.page.screenshot({ path: path.join(dir, "B-1-opened-with-bridge-stopped-desktop.png") });
  h.sh(instanceSh, ["restart-bridge", instance]);
  const t0 = Date.now();
  let connectedAfter = null;
  while (Date.now() - t0 < 90000) {
    const pill = await b.page.evaluate(() => document.querySelector(".identity-pill-host")?.textContent ?? "");
    if (pill === "Connected") {
      connectedAfter = Math.round((Date.now() - t0) / 1000);
      break;
    }
    await b.page.waitForTimeout(1000);
  }
  await b.page.waitForTimeout(20000);
  await b.page.screenshot({ path: path.join(dir, "B-2-bridge-started-connected-desktop.png") });
  const before2 = doneRuns();
  record.B = {
    topBarSaidConnectedAfterSeconds: connectedAfter,
    liveStreamsHeld: bStreams.held.size,
    ...(await runOnce(b, base, dir, "B-late-bridge")),
    streamRequests: bStreams.tries,
  };
  record.B.bridgeFinishedRuns = doneRuns() - before2;
  await b.close();

  h.writeResult(path.join(dir, "run-after-late-bridge.json"), record);
  for (const k of ["A", "B"]) {
    const r = record[k];
    console.log(
      `${k}: live streams held ${r.liveStreamsHeld}; top bar "${r.topBarBeforeRun.replace(/^.*?⌘K /, "").slice(0, 70)}"; ` +
        `started: ${r.started ? `${r.started.ms} ms, ${r.started.where}: "${r.started.text.slice(0, 60)}"` : "nothing"}; ` +
        `finished: ${r.finished ? `${r.finished.ms} ms, ${r.finished.where}: "${r.finished.text.slice(0, 70)}"` : "NOTHING IN 45 s"}; ` +
        `bridge finished ${r.bridgeFinishedRuns} run(s) of ${SLUG}; card after 45 s: "${r.cardAfter45s.slice(0, 90)}"`,
    );
  }
  console.log(`B: the top bar said "Connected" ${record.B.topBarSaidConnectedAfterSeconds} s after the bridge started; stream requests: ${JSON.stringify(record.B.streamRequests)}`);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
