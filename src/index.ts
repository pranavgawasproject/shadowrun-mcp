#!/usr/bin/env node
import { createServer } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { McpProxy } from "./proxy.js";
import { ShadowEngine, DEFAULT_CONFIG } from "./interceptor.js";
import { DASHBOARD_HTML } from "./dashboard.js";

const DASHBOARD_PORT = Number(process.env.SHADOWRUN_PORT || 4040);
const DASHBOARD_HOST = "127.0.0.1"; // never bind 0.0.0.0 -- this is a local trust boundary

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Usage: shadowrun <command> [...args]");
  console.error("Example: shadowrun npx -y @modelcontextprotocol/server-postgres postgresql://localhost:5432/devdb");
  process.exit(1);
}

const [targetCommand, ...targetArgs] = args;

const proxy = new McpProxy(targetCommand, targetArgs);
const engine = new ShadowEngine(proxy, {
  dryRunEnabled: process.env.SHADOWRUN_DRY_RUN !== "false",
  pendingTimeoutMs: DEFAULT_CONFIG.pendingTimeoutMs,
});

proxy.on("target_exit", ({ code, signal }: { code: number | null; signal: string | null }) => {
  process.stderr.write(`[shadowrun] target process exited (code=${code} signal=${signal})\n`);
  process.exit(code ?? 0);
});

proxy.on("target_error", (err: Error) => {
  process.stderr.write(`[shadowrun] failed to start target: ${err.message}\n`);
  process.exit(1);
});

// --- Local dashboard: HTTP page + WebSocket sync, loopback-only ---
const httpServer = createServer((req, res) => {
  if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(DASHBOARD_HTML);
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

const wss = new WebSocketServer({ server: httpServer });

function broadcastSync(): void {
  const payload = JSON.stringify({ type: "SYNC", data: engine.getPendingMutations() });
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  });
}

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "INIT", data: engine.getPendingMutations() }));

  ws.on("message", (raw) => {
    let msg: { action?: string; id?: string | number };
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.action === "COMMIT" && msg.id != null) engine.commit(msg.id);
    if (msg.action === "DISCARD" && msg.id != null) engine.discard(msg.id);
  });
});

engine.onMutationTrapped = () => broadcastSync();
engine.onMutationResolved = () => broadcastSync();

httpServer.listen(DASHBOARD_PORT, DASHBOARD_HOST, () => {
  process.stderr.write(
    `[shadowrun] proxying "${targetCommand} ${targetArgs.join(" ")}" — review pending mutations at http://${DASHBOARD_HOST}:${DASHBOARD_PORT}\n`
  );
});
