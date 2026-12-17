import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { examples } from "../../compiler/bin/model/sample-values.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { retainedValues } from "../../compiler/bin/model/validator-history.mjs";
import { validatorEvidence } from "../../compiler/bin/model/validator-evidence.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const machine = `module Quiz
version 1
fn allowed(n: Int) -> Bool { n >= 0 }
type Score = Int where allowed(self)
event { Begin Grade(Score) }
external Svc { send readonly read(timeout: Duration) -> Found(Score) | TimedOut }
states v1 { Before Fetching terminal Done }
machine Quiz uses Svc {
  init() => enter Before
  state Before {
    ignore Grade
    on Begin => { send Svc.read(timeout: 2s) enter Fetching }
  }
  state Fetching {
    ignore Begin
    defer Grade
    on Svc.read::{Found | TimedOut} => enter Done
  }
}`;

function releases(t, source = machine, next = "n > 0") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-history-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const files = ["old", "candidate"].map(n => join(dir, n + ".gamma"));
  writeFileSync(files[0], source);
  writeFileSync(files[1], source.replace("version 1", "version 2").replace("n >= 0", next)
    .replace("machine Quiz", `states v2 { Before Fetching terminal Done }
migrate v1 -> v2 { Before => Before Fetching => Fetching Done => Done }
machine Quiz`));
  async function inspect(now) {
    const p = spawnSync(gamma, ["compat", ...files, "--json"], { encoding:"utf8", timeout:10000 });
    assert.equal(p.status, 2, p.stderr + p.stdout);
    const validators = await validatorEvidence(gamma, files, { compatibility:JSON.parse(p.stdout) });
    return { validators, h:await retainedValues(gamma, files, validators, now) };
  }
  return { files, inspect };
}

test("find the old queue and pending read after Begin, with the solver's actual zero", async t => {
  const { files, inspect } = releases(t);
  const { h, validators } = await inspect();
  assert.equal(h.status, "changed", JSON.stringify(h));
  assert.deepEqual(h.witnesses.map(w => w.phase), ["deferred", "reply"]);
  const [caller, answer] = h.witnesses;
  for (const w of h.witnesses) {
    assert.equal(w.value, 0);
    assert.equal(w.state, "Fetching");
    assert.deepEqual(w.prefix[1], { atMs:0, event:{ kind:"Begin" } });
    assert.equal(w.after.error, "RefinementError");
    assert.equal(w.replayed, true);
  }
  assert.deepEqual(caller.prefix[2].event, { kind:"Grade", payload:0 });
  assert.equal(answer.request.kind, "Svc.read");
  assert.equal(answer.request.status, "Pending");
  assert.deepEqual(answer.suffix[0].replies, [{ tag:"Found", value:0 }]);
  validators.digests[0] = "stale";
  assert.equal((await retainedValues(gamma, files, validators)).status, "unverified");
});

test("an old reply guard, unreachable branch or two pending calls can withhold a history", async t => {
  const only = machine.replace("defer Grade", "ignore Grade");
  const guarded = only + "\ncontract { enforce positive on Svc.read::Found(n) => n > 0 }";
  const unreachable = only.replace("on Begin => {", "on Begin => if true { enter Done } else {");
  const two = only.replace("send Svc.read(timeout: 2s)", "send Svc.read(timeout: 2s) send Svc.read(timeout: 2s)");
  for (const code of [guarded, unreachable, two]) {
    const { h, validators } = await releases(t, code).inspect();
    assert.equal(validators.status, "loss");
    assert.equal(h.status, "unreplayed", JSON.stringify(h));
    assert.deepEqual(h.witnesses, []);
  }
});

test("old ignored inputs do not substitute for old handled caller events", async t => {
  const ordinary = machine.replace("defer Grade", "on Grade(n) => stay Fetching");
  const { h } = await releases(t, ordinary).inspect();
  const caller = h.witnesses.find(w => w.phase === "caller");
  assert.equal(caller.state, "Fetching");
  assert.deepEqual(caller.suffix[0].event, { kind:"Grade", payload:0 });
  const equal = await releases(t, machine, "n > -1").inspect();
  assert.equal(equal.validators.status, "equal");
  assert.equal(equal.h, undefined);
});

const channel = (event,reply,context = "",decl = "") => machine
  .replace("event {",decl + "\nevent {").replace("Grade(Score)","Grade("+event+")")
  .replace("Found(Score)","Found("+reply+")")
  .replace("machine Quiz uses","machine Quiz" + (context ? "(previous:"+context+")" : "") + " uses");

const load = files => Promise.all(files.map(async file => (await compile(gamma,file)).bindings.quizMachine));

// Use the public API directly, without the history search, shape walk,
// checkpoint helper or candidate comparator. Exercise both releases.
async function reproduce(seed, pair, phase, payload, rejects = true, init = {previous:[]}) {
  const store = name => new SqliteGammaStore({dbPath:name,bootId:name,nowMs:()=>0});
  const original = store(seed);
  try {
    original.createInstance(pair[0],"ticket",phase === "context" ? payload : init);
    if (phase !== "context") original.dispatchEvent(pair[0],"ticket",{kind:"Begin"});
    if (phase === "deferred")
      assert.ok(original.dispatchEvent(pair[0],"ticket",{kind:"Grade",payload}).deferred);
  } finally { original.close(); }
  for (const [i,m] of pair.entries()) {
    copyFileSync(seed,seed+i);
    const s = store(seed+i);
    try {
      const resume = async () => {
        s.upgrade(m);
        if (phase === "caller") assert.ok(s.dispatchEvent(m,"ticket",{kind:"Grade",payload}).accepted);
        if (phase === "reply") await createRunner(m,s,{
          execSend(c) {
            assert.deepEqual([c.kind,c.attemptId,c.claimGen],["Svc.read",1,1]);
            return {tag:"Found",value:payload};
          },
        }).pump("ticket");
      };
      if (i && rejects) await assert.rejects(resume,/Refinement check failed for Score/);
      else await resume();
      const version = s.db.prepare("SELECT schema_ver FROM envelopes").get().schema_ver;
      assert.equal(version,i && (!rejects || phase === "reply" || phase === "caller") ? 2 : 1);
      if (phase === "reply") assert.equal(s.db.prepare("SELECT status FROM outbox").get().status,
        i && rejects ? "Dispatched" : "Settled");
    } finally { s.close(); }
  }
}

test("activate the changed field on a stored start, deferred caller and pending read",async t => {
  const code = channel("Sheet","Map<String,List<Score>>","Set<Score>",
    "type Sheet { id:String, saved_grade:Result<Option<Score>,Int> }");
  const {files,inspect} = releases(t,code);
  const {h,validators} = await inspect();
  assert.deepEqual(validators.checks[0].events,[]);
  assert.equal(h.status,"changed",h.error);
  assert.equal(h.targets,3);
  assert.deepEqual(h.witnesses.map(w=>w.path),[
    "context.previous[0]","Grade.savedGrade.Ok.Some","Svc.read::Found[0].value[0]",
  ]);
  const cli = spawnSync(gamma,["review",...files],{ encoding:"utf8",timeout:60000 });
  assert.equal(cli.status,1,cli.stderr + cli.stdout);
  assert.match(cli.stdout,/^CHANGED /);
  assert.match(cli.stdout,/reopening with saved context\.previous\[0\] = 0/);
  assert.match(cli.stdout,/queued Grade\.savedGrade\.Ok\.Some = 0/);
  assert.match(cli.stdout,/answering an old request with Svc\.read::Found\[0\]\.value\[0\] = 0/);
  const [context,deferred,reply] = h.witnesses;
  assert.deepEqual(context.prefix,[{init:{previous:[0]},atMs:0}]);
  assert.deepEqual(context.suffix,[]);
  assert.deepEqual(deferred.prefix.at(-1).event.payload.savedGrade,{tag:"Ok",value:{tag:"Some",value:0}});
  assert.deepEqual(reply.suffix[0].replies[0].value,[[reply.payload[0][0],[0]]]);
  const pair = await load(files);
  for (const w of h.witnesses) {
    assert.ok(w.replayed);
    await reproduce(files[0]+w.phase,pair,w.phase,w.payload);
  }
  // The identical number under Err is an ordinary Int. Neither that
  // value, None, nor an empty collection exercises Score.
  for (const savedGrade of [{tag:"Err",value:0},{tag:"Ok",value:{tag:"None"}}])
    await reproduce(files[0]+savedGrade.tag,pair,"deferred",{id:"plain",savedGrade},false);
  await reproduce(files[0]+"empty",pair,"reply",[["id",[]]],false);
  await reproduce(files[0]+"start",pair,"context",{previous:[]},false);
});

test("rejecting guards, ignored events and transient arguments are not durable evidence",async t => {
  const guarded = channel("Option<Score>","Sheet","","type Sheet { id:String, value:Score }")
    .replace("defer Grade","ignore Grade")
    .replace("read(timeout: Duration)","read(id:String,timeout: Duration)")
    .replace("Svc.read(timeout: 2s)",'Svc.read("X",timeout: 2s)') +
    "\ncontract { enforce same_id on Svc.read::Found(id,sheet) => sheet.id == id }";
  const {h} = await releases(t,guarded).inspect();
  assert.deepEqual(h.witnesses.map(w=>w.path),["Svc.read::Found.value"]);
  const [hit] = h.witnesses;
  assert.deepEqual(hit.payload,{id:hit.request.payload.id,value:0});
  const rejected = await releases(t,guarded.replace("== id }","== id && sheet.value > 0 }")).inspect();
  assert.equal(rejected.validators.status,"loss");
  assert.equal(rejected.h.status,"unreplayed",rejected.h.error);
  assert.ok(rejected.h.gaps.includes("old execution rejected"));
  const transient = channel("Int","Int").replace("init()","init(previous:Option<Score>)");
  const unused = await releases(t,transient).inspect();
  assert.equal(unused.validators.status,"loss");
  assert.equal(unused.h.status,"unreplayed",unused.h.error);
  assert.equal(unused.h.targets,0);
  assert.deepEqual(unused.h.witnesses,[]);
});

test("a trap on an unrelated generated value stays visible while valid histories replay",async t => {
  const guard = " && 100 / (n - 1) <= 100";
  const code = channel("Option<Score>","List<Score>").replace("n >= 0","n >= 0" + guard);
  const {files,inspect} = releases(t,code,"n > 0" + guard);
  const p = await program(gamma,files[0]);
  assert.throws(() => examples(p,p.layout.events.Grade,2),ArithmeticError);
  const {h} = await inspect();
  assert.deepEqual(h.witnesses.map(w=>[w.phase,w.value]),[["deferred",0],["reply",0]]);
  assert.ok(h.gaps.some(g=>g.includes("division by zero")));
  // The targeted value itself must still fail visibly if the edit adds a trap.
  const broken = "n >= 0 && (n != 1 || 100 / (n - 1) > 0)";
  const {h:next} = await releases(t,channel("Option<Score>","List<Score>"),broken).inspect();
  assert.deepEqual(next.witnesses.map(w=>[w.phase,w.value,w.after.error]),
    [["deferred",1,"ArithmeticError"],["reply",1,"ArithmeticError"]]);
});

test("use a shared startup value when all ordinary samples lose their admission",async t => {
  const code = channel("Option<Score>","List<Score>","Score");
  const {h,validators} = await releases(t,code,"n + 7 == 12012").inspect();
  assert.equal(h.status,"changed",h.error);
  assert.deepEqual(h.witnesses.map(w=>w.phase),["context","deferred","reply"]);
  const [check] = validators.checks;
  assert.equal(check.common.value,12005);
  const [start,...rest] = h.witnesses;
  assert.equal(start.prefix[0].init.previous,check.lost.value);
  for (const w of rest) assert.equal(w.prefix[0].init.previous,check.common.value);
});

test("a pre-existing invalid start cannot pass as a deferred input failure",async t => {
  const code = channel("Option<Score>","List<Score>","Score").replace("n >= 0","n >= 0 && n == 0");
  const {h} = await releases(t,code).inspect();
  assert.equal(h.status,"changed",h.error);
  assert.deepEqual(h.witnesses.map(w=>w.path),["context.previous"]);
  assert.ok(h.trials > 1);
});

test("elapsed budget leaves an unreplayed loss visible even before the first trial",async t=>{
  const {files,inspect}=releases(t);
  const {validators,h}=await inspect();
  assert.equal(h.status,"changed",h.error);
  assert.equal(h.bounds.searchMs,5000);
  let tick=0;
  const short=await retainedValues(gamma,files,validators,()=>tick++===0 ? 1000 : 6001);
  assert.equal(short.status,"unreplayed",short.error);
  assert.equal(short.targets,h.targets);
  assert.equal(short.trials,0);
  assert.deepEqual(short.witnesses,[]);
  assert.deepEqual(short.gaps,["elapsed search time"]);
});

test("bounded targets and histories cannot attribute a sibling's rejection to another leaf",async t => {
  const fields = Array.from({length:30},(_,i) => "field"+i+":Option<Score>");
  const code = channel("Sheet","Int","","type Sheet { "+fields.join(",")+" }");
  // Exercise the count caps independently of wall time on a busy runner.
  const {h} = await releases(t,code).inspect(()=>0);
  assert.equal(h.status,"changed",h.error);
  assert.equal(h.targets,h.bounds.targets);
  assert(!h.gaps.includes("elapsed search time"));
  assert.equal(h.witnesses.length,h.bounds.histories);
  assert.ok(h.trials <= h.bounds.trials);
  assert.ok(h.gaps.includes("targets") && h.gaps.includes("histories"));
  for (const [i,w] of h.witnesses.entries()) {
    assert.equal(w.path,"Grade.field"+i+".Some");
    assert.deepEqual(w.payload["field"+i],{tag:"Some",value:0});
    assert.equal(Object.values(w.payload).filter(v=>v.tag==="Some").length,1);
  }
});

test("independent shape matrix on persisted context, live or deferred callers, and adapter replies", async t => {
  const cases = [
    ["Option<Score>",".Some",x=>x.value],
    ["Result<Int,Score>",".Err",x=>x.value],
    ["List<Score>","[0]",x=>x[0]],
    ["Set<Score>","[0]",x=>x[0]],
    ["Map<Score,String>","[0].key",x=>x[0][0]],
    ["Map<String,Score>","[0].value",x=>x[0][1]],
    ["Note",".Marked",x=>x.value,"type Note = Empty | Marked(Score)"],
    ["Summary",".rawScore.Ok.Some",x=>x.rawScore.value.value,
      "type Wrapped = Score\ntype Summary { raw_score:Result<Option<Wrapped>,Int> }"],
  ];
  for (const [i,[shape,tail,read,decl]] of cases.entries()) {
    const source = channel(shape,shape,shape,decl);
    const { files,inspect } = releases(t,i%2 ? source.replace("defer Grade","on Grade(n) => stay Fetching") : source);
    const { h,validators } = await inspect();
    assert.equal(validators.status,"loss",shape);
    assert.equal(h.status,"changed",h.error);
    assert.deepEqual(h.witnesses.map(w=>w.phase),["context",i%2 ? "caller" : "deferred","reply"],shape);
    const pair = await load(files);
    for (const w of h.witnesses) {
      assert.equal(w.path,(w.phase === "context" ? "context.previous" : w.event) + tail);
      assert.equal(read(w.phase === "context" ? w.payload.previous : w.payload),0);
      await reproduce(files[0]+w.phase,pair,w.phase,w.payload,true,w.prefix[0].init);
    }
  }
});
