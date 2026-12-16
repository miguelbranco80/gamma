// A model path can end in a source-impossible state. A proof excluding
// that endpoint does not by itself rule out another way to meet a witness.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const read = f => readFileSync(f, "utf8");
const safe = read(join(import.meta.dirname, "timing/safe.gamma"));
const policy = read(join(import.meta.dirname, "timing/board.policy"));
const tie = safe.replace("a < b", "a <= b");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-witness-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, body, mode) => writeFileSync(join(dir,name),body,{ mode });
  save("owner.policy",policy);
  const invoke = (args, status, env = process.env) => {
    const r = spawnSync(gamma, args, { cwd: dir, encoding: "utf8", env, timeout: 120000, maxBuffer: 32 << 20 });
    assert.ifError(r.error);
    assert.equal(r.status, status, r.stderr + r.stdout.slice(0,800));
    return r.stdout;
  };
  const json = (args, status, env) => JSON.parse(invoke([...args, "--json"], status, env));
  return { save, dir, invoke, json };
}

test("public policy rejects a source-impossible tie while retaining the bounded evidence", t => {
  const { save, dir, json } = fixture(t);
  save("safe.gamma",safe);
  save("biased.gamma",tie);
  const args = ["--policy","owner.policy","--require","Reach_can_tie"];
  const ok = json(["verify","safe.gamma",...args],0);
  assert.equal(ok.status,"bounded");
  assert.equal(ok.witnesses[0].sourceCheck.status,"not-excluded");
  const bad = json(["verify","biased.gamma",...args,"--out","evidence"],1);
  assert.equal(bad.status,"unverified");
  assert.equal(bad.controlStatus,"bounded");
  assert.equal(bad.policyPreservation.status,"preserved");
  assert.ok(bad.claims.every(c=>c.status==="bounded"));
  assert.deepEqual(bad.diagnostics.map(d=>[d.code,d.file,d.line]), [["E0827","owner.policy",4]]);
  const [w, first, second] = bad.witnesses;
  assert.equal(w.status,"refuted");
  assert.equal(w.modelStatus,"reached");
  assert.equal(w.trace.at(-1).views["v1.result"],"Tie");
  assert.deepEqual(w.sourceCheck.candidateStates,["Tie"]);
  assert.deepEqual(w.sourceCheck.excludedStates,["Tie"]);
  assert.ok([first,second].every(item=>item.status==="reached" && item.sourceCheck.status==="not-excluded"));
  const archive = name => read(join(dir,"evidence",name));
  const states = JSON.parse(archive("witness-states.json"));
  assert.equal(states.digest,w.sourceCheck.digest);
  const proof = archive(states.proof.file);
  assert.equal(createHash("sha256").update(proof).digest("hex"),w.sourceCheck.certificate);
  const replay = spawnSync("z3",["-in","-smt2"],{encoding:"utf8",input:proof});
  assert.equal(replay.status,0,replay.stderr);
  assert.deepEqual(replay.stdout.trim().split(/\r?\n/),["sat","unsat"]);
});

test("inline witness without --require blocks review even with identical executable decisions", t => {
  const { save, json, invoke } = fixture(t);
  save("old.gamma",tie+"\ncontract { witness finished: is_terminal }\n");
  save("new.gamma",tie+"\ncontract { witness draw: in Tie }\n");
  const text = invoke(["verify","new.gamma"],1);
  assert.match(text,/E0827.*Reach_draw/);
  assert.match(text,/refuted.*model only/);
  const report = json(["review","new.gamma"],1);
  assert.equal(report.status,"failed");
  const { currentContract, currentInduction } = report.evidence;
  assert.equal(currentContract.witnesses[0].sourceCheck.digest,currentInduction.digest);
  const both = json(["review","old.gamma","new.gamma"],1);
  assert.equal(both.status,"failed");
  assert.equal(both.evidence.proof.status,"proved");
  assert.equal(both.evidence.previousContract.status,"inventory");
  const back = json(["review","new.gamma","old.gamma"],1);
  assert.equal(back.evidence.previousContract.status,"inventory");
  assert.equal(back.status,"review");
});

const alternate = `module Choice
version 1
fn never(x: Int) -> Bool { x < 5 && x > 7 }
event { End }
states v1 { Waiting terminal Impossible terminal Real }
machine Choice(n: Int) {
  init() => { if never(n) { enter Impossible } else { enter Waiting } }
  state Waiting { on End => enter Real }
}
view v1 -> String {
  Waiting => "pending"
  Impossible | Real => "done"
}`;

test("a second matching state survives exclusion of the first concrete model path", t => {
  const { save, json } = fixture(t);
  save("a.gamma",alternate+`
contract {
  witness public: view(v1) == "done"
  witness history: !seen(End) || in Real
  witness direct: is_terminal && !(in Real)
  witness impossible: in Impossible || (in Impossible && seen(End))
}`);
  const r = json(["verify","a.gamma"],1);
  const [choice,history,direct,either] = r.witnesses;
  assert.equal(choice.status,"reached",JSON.stringify(r.diagnostics));
  assert.equal(choice.trace.at(-1).state,"Impossible");
  assert.deepEqual(choice.sourceCheck.candidateStates,["Impossible","Real"]);
  assert.deepEqual(choice.sourceCheck.excludedStates,["Impossible"]);
  assert.deepEqual(choice.sourceCheck.traceExclusions,["Impossible"]);
  assert.equal(choice.sourceCheck.status,"not-excluded");
  assert.equal(history.status,"reached");
  assert.equal(direct.status,"refuted");
  assert.equal(either.status,"refuted");
});

test("a hypothetical-only constructor in a reachable state remains explicitly unproved", t => {
  const { save, json, invoke } = fixture(t);
  save("reply.gamma",`module ResultDesk
version 1
fn never(x: Int) -> Bool { x < 5 && x > 7 }
type Decision = Accept | Reject
states v1 { terminal Done(Decision) }
machine ResultDesk(x: Int) {
  init() => enter Done(if never(x) { Reject } else { Accept })
}
view v1 -> String { Done(d) => match d { Reject => "no" Accept => "yes" } }
contract { witness negative: view(v1) == "no" }`);
  const a = json(["verify","reply.gamma"],0);
  const [w] = a.witnesses;
  assert.equal(w.status,"reached");
  assert.equal(w.modelStatus,"reached");
  assert.equal(w.sourceCheck.status,"not-excluded");
  assert.deepEqual(w.sourceCheck.excludedStates,[]);
  assert.match(invoke(["verify","reply.gamma"],0),/model only, no execution established/);
});

test("missing solver stays optional, ordinary TLC and --automatic do not start the helper", t => {
  const { save,dir,json } = fixture(t);
  const env = { ...process.env, PATH:dir+":"+process.env.PATH };
  save("a.gamma",tie+"\ncontract { witness draw: in Tie }\n");
  save("z3","#!/bin/sh\nexit 127\n",0o755);
  const skipped = json(["verify","a.gamma"],0,env);
  assert.equal(skipped.witnesses[0].sourceCheck.status,"unavailable");
  assert.equal(skipped.witnesses[0].modelStatus,"reached");
  save("node","#!/bin/sh\necho called > entered\nexit 127\n",0o755);
  save("b.gamma",safe+"\ncontract { invariant same: always (in First ==> is_terminal) }\n");
  assert.equal(json(["verify","b.gamma"],0,env).status,"bounded");
  assert.equal(json(["verify","a.gamma","--automatic"],0,env).status,"analyzed");
  assert.equal(existsSync(join(dir,"entered")),false);
});
