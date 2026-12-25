// Shared helpers for the june-*.cjs scripts: the re-check, on a running
// dashboard, of the June 2026 audit's high-priority items that sit on the four
// journeys (scout list: $AUDIT_ROOT/scouts/june-audit.json, ids J-01..J-53).
//
// Every script runs as `node <script> <instance> <dashboard-url>` with
// AUDIT_ROOT set, and writes screenshots plus one JSON record under
// $AUDIT_ROOT/evidence/june/<instance>/<script-name>/.
//
// A record's `items` map holds, per June id, what was rendered:
//   { status: "still present" | "fixed" | "changed" | "not observable",
//     saw: "<one or two sentences, on-screen text verbatim>", measured: {...} }
// june-99-tally.cjs merges the records into the counts.
const fs = require("node:fs");
const path = require("node:path");
const lib = require(path.resolve(__dirname, "../harness/lib.cjs"));

const STATUSES = ["still present", "fixed", "changed", "not observable"];

function args(name) {
  const [instance, base] = process.argv.slice(2);
  if (!instance || !base) {
    console.error(`usage: node ${name} <instance> <dashboard-url>`);
    process.exit(2);
  }
  return { instance, base: base.replace(/\/$/, "") };
}

function evDir(instance, sub) {
  const d = path.join(lib.auditRoot(), "evidence", "june", instance, sub || "");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** One collector per script. */
function collector(instance, script) {
  const dir = evDir(instance, script);
  const data = { script, instance, startedAt: new Date().toISOString(), items: {}, notes: [], dialogs: [] };
  return {
    dir,
    data,
    item(id, status, saw, measured) {
      if (!STATUSES.includes(status)) throw new Error(`bad status ${status} for ${id}`);
      data.items[id] = { status, saw, measured: measured ?? null };
      console.log(`${id}  ${status.toUpperCase()}  ${saw}`);
    },
    note(text) {
      data.notes.push(text);
      console.log(`note: ${text}`);
    },
    save(extra) {
      data.finishedAt = new Date().toISOString();
      if (extra) Object.assign(data, extra);
      lib.writeResult(path.join(dir, `${script}.json`), data);
      return path.join(dir, `${script}.json`);
    },
  };
}

/** Wait until the side menu has stopped changing length (first paint shows the long one). */
async function menuSettled(page) {
  await page.waitForSelector("aside.app-sidebar a.app-nav-link", { state: "attached", timeout: 20000 });
  let last = -1;
  for (let i = 0; i < 24; i++) {
    const n = await page.locator("aside.app-sidebar a.app-nav-link").count();
    if (n === last) return n;
    last = n;
    await page.waitForTimeout(250);
  }
  return last;
}

/**
 * Sign in. mode "advanced" is the daily operator (the choice is pre-stored, as
 * the brief prescribes); mode "simple" is a fresh profile left to choose.
 * Native dialogs are recorded verbatim into `c.data.dialogs`; `onDialog`
 * decides what the person does (default: dismiss).
 */
async function open(c, instance, base, size, mode, opts = {}) {
  const prof = await lib.openProfile(size, {
    storage: mode === "advanced" ? { "patchwork.navMode": "advanced", ...(opts.storage || {}) } : opts.storage,
    trace: opts.trace,
    scale: opts.scale,
  });
  prof.dialogPolicy = opts.onDialog || (async (d) => d.dismiss());
  prof.page.on("dialog", async (d) => {
    c.data.dialogs.push({ type: d.type(), message: d.message(), at: new Date().toISOString(), url: prof.page.url() });
    try {
      await prof.dialogPolicy(d);
    } catch {
      // already handled
    }
  });
  await lib.signIn(prof.page, base, instance);
  await menuSettled(prof.page);
  await lib.settle(prof.page, 1200);
  prof.size = size;
  return prof;
}

/** Click a side-menu item by the words it shows. Phone: through the drawer. */
async function menu(prof, label) {
  const { page } = prof;
  if (prof.size === "phone") {
    const opener = page.getByRole("button", { name: "Open navigation" });
    if (await opener.count()) {
      await opener.first().click();
      await page.waitForTimeout(350);
    }
  }
  await page
    .locator("aside.app-sidebar a.app-nav-link")
    .filter({ has: page.getByText(label, { exact: true }) })
    .first()
    .click();
  await lib.settle(page, 1200);
}

/** Contrast ratio of two css colours given as "rgb(a)" strings, alpha composited on `under`. */
function parseRgb(s) {
  const m = /rgba?\(([^)]+)\)/.exec(s || "");
  if (!m) return null;
  const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
}
function over(fg, bg) {
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}
function lum(c) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}
function contrast(fgCss, bgCss) {
  const fg = parseRgb(fgCss);
  const bg = parseRgb(bgCss);
  if (!fg || !bg) return null;
  const f = over(fg, bg);
  const l1 = lum(f);
  const l2 = lum(bg);
  const r = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  return Math.round(r * 100) / 100;
}

