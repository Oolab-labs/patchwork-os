/**
 * What `patchwork init` tells a new user about governance must agree with what
 * `patchwork doctor` then reports for the config init just wrote.
 *
 * A fresh install is written with `profile: governed` and NO privacy
 * destination (the data boundary is opt-in — owner decision, Dec 2026). Doctor
 * counts a missing destination as NOT GOVERNED. Init used to print only
 * "governed profile ON", so the first two things a new user saw contradicted
 * each other. Init now names the boundary as OFF and says doctor will report
 * NOT GOVERNED until a destination is registered.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runPatchworkInit } from "../commands/patchworkInit.js";
import { governanceReport } from "../governance/doctorReport.js";
import { clearConfigCache, loadConfig } from "../patchworkConfig.js";

let fakeHome: string;
let savedClaudeConfigDir: string | undefined;
let out: string;

beforeEach(() => {
  fakeHome = mkdtempSync(join(tmpdir(), "pw-init-doctor-"));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no ollama")));
  savedClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((s: unknown) => {
    out += String(s);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearConfigCache();
  rmSync(fakeHome, { recursive: true, force: true });
  if (savedClaudeConfigDir !== undefined) {
    process.env.CLAUDE_CONFIG_DIR = savedClaudeConfigDir;
  }
});

describe("init's governance claim agrees with doctor", () => {
  it("a fresh install: doctor is NOT GOVERNED only for the boundary, and init says exactly that", async () => {
    const result = await runPatchworkInit([], { home: fakeHome });
    clearConfigCache();
    const report = governanceReport({
      config: loadConfig(result.configPath),
      recipesDir: result.recipesDir,
      workersDir: join(fakeHome, ".patchwork", "workers"),
    });

    // The state init produces (decision: the boundary stays opt-in).
    expect(report.governed).toBe(false);
    expect(report.reasons).toHaveLength(1);
    expect(report.reasons[0]).toMatch(/no model destination/);

    // What init told the user about it.
    expect(out).toMatch(/data boundary OFF/i);
    expect(out).toMatch(/NOT GOVERNED/);
    expect(out).toMatch(/privacy\.destinations/);
    // The "governed profile ON" line is never the last word: the NOT GOVERNED
    // warning follows it, so nobody reads the first and stops.
    const on = out.indexOf("governed profile ON");
    expect(on).toBeGreaterThanOrEqual(0);
    expect(out.indexOf("NOT GOVERNED", on)).toBeGreaterThan(on);
    expect(out).not.toMatch(/will report: GOVERNED/);
  });

  it("an existing config keeps its old message and is not told about a boundary init did not set up", async () => {
    await runPatchworkInit([], { home: fakeHome, quiet: true });
    out = "";
    await runPatchworkInit([], { home: fakeHome });
    expect(out).not.toMatch(/data boundary OFF/i);
  });
});
