// A model path can end in a source-impossible state. A proof excluding
// that endpoint does not by itself rule out another way to meet a witness.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";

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

const desk = `module ResultDesk
version 1
fn never(x: Int) -> Bool { x < 5 && x > 7 }
type Decision = Accept | Reject
states v1 { terminal Done(Decision) }
machine ResultDesk(x: Int) {
  init() => enter Done(if never(x) { Reject } else { Accept })
}
view v1 -> String { Done(d) => match d { Reject => "no" Accept => "yes" } }
contract { witness negative: view(v1) == "no" }`;

// Compare the public view and actual saved constructor with an independent
// table of expected decisions. No witness or solver assignments as inputs.
async function decisions(file, rows) {
  const { bindings: { resultDeskMachine:m, resultDeskViews:v } } = await compile(gamma,file);
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"results", nowMs:()=>0 });
  try {
    for (const [i,[x,name,answer,event]] of rows.entries()) {
      const key = String(i);
      db.createInstance(m,key,{x});
      if (event) assert.ok(db.dispatchEvent(m,key,{kind:event}).accepted);
      const { state } = db.getState(key);
      assert.equal(state.value.tag,name);
      assert.deepEqual(v.v1(state),answer);
    }
  } finally { db.close(); }
}

test("exclude a hypothetical result inside a reachable terminal, keep the matching mutation", async t => {
  const { save, dir, json, invoke } = fixture(t);
  save("reply.gamma",desk);
  const a = json(["verify","reply.gamma","--out","evidence"],1);
  const [w] = a.witnesses;
  assert.equal(w.status,"refuted");
  assert.equal(w.modelStatus,"reached");
  assert.equal(w.sourceCheck.status,"refuted");
  assert.deepEqual(w.sourceCheck.candidateStates,["Done"]);
  assert.deepEqual(w.sourceCheck.excludedStates,[]);
  assert.deepEqual(w.sourceCheck.candidateResults,["Done.Reject"]);
  assert.deepEqual(w.sourceCheck.excludedResults,["Done.Reject"]);
  assert.deepEqual(w.sourceCheck.traceExclusions,["Done.Reject"]);
  assert.match(invoke(["verify","reply.gamma"],1),/E0827.*Done\.Reject/);
  const archive = name => read(join(dir,"evidence",name));
  const table = JSON.parse(archive("witness-states.json"));
  assert.deepEqual(table.states[0].results,[{name:"Accept",excluded:false},{name:"Reject",excluded:true}]);
  const proof = archive(table.proof.file);
  assert.equal(createHash("sha256").update(proof).digest("hex"),w.sourceCheck.certificate);
  const z3 = input => spawnSync("z3",["-in","-smt2"],{encoding:"utf8",input}).stdout.trim().split(/\r?\n/);
  assert.deepEqual(z3(proof),["sat","unsat"]);
  // Reverse only the asserted result inside the final check.
  const [,bit] = proof.match(/; result Done\.Reject = (\w+)\n/);
  const flipped = proof.replace("(= " + bit + " false)","(= " + bit + " true)");
  assert.deepEqual(z3(flipped),["sat","sat"]);
  await decisions(join(dir,"reply.gamma"),[-4,4,5,7,8].map(x=>[x,"Accept","yes"]));
  save("mutant.gamma",desk.replace("&&","||"));
  const [real] = json(["verify","mutant.gamma"],0).witnesses;
  assert.equal(real.sourceCheck.status,"not-excluded");
  assert.deepEqual(real.sourceCheck.excludedResults,[]);
  await decisions(join(dir,"mutant.gamma"),[[4,"Reject","no"],[5,"Accept","yes"],[8,"Reject","no"]]);
});

