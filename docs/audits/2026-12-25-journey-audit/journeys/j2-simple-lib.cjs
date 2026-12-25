// Helpers shared by the journey-2 scripts and their finding checks.
// Everything here either acts as a person would (clicks on visible text) or
// reads, after the fact, what the instance really holds.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const lib = require("../harness/lib.cjs");

const HARNESS = path.join(__dirname, "..", "harness");

function evidenceDir(instance) {
  const dir = path.join(lib.auditRoot(), "evidence", "j2-simple", instance);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** GET a bridge route with the instance's own token. For checking afterwards. */
function api(instance, route) {
  const out = execFileSync(path.join(HARNESS, "bridge.sh"), [instance, "GET", route], {
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
  try {
    return JSON.parse(out);
  } catch {
    return { raw: out.slice(0, 400) };
  }
}

function runs(instance) {
  const d = api(instance, "/runs");
  return Array.isArray(d) ? d : (d.runs ?? []);
}

function patchworkDir(instance) {
  return path.join(lib.homeDir(instance), ".patchwork");
}

/** Files a run can have produced, with their text. Never reads .env or tokens. */
function producedFiles(instance) {
  const out = {};
  for (const sub of ["inbox", "journal"]) {
    const dir = path.join(patchworkDir(instance), sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (fs.statSync(p).isFile()) out[`~/.patchwork/${sub}/${f}`] = fs.readFileSync(p, "utf8");
    }
  }
  return out;
}

/** The body of an inbox note, without the front matter the bridge adds. */
function noteBody(text) {
  const m = /^---\n[\s\S]*?\n---\n/.exec(text);
  return (m ? text.slice(m[0].length) : text).replace(/^\n+/, "");
}

function reset(instance) {
  return execFileSync("node", [path.join(__dirname, "j2-simple-00-reset.cjs"), instance], {
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  })
    .toString()
    .trim();
}

/** Use the menu a person has at this size: the sidebar, or the bottom tabs. */
async function menu(page, size, label) {
  if (size === "phone") {
    const phoneLabel = label === "Automations" ? "Recipes" : label;
    await page.locator("nav.mobile-bottom-nav").getByRole("link", { name: phoneLabel }).click();
    return `bottom tab "${phoneLabel}"`;
  }
  await page.locator("aside.app-sidebar").getByRole("link", { name: label, exact: true }).click();
  return `sidebar "${label}"`;
}

function card(page, display) {
  return page.locator(".recipes-gallery-card", {
    has: page.getByRole("link", { name: new RegExp(`^${display}`) }),
  });
}

/** Screenshot + address + full visible text, saved beside the JSON record. */
async function dump(page, record, dir, name, note, opts = {}) {
  await lib.settle(page, opts.settle ?? 1500);
  await lib.snap(page, record, dir, name, note);
  if (opts.full !== false) {
    await page.screenshot({ path: path.join(dir, `${name}-full-${record.size}.png`), fullPage: true });
  }
  const text = await page.evaluate(() => (document.body ? document.body.innerText : ""));
  fs.writeFileSync(path.join(dir, `${name}-${record.size}.txt`), `${page.url()}\n\n${text}`);
  return text;
}

/** What the run-related parts of the screen say right now. */
function sample(slug) {
  const q = (s) =>
    [...document.querySelectorAll(s)]
      .map((e) => e.innerText.replace(/\s+/g, " ").trim())
      .filter(Boolean);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const inboxLinks = [...document.querySelectorAll("a[href*='/inbox']")]
    .filter((a) => visible(a) && !a.closest("aside.app-sidebar") && !a.closest("nav.mobile-bottom-nav"))
    .map((a) => `${a.innerText.replace(/\s+/g, " ").trim()} -> ${a.getAttribute("href")}`);
  const inboxMenu = [
    ...document.querySelectorAll("aside.app-sidebar a.app-nav-link, nav.mobile-bottom-nav a"),
  ]
    .filter((a) => /^Inbox/.test(a.innerText.trim()))
    .map((a) => a.innerText.replace(/\s+/g, " ").trim());
  return {
    url: location.pathname + location.search,
    toasts: q("[data-toast-viewport] > *"),
    strip: q(".global-live-runs-strip .global-live-runs-strip-row-wrap"),
    card: q(`[data-recipe-row="${slug}"]`),
    badges: [...document.querySelectorAll(".nav-badge")].map(
      (e) =>
        `${e.closest("a")?.innerText.replace(/\s+/g, " ").trim()} :: ${e.getAttribute("aria-label") || ""}`,
    ),
    bell: document.querySelector("a.topbar-bell")?.getAttribute("aria-label") ?? null,
    inboxMenu,
    inboxLinks,
    dialogs: q("[role='dialog']"),
    alerts: q("[role='alert']"),
  };
}

/**
 * Watch the screen for `seconds` after an action and write down every change,
 * with the milliseconds since `t0` and a screenshot of the first dozen.
 */
async function watch(page, { slug, seconds, t0, dir, label, size }) {
  const changes = [];
  let prev = {};
  let shots = 0;
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    let cur;
    try {
      cur = await page.evaluate(sample, slug);
    } catch {
      await page.waitForTimeout(200);
      continue;
    }
    const t = Date.now() - t0;
    let changed = false;
    for (const k of Object.keys(cur)) {
      if (JSON.stringify(prev[k]) !== JSON.stringify(cur[k])) {
        changes.push({ t, key: k, value: cur[k] });
        changed = true;
      }
    }
    if (changed && shots < 12) {
      shots++;
      const f = path.join(dir, `${label}-t${String(t).padStart(5, "0")}-${size}.png`);
      await page.screenshot({ path: f });
      changes.push({ t, screenshot: f });
    }
    prev = cur;
    await page.waitForTimeout(250);
  }
  return changes;
}

/** Reduce a change log to the moments a person would name. */
function signals(changes) {
  const s = {};
  const first = (pred) => changes.find((c) => !c.screenshot && pred(c));
  const joined = (c) => (Array.isArray(c.value) ? c.value.join(" | ") : String(c.value ?? ""));
  const started = first(
    (c) =>
      (c.key === "toasts" && /Run started/.test(joined(c))) ||
      (c.key === "strip" && joined(c)) ||
      (c.key === "card" && /LIVE|Step \d|Done|Error/.test(joined(c))),
  );
  if (started) s.started = { ms: started.t, where: started.key, text: joined(started) };
  const finished = first((c) => (c.key === "strip" || c.key === "card") && /\b(Done|Error|Halted)\b/.test(joined(c)));
  if (finished) s.finished = { ms: finished.t, where: finished.key, text: joined(finished) };
  const errorToast = first(
    (c) => c.key === "toasts" && Array.isArray(c.value) && c.value.some((v) => v.startsWith("!")),
  );
  if (errorToast) {
    const gone = changes.find(
      (c) =>
        !c.screenshot &&
        c.key === "toasts" &&
        c.t > errorToast.t &&
        !c.value.some((v) => v.startsWith("!")),
    );
    s.errorToast = {
      shownMs: errorToast.t,
      goneMs: gone?.t ?? null,
      text: errorToast.value.find((v) => v.startsWith("!")),
    };
  }
  if (finished) {
    const gone = changes.find(
      (c) =>
        !c.screenshot &&
        c.t > finished.t &&
        (c.key === "strip" || c.key === "card") &&
        !/\b(Done|Error|Halted)\b/.test(joined(c)),
    );
    // the card keeps "100%" forever; "gone" means the word Done/Error left it
    const cardGone = changes.find(
      (c) => !c.screenshot && c.t > finished.t && c.key === "card" && !/\b(Done|Error|Halted)\b/.test(joined(c)),
    );
    const stripGone = changes.find(
      (c) => !c.screenshot && c.t > finished.t && c.key === "strip" && !/\b(Done|Error|Halted)\b/.test(joined(c)),
    );
    if (gone) s.finishedWordGone = { stripMs: stripGone?.t ?? null, cardMs: cardGone?.t ?? null };
  }
  const toastShown = first((c) => c.key === "toasts" && /Run started/.test(joined(c)));
  if (toastShown) {
    const toastGone = changes.find((c) => !c.screenshot && c.key === "toasts" && c.t > toastShown.t && !/Run started/.test(joined(c)));
    s.startedToast = { shownMs: toastShown.t, goneMs: toastGone?.t ?? null, text: joined(toastShown) };
  }
  s.inboxLinkEverShown = changes.some((c) => c.key === "inboxLinks" && Array.isArray(c.value) && c.value.length > 0);
  s.inboxLinks = changes.filter((c) => c.key === "inboxLinks" && c.value.length).map((c) => ({ ms: c.t, links: c.value }));
  s.inboxMenuTexts = [...new Set(changes.filter((c) => c.key === "inboxMenu").flatMap((c) => c.value))];
  s.wordInboxInRunSignals = changes.some(
    (c) => ["toasts", "strip", "card"].includes(c.key) && /inbox/i.test(joined(c).replace(/to the inbox\.|into the inbox\./g, "")),
  );
  s.badges = [...new Set(changes.filter((c) => c.key === "badges").flatMap((c) => c.value))];
  s.bell = [...new Set(changes.filter((c) => c.key === "bell").map((c) => c.value))];
  return s;
}

module.exports = {
  HARNESS,
  lib,
  evidenceDir,
  api,
  runs,
  patchworkDir,
  producedFiles,
  noteBody,
  reset,
  menu,
  card,
  dump,
  sample,
  watch,
  signals,
};
