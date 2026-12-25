#!/usr/bin/env node
// Journey: simple-premise-terms
//
// Question: on the first screen a Simple-mode newcomer sees, how many terms
// could Reader N (browser and phone only, no terminal, no YAML) not be
// expected to know?
//
//   node simple-premise-terms.cjs <instance> <dashboard-url>
//
// Fresh profile at each size, mode left to the dashboard. Captures exactly the
// text that is inside the first screen (nothing scrolled) on: the sign-in
// page, the page the first visit lands on, and the page the second visit lands
// on. Then looks for each term in TERMS below.
//
// TERMS is a reviewer's judgement, written after reading those screens: it is
// an inference about a reader, not an observation. What the script observes is
// which of the terms are on screen, where, and in what words.
// Writes terms.json, the three texts and screenshots under
// $AUDIT_ROOT/evidence/simple-premise/terms/.
const fs = require("node:fs");
const path = require("node:path");
const sp = require("./simple-premise-lib.cjs");

// [name, pattern, why Reader N cannot be expected to know it]. Matched
// against the text of each region joined with single spaces, because the page
// splits tokens such as "0:attention" across several elements.
const TERMS = [
  ["a port number", /local: ?\d{3,5}|(^| ): ?\d{4,5}\b/, "a network port, shown as part of a status line"],
  ["bridge", /\bbridge\b/i, "the product's word for its background program; not explained on this screen"],
  ["runs 24h", /\bruns 24h\b/i, "a 'run' is the product's unit of work, here only a counter"],
  ["err", /\berr\b/, "abbreviation of error, in a counter"],
  ["halts / halted", /\bhalt(s|ed)?\b/i, "the product's word for a run that stopped or failed"],
  ["kill switch", /\bkill switch\b/i, "an operator control, with its state but no explanation"],
  ["unclassified", /\bunclassified\b/i, "a risk-classification state"],
  ["treated as irreversible", /treated as irreversible/i, "policy wording"],
  ["a tool's code name", /\b[a-z]+[A-Z][a-zA-Z]+\b/, "a camelCase identifier, shown as the whole description of what is waiting"],
  ["pane tags (number:word)", /\b\d ?: ?(attention|tail|fleet|next|workers|vitals|inbox|copilot)\b/, "terminal-style labels; 'tail' and 'fleet' are operator slang"],
  ["a hidden-folder path", /~\/\.patchwork\/\w+/, "a path in a hidden folder"],
  ["plumbing", /\bplumbing\b/i, "developer slang for internal events"],
  ["raw event names", /\brecipe step (done|start)\b/i, "event names from a log"],
  ["log tags", /\b(DONE|NOTE|TOOL)\b/, "log-level tags"],
  ["tool identifiers", /\b(file|git|http|github|slack)\.[a-z_]+\b/, "identifiers in the form word.word"],
  ["cron", /\bcron\b/i, "a scheduler's name, used as the label for 'on a schedule'"],
  ["a cron expression", /\b\d+ \d+ \* \* [A-Z]{3}\b|\*\/\d+ \* \* \* \*/, "a schedule written in cron syntax where the rows above it show a time"],
  ["Doctor", /\bDoctor\b/, "a diagnostic command's name used as a button"],
  ["Mute 24h", /\bMute 24h\b/, "an alerting term"],
  ["worker", /\bworkers?\b/i, "the product's word for a governed automation identity"],
  ["gate activity / gate decisions", /\bgate (activity|decisions)\b/i, "the autonomy gate, unexplained"],
  ["recipe", /\brecipes?\b/i, "the product's own word for an automation; the Simple menu was built to replace it with Automations"],
  ["sessions", /\bsessions?\b/i, "a connection between an AI client and the bridge"],
  ["tool calls", /\btool calls\b/i, "what an agent does through the bridge"],
  ["rate budget", /\brate budget\b/i, "rate limiting"],
  ["an acronym", /\b(MCP|SSE|YAML|JSON|API|CLI|OAuth)\b/, "a technical acronym"],
  ["a terminal command", /\bpatchwork (start|init|recipe|doctor|status)\b/, "a command to type in a terminal"],
];