test("every public field and negation must use one result, keeping all constructors with the same label", async t => {
  const { save, dir, json } = fixture(t);
  const code = desk.slice(0,desk.indexOf("view v1"))
    .replace("Accept | Reject","Accept | Reject | Retry")
    .replace("else { Accept }","else { if x == 17 { Retry } else { Accept } }");
  save("shared.gamma",code+`
type Reply { label: String, final: Bool }
view v1 -> Reply {
  Done(d) => match d {
    Reject => Reply { label:"no", final:true }
    Retry => Reply { label:"no", final:false }
    Accept => Reply { label:"yes", final:true }
  }
}
contract {
  witness either: view(v1.label) == "no"
  witness strict: !(view(v1.label) == "yes") && view(v1.final) == true
  witness retry: view(v1.label) != "yes" && !(view(v1.final) == true)
}`);
  const [either,strict,retry] = json(["verify","shared.gamma"],1).witnesses;
  assert.equal(either.sourceCheck.status,"not-excluded");
  assert.deepEqual(either.sourceCheck.candidateResults,["Done.Reject","Done.Retry"]);
  assert.deepEqual(either.sourceCheck.excludedResults,["Done.Reject"]);
  assert.equal(strict.status,"refuted");
  assert.deepEqual(strict.sourceCheck.candidateResults,["Done.Reject"]);
  assert.equal(retry.sourceCheck.status,"not-excluded");
  assert.deepEqual(retry.sourceCheck.candidateResults,["Done.Retry"]);
  // TLC can choose a different constructor for a shared public label.
  // Only the actual input yielding Retry establishes the positive case.
  assert.equal(either.execution.status,
    either.trace[0].viewVariant === "Reject" ? "other-execution" : "replayed");
  assert.deepEqual(either.execution.inputs[0].init,{x:17});
  assert.deepEqual(either.execution.observed.views.v1,{label:"no",final:false});
  assert.equal(strict.execution,undefined);
  assert.equal(retry.execution.status,"replayed");
  assert.deepEqual(retry.execution.proof.atoms.map(a=>a.holds),[false,false]);
  assert.equal(retry.execution.proof.holds,true);
  await decisions(join(dir,"shared.gamma"),[[17,"Retry",{label:"no",final:false}],[16,"Accept",{label:"yes",final:true}]]);
});

test("a second incoming route or an opaque helper keeps a constructor open", async t => {
  const { save, dir, json } = fixture(t);
  const routes = desk
    .replace("states v1 {","event { Check Stop }\nstates v1 { Waiting(Nat)")
    .replace("init() => enter Done(if never(x) { Reject } else { Accept })",`init() => enter Waiting(1)
  state Waiting(saved) {
    on Check => enter Done(if never(x) { Reject } else { Accept })
    on Stop => enter Done(if saved == 0 { Reject } else { Accept })
  }`).replace("String { Done","String { Waiting => \"pending\" Done");
  save("routes.gamma",routes);
  assert.equal(json(["verify","routes.gamma"],1).witnesses[0].status,"refuted");
  save("active.gamma",routes.replace("Waiting(1)","Waiting(0)"));
  const [active] = json(["verify","active.gamma"],0).witnesses;
  assert.equal(active.sourceCheck.status,"not-excluded");
  await decisions(join(dir,"active.gamma"),[[4,"Accept","yes","Check"],[4,"Reject","no","Stop"]]);
  const words = desk.replaceAll("x: Int","x: String");
  save("prefix.gamma",words.replace("x < 5 && x > 7",'"p:" + x == "p:odd"'));
  const [prefix] = json(["verify","prefix.gamma"],0).witnesses;
  assert.equal(prefix.sourceCheck.status,"not-excluded");
  assert.deepEqual(prefix.sourceCheck.excludedResults,[]);
  await decisions(join(dir,"prefix.gamma"),[["odd","Reject","no"],["other","Accept","yes"]]);
  save("opaque.gamma",words.replace("x < 5 && x > 7",'"p:" + x == x + "p:"'));
  const [open] = json(["verify","opaque.gamma","--out","opaque"],0).witnesses;
  const evidence = JSON.parse(read(join(dir,"opaque","witness-states.json")));
  assert.ok(evidence.gaps.some(g=>g.includes("Either result branch")));
  assert.equal(open.sourceCheck.status,"not-excluded");
  assert.deepEqual(open.sourceCheck.excludedResults,[]);
  await decisions(join(dir,"opaque.gamma"),[["p:","Reject","no"],["other","Accept","yes"]]);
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

const label = guard => desk.replaceAll("x: Int","x: String").replace("x < 5 && x > 7",guard);

test("a word equation can exclude a model violation without changing the TLC verdict", async t => {
  const { save, dir, json } = fixture(t);
  const source = label('x + "@" + x == "x@y"').replace('witness negative: view(v1) == "no"',
    'invariant accepted: always (view(v1) == "yes")');
  save("label.gamma",source);
  const report = json(["verify","label.gamma","--out","label"],1);
  assert.equal(report.status,"counterexample");
  const [{sourceCheck,execution}] = report.claims;
  assert.equal(sourceCheck.status,"all-excluded");
  assert.deepEqual(sourceCheck.excludedResults,["Done.Reject"]);
  assert.equal(execution.status,"unreplayed");
  const proof = read(join(dir,"label","witness-states.smt2"));
  assert.equal(createHash("sha256").update(proof).digest("hex"),sourceCheck.certificate);
  const solve = input => {
    const r = spawnSync("z3",["-in","-smt2","-T:8"],{input,encoding:"utf8"});
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim().split(/\r?\n/);
  };
  assert.deepEqual(solve(proof),["sat","unsat"]);
  // Change only the final UTF-16 unit of the literal from y to x.
  assert.deepEqual(solve(proof.replace("(seq.unit 121)","(seq.unit 120)")),["sat","sat"]);
  save("match.gamma",source.replace("x@y","x@x"));
  const [match] = json(["verify","match.gamma"],1).claims;
  assert.equal(match.sourceCheck.status,"not-excluded");
  assert.equal(match.execution.status,"replayed");
  await decisions(join(dir,"match.gamma"),[["x","Reject","no"],["y","Accept","yes"]]);
});

test("consecutive uses of one handler can supply different words", async t => {
  const { save, dir, json } = fixture(t);
  save("reuse.gamma",`module Reuse
version 1
event { Add(String) }
states v1 { Collect(String) terminal Hit terminal Impossible }
machine Reuse() {
  init() => enter Collect("")
  state Collect(last) {
    on Add(next) => {
      let odd = next + next == "abc"
      if last == "a" && last + next == "ab" { enter Hit }
      else { if odd || last + last == "ab" { enter Impossible } else { enter Collect(next) } }
    }
  }
}
contract { witness pair: in Hit witness odd: in Impossible }`);
  const [hit,odd] = json(["verify","reuse.gamma"],1).witnesses;
  assert.equal(hit.sourceCheck.status,"not-excluded");
  assert.equal(odd.status,"refuted");
  assert.deepEqual(odd.sourceCheck.excludedStates,["Impossible"]);
  const { bindings:{reuseMachine:m} } = await compile(gamma,join(dir,"reuse.gamma"));
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"next",nowMs:()=>0});
  t.after(()=>db.close());
  db.createInstance(m,"key",{});
  for (const [payload,tag] of [["a","Collect"],["b","Hit"]]) {
    assert.ok(db.dispatchEvent(m,"key",{kind:"Add",payload}).accepted);
    assert.equal(db.getState("key").state.tag,tag);
  }
});

