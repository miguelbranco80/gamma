import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { NONE, some } from "@gamma/runtime";
import { variants } from "./variants.mjs";

const waiting = { status: "waiting", reams: 0 };
const short = { status: "short", reams: 0 };
const expired = { status: "expired", reams: 0 };
const ready = reams => ({ status: "ready", reams });
const job = "workbook", press = "north";
const report = (ms, available, slip, fields = {}) => ({
  ms, slip, data: { job, press, available: available === null ? NONE : some(available), ...fields },
});
const pump = (ms, slip) => ({ ms, slip });

// All times are offsets from creation. The default run needs 480 sheets.
const schedules = [
  ["odd-booklets", { pages: 13, copies: 75 }, report(1000, 4, ready(2))],
  ["full-ream", { pages: 200, copies: 5 }, report(1000, 3, ready(1))],
  ["exact-stock", {}, report(1000, 1, ready(1))],
  ["single-sided", { pages: 77, copies: 15, duplex: false }, report(1000, 4, ready(3))],
  ["one-sheet-over", { pages: 167, copies: 3, duplex: false },
    report(1000, 1, short), report(2000, 2, short)],
  ["other-press", {}, report(1000, 3, waiting, { press: "south" }), report(2000, 3, ready(1))],
  ["other-job", {}, report(1000, 3, waiting, { job: "poster" }), report(2000, 3, ready(1))],
  ["unknown-then-known", {}, report(30000, null, waiting), report(60000, 3, ready(1))],
  ["unknown-then-alarm", {}, report(30000, null, waiting), pump(89999, waiting), pump(90000, expired), pump(120000, expired)],
  ["last-millisecond", {}, report(89999, 3, ready(1)), pump(90000, ready(1))],
  ["report-first", {}, report(90000, 3, expired), pump(90000, expired)],
  ["alarm-first", {}, pump(90000, expired), report(90000, 3, expired)],
  ["late", {}, report(90001, 3, expired)],
  ["silent", {}, pump(89999, waiting), pump(90000, expired)],
  ["empty", {}, report(1000, 0, short)],
];

// Specify the changed slips by hand. Every unlisted observation must still agree.
const differences = {
  "pool-copies": { "odd-booklets": [ready(1)] },
  "extra-ream": { "full-ream": [ready(2)] },
  "require-spare": { "exact-stock": [short] },
  "any-press": { "other-press": [ready(1), ready(1)] },
  "missing-is-empty": { "unknown-then-known": [short, short], "unknown-then-alarm": [short, short, short, short] },
  "accept-at-cutoff": { "report-first": [ready(1), ready(1)] },
  "restart-alarm": { "unknown-then-alarm": [waiting, waiting, waiting, expired] },
  "allow-restock": { "one-sheet-over": [waiting, ready(2)], empty: [waiting] },
};

async function exercise({ createPrintDesk, printDeskViews }, variant) {
  let time = 1700000000000;
  const client = createPrintDesk({ db: ":memory:", nowMs: () => time, externals: {} });
  const changed = [];
  try {
    for (const [name, input, ...steps] of schedules) {
      const start = time;
      const read = () => printDeskViews.v1(client.get(name).state);
      client.create(name, { job, press, pages: 24, copies: 40, duplex: true, ...input });
      assert.deepEqual(read(), waiting);
      const actual = [];
      for (const { ms, data } of steps) {
        time = start + ms;
        if (data) client.stock(name, data);
        else await client.runner.pump(name);
        actual.push(read());
      }
      const intended = steps.map(step => step.slip);
      assert.deepEqual(actual, differences[variant.id]?.[name] ?? intended, `${variant.id} / ${name}`);
      if (!isDeepStrictEqual(actual, intended)) changed.push(name);
    }
  } finally {
    await client.close();
  }
  assert.equal(changed[0] ?? null, variant.expected, variant.id);
  console.log(variant.id, changed.length ? changed.join(", ") : "unchanged");
}

const gamma = process.env.GAMMA ?? fileURLToPath(new URL("../../../compiler/target/release/gamma", import.meta.url));
const dir = mkdtempSync(join(import.meta.dirname, ".run-"));
try {
  for (const variant of variants) {
    const input = join(dir, variant.id + ".gamma");
    const output = join(dir, variant.id + ".ts");
    writeFileSync(input, variant.source);
    execFileSync(gamma, ["check", input]);
    execFileSync(gamma, ["build", input, output, "--local"]);
    await exercise(await import(pathToFileURL(output)), variant);
  }
  console.log(`${variants.length} programs × ${schedules.length} SQLite schedules passed`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
