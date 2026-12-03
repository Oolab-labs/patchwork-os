import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { governanceReport } from "../governance/doctorReport.js";
import {
  clearConfigCache,
  loadConfig,
  type PatchworkConfig,
  saveConfig,
} from "../patchworkConfig.js";
import { patchworkHome } from "../patchworkHome.js";
import { registerPreToolUseHook } from "../preToolUseHook.js";
import { ensureCmdShim } from "../winShim.js";

interface InitOptions {
  force: boolean;
  skipOllama: boolean;
  withConnectors: boolean;
}

function parseArgs(argv: string[]): InitOptions | { help: true } {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  return {
    force: argv.includes("--force"),
    skipOllama: argv.includes("--no-ollama"),
    withConnectors: argv.includes("--with-connectors"),
  };
}

// Recipes that run with no external service credentials (local file/git only).
// Anything not in this set requires a connector (gmail, github, linear, slack,
// sentry, calendar, …) and is skipped on first init unless --with-connectors.
const LOCAL_ONLY_RECIPES: ReadonlySet<string> = new Set([
  "ambient-journal.yaml",
  "daily-status.yaml",
  "lint-on-save.yaml",
  "stale-branches.yaml",
  "watch-failing-tests.yaml",
]);

// Dev/dogfood fixtures that aren't user-facing and shouldn't be seeded by
// either init mode. Skipped silently regardless of --with-connectors.
const DEV_FIXTURE_RECIPES: ReadonlySet<string> = new Set([
  "ctx-loop-test.yaml",
]);

function printHelp(): void {
  process.stdout.write(`patchwork-os init — Set up ~/.patchwork on this machine

Usage: patchwork-os init [options]

Options:
  --force             Overwrite existing config (default: merge, preserve)
  --no-ollama         Skip Ollama detection
  --with-connectors   Also copy connector-dependent recipes (gmail, github, …)
  --help, -h          Show this help

What it does:
  1. Create ~/.patchwork/{config.json,recipes,inbox,journal}
  2. Copy local-only recipe templates to ~/.patchwork/recipes/
     (add --with-connectors to also copy gmail/github/etc. recipes)
  3. Detect Ollama at localhost:11434 → set provider to ollama-local
  4. Register the Patchwork PreToolUse hook in ~/.claude/settings.json
     so Claude Code routes tool calls through your delegation policy
  5. Print next steps
`);
}

function findDashboardDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "..", "..", "dashboard"),
    join(here, "..", "..", "..", "dashboard"),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "package.json"))) return c;
  }
  return null;
}

export function ensureDashboardEnv(
  patchworkDir: string,
  dashboardDirOverride?: string | null,
): {
  password: string;
  generated: boolean;
} {
  const envPath = join(patchworkDir, ".env");
  let existing = "";
  if (existsSync(envPath)) existing = readFileSync(envPath, "utf8");
  const hasPassword = /^DASHBOARD_PASSWORD=.+$/m.test(existing);
  const hasSecret = /^DASHBOARD_SESSION_SECRET=.+$/m.test(existing);
  if (hasPassword && hasSecret)
    return { password: "[already set]", generated: false };
  const password = randomBytes(8).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const additions: string[] = [];
  if (!hasPassword) additions.push(`DASHBOARD_PASSWORD=${password}`);
  if (!hasSecret) additions.push(`DASHBOARD_SESSION_SECRET=${secret}`);
  const sep = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  writeFileSync(envPath, `${existing + sep + additions.join("\n")}\n`, {
    mode: 0o600,
  });
  // `mode` above applies only when CREATING the file — on an existing one Node
  // ignores it silently, so a `.env` that ever became group/world-readable
  // stayed that way however many times init ran. This file holds the dashboard
  // session secret; forging one mints a session naming any member.
  if (process.platform !== "win32") {
    try {
      chmodSync(envPath, 0o600);
    } catch {
      /* best-effort: a failure here must not break `init` */
    }
  }
  // Also write dashboard/.env.local so Next.js picks up credentials without start-all sourcing
  const dashDir =
    dashboardDirOverride !== undefined
      ? dashboardDirOverride
      : findDashboardDir();
  if (dashDir) {
    const localPath = join(dashDir, ".env.local");
    let local = existsSync(localPath) ? readFileSync(localPath, "utf8") : "";
    if (/^DASHBOARD_PASSWORD=/m.test(local)) {
      local = local.replace(
        /^DASHBOARD_PASSWORD=.*$/m,
        `DASHBOARD_PASSWORD=${password}`,
      );
    } else {
      local += `${local.endsWith("\n") ? "" : "\n"}DASHBOARD_PASSWORD=${password}\n`;
    }
    if (/^DASHBOARD_SESSION_SECRET=/m.test(local)) {
      local = local.replace(
        /^DASHBOARD_SESSION_SECRET=.*$/m,
        `DASHBOARD_SESSION_SECRET=${secret}`,
      );
    } else {
      local += `DASHBOARD_SESSION_SECRET=${secret}\n`;
    }
    writeFileSync(localPath, local, { mode: 0o600 });
  }
  return { password, generated: true };
}

function findTemplatesDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  // dist/commands/patchworkInit.js → ../../templates/recipes
  // src/commands/patchworkInit.ts (ts-node) → ../../templates/recipes
  const candidates = [
    resolve(here, "..", "..", "templates", "recipes"),
    resolve(here, "..", "..", "..", "templates", "recipes"),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

function detectGeminiCli(): boolean {
  try {
    // gemini is `.cmd` on Windows when installed via npm — without ensureCmdShim
    // this silently returns false on Win, so init never offers the Gemini driver.
    const r = spawnSync(ensureCmdShim("gemini"), ["--version"], {
      stdio: "pipe",
      timeout: 3000,
    });
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * Detect Grok Build (the Grok CLI). Probes `grok --version`; if the binary
 * isn't on PATH (e.g. a fresh install whose shell PATH hasn't been reloaded yet)
 * it falls back to the path the official installer symlinks. Exported for tests.
 */
export function detectGrokCli(home: string): boolean {
  try {
    // grok is `.cmd` on Windows when installed via npm — without ensureCmdShim
    // this silently returns false on Windows (mirrors the detectGeminiCli note).
    const r = spawnSync(ensureCmdShim("grok"), ["--version"], {
      stdio: "pipe",
      timeout: 3000,
    });
    if (r.status === 0) return true;
  } catch {
    // not on PATH — fall through to the filesystem check
  }
  return existsSync(join(home, ".grok", "bin", "grok"));
}

async function detectOllama(timeoutMs = 500): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch("http://localhost:11434/api/tags", {
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

interface InitResult {
  configPath: string;
  recipesDir: string;
  recipesCopied: number;
  recipesSkipped: number;
  ollamaDetected: boolean;
  geminiCliDetected: boolean;
  grokCliDetected: boolean;
  configAction: "created" | "merged" | "overwritten";
  /**
   * State of the Claude Code PreToolUse hook after init ran.
   * - "added": registered fresh
   * - "already-wired": prior `patchwork-init` already left it in place
   * - "error": registration failed (e.g. unwritable settings file) — printed
   *   as a warning but does not fail init
   */
  preToolUseHook: "added" | "already-wired" | "error";
}

/**
 * Doctor's governance verdict for the config init just wrote, or undefined if
 * it cannot be computed (init must not fail on a reporting step).
 */
function initGovernancePosture(
  configPath: string,
  recipesDir: string,
  patchworkDir: string,
): { governed: boolean; reasons: string[] } | undefined {
  try {
    clearConfigCache();
    const r = governanceReport({
      config: loadConfig(configPath),
      recipesDir,
      workersDir: join(patchworkDir, "workers"),
    });
    return { governed: r.governed, reasons: r.reasons };
  } catch {
    return undefined;
  } finally {
    clearConfigCache();
  }
}

export async function runPatchworkInit(
  argv: string[],
  opts: {
    cwd?: string;
    home?: string;
    quiet?: boolean;
    /**
     * Override dashboard discovery. Tests inject `null` to exercise the
     * npm-install shape, where the Next.js app is not on disk at all —
     * unreachable otherwise, since a repo checkout always finds it.
     */
    dashboardDir?: string | null;
  } = {},
): Promise<InitResult> {
  const parsed = parseArgs(argv);
  if ("help" in parsed) {
    printHelp();
    process.exit(0);
  }

  // Write where the bridge READS. `patchworkHome()` honours PATCHWORK_HOME;
  // building this from a bare `homedir()` would make `init` create a config
  // in ~/.patchwork that an override-configured bridge never opens — a file
  // that looks like it took effect and didn't. `opts.home` still wins so
  // tests can inject a temp home.
  const home = opts.home ?? homedir();
  const patchworkDir = opts.home
    ? join(opts.home, ".patchwork")
    : patchworkHome();
  const recipesDir = join(patchworkDir, "recipes");
  const inboxDir = join(patchworkDir, "inbox");
  const journalDir = join(patchworkDir, "journal");
  const configPath = join(patchworkDir, "config.json");

  const log = opts.quiet ? () => {} : (s: string) => process.stdout.write(s);

  log("patchwork-os init\n\n");

  for (const dir of [patchworkDir, recipesDir, inboxDir, journalDir]) {
    mkdirSync(dir, { recursive: true });
  }
  log(`  ✓ ~/.patchwork scaffolded\n`);

  const dashboardDir =
    opts.dashboardDir !== undefined ? opts.dashboardDir : findDashboardDir();
  const dashEnv = ensureDashboardEnv(patchworkDir, dashboardDir);
  if (dashEnv.generated)
    log(`  ✓ ~/.patchwork/.env created with dashboard credentials\n`);

  const templatesDir = findTemplatesDir();
  let recipesCopied = 0;
  let recipesSkipped = 0;
  let recipesGated = 0;
  if (templatesDir) {
    for (const name of readdirSync(templatesDir)) {
      if (!name.endsWith(".yaml")) continue;
      if (DEV_FIXTURE_RECIPES.has(name)) continue;
      if (!parsed.withConnectors && !LOCAL_ONLY_RECIPES.has(name)) {
        recipesGated++;
        continue;
      }
      const dest = join(recipesDir, name);
      if (existsSync(dest) && !parsed.force) {
        recipesSkipped++;
        continue;
      }
      copyFileSync(join(templatesDir, name), dest);
      recipesCopied++;
    }
    const gatedNote = recipesGated
      ? ` (${recipesGated} connector-recipes skipped — re-run with --with-connectors)`
      : "";
    log(
      `  ✓ recipes: ${recipesCopied} copied, ${recipesSkipped} preserved${gatedNote}\n`,
    );
  } else {
    log(`  ! recipe templates not found (expected templates/recipes/)\n`);
  }

  const geminiCliDetected = detectGeminiCli();
  log(
    geminiCliDetected
      ? `  ✓ Gemini CLI detected — driver will default to gemini\n`
      : `  · Gemini CLI not detected (install from https://github.com/google-gemini/gemini-cli)\n`,
  );

  const grokCliDetected = detectGrokCli(home);
  log(
    grokCliDetected
      ? `  ✓ Grok Build (Grok CLI) detected — to use the bridge's tools from it, add the stdio-shim block to ~/.grok/config.toml (see "Connecting Grok Build" in the README) and set approvalGate to "high"/"off" so calls don't queue for approval.\n`
      : `  · Grok Build not detected (install from https://x.ai/cli)\n`,
  );

  let ollamaDetected = false;
  if (!parsed.skipOllama) {
    ollamaDetected = await detectOllama();
    log(
      ollamaDetected
        ? `  ✓ Ollama detected at localhost:11434\n`
        : `  · Ollama not detected (skipping local model)\n`,
    );
  }

  let configAction: InitResult["configAction"];
  let existing: PatchworkConfig | null = null;
  if (existsSync(configPath) && !parsed.force) {
    try {
      existing = loadConfig(configPath);
    } catch {
      existing = null;
    }
  }

  if (existing) {
    const merged: PatchworkConfig = {
      ...existing,
      model: ollamaDetected && !existing.model ? "local" : existing.model,
      recipesDir: existing.recipesDir ?? recipesDir,
    };
    if (ollamaDetected && !existing.localEndpoint) {
      merged.localEndpoint = "http://localhost:11434";
    }
    saveConfig(merged, configPath);
    configAction = "merged";
  } else {
    const fresh: PatchworkConfig = {
      // Phase 0: a NEW install starts governed. An existing config.json is
      // never given a profile by init (see the `existing` branch above) —
      // opting an existing install in is `patchwork profile governed`.
      profile: "governed",
      model: ollamaDetected ? "local" : "claude",
      recipesDir,
      ...(geminiCliDetected ? { driver: "gemini" } : {}),
      dashboard: {
        port: 3200,
        requireApproval: ["high"],
        pushNotifications: false,
      },
    };
    if (ollamaDetected) fresh.localEndpoint = "http://localhost:11434";
    saveConfig(fresh, configPath);
    configAction =
      existsSync(configPath) && parsed.force ? "overwritten" : "created";
  }
  log(`  ✓ config ${configAction}: ${configPath}\n`);
  if (configAction !== "merged") {
    // Say what `patchwork doctor` will say about the config just written,
    // computed by doctor's own report rather than restated here: a new user
    // whose first two commands disagree has no reason to trust either. The
    // data boundary is deliberately opt-in, so a fresh install is NOT
    // GOVERNED until a privacy destination is registered — and init says so.
    log(
      "  ✓ governed profile ON — approval gate high, automated runs gated, agent steps contained, plugins allowlisted\n",
    );
    const posture = initGovernancePosture(configPath, recipesDir, patchworkDir);
    if (posture?.governed) {
      log("  ✓ `patchwork doctor` will report: GOVERNED\n");
    } else if (posture) {
      const boundaryOff = posture.reasons.some((r) =>
        /no model destination/.test(r),
      );
      if (boundaryOff) {
        log(
          "  ! data boundary OFF (opt-in) — agent prompts may go to any model with no data-boundary decision\n",
        );
      }
      log(
        "  ! `patchwork doctor` will report NOT GOVERNED until this is fixed:\n",
      );
      for (const r of posture.reasons) log(`      - ${r}\n`);
      if (boundaryOff) {
        log(
          "    Register a destination under privacy.destinations in config.json (see docs/guide/configuration.md);\n" +
            "    `patchwork privacy suggest` drafts one from your installed recipes.\n",
        );
      }
    }
  } else if (existing && existing.profile !== "governed") {
    log(
      "  · profile unchanged (existing install). Opt in with `patchwork profile governed`; `patchwork doctor` shows what is currently enforced.\n",
    );
  }

  // Register the Patchwork PreToolUse hook in Claude Code's settings.json
  // so CC actually routes tool calls through the bridge's approval queue.
  // Without this, `--approval-gate` is silently inert and the entire
  // personalSignals catalog has no input data — exactly the foot-gun
  // PR #150 added a startup warning for. Now `patchwork-init` fixes it
  // at the source rather than just warning about it later.
  const ccSettingsDir = process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  mkdirSync(ccSettingsDir, { recursive: true });
  const ccSettingsPath = join(ccSettingsDir, "settings.json");
  const hookResult = registerPreToolUseHook(ccSettingsPath);
  let preToolUseHook: InitResult["preToolUseHook"];
  if (hookResult.action === "added") {
    log(`  ✓ Claude Code PreToolUse hook registered: ${ccSettingsPath}\n`);
    preToolUseHook = "added";
  } else if (hookResult.action === "already-wired") {
    log(`  ✓ Claude Code PreToolUse hook already registered\n`);
    preToolUseHook = "already-wired";
  } else {
    log(
      `  ! Could not register Claude Code PreToolUse hook: ${hookResult.error ?? "unknown"}\n` +
        `    Delegation policy will not see traffic until you add the hook manually.\n`,
    );
    preToolUseHook = "error";
  }

  // CC reads hooks at session start, so the registration we just did
  // (or confirmed) only takes effect for *future* sessions. Without
  // this prompt, users follow the docs, run init, and the delegation policy
  // still appears inert — the trap that wasted hours of investigation
  // during dogfood verification on 2026-05-03.
  const restartLine =
    preToolUseHook === "added"
      ? `\n  ⚠  Restart Claude Code so the new PreToolUse hook takes effect.\n     (CC reads hooks at session start — existing sessions won't see the change.)\n`
      : "";

  const dashPasswordLine = dashEnv.generated
    ? `\n  Dashboard password: ${dashEnv.password}  (saved to ~/.patchwork/.env)\n`
    : "";

  // The dashboard is a Next.js app that ships only in a repo checkout, not in
  // the npm tarball (it needs its own `npm install` + `next build`). Printing
  // "open http://localhost:3200" unconditionally sent every npm-installed user
  // to a port nothing is listening on.
  const dashboardSteps =
    dashboardDir !== null
      ? `  1. patchwork start                           # launch bridge + dashboard
  2. open http://localhost:3200                # dashboard (use password printed above)
  3. patchwork-os recipe run daily-status      # zero-config: yesterday's commits + today's hints
  4. patchwork-os init --with-connectors       # add gmail/github/linear/etc. recipes\n`
      : `  1. patchwork start                           # launch the bridge
  2. patchwork-os recipe run daily-status      # zero-config: yesterday's commits + today's hints
  3. patchwork-os init --with-connectors       # add gmail/github/linear/etc. recipes

  The web dashboard is not part of the npm package — it ships with the repo.
  To run it: clone https://github.com/Oolab-labs/patchwork-os, then
  \`cd dashboard && npm install && npm run build && npm start\`.\n`;

  log(`${restartLine}${dashPasswordLine}
Next:
${dashboardSteps}`);

  return {
    configPath,
    recipesDir,
    recipesCopied,
    recipesSkipped,
    ollamaDetected,
    geminiCliDetected,
    grokCliDetected,
    configAction,
    preToolUseHook,
  };
}
