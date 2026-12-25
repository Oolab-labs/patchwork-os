// Helpers shared by the journey 3 (Simple menu) scripts and their checks.
//
// Everything here either seeds a starting state, or checks afterwards what
// really happened. Nothing here acts on the dashboard: the scripts do that
// through visible controls only.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const HARNESS = path.resolve(__dirname, "..", "harness");
const lib = require(path.join(HARNESS, "lib.cjs"));

function auditRoot() {
  return lib.auditRoot();
}

function evidenceDir(instance, ...parts) {
  const dir = path.join(auditRoot(), "evidence", "j3-simple", instance, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sh(file, args, extraEnv = {}) {
  return execFileSync(file, args, {
    env: { ...process.env, AUDIT_ROOT: auditRoot(), ...extraEnv },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Call the instance's bridge directly. Only for seeding and for checking afterwards. */
function bridge(instance, method, route, body) {
  const args = [instance, method, route];
  if (body !== undefined) args.push(JSON.stringify(body));
  const out = sh(path.join(HARNESS, "bridge.sh"), args);
  try {
    return JSON.parse(out);
  } catch {
    return { unparsed: out.slice(0, 500) };
  }
}

function pending(instance) {
  const list = bridge(instance, "GET", "/approvals");
  return Array.isArray(list) ? list : [];
}

function targetFile(instance) {
  return path.join(lib.homeDir(instance), "projects", "demo-app", "notes", "old-draft.md");
}

function outcomeFile(instance) {
  return path.join(lib.homeDir(instance), "approval-outcome.json");
}

/** What the waiting agent was told. Empty while it is still waiting. */
function agentOutcome(instance) {
  let raw = "";
  try {
    raw = fs.readFileSync(outcomeFile(instance), "utf8");
  } catch {
    return { state: "no outcome file" };
  }
  if (!raw.trim()) return { state: "agent still waiting" };
  try {
    const j = JSON.parse(raw);
    const content = j?.response?.result?.content;
    const text = Array.isArray(content)
      ? content.map((c) => c.text ?? "").join(" ").slice(0, 600)
      : undefined;
    return {
      state: j.error ? "agent gave up" : "agent answered",
      error: j.error,
      isError: j?.response?.result?.isError,
      rpcError: j?.response?.error,
      text,
      waitedSeconds: j.waitedSeconds,
    };
  } catch {
    return { state: "unparsed", raw: raw.slice(0, 400) };
  }
}

/** The three facts that say what really happened, read outside the dashboard. */
function truth(instance) {
  return {
    at: new Date().toISOString(),
    fileExists: fs.existsSync(targetFile(instance)),
    agent: agentOutcome(instance),
    pending: pending(instance).map((a) => ({
      callId: a.callId,
      toolName: a.toolName,
      tier: a.tier,
      owned: a.owned,
      expiresInMin: a.expiresAt ? Math.round((a.expiresAt - Date.now()) / 60000) : null,
      reversibility: a.actionClass?.reversibility,
    })),
  };
}

/**
 * Starting state for a walk: exactly one request waiting. Leftovers from an
 * earlier walk are rejected through the API first (a reset, not part of any
 * journey), then the harness seed is run.
 */
async function seedOne(instance, opts = {}) {
  for (const a of pending(instance)) {
    bridge(instance, "POST", `/reject/${a.callId}`, { reason: "audit reset between walks" });
  }
  await new Promise((r) => setTimeout(r, 500));
  const env = {};
  if (opts.waitSeconds) env.APPROVAL_WAIT_SECONDS = String(opts.waitSeconds);
  if (opts.transport) env.AGENT_TRANSPORT = opts.transport;
  sh(path.join(HARNESS, "seed.sh"), [instance, "approval"], env);
  for (let i = 0; i < 20; i++) {
    const list = pending(instance);
    if (list.length === 1) return list[0];
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`seed did not produce exactly one pending approval on ${instance}`);
}

/** Record every native dialog verbatim and answer it as the walk says. */
function watchDialogs(page, record, answer) {
  record.dialogs = record.dialogs ?? [];
  page.on("dialog", async (d) => {
    const entry = { type: d.type(), message: d.message(), at: new Date().toISOString() };
    const how = answer(d) ?? { accept: true };
    entry.answered = how.accept ? `accepted${how.text !== undefined ? ` with "${how.text}"` : ""}` : "dismissed";
    record.dialogs.push(entry);
    if (how.accept) await d.accept(how.text);
    else await d.dismiss();
  });
}

/**
 * Every visible thing in the viewport that says something is waiting, with its
 * place and size. Read from the rendered page: text, box, font size, colours.
 */
async function waitingSignals(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const re = /approv|waiting|pending|need to ask|decision|attention/i;
    const out = [];
    const seen = new Set();
    const els = document.querySelectorAll("body *");
    for (const el of els) {
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join("")
        .trim();
      const aria = el.getAttribute("aria-label") ?? "";
      const title = el.getAttribute("title") ?? "";
      if (!re.test(own) && !re.test(aria) && !re.test(title)) continue;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0) continue;
      if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
      // an ancestor may hide it
      let hidden = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const ps = getComputedStyle(p);
        if (ps.display === "none" || ps.visibility === "hidden") hidden = true;
      }
      if (hidden) continue;
      const key = `${own}|${aria}|${Math.round(r.x)}|${Math.round(r.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const top = document.elementFromPoint(
        Math.min(Math.max(r.x + r.width / 2, 0), vw - 1),
        Math.min(Math.max(r.y + r.height / 2, 0), vh - 1),
      );
      out.push({
        tag: el.tagName.toLowerCase(),
        cls: String(el.className ?? "").slice(0, 80),
        text: own.slice(0, 160),
        ariaLabel: aria || undefined,
        title: title || undefined,
        box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        inViewport: r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw,
        fullyInViewport: r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw,
        covered: top ? !(el === top || el.contains(top) || top.contains(el)) : true,
        fontPx: Number.parseFloat(cs.fontSize),
        weight: cs.fontWeight,
        color: cs.color,
        background: cs.backgroundColor,
      });
    }
    return { viewport: { w: vw, h: vh }, scrollHeight: document.documentElement.scrollHeight, signals: out };
  });
}

/** Geometry of the things a phone user has to reach. */
async function boxOf(locator) {
  const n = await locator.count();
  if (n === 0) return null;
  const el = locator.first();
  const box = await el.boundingBox();
  if (!box) return null;
  const vp = el.page().viewportSize();
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: Math.round(box.width),
    h: Math.round(box.height),
    inViewport: box.y + box.height > 0 && box.y < vp.height && box.x + box.width > 0 && box.x < vp.width,
    fullyInViewport: box.y >= 0 && box.y + box.height <= vp.height && box.x >= 0 && box.x + box.width <= vp.width,
  };
}

/** Does the page scroll sideways, and which elements stick out past the right edge? */
async function sideways(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const doc = document.documentElement;
    const over = [];
    for (const el of document.querySelectorAll("main *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        over.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className ?? "").slice(0, 60),
          text: (el.innerText ?? "").trim().slice(0, 80),
          left: Math.round(r.left),
          right: Math.round(r.right),
        });
      }
    }
    const scrollers = [];
    for (const el of document.querySelectorAll("main *")) {
      if (el.scrollWidth > el.clientWidth + 1) {
        const cs = getComputedStyle(el);
        if (cs.overflowX === "auto" || cs.overflowX === "scroll") {
          scrollers.push({
            tag: el.tagName.toLowerCase(),
            cls: String(el.className ?? "").slice(0, 60),
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            text: (el.innerText ?? "").trim().slice(0, 100),
          });
        }
      }
    }
    return {
      viewportWidth: vw,
      documentScrollWidth: doc.scrollWidth,
      pageScrollsSideways: doc.scrollWidth > vw + 1,
      elementsPastEdge: over.slice(0, 12),
      innerSidewaysScrollers: scrollers.slice(0, 12),
    };
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = {
  ...lib,
  HARNESS,
  evidenceDir,
  bridge,
  pending,
  targetFile,
  outcomeFile,
  agentOutcome,
  truth,
  seedOne,
  watchDialogs,
  waitingSignals,
  boxOf,
  sideways,
  sleep,
};
