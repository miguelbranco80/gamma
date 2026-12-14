// Public policy and recipient assumptions are separate review inputs.
// A correct interpreter running a different problem is insufficient evidence.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";

const applications = [
  {
    name: "payments", concurrent: "SameBatch", dir: "04-bench/exp4-payments", caller: "payout-v2", worker: "writer",
    invariants: ["PaidHasEntry", "NegativeHasNoPosting"], outcomes: { BothPaid: ["Paid", "Paid"] },
    intent: "da3b3bdc72adc0cc954852e0953db45befb3ff454b9a4ad20c34154c3fa038f3",
    policy: "7ab63b51240526aaec6a0cb93df350ab718c244587ad38c950e91adbdaea48e2",
    recipient: "26208f40d2270f5868e4fe44fc5a361a475e132c5f3e00bf6794865e872e5611",
  },
  {
    name: "publisher", concurrent: "StaleProposal", dir: "04-bench/exp5-publish", caller: "publish", worker: "indexer",
    invariants: ["OneWinner", "PublishedHasRevision", "ConflictHasWinner"],
    outcomes: { FirstWins: ["Published", "Conflict"], SecondWins: ["Conflict", "Published"] },
    intent: "a3709557ed4044aff6b3c8b3f262484b51fc261cc798cb96f5e555cce5df1ed9",
    policy: "51d0c7430ccf669e8db6a8e2adba9d8e6cb8d844d5f2d46527dc3dbaad38dd59",
    recipient: "3ae30bfca8980e85f66e7fe45bd58d3c027880b0cc94beada4937012ce8d46c8",
  },
];

export const pairs = applications.flatMap(pair => [pair, {
  ...pair, independent: true, name: pair.name + "-independent",
}]);

export const controls = {
  "wrong-head": ["sample-mismatch", "queued_item"],
  "wrong-channel": ["sample-mismatch", "write_queued"],
  "duplicate-ticket": ["invalid", "distinct scoped request"],
  "duplicate-ticket-independent": ["invalid", "distinct scoped request"],
  "missing-property": ["invalid", "Unstated"],
  "lost-write": ["counterexample", "Completes"],
  "false-winner": ["counterexample", "OneWinner"],
  "no-approval-progress": ["counterexample", "Completes"],
  "no-lookup-progress": ["counterexample", "Completes"],
  "no-watch-progress": ["counterexample", "Completes"],
  "no-watch-progress-split": ["counterexample", "Completes"],
  "no-inspect-progress": ["counterexample", "Completes"],
  "no-head-progress": ["counterexample", "Completes"],
  "no-find-progress": ["counterexample", "Completes"],
  "no-commit-progress": ["counterexample", "Completes"],
  "no-present-object": ["unverified", "Batch12"],
  "stale-update": ["counterexample", "PublishedHasRevision"],
  "batch-as-key": ["counterexample", "Completes"],
  "reverse-queue": ["counterexample", "Ownership"],
};

export function histories(pair) {
  const queue = pair.independent ? ["Overlap", pair.concurrent] : ["Batch12", "Batch21", "SeparateBatches"];
  return [...queue, ...Object.keys(pair.outcomes)];
}

export function replayCoverage(pair, report, tables) {
  const expected = histories(pair);
  if (!isDeepStrictEqual(Object.keys(report.witnesses).sort(), expected.sort()) ||
      !isDeepStrictEqual(Object.keys(report.replayed).sort(), expected)) return false;
  for (const name of expected) {
    const trace = report.witnesses[name];
    if (!trace.length || trace.length !== report.replayed[name]) return false;
    const last = trace.at(-1);
    if (pair.independent && !trace.every(step => step.stores?.length === 2)) return false;
    if (name === "Overlap") {
      if (!last.stores.every((s, k) => s.worker && isDeepStrictEqual(s.active, [k + 1]))) return false;
    } else if (name === "SameBatch") {
      const writes = trace.flatMap((step, index) => {
        if (!step.event.startsWith("Storage.write::") || !index) return [];
        const worker = trace[index - 1].stores[step.caller - 1].worker;
        return [[step.caller, tables.worker.nodes[worker].seq]];
      });
      if (!isDeepStrictEqual(writes.sort(), [[1, 1], [2, 1]])) return false;
      const views = last.pc.map((n, i) => tables.callers[i].nodes[n].view);
      if (!isDeepStrictEqual(views.sort(), ["Paid", "Posted"])) return false;
    } else if (name === "StaleProposal") {
      const waiting = last.stores.findIndex(s => tables.worker.nodes[s.worker].effect === "Repository.apply/empty");
      if (waiting < 0 || tables.callers[1 - waiting].nodes[last.pc[1 - waiting]].view !== "Published") return false;
    } else if (name === "Batch12" || name === "Batch21") {
      if (last.event !== "Flush" || !isDeepStrictEqual(last.active, name === "Batch12" ? [1, 2] : [2, 1])) return false;
    } else if (name === "SeparateBatches") {
      const flushes = trace.filter(step => step.event === "Flush");
      if (flushes.length !== 2 || flushes.some(step => step.active.length !== 1) ||
          !isDeepStrictEqual(flushes.flatMap(step => step.active).sort(), [1, 2]) || last.event !== "Flush") return false;
    } else {
      const views = last.pc.map((n, i) => tables.callers[i].nodes[n].view);
      if (!isDeepStrictEqual(views, pair.outcomes[name])) return false;
    }
  }
  return true;
}

export function evidence(pair, dir, owner) {
  const json = name => JSON.parse(readFileSync(join(dir, name), "utf8"));
  const report = json("report.json");
  const properties = ["Ownership", "Enabled", ...pair.invariants, "Completes"];
  const workers = pair.independent ? 2 : 1;
  const ok = report.schema === 1 && report.deployment === (pair.independent ? "independent" : "shared") &&
    isDeepStrictEqual(report.placement, { distinctTickets: 2, ownerByClient: [1, workers], reassignment: false }) &&
    isDeepStrictEqual(report.bounds, { clients: 2, callsPerClient: 1, workers, batchSize: 2 / workers, time: 0, attempt: 1 }) &&
    report.status === "bounded" && report.tlc.states > 0 && !report.tlc.violated &&
    report.file === join(pair.dir, pair.caller + ".gamma") && report.writer === join(pair.dir, pair.worker + ".gamma") &&
    report.inputs.contract === owner.contract && report.inputs.examples === owner.examples &&
    ["intent", "policy", "recipient"].every(key => report.inputs[key] === pair[key]) &&
    report.modelHash === createHash("sha256").update(readFileSync(join(dir, "Pair.tla"))).digest("hex") &&
    isDeepStrictEqual(report.properties, properties) && report.worker.batches === 6 &&
    replayCoverage(pair, report, json("transitions.json"));
  return { name: "Replayed " + pair.name + " histories", ok, pair: pair.name, workers, states: report.tlc.states,
    histories: Object.keys(report.replayed).length, steps: Object.values(report.replayed).reduce((n, m) => n + m, 0) };
}
