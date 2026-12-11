// Standalone external HTTP worker representing the remote `ChildRuntime` service.
//
// Exposes:
//   POST /run      — executes a child job (optionally holds the HTTP reply to test mid-flight
//                    cancellations or real `kill -9` crashes after execution but before ack)
//   POST /probe    — readonly lookup returning `found` + output or `not_found`
//   POST /cancel   — cancels/drains the child job and returns `drained`
//   POST /config   — test control: `{ holdRunReply?: boolean, failChildId?: string | null }`
//   POST /release  — test control: releases held `/run` HTTP replies
//   GET  /stats    — inspects per-child execution, probe, and cancel counters
//   GET  /health   — liveness check

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface WorkerJobRecord {
  status: "done" | "failed" | "cancelled";
  output: string | null;
  reason: string | null;
  runCount: number;
  probeCount: number;
  cancelCount: number;
  lastAttemptId: string | null;
}

export interface WorkerConfig {
  holdRunReply: boolean;
  failChildId: string | null;
}

interface ParkedReply {
  readonly childId: string;
  readonly send: () => void;
}

export interface ChildWorkerHandle {
  readonly url: string;
  readonly port: number;
  readonly server: http.Server;
  getStats(): { config: WorkerConfig; jobs: Record<string, WorkerJobRecord>; parkedCount: number };
  setConfig(partial: Partial<WorkerConfig>): void;
  releaseAll(childId?: string): number;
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

export async function startChildWorker(opts: { port?: number; host?: string } = {}): Promise<ChildWorkerHandle> {
  const host = opts.host ?? "127.0.0.1";
  const requestedPort = opts.port ?? 0;

  const config: WorkerConfig = {
    holdRunReply: false,
    failChildId: null,
  };
  const jobs = new Map<string, WorkerJobRecord>();
  const parked = new Set<ParkedReply>();

  function releaseAll(childId?: string): number {
    let released = 0;
    for (const entry of [...parked]) {
      if (childId === undefined || entry.childId === childId) {
        parked.delete(entry);
        entry.send();
        released += 1;
      }
    }
    return released;
  }

  function getOrCreateProbeRecord(childId: string): WorkerJobRecord | undefined {
    return jobs.get(childId);
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`);
      const method = req.method ?? "GET";

      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "GET" && url.pathname === "/stats") {
        const jobObj: Record<string, WorkerJobRecord> = {};
        for (const [k, v] of jobs.entries()) {
          jobObj[k] = { ...v };
        }
        sendJson(res, 200, { config: { ...config }, jobs: jobObj, parkedCount: parked.size });
        return;
      }

      if (method === "POST" && url.pathname === "/config") {
        const body = await readJsonBody(req);
        if (typeof body["holdRunReply"] === "boolean") config.holdRunReply = body["holdRunReply"];
        if (typeof body["failChildId"] === "string" || body["failChildId"] === null) {
          config.failChildId = body["failChildId"] as string | null;
        }
        sendJson(res, 200, { config: { ...config } });
        return;
      }

      if (method === "POST" && url.pathname === "/release") {
        const body = await readJsonBody(req);
        const childId = typeof body["childId"] === "string" ? body["childId"] : undefined;
        const released = releaseAll(childId);
        sendJson(res, 200, { released });
        return;
      }

      if (method === "POST" && url.pathname === "/run") {
        const body = await readJsonBody(req);
        const childId = String(body["childId"] ?? "");
        const attemptHeader = req.headers["x-attempt-id"];
        const attemptId = typeof attemptHeader === "string" ? attemptHeader : null;

        // Execute and persist the side effect in worker state immediately.
        const shouldFail = config.failChildId === childId;
        const existing = jobs.get(childId);
        const record: WorkerJobRecord = existing ?? {
          status: shouldFail ? "failed" : "done",
          output: shouldFail ? null : `artifact:${childId}`,
          reason: shouldFail ? "worker_rejected" : null,
          runCount: 0,
          probeCount: 0,
          cancelCount: 0,
          lastAttemptId: attemptId,
        };
        record.runCount += 1;
        record.lastAttemptId = attemptId;
        if (shouldFail) {
          record.status = "failed";
          record.output = null;
          record.reason = "worker_rejected";
        } else {
          record.status = "done";
          record.output = `artifact:${childId}`;
          record.reason = null;
        }
        jobs.set(childId, record);

        const replyBody = shouldFail
          ? { status: "failed", reason: record.reason }
          : { status: "done", output: record.output };

        if (!config.holdRunReply) {
          sendJson(res, 200, replyBody);
          return;
        }

        const entry: ParkedReply = {
          childId,
          send: () => sendJson(res, 200, replyBody),
        };
        parked.add(entry);
        res.on("close", () => {
          parked.delete(entry);
        });
        return;
      }

      if (method === "POST" && url.pathname === "/probe") {
        const body = await readJsonBody(req);
        const childId = String(body["childId"] ?? "");
        const record = getOrCreateProbeRecord(childId);
        if (!record) {
          sendJson(res, 200, { status: "not_found" });
          return;
        }
        record.probeCount += 1;
        if (record.status === "done" && record.output !== null) {
          sendJson(res, 200, { status: "found", output: record.output });
          return;
        }
        sendJson(res, 200, { status: "not_found" });
        return;
      }

      if (method === "POST" && url.pathname === "/cancel") {
        const body = await readJsonBody(req);
        const childId = String(body["childId"] ?? "");
        const record = jobs.get(childId) ?? {
          status: "cancelled" as const,
          output: null,
          reason: null,
          runCount: 0,
          probeCount: 0,
          cancelCount: 0,
          lastAttemptId: null,
        };
        record.cancelCount += 1;
        record.status = "cancelled";
        jobs.set(childId, record);

        // Flush any parked `/run` response to exercise late-reply fencing in the scheduler.
        releaseAll(childId);
        sendJson(res, 200, { status: "drained" });
        return;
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
    throw new Error("Failed to bind child worker TCP port");
  }

  return {
    url: `http://${host}:${addr.port}`,
    port: addr.port,
    server,
    getStats() {
      const jobObj: Record<string, WorkerJobRecord> = {};
      for (const [k, v] of jobs.entries()) {
        jobObj[k] = { ...v };
      }
      return { config: { ...config }, jobs: jobObj, parkedCount: parked.size };
    },
    setConfig(partial: Partial<WorkerConfig>) {
      if (partial.holdRunReply !== undefined) config.holdRunReply = partial.holdRunReply;
      if (partial.failChildId !== undefined) config.failChildId = partial.failChildId;
    },
    releaseAll,
    async close() {
      releaseAll();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const port = Number(process.env["WORKER_PORT"] ?? "4010");
  const worker = await startChildWorker({ port });
  process.stdout.write(`WORKER_LISTENING ${worker.url}\n`);
  const shutdown = () => {
    void worker.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
