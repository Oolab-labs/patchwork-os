#!/usr/bin/env node
// Numbers pass: put an instance into a starting state. Everything here goes
// through the bridge (the harness's bridge.sh) or plays the agent, the same
// two ways the harness's own seed.sh uses. Everything it creates is synthetic.
//
//   node numbers-seed.cjs <instance> install <recipe> [<recipe>...]   recipes from numbers-seeds/
//   node numbers-seed.cjs <instance> remove  <recipe> [<recipe>...]
//   node numbers-seed.cjs <instance> enable|disable <recipe>
//   node numbers-seed.cjs <instance> run <recipe> [wait-seconds]      start one run and wait for it to end
//   node numbers-seed.cjs <instance> start <recipe>                   start one run, do not wait
//   node numbers-seed.cjs <instance> agent-burst <sessions> <calls-per-session> [tool]
//       an agent connects <sessions> times and makes <calls> read-only tool calls each time
//   node numbers-seed.cjs <instance> agent-hold <seconds> [http|ws]
//       an agent connects, makes one read-only call and stays connected
//   node numbers-seed.cjs <instance> state                            counts, for the log
const fs = require("node:fs");
const path = require("node:path");
const N = require("./numbers-lib.cjs");

const SEEDS = path.join(__dirname, "numbers-seeds");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function lockOf(instance) {
  const dir = path.join(N.lib.homeDir(instance), ".claude", "ide");
  const locks = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".lock"))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (locks.length === 0) throw new Error(`no bridge lock for ${instance}`);
  const { authToken } = JSON.parse(fs.readFileSync(path.join(dir, locks[0].f), "utf8"));
  return { port: Number(path.basename(locks[0].f, ".lock")), authToken }; // the token is never printed
}

async function wsAgent(instance) {
  const WebSocket = require("ws");
  const { port, authToken } = lockOf(instance);
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { "x-claude-code-ide-authorization": authToken } });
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
  let nextId = 1;
  const request = (method, params, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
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
  await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "audit-agent", version: "0.0.1" } });
  ws.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  return { request, close: () => ws.close() };
}

async function httpAgent(instance) {
  const { port, authToken } = lockOf(instance);
  let headers = { Authorization: `Bearer ${authToken}` };
  const post = async (body) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    return { res, text };
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "audit-agent-http", version: "0.0.1" } } });
  const sid = init.res.headers.get("mcp-session-id");
  if (sid) headers = { ...headers, "Mcp-Session-Id": sid };
  await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  let id = 2;
  return {
    request: async (method, params) => {
      const r = await post({ jsonrpc: "2.0", id: id++, method, params });
      return { status: r.res.status, bytes: r.text.length };
    },
    close: () => {},
  };
}

async function runsOf(instance, recipe) {
  const d = await N.bridge(instance, "GET", `/runs?recipe=${encodeURIComponent(recipe)}&limit=20`);
  return (d.runs || []).filter((r) => r.recipeName === recipe);
}

(async () => {
  const [instance, action, ...rest] = process.argv.slice(2);
  if (!instance || !action) {
    console.error("usage: node numbers-seed.cjs <instance> install|remove|enable|disable|run|start|agent-burst|agent-hold|state ...");
    process.exit(2);
  }
  if (action === "install") {
    for (const name of rest) {
      const content = fs.readFileSync(path.join(SEEDS, `${name}.yaml`), "utf8");
      const r = await N.bridge(instance, "PUT", `/recipes/${name}`, JSON.stringify({ content }));
      console.log(`install ${name}: ${JSON.stringify(r).slice(0, 200)}`);
    }
  } else if (action === "remove") {
    for (const name of rest) console.log(`remove ${name}: ${JSON.stringify(await N.bridge(instance, "DELETE", `/recipes/${name}`)).slice(0, 200)}`);
  } else if (action === "enable" || action === "disable") {
    console.log(`${action} ${rest[0]}: ${JSON.stringify(await N.bridge(instance, "PATCH", `/recipes/${rest[0]}`, JSON.stringify({ enabled: action === "enable" }))).slice(0, 200)}`);
  } else if (action === "run" || action === "start") {
    const name = rest[0];
    const before = (await runsOf(instance, name)).length;
    const r = await N.bridge(instance, "POST", `/recipes/${name}/run`, "{}");
    console.log(`start ${name}: ${JSON.stringify(r).slice(0, 200)}`);
    if (action === "run") {
      const end = Date.now() + Number(rest[1] || 60) * 1000;
      let rows = [];
      while (Date.now() < end) {
        await sleep(500);
        rows = await runsOf(instance, name);
        if (rows.length > before && rows[0].status !== "running") break;
      }
      const top = rows[0];
      console.log(top ? `run #${top.seq} ${top.recipeName}: status ${top.status}, trigger ${top.trigger}, hadStepErrors ${top.hadStepErrors}, assertionFailures ${(top.assertionFailures || []).length}, steps ${(top.stepResults || []).map((s) => `${s.id}:${s.status}`).join(",")}` : "no run row appeared");
    }
  } else if (action === "agent-burst") {
    const sessions = Number(rest[0] || 1);
    const calls = Number(rest[1] || 10);
    const tool = rest[2] || "getToolCapabilities";
    let ok = 0;
    let failed = 0;
    const t0 = Date.now();
    for (let s = 0; s < sessions; s++) {
      const a = await wsAgent(instance);
      for (let i = 0; i < calls; i++) {
        try {
          const r = await a.request("tools/call", { name: tool, arguments: {} });
          if (r.error || r.result?.isError) failed++;
          else ok++;
        } catch {
          failed++;
        }
      }
      a.close();
      await sleep(300);
    }
    console.log(`agent-burst: ${sessions} session(s) × ${calls} calls of ${tool}: ${ok} answered, ${failed} refused or failed, ${Math.round((Date.now() - t0) / 100) / 10} s`);
  } else if (action === "agent-hold") {
    const seconds = Number(rest[0] || 30);
    const transport = rest[1] || "ws";
    const a = transport === "http" ? await httpAgent(instance) : await wsAgent(instance);
    const r = await a.request("tools/call", { name: "getToolCapabilities", arguments: {} });
    console.log(`agent-hold (${transport}): connected, one call ${r.error ? "refused" : "answered"}; staying ${seconds} s`);
    await sleep(seconds * 1000);
    a.close();
    console.log("agent-hold: left");
  } else if (action === "state") {
    const api = await N.apiSnapshot(instance);
    console.log(JSON.stringify({ runs24h: api.runsDefault24h, halts24h: api.halt24h.total, approvals: api.approvalsCount, recipes: `${api.recipesEnabled}/${api.recipesTotal}`, activity: api.activity, sessions: api.activeSessions, connections: api.healthConnections, disk: N.activityFilesOnDisk(instance).files }, null, 1));
  } else {
    console.error(`unknown action ${action}`);
    process.exit(2);
  }
})().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
