#!/usr/bin/env node
// A newcomer builds the dashboard from the default branch (`npm run build` in
// dashboard/) and then uses it in a browser. This reads the repository's
// workflows and package manifests and reports whether any automated gate does
// either of those two things.
//
//   node gates-ci-never-builds-or-opens-dashboard.cjs [instance] [dashboard-url]
//
// Both arguments are ignored. Reads files only. Exit 1 while no workflow builds
// the dashboard AND nothing in the repository can drive a browser; 0 once a
// workflow builds it or a browser tool is wired in. CHECK_REPO=<dir> reads
// another checkout.
const fs = require("node:fs");
const path = require("node:path");

const repo = process.env.CHECK_REPO || path.resolve(__dirname, "..", "..", "..", "..");
const wfDir = path.join(repo, ".github", "workflows");
const BROWSER = /playwright|puppeteer|cypress|webdriverio|selenium|testcafe|nightwatch/i;

/** Split a workflow into its job blocks: "  <id>:" lines directly under "jobs:". */
function jobs(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (start === -1) return [];
  const out = [];
  let cur = null;
  for (const l of lines.slice(start + 1)) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) {
      cur = { id: m[1], body: "" };
      out.push(cur);
    } else if (cur) {
      cur.body += `${l}\n`;
    }
  }
  return out;
}

const builds = [];
const browserInWorkflow = [];
const dashboardJobs = [];
for (const f of fs.existsSync(wfDir) ? fs.readdirSync(wfDir).filter((n) => /\.ya?ml$/.test(n)) : []) {
  const text = fs.readFileSync(path.join(wfDir, f), "utf8");
  for (const job of jobs(text)) {
    const code = job.body
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    const inDashboard = /working-directory:\s*\.?\/?dashboard\b/.test(code);
    if (inDashboard) {
      const steps = [...code.matchAll(/^[ \t]*(?:- )?run:[ \t]*(\S.*)$/gm)]
        .map((m) => m[1].trim())
        .filter((s) => s !== "|" && s !== ">");
      dashboardJobs.push(`${f}:${job.id} [${steps.join(" | ")}]`);
    }
    const buildsHere =
      (inDashboard && /\b(npm run build|next build)\b/.test(code)) ||
      /cd\s+\.?\/?dashboard\b[^\n]*\b(npm run build|next build)\b/.test(code) ||
      /npm\s+(--prefix\s+\.?\/?dashboard\s+run build|run build\s+--prefix\s+\.?\/?dashboard)/.test(code);
    if (buildsHere) builds.push(`${f}:${job.id}`);
    if (BROWSER.test(code)) browserInWorkflow.push(`${f}:${job.id}`);
  }
}

const browserDeps = [];
for (const rel of ["package.json", "dashboard/package.json", "vscode-extension/package.json", "services/push-relay/package.json"]) {
  const p = path.join(repo, rel);
  if (!fs.existsSync(p)) continue;
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies })) {
    if (BROWSER.test(name)) browserDeps.push(`${rel}:${name}`);
  }
}

console.log(
  `workflow jobs that run in dashboard/: ${dashboardJobs.length ? dashboardJobs.join("; ") : "none"}`,
);
console.log(
  `jobs that build the dashboard: ${builds.length ? builds.join(", ") : "none"}; jobs that drive a browser: ${browserInWorkflow.length ? browserInWorkflow.join(", ") : "none"}; browser tooling in the four package.json files: ${browserDeps.length ? browserDeps.join(", ") : "none"}`,
);
const present = builds.length === 0 && browserInWorkflow.length === 0 && browserDeps.length === 0;
console.log(present ? "PRESENT: no gate builds the dashboard or opens it in a browser" : "ABSENT");
process.exit(present ? 1 : 0);
