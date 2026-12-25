#!/usr/bin/env node
// A stand-in for the model CLI, for an audit machine that has no signed-in
// model. Linked as `claude` on the audit PATH so that the bridge's subprocess
// driver can run an agent step end to end without any real model, account or
// network call.
//
// It answers three invocations and refuses everything else:
//   claude --version      -> a version string
//   claude auth status    -> signed in (the newcomer being modelled is)
//   claude -p ...         -> reads the prompt on stdin and replies with fixed,
//                            plainly synthetic text in the stream-json shape
//                            the driver parses
//
// STANDIN_DELAY_MS (default 2500) is how long it "thinks", so that a screen's
// in-progress state can be seen. A prompt containing [[standin:fail]] makes it
// report an error, for walking a failed agent step.
const args = process.argv.slice(2);

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

if (args.includes("--version") || args.includes("-v")) {
  process.stdout.write("0.0.0-audit-standin (stand-in model CLI)\n");
  process.exit(0);
}

if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(
    `${JSON.stringify({ loggedIn: true, authMethod: "audit-standin" })}\n`,
  );
  process.exit(0);
}

if (!args.includes("-p") && !args.includes("--print")) {
  process.stderr.write(
    "stand-in model CLI: only --version, `auth status` and -p are implemented on the audit machine\n",
  );
  process.exit(1);
}

let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  prompt += chunk;
});
process.stdin.on("end", () => {
  const delay = Number(process.env.STANDIN_DELAY_MS ?? "2500");
  const sessionId = "standin-session-0001";
  out({ type: "system", subtype: "init", session_id: sessionId });
  setTimeout(() => {
    if (prompt.includes("[[standin:fail]]")) {
      out({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        result: "stand-in model: asked to fail",
        session_id: sessionId,
        num_turns: 1,
        duration_ms: delay,
      });
      process.exit(1);
    }
    const firstLine = (prompt.trim().split("\n")[0] ?? "").slice(0, 80);
    const text = [
      "Stand-in reply: the audit machine has no signed-in model.",
      `1. The step's prompt was ${prompt.length} characters long.`,
      `2. It began: "${firstLine}"`,
      "3. A real model would answer the prompt here.",
      "4. Nothing below this line is real analysis.",
      "5. End of stand-in reply.",
    ].join("\n");
    out({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text }] },
      session_id: sessionId,
    });
    out({
      type: "result",
      subtype: "success",
      is_error: false,
      result: text,
      session_id: sessionId,
      usage: {
        input_tokens: Math.ceil(prompt.length / 4),
        output_tokens: Math.ceil(text.length / 4),
      },
      total_cost_usd: 0,
      num_turns: 1,
      duration_ms: delay,
    });
    process.exit(0);
  }, delay);
});
