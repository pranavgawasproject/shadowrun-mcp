// Minimal stand-in for a real MCP server: reads newline-delimited JSON-RPC
// from stdin, replies to tools/call with a canned "executed" result after a
// short delay (to simulate real I/O latency).
const readline = require("node:readline");

const rl = readline.createInterface({ input: process.stdin });

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  if (msg.method === "tools/call" && msg.id != null) {
    const { name, arguments: args } = msg.params || {};
    setTimeout(() => {
      const reply = {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [
            { type: "text", text: `EXECUTED:${name}:${JSON.stringify(args || {})}` },
          ],
          isError: false,
        },
      };
      process.stdout.write(JSON.stringify(reply) + "\n");
    }, 50);
  }
});
