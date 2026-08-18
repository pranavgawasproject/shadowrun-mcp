// Smoke test: spawns the built proxy (which itself spawns test/mock-server.cjs
// as the "real" MCP server), drives it over stdio like an agent would, and
// exercises the dashboard WebSocket to commit/discard trapped mutations.
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");
const WebSocket = require("ws");

const PORT = 4141; // avoid clashing with a real dev instance on 4040
const ROOT = __dirname + "/..";

function log(...a) { console.log("[smoke]", ...a); }
function fail(msg) { console.error("[smoke] FAIL:", msg); process.exitCode = 1; }

async function main() {
  const proxy = spawn(
    process.execPath,
    [path.join(ROOT, "dist/index.js"), process.execPath, path.join(ROOT, "test/mock-server.cjs")],
    { env: { ...process.env, SHADOWRUN_PORT: String(PORT) }, stdio: ["pipe", "pipe", "pipe"] }
  );

  const stdoutLines = readline.createInterface({ input: proxy.stdout });
  const responses = new Map(); // id -> message
  const waiters = new Map(); // id -> resolve fn
  stdoutLines.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    responses.set(msg.id, msg);
    const w = waiters.get(msg.id);
    if (w) { waiters.delete(msg.id); w(msg); }
  });

  proxy.stderr.on("data", (d) => process.stdout.write("[proxy-stderr] " + d));

  function send(msg) {
    proxy.stdin.write(JSON.stringify(msg) + "\n");
  }

  function waitForResponse(id, timeoutMs) {
    if (responses.has(id)) return Promise.resolve(responses.get(id));
    return new Promise((resolve) => {
      waiters.set(id, resolve);
      setTimeout(() => { waiters.delete(id); resolve(null); }, timeoutMs);
    });
  }

  // Give the proxy + mock server + dashboard server a moment to boot.
  await new Promise((r) => setTimeout(r, 500));

  // --- Test 1: read-only call passes straight through ---
  send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_files", arguments: { dir: "/tmp" } } });
  const r1 = await waitForResponse(1, 2000);
  if (r1 && r1.result) {
    log("PASS: read-only call passed through immediately ->", JSON.stringify(r1.result));
  } else {
    fail("read-only call did not get a response");
  }

  // --- Test 2: destructive call is trapped (no immediate response) ---
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "delete_file", arguments: { path: "/tmp/important.txt" } } });
  const r2 = await waitForResponse(2, 800);
  if (r2 === null) {
    log("PASS: destructive call produced no response yet (trapped, not faked)");
  } else {
    fail("destructive call got an immediate response: " + JSON.stringify(r2));
  }

  // --- Connect to dashboard WebSocket, confirm the mutation shows up ---
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const initMsg = await new Promise((resolve) => {
    ws.on("open", () => {});
    ws.on("message", (data) => resolve(JSON.parse(data.toString())));
  });

  if (initMsg.type === "INIT" && initMsg.data.some((m) => m.id === 2 && m.toolName === "delete_file")) {
    log("PASS: dashboard INIT shows the trapped mutation ->", JSON.stringify(initMsg.data));
  } else {
    fail("dashboard did not report the trapped mutation: " + JSON.stringify(initMsg));
  }

  // --- Test 3: commit releases it, and the real (mock) result flows back ---
  const syncAfterCommit = new Promise((resolve) => {
    ws.once("message", (data) => resolve(JSON.parse(data.toString())));
  });
  ws.send(JSON.stringify({ action: "COMMIT", id: 2 }));
  const r2after = await waitForResponse(2, 2000);
  const sync1 = await syncAfterCommit;

  if (r2after && r2after.result && String(r2after.result.content[0].text).startsWith("EXECUTED:delete_file")) {
    log("PASS: committed mutation was forwarded and real result returned ->", r2after.result.content[0].text);
  } else {
    fail("commit did not forward correctly: " + JSON.stringify(r2after));
  }
  if (sync1.type === "SYNC" && sync1.data.length === 0) {
    log("PASS: dashboard SYNC shows mutation cleared after commit");
  } else {
    fail("dashboard did not clear after commit: " + JSON.stringify(sync1));
  }

  // --- Test 4: discard returns a JSON-RPC error, never touches the target ---
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "drop_table", arguments: { table: "users" } } });
  await new Promise((r) => setTimeout(r, 300)); // let it get trapped
  const syncAfterDiscard = new Promise((resolve) => {
    ws.once("message", (data) => resolve(JSON.parse(data.toString())));
  });
  ws.send(JSON.stringify({ action: "DISCARD", id: 3 }));
  const r3 = await waitForResponse(3, 1500);
  await syncAfterDiscard;

  if (r3 && r3.error && r3.error.code === -32001) {
    log("PASS: discarded mutation returned a JSON-RPC error, tool never executed ->", r3.error.message);
  } else {
    fail("discard did not behave as expected: " + JSON.stringify(r3));
  }

  ws.close();
  proxy.kill();
  log(process.exitCode ? "SMOKE TEST: FAILURES ABOVE" : "SMOKE TEST: ALL PASSED");
}

main().catch((err) => { console.error(err); process.exit(1); });
