// Exercise the exact project a developer gets, in a directory outside this
// workspace. No node_modules, installed Gamma package or global CLI is needed.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";

const bin = resolve(import.meta.dirname, "../compiler/bin");
const env = { ...process.env, PATH: bin + delimiter + process.env.PATH };
// Otherwise nested node --test silently skips all the project's tests.
delete env.NODE_TEST_CONTEXT;
function execute(cwd, name, args, expected = 0) {
  const run = spawnSync(name, args, { cwd, env, encoding: "utf8", timeout: 60000 });
  assert.ifError(run.error);
  assert.equal(run.status, expected, run.stdout + run.stderr);
  return run.stdout + run.stderr;
}

test("per-command help needs neither a program nor a running verifier", () => {
  for (const cmd of ["new", "check", "explain", "build", "run", "compat", "verify", "compose", "observe", "audit", "tla", "lean"]) {
    const first = execute(bin, "gamma", [cmd, "--help"]);
    assert.ok(first.startsWith("gamma " + cmd + " "));
    assert.equal(first, execute(bin, "gamma", ["help", cmd]));
  }
});

function project(t, ...flags) {
  const path = mkdtempSync(join(tmpdir(), "gamma first "));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const dir = join(path, "parcel desk");
  execute(path, "gamma", ["new", ...flags, dir]);
  return dir;
}

test("a new project runs in a sibling directory and cannot replace existing work", t => {
  const dir = project(t);
  assert.match(execute(dir, "npm", ["start"]), /Recovered\s+Label P42/);
  assert.match(execute(dir, "npm", ["test"]), /pass 3\b/);
  assert.match(execute(dir, "gamma", ["explain", "main.gamma", "Printing"]), /enter Recovering/);
  assert.match(execute(dir, "gamma", ["build", "main.gamma", "generated.ts", "--locl"], 2), /--local/);
  const main = join(dir, "main.gamma");
  writeFileSync(main, "keep my work");
  assert.match(execute(dir, "gamma", ["new", dir], 1), /already exists/);
  assert.equal(readFileSync(main, "utf8"), "keep my work");
});

test("the desk test rejects a misreported label independently of the Gamma source", t => {
  const dir = project(t);
  const file = join(dir, "adapters.mjs");
  const source = readFileSync(file, "utf8");
  const changed = source.replace('"Label " + row.parcel', '"wrong label"');
  assert.notEqual(changed, source);
  writeFileSync(file, changed);
  assert.match(execute(dir, "npm", ["test"], 1), /wrong label/);
});

test("the documented edit passes static checks, fails the desk test and has a TLC trace", t => {
  const dir = project(t);
  function verify(expected) {
    const out = join(dir, expected === 0 ? "good" : "bad");
    execute(dir, "npm", ["run", "verify", "--", "--out", out], expected);
    return JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
  }
  const good = verify(0);
  assert.equal(good.status, "bounded");
  assert.equal(good.witnesses[0].status, "reached");
  assert.equal(good.outcomes.name, "Outcome_OneLabel");
  assert.equal(good.outcomes.status, "bounded");
  const history = join("good/outcomes", good.outcomes.examples[1].recovery.evidence);
  assert.equal(JSON.parse(execute(dir, "gamma", ["audit", "main.outcomes.json", history, "--json"])).status, "matched");
  const main = join(dir, "main.gamma");
  const source = readFileSync(main, "utf8");
  const changed = source.replace('Missing => return "Unknown parcel"', "Missing => resume parcel");
  assert.notEqual(changed, source);
  writeFileSync(main, changed);
  execute(dir, "gamma", ["check", "main.gamma"]);
  writeFileSync(join(dir,"before.gamma"), source);
  const review = execute(dir, "gamma", ["review","before.gamma","main.gamma","--brief"], 1);
  assert.match(review, /CHANGED/);
  assert.match(review, /"Unknown parcel" to "Printing label"/);
  const start=/Replay · start (\{.*\}) → Desk\.check::Missing #1 at 0ms/.exec(review);
  assert.ok(start,review);
  const operation=JSON.stringify(["scope","request-1"]),parcel="parcel-1";
  assert.deepEqual(JSON.parse(start[1]),{operation,parcel});
  const pending=/both had Desk\.check #1 pending with (\{.*\})\./.exec(review);
  const extra=/Only the new version had Desk\.issue #2 pending with (\{.*\})\./.exec(review);
  assert.ok(pending && extra,review);
  assert.deepEqual(JSON.parse(pending[1]),{parcel});
  assert.deepEqual(JSON.parse(extra[1]),{key:operation,parcel});
  assert.match(execute(dir, "npm", ["test"], 1), /Unknown parcel/);
  const bad = verify(1);
  assert.equal(bad.status, "counterexample");
  assert.equal(bad.claims.find(c => c.status === "violated")?.name, "Inv_check_first");
  assert.equal(bad.trace.at(-1).event, "Desk.check::Missing");
});

