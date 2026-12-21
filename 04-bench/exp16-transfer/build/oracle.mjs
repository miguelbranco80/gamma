import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const plan = "rev7";
const c0 = { plan, track: "code", index: 0, base: "" };
const a0 = { plan, track: "assets", index: 0, base: "" };
const c1 = { plan, track: "code", index: 1, base: "c0" };
const a1 = { plan, track: "assets", index: 1, base: "a0" };
const parts = { plan, code: "c0", assets: "a0" };

const accepted = (done, bundle) => ({ done, bundle, retried: false });
const first = { code: accepted(1, "c0"), assets: accepted(1, "a0") };
const codeLast = { ...first, code: accepted(2, "c1") };
const assetsLast = { ...first, assets: accepted(2, "a1") };
const complete = progress => ({ status: "Complete", progress, artifact: "pkg7", reason: "" });
const failed = (progress, reason) => ({ status: "Failed", progress, artifact: "", reason });
const cancelled = { status: "Cancelled", progress: first, artifact: "", reason: "" };

// One array per pump. Workers echo the requests they actually received, except
// where a scenario deliberately substitutes a reply from a different job.
const built = (job, bundle, echo = job) => [job, { tag: "Built", value: { job: echo, bundle } }];
const packed = (request, inputs = request) => [request, { tag: "Packed", value: { inputs, artifact: "pkg7" } }];
const busy = request => [request, { tag: "Busy" }];
const start = [built(c0, "c0"), built(a0, "a0")];

const scenarios = [
  {
    name: "code retries on its own base", codeDepth: 2, assetDepth: 1,
    sweeps: [start, [busy(c1)], [built(c1, "c1")], [packed({ ...parts, code: "c1" })]],
    report: complete(codeLast),
  },
  {
    name: "assets finish last", codeDepth: 1, assetDepth: 2,
    sweeps: [start, [built(a1, "a1")], [packed({ ...parts, assets: "a1" })]],
    report: complete(assetsLast),
  },
  {
    name: "assets finish during code retry", codeDepth: 2, assetDepth: 1,
    sweeps: [
      [built(c0, "c0"), busy(a0)], [busy(c1), built(a0, "a0")],
      [built(c1, "c1")], [packed({ ...parts, code: "c1" })],
    ],
    report: complete(codeLast),
  },
  {
    name: "wrong base echoed", codeDepth: 2, assetDepth: 1,
    sweeps: [start, [built(c1, "c1", { ...c1, base: "stale" })]],
    report: failed(first, "wrong code job"),
  },
  {
    name: "broken asset stage", codeDepth: 1, assetDepth: 2,
    sweeps: [start, [[a1, { tag: "Broken" }]]],
    report: failed(first, "assets broken"),
  },
  {
    name: "assembly succeeds on retry", codeDepth: 1, assetDepth: 1,
    sweeps: [start, [busy(parts)], [packed(parts)]],
    report: complete(first),
  },
  {
    name: "assembly exhausts retry", codeDepth: 1, assetDepth: 1,
    sweeps: [start, [busy(parts)], [busy(parts)]],
    report: failed(first, "package exhausted"),
  },
  {
    name: "wrong assets in package", codeDepth: 1, assetDepth: 1,
    sweeps: [start, [packed(parts, { ...parts, assets: "stale" })]],
    report: failed(first, "wrong package inputs"),
  },
  {
    name: "cancel before next stage", codeDepth: 2, assetDepth: 2,
    sweeps: [start, "cancel"], report: cancelled,
  },
  {
    name: "cancel before assembly", codeDepth: 1, assetDepth: 1,
    sweeps: [start, "cancel"], report: cancelled,
  },
];

function mismatch(label, expected, actual) {
  throw new Error(`${label} expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
}

function compare(label, expected, actual) {
  if (isDeepStrictEqual(expected, actual)) return;
  if (expected && actual && typeof expected === "object" && typeof actual === "object") {
    for (const key of Object.keys(expected)) compare(`${label}.${key}`, expected[key], actual[key]);
  }
  mismatch(label, expected, actual);
}

export async function judge(module, dir) {
  const failures = [];
  let pending;
  const answer = request => {
    const index = pending.findIndex(([expected]) => isDeepStrictEqual(expected, request));
    if (index < 0) {
      const sameTrack = pending.find(([expected]) => expected.track === request.track);
      if (sameTrack) compare("worker request", sameTrack[0], request);
      mismatch("worker request", pending.map(([expected]) => expected), request);
    }
    return pending.splice(index, 1)[0][1];
  };
  const Farm = {
    async extend({ job }) { return answer(job); },
    async assemble({ parts }) { return answer(parts); },
  };
  const client = module.createBuild({ db: join(dir, "farm.sqlite"), externals: { Farm } });
  try {
    for (const { name, codeDepth, assetDepth, sweeps, report } of scenarios) {
      try {
        client.create(name, { plan, codeDepth, assetDepth });
        // One extra sweep must find no work after the expected terminal event.
        for (const turn of [...sweeps, []]) {
          if (turn === "cancel") {
            client.cancel(name);
            continue;
          }
          pending = [...turn];
          await client.runner.pump(name);
          if (pending.length) compare("worker request", pending[0][0], "none");
        }
        compare("report", report, module.buildViews.v1(client.get(name).state));
      } catch (error) {
        failures.push(`${name}: ${error.message}`);
      }
    }
  } finally {
    await client.close();
  }
  return { ran: scenarios.length, failures };
}
