/**
 * `policy explain` must give a rollback-backed file write the verdict the
 * RUNNER gives it, on the run path being explained.
 *
 * A run started through the bridge (cron, webhook, dashboard, `recipe run`)
 * always gets a per-attempt rollback store (`attemptStoreFor`,
 * recipeOrchestration.ts), so a file.write whose pre-image can be captured is
 * reversible and flows. Explain used to assume "no rollback log — the same
 * state every automated run is in", which stopped being true when attempt
 * stores landed, and so printed HUMAN APPROVAL REQUIRED for a write the
 * governed runner performs with no approval: an explanation that overstates
 * the protection in force.
 *
 * Each case runs the real flat runner with the store the bridge would give it
 * (or none, for `recipe run --local` without `--ledger-dir`) and asserts the
 * explanation agrees with what the runner actually did.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetActiveProfileForTesting,
  GOVERNED_PROFILE,
} from "../../governance/profile.js";
import { clearConfigCache, loadConfig } from "../../patchworkConfig.js";
import { attemptStoreFor } from "../../recipes/runLedgers.js";
import {
  type RunnerDeps,
  runYamlRecipe,
  type YamlRecipe,
} from "../../recipes/yamlRunner.js";
import "../../recipes/tools/index.js";
import { explainRecipePolicy } from "../policyExplain.js";

let home: string;
let workdir: string;
const savedHome = process.env.PATCHWORK_HOME;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "explain-fw-"));
  workdir = path.join(home, "ws");
  mkdirSync(path.join(home, "recipes"), { recursive: true });
  mkdirSync(workdir, { recursive: true });
  process.env.PATCHWORK_HOME = home;
  writeFileSync(
    path.join(home, "config.json"),
    JSON.stringify({ model: "claude", profile: "governed" }),
  );
  clearConfigCache();
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.PATCHWORK_HOME;
  else process.env.PATCHWORK_HOME = savedHome;
  clearConfigCache();
  _resetActiveProfileForTesting();
  rmSync(home, { recursive: true, force: true });
});

function recipeYaml(target: string): string {
  return `name: fw
trigger: { type: manual }
allowWrites: [file.write]
steps:
  - tool: file.write
    path: ${target}
    content: "hello"
`;
}

function baseDeps(extra: Partial<RunnerDeps>): RunnerDeps {
  return {
    now: () => new Date("2026-12-03T12:00:00Z"),
    logDir: home,
    testMode: false,
    workdir,
    readFile: () => {
      throw new Error("nf");
    },
    writeFile: () => {},
    appendFile: () => {},
    mkdir: () => {},
    gitLogSince: () => "",
    gitStaleBranches: () => "",
    getDiagnostics: () => "",
    ...extra,
  };
}

/**
 * Runs the recipe through the real runner and returns the verdict it handed
 * the approval gate (`effective`). The gate is CONSULTED for every write under
 * governed; whether a human is asked is decided by that verdict, so the
 * verdict — not the call count — is what the explanation must match.
 */
async function runnerVerdict(
  target: string,
  withAttemptStore: boolean,
): Promise<string | undefined> {
  const requireApprovalFn = vi.fn(async (_i: { effective?: string }) => true);
  const store = withAttemptStore
    ? attemptStoreFor("fw", {}, path.join(home, "run-ledgers"))
    : undefined;
  if (withAttemptStore) expect(store?.ledgerDir).toBeTruthy();
  const recipe = {
    name: "fw",
    trigger: { type: "manual" },
    allowWrites: ["file.write"],
    steps: [{ tool: "file.write", path: target, content: "hello" }],
  } as unknown as YamlRecipe;
  await runYamlRecipe(
    recipe,
    baseDeps({
      governance: GOVERNED_PROFILE,
      requireApprovalFn,
      ...(store?.ledgerDir && {
        manualRunId: store.attemptId,
        ledgerDir: store.ledgerDir,
      }),
    }),
  );
  expect(requireApprovalFn).toHaveBeenCalledTimes(1);
  return requireApprovalFn.mock.calls[0]?.[0]?.effective;
}

async function explainFinal(
  target: string,
  run: "bridge" | "local" | undefined,
): Promise<string | undefined> {
  writeFileSync(path.join(home, "recipes", "fw.yaml"), recipeYaml(target));
  const report = await explainRecipePolicy("fw", {
    recipesDir: path.join(home, "recipes"),
    workersDir: path.join(home, "workers"),
    config: loadConfig(path.join(home, "config.json")),
    workdir,
    ...(run && { run }),
  });
  return report.steps.find((s) => s.toolId === "file.write")?.result.final;
}

describe("policy explain: file.write verdict equals the runner's", () => {
  it("bridge run (attempt store): a new text file flows, and explain says so by default", async () => {
    expect(await runnerVerdict("out.txt", true)).toBe("ALLOW");
    expect(await explainFinal("out.txt", undefined)).toBe("ALLOW");
    expect(await explainFinal("out.txt", "bridge")).toBe("ALLOW");
  });

  it("bridge run: an existing text file is captured and flows", async () => {
    writeFileSync(path.join(workdir, "existing.txt"), "before");
    expect(await runnerVerdict("existing.txt", true)).toBe("ALLOW");
    expect(await explainFinal("existing.txt", "bridge")).toBe("ALLOW");
  });

  it("bridge run: a binary target cannot be captured, so both gate it", async () => {
    writeFileSync(
      path.join(workdir, "blob.bin"),
      Buffer.from([0xff, 0xfe, 0x00, 0xc3]),
    );
    expect(await runnerVerdict("blob.bin", true)).toBe(
      "HUMAN_APPROVAL_REQUIRED",
    );
    expect(await explainFinal("blob.bin", "bridge")).toBe(
      "HUMAN_APPROVAL_REQUIRED",
    );
  });

  it("local run with no ledger dir has no rollback store, so both gate it", async () => {
    expect(await runnerVerdict("out.txt", false)).toBe(
      "HUMAN_APPROVAL_REQUIRED",
    );
    expect(await explainFinal("out.txt", "local")).toBe(
      "HUMAN_APPROVAL_REQUIRED",
    );
  });

  it("explaining reads only: no run-ledgers directory or file is created", async () => {
    await explainFinal("out.txt", "bridge");
    const { existsSync } = await import("node:fs");
    expect(existsSync(path.join(home, "run-ledgers"))).toBe(false);
    expect(existsSync(path.join(workdir, "out.txt"))).toBe(false);
  });
});
