// Real HTTP microservice wiring the compiled `TaskScheduler` control plane
// (`gamma-bet1-flat/generated/task-scheduler.ts`) to SQLite (`WAL`, `synchronous=FULL`),
// a `wake()`-driven background `pump-loop.ts`, and `host-adapter.ts`.
//
// Routes:
//   GET  /health
//   POST /tasks              { taskId, childId, safeWindowMs? }
//   POST /tasks/:id/approve  { approver, eventId? }
//   POST /tasks/:id/cancel   { eventId? }
//   POST /tasks/:id/ping     { eventId? }
//   GET  /tasks/:id

import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  gammaGeneratedScheduler,
  type TaskSchedulerInitArgs,
  type TaskSchedulerStateV2,
} from "../gamma-bet1-flat/generated/task-scheduler.ts";
import { createRunner, type GammaRunner } from "../runner/runner.ts";
import { SqliteGammaStore } from "../runner/sqlite-store.ts";
import { NONE, some } from "../runner/types.ts";
import { createHttpHostAdapter } from "./host-adapter.ts";
import { createPumpLoop, type PumpLoop } from "./pump-loop.ts";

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
  readonly runner: GammaRunner<TaskSchedulerStateV2, TaskSchedulerInitArgs>;
  readonly pumpLoop: PumpLoop;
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

export async function startSchedulerServer(
  opts: SchedulerServerOptions,
): Promise<SchedulerServerHandle> {
  const host = opts.host ?? "127.0.0.1";
  const requestedPort = opts.port ?? 0;
  const bootId = opts.bootId ?? `boot-${crypto.randomUUID().slice(0, 8)}`;

  const shutdownController = new AbortController();
  const store = new SqliteGammaStore({
    dbPath: opts.dbPath,
    bootId,
  });

  const effects = createHttpHostAdapter({
    workerUrl: opts.workerUrl,
    shutdownSignal: shutdownController.signal,
    logger: opts.quiet ? () => {} : undefined,
  });

  const runner = createRunner(gammaGeneratedScheduler, store, effects);
  const pumpLoop = createPumpLoop(runner);

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`);
      const method = req.method ?? "GET";
      const segments = url.pathname.split("/").filter(Boolean);

      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, bootId });
        return;
      }

      // POST /tasks
      if (method === "POST" && segments.length === 1 && segments[0] === "tasks") {
        const body = await readJsonBody(req);
        const taskId = body["taskId"];
        const childId = body["childId"];
        const safeWindowMs = body["safeWindowMs"];

        if (typeof taskId !== "string" || !taskId || typeof childId !== "string" || !childId) {
          sendJson(res, 400, { error: "taskId and childId (non-empty strings) are required" });
          return;
        }
        if (safeWindowMs !== undefined && (typeof safeWindowMs !== "number" || safeWindowMs < 0)) {
          sendJson(res, 400, { error: "safeWindowMs must be a non-negative number when provided" });
          return;
        }
        if (runner.getState(taskId) !== null) {
          sendJson(res, 409, { error: `Task already exists: ${taskId}` });
          return;
        }

        const acc = runner.create(taskId, {
          taskId,
          childId,
          safeWindowMs: safeWindowMs !== undefined ? some(safeWindowMs) : NONE,
        });
        pumpLoop.nudge();

        sendJson(res, 202, {
          taskId,
          accepted: acc.accepted,
          version: acc.version,
          state: acc.state,
          wake: runner.wake(taskId),
        });
        return;
      }

      // GET /tasks/:id
      if (method === "GET" && segments.length === 2 && segments[0] === "tasks") {
        const taskId = decodeURIComponent(segments[1]!);
        const cur = runner.getState(taskId);
        if (!cur) {
          sendJson(res, 404, { error: `Task not found: ${taskId}` });
          return;
        }
        sendJson(res, 200, {
          taskId,
          version: cur.version,
          schemaVer: cur.schemaVer,
          state: cur.state,
          wake: runner.wake(taskId),
        });
        return;
      }

      // POST /tasks/:id/(approve|cancel|ping)
      if (method === "POST" && segments.length === 3 && segments[0] === "tasks") {
        const taskId = decodeURIComponent(segments[1]!);
        const action = segments[2]!;
        if (runner.getState(taskId) === null) {
          sendJson(res, 404, { error: `Task not found: ${taskId}` });
          return;
        }

        const body = await readJsonBody(req);
        const eventId = typeof body["eventId"] === "string" ? body["eventId"] : undefined;

        if (action === "approve") {
          const approver = body["approver"];
          if (typeof approver !== "string" || !approver) {
            sendJson(res, 400, { error: "approver (non-empty string) is required" });
            return;
          }
          const acc = runner.dispatch(taskId, { kind: "Approve", payload: approver, eventId });
          pumpLoop.nudge();
          sendJson(res, 202, {
            taskId,
            accepted: acc.accepted,
            duplicate: acc.duplicate,
            deferred: acc.deferred,
            version: acc.version,
            state: acc.state,
            wake: runner.wake(taskId),
          });
          return;
        }

        if (action === "cancel") {
          const acc = runner.dispatch(taskId, { kind: "Cancel", eventId });
          pumpLoop.nudge();
          sendJson(res, 202, {
            taskId,
            accepted: acc.accepted,
            duplicate: acc.duplicate,
            deferred: acc.deferred,
            version: acc.version,
            state: acc.state,
            wake: runner.wake(taskId),
          });
          return;
        }

        if (action === "ping") {
          const acc = runner.dispatch(taskId, { kind: "Ping", eventId });
          pumpLoop.nudge();
          sendJson(res, 202, {
            taskId,
            accepted: acc.accepted,
            duplicate: acc.duplicate,
            deferred: acc.deferred,
            version: acc.version,
            state: acc.state,
            wake: runner.wake(taskId),
          });
          return;
        }
      }

      sendJson(res, 404, { error: "not_found" });
    })().catch((err: unknown) => {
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

  // Resume any active/abandoned work left in SQLite from prior boots immediately.
  pumpLoop.start();

  return {
    url: `http://${host}:${addr.port}`,
    port: addr.port,
    bootId,
    runner,
    pumpLoop,
    async close() {
      shutdownController.abort();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await pumpLoop.stop();
      store.close();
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
