import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import * as readline from "node:readline";
import { EventEmitter } from "node:events";

export interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

/**
 * McpProxy sits between an MCP client (agent) and a real MCP server, both
 * speaking newline-delimited JSON-RPC 2.0 over stdio. It never modifies
 * traffic itself -- classification and interception live in ShadowEngine,
 * which listens on the "tool_call" event and decides what happens next.
 */
export class McpProxy extends EventEmitter {
  private readonly child: ChildProcessWithoutNullStreams;
  private closed = false;

  constructor(command: string, args: string[]) {
    super();
    this.child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    this.child.on("exit", (code, signal) => {
      this.closed = true;
      this.emit("target_exit", { code, signal });
    });

    this.child.on("error", (err) => {
      this.emit("target_error", err);
    });

    this.setupPipelines();
  }

  private setupPipelines(): void {
    // Client -> Target. Every line is inspected; tools/call requests are
    // handed to the caller for classification instead of being forwarded
    // immediately.
    const clientReader = readline.createInterface({ input: process.stdin });
    clientReader.on("line", (line) => {
      if (!line.trim()) return;
      let msg: JsonRpcMessage | null = null;
      try {
        msg = JSON.parse(line);
      } catch {
        // Not valid JSON-RPC -- pass through untouched rather than drop it.
        this.forwardToTarget(line);
        return;
      }
      if (msg && msg.method === "tools/call") {
        this.emit("tool_call", msg, line);
      } else {
        this.forwardToTarget(line);
      }
    });

    // Target -> Client. Responses always flow straight back; ShadowEngine
    // only ever intervenes on the request side.
    const serverReader = readline.createInterface({ input: this.child.stdout });
    serverReader.on("line", (line) => {
      if (!line.trim()) return;
      try {
        const msg: JsonRpcMessage = JSON.parse(line);
        this.emit("server_response", msg);
      } catch {
        // Non-JSON stdout from the target -- still relay it.
      }
      process.stdout.write(line + "\n");
    });

    this.child.stderr.pipe(process.stderr);
  }

  public forwardToTarget(rawLine: string): void {
    if (this.closed) return;
    this.child.stdin.write(rawLine + "\n");
  }

  public replyToClient(msg: JsonRpcMessage): void {
    process.stdout.write(JSON.stringify(msg) + "\n");
  }
}
