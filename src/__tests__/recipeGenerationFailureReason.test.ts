/**
 * /recipes/generate and /recipes/repair must say WHY the CLI failed.
 *
 * The subprocess driver records a non-zero exit as the generic
 * "Process exited with code N" and puts the CLI's own explanation
 * ("Failed to authenticate: OAuth session expired …") in `output` /
 * `stderrTail`. Both AI flows returned only `errorMessage`, so the
 * dashboard showed "Process exited with code 1" for an expired login —
 * indistinguishable from a crash, and the real cause sat in the task
 * list for weeks.
 */

import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../recipesHttp.js", () => ({
  listInstalledRecipes: vi.fn(),
  loadRecipeContent: vi.fn(),
  saveRecipeContent: vi.fn(),
  saveRecipe: vi.fn(),
  loadRecipePrompt: vi.fn(),
  findYamlRecipePath: vi.fn(),
  findWebhookRecipe: vi.fn(),
  renderWebhookPrompt: vi.fn(),
  lintRecipeContent: vi
    .fn()
    .mockReturnValue({ ok: true, errors: [], warnings: [] }),
}));

vi.mock("../patchworkConfig.js", () => ({
  loadConfig: vi.fn().mockReturnValue({}),
  saveConfig: vi.fn(),
  defaultConfigPath: "patchwork-test-config.json",
}));

vi.mock("../activationMetrics.js", () => ({ recordRecipeRun: vi.fn() }));

vi.mock("../commands/recipe.js", () => ({
  runRecipeDryPlan: vi.fn().mockResolvedValue({}),
}));

type AiFn = (arg: unknown) => Promise<{ ok: boolean; error?: string }>;

async function wire(task: Record<string, unknown>) {
  const mod = (await import("../recipeOrchestration.js")) as unknown as {
    RecipeOrchestration: new (deps: unknown) => { wireServerFns(): void };
  };
  const server = {
    generateRecipeFn: null as unknown,
    repairRecipeFn: null as unknown,
  } as Record<string, unknown>;
  const ro = new mod.RecipeOrchestration({
    server,
    getOrchestrator: () => ({
      enqueue: vi.fn(),
      runAndWait: vi.fn().mockResolvedValue(task),
    }),
    recipeOrchestrator: {
      fire: vi.fn(),
      isInFlight: vi.fn().mockReturnValue(false),
      listInFlight: vi.fn().mockReturnValue([]),
    },
    recipeRunLog: null,
    workdir: path.join(os.tmpdir(), "ws"),
    logger: {},
  });
  ro.wireServerFns();
  return {
    generate: server.generateRecipeFn as AiFn,
    repair: server.repairRecipeFn as AiFn,
  };
}

const AUTH_FAILURE =
  "Failed to authenticate: OAuth session expired and could not be refreshed";

describe("AI recipe flows surface the CLI's failure reason", () => {
  for (const flow of ["generate", "repair"] as const) {
    const call = (fns: Awaited<ReturnType<typeof wire>>) =>
      flow === "generate"
        ? fns.generate("anything")
        : fns.repair({ currentYaml: "name: x", lintIssues: [] });

    it(`${flow}: includes the CLI output when the process exited non-zero`, async () => {
      const fns = await wire({
        status: "error",
        output: AUTH_FAILURE,
        errorMessage: "Process exited with code 1",
      });
      const res = await call(fns);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("Process exited with code 1");
      expect(res.error).toContain(AUTH_FAILURE);
    });

    it(`${flow}: falls back to stderrTail when output is empty`, async () => {
      const fns = await wire({
        status: "error",
        output: "",
        stderrTail: "claude: command not found",
        errorMessage: "Process exited with code 127",
      });
      const res = await call(fns);
      expect(res.error).toContain("claude: command not found");
    });

    it(`${flow}: caps the detail so a long dump is not echoed whole`, async () => {
      const fns = await wire({
        status: "error",
        output: `${AUTH_FAILURE}\n${"x".repeat(5000)}`,
        errorMessage: "Process exited with code 1",
      });
      const res = await call(fns);
      expect(res.error).toContain(AUTH_FAILURE);
      expect((res.error ?? "").length).toBeLessThan(600);
    });

    it(`${flow}: leaves a specific errorMessage unchanged`, async () => {
      const fns = await wire({
        status: "error",
        output: "partial",
        errorMessage: "OpenAIApiDriver requires openai",
      });
      const res = await call(fns);
      expect(res.error).toBe("OpenAIApiDriver requires openai");
    });
  }
});