test("a fresh project checks the lookup key and cannot drop the outcome rule", t => {
  const dir = project(t);
  const main = join(dir, "main.gamma");
  const source = readFileSync(main, "utf8");
  const changed = source.replace("Desk.lookup(operation,", 'Desk.lookup("other",');
  assert.notEqual(changed, source);
  writeFileSync(main, changed);
  execute(dir, "gamma", ["check", "main.gamma"]);
  assert.match(execute(dir, "npm", ["run", "verify"], 1), /AuthorizedLookup/);
  writeFileSync(main, source);
  rmSync(join(dir, "main.outcomes.json"));
  assert.match(execute(dir, "npm", ["run", "verify"], 1), /missing required claim Outcome_OneLabel/);
});

test("the event-driven starter saves a shelf and catches early collection", t => {
  const dir = project(t, "--machine");
  const demo = execute(dir, "npm", ["start"]);
  assert.match(demo, /Too early → In transit/);
  assert.match(demo, /Ready for pickup → B12/);
  assert.match(execute(dir, "npm", ["test"]), /pass 2\b/);
  assert.match(execute(dir, "gamma", ["run", "main.gamma", "--db", "jobs.sqlite", "--adapters", "x.mjs"], 1), /gamma new --machine/);
  assert.match(execute(dir, "npm", ["run", "verify"]), /Reach_can_collect \(reached\)/);
  const main = join(dir, "main.gamma");
  const source = readFileSync(main, "utf8");
  const changed = source.replace("ignore Collect", 'on Collect => { enter Collected("unknown") }');
  assert.notEqual(changed, source);
  writeFileSync(main, changed);
  execute(dir, "gamma", ["check", "main.gamma"]);
  assert.match(execute(dir, "npm", ["test"], 1), /In transit/);
  execute(dir, "npm", ["run", "verify", "--", "--out", "evidence"], 1);
  const bad = JSON.parse(readFileSync(join(dir, "evidence/report.json"), "utf8"));
  assert.equal(bad.status, "counterexample");
  assert.equal(bad.claims.find(c => c.status === "violated")?.name, "Inv_arrive_first");
  assert.equal(bad.trace.at(-1).event, "Collect");
});

test("the runtime guide opens the same machine twice from a separate program", t => {
  const dir = project(t, "--machine");
  execute(dir, "npm", ["run", "build"]);
  const guide = readFileSync(resolve(bin, "../../runtime/README.md"), "utf8");
  const section = guide.split("## Using a generated client\n")[1].split("\n## ")[0];
  const example = section.split("```js\n")[1].split("\n```")[0];
  writeFileSync(join(dir, "counter.mjs"), example);
  for (let i = 0; i < 2; i++) {
    assert.match(execute(dir, process.execPath, ["counter.mjs"]), /^B12$/m);
  }
});