test("two equations share a helper argument only if the caller passed the same input", async t => {
  const { save, dir, json } = fixture(t);
  const source = label('x + x == "aa" && y + y == "bb"')
    .replaceAll("x: String","x: String, y: String").replace("never(x)","never(x,x)");
  save("same.gamma",source);
  const [same] = json(["verify","same.gamma"],1).witnesses;
  assert.equal(same.sourceCheck.status,"refuted");
  save("different.gamma",source.replace("never(x,x)","never(x,y)"));
  const [different] = json(["verify","different.gamma"],0).witnesses;
  assert.equal(different.sourceCheck.status,"not-excluded");
  const { bindings:{resultDeskMachine:m} } = await compile(gamma,join(dir,"different.gamma"));
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"separate",nowMs:()=>0});
  t.after(()=>db.close());
  db.createInstance(m,"key",{x:"a",y:"b"});
  assert.equal(db.getState("key").state.value.tag,"Reject");
});

test("unknown pieces, oversized targets and incomplete certificates leave the word witness open", t => {
  const { save, dir, json } = fixture(t);
  save("unknown.gamma",label('choose(x) + choose(x) == "ab"').replace("fn never",
    'fn choose(x:String) -> String { if x == "b" { "b" } else { "a" } }\nfn never'));
  const [unknown] = json(["verify","unknown.gamma"],0).witnesses;
  assert.equal(unknown.sourceCheck.status,"not-excluded");
  save("long.gamma",label('x + x == "'+"a".repeat(129)+'"'));
  const [long] = json(["verify","long.gamma"],0).witnesses;
  assert.equal(long.sourceCheck.status,"not-excluded");
  assert.equal(long.execution.status,"unreplayed");
  // Even if candidate checks succeeded, the complete all-step recheck
  // must finish before an impossible word can exclude a result.
  save("z3",`#!/bin/sh
PATH="\${PATH#*:}"
if [ "$1" = "--version" ]; then exec z3 "$@"; fi
input=$(cat)
case "$input" in
  *"Can init or any step break"*) echo > interrupted; echo sat; echo timeout ;;
  *) printf '%s\\n' "$input" | z3 "$@" ;;
esac
`,0o755);
  save("short.gamma",label('x + x == "abc"'));
  const env = {...process.env,PATH:dir+":"+process.env.PATH};
  const [short] = json(["verify","short.gamma"],0,env).witnesses;
  assert.ok(existsSync(join(dir,"interrupted")));
  assert.equal(short.sourceCheck.status,"unavailable");
  assert.equal(short.execution.status,"unreplayed");
});

