// Independent evaluation. Use scheduled actions and provider inputs only.
// Consult the frozen oracle after the copy verdicts have been recorded.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { edits, seed } from "./edits.mjs"
import { runs } from "./scenarios.mjs"
import { observePhone } from "./phone-copy.mjs"
const here = import.meta.dirname
const read = file => readFileSync(join(here, file), "utf8")
const hash = data => createHash("sha256").update(data).digest("hex")
const key = ([name]) => hash(seed + "\n" + name)
const variants = [null, ...edits.toSorted((a,b) => key(a).localeCompare(key(b)))]
const root = mkdtempSync(join(tmpdir(), "gamma-eval-"))
const results = {}, hashes = {}

async function execute({createCleanup,adapters}, {name:instance,count,reply,steps}, index) {
  const dir=mkdtempSync(join(root,"run-"))
  const path=join(dir,"phone.sqlite")
  const db=new DatabaseSync(path)
  db.exec("CREATE TABLE messages (recipient TEXT, site TEXT, date TEXT, teams INTEGER)")
  const calls=[]
  const externals=adapters({count,reply},db,[])
  const send=externals.Phone.text
  externals.Phone.text=async (args,ctx)=>{
    const {instanceId,attemptId,claimGen}=ctx
    calls.push({claim:{kind:"Phone.text",instanceId,attemptId,claimGen,payload:structuredClone(args)}})
    return send(args,ctx)
  }
  const open=()=>createCleanup({db:join(dir,"plans.sqlite"),externals})
  let client=open()
  try {
    const observation=await observePhone(path,async()=>{
      client.create(instance,index%2
        ? {site:"Île Sud",date:"2027-04-03",captain:"+12025550113"}
        : {site:"Old Mill",date:"2027-04-10",captain:"+12025550172"})
      for (const [action] of steps) {
        if (["path","field"].includes(action)) client.choose(instance,{narrow:action==="path"})
        else if (action==="cancel") client.cancel(instance)
        else if (action==="restart") { await client.close(); client=open() }
        else {
          try {await client.runner.pump(instance)}
          catch (e) {
            if (!(e.name==="RefinementError" || e.message==="reply lost")) throw e
          }
        }
      }
      for (let i=0;i<3 && client.get(instance).wake.kind==="RunnableNow";i++) await client.runner.pump(instance)
      return {instance,calls,outbox:client.runner.store.db.prepare("SELECT * FROM outbox WHERE instance_id=?").all(instance)}
    })
    const result=observation.compare({teams:"teams"})
    return result.reason ? result.reason+" ("+result.sends+" sends "+result.rows+" rows)" : result.status
  } finally {await client.close(); db.close(); rmSync(dir,{recursive:true})}
}

try {
  for (const [index,edit] of variants.entries()) {
    const id=index?"h"+String(index).padStart(2,"0"):"baseline"
    const files={"cleanup.gamma":read("cleanup.gamma"),"adapters.mjs":read("adapters.mjs")}
    if (edit) {
      const [,from,to,file="cleanup.gamma"]=edit
      assert.equal(files[file].split(from).length,2)
      files[file]=files[file].replace(from,to)
    }
    hashes[id]=[hash(files["cleanup.gamma"]),hash(files["adapters.mjs"])]
    const base=join(root,id)
    writeFileSync(base+".gamma",files["cleanup.gamma"])
    writeFileSync(base+".mjs",files["adapters.mjs"])
    execFileSync(join(here,"../../compiler/bin/gamma"),["build",base+".gamma",base+".ts","--runtime-import",import.meta.resolve("@gamma/runtime")])
    const modules={...await import(pathToFileURL(base+".ts").href), ...await import(pathToFileURL(base+".mjs").href)}
    const counts={}
    for (const [i,input] of runs.entries()) {
      const outcome=await execute(modules,input,i)
      counts[outcome]=(counts[outcome]??0)+1
    }
    console.log(id,JSON.stringify(counts))
    results[id]=counts
  }
  assert.equal(hash(read("manifest.json")),"81ed40e49a999d095debf71fab5ae2fff67e0146224db6326a4da32a528c7d2a")
  const {cases}=JSON.parse(read("manifest.json"))
  for (const [id,result] of Object.entries(cases)) assert.deepEqual(hashes[id],[result.gamma,result.adapter])
  assert.equal(results.h03.different,cases.h03.failedScenarios)
  assert.deepEqual(Object.keys(results).filter(k=>results[k].different),["h03"])
  const total={}
  for(const record of Object.values(results)) for(const [k,v] of Object.entries(record)) total[k]=(total[k]??0)+v
  assert.deepEqual(total, {
    "need one request and one call (0 sends 0 rows)":155, equal:4424,
    "no visible commit (1 sends 0 rows)":38,
    "need one request and one call (2 sends 2 rows)":1, different:246
  })
  console.log("Total",JSON.stringify(total))
} finally {rmSync(root,{recursive:true})}
