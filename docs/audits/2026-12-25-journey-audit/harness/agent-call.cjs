#!/usr/bin/env node
// Play the part of an agent: connect to an instance's bridge as an MCP client
// and make one tool call. If the bridge holds the call for approval, this
// waits, exactly as an agent would, until someone decides in the dashboard.
//
//   node agent-call.cjs <instance> list [filter]
//   node agent-call.cjs <instance> call <tool> '<json arguments>' [timeout-seconds]
//
// On a real install (a usability session, say):
//   AGENT_LOCK_DIR=~/.claude/ide node agent-call.cjs - call deleteFile '{"filePath":"notes/old-draft.md","useTrash":false}' 3600
//
// AGENT_TRANSPORT=ws (default) connects the way the editor-side agent does, over
// a WebSocket. AGENT_TRANSPORT=http uses the Streamable HTTP endpoint that other
// clients use. Prints one JSON object: what came back and how long it waited.
// No model, no account and no outbound network are involved.
const fs = require("node:fs");
const path = require("node:path");

function lockOf(instance) {
  // AGENT_LOCK_DIR points at a real install's lock directory (normally
  // ~/.claude/ide), for use outside the audit's throwaway homes. The instance
  // argument is then ignored; pass "-".
  let dir = process.env.AGENT_LOCK_DIR;
  if (!dir) {
    const root = process.env.AUDIT_ROOT;
    if (!root) throw new Error("set AUDIT_ROOT, or AGENT_LOCK_DIR for a real install");
    dir = path.join(root, "homes", instance, ".claude", "ide");
  }
  const locks = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".lock"))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (locks.length === 0) throw new Error(`no bridge lock for ${instance}`);
  const port = Number(path.basename(locks[0].f, ".lock"));
  const { authToken } = JSON.parse(
    fs.readFileSync(path.join(dir, locks[0].f), "utf8"),
  );
  return { port, authToken };
}

const INIT_PARAMS = {
  capabilities: {},
  clientInfo: { name: "audit-agent", version: "0.0.1" },
};

/** Streamable HTTP: one POST per message. */
async function httpClient(port, authToken) {
  const base = `http://127.0.0.1:${port}`;
  let headers = { Authorization: `Bearer ${authToken}` };
  const post = async (body, timeoutMs) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          json = JSON.parse(line.slice(5).trim());
        } catch {
          // not a JSON frame
        }
      }
    } else if (text.trim()) {
      try {
        json = JSON.parse(text);
      } catch {
        json = { unparsed: text.slice(0, 500) };
      }
    }
    return { res, json };
  };
  const init = await post(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", ...INIT_PARAMS },
    },
    15000,
  );
  const sid = init.res.headers.get("mcp-session-id");
  const stok = init.res.headers.get("mcp-session-token");
  if (sid) headers = { ...headers, "Mcp-Session-Id": sid };
  if (stok) headers = { ...headers, "Mcp-Session-Token": stok };
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, 15000);
  return {
    request: async (id, method, params, timeoutMs) =>
      (await post({ jsonrpc: "2.0", id, method, params }, timeoutMs)).json,
    close: () => {},
  };
}

/** WebSocket: the transport the editor-side agent uses. */
async function wsClient(port, authToken) {
  const WebSocket = require("ws");
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
    headers: { "x-claude-code-ide-authorization": authToken },
  });
  const waiting = new Map();
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.id !== undefined && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const request = (id, method, params, timeoutMs) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      waiting.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  await request(
    1,
    "initialize",
    { protocolVersion: "2025-11-25", ...INIT_PARAMS },
    15000,
  );
  ws.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  return { request, close: () => ws.close() };
}

(async () => {
  const [instance, action, a, b, c] = process.argv.slice(2);
  if (!instance || !action) {
    console.error(
      "usage: agent-call.cjs <instance> list [filter] | call <tool> '<json>' [timeout-seconds]",
    );
    process.exit(2);
  }
  const transport = process.env.AGENT_TRANSPORT ?? "ws";
  const { port, authToken } = lockOf(instance);
  const client =
    transport === "http"
      ? await httpClient(port, authToken)
      : await wsClient(port, authToken);

  if (action === "list") {
    const r = await client.request(2, "tools/list", {}, 30000);
    const tools = (r?.result?.tools ?? []).filter(
      (t) => !a || t.name.toLowerCase().includes(a.toLowerCase()),
    );
    console.log(
      JSON.stringify(
        tools.map((t) => ({
          name: t.name,
          required: t.inputSchema?.required ?? [],
          properties: Object.keys(t.inputSchema?.properties ?? {}),
        })),
        null,
        1,
      ),
    );
    client.close();
    return;
  }

  const timeoutMs = Number(c ?? "600") * 1000;
  const started = Date.now();
  let outcome;
  try {
    const r = await client.request(
      3,
      "tools/call",
      { name: a, arguments: JSON.parse(b ?? "{}") },
      timeoutMs,
    );
    outcome = { transport, response: r };
  } catch (e) {
    outcome = { transport, error: String(e).slice(0, 300) };
  }
  outcome.waitedSeconds = Math.round((Date.now() - started) / 100) / 10;
  outcome.startedAt = new Date(started).toISOString();
  console.log(JSON.stringify(outcome, null, 1).slice(0, 4000));
  client.close();
})().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