for (const copy of [false,true]) test("a local enum helper keeps its choices and guard proof " +
  (copy ? "through a let alias" : "at the call site"), async t => {
  const { save, dir, json } = fixture(t);
  const decision = copy ? `{
    let answer = decide(x)
    let original = answer
    let x = "changed"
    let answer = Accept
    enter Done(original)
  }` : "enter Done(decide(x))";
  const source = `module ResultDesk
version 1
type Decision = Accept | Reject
type Answer = Decision
fn decide(x:String) -> Answer {
  let word = x + x
  if word == "ab" { Reject } else { Accept }
}
states v1 { terminal Done(Decision) }
machine ResultDesk(x:String) { init() => ${decision} }
view v1 -> String { Done(d) => match d { Reject => "no" Accept => "yes" } }`;
  save("word.policy",'contract { witness reject: view(v1) == "no" }');
  save("reject.gamma",source);
  const policy = ["--policy","word.policy"];
  const proof = json(["verify","reject.gamma",...policy,"--out","evidence"],1);
  assert.equal(proof.policyPreservation.status,"preserved");
  assert.equal(proof.policyPreservation.states,1);
  assert.equal(proof.policyPreservation.observedStates,2);
  const [no] = proof.witnesses;
  assert.equal(no.modelStatus,"reached");
  assert.equal(no.status,"refuted");
  assert.deepEqual(no.sourceCheck.excludedResults,["Done.Reject"]);
  const smt = read(join(dir,"evidence","witness-states.smt2"));
  assert.equal(createHash("sha256").update(smt).digest("hex"),no.sourceCheck.certificate);
  const solve = input => spawnSync("z3",["-in","-smt2","-T:8"],{input,encoding:"utf8"}).stdout.trim();
  assert.equal(solve(smt),"sat\nunsat");
  assert.equal(solve(smt.replace("(seq.unit 98)","(seq.unit 97)")),"sat\nsat");
  await decisions(join(dir,"reject.gamma"),[["a","Accept","yes"],["b","Accept","yes"]]);
  save("match.gamma",source.replace('"ab"','"aa"'));
  const [yes] = json(["verify","match.gamma",...policy],0).witnesses;
  assert.equal(yes.sourceCheck.status,"not-excluded");
  assert.equal(yes.execution.status,"replayed");
  await decisions(join(dir,"match.gamma"),[["a","Reject","no"],["b","Accept","yes"]]);
});

const permit = `module Clearance
version 1
type Door = Nat where self > 0 && self <= 3
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
states v1 { Pending terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init() => { send Desk.check(requested, timeout: 1s) enter Pending }
  state Pending {
    on Desk.check::Released(actual) => {
      if actual != requested { enter Open } else { enter Locked }
    }
    on Desk.check::TimedOut => enter Locked
  }
}
contract {
  enforce same_door on Desk.check::Released(door, actual) => actual == requested
  witness opens: in Open
}`;

test("an exchange check excludes the only way in. Preserve TLC and recheck the whole induction", async t => {
  const { save, dir, json, invoke } = fixture(t);
  save("permit.gamma",permit);
  const r = json(["verify","permit.gamma","--require","Reach_opens","--out","archive"],1);
  const [w] = r.witnesses;
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0827"]);
  assert.deepEqual([r.status,r.controlStatus,w.status,w.modelStatus],["unverified","bounded","refuted","reached"]);
  assert.equal(w.trace.at(-1).state,"Open");
  assert.deepEqual(w.sourceCheck.excludedStates,["Open"]);
  const table = JSON.parse(read(join(dir,"archive","witness-states.json")));
  const [site] = table.admissions.sites;
  assert.deepEqual(w.sourceCheck.assumedRules,["same_door"]);
  const report = invoke(["verify","permit.gamma","--require","Reach_opens"],1);
  assert.match(report,/same_door on Desk\.check::Released \(runtime rule, assumed by source induction\)/);
  assert.doesNotMatch(report,/source check not requested/);
  assert.deepEqual([site.from,site.event,site.rules[0].name],["Pending","Desk.check::Released","same_door"]);
  assert.deepEqual(site.linked.sort(),["context.requested","reply.value"]);
  const proof = read(join(dir,"archive",table.proof.file));
  assert.equal(createHash("sha256").update(proof).digest("hex"),w.sourceCheck.certificate);
  const solve = input => spawnSync("z3",["-in","-smt2","-T:8"],{input,encoding:"utf8"}).stdout.trim();
  assert.equal(solve(proof),"sat\nunsat");
  // Unlink the actual reply from the checked value in the Open branch alone.
  const [,input] = proof.match(/; Pending on Desk\.check::Released -> Open at L\d+\n; (x\d+)=input\b/);
  assert.equal(solve(proof.replace(new RegExp("\\(= "+input+" x\\d+\\)"),"true")),"sat\nsat");
  assert.match(invoke(["review","permit.gamma","--brief"],1),/E0827.*Reach_opens/);

  // Exhaust the independent wire values. A denial leaves the original
  // claim available for a matching reply. Each timeout is a separate case.
  const { bindings: { clearanceMachine:m } } = await compile(gamma,join(dir,"permit.gamma"));
  let now = 0;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"permit",nowMs:()=>now});
  t.after(()=>db.close());
  for (const requested of [1,2,3]) for (const answer of [1,2,3,null]) {
    const id = requested+"-"+answer;
    db.createInstance(m,id,{requested});
    const [cmd] = db.claimPendingOutbox(id,now,m.protocol.command);
    const { attemptId,claimGen } = cmd;
    const release = payload => db.dispatchEvent(m,id,{kind:"Desk.check::Released",attemptId,claimGen,payload});
    if (answer === null) {
      now += 1000;
      assert.equal(db.dispatchEvent(m,id,{kind:"Desk.check::TimedOut",attemptId,claimGen}).state.tag,"Locked");
    } else {
      if (requested !== answer) {
        assert.throws(()=>release(answer),{name:"ContractError"});
        assert.ok(db.ownsClaim(cmd));
      }
      assert.equal(release(requested).state.tag,"Locked");
    }
  }
});

