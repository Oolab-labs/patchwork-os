/**
 * `policy explain --local --attempt <id> [--ledger-dir <dir>]` must give a
 * rollback-backed file write the verdict `recipe run --local` gives it with
 * the same flags.
 *
 * On the local path the rollback store exists only when `--attempt` is given
 * (src/index.ts: `resolvedLedgerDir` is set inside `if (attemptId !==
 * undefined)`), in `--ledger-dir` or, without one, in PATCHWORK_HOME. A
 * `--ledger-dir` with no `--attempt` is ignored by the runner, so the write
 * has no store and is gated. Explain used to know only "local = no store",
 * so it gated writes the runner performs with no approval once `--attempt`
 * is given.
 *
 * Each case runs the real flat runner with the deps the CLI builds from those
 * flags and asserts the explanation agrees with what the runner did.
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetActiveProfileForTesting,
  GOVERNED_PROFILE,
} from "../../governance/profile.js";
import { clearConfigCache, loadConfig } from "../../patchworkConfig.js";
import {
  type RunnerDeps,
  runYamlRecipe,
  type YamlRecipe,
} from "../../recipes/yamlRunner.js";
import "../../recipes/tools/index.js";
import { explainRecipePolicy, formatExplainReport } from "../policyExplain.js";

let home: string;
let workdir: string;
const savedHome = process.env.PATCHWORK_HOME;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "explain-ll-"));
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

const recipe = {
  name: "fw",
  trigger: { type: "manual" },
  allowWrites: ["file.write"],
  steps: [{ tool: "file.write", path: "out.txt", content: "hello" }],
} as unknown as YamlRecipe;

function baseDeps(extra: Partial<RunnerDeps>): RunnerDeps {
  return {
    now: () => new Date("2026-12-04T12:00:00Z"),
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
 * The verdict `recipe run --local` hands the approval gate. Mirrors the CLI:
 * a store only with `--attempt`, in `--ledger-dir` or else PATCHWORK_HOME.
 */
async function localRunnerVerdict(flags: {
  attempt?: string;
  ledgerDir?: string;
}): Promise<string | undefined> {
  const requireApprovalFn = vi.fn(async (_i: { effective?: string }) => true);
  const ledgerDir =
    flags.attempt !== undefined ? (flags.ledgerDir ?? home) : undefined;
  await runYamlRecipe(
    recipe,
    baseDeps({
      governance: GOVERNED_PROFILE,
      requireApprovalFn,
      ...(flags.attempt !== undefined && {
        manualRunId: flags.attempt,
        ledgerDir,
      }),
    }),
  );
  expect(requireApprovalFn).toHaveBeenCalledTimes(1);
  return requireApprovalFn.mock.calls[0]?.[0]?.effective;
}

async function explainLocal(flags: { attempt?: string; ledgerDir?: string }) {
  writeFileSync(
    path.join(home, "recipes", "fw.yaml"),
    `name: fw
trigger: { type: manual }
allowWrites: [file.write]
steps:
  - tool: file.write
    path: out.txt
    content: "hello"
`,
  );
  return explainRecipePolicy("fw", {
    recipesDir: path.join(home, "recipes"),
    workersDir: path.join(home, "workers"),
    config: loadConfig(path.join(home, "config.json")),
    workdir,
    run: "local",
    ...flags,
  });
}

const finalOf = (r: Awaited<ReturnType<typeof explainLocal>>) =>
  r.steps.find((s) => s.toolId === "file.write")?.result.final;

describe("policy explain --local with --attempt / --ledger-dir equals the runner", () => {
  it("--attempt + --ledger-dir: the write is reversible and flows in both", async () => {
    const dir = path.join(home, "ledger");
    expect(await localRunnerVerdict({ attempt: "a1", ledgerDir: dir })).toBe(
      "ALLOW",
    );
    rmSync(dir, { recursive: true, force: true });
    const report = await explainLocal({ attempt: "a1", ledgerDir: dir });
    expect(finalOf(report)).toBe("ALLOW");
    // Explaining reads only: the ledger dir the runner would create is not.
    expect(existsSync(dir)).toBe(false);
    expect(formatExplainReport(report)).toContain("--attempt a1");
  });

  it("--attempt alone uses PATCHWORK_HOME as the ledger, as the CLI does", async () => {
    expect(await localRunnerVerdict({ attempt: "a1" })).toBe("ALLOW");
    expect(finalOf(await explainLocal({ attempt: "a1" }))).toBe("ALLOW");
  });

  it("--ledger-dir without --attempt is ignored: no store, both gate, and the report says so", async () => {
    const dir = path.join(home, "ledger");
    expect(await localRunnerVerdict({ ledgerDir: dir })).toBe(
      "HUMAN_APPROVAL_REQUIRED",
    );
    const report = await explainLocal({ ledgerDir: dir });
    expect(finalOf(report)).toBe("HUMAN_APPROVAL_REQUIRED");
    expect(formatExplainReport(report)).toMatch(
      /--ledger-dir is ignored without --attempt/,
    );
  });

  it("resuming an attempt answers from the real ledger, like the runner", async () => {
    const dir = path.join(home, "ledger");
    // First run captures out.txt as a NEW file under attempt a1.
    expect(await localRunnerVerdict({ attempt: "a1", ledgerDir: dir })).toBe(
      "ALLOW",
    );
    // Now the target is binary: a fresh capture would be uncertain.
    writeFileSync(
      path.join(workdir, "out.txt"),
      Buffer.from([0xff, 0xfe, 0x00, 0xc3]),
    );
    // Same attempt: the first pre-image is what rollback replays → flows.
    expect(await localRunnerVerdict({ attempt: "a1", ledgerDir: dir })).toBe(
      "ALLOW",
    );
    expect(finalOf(await explainLocal({ attempt: "a1", ledgerDir: dir }))).toBe(
      "ALLOW",
    );
    // A different attempt starts fresh → the binary target is gated.
    expect(await localRunnerVerdict({ attempt: "a2", ledgerDir: dir })).toBe(
      "HUMAN_APPROVAL_REQUIRED",
    );
    expect(finalOf(await explainLocal({ attempt: "a2", ledgerDir: dir }))).toBe(
      "HUMAN_APPROVAL_REQUIRED",
    );
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a ledger dir that cannot be created gives no store in both",
    async () => {
      const parent = path.join(home, "locked");
      mkdirSync(parent);
      chmodSync(parent, 0o500);
      try {
        const dir = path.join(parent, "ledger");
        expect(
          await localRunnerVerdict({ attempt: "a1", ledgerDir: dir }),
        ).toBe("HUMAN_APPROVAL_REQUIRED");
        expect(
          finalOf(await explainLocal({ attempt: "a1", ledgerDir: dir })),
        ).toBe("HUMAN_APPROVAL_REQUIRED");
      } finally {
        chmodSync(parent, 0o700);
      }
    },
  );

  it("refuses what the runner refuses: a relative ledger dir and a bad attempt id", async () => {
    await expect(
      explainLocal({ attempt: "a1", ledgerDir: "relative/ledger" }),
    ).rejects.toThrow(/absolute path/);
    await expect(explainLocal({ attempt: "no spaces" })).rejects.toThrow(
      /manualRunId must match/,
    );
  });

  it("--attempt and --ledger-dir describe a local run only", async () => {
    await expect(
      explainRecipePolicy("fw", {
        recipesDir: path.join(home, "recipes"),
        config: loadConfig(path.join(home, "config.json")),
        attempt: "a1",
      }),
    ).rejects.toThrow(/--local/);
  });
});
