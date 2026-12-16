// Real HTTP microservice consuming the generated `createTaskScheduler(...)` client.
//
// Notice what is NOT here:
//   - No manual SQLite schema or outbox plumbing
//   - No manual background pump loop or `nudge()` calls
//   - No stringly-typed event envelopes or `claim.kind` switches
//   - No manual AbortController / ShutdownAbortError wiring
//
// Routes:
//   GET  /health
//   POST /tasks              { taskId, childId, safeWindowMs? }
//   POST /tasks/:id/approve  { approver, eventId? }
//   POST /tasks/:id/cancel   { eventId? }
//   POST /tasks/:id/ping     { eventId? }
//   GET  /tasks/:id

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  InstanceAlreadyExistsError,
  InstanceNotFoundError,
  NONE,
  some,
  type SendContext,
} from "@gamma/runtime";
import {
  createTaskScheduler,
  type TaskSchedulerClient,
} from "./generated/task-scheduler.ts";

export interface SchedulerServerOptions {
  readonly port?: number;
  readonly host?: string;
  readonly dbPath: string;
  readonly workerUrl: string;
  readonly bootId?: string;
  readonly quiet?: boolean;
}

export interface SchedulerServerHandle {
  readonly url: string;
  readonly port: number;
  readonly bootId: string;
  readonly tasks: TaskSchedulerClient;
  close(): Promise<void>;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function postWorker(
  baseUrl: string,
  route: string,
  body: Record<string, unknown>,
  ctx: SendContext,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-instance-id": ctx.instanceId,
        "x-attempt-id": String(ctx.attemptId),
        "x-claim-gen": String(ctx.claimGen),
      },
      body: JSON.stringify(body),
      signal: ctx.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function startSchedulerServer(
  opts: SchedulerServerOptions,
): Promise<SchedulerServerHandle> {
  const host = opts.host ?? "127.0.0.1";
  const requestedPort = opts.port ?? 0;
  const workerBase = opts.workerUrl.replace(/\/+$/, "");
  const log = opts.quiet
    ? () => {}
    : (entry: Record<string, unknown>) => {
        process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
      };

  // Wire ONLY the typed I/O functions declared by `external Host` and `external ChildRuntime`
  // in `scheduler.gamma`. `@gamma/runtime` owns SQLite, the wake()-driven pump, and shutdown.
  const tasks = createTaskScheduler({
    db: opts.dbPath,
    bootId: opts.bootId,
    externals: {
      Host: {
        log: ({ event, taskId }) => log({ event, taskId }),
        logReason: ({ event, reason }) => log({ event, reason }),
      },
      ChildRuntime: {
        async runChild({ taskId, childId }, ctx) {
          const data = await postWorker(workerBase, "/run", { taskId, childId, safeUntilMs: ctx.safeUntilMs }, ctx);
          if (data?.["status"] === "done" && typeof data["output"] === "string") {
            return { tag: "Done", value: data["output"] };
          }
          if (data?.["status"] === "failed" && typeof data["reason"] === "string") {
            return { tag: "Failed", value: data["reason"] };
          }
          return { tag: "TimedOut" };
        },

        async probeChild({ taskId, childId }, ctx) {
          const data = await postWorker(workerBase, "/probe", { taskId, childId }, ctx);
          if (data?.["status"] === "found" && typeof data["output"] === "string") {
            return { tag: "Found", value: data["output"] };
          }
          if (data?.["status"] === "not_found") {
            return { tag: "NotFound" };
          }
          return { tag: "TimedOut" };
        },

        async cancelChild({ taskId, childId }, ctx) {
          const data = await postWorker(workerBase, "/cancel", { taskId, childId }, ctx);
          if (data?.["status"] === "drained") {
            return { tag: "Drained" };
          }
          return { tag: "TimedOut" };
        },
      },
    },
  });

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`);
      const method = req.method ?? "GET";
      const segments = url.pathname.split("/").filter(Boolean);

      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, bootId: tasks.bootId });
        return;
      }

      if (method === "POST" && segments.length === 1 && segments[0] === "tasks") {
        const body = await readJsonBody(req);
        const taskId = body["taskId"];
        const childId = body["childId"];
        const safeWindowMs = body["safeWindowMs"];

        if (typeof taskId !== "string" || !taskId || typeof childId !== "string" || !childId) {
          sendJson(res, 400, { error: "taskId and childId (non-empty strings) are required" });
          return;
        }
        if (safeWindowMs !== undefined && (typeof safeWindowMs !== "number" || !Number.isSafeInteger(safeWindowMs) || safeWindowMs < 0)) {
          sendJson(res, 400, { error: "safeWindowMs must be a non-negative safe integer when provided" });
          return;
        }

        const acc = tasks.create(taskId, {
          taskId,
          childId,
          safeWindowMs: safeWindowMs !== undefined ? some(safeWindowMs) : NONE,
        });
        sendJson(res, 202, {
          taskId,
          accepted: acc.accepted,
          version: acc.version,
          state: acc.state,
          wake: tasks.get(taskId)?.wake,
        });
        return;
      }

      if (method === "GET" && segments.length === 2 && segments[0] === "tasks") {
        const taskId = decodeURIComponent(segments[1]!);
        const snap = tasks.get(taskId);
        if (!snap) {
          sendJson(res, 404, { error: `Task not found: ${taskId}` });
          return;
        }
        sendJson(res, 200, { taskId, ...snap });
        return;
      }

      if (method === "POST" && segments.length === 3 && segments[0] === "tasks") {
        const taskId = decodeURIComponent(segments[1]!);
        const action = segments[2]!;
        const body = await readJsonBody(req);
        const eventId = typeof body["eventId"] === "string" ? body["eventId"] : undefined;

        if (action === "approve") {
          const approver = body["approver"];
          if (typeof approver !== "string" || !approver) {
            sendJson(res, 400, { error: "approver (non-empty string) is required" });
            return;
          }
          const acc = tasks.approve(taskId, approver, { eventId });
          sendJson(res, 202, { taskId, ...acc, wake: tasks.get(taskId)?.wake });
          return;
        }

        if (action === "cancel") {
          const acc = tasks.cancel(taskId, { eventId });
          sendJson(res, 202, { taskId, ...acc, wake: tasks.get(taskId)?.wake });
          return;
        }

        if (action === "ping") {
          const acc = tasks.ping(taskId, { eventId });
          sendJson(res, 202, { taskId, ...acc, wake: tasks.get(taskId)?.wake });
          return;
        }
      }

      sendJson(res, 404, { error: "not_found" });
    })().catch((err: unknown) => {
      if (err instanceof InstanceAlreadyExistsError) {
        sendJson(res, 409, { error: err.message });
        return;
      }
      if (err instanceof InstanceNotFoundError) {
        sendJson(res, 404, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind scheduler HTTP port");
  }

  // Resume any active/abandoned work left in SQLite from prior boots automatically.
  tasks.start();

  return {
    url: `http://${host}:${addr.port}`,
    port: addr.port,
    bootId: tasks.bootId,
    tasks,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await tasks.close();
    },
  };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const port = Number(process.env["PORT"] ?? "4000");
  const dbPath = process.env["DB_PATH"] ?? "./scheduler.sqlite";
  const workerUrl = process.env["WORKER_URL"] ?? "http://127.0.0.1:4010";
  const bootId = process.env["BOOT_ID"];
  const quiet = process.env["QUIET"] === "1";

  const srv = await startSchedulerServer({ port, dbPath, workerUrl, bootId, quiet });
  process.stdout.write(`LISTENING ${srv.url} bootId=${srv.bootId} db=${dbPath}\n`);

  const shutdown = () => {
    void srv.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
