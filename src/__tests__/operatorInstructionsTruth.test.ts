/**
 * Instructions the product gives an operator must name things that exist.
 *
 * Each case below was wrong in a release: SECURITY.md named a kill-switch
 * variable no code reads; `approve`/`reject` sent people to `patchwork
 * approvals`, which prints decision statistics and no callIds; the bridge
 * token age warning said to delete a file the token no longer lives in.
 * A wrong instruction in a security file or an error message is followed
 * exactly when it matters most, so each is pinned here against the source.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runApproveCommand } from "../commands/approve.js";

const ROOT = path.resolve(__dirname, "..", "..");

function productionSource(): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name !== "__tests__") walk(p);
      } else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) {
        out.push(readFileSync(p, "utf8"));
      }
    }
  };
  walk(path.join(ROOT, "src"));
  return out.join("\n");
}

describe("operator instructions name things that exist", () => {
  it("every PATCHWORK_* variable SECURITY.md names is read by the code", () => {
    const security = readFileSync(path.join(ROOT, "SECURITY.md"), "utf8");
    const named = [...security.matchAll(/`(PATCHWORK_[A-Z0-9_]+)/g)].map(
      (m) => m[1] as string,
    );
    expect(named.length).toBeGreaterThan(0);
    const src = productionSource();
    for (const v of named) {
      // Kill-switch flags are read as `PATCHWORK_FLAG_<ID>`, built from the
      // flag id at runtime (featureFlags.ts); accept the id form too.
      const flagId = v.startsWith("PATCHWORK_FLAG_")
        ? v.slice("PATCHWORK_FLAG_".length).toLowerCase().replace(/_/g, "[._-]")
        : undefined;
      const found =
        src.includes(v) ||
        (flagId !== undefined && new RegExp(`"${flagId}"`).test(src));
      expect(found, `${v} is named in SECURITY.md but read nowhere`).toBe(true);
    }
  });

  it("approve/reject never send the operator to `patchwork approvals` for pending items", async () => {
    let err = "";
    await runApproveCommand("approve", [], {
      findBridgeLock: () => null,
      fetchFn: (() => {
        throw new Error("no network in this test");
      }) as never,
      write: () => {},
      writeErr: (s) => {
        err += s;
      },
      exit: () => {},
      isTTY: false,
      confirm: async () => false,
    });
    expect(err).toMatch(/usage: patchwork approve/);
    expect(err).not.toMatch(
      /(List what is pending with|Run): patchwork approvals/,
    );
    expect(err).toMatch(/Approvals page/);
  });

  it("the bridge token age warning does not point at the retired token file", () => {
    const src = readFileSync(path.join(ROOT, "src", "bridgeToken.ts"), "utf8");
    const warning = src.match(/Bridge token is >90 days old[^"]*/)?.[0] ?? "";
    expect(warning).not.toBe("");
    expect(warning).not.toMatch(/bridge-token\.json/);
    expect(warning).toMatch(/--fixed-token/);
  });
});
