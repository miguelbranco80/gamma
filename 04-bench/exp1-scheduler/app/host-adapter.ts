// Host adapter bridging the generated `TaskScheduler` control plane to real I/O:
//   - `Host.log` / `Host.log_reason` -> structured JSON logs
//   - `ChildRuntime.*`               -> real HTTP `fetch()` calls to `child-worker.ts`
//
// Notice how small this file is: the host owns transport, timeouts, and JSON
// serialization, while `gamma-bet1-flat/scheduler.gamma` owns durability, linear child
// cleanup, retries, and recovery state transitions.

import type { EmitCmd, OutboxClaim, RunnerEffects, SendReply } from "../runner/types.ts";

export class ShutdownAbortError extends Error {
  constructor() {
    super("Host adapter aborted during graceful shutdown");
    this.name = "ShutdownAbortError";
  }
}

export interface HttpHostAdapterOptions {
  readonly workerUrl: string;
  readonly shutdownSignal?: AbortSignal;
  readonly logger?: (entry: Record<string, unknown>) => void;
}

interface ChildPayload {
  readonly taskId: string;
  readonly childId: string;
}

export function createHttpHostAdapter(opts: HttpHostAdapterOptions): RunnerEffects {
  const baseUrl = opts.workerUrl.replace(/\/+$/, "");
  const log =
    opts.logger ??
    ((entry: Record<string, unknown>) => {
      process.stdout.write(`${JSON.stringify(entry)}\n`);
    });

  async function postJson(
    path: string,
    claim: OutboxClaim,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const timeoutSignal = AbortSignal.timeout(claim.timeoutMs);
    const signal = opts.shutdownSignal
      ? AbortSignal.any([timeoutSignal, opts.shutdownSignal])
      : timeoutSignal;

    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-instance-id": claim.instanceId,
          "x-attempt-id": String(claim.attemptId),
          "x-claim-gen": String(claim.claimGen),
        },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as Record<string, unknown>;
    } catch (err) {
      if (opts.shutdownSignal?.aborted) {
        throw new ShutdownAbortError();
      }
      log({
        level: "warn",
        msg: "worker_http_error",
        kind: claim.kind,
        instanceId: claim.instanceId,
        attemptId: claim.attemptId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  return {
    execEmit(cmd: EmitCmd): void {
      log({
        ts: new Date().toISOString(),
        emit: cmd.kind,
        payload: cmd.payload,
      });
    },

    async execSend(claim: OutboxClaim): Promise<SendReply> {
      const payload = claim.payload as ChildPayload;

      switch (claim.kind) {
        case "ChildRuntime.run_child": {
          const data = await postJson("/run", claim, {
            taskId: payload.taskId,
            childId: payload.childId,
            safeUntilMs: claim.safeUntilMs,
          });
          if (!data) return { tag: "TimedOut" };
          if (data["status"] === "done" && typeof data["output"] === "string") {
            return { tag: "Done", value: data["output"] };
          }
          if (data["status"] === "failed" && typeof data["reason"] === "string") {
            return { tag: "Failed", value: data["reason"] };
          }
          return { tag: "TimedOut" };
        }

        case "ChildRuntime.probe_child": {
          const data = await postJson("/probe", claim, {
            taskId: payload.taskId,
            childId: payload.childId,
          });
          if (!data) return { tag: "TimedOut" };
          if (data["status"] === "found" && typeof data["output"] === "string") {
            return { tag: "Found", value: data["output"] };
          }
          if (data["status"] === "not_found") {
            return { tag: "NotFound" };
          }
          return { tag: "TimedOut" };
        }

        case "ChildRuntime.cancel_child": {
          const data = await postJson("/cancel", claim, {
            taskId: payload.taskId,
            childId: payload.childId,
          });
          if (!data) return { tag: "TimedOut" };
          if (data["status"] === "drained") {
            return { tag: "Drained" };
          }
          return { tag: "TimedOut" };
        }

        default:
          throw new Error(`Unsupported outbox command kind: ${claim.kind}`);
      }
    },
  };
}
