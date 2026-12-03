/**
 * Decision-time rollbackability for rollback-backed file steps (INV-1).
 *
 * `fs-write` is reversible only when a rollback log can actually restore the
 * prior state. This resolves the step's target exactly as the tool will
 * (`jailedPath`) and asks the SAME inspection the pre-image capture uses
 * (`assessRollbackability`), so the gate and the undo share one definition.
 *
 * Runners call this BEFORE the authority decision, pass the resulting ceiling
 * to the worker gate and the governed profile, and re-check it immediately
 * before execution: if it got worse, the decision was made on facts that no
 * longer hold, so the step is refused rather than silently downgraded.
 *
 * Known limit: there is still a window between the pre-execution re-check and
 * the write. Nothing here claims atomicity against a hostile local process
 * racing that window.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Reversibility } from "../workers/actionClass.js";
import {
  assessRollbackability,
  FileRollbackLog,
  type Rollbackability,
  rollbackabilityWorsened,
} from "./fileRollback.js";
import { jailedPath } from "./tools/file.js";

/** Tools whose undo is the file-rollback log. */
export const ROLLBACK_BACKED_TOOLS: ReadonlySet<string> = new Set([
  "file.write",
  "file.append",
]);

/**
 * `undefined` for any tool that is not a rollback-backed file write. A path the
 * jail rejects reports `uncertain` — the tool itself will refuse it, and a
 * target we cannot resolve is not one we can claim to undo.
 */
export function stepRollbackability(
  toolId: string,
  params: Record<string, unknown> | undefined,
  deps: { workdir: string; fileRollbackLog?: FileRollbackLog },
): Rollbackability | undefined {
  if (!ROLLBACK_BACKED_TOOLS.has(toolId)) return undefined;
  let abs: string;
  try {
    abs = jailedPath(String(params?.path ?? ""), deps.workdir, true);
  } catch {
    return "uncertain";
  }
  return assessRollbackability(abs, deps.fileRollbackLog);
}

/** Only a confirmed rollback keeps the domain's `reversible`. */
export function reversibilityCeilingFor(
  r: Rollbackability | undefined,
): Reversibility | undefined {
  return r === undefined || r === "confirmed" ? undefined : "irreversible";
}

/**
 * Throws `rollback_capability_worsened` when the step's rollbackability is now
 * worse than the value the authority decision was made on.
 */
export function assertRollbackNotWorsened(
  toolId: string,
  params: Record<string, unknown> | undefined,
  deps: { workdir: string; fileRollbackLog?: FileRollbackLog },
  atDecision: Rollbackability | undefined,
): void {
  if (atDecision === undefined) return;
  const now = stepRollbackability(toolId, params, deps);
  if (now !== undefined && rollbackabilityWorsened(atDecision, now)) {
    throw new Error(
      `rollback_capability_worsened: ${toolId} was authorised as ${atDecision} rollback but is now ${now}; no action taken — a new decision is required`,
    );
  }
}

/**
 * How a run being EXPLAINED is started, as far as rollback is concerned.
 *
 * - `bridge`: every run the bridge starts (cron, webhook, automation hook,
 *   dashboard "Run now", `recipe run` through the bridge) gets its own
 *   attempt store (`attemptStoreFor`, recipeOrchestration.ts), so a file
 *   write whose pre-image can be captured is reversible.
 * - `local`: `recipe run --local` with no `--ledger-dir`, and any runner given
 *   no ledger, has no rollback log, so every file write is `unavailable`.
 */
export type ExplainRunPath = "bridge" | "local";

/**
 * What `patchwork policy explain` (and the control-boundary preview) must
 * assume for a rollback-backed write: the answer the RUNNER would reach on the
 * run path being explained.
 *
 * With no context, or for a `local` run, there is no rollback log, so the write
 * is `unavailable`. For a `bridge` run the answer comes from the same
 * inspection the runner uses (`FileRollbackLog.assess`), against a fresh,
 * empty store in a throwaway directory — i.e. the state a new attempt store is
 * in. Nothing under `run-ledgers/` is created, and the target is only read.
 *
 * This used to return `unavailable` unconditionally, on the premise that every
 * automated run lacks a rollback log. Attempt stores made that false, and the
 * explanation then printed HUMAN APPROVAL REQUIRED for writes the governed
 * runner performed with none — an explanation overstating the protection in
 * force.
 *
 * The path is taken from the step's literal `path:` (the explanation has no
 * run context to render templates with). A templated path explains as the
 * literal string; the runner renders it first.
 */
export function explainRollbackability(
  toolId: string,
  params?: Record<string, unknown>,
  ctx?: { workdir: string; run: ExplainRunPath },
): Rollbackability | undefined {
  if (!ROLLBACK_BACKED_TOOLS.has(toolId)) return undefined;
  if (!ctx || ctx.run === "local") return "unavailable";
  let scratch: string | undefined;
  try {
    scratch = mkdtempSync(path.join(os.tmpdir(), "pw-explain-rollback-"));
    const log = new FileRollbackLog({
      dir: scratch,
      scopeKey: "policy-explain",
    });
    return stepRollbackability(toolId, params, {
      workdir: ctx.workdir,
      fileRollbackLog: log,
    });
  } catch {
    // Could not even build a scratch store: claim nothing reversible.
    return "unavailable";
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
