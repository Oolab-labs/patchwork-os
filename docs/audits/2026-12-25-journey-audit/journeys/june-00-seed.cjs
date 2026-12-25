#!/usr/bin/env node
// Starting state for three June items that need data a plain install does not
// have. Everything is synthetic and stays inside the instance's throwaway home.
//
//   node june-00-seed.cjs <instance> <dashboard-url>
//
// 1. export-contract: a manual recipe whose run-level `expect` names an output
//    it never produces, so its run carries an assertion failure (J-28).
// 2. draft-review: an agent step and two judge steps. The audit machine has no
//    model; the stand-in echoes the first 80 characters of each prompt inside
//    double quotes, and the judge prompts begin with a quote mark and a verdict
//    object, so the bridge's own parser attaches one "approve" and one
//    "request_changes" verdict (with a fix list) to the steps (J-33, J-34, and
//    the judge pills beside the halt pills for J-25). A first attempt without
//    the leading quote mark was recorded as "unparseable"; that run is kept,
//    it shows the third kind of pill. What a real judge would say is not
//    knowable here; how the dashboard DRAWS a verdict is.
//
// Idempotent: a recipe that already has the run it needs is not run again.
const fs = require("node:fs");
const path = require("node:path");
const J = require("./june-lib.cjs");
const { lib } = J;

const RECIPES = {
  "export-contract": `apiVersion: patchwork.sh/v1
name: export-contract
description: Read the demo README and promise a summary that no step writes.
trigger:
  type: manual
expect:
  outputs:
    - summary
steps:
  - id: read_readme
    tool: file.read
    path: ~/projects/demo-app/README.md
    into: readme
`,
  "draft-review": `apiVersion: patchwork.sh/v1
name: draft-review
description: Draft one line about the demo app, then have two reviewers look at it.
trigger:
  type: manual
steps:
  - id: draft
    agent:
      data_policy:
        classification: internal
      prompt: |
        Write one line that says what the demo app does.
      into: draft
  - id: review_ok
    agent:
      kind: judge
      reviews: draft
      data_policy:
        classification: internal
      prompt: |
        "{"verdict":"approve","reasons":["Reads clearly"]}
        Review the line above for clarity.
      into: review_ok
  - id: review_changes
    agent:
      kind: judge
      reviews: draft
      data_policy:
        classification: internal
      prompt: |
        "{"verdict":"request_changes","reasons":["Too long"],"fixList":["Cut it"]}
        Review the line above for length.
      into: review_changes
`,
};

function runsOf(instance, name) {
  const d = J.bridgeJson(instance, "/runs");
  const runs = Array.isArray(d) ? d : d?.runs || [];
  return runs.filter((r) => r.recipeName === name);
}

(async () => {
  const { instance } = J.args("june-00-seed.cjs");
  const dir = path.join(lib.homeDir(instance), ".patchwork", "recipes");
  const out = {};
  for (const [name, yaml] of Object.entries(RECIPES)) {
    const file = path.join(dir, `${name}.yaml`);
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== yaml) fs.writeFileSync(file, yaml);
    const has = (r) =>
      name === "draft-review"
        ? (r.stepResults || []).some((s) => s.judgeVerdict && s.judgeVerdict.verdict === "request_changes")
        : (r.assertionFailures || []).length > 0;
    const before = runsOf(instance, name).length;
    if (!runsOf(instance, name).some(has)) {
      try {
        lib.harness("auditenv.sh", [instance, "bash", "-c", `cd ~/projects/demo-app && patchwork recipe run ${name}`], { timeout: 120000 });
      } catch (e) {
        out[`${name}-cli`] = String(e.stdout || e.message).slice(0, 400);
      }
      for (let i = 0; i < 60 && !(runsOf(instance, name).length > before && runsOf(instance, name).every((r) => r.status !== "running")); i++) {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    out[name] = runsOf(instance, name).map((r) => ({
      seq: r.seq,
      status: r.status,
      trigger: r.trigger,
      assertionFailures: r.assertionFailures ?? null,
      steps: (r.stepResults || []).map((s) => ({ id: s.id, tool: s.tool, status: s.status, judgeVerdict: s.judgeVerdict ?? null })),
    }));
  }
  console.log(JSON.stringify(out, null, 1));
  const judged = (out["draft-review"] || []).some((r) => r.steps.some((s) => s.judgeVerdict && s.judgeVerdict.verdict === "request_changes"));
  const asserted = (out["export-contract"] || []).some((r) => (r.assertionFailures || []).length > 0);
  console.log(`seeded: assertion-failure run ${asserted ? "yes" : "NO"}; judge-verdict run ${judged ? "yes" : "NO"}`);
  process.exit(judged && asserted ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