test("the JSON in gamma run --help works against the parcel starter", t => {
  const dir = project(t);
  const help = execute(dir, "gamma", ["run", "--help"]);
  const args = help.split("\n").find(line => line.startsWith("  gamma run ")).trim().split(" ").slice(1);
  const lines = help.split("\n").filter(line => line.startsWith("{"));
  const child = spawnSync("gamma", args, {
    cwd: dir, env, encoding: "utf8", input: lines.join("\n") + "\n", timeout: 10000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const [startup, ...responses] = child.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(startup.ready, true);
  assert.equal(responses.length, 7);
  for (const response of responses) assert.equal(response.ok, true, JSON.stringify(response));
  assert.equal(responses[3].value, "Looking up label");
  assert.equal(responses[5].value, "Label P42");
  assert.equal(responses[6].value, false);
});

const root = resolve(bin, "../..");
const payout = "04-bench/exp2-payout/intro";

test("the README machine, edit and policy reproduce the printed crash and TLC traces", t => {
  const doc = readFileSync(join(root, "README.md"), "utf8");
  const blocks = lang => doc.split("```" + lang + "\n").slice(1).map(s => s.split("\n```")[0]);
  const code = prefix => blocks("gamma").find(s => s.startsWith(prefix));
  const source = code("module Payout") + "\n";
  assert.equal(source, readFileSync(join(root, payout, "payout.gamma"), "utf8"));
  const paying = code("state Paying {");
  assert.ok(source.includes(paying.replace(/^/gm, "  ")), "The visible handler must match the runnable example");
  const fullPolicy = readFileSync(join(root, "04-bench/exp2-payout/payout.policy"), "utf8").split("\n");
  const limits = code("invariant payment_limit:").split("\n");
  assert.equal(limits.length, 2);
  for (const line of limits) assert.ok(fullPolicy.includes("  " + line), line);
  assert.equal(code("contract {") + "\n", readFileSync(join(root, payout, "payout.policy"), "utf8"));

  const dir = mkdtempSync(join(tmpdir(), "gamma-readme-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "payout.gamma");
  const guide = readFileSync(join(root, payout, "README.md"), "utf8");
  const action = guide.split("```tla\n")[1].split("\n```")[0];
  writeFileSync(file, source + "\n" + code("contract {") + "\n");
  execute(dir, "gamma", ["tla", file, "model"]);
  assert.ok(readFileSync(join(dir, "model/Payout.tla"), "utf8").includes(action));

  const missing = source.replace("{TimedOut | UncertainCrash}", "TimedOut");
  writeFileSync(file, missing);
  assert.match(execute(dir, "gamma", ["check", file], 1), /E0602[\s\S]*UncertainCrash/);
  const retry = code("on Bank.pay::UncertainCrash");
  writeFileSync(file, missing.replace("on Bank.pay::TimedOut", retry + "\n    on Bank.pay::TimedOut"));
  execute(dir, "gamma", ["check", file]);
  const bad = JSON.parse(execute(dir, "gamma", ["verify", file, "--json",
    "--policy", join(root, payout, "payout.policy")], 1));
  assert.equal(bad.claims.find(c => c.status === "violated")?.name, "Inv_no_blind_retry");
  assert.equal(bad.trace.at(-1).event, "Bank.pay::UncertainCrash");

  const [crash, verdict] = blocks("text");
  assert.equal(execute(root, "npm", ["run", "--silent", "demo"]).trim(), crash);
  assert.equal(execute(root, "npm", ["run", "--silent", "demo", "--", "--verify"]).trim(), crash + "\n\n" + verdict);
});

test("the payout demo notices a bank that records one cent too much", t => {
  const tmp = mkdtempSync(join(tmpdir(), "gamma-bank-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  symlinkSync(resolve(bin, ".."), join(tmp, "compiler"), "dir");
  const dir = join(tmp, payout);
  mkdirSync(dir, { recursive: true });
  for (const f of ["demo.mjs", "payout.gamma"]) copyFileSync(join(root, payout, f), join(dir, f));
  const adapter = readFileSync(join(root, payout, "worker.mjs"), "utf8");
  const changed = adapter.replace(".run(id, cents)", ".run(id, cents + 1)");
  assert.notEqual(changed, adapter);
  writeFileSync(join(dir, "worker.mjs"), changed);
  assert.match(execute(dir, process.execPath, ["demo.mjs"], 1), /4201/);
});