test("each possible request origin and every other incoming path must be excluded", t => {
  const { save, json } = fixture(t);
  const multiple = permit.replace("=> actual == requested","=> actual == door")
    .replace("requested: Door","requested: Door, manual: Bool")
    .replace("send Desk.check(requested, timeout: 1s) enter Pending",
      "if manual { send Desk.check(2, timeout: 1s) enter Pending } else { send Desk.check(requested, timeout: 1s) enter Pending }");
  save("same.gamma",multiple.replace("check(2,","check(requested,"));
  assert.equal(json(["verify","same.gamma"],1).witnesses[0].status,"refuted");
  for (const source of [multiple,permit.replace("::TimedOut => enter Locked","::TimedOut => enter Open"),
    permit.replace("actual != requested","actual == requested"),permit.replace(/  enforce[^\n]+\n/,"")]) {
    save("possible.gamma",source);
    const [w] = json(["verify","possible.gamma","--require","Example_opens"],0).witnesses;
    assert.equal(w.sourceCheck.status,"not-excluded");
    assert.ok(["replayed","other-execution"].includes(w.execution.status));
  }
  save("invariant.gamma",permit.replace("witness opens: in Open","invariant shut: always (in Open ==> in Locked)"));
  const r = json(["verify","invariant.gamma"],1);
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0807"]);
  assert.equal(r.claims[0].sourceCheck.status,"all-excluded");
});

test("keep an alternate public answer and distinguish an unsupported guard from a refutation", t => {
  const { save, json } = fixture(t);
  const named = permit.replace("states v1 { Pending terminal Open terminal Locked }",
      "type Decision = Release | Refuse\nstates v1 { Pending terminal Done(Decision) }")
    .replaceAll("enter Open","enter Done(Release)").replaceAll("enter Locked","enter Done(Refuse)")
    .replace("\ncontract",'\nview v1 -> String { Pending => "waiting" Done(d) => match d { Release => "yes" Refuse => "no" } }\ncontract')
    .replace("in Open",'view(v1) == "yes"');
  save("public.gamma",named);
  const [only] = json(["verify","public.gamma"],1).witnesses;
  assert.deepEqual(only.sourceCheck.excludedStates,[]);
  assert.deepEqual(only.sourceCheck.excludedResults,["Done.Release"]);
  save("either.gamma",named.replace('view(v1) == "yes"','view(v1) == "yes" || view(v1) == "no"'));
  const [either] = json(["verify","either.gamma","--require","Example_opens"],0).witnesses;
  assert.deepEqual(either.sourceCheck.excludedResults,["Done.Release"]);
  assert.equal(either.sourceCheck.status,"not-excluded");
  save("opaque.gamma",permit.replace("Nat where self > 0 && self <= 3","String")
    .replace("=> actual == requested",'=> actual + "#" == requested + "#"'));
  const [open] = json(["verify","opaque.gamma","--require","Reach_opens"],0).witnesses;
  assert.equal(open.sourceCheck.status,"not-excluded");
  assert.equal(open.sourceCheck.assumedRules,undefined);
  const r = json(["verify","opaque.gamma","--require","Example_opens"],1);
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0828"]);
});
