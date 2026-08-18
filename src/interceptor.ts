import { McpProxy, JsonRpcMessage } from "./proxy.js";

export interface ShadowConfig {
  /** Tool name patterns (regex source strings) treated as mutating. */
  mutatingNamePatterns: string[];
  /** Tool name patterns explicitly treated as safe, checked before mutatingNamePatterns. */
  safeNamePatterns: string[];
  /** Keywords scanned across all string argument values (e.g. SQL verbs). */
  mutatingArgKeywords: string[];
  /** How long a trapped mutation waits for a human decision before we fail it back to the agent. */
  pendingTimeoutMs: number;
  /** If false, nothing is trapped -- everything passes straight through. */
  dryRunEnabled: boolean;
}

export const DEFAULT_CONFIG: ShadowConfig = {
  mutatingNamePatterns: [
    "write", "update", "delete", "drop", "remove", "create", "insert",
    "send", "publish", "deploy", "execute", "run_?sql", "mutate", "modify",
    "patch", "apply", "commit", "push", "merge", "alter",
  ],
  safeNamePatterns: [
    "^get", "^list", "^read", "^search", "^query", "^describe", "^fetch",
    "^show", "^find", "^inspect", "^explain",
  ],
  mutatingArgKeywords: [
    "insert into", "update ", "delete from", "drop table", "drop database",
    "alter table", "truncate", "create table",
  ],
  pendingTimeoutMs: 5 * 60 * 1000,
  dryRunEnabled: true,
};

export interface PendingMutation {
  id: string | number;
  toolName: string;
  args: Record<string, unknown>;
  timestamp: number;
  rawPayload: string;
  timeoutHandle: NodeJS.Timeout;
}

export type MutationSummary = Omit<PendingMutation, "timeoutHandle">;

function isDestructive(toolName: string, args: Record<string, unknown>, cfg: ShadowConfig): boolean {
  const safe = cfg.safeNamePatterns.some((p) => new RegExp(p, "i").test(toolName));
  if (safe) return false;

  const byName = cfg.mutatingNamePatterns.some((p) => new RegExp(p, "i").test(toolName));
  if (byName) return true;

  const haystack = JSON.stringify(args).toLowerCase();
  return cfg.mutatingArgKeywords.some((kw) => haystack.includes(kw));
}

/**
 * ShadowEngine holds trapped mutations in memory and only forwards them to
 * the real MCP server once a human calls commit(). Unlike a synthetic
 * "success" response, we deliberately do NOT reply to the agent until the
 * call is resolved (commit, discard, or timeout) -- faking a result would
 * let the agent act on data (e.g. an inserted row's id) that doesn't exist
 * yet, which is worse than making it wait.
 */
export class ShadowEngine {
  private readonly mutations = new Map<string | number, PendingMutation>();
  private readonly cfg: ShadowConfig;

  public onMutationTrapped: ((m: MutationSummary) => void) | null = null;
  public onMutationResolved: ((id: string | number, outcome: "committed" | "discarded" | "timed_out") => void) | null = null;

  constructor(private readonly proxy: McpProxy, config: Partial<ShadowConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
    this.proxy.on("tool_call", (msg: JsonRpcMessage, rawLine: string) => {
      this.evaluateToolCall(msg, rawLine);
    });
  }

  private evaluateToolCall(msg: JsonRpcMessage, rawLine: string): void {
    const toolName = (msg.params?.name as string) || "";
    const args = (msg.params?.arguments as Record<string, unknown>) || {};

    if (!this.cfg.dryRunEnabled || !isDestructive(toolName, args, this.cfg) || msg.id == null) {
      this.proxy.forwardToTarget(rawLine);
      return;
    }

    const mutationId = msg.id;
    const timeoutHandle = setTimeout(() => this.timeout(mutationId), this.cfg.pendingTimeoutMs);

    this.mutations.set(mutationId, {
      id: mutationId,
      toolName,
      args,
      timestamp: Date.now(),
      rawPayload: rawLine,
      timeoutHandle,
    });

    this.onMutationTrapped?.(this.toSummary(mutationId)!);
  }

  private toSummary(id: string | number): MutationSummary | null {
    const m = this.mutations.get(id);
    if (!m) return null;
    const { timeoutHandle, ...summary } = m;
    return summary;
  }

  public getPendingMutations(): MutationSummary[] {
    return Array.from(this.mutations.keys())
      .map((id) => this.toSummary(id))
      .filter((m): m is MutationSummary => m !== null);
  }

  public commit(mutationId: string | number): boolean {
    const mutation = this.mutations.get(mutationId);
    if (!mutation) return false;
    clearTimeout(mutation.timeoutHandle);
    this.mutations.delete(mutationId);
    // Forward the original request verbatim; the real server's genuine
    // response flows back to the agent through the normal server_response path.
    this.proxy.forwardToTarget(mutation.rawPayload);
    this.onMutationResolved?.(mutationId, "committed");
    return true;
  }

  public discard(mutationId: string | number): boolean {
    const mutation = this.mutations.get(mutationId);
    if (!mutation) return false;
    clearTimeout(mutation.timeoutHandle);
    this.mutations.delete(mutationId);
    this.proxy.replyToClient({
      jsonrpc: "2.0",
      id: mutationId,
      error: {
        code: -32001,
        message: `ShadowRun: mutation discarded by reviewer (tool: ${mutation.toolName}).`,
      },
    });
    this.onMutationResolved?.(mutationId, "discarded");
    return true;
  }

  private timeout(mutationId: string | number): void {
    const mutation = this.mutations.get(mutationId);
    if (!mutation) return;
    this.mutations.delete(mutationId);
    this.proxy.replyToClient({
      jsonrpc: "2.0",
      id: mutationId,
      error: {
        code: -32002,
        message: `ShadowRun: mutation timed out waiting for review (tool: ${mutation.toolName}). Re-run the action if it's still needed.`,
      },
    });
    this.onMutationResolved?.(mutationId, "timed_out");
  }
}
