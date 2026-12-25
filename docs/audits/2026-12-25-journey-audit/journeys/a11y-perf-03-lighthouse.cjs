#!/usr/bin/env node
// Lighthouse (performance, accessibility, best practices) on five journey
// screens, desktop and mobile presets, signed in.
//
//   node a11y-perf-03-lighthouse.cjs <instance> <dashboard-url> [runs=3] [page] [preset]
//
// Pages: sign-in, Overview, the automations list, the approvals queue (one
// request waiting), the runs list. Lighthouse loads each by its address in a
// fresh browser profile, which is what a first load in a new tab is.
//
// Signed in how: the session cookie is taken from a real sign-in through the
// form and put into the measuring browser's own cookie store before
// Lighthouse starts. It is never printed and never written to a report.
// Passing it as an extra request header instead (Lighthouse's
// --extra-headers) was tried first and does not measure the signed-in page:
// the dashboard writes a cookie of its own while loading, the browser then
// sends its own Cookie header, and every later request is answered 401 (the
// approvals queue then reads "Unreachable. /approvals 401"). Pass "header" as
// the sixth argument to reproduce that. The sign-in page is measured with no
// cookie.
//
// Each page and preset is measured `runs` times in a row, one at a time. The
// audit machine is shared with other audit work, so each run first waits for
// the 1-minute load average to drop under 1.5 (at most two minutes), and the
// load average and Lighthouse's own speed benchmark are recorded beside it.
//
// Writes, under evidence/a11y-perf/<instance>/03-lighthouse/:
//   <page>-<preset>-run<N>.json    the Lighthouse report (cookie removed)
//   <page>-<preset>-run<N>.jpg     the page as Lighthouse saw it at the end
//   lighthouse-summary.json, lighthouse-summary.md
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const ap = require("./a11y-perf-lib.cjs");

const tool = (rel) => import(pathToFileURL(path.join(ap.toolsDir(), rel)).href);

const PAGES = [
  { key: "sign-in", path: "/login", signedIn: false },
  { key: "overview", path: "", signedIn: true },
  { key: "automations", path: "/recipes", signedIn: true },
  { key: "approvals", path: "/approvals", signedIn: true },
  { key: "runs", path: "/runs", signedIn: true },
];
const PRESETS = ["desktop", "mobile"];

function chromePath() {
  const dir = "/opt/pw-browsers";
  const d = fs.readdirSync(dir).find((n) => /^chromium-\d+$/.test(n));
  if (!d) throw new Error("no chromium directory under /opt/pw-browsers");
  const p = path.join(dir, d, "chrome-linux64", "chrome");
  if (!fs.existsSync(p)) throw new Error(`no chrome executable at ${p}`);
  return p;
}

async function sessionCookies(instance, base) {
  const prof = await ap.openProfile("desktop");
  try {
    await ap.lib.signIn(prof.page, base, instance);
    const cookies = await prof.context.cookies(base);
    // Only the session cookie: a browser that has never opened the dashboard
    // has no menu cookie yet, and with one the server answers the dashboard
    // address with a redirect to Butler.
    const session = cookies.filter((c) => !c.name.startsWith("patchwork.navMode"));
    if (session.length === 0) throw new Error("sign-in set no session cookie");
    return session;
  } finally {
    await prof.close();
  }
}

