// Compare the proposed rule and every admitted positive count with
// an independent table of divisors and first remainders that round up.
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {resolve,join} from "node:path";
import {execFileSync} from "node:child_process";
import {strict as assert} from "node:assert";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {roundLaws,roundShort,roundFull} from "../../compiler/bin/model/round-law.mjs";

const here = import.meta.dirname, gamma = resolve(here,"../../compiler/bin/gamma");
const baseline = readFileSync(join(here,"cleanup.gamma"),"utf8");
const manifest = JSON.parse(readFileSync(join(here,"manifest.json")));
const programs = Object.entries(manifest.cases).map(([id,{edit,gamma}])=>{
  const src = edit?.file==="cleanup.gamma" ? baseline.replace(edit.from,edit.to) : baseline;
  assert.equal(hash(src),gamma);
  return [id,src];
});
programs.push(["shift",baseline.replace("(people + 3) / 4","(people + 2) / 7")]);
const dir = mkdtempSync(join(tmpdir(),"gamma-routes-"));
let dispatches = 0, examples = 0;
const wrong = {};
try {
  for (const [id,src] of programs) {
    const file = join(dir,id+".gamma"), out = join(dir,id);
    writeFileSync(file,src); mkdirSync(out);
    const {bindings:{cleanupMachine:m},digest} = await compile(gamma,file);
    const r = await roundLaws(gamma,file,digest,out);
    writeFileSync(join(out,"report.json"),JSON.stringify(r,null,2));
    assert.equal(r.status,"analyzed",r.error);
    const [row] = r.rows;
    assert.equal(row.status,"proved",row.reason);
    assert.equal(row.flag,"input.narrow");
    assert.deepEqual(row.source,{event:"Desk.count::SignedUp",field:"input"});
    assert.deepEqual(row.cases.map(c=>[c.value,c.divisor,c.rounding,c.offset]),[
      [true,2,id==="h08"?"floor":"ceil",undefined],
      [false,id==="shift"?7:4,id==="h04"?"nearest-ties-up":id==="shift"?"floor":"ceil",id==="shift"?2:undefined]
    ]);
    const script = readFileSync(join(out,row.proof.file),"utf8");
    assert.equal(hash(script),row.proof.digest);
    assert.deepEqual(execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/),row.proof.expected);
    const brief = roundShort(r);
    assert(brief.length && brief.every(line=>line.length<=126));
    console.log(id,brief.join("\n  "));
    if(["baseline","h04","h08","shift"].includes(id)) console.log(roundFull(r).slice(1).join("\n"));
    const count = (n,narrow) => {
      const size = narrow ? 2 : id==="shift" ? 7 : 4;
      const minimum = narrow ? (id==="h08"?2:1) : id==="h04"?2:id==="shift"?5:1;
      return Math.floor(n/size)+Number(n%size>=minimum);
    };
    for(const c of row.cases) for (const ex of c.examples) {
      assert.equal(ex.request.status,"Dispatched");
      assert.equal(ex.trace.at(-1).event.payload.narrow,c.value);
      assert.equal(ex.trace[1].event.payload,ex.x);
      assert.equal(ex.request.payload.teams,count(ex.x,c.value));
      examples++;
    }
    const args = {site:"field",date:"friday",captain:"phone"};
    const ctx = m.extractContext(args), start = m.init(args,()=>1,0,ctx).nextState;
    for(let n=1;n<=120;n++) {
      const reply = {kind:"Desk.count::SignedUp",payload:n,attemptId:1,claimGen:1};
      const ready = m.step(start,reply,()=>2,0,ctx).nextState;
      if (ready.tag!=="Choosing") {
        assert.equal(n,1);
        assert.equal(manifest.cases[id].edit.name,"Require two volunteers");
        continue;
      }
      for(const narrow of [true,false]) {
        const pick = {kind:"Choose",payload:{narrow}};
        const sent = m.step(ready,pick,()=>2,0,ctx);
        m.protocol.decision(m.version,sent,ctx);
        assert.deepEqual(sent.outboxCmds.map(c=>c.payload.teams),[count(n,narrow)]);
        if (sent.outboxCmds[0].payload.teams !== Math.ceil(n/(narrow ? 2 : 4))) {
          const key = id + (narrow ? " path" : " field");
          wrong[key] = (wrong[key] ?? 0) + 1;
        }
        dispatches++;
      }
    }
  }
  const totals = {programs:programs.length,dispatches,examples};
  assert.deepEqual(totals,{programs:20,dispatches:4798,examples:122});
  assert.deepEqual(wrong,{"h04 field":30,"h08 path":60,"shift field":120});
  console.log(totals,wrong);
} finally {rmSync(dir,{recursive:true,force:true});}