/**
 * In the page: the colour an element's text is drawn in and the first opaque
 * background behind it (walking up the ancestors, compositing translucent ones).
 */
async function textAndBackdrop(locator) {
  return locator.evaluate((el) => {
    const parse = (s) => {
      const m = /rgba?\(([^)]+)\)/.exec(s || "");
      if (!m) return null;
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 1) break;
      }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      const c = layers[i];
      bg = { r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a), a: 1 };
    }
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      color: cs.color,
      background: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
      text: (el.innerText || "").trim().slice(0, 120),
    };
  });
}

/** Switch the colour theme with the top-bar control, as a person would. Returns the theme now shown. */
async function setTheme(page, want) {
  const now = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  if (now === want) return now;
  await page.locator("button.theme-toggle").click();
  await page.waitForTimeout(400);
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

function bridge(instance, method, route, body) {
  return lib.harness("bridge.sh", body ? [instance, method, route, body] : [instance, method, route]);
}

function bridgeJson(instance, route) {
  try {
    return JSON.parse(bridge(instance, "GET", route));
  } catch {
    return null;
  }
}

/** Requests the bridge is holding, without anything secret. */
function pending(instance) {
  const list = bridgeJson(instance, "/approvals");
  return Array.isArray(list) ? list : [];
}

/** Sessions the bridge still counts (a closed one lingers for its grace period). */
function sessions(instance) {
  const d = bridgeJson(instance, "/sessions");
  return Array.isArray(d) ? d : d?.sessions || [];
}

/**
 * An agent makes one tool call that the bridge holds for approval, and keeps
 * waiting (so its session stays on the Sessions page). Returns the held
 * request and the child process; the caller ends it with `release`.
 */
async function seedHeld(instance, tool, toolArgs, seconds, outDir) {
  const { spawn } = require("node:child_process");
  const before = new Set(pending(instance).map((a) => a.callId));
  const outFile = path.join(outDir, `agent-${tool}-${Date.now()}.json`);
  const out = fs.openSync(outFile, "w");
  const child = spawn("node", [path.resolve(__dirname, "../harness/agent-call.cjs"), instance, "call", tool, JSON.stringify(toolArgs), String(seconds)], {
    env: process.env,
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  let request = null;
  for (let i = 0; i < 40 && !request; i++) {
    await new Promise((r) => setTimeout(r, 500));
    request = pending(instance).find((a) => !before.has(a.callId)) || null;
  }
  return { child, request, outFile };
}

/** Clear what a script seeded: reject through the API (a reset, not part of a walk) and end the agent. */
async function release(instance, seeds, reason) {
  for (const s of seeds) {
    if (s.request && pending(instance).some((a) => a.callId === s.request.callId)) {
      try {
        bridge(instance, "POST", `/reject/${s.request.callId}`, JSON.stringify({ reason }));
      } catch {
        // already decided
      }
    }
  }
  await new Promise((r) => setTimeout(r, 1200));
  for (const s of seeds) {
    try {
      process.kill(s.child.pid);
    } catch {
      // already gone
    }
  }
}

module.exports = {
  pending,
  sessions,
  seedHeld,
  release,
  lib,
  STATUSES,
  args,
  evDir,
  collector,
  menuSettled,
  open,
  menu,
  contrast,
  textAndBackdrop,
  setTheme,
  bridge,
  bridgeJson,
};

if (require.main === module) {
  console.error("june-lib.cjs is shared code for the june-*.cjs scripts; run one of those.");
  process.exit(2);
}