function summarise(lhr) {
  const a = lhr.audits;
  const num = (id) => (a[id] && typeof a[id].numericValue === "number" ? Math.round(a[id].numericValue * 1000) / 1000 : null);
  const cat = (id) => (lhr.categories[id] && lhr.categories[id].score !== null ? Math.round(lhr.categories[id].score * 100) : null);
  const refs = (id) => (lhr.categories[id]?.auditRefs ?? []).map((r) => ({ id: r.id, weight: r.weight, group: r.group }));
  const failing = (catId) =>
    refs(catId)
      .map((r) => ({ ...r, audit: a[r.id] }))
      .filter((r) => r.audit && r.audit.score !== null && r.audit.score < 0.9 && r.audit.scoreDisplayMode !== "informative" && r.audit.scoreDisplayMode !== "notApplicable" && r.audit.scoreDisplayMode !== "manual")
      .map((r) => {
        const d = r.audit.details || {};
        const ms = r.audit.metricSavings || {};
        return {
          id: r.id,
          title: r.audit.title,
          score: r.audit.score,
          weight: r.weight,
          group: r.group,
          displayValue: r.audit.displayValue ?? null,
          numericValue: typeof r.audit.numericValue === "number" ? Math.round(r.audit.numericValue) : null,
          numericUnit: r.audit.numericUnit ?? null,
          savingsMs: d.overallSavingsMs ?? null,
          savingsBytes: d.overallSavingsBytes ?? null,
          metricSavings: Object.keys(ms).length ? ms : null,
          items: Array.isArray(d.items) ? d.items.length : null,
          firstItem: Array.isArray(d.items) && d.items[0]
            ? JSON.stringify(d.items[0], (k, v) => (typeof v === "string" && v.length > 160 ? `${v.slice(0, 160)}…` : v)).slice(0, 420)
            : null,
        };
      });
  const net = a["network-requests"]?.details?.items ?? [];
  const api = net.filter((r) => /\/api\//.test(r.url));
  return {
    requestedUrl: lhr.requestedUrl,
    finalUrl: lhr.finalDisplayedUrl,
    lighthouse: lhr.lighthouseVersion,
    userAgent: lhr.environment?.hostUserAgent ?? null,
    benchmarkIndex: lhr.environment?.benchmarkIndex ?? null,
    formFactor: lhr.configSettings.formFactor,
    throttling: lhr.configSettings.throttling,
    throttlingMethod: lhr.configSettings.throttlingMethod,
    screen: lhr.configSettings.screenEmulation,
    runWarnings: lhr.runWarnings,
    runtimeError: lhr.runtimeError ?? null,
    scores: { performance: cat("performance"), accessibility: cat("accessibility"), bestPractices: cat("best-practices") },
    metrics: {
      fcpMs: num("first-contentful-paint"),
      lcpMs: num("largest-contentful-paint"),
      tbtMs: num("total-blocking-time"),
      cls: num("cumulative-layout-shift"),
      speedIndexMs: num("speed-index"),
      serverResponseMs: num("server-response-time"),
      totalBytes: num("total-byte-weight"),
      mainThreadMs: num("mainthread-work-breakdown"),
      bootupMs: num("bootup-time"),
      domSize: num("dom-size-insight") ?? num("dom-size"),
      requests: net.length,
      apiRequests: api.length,
      apiNot200: api.filter((r) => r.statusCode && r.statusCode !== 200).map((r) => `${r.statusCode} ${new URL(r.url).pathname}`).slice(0, 8),
    },
    failing: {
      performance: failing("performance"),
      accessibility: failing("accessibility"),
      bestPractices: failing("best-practices"),
    },
  };
}

const QUIET_LOAD = Number(process.env.QUIET_LOAD || 1.5);
const QUIET_WAIT_SECONDS = Number(process.env.QUIET_WAIT_SECONDS || 120);

async function quiet() {
  const t0 = Date.now();
  while ((ap.loadAverage()?.[0] ?? 0) >= QUIET_LOAD && Date.now() - t0 < QUIET_WAIT_SECONDS * 1000) {
    await new Promise((r) => setTimeout(r, 3000));
  }
  return Math.round((Date.now() - t0) / 1000);
}

function median(xs) {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  if (!s.length) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}
const range = (xs) => {
  const s = xs.filter((x) => typeof x === "number");
  return s.length ? [Math.min(...s), Math.max(...s)] : null;
};

(async () => {
  const { instance, base, rest } = ap.args();
  const runs = Number(rest[0] || 3);
  const pages = rest[1] && rest[1] !== "all" ? PAGES.filter((p) => p.key === rest[1]) : PAGES;
  const presets = rest[2] && rest[2] !== "all" ? [rest[2]] : PRESETS;
  const how = rest[3] === "header" ? "header" : "cookie-store";
  const dir = ap.evidenceDir(instance, how === "header" ? "03-lighthouse-extra-header" : "03-lighthouse");
  await ap.ensurePending(instance);

  const puppeteer = (await tool("puppeteer-core/lib/puppeteer/puppeteer-core.js")).default;
  const lighthouse = (await tool("lighthouse/core/index.js")).default;
  const desktopConfig = (await tool("lighthouse/core/config/desktop-config.js")).default;

  // Lighthouse and the browser keep their own settings out of the real home.
  const work = fs.mkdtempSync(path.join(ap.lib.auditRoot(), "work", "a11y-perf-lh-"));
  const cookies = await sessionCookies(instance, base);
  const chrome = chromePath();
  const all = [];
  try {
    for (const pg of pages) {
      for (const preset of presets) {
        for (let n = 1; n <= runs; n++) {
          const name = `${pg.key}-${preset}-run${n}`;
          // Other work on the machine distorts a timing. Wait for a quiet
          // minute (1-minute load average under QUIET_LOAD) before each run,
          // for at most QUIET_WAIT_SECONDS, and record the load either way.
          const waitedForQuiet = await quiet();
          const loadBefore = ap.loadAverage();
          const t0 = Date.now();
          const entry = { page: pg.key, preset, run: n, signedInBy: pg.signedIn ? how : "not signed in", loadBefore, waitedForQuietSeconds: waitedForQuiet };
          let browser;
          try {
            // A new browser for every run: empty cache, empty storage.
            browser = await puppeteer.launch({
              executablePath: chrome,
              headless: true,
              defaultViewport: null,
              userDataDir: fs.mkdtempSync(path.join(work, "profile-")),
              args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-component-update"],
            });
            const flags = {
              output: "json",
              logLevel: "error",
              onlyCategories: ["performance", "accessibility", "best-practices"],
            };
            if (pg.signedIn && how === "cookie-store") {
              await browser.setCookie(
                ...cookies.map((c) => ({
                  name: c.name,
                  value: c.value,
                  domain: c.domain,
                  path: c.path,
                  httpOnly: c.httpOnly,
                  secure: c.secure,
                  sameSite: c.sameSite,
                  ...(c.expires > 0 ? { expires: c.expires } : {}),
                })),
              );
            } else if (pg.signedIn) {
              flags.extraHeaders = { Cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") };
            }
            const page = await browser.newPage();
            const result = await lighthouse(`${base}${pg.path}`, flags, preset === "desktop" ? desktopConfig : undefined, page);
            let text = JSON.stringify(result.lhr);
            for (const c of cookies) text = text.split(c.value).join("<session cookie removed>");
            const lhr = JSON.parse(text);
            const shot = lhr.audits["final-screenshot"]?.details?.data;
            if (shot) fs.writeFileSync(path.join(dir, `${name}.jpg`), Buffer.from(shot.split(",")[1], "base64"));
            fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(lhr));
            Object.assign(entry, summarise(lhr));
            entry.pageAskedForReached =
              new URL(entry.finalUrl).pathname.replace(/\/$/, "") === new URL(`${base}${pg.path}`).pathname.replace(/\/$/, "");
          } catch (e) {
            entry.error = String(e).split("\n")[0].slice(0, 300);
          } finally {
            if (browser) await browser.close().catch(() => {});
          }
          entry.wallSeconds = Math.round((Date.now() - t0) / 100) / 10;
          entry.loadAfter = ap.loadAverage();
          all.push(entry);
          if (entry.error) {
            console.log(`${name}: FAILED ${entry.error}`);
            continue;
          }
          console.log(
            `${name}: perf ${entry.scores.performance} a11y ${entry.scores.accessibility} bp ${entry.scores.bestPractices} | FCP ${Math.round(entry.metrics.fcpMs)} LCP ${Math.round(entry.metrics.lcpMs)} TBT ${Math.round(entry.metrics.tbtMs)} CLS ${entry.metrics.cls} SI ${Math.round(entry.metrics.speedIndexMs)} | ${entry.wallSeconds}s wall, load ${loadBefore?.[0]} | final ${new URL(entry.finalUrl).pathname}, API answers not 200: ${entry.metrics.apiNot200.length}${entry.pageAskedForReached ? "" : "  [NOT THE PAGE ASKED FOR]"}`,
          );
        }
      }
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }

  // One row per page and preset: medians and ranges over the runs.
  const table = [];
  for (const pg of pages) {
    for (const preset of presets) {
      const rs = all.filter((e) => e.page === pg.key && e.preset === preset && e.scores);
      if (!rs.length) continue;
      const col = (f) => rs.map(f);
      table.push({
        page: pg.key,
        preset,
        runs: rs.length,
        performance: { median: median(col((e) => e.scores.performance)), range: range(col((e) => e.scores.performance)) },
        accessibility: { median: median(col((e) => e.scores.accessibility)), range: range(col((e) => e.scores.accessibility)) },
        bestPractices: { median: median(col((e) => e.scores.bestPractices)), range: range(col((e) => e.scores.bestPractices)) },
        fcpMs: { median: median(col((e) => e.metrics.fcpMs)), range: range(col((e) => e.metrics.fcpMs)) },
        lcpMs: { median: median(col((e) => e.metrics.lcpMs)), range: range(col((e) => e.metrics.lcpMs)) },
        tbtMs: { median: median(col((e) => e.metrics.tbtMs)), range: range(col((e) => e.metrics.tbtMs)) },
        cls: { median: median(col((e) => e.metrics.cls)), range: range(col((e) => e.metrics.cls)) },
        speedIndexMs: { median: median(col((e) => e.metrics.speedIndexMs)), range: range(col((e) => e.metrics.speedIndexMs)) },
        totalBytes: median(col((e) => e.metrics.totalBytes)),
        requests: median(col((e) => e.metrics.requests)),
        loadBefore: range(col((e) => e.loadBefore?.[0])),
        benchmarkIndex: range(col((e) => e.benchmarkIndex)),
      });
    }
  }
  const partial = pages.length < PAGES.length || presets.length < PRESETS.length;
  const summaryFile = path.join(dir, partial ? `lighthouse-summary-${pages.map((p) => p.key).join("+")}-${presets.join("+")}.json` : "lighthouse-summary.json");
  ap.lib.writeResult(summaryFile, { instance, base, at: new Date().toISOString(), runsPerCell: runs, chrome, table, runs: all });
  const r0 = (x) => (x === null || x === undefined ? "—" : Math.round(x));
  const md = [
    "| Page | Preset | Perf | A11y | Best pr. | FCP ms | LCP ms | TBT ms | CLS | Speed Index ms | Bytes | Load before |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...table.map(
      (t) =>
        `| ${t.page} | ${t.preset} | ${t.performance.median} (${t.performance.range.join("–")}) | ${t.accessibility.median} | ${t.bestPractices.median} | ${r0(t.fcpMs.median)} (${t.fcpMs.range.map(r0).join("–")}) | ${r0(t.lcpMs.median)} (${t.lcpMs.range.map(r0).join("–")}) | ${r0(t.tbtMs.median)} (${t.tbtMs.range.map(r0).join("–")}) | ${t.cls.median} | ${r0(t.speedIndexMs.median)} | ${r0(t.totalBytes)} | ${t.loadBefore?.join("–")} |`,
    ),
  ].join("\n");
  fs.writeFileSync(summaryFile.replace(/\.json$/, ".md"), `${md}\n`);
  console.log("");
  console.log(md);
})().catch((e) => {
  console.error(String(e).slice(0, 500));
  process.exit(2);
});
