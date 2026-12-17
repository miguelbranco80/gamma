import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Audio } from "./audio.mjs";
import { examples, takeBytes } from "./oracle.mjs";

async function exercise({ createCueMeter, cueMeterViews }, audio, example, dir) {
  const { name, early, late, first, count, peak, result, restart } = example;
  const take = join(dir, "voice.s16le");
  writeFileSync(take, example.bytes == null ? takeBytes() : Buffer.alloc(example.bytes));
  const db = restart ? join(dir, "meter.sqlite") : ":memory:";
  const calls = [];
  const hold = Promise.withResolvers();
  const started = Promise.withResolvers();
  let now = 1000;
  const id = "cursor";
  const view = () => cueMeterViews.v1(client.get(id).state);
  const externals = {
    Audio: {
      async length(args, ctx) {
        calls.push(["length", args, ctx.timeoutMs]);
        started.resolve();
        await hold.promise;
        return example.timeout === "length" ? { tag: "TimedOut" } : audio.length(args);
      },
      async peak(args, ctx) {
        calls.push(["peak", args, ctx.timeoutMs, view()]);
        // The request has left. Further edits cannot move this reading.
        client.seek(id, { frame: 0 });
        client.jog(id, { by: 1 });
        return example.timeout === "peak" ? { tag: "TimedOut" } : audio.peak(args);
      },
    },
  };
  const open = () => createCueMeter({ db, nowMs: () => now, externals });
  let client = open();
  const move = (input, eventId) => "frame" in input
    ? client.seek(id, input, { eventId })
    : client.jog(id, input, { eventId });
  try {
    client.create(id, { take });
    const opening = client.runner.pump(id);
    await Promise.race([started.promise, opening]);
    assert.deepEqual(view(), { tag: "Loading" });
    const deferred = early.map((input, i) => move(input, String(i)).deferred);
    now += 700;
    if (restart) {
      const aborted = assert.rejects(opening, { name: "ShutdownAbortError" });
      await client.close();
      await aborted;
      hold.resolve();
      client = open();
      assert.equal(move(early[0], "0").duplicate, true);
      await client.runner.pump(id);
    } else {
      hold.resolve();
      await opening;
    }
    assert.deepEqual(deferred, early.map(() => true), "buffered while opening");
    const lookup = ["length", { take }, 5000];
    const expected = restart ? [lookup, lookup] : [lookup];

    const window = { first, count };
    if (first !== undefined) {
      if (late) {
        now += 299;
        move(late, "last");
      }
      assert.deepEqual(view(), { tag: "Cue", value: first }, "parked cursor");
      assert.deepEqual(client.get(id).wake, { kind: "DueAt", dueAtMs: now + 300, timerName: "Settled" });
      now += 299;
      await client.runner.pump(id);
      assert.deepEqual(calls, expected, "no early sample");
      if (example.truncate) truncateSync(take, 2 * (first + count - 1));
      now++;
      await client.runner.pump(id);
      if (count !== undefined) {
        expected.push(["peak", { take, window }, 5000, { tag: "Sampling", value: window }]);
      }
    }

    assert.deepEqual(calls, expected, "adapter requests and pending display");
    assert.deepEqual(view(), result ? { tag: result } : { tag: "ResultReady", value: { window, peak } }, name);
    assert.equal(client.get(id).wake.kind, "Blocked");
  } finally {
    hold.resolve();
    await client.close();
  }
}

export async function failures(program, audio = Audio) {
  const failed = new Map();
  const dir = mkdtempSync(join(import.meta.dirname, ".cue-meter-"));
  try {
    for (const example of examples) {
      try {
        await exercise(program, audio, example, dir);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failed.set(example.name, error);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return failed;
}