/** Text that is inside the first screen, in reading order, with nothing scrolled. */
async function firstScreenText(page) {
  return page.evaluate(() => {
    const out = [];
    const seen = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const t = node.nodeValue.replace(/\s+/g, " ").trim();
      if (!t) continue;
      const el = node.parentElement;
      if (!el || el.closest("script, style, noscript, .sr-only")) continue;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      // Text clipped to a pixel for screen readers is not on screen.
      let clipped = false;
      for (let a = el, i = 0; a && i < 3; a = a.parentElement, i++) {
        const box = a.getBoundingClientRect();
        if (box.width <= 1.5 && box.height <= 1.5) clipped = true;
      }
      if (clipped) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) continue;
      const where = el.closest("header.app-header") ? "top bar" : el.closest("aside.app-sidebar") ? "menu" : el.closest("nav.mobile-bottom-nav") ? "bottom bar" : "page";
      out.push({ where, text: t, y: Math.round(r.top) });
      seen.add(t);
    }
    return out;
  });
}

function findTerms(chunks) {
  const hits = [];
  const regions = [...new Set(chunks.map((c) => c.where))];
  const joined = Object.fromEntries(regions.map((r) => [r, chunks.filter((c) => c.where === r).map((c) => c.text).join(" ")]));
  for (const [name, re, why] of TERMS) {
    const found = [];
    for (const r of regions) {
      const all = joined[r].match(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)) ?? [];
      if (all.length) {
        const at = joined[r].search(re);
        found.push({ where: r, count: all.length, asShown: all[0].trim(), context: joined[r].slice(Math.max(0, at - 25), at + 45).trim() });
      }
    }
    if (found.length) hits.push({ term: name, asShown: found[0].asShown, why, occurrences: found.reduce((n, f) => n + f.count, 0), where: found.map((f) => f.where), context: found[0].context });
  }
  return hits;
}

(async () => {
  const { instance, base } = sp.args();
  const dir = sp.evidenceDir("terms");
  const out = { journey: "simple-premise-terms", instance, base, at: new Date().toISOString(), judgement: "TERMS is the reviewer's inference about Reader N; presence on screen is observed", sizes: {} };
  for (const size of ["desktop", "phone"]) {
    const prof = await sp.openProfile(size, { scale: 2 });
    const { page, context } = prof;
    const screens = [];
    const capture = async (p, name, note) => {
      const chunks = await firstScreenText(p);
      const file = path.join(dir, `${name}-${size}.png`);
      await p.screenshot({ path: file });
      fs.writeFileSync(path.join(dir, `${name}-${size}.txt`), chunks.map((c) => `[${c.where}] ${c.text}`).join("\n"));
      const mode = (await p.locator("aside.app-sidebar").count()) ? await sp.modeState(p) : null;
      const terms = findTerms(chunks);
      const pageTerms = findTerms(chunks.filter((c) => c.where === "page"));
      screens.push({
        screen: name,
        note,
        at: new URL(p.url()).pathname,
        control: mode ? mode.toggleText : null,
        wordsOnScreen: chunks.map((c) => c.text).join(" ").split(/\s+/).length,
        termsOnScreen: terms.length,
        termsInPageBody: pageTerms.length,
        terms,
        screenshot: file,
      });
    };
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await sp.settle(page, 800);
    await capture(page, "1-sign-in", "opened the dashboard address");
    await sp.signIn(page, base, instance);
    await sp.waitForMenu(page);
    await sp.settle(page, 2500);
    await capture(page, "2-first-visit", "signed in for the first time");
    await page.close();
    const p2 = await context.newPage();
    await p2.goto(base, { waitUntil: "domcontentloaded" });
    await sp.waitForMenu(p2);
    await sp.settle(p2, 2500);
    await capture(p2, "3-second-visit", "opened the dashboard address again in a new tab");
    out.sizes[size] = screens;
    await prof.close();
  }
  sp.writeResult(path.join(dir, "terms.json"), out);
  for (const size of ["desktop", "phone"]) {
    for (const s of out.sizes[size]) {
      console.log(`${size} ${s.screen} (${s.at}, ${s.wordsOnScreen} words): ${s.termsOnScreen} terms on the first screen, ${s.termsInPageBody} of them in the page body`);
      console.log(`   ${s.terms.map((t) => `${t.term}${t.asShown.toLowerCase() === t.term.toLowerCase() ? "" : ` ("${t.asShown}")`}`).join(" · ")}`);
    }
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
