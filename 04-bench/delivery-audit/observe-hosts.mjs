// Score unmodified host implementations, including lost replies. Use
// recipient observations in the reference release to link fields. Check
// frozen source hashes and the independent outcome oracles afterwards.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { cases } from "../wildlife/cases.mjs";
import { play } from "../wildlife/play.mjs";
import { edits, seed } from "../litter/edits.mjs";
import { runs } from "../litter/scenarios.mjs";
import { delivery, learnCopies } from "./learn-copies.mjs";

const here = import.meta.dirname;
const gamma = join(here,"../../compiler/bin/gamma");
const runtime = import.meta.resolve("./record-runtime.mjs");
const text = file=>readFileSync(file,"utf8");
const hash = data=>createHash("sha256").update(data).digest("hex");
const temp = mkdtempSync(join(tmpdir(),"gamma-copies-"));
function build(dir,source) {
  const file = join(dir,"generated.ts");
  execFileSync(gamma,["build",join(dir,source),file,"--runtime-import",runtime]);
  return pathToFileURL(file).href;
}

function compare(versions,baseline) {
  const copy = learnCopies(baseline);
  assert.equal(copy.status,"identified",copy.reason);
  const totals = {}, differences = {}, repeated = {}, counts = {};
  for (const [id,samples] of Object.entries(versions)) {
    for (const [i,sample] of samples.entries()) {
      const {status,different,sends,rows} = copy.compare(sample);
      totals[status] = (totals[status]??0)+1;
      if (sends!==baseline[i].sends || rows!==baseline[i].rows) counts[id] = (counts[id]??0)+1;
      if (status==="multiple") (repeated[id]??=[]).push({i,sends,rows});
      for (const field of different??[]) ((differences[id]??={})[field]??=[]).push(i);
    }
  }
  const {samples,pairs,fixed} = copy;
  console.log(JSON.stringify({samples,pairs,fixed,totals,repeated,counts,
    differences:Object.entries(differences).map(([id,fields])=>
      [id,Object.entries(fields).map(([key,indices])=>[key,indices.length])])}));
  assert.equal(totals.inconclusive,undefined);
  return {totals,differences,repeated};
}

async function camera() {
  const app = join(here,"../wildlife"), folder = join(temp,"camera");
  execFileSync(process.execPath,[join(app,"run.mjs"),"export",folder]);
  const versions = {}, hashes = {};
  for (const id of readdirSync(folder).sort()) {
    const dir = join(folder,id);
    build(dir,"crossing.gamma");
    const samples = versions[id] = [], observations = {};
    for (const [name,steps] of cases) {
      const path = mkdtempSync(join(dir,"run-"));
      const worker = join(path,"desk.sqlite"), recipient = join(path,"camera.sqlite");
      samples.push(await delivery({worker,recipient,method:"Camera.take",table:"log"},async()=>{
        observations[name] = await play(path,steps.map(([at,action])=>[at,action]));
      }));
    }
    hashes[id] = [hash(text(join(dir,"crossing.gamma"))),hash(text(join(dir,"host.mjs"))),
      hash(JSON.stringify(observations))];
  }
  const {totals,differences} = compare(versions,versions.base);
  const {results} = JSON.parse(text(join(app,"frozen.json")));
  for (const [id,r] of Object.entries(results)) assert.deepEqual(hashes[id],[r.gamma,r.host,r.observed]);
  assert.deepEqual(totals,{"no call":155,equal:192,different:10});
  assert.deepEqual(Object.keys(differences),["r5ac1216e"]);
  assert.deepEqual(differences.r5ac1216e,{"shot.episode":results.r5ac1216e.departures.map(
    name=>cases.findIndex(([label])=>name===label))});
}

async function phoneRun({createCleanup,adapters}, {name:id,count,reply,steps}, index) {
  const dir = mkdtempSync(join(temp,"phone-"));
  const worker = join(dir,"plans.sqlite"), recipient = join(dir,"phone.sqlite");
  try {
    return await delivery({worker,recipient,method:"Phone.text",table:"messages"},async()=>{
      const db = new DatabaseSync(recipient);
      db.exec("CREATE TABLE messages(recipient TEXT, site TEXT, date TEXT, teams INTEGER)");
      const externals = adapters({count,reply},db,[]);
      const open = ()=>createCleanup({db:worker,externals});
      let c = open();
      try {
        c.create(id,index%2
          ? {site:"Île Sud",date:"2027-04-03",captain:"+12025550113"}
          : {site:"Old Mill",date:"2027-04-10",captain:"+12025550172"});
        for (const [action] of steps) {
          if (action==="path" || action==="field") c.choose(id,{narrow:action==="path"});
          else if (action==="cancel") c.cancel(id);
          else if (action==="restart") { await c.close(); c=open(); }
          else {
            try { await c.runner.pump(id); }
            catch (error) {
              if (!(action==="reject" && error.name==="RefinementError") &&
                  !(action==="lose" && error.message==="reply lost")) throw error;
            }
          }
        }
        for (let i=0;i<3 && c.get(id).wake.kind==="RunnableNow";i++) await c.runner.pump(id);
      } finally { await c.close(); db.close(); }
    });
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

async function phone() {
  const app = join(here,"../litter");
  const versions = {}, hashes = {};
  const key = ([name])=>hash(seed+"\n"+name);
  const variants = [null,...edits.toSorted((a,b)=>key(a).localeCompare(key(b)))];
  for (const [i,edit] of variants.entries()) {
    const id = i ? "h"+String(i).padStart(2,"0") : "baseline";
    const dir = join(temp,id);
    mkdirSync(dir);
    const files = {"cleanup.gamma":text(join(app,"cleanup.gamma")),"adapters.mjs":text(join(app,"adapters.mjs"))};
    if (edit) {
      const [,from,to,file="cleanup.gamma"] = edit;
      assert.equal(files[file].split(from).length,2);
      files[file] = files[file].replace(from,to);
    }
    for (const [name,s] of Object.entries(files)) writeFileSync(join(dir,name),s);
    hashes[id] = Object.values(files).map(hash);
    const modules = {...await import(build(dir,"cleanup.gamma")),...await import(pathToFileURL(join(dir,"adapters.mjs")))};
    const samples = versions[id] = [];
    for (const [i,run] of runs.entries()) samples.push(await phoneRun(modules,run,i));
  }
  const {totals,differences,repeated} = compare(versions,versions.baseline);
  const {cases} = JSON.parse(text(join(app,"manifest.json")));
  for (const [id,r] of Object.entries(cases)) assert.deepEqual(hashes[id],[r.gamma,r.adapter]);
  assert.deepEqual(totals,{"no call":155,equal:4424,"no row":38,multiple:1,different:246});
  assert.deepEqual(Object.keys(differences),["h03"]);
  assert.deepEqual(Object.keys(differences.h03),["teams"]);
  assert.equal(differences.h03.teams.length,cases.h03.failedScenarios);
  assert.deepEqual(repeated,{h01:[{i:runs.findIndex(r=>r.reply==="Lost"),sends:2,rows:2}]});
}

try {
  const [app="both"] = process.argv.slice(2);
  assert.ok(["both","camera","phone"].includes(app));
  if (app!=="phone") await camera();
  if (app!=="camera") await phone();
} finally { rmSync(temp,{recursive:true,force:true}); }
