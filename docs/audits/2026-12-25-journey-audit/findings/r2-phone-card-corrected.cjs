#!/usr/bin/env node
// V15, corrected check (second reviewer).
//
// The first reviewer's check looks at one width (390) and one request, and
// passes as soon as the card is inside the screen OR the page scrolls sideways.
// The claim is wider than that: the title is drawn one character per line, the
// risk level and the time left are off the screen, and the title "is still
// vertical at 700 and 900 px". A fix that only wrapped the header below 480 px,
// or only let the page scroll sideways, would turn that check green and leave
// the rest of the claim standing. It also could not see what a longer target
// does: at 390 px the one line that names the target is cut off.
//
//   . <audit>/env.sh && node corrected-check.cjs <instance> <dashboard-url>
//
// Exit 1 while, at 390 px (phone) or at 700 / 820 / 900 px (a narrow window):
//   - any part of the request card lies past the right edge of a page that does
//     not scroll sideways, or
//   - the title is drawn one character per line, or
//   - at 390 px, with a 48-character target, the sentence naming the target is
//     cut off at the screen edge.
// Exit 0 when none of these holds. Exit 2 if it could not run.
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");

const HARNESS = process.env.HARNESS || __dirname + "/../harness";
if (!HARNESS || !process.env.AUDIT_ROOT) {
  console.error("source the audit env.sh first (HARNESS and AUDIT_ROOT)");
  process.exit(2);
}
const h = require(path.join(HARNESS, "..", "journeys", "j3-simple-lib.cjs"));

const LONG_TARGET = "notes/2026-planning/quarterly-review-draft-v2.md";

async function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const card = document.querySelector("article.apc");
    if (!card) return { noCard: true };
    const title = card.querySelector("h3.apc-title");
    const tr = title.getBoundingClientRect();
    const lh = Number.parseFloat(getComputedStyle(title).lineHeight) || Number.parseFloat(getComputedStyle(title).fontSize) * 1.4;
    const lines = Math.round(tr.height / lh);
    const offScreen = [...card.querySelectorAll(".apc-header > *")]
      .map((el) => ({ text: el.innerText.replace(/\s+/g, " ").trim(), left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right }))
      .filter((b) => b.text && b.right > vw + 1)
      .map((b) => `${b.text}${b.left >= vw ? " (wholly)" : " (partly)"}`);
    const sentence = card.querySelector(".apc-considered-sentence");
    let sentenceCut = null;
    if (sentence) {
      const range = document.createRange();
      range.selectNodeContents(sentence);
      const right = Math.max(...[...range.getClientRects()].map((r) => r.right));
      sentenceCut = right > vw + 1;
    }
    return {
      vw,
      cardRight: Math.round(card.getBoundingClientRect().right),
      scrollsSideways: document.documentElement.scrollWidth > vw + 1,
      titleChars: title.innerText.length,
      titleLines: lines,
      titleOneCharPerLine: lines >= title.innerText.length - 1,
      offScreen,
      sentenceCut,
      scrollY: Math.round(window.scrollY),
    };
  });
}

function resetPending(instance) {
  for (const a of h.pending(instance)) h.bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit reset between walks" });
}

(async () => {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error("usage: node corrected-check.cjs <instance> <dashboard-url>");
    process.exit(2);
  }
  let code = 2;
  try {
    await h.seedOne(instance);
    const problems = [];
    const lines = [];

    // 390 px, as a phone
    {
      const { page, close } = await h.openProfile("phone");
      await h.signIn(page, base, instance);
      await h.settle(page, 2000);
      await page.locator("nav.mobile-bottom-nav").getByRole("link", { name: /Approvals/ }).first().click();
      await h.settle(page, 2500);
      const m = await measure(page);
      await close();
      if (m.noCard) throw new Error("no request card at 390 px");
      const past = m.cardRight > m.vw + 1 && !m.scrollsSideways;
      if (past) problems.push("390: card past the edge");
      if (m.titleOneCharPerLine) problems.push("390: title one character per line");
      lines.push(`390 px: card ends at x=${m.cardRight} (page scrolls sideways: ${m.scrollsSideways}); title on ${m.titleLines} lines for ${m.titleChars} characters; past the right edge: ${m.offScreen.length ? m.offScreen.join(", ") : "nothing"}; opened scrolled to y=${m.scrollY}`);
    }

    // a narrow window, not a phone
    {
      const browser = await chromium.launch();
      const context = await browser.newContext({ viewport: { width: 700, height: 900 }, reducedMotion: "reduce" });
      const page = await context.newPage();
      await h.signIn(page, base, instance);
      await h.settle(page, 1500);
      const parts = [];
      for (const w of [700, 820, 900]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(`${base}/approvals`, { waitUntil: "domcontentloaded" });
        await h.settle(page, 1200);
        const m = await measure(page);
        if (m.noCard) throw new Error(`no request card at ${w} px`);
        const past = (m.cardRight > m.vw + 1 || m.offScreen.length > 0) && !m.scrollsSideways;
        if (past) problems.push(`${w}: part of the card past the edge`);
        if (m.titleOneCharPerLine) problems.push(`${w}: title one character per line`);
        parts.push(`${w} px: title on ${m.titleLines} lines, past the edge: ${m.offScreen.length ? m.offScreen.join(", ") : m.cardRight > m.vw + 1 ? "card" : "nothing"}`);
      }
      await browser.close();
      lines.push(parts.join(" | "));
    }

    // a longer, ordinary target at 390 px
    {
      resetPending(instance);
      await h.sleep(600);
      const abs = path.join(h.homeDir(instance), "projects", "demo-app", LONG_TARGET);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, "# Quarterly review draft\n\nSynthetic file for the audit.\n");
      const child = spawn("node", [path.join(HARNESS, "agent-call.cjs"), instance, "call", "deleteFile", JSON.stringify({ filePath: LONG_TARGET, useTrash: false }), "120"], { env: process.env, detached: true, stdio: "ignore" });
      child.unref();
      for (let i = 0; i < 30 && h.pending(instance).length === 0; i++) await h.sleep(500);
      if (h.pending(instance).length !== 1) throw new Error("the longer-target request was not held");
      const { page, close } = await h.openProfile("phone");
      await h.signIn(page, base, instance);
      await h.settle(page, 2000);
      await page.locator("nav.mobile-bottom-nav").getByRole("link", { name: /Approvals/ }).first().click();
      await h.settle(page, 2500);
      const m = await measure(page);
      await close();
      resetPending(instance);
      if (m.noCard) throw new Error("no request card for the longer target");
      if (m.sentenceCut) problems.push("390: sentence naming a 48-character target cut off");
      lines.push(`390 px, target "${LONG_TARGET}": sentence naming it cut off at the screen edge: ${m.sentenceCut}; title on ${m.titleLines} lines`);
    }

    for (const l of lines) console.log(l);
    console.log(problems.length ? `PRESENT: ${problems.join("; ")}` : "ABSENT: the card fits, the title reads across, the target line is whole");
    code = problems.length ? 1 : 0;
  } catch (e) {
    console.log(`check could not run: ${String(e).slice(0, 240)}`);
  }
  process.exit(code);
})();
