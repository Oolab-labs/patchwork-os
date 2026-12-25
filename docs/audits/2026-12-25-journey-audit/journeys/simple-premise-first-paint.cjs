#!/usr/bin/env node
// Journey: simple-premise-first-paint
//
// Question: what is on screen before the dashboard knows the person's mode,
// and for how long?
//
//   node simple-premise-first-paint.cjs <instance> <dashboard-url>
//
// A. The page as the server sends it, fetched with the signed-in browser's own
//    cookies and no scripts run: how many menu links are in it, what the mode
//    control reads, whether the "Bridge offline" banner is in it.
// B. In the browser, for a profile that is in Simple by default: a per-frame
//    record of the menu during a full page load, at normal speed and with the
//    processor slowed four times (Chrome's own throttle, through a CDP
//    session). The time the wrong menu is on screen is counted from the first
//    paint with content to the frame in which the menu changes.
// C. One load at four-times slowdown recorded as a screencast, so the frames
//    themselves can be looked at.
// Writes first-paint.json and frames under
// $AUDIT_ROOT/evidence/simple-premise/first-paint/.
const fs = require("node:fs");
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

// Runs in the page before any of its own scripts: one sample per frame.
function sampler() {
  const log = [];
  let last = "";
  const paint = {};
  window.__sp = { log, paint, origin: performance.timeOrigin };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) paint[e.name] = e.startTime;
    }).observe({ type: "paint", buffered: true });
  } catch {
    /* no paint timing */
  }
  const tick = () => {
    const links = document.querySelectorAll("aside.app-sidebar a.app-nav-link").length;
    const control = document.querySelector("button.nav-mode-toggle");
    const banner = !!document.querySelector("button.bridge-offline-dismiss");
    const pill = document.querySelector(".identity-pill-host");
    const key = `${links}|${control ? control.textContent : ""}|${banner}|${pill ? pill.textContent : ""}`;
    if (key !== last) {
      last = key;
      log.push({ t: performance.now(), links, control: control ? control.textContent : null, banner, pill: pill ? pill.textContent : null });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};

function reduce(sample) {
  const { log, paint } = sample;
  const fcp = paint["first-contentful-paint"] ?? paint["first-paint"] ?? null;
  const firstMenu = log.find((e) => e.links > 0);
  const settled = log[log.length - 1];
  const wrongStart = log.find((e) => e.links > 0 && e.links !== settled.links);
  const swap = wrongStart ? log.find((e) => e.t > wrongStart.t && e.links === settled.links) : null;
  const bannerOn = log.find((e) => e.banner);
  const bannerOff = bannerOn ? log.find((e) => e.t > bannerOn.t && !e.banner) : null;
  const from = (t) => Math.max(t, fcp ?? t);
  return {
    firstContentfulPaintMs: fcp === null ? null : Math.round(fcp),
    menuLinksAtFirstPaint: firstMenu ? firstMenu.links : null,
    controlAtFirstPaint: firstMenu ? firstMenu.control : null,
    menuLinksSettled: settled.links,
    controlSettled: settled.control,
    wrongMenuOnScreenMs: wrongStart && swap ? Math.max(0, Math.round(swap.t - from(wrongStart.t))) : 0,
    menuChangedAtMs: swap ? Math.round(swap.t) : null,
    bannerAtFirstPaint: !!bannerOn && bannerOn.t <= (firstMenu ? firstMenu.t : Infinity) + 1,
    bannerOnScreenMs: bannerOn ? Math.max(0, Math.round((bannerOff ? bannerOff.t : settled.t) - from(bannerOn.t))) : 0,
    bannerStillThereAtEnd: !!bannerOn && !bannerOff,
    pillAtFirstPaint: firstMenu ? firstMenu.pill : null,
    pillSettled: settled.pill,
  };
}

async function timedLoad(context, url, rate) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await page.goto(url, { waitUntil: "load" });
  // Wait for the menu to stop changing, and for the first status answer.
  await sp.waitForMenu(page);
  await page.waitForFunction(() => !document.querySelector("button.bridge-offline-dismiss"), null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(400);
  const sample = await page.evaluate(() => ({ log: window.__sp.log, paint: window.__sp.paint, at: location.pathname, sw: !!navigator.serviceWorker?.controller }));
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.close();
  return { url: sample.at, serviceWorker: sample.sw, ...reduce(sample), samples: sample.log.map((e) => ({ ...e, t: Math.round(e.t) })) };
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("first-paint");
  const out = { journey: "simple-premise-first-paint", instance, base, at: new Date().toISOString() };

  // A profile that the dashboard has put in Simple by default.
  const prof = await sp.openProfile("desktop");
  const { page, context } = prof;
  await sp.signIn(page, base, instance);
  await sp.waitForMenu(page);
  await sp.settle(page);
  out.profile = await sp.modeState(page);
  const menu = await sp.readMenu(page, base);
  out.machine = await page.evaluate(() => ({ processors: navigator.hardwareConcurrency, userAgent: navigator.userAgent }));
  // Other audit work shares this machine; the load says how noisy the timings are.
  out.machine.loadAverageAtStart = require("node:os").loadavg().map((x) => Math.round(x * 100) / 100);

  // ---- A: the server's HTML ----------------------------------------------
  out.serverHtml = [];
  const basePathname = new URL(base).pathname;
  for (const item of menu) {
    const url = `${base}${item.path === "/" ? "" : item.path}`;
    const r = await context.request.get(url, { headers: { accept: "text/html", referer: `${base}/inbox` }, maxRedirects: 0 });
    const html = await r.text();
    const links = [...html.matchAll(/<a[^>]*class="app-nav-link[^"]*"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1].replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    const control = /<button[^>]*class="nav-mode-toggle"[^>]*>([\s\S]*?)<\/button>/.exec(html);
    const sections = [...html.matchAll(/class="app-nav-section-label"[^>]*>([^<]*)</g)].map((m) => m[1]);
    out.serverHtml.push({
      page: item.label,
      url: new URL(url).pathname,
      status: r.status(),
      bytes: html.length,
      menuLinksInHtml: links.length,
      menuLabelsInHtml: links,
      sectionHeadingsInHtml: sections,
      modeControlReads: control ? control[1].replace(/<[^>]+>/g, "").trim() : null,
      bridgeOfflineBannerInHtml: html.includes("bridge-offline-dismiss"),
      pillReads: (/class="identity-pill-host"[^>]*>([^<]*)</.exec(html) ?? [])[1] ?? null,
      commandInHtml: (/patchwork start --port[^<]*/.exec(html.replace(/<!-- -->/g, "")) ?? [])[0] ?? null,
    });
  }
  const bare = await context.request.get(base, { headers: { accept: "text/html" }, maxRedirects: 0 });
  out.addressWithoutReferer = { status: bare.status(), location: bare.headers().location ?? null };
  if (out.serverHtml[0]) fs.writeFileSync(path.join(dir, "server-html-inbox.html"), await (await context.request.get(`${base}/inbox`, { headers: { accept: "text/html" } })).text());
  await page.close();

  // ---- B: per-frame record ------------------------------------------------
  await context.addInitScript(sampler);
  const inbox = menu.find((m) => m.path === "/inbox");
  const targets = [
    { name: "the dashboard address (lands wherever the dashboard sends a Simple browser)", url: base },
    { name: `"${inbox.label}" opened by its address`, url: `${base}${inbox.path}` },
  ];
  out.timed = [];
  for (const target of targets) {
    for (const rate of [1, 4]) {
      const runs = [];
      for (let i = 0; i < 5; i++) runs.push(await timedLoad(context, target.url, rate));
      out.timed.push({
        size: "desktop",
        target: target.name,
        landedOn: runs[0].url,
        processorSlowdown: rate,
        runs: runs.map(({ samples, ...r }) => r),
        firstRunSamples: runs[0].samples,
        medianWrongMenuMs: median(runs.map((r) => r.wrongMenuOnScreenMs)),
        rangeWrongMenuMs: [Math.min(...runs.map((r) => r.wrongMenuOnScreenMs)), Math.max(...runs.map((r) => r.wrongMenuOnScreenMs))],
        medianBannerMs: median(runs.map((r) => r.bannerOnScreenMs)),
        rangeBannerMs: [Math.min(...runs.map((r) => r.bannerOnScreenMs)), Math.max(...runs.map((r) => r.bannerOnScreenMs))],
        medianFirstContentfulPaintMs: median(runs.map((r) => r.firstContentfulPaintMs ?? 0)),
      });
    }
  }
  out.profileAfterTimedLoads = await (async () => {
    const p = await context.newPage();
    await p.goto(`${base}${inbox.path}`, { waitUntil: "domcontentloaded" });
    await sp.waitForMenu(p);
    const m = await sp.modeState(p);
    await p.close();
    return { control: m.toggleText, menuItems: m.menuLinks, storageKeys: m.storageKeys };
  })();

  // ---- C: screencast of one slowed load ----------------------------------
  {
    const p = await context.newPage();
    const cdp = await context.newCDPSession(p);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const frames = [];
    cdp.on("Page.screencastFrame", (f) => {
      frames.push({ epochMs: f.metadata.timestamp * 1000, data: f.data });
      cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
    await p.goto(`${base}${inbox.path}`, { waitUntil: "load" });
    await sp.waitForMenu(p);
    await p.waitForFunction(() => !document.querySelector("button.bridge-offline-dismiss"), null, { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(800);
    await cdp.send("Page.stopScreencast");
    const sample = await p.evaluate(() => ({ log: window.__sp.log, paint: window.__sp.paint, origin: window.__sp.origin }));
    const red = reduce(sample);
    const settled = sample.log[sample.log.length - 1];
    const wrong = sample.log.find((e) => e.links > 0 && e.links !== settled.links);
    const swap = wrong ? sample.log.find((e) => e.t > wrong.t && e.links === settled.links) : null;
    const saved = [];
    if (wrong && swap) {
      const a = sample.origin + Math.max(wrong.t, sample.paint["first-contentful-paint"] ?? wrong.t);
      const b = sample.origin + swap.t;
      const during = frames.filter((f) => f.epochMs >= a && f.epochMs < b);
      const after = frames.filter((f) => f.epochMs >= b);
      const pick = [];
      if (during.length) pick.push(["wrong-menu-first", during[0]], ["wrong-menu-last", during[during.length - 1]]);
      if (after.length) pick.push(["after-menu-changed", after[0]], ["settled", after[after.length - 1]]);
      for (const [name, f] of pick) {
        const file = path.join(dir, `screencast-4x-${name}.png`);
        fs.writeFileSync(file, Buffer.from(f.data, "base64"));
        saved.push({ name, file, msAfterNavigationStart: Math.round(f.epochMs - sample.origin) });
      }
      out.screencast = { page: inbox.label, processorSlowdown: 4, framesCaptured: frames.length, framesShowingWrongMenu: during.length, ...red, saved };
    } else {
      out.screencast = { page: inbox.label, processorSlowdown: 4, framesCaptured: frames.length, note: "the menu did not change during this load", ...red };
    }
    await p.close();
  }
  await prof.close();

  // ---- phone: the menu is behind a button; what else is painted early? ---
  {
    const ph = await sp.openProfile("phone");
    await sp.signIn(ph.page, base, instance);
    await sp.waitForMenu(ph.page);
    await sp.settle(ph.page);
    await ph.page.close();
    await ph.context.addInitScript(sampler);
    for (const rate of [1, 4]) {
      const runs = [];
      for (let i = 0; i < 3; i++) runs.push(await timedLoad(ph.context, base, rate));
      out.timed.push({
        size: "phone",
        target: "the dashboard address",
        landedOn: runs[0].url,
        processorSlowdown: rate,
        note: "at this size the menu is in a drawer and the mode control is hidden, so the wrong menu is in the page but not on screen unless the drawer is open",
        wrongMenuVisibleToPerson: false,
        medianFirstContentfulPaintMs: median(runs.map((r) => r.firstContentfulPaintMs ?? 0)),
        runs: runs.map(({ samples, ...r }) => r),
        medianWrongMenuMs: median(runs.map((r) => r.wrongMenuOnScreenMs)),
        medianBannerMs: median(runs.map((r) => r.bannerOnScreenMs)),
        rangeBannerMs: [Math.min(...runs.map((r) => r.bannerOnScreenMs)), Math.max(...runs.map((r) => r.bannerOnScreenMs))],
      });
    }
    await ph.close();
  }

  sp.writeResult(path.join(dir, "first-paint.json"), out);
  console.log(`server HTML: ${out.serverHtml.map((h) => `${h.page} ${h.menuLinksInHtml} links, control "${h.modeControlReads}", offline banner ${h.bridgeOfflineBannerInHtml}`).join(" | ")}`);
  console.log(`address without a referer: ${out.addressWithoutReferer.status} → ${out.addressWithoutReferer.location}`);
  for (const t of out.timed) {
    const menu =
      t.size === "phone"
        ? `wrong menu in the page for a median ${t.medianWrongMenuMs} ms but behind the drawer button, not on screen`
        : `wrong menu on screen median ${t.medianWrongMenuMs} ms (range ${t.rangeWrongMenuMs.join("–")})`;
    console.log(`${t.size} ${t.processorSlowdown}x, ${t.landedOn}: ${menu}; "Bridge offline" banner on screen median ${t.medianBannerMs} ms (range ${t.rangeBannerMs.join("–")}); first paint median ${t.medianFirstContentfulPaintMs ?? "n/a"} ms`);
  }
  if (out.screencast) console.log(`screencast: ${out.screencast.framesShowingWrongMenu ?? 0} of ${out.screencast.framesCaptured} frames show the wrong menu; saved ${(out.screencast.saved ?? []).map((s) => path.basename(s.file)).join(", ")}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
