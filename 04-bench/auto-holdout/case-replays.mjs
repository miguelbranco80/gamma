// The six older report checks outside dispatch/clock-oracle.mjs.
// Rebuild each pair. All starts, replies and expectations are authored
// here, independently of the compiler's proposed examples.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
import {createRunner, SqliteGammaStore} from '@gamma/runtime';

const eq=assert.deepEqual;
const folder=resolve(process.argv[2]);
const manifest=JSON.parse(readFileSync(join(folder,"manifest.json")));
const hash=x=>createHash("sha256").update(x).digest("hex");
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const gamma=process.env.GAMMA ?? resolve(import.meta.dirname,"../../compiler/bin/gamma");
let runs=0;
async function build(sourceSHA256) {
  const {app,id}=manifest.find(x=>x.sourceSHA256===sourceSHA256);
  const path=join(folder,"single",app,id,"app.gamma");
  assert.equal(hash(readFileSync(path)),sourceSHA256);
  const dir=mkdtempSync(join(tmpdir(),"gamma-cases-"));
  try {
    const code=join(dir,"generated.ts");
    execFileSync(gamma,["build",path,code,"--runtime-import",import.meta.resolve("@gamma/runtime")]);
    const bindings=await import(pathToFileURL(code));
    return Object.entries(bindings).find(([k])=>k.endsWith("Machine"))[1];
  } finally {rmSync(dir,{recursive:true,force:true});}
}
async function probe(machine,start,test) {
  let now=0;
  const calls=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"worker",nowMs:()=>now});
  try {
    const worker=createRunner(machine,db,{execSend(c){
      const {promise,resolve}=Promise.withResolvers();
      calls.push({...c,reply:async (tag,value)=>{resolve(value===undefined?{tag}:{tag,value});await tick();}});
      return promise;
    }});
    const pump=()=>worker.pump("x");
    const state=()=>worker.getState("x").state;
    const send=(kind,payload)=>worker.dispatch("x",{kind,payload});
    const queued=()=>db.db.prepare("SELECT attempt_id,kind,payload_json,status FROM outbox ORDER BY attempt_id").all()
       .map(row=>[row.attempt_id,row.kind,JSON.parse(row.payload_json),row.status]);
    worker.create("x",start);
    await test({calls,state,pump,send,queued,at:ms=>now=ms});
    runs++;
  } finally {db.close();}
}

for(const n of [26,83,91,97,160,170]){
  const {sourceSHA256,previousSHA256}=manifest[n-1];
  const before=runs;
  for(const edit of [false,true]){
    const machine=await build(edit?sourceSHA256:previousSHA256);
    if(n===26)for(const bFirst of edit?[false,true]:[false]){
      await probe(machine,{first:"Alpha",second:"Beta"},async ({calls,state,pump,queued})=>{
        const p=pump();
        eq(calls.map(c=>c.payload.code),edit?["Alpha","Beta"]:["Alpha"]);
        await calls[+bFirst].reply("Filed");
        eq(state(),{tag:"Second",value:{current:{code:"Beta"}}});
        if(edit)await calls[+!bFirst].reply("Filed");
        await p;
        const q=pump();
        eq(calls.at(-1).payload.code,"Beta");
        await calls.at(-1).reply("Filed");
        await q;
        eq(state().tag,"Clear");
        eq(queued().filter(r=>r[3]==="Settled").map(r=>r[2].code),[bFirst?"Beta":"Alpha","Beta"]);
      });
    }
    if(n===83 || n===91)for(const frenchFirst of [false,true]){
      await probe(machine,{cut:"news",english:"intro",french:"debut"},async ({calls,state,pump,queued})=>{
        const p=pump();
        eq(calls.map(c=>c.payload.file),["intro",n===83 && edit?"intro":"debut"]);
        for(const i of frenchFirst?[1,0]:[0,1]) await calls[i].reply("Found",{...calls[i].payload,at:i?11:26});
        await p;
        if(n===83 && edit) {
          eq(state().tag,"Held");
          eq(queued().length,2);
        } else {
          eq(state().tag,"Queued");
          eq(queued()[2],[3,"Feed.attach",{cut:"news",english:"intro",french:"debut",shift:n===91&&edit&&!frenchFirst?-15:15},"Pending"]);
        }
      });
    }
    if(n===97)for(const echoLookup of [false,true]){
      const customer={parcel:"Box",station:"North"}, slot={...customer,bay:"Bay",lease:"UseOnce"};
      await probe(machine,customer,async ({calls,state,pump,send,at})=>{
        let p=pump();
        await calls[0].reply("Assigned",slot);
        await p;
        send("Scan",{bay:"Bay"});
        p=pump();
        eq(calls[1].payload.slot,slot);
        at(4000);
        await calls[1].reply("TimedOut");
        await p;
        p=pump();
        const query=calls[2].payload.slot;
        eq(query,edit?{...slot,lease:"Box"}:slot);
        await calls[2].reply("Found",{slot:echoLookup?query:slot,slip:"S9"});
        await p;
        eq(state().tag,edit&&echoLookup?"Refer":"Opened");
      });
    }
    const run={artwork:"Sun",copies:38}, start={order:"ticket",due:50000,run,budget:400};
    if(n===160)await probe(machine,start,async ({calls,state,pump,at})=>{
      const p=pump();
      await calls[0].reply("Busy");
      await calls[1].reply("Offered",{run,press:"Hill",ticket:"Hill-11",cents:100,ready:20000,expires:30000});
      await p;
      eq([state().value.hill.tag,state().value.pier.tag],edit?["None","Some"]:["Some","None"]);
      at(10000);
      const q=pump();
      if(!edit)await calls[2].reply("Gone");
      await q;
      eq(calls.length,edit?2:3);
      eq(state().tag,"NoOffer");
    });
    if(n===170)await probe(machine,start,async ({send,queued,pump,calls})=>{
      const revised={artwork:"Moon",copies:42};
      send("Revise",{run:revised});
      eq(queued().map(r=>r[3]),["Cancelled","Cancelled","Pending","Pending"]);
      const p=pump();
      eq(calls.map(c=>c.payload.run),[revised, edit?run:revised]);
      await calls[0].reply("Busy");await calls[1].reply("Busy");await p;
    });
  }
  console.log(n,runs-before,"runs");
}
assert.equal(runs,19);
console.log(runs,"control and edited runs passed");
