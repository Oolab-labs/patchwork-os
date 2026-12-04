/** @vitest-environment node */
/**
 * The AI recipe proxies must wait as long as the bridge lets the model run.
 *
 * `bridgeFetch` defaults to an 8 s timeout. The bridge gives a generate or
 * repair task 60 s (`timeoutMs: 60_000` in `src/recipeOrchestration.ts`), so a
 * normal generation that took longer than 8 s was cut off by the dashboard and
 * reported as "Bridge unreachable" while the bridge was still working.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { POST as generatePOST } from "../generate/route";
import { POST as repairPOST } from "../repair/route";

const bridgeFetch = vi.hoisted(() =>
  vi.fn(
    async (_path: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  ),
);
vi.mock("@/lib/bridge", () => ({ bridgeFetch }));

const BRIDGE_TASK_TIMEOUT_MS = 60_000;

function makeReq(path: string, body: string): Request {
  return new Request(`https://dashboard.local/api/bridge/recipes/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    },
    body,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  bridgeFetch.mockClear();
});

describe.each([
  ["generate", generatePOST, JSON.stringify({ prompt: "x" })],
  ["repair", repairPOST, JSON.stringify({ currentYaml: "name: x" })],
] as const)("%s proxy timeout", (path, POST, body) => {
  it("passes a timeout longer than the bridge's 60 s task limit", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const res = await POST(makeReq(path, body));
    expect(res.status).toBe(200);

    const init = bridgeFetch.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const ms = timeoutSpy.mock.calls.map((c) => c[0]);
    expect(Math.max(0, ...ms)).toBeGreaterThan(BRIDGE_TASK_TIMEOUT_MS);
  });
});
