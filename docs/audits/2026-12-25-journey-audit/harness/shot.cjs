#!/usr/bin/env node
// Open one URL in a fresh browser profile at the two audit sizes and record what
// a person would get: the redirect chain, the final address, the visible text,
// console errors, failed requests, and a screenshot of the first screen.
//
//   node shot.cjs <url> <out-dir> <name>
//
// SHOT_SCALE=2 for a screenshot a person will look at (default 1).
// SHOT_WAIT_MS adds a pause after load, for pages that settle late.
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const SIZES = [
  { tag: "desktop", width: 1440, height: 900 },
  { tag: "phone", width: 390, height: 844, isMobile: true, hasTouch: true },
];

(async () => {
  const [url, outDir, name] = process.argv.slice(2);
  if (!url || !outDir || !name) {
    console.error("usage: node shot.cjs <url> <out-dir> <name>");
    process.exit(2);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const scale = Number(process.env.SHOT_SCALE ?? "1");
  const waitMs = Number(process.env.SHOT_WAIT_MS ?? "0");
  const browser = await chromium.launch();
  const result = { url, runs: [] };
  for (const size of SIZES) {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: scale,
      isMobile: Boolean(size.isMobile),
      hasTouch: Boolean(size.hasTouch),
    });
    const page = await context.newPage();
    const chain = [];
    const consoleErrors = [];
    const failed = [];
    page.on("response", (r) => {
      if (r.request().isNavigationRequest()) {
        chain.push({ status: r.status(), url: r.url() });
      } else if (r.status() >= 400) {
        failed.push({ status: r.status(), url: r.url() });
      }
    });
    page.on("requestfailed", (r) =>
      failed.push({ error: r.failure()?.errorText, url: r.url() }),
    );
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300));
    });
    page.on("pageerror", (e) =>
      consoleErrors.push(`pageerror: ${String(e).slice(0, 300)}`),
    );
    let navError = null;
    try {
      await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
    } catch (e) {
      navError = String(e).slice(0, 300);
    }
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    const file = path.join(outDir, `${name}-${size.tag}.png`);
    await page.screenshot({ path: file, fullPage: false });
    const text = (
      await page.evaluate(() => (document.body ? document.body.innerText : ""))
    ).slice(0, 2000);
    result.runs.push({
      size: size.tag,
      finalUrl: page.url(),
      title: await page.title(),
      chain,
      navError,
      consoleErrors: consoleErrors.slice(0, 20),
      failed: failed.slice(0, 20),
      text,
      screenshot: file,
    });
    await context.close();
  }
  await browser.close();
  console.log(JSON.stringify(result, null, 2));
})();
