#!/usr/bin/env node
// `patchwork init` writes the governed profile. This asks the product's own
// doctor what it thinks of that fresh install, then does what the product
// prints as the remedy, exactly as printed, and asks again.
//
//   node gates-fresh-init-not-governed-after-advice.cjs <instance> [dashboard-url]
//
// <instance> is an existing audit install (p1 = published, m1 = main). Only its
// installed binary is used; nothing in it is changed. Everything happens in a
// new throwaway home, which is removed afterwards. No bridge is started.
//
//   1. init
//   2. doctor --require-governed
//   3. add to ~/.patchwork/config.json the block `patchwork privacy suggest`
//      prints under "Add to ~/.patchwork/config.json:", unchanged
//   4. doctor --require-governed
//
// Exit 1 while step 4 still ends NOT GOVERNED; 0 once a fresh install, or a
// fresh install plus the printed advice, ends GOVERNED; 2 if a step could not
// be run.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const auditRoot = process.env.AUDIT_ROOT;
if (!auditRoot) {
  console.log("set AUDIT_ROOT (source the audit's env.sh first)");
  process.exit(2);
}
const instance = process.argv[2] ?? "p1";
const auditenv = path.resolve(__dirname, "..", "harness", "auditenv.sh");
const bin = path.join(auditRoot, "homes", instance, ".npm-global", "bin", "patchwork");
const home = `chk-gov-${instance}`;
const homeDir = path.join(auditRoot, "homes", home);

function run(args) {
  const r = spawnSync(auditenv, [home, bin, ...args], {
    encoding: "utf8",
    env: process.env,
    cwd: homeDir,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
const status = (out) => (/^STATUS: .*$/m.exec(out) ?? ["(no STATUS line)"])[0];

/** The first complete {...} block after the "Add to" line, as printed. */
function printedBlock(text) {
  const from = text.indexOf("Add to ~/.patchwork/config.json");
  if (from === -1) return null;
  const start = text.indexOf("{", from);
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}") depth--;
    if (depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  return null;
}
function merge(into, from) {
  for (const [k, v] of Object.entries(from)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      into[k] = merge(into[k] && typeof into[k] === "object" ? into[k] : {}, v);
    } else {
      into[k] = v;
    }
  }
  return into;
}
const leaves = (o, p = "") =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === "object" && !Array.isArray(v) && p.split(".").length < 3
      ? leaves(v, `${p}${k}.`)
      : [`${p}${k}`],
  );

if (!fs.existsSync(bin)) {
  console.log(`no installed binary for instance ${instance} at ${bin}`);
  process.exit(2);
}
fs.rmSync(homeDir, { recursive: true, force: true });
fs.mkdirSync(homeDir, { recursive: true });
let exit = 2;
try {
  const init = run(["init"]); // output holds a generated password: never printed
  if (init.code !== 0) throw new Error(`init exited ${init.code}`);
  const namesRemedy = /privacy suggest/.test(init.out);
  const first = run(["doctor", "--require-governed"]);
  console.log(
    `fresh init, then doctor --require-governed: "${status(first.out)}" (exit ${first.code}); init's own output ${namesRemedy ? "names `patchwork privacy suggest` as the remedy" : "names no remedy"}`,
  );
  if (first.code === 0) {
    console.log("ABSENT: a fresh install is GOVERNED");
    exit = 0;
  } else {
    const suggest = run(["privacy", "suggest"]);
    const block = printedBlock(suggest.out);
    if (!block) throw new Error("`privacy suggest` printed no config block");
    const cfgPath = path.join(homeDir, ".patchwork", "config.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    fs.writeFileSync(cfgPath, `${JSON.stringify(merge(cfg, block), null, 2)}\n`);
    const second = run(["doctor", "--require-governed"]);
    console.log(
      `after adding the block \`privacy suggest\` prints (${leaves(block).join(", ")}): "${status(second.out)}" (exit ${second.code})`,
    );
    const present = second.code !== 0;
    console.log(
      present
        ? "PRESENT: the printed remedy, followed as printed, leaves the install NOT GOVERNED"
        : "ABSENT",
    );
    exit = present ? 1 : 0;
  }
} catch (e) {
  console.log(`could not complete: ${e.message}`);
} finally {
  fs.rmSync(homeDir, { recursive: true, force: true });
}
process.exit(exit);
