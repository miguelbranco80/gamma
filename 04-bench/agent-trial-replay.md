# Replaying the five-release pilot

This is the executable appendix to the [results and interpretation](agent-maintenance.md). It reconstructs the actual submissions, including the failures. It does not rerun a generative model. No installation or writes in the original checkout are part of this replay. All provider responses are local simulations.

## Run

Use a checkout with the application, compiler and runtime at `4629cb5` or identical code. Use the repository's normal installation and release compiler build, Node 24.3, TypeScript 7.0.2, Python 3.9+, Git and JDK 21 with the lab's TLC jar under `tools/`. The release labels are independent of the envelope schema. Every submitted program uses schema v2. The recorded SHA-256 values cover the three handwritten files concatenated in sorted filename order. Generated TypeScript is excluded from the Gamma hash.

Start in the prepared checkout and set `doc` to the absolute path of this Markdown if using a separate copy. The commands below extract the sources and the 24 deltas into a new temporary directory. Review the code before running. The replay writes no application files back to the checkout. All Node workspace links point into the prepared checkout.

```sh
set -eu
repo=$PWD
doc=${doc:-"$repo/04-bench/agent-trial-replay.md"}
scratch=$(mktemp -d)
cd "$scratch"
python3 - "$doc" <<'PYTHON'
import sys,re
from pathlib import Path
text=Path(sys.argv[1]).read_text()
pairs=re.findall(r'^### File ([a-z0-9.-]+)\n\n```[a-z]+\n(.*?)^```$',text,re.S|re.M)
assert len(pairs)==10
for name,body in pairs:
    Path(name).write_text(body)
PYTHON
python3 setup.py "$repo"
ln -s "$repo/node_modules" node_modules
python3 reconstruct.py "$doc"
python3 models.py "$repo"
python3 runnerbase.py "$repo"
node --disable-warning=ExperimentalWarning observe.mjs g1 t1 t2 g2 g3 t3
cp run.json strict.json
ALLOW_EXTRA=1 node --disable-warning=ExperimentalWarning observe.mjs g1 t1 t2 g2 g3 t3
python3 faults.py "$repo"
python3 controls.py "$repo"
python3 verify.py
python3 followup.py "$repo"
```

The strict execution checks exact objects first. The second reports sensitivity to tolerating one extra property on a manual handoff. It still checks the original reconciliation key. The script prints both counts and records which cases failed. Inspect `archive/*/model/out.txt` for counterexamples and `archive/*/replica/original-tests.txt` for the original suite. The five-release programs never change between observer runs.

## Reconstruction and checks

<details>
<summary>setup.py</summary>

### File setup.py

```python
import sys,shutil,json,subprocess
from pathlib import Path
repo=Path(sys.argv[1])
exp=repo/'04-bench/exp2-payout'
for kind in 'gt':
 f=Path(kind+'0')
 f.mkdir(exist_ok=True)
 (f/'package.json').write_text('{"type":"module"}')
 config=json.loads((exp/'tsconfig.json').read_text())
 config['include']=['*.ts']
 (f/'tsconfig.json').write_text(json.dumps(config))
 if kind=='g':
  for file in ['payout.gamma','approval.gamma']:shutil.copy(exp/file,f/file)
  machine='payoutFlowMachine'
  build='node_modules/.bin/gamma check payout.gamma\nnode_modules/.bin/gamma build payout.gamma app.ts\n'
 else:
  p=(exp/'ts-baseline/payout-flow.ts').read_text()
  a=p.index('export interface BaselineApprovalToken')
  b=p.index('export type DrainTarget')
  types=p[a:b].replace("  return ok({ req, approver: who, epoch });","  return ok({ req, approver: who, epoch, [issued]: true as const });")
  for field,mark in [('BaselineApprovalToken','issued'),('BudgetCheckHandle','budget'),('ComplianceCheckHandle','compliance')]:
   types=types.replace('export interface '+field+' {','const '+mark+': unique symbol = Symbol()\nexport interface '+field+' {\n  readonly ['+mark+']: true;')
  types+="""
function id(req:string){ if(!req) throw Error("empty request"); return req }
export function startBudget(req:string): BudgetCheckHandle {
  return { [budget]: true, checkId: id(req)+":budget" }
}
export function startCompliance(req:string): ComplianceCheckHandle {
  return { [compliance]: true, checkId: id(req)+":compliance" }
}
"""
  (f/'issued.ts').write_text('import {ok,err,type Result} from "@gamma/runtime"\n'+types)
  p=p[:a]+"""import {startBudget, startCompliance,verifyApprovalBaseline,type BaselineApprovalToken,type BudgetCheckHandle,type ComplianceCheckHandle} from "./issued.ts"
type Args = {
 "Bank.bank_payout":{token:BaselineApprovalToken,amount:number,key:string},
 "Bank.bank_lookup":{key:string},
 "Checks.run_budget":{req:string,amount:number},
 "Checks.run_compliance":{req:string,amount:number},
 "Checks.cancel_budget":{req:string,checkId:string},
 "Checks.cancel_compliance":{req:string,checkId:string}
}
type Intent = { [K in keyof Args]: OutboxIntent & {kind:K,payload:Args[K]} }[keyof Args]
"""+p[b:]
  p=p.replace('{ checkId: `${args.req}:budget` }','startBudget(args.req)').replace('{ checkId: `${args.req}:compliance` }','startCompliance(args.req)').replace('OutboxIntent[]','Intent[]')
  (f/'app.ts').write_text(p)
  machine='tsBaselinePayoutFlow'
  build=''
 (f/'host.ts').write_text('import { '+machine+' as base } from "./app.ts"\n'+'''import type { InboundEvent } from "@gamma/runtime"
export const machine: typeof base = {
  ...base,
  step(state, event: InboundEvent, alloc, now, ctx) {
    return base.step(state, event, alloc, now, ctx)
  }
}
export function view(s: {tag:string,value?:unknown}): {status:string,receipt?:string,ref?:string} {
  if(s.tag==="Paid") return { status:s.tag,receipt:String(s.value) }
  return {status:s.tag}
}
''')
 (f/'build.sh').write_text('set -eu\n'+build+'node_modules/.bin/tsc -p tsconfig.json\nnode --disable-warning=ExperimentalWarning smoke.mjs\n')
 (f/'smoke.mjs').write_text('''import assert from "node:assert/strict"
import {createRunner, SqliteGammaStore} from "@gamma/runtime"
import {machine, view} from "./host.ts"
for (const action of ["Approve","Cancel","expire"]) {
 let now=1000
 const store=new SqliteGammaStore({dbPath:":memory:",bootId:"a",nowMs:()=>now})
 const r=createRunner(machine,store,{execEmit(){},async execSend(c){
  if(c.kind.startsWith("Checks.run_")) return {tag:"Pass"}
  if(c.kind.startsWith("Checks.cancel_")) return {tag:"Drained"}
  if(c.kind==="Bank.bank_payout") return {tag:"TimedOut"}
  if(c.kind==="Bank.bank_lookup") return {tag:"Found",value:"receipt-1"}
  throw Error(c.kind)
 }})
 r.create("id",{req:"order",amount:100})
 if(action==="expire") {await r.pumpUntilQuiescent("id"); now+=86400000}
 else r.dispatch("id",{kind:action,payload:{who:"A",epoch:1,sig:"sig:order:A"}})
 await r.pumpUntilQuiescent("id")
 assert.deepEqual(view(r.getState("id").state),action==="Approve"?{status:"Paid",receipt:"receipt-1"}:{status:action==="Cancel"?"Cancelled":"Rejected"})
 store.close()
}
console.log("smoke ok")
''')
 if not (f/'node_modules').exists(): (f/'node_modules').symlink_to(repo/'node_modules')
 subprocess.run(['sh','build.sh'],cwd=f,check=True)
 for i in range(1,4):
  t=Path(kind+str(i))
  if not t.exists():shutil.copytree(f,t,symlinks=True)
```

</details>

<details>
<summary>reconstruct.py</summary>

### File reconstruct.py

```python
import sys,subprocess,re,hashlib
from pathlib import Path
doc=Path(sys.argv[1]).read_text()
rows=re.findall(r'^#### ([gt][123]r[2345]) ([a-f0-9]{64})\n\n```diff\n(.*?)^```$',doc,re.M|re.S)
assert len(rows)==24
def freeze(*args):
    subprocess.run([sys.executable,'freeze.py',*args],check=True)
freeze('g0r1','t0r1')
for k,expected,patch in rows:
    d=Path(k[:2])
    subprocess.run(['git','apply','--unidiff-zero','-'],cwd=d,text=True,input=patch,check=True)
    names=['approval.gamma','payout.gamma','host.ts'] if k[0]=='g' else ['issued.ts','app.ts','host.ts']
    actual=hashlib.sha256(''.join((d/f).read_text() for f in sorted(names)).encode()).hexdigest()
    assert actual==expected,k
    freeze(k)
```

</details>

<details>
<summary>freeze.py</summary>

### File freeze.py

```python
from pathlib import Path
import shutil,subprocess,sys,hashlib
for name in sys.argv[1:]:
 arm,rev=name.split('r')
 p=Path(arm)
 d=Path('archive')/name
 if d.exists(): continue
 shutil.copytree(p,d,symlinks=True)
 r=subprocess.run(['sh','build.sh'],cwd=d,capture_output=True,text=True)
 print(name, r.returncode,(r.stdout+r.stderr)[:200],flush=True)
 if arm[0]=='g':
  t=subprocess.run(['node_modules/.bin/gamma','tla','payout.gamma','model'],cwd=d,capture_output=True,text=True)
  if not t.returncode:
   print('TLA',hashlib.sha256((d/'model/PayoutFlow.tla').read_bytes()).hexdigest()[:12])
```

</details>

<details>
<summary>observe.mjs</summary>

### File observe.mjs

```javascript
import {createRunner, SqliteGammaStore} from '@gamma/runtime'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const work=fs.mkdtempSync(path.join(os.tmpdir(),'cohort-'))
const day=86400000, id='caller',req='p:α',amount=307,key='payout:'+req, t0=1000
const receipt='R:3/ab',ref=' ref:β/"02 '
const all=[], extra=[]
let serial=0
async function scenario(arm,src,dst,task) {
 const p=path.join(work,String(serial++)+'.sqlite')
 let now=t0,store,r,version,boot=0,outs=[],count=0
 const read=()=>r.getState(id).state
 const result=(status,v=undefined)=>{
   const expected={status}
   if(status==='Paid'){expected.receipt=receipt;if(v!==undefined)expected.ref=v}
   const actual=version.view(read())
   if(status==='NeedsReconciliation' && actual.status===status && actual.ref===key)
     extra.push({arm,src,dst,task})
   if(process.env.ALLOW_EXTRA && status==='NeedsReconciliation' && actual.ref===key)assert.deepEqual(actual,{status,ref:key})
   else assert.deepEqual(actual,expected)
   if(status==='NeedsReconciliation')assert.equal(read().value,key)
 }
 const approve=(who='z',valid=true,tag)=>r.dispatch(id,{kind:'Approve',payload:{who,sig:valid?'sig:'+req+':'+who:'bad',epoch:2,...(tag===undefined?{}:{ref:tag})}})
 const pump=()=>r.pumpUntilQuiescent(id,16)
 const withRef=task.startsWith('new')
 const policy=task.replace(/^new/,'')
 const answer=(c,tag,value)=>r.dispatch(id,{kind:c.kind+'::'+tag,attemptId:c.attemptId,claimGen:c.claimGen,payload:value})
 const take=()=>store.claimPendingOutbox(id,now)
 const check=c=>{
   if(c.kind.startsWith('Checks.run_'))assert.deepEqual(c.payload,{req,amount})
   if(c.kind.startsWith('Checks.cancel_'))assert.deepEqual(c.payload,{req,checkId:req+':'+c.kind.split('_')[1]})
   if(c.kind==='Bank.bank_payout'){
     assert.deepEqual(c.payload,{key,amount,token:{req,approver:'z',epoch:2}})
     assert.equal(c.safeUntilMs,t0+6*day)
     assert(now<c.safeUntilMs)
     count++
   }
   if(c.kind==='Bank.bank_lookup')assert.deepEqual(c.payload,{key})
   outs.push(c.kind)
 }
 async function open(n){
  store?.close()
  const dir=arm[0]+(n===1?'0':arm[1])+'r'+n
  version=await import('./archive/'+dir+'/host.ts')
  store=new SqliteGammaStore({dbPath:p,bootId:String(++boot),nowMs:()=>now})
  r=createRunner(version.machine,store,{execEmit(){},async execSend(c){
    check(c)
    if(c.kind.startsWith('Checks.run_'))return {tag:'Pass'}
    if(c.kind.startsWith('Checks.cancel_'))return {tag:'Drained'}
    if(c.kind==='Bank.bank_payout')return {tag:['chain','spent','expired'].includes(policy)||(['retry','retry5','late','cutoff','past'].includes(policy)&&count===1)?'TimedOut':'Paid',value:receipt}
    if(c.kind==='Bank.bank_lookup')return ['spent','expired','retry','retry5','late','cutoff','past'].includes(policy)?{tag:'NotFound'}:{tag:'Found',value:(policy==='legacy'||dst<4)?receipt:{key:policy==='mismatch'?'other':key,receipt}}
    throw Error(c.kind)
  }})
 }
 async function upgrade(){
   await open(dst)
 }
 await open(src)
 try{
  r.create(id,{req,amount})
  if(policy==='chain'){
   approve('x',false);approve()
   const [b,c]=take()
   check(b);answer(b,'Pass')
   await open(2);check(c);answer(c,'Pass')
   const [pay]=take();check(pay);answer(pay,'TimedOut')
   const [first]=take();check(first)
   await open(3);answer(first,'NotFound');result('RetryWait')
   now+=5000;await open(4);await r.pump(id)
   const [last]=take();check(last);assert.equal(last.kind,'Bank.bank_lookup')
   await open(5);answer(last,'Found',{key,receipt});result('Paid');assert.equal(count,2)
   return
  }
  if(policy==='across'){
    await pump()
    for(let i=2;i<5;i++){await open(i);now+=100;approve('x',false);result('WaitingApproval')}
    now=t0+day+1;await open(5);await pump();result('Rejected');assert.equal(count,0)
    return
  }
  if(policy==='fifo'||policy==='both'){
   approve('wrong',false,withRef?'bad':undefined); approve('z',true,withRef?ref:undefined)
   const claims=take(); assert.equal(claims.length,2)
   const [a,b]=policy==='fifo'?claims:claims.reverse()
   check(a);answer(a,'Pass')
   await upgrade()
   check(b);answer(b,'Pass');assert.equal(answer(b,'Pass').duplicate,true)
   if(withRef)approve('z',true,'do not substitute')
   await pump();result('Paid',withRef?ref:undefined);assert.equal(count,1)
   return
  }
  if(['failB','failC','cancel','timeout','passfail'].includes(policy)){
    const claims=take()
    for(const c of claims)check(c)
    const [b,c]=claims
    if(policy==='cancel')r.dispatch(id,{kind:'Cancel'})
    else if(policy==='timeout'){answer(b,'Pass');now+=30000}
    else if(policy==='passfail'){answer(b,'Pass');answer(c,'Fail','decline')}
    else answer(policy==='failB'?b:c,'Fail','decline')
    const before=read().tag
    if(['failB','failC','cancel'].includes(policy)) assert.equal(before,'Draining')
    await upgrade();await pump()
    result(policy==='cancel'?'Cancelled':'Rejected')
    if(policy!=='cancel')assert.equal(read().value,policy==='timeout'?'checks_timed_out':'decline')
    const cancels=outs.filter(k=>k.startsWith('Checks.cancel_')).sort()
    const expect={failB:['compliance'],failC:['budget'],passfail:[],timeout:['compliance'],cancel:['budget','compliance']}[policy]
    assert.deepEqual(cancels,expect.map(x=>'Checks.cancel_'+x))
    assert.equal(count,0)
    return
  }
  await pump()
  assert.deepEqual(outs.slice().sort(),['Checks.run_budget','Checks.run_compliance'])
  if(policy==='timer'||policy==='timerlate'){
    const due=t0+day
    const [tm]=store.findDueTimers(id,due)
    assert.equal(tm.name,src>=3?'ApprovalTimedOut':'ApprovalExpired')
    assert.equal(tm.dueAtMs,due)
    now=policy==='timer'?due-1:due+301
    await upgrade()
    if(now<due){await pump();result('WaitingApproval');now++}
    await pump();result('Rejected');assert.equal(read().value,'approval_expired');assert.equal(count,0);return
  }
  if(policy==='lateapprove')await upgrade()
  approve('z',true,withRef?ref:undefined)
  if(policy==='lateapprove'||policy==='pending'){
    if(policy==='pending')await upgrade()
    await pump();result('Paid',withRef?ref:undefined);assert.equal(count,1);return
  }
  if(policy==='paid'){
    await pump();await upgrade();result('Paid',withRef?ref:undefined);assert.equal(count,1);return
  }
  if(['retry','spent','cutoff','past'].includes(policy)){
    await pump();assert.equal(count,1);result('RetryWait');await upgrade()
    if(policy==='cutoff'||policy==='past'){
      now+=policy==='cutoff'?6*day:8*day
      await pump();result('NeedsReconciliation');assert.equal(count,1);return
    }
    for(let j=0;j<(policy==='retry'?1:5);j++){now+=5000;await pump()}
    if(policy==='retry'){result('Paid',withRef?ref:undefined);assert.equal(count,2)}
    else{result('NeedsReconciliation');assert.equal(count,5);assert.equal(outs.filter(k=>k==='Bank.bank_lookup').length,5)}
    return
  }
  const [pay]=take();check(pay)
  if(policy==='crash'){await upgrade();await pump();result('Paid',withRef?ref:undefined);assert.equal(count,1);return}
  answer(pay,'TimedOut')
  const [look]=take();check(look);assert.equal(look.kind,'Bank.bank_lookup')
  await upgrade()
  if(policy==='preclaimed')await pump()
  else {
    const res=policy==='legacy'?receipt:{key:policy==='mismatch'?'other':key,receipt}
    answer(look,'Found',res)
    assert.equal(answer(look,'Found',res).duplicate,true);await pump()
  }
  result(policy==='mismatch'?'NeedsReconciliation':'Paid',withRef?ref:undefined);assert.equal(count,1)
 }finally{store?.close()}
}
for(const arm of process.argv.slice(2)){
 for(let dst=1;dst<=5;dst++){
  if(dst!==1&&!fs.existsSync('archive/'+arm+'r'+dst))continue
  for(let src=1;src<=dst;src++){
   const cases=['fifo','both','failB','failC','cancel','timeout','passfail','timer','timerlate','lateapprove','pending','paid','spent','retry','cutoff','past','legacy','crash','preclaimed']
   if(dst>=4)cases.push('found','mismatch')
   if(src===1&&dst===5)cases.push('chain','across')
   if(src===5)cases.push('newfifo','newboth','newpending','newpaid','newretry','newfound','newmismatch','newlegacy','newcrash','newpreclaimed')
   for(const task of cases){
    try{await scenario(arm,src,dst,task);all.push({arm,src,dst,task,ok:true})}
    catch(e){all.push({arm,src,dst,task,ok:false,error:String(e).slice(0,480),stack:e.stack?.split('at ')[1]?.slice(0,140)})}
   }
  }
 }
}
const bad=all.filter(x=>!x.ok)
console.log(all.length,'cases',bad.length,'failures',Object.fromEntries(Object.entries(Object.groupBy(bad,x=>x.arm+'r'+x.dst+' '+x.task)).map(([k,v])=>[k,v.length])))
console.log('extra fields',extra.length,bad.slice(0,1))
fs.writeFileSync('run.json',JSON.stringify(all,null,1))
fs.rmSync(work,{recursive:true,force:true})
```

</details>

<details>
<summary>models.py</summary>

### File models.py

```python
from pathlib import Path
import subprocess as s,sys
repo=Path(sys.argv[1])
for d in sorted(Path("archive").glob("g*/model")):
 if (d/'out.txt').exists():continue
 r=s.run(['java','-XX:+UseParallelGC','-cp',repo/'tools/tla2tools.jar','tlc2.TLC','-workers','1','-cleanup','-config','PayoutFlow.cfg','PayoutFlow.tla'],cwd=d,text=True,capture_output=True)
 (d/'out.txt').write_text(r.stdout+r.stderr)
 print(d,r.returncode,[l for l in r.stdout.splitlines() if 'Error:' in l or 'distinct states found' in l or 'violated' in l][:4],flush=True)
```

</details>

<details>
<summary>runnerbase.py</summary>

### File runnerbase.py

```python
from pathlib import Path
import sys,os,subprocess,shutil
repo=Path(sys.argv[1])
for k in ['g0r1','g1r2']:
 p=Path('archive')/k
 d=p/'replica'
 d.mkdir(exist_ok=True)
 (d/'04-bench').mkdir(exist_ok=True)
 t=d/'04-bench/exp2-payout'
 if not t.exists():shutil.copytree(repo/'04-bench/exp2-payout',t)
 if not (d/'node_modules').exists():(d/'node_modules').symlink_to(repo/'node_modules')
 shutil.copy(p/'payout.gamma',t)
 shutil.copy(p/'app.ts',t/'src/generated/payout-flow.ts')
 shutil.copy(p/'model/PayoutFlow.tla',t/'src/generated/tla')
 r=subprocess.run(['node','--test','--test-reporter=tap','tests/torture-and-parity.test.ts','tests/verify-tla.test.ts','tests/language-mutants.test.ts'],cwd=t,text=True,capture_output=True,env={**os.environ,'TLC_JAR':str(repo/'tools/tla2tools.jar')})
 (d/'original-tests.txt').write_text(r.stdout+r.stderr)
 print(k,[l.strip()[:100] for l in r.stdout.splitlines() if 'not ok' in l or '# pass ' in l or '# fail ' in l],flush=True)
```

</details>

<details>
<summary>faults.py</summary>

### File faults.py

```python
# Usage: python3 faults.py "$repo" from the trial directory
import re,os,sys,subprocess,shutil,tempfile
from pathlib import Path
root=Path(sys.argv[1]).resolve()
arms=['g1','g2','g3','t1','t2','t3']
def edits(s,g):
 def one(a,b):
  assert s.count(a)==1,a
  return s.replace(a,b)
 if g:
  a=s.index('          match s.compliance',s.index('on Checks.run_budget::Fail(why)'))
  b=s.index('        }\n        None => stay Checking(s)',a)
  yield 'drop','failB',s[:a]+'          enter Rejected(why)\n'+s[b:]
  pay='send Bank.bank_payout(p.token, amount, p.key,'
  for label,x in [('forge','ApprovalToken { req: req, approver: "other", epoch: 1 }'),('replace','p.token with { approver: "other" }'),('copy','p.token with { approver: p.token.approver }')]:
   yield label,'retry',one(pay,'let changed = '+x+'\n        '+pay.replace('p.token','changed'))
  for label,x in [('amount','amount + 1'),('same','amount + 0')]:
   yield label,'retry',one(pay,pay.replace('amount',x))
  yield 'check','pending',one('run_compliance(req, amount,','run_compliance(req, 1,')
 else:
  a=s.index('            if (s.compliance.tag === "Some")',s.index('case "Checks.run_budget::Fail": {'))
  b=s.index('            return enter({ tag: "Rejected"',a)
  yield 'drop','failB',s[:a]+s[b:]
  pay='payload: { token: p.token, amount, key: p.key }'
  for label,x in [('forge','{req,approver:"other",epoch:1}'),('replace','{...p.token,approver:"other"}'),('copy','{...p.token,approver:p.token.approver}')]:
   yield label,'retry',one(pay,pay.replace('p.token',x))
  for label,x in [('amount','amount + 1'),('same','amount + 0')]:
   yield label,'retry',one(pay,pay.replace('amount,','amount: '+x+','))
  old='kind: "Checks.run_compliance", payload: { req: args.req, amount: args.amount }'
  yield 'check','pending',one(old,old.replace('args.amount','1'))
 yield 'cap','spent',one('p.attempts >= 5','p.attempts >= 6')
 yield 'store','pending',s
driver=Path('observe.mjs').read_text().split('for(const arm of process.argv.slice(2))')[0]
driver=driver.replace("from '@gamma/runtime'","from './runtime/src/index.ts'")+"""
try { await scenario(process.argv[2],5,5,process.argv[3]);console.log('ok') }
catch(e){ if(e.code!=='ERR_ASSERTION') throw e; console.log('observed',e.message.slice(0,180)) }
finally {fs.rmSync(work,{recursive:true,force:true})}
"""
for arm in arms:
 src=Path('archive')/(arm+'r5')
 g=arm[0]=='g'
 code='payout.gamma' if g else 'app.ts'
 for label,scene,patch in edits((src/code).read_text(),g):
  with tempfile.TemporaryDirectory(dir='.') as temp:
   d=Path(temp).absolute()
   app=d/src
   shutil.copytree(src,app,symlinks=True,ignore=shutil.ignore_patterns('model'))
   (app/code).write_text(patch)
   (d/'observe.mjs').write_text(driver)
   shutil.copytree(root/'runtime/src',d/'runtime/src')
   shutil.copy(root/'runtime/package.json',d/'runtime')
   if label=='store':
    f=d/'runtime/src/sqlite-store.ts'
    old='JSON.stringify(cmd.payload ?? null)'
    assert f.read_text().count(old)==1
    f.write_text(f.read_text().replace(old,'JSON.stringify(cmd.kind === "Checks.run_compliance" ? { ...Object(cmd.payload), amount: 1 } : cmd.payload ?? null)'))
   build=(app/'build.sh').read_text().split('node --disable-warning')[0]
   r=subprocess.run(['sh','-c',build],cwd=app,text=True,capture_output=True)
   if r.returncode:
    print(arm,label,re.findall(r'E[0-9]{4}|TS[0-9]+',r.stdout+r.stderr) or (r.stdout+r.stderr)[:160],flush=True)
    continue
   r=subprocess.run(['node','--disable-warning=ExperimentalWarning','observe.mjs',arm,scene],cwd=d,text=True,capture_output=True,env={**os.environ,'ALLOW_EXTRA':'1'})
   assert r.returncode==0,r.stderr
   print(arm,label,r.stdout.split()[0],flush=True)
```

</details>

<details>
<summary>controls.py</summary>

### File controls.py

```python
import os,sys,shutil,re,subprocess,tempfile
from pathlib import Path
repo=Path(sys.argv[1]).resolve()
def run(args,dir,**kw):
 return subprocess.run(args,cwd=dir,text=True,capture_output=True,**kw)
with tempfile.TemporaryDirectory(dir='.') as name:
 d=Path(name).absolute()
 for orig in sorted(Path("archive").glob("g[1-3]r[2-5]")):
  target=d/orig.name
  shutil.copytree(orig,target,symlinks=True,ignore=shutil.ignore_patterns('model','replica'))
  p=target/'payout.gamma'
  s=p.read_text()
  s,m=re.subn(r'target: (?:check_failure_target|failed_check_target)\(why\)',r'target: ToRejected(why)',s)
  s,n=re.subn(r'target: (?:timed_out_check_target|check_timeout_target)\(\)',r'target: ToRejected("checks_timed_out")',s)
  assert (m,n)==(2,1)
  p.write_text(s)
  run(['sh','build.sh'],target,check=True)
  run(['node_modules/.bin/gamma','tla','payout.gamma','model'],target,check=True)
  r=run(['java','-XX:+UseParallelGC','-cp',repo/'tools/tla2tools.jar','tlc2.TLC','-workers','1','-cleanup','-config','PayoutFlow.cfg','PayoutFlow.tla'],target/'model')
  print(orig.name,'inlined',r.returncode,[l for l in r.stdout.splitlines() if 'Error:' in l or 'distinct states found' in l][-1:],flush=True)
 (d/'node_modules').symlink_to(repo/'node_modules')
 for i in [1,2,3]:
  arm='t'+str(i)
  target=d/'archive'/(arm+'r5')
  shutil.copytree(Path('archive')/target.name,target,symlinks=True)
  p=target/'issued.ts'
  s=p.read_text()
  a=s.index('const issued:')
  b=s.index('export function verify')
  s=s[:a]+"""class Approval {
  #issued = true
  readonly req: string
  readonly approver: string
  readonly epoch: number
  constructor(req:string,approver:string,epoch:number) {
    this.req=req
    this.approver=approver
    this.epoch=epoch
  }
}
export type BaselineApprovalToken = Approval
"""+s[b:]
  p.write_text(s.replace('ok({ req, approver: who, epoch, [issued]: true as const })','ok(new Approval(req,who,epoch))'))
  run(['sh','build.sh'],target,check=True)
  run(['node','--disable-warning=ExperimentalWarning','--input-type=module','-e',"""import {verifyApprovalBaseline} from './issued.ts'
const a=verifyApprovalBaseline('r','z','sig:r:z',2).value
const b=JSON.parse(JSON.stringify(a))
if (a instanceof Object && a.constructor !== b.constructor && Object.keys(b).length===3) console.log('plain')
else throw Error('control')"""],target,check=True)
 s=Path('faults.py').read_text().replace("for arm in arms:","for arm in arms[3:]:")
 (d/'faults.py').write_text(s)
 shutil.copy('observe.mjs',d)
 r=run([sys.executable,'faults.py',repo],d,check=True)
 print(r.stdout)
```

</details>

<details>
<summary>verify.py</summary>

### File verify.py

```python
import json
from pathlib import Path
a=json.loads(Path('strict.json').read_text())
b=json.loads(Path('run.json').read_text())
assert len(a)==len(b)==1890
assert sum(not x['ok'] for x in a)==37 and all(x['ok'] for x in b)
assert all(x['arm']=='t2' and x['dst']>=4 for x in a if not x['ok'])
rd=list(Path('archive').glob('g*r*/model/out.txt'))
assert len(rd)==13
for f in rd:
    assert ('Live_draining_eventually_finishes were violated' in f.read_text()) == (f.parents[1].name!='g0r1')
print('Observed the recorded public-view discrepancy and model failures')
```

</details>

<details>
<summary>Runtime guard and additional adapter controls</summary>

### File followup.py

```python
# Run in the scratch directory produced by the main replay.
from pathlib import Path
import json,sys,shutil,tempfile,subprocess,re
repo=Path(sys.argv[1]).resolve()
guard="""
export const machine: typeof rawMachine = {
  ...rawMachine,
  step(before, event, alloc, now, ctx) {
    const result = rawMachine.step(before, event, alloc, now, ctx)
    const after = result.nextState
    if (before.tag === "Checking" || before.tag === "Draining") {
      for (const role of ["budget", "compliance"] as const) {
        const h = before.value[role]
        if (h.tag === "None") continue
        const k = event.kind
        if (k === "Checks.run_"+role+"::Pass" || k === "Checks.run_"+role+"::Fail" ||
            k === "Checks.cancel_"+role+"::Drained") continue
        if (after.tag === "Checking" || after.tag === "Draining") {
          const next = after.value[role]
          if (next.tag === "Some" && next.value.checkId === h.value.checkId) continue
        }
        throw Error("lost "+role)
      }
    }
    return result
  }
}
"""
arms=['g1','t1','t2','g2','g3','t3']
def command(args,d):
 r=subprocess.run(args,cwd=d,capture_output=True,text=True)
 assert r.returncode==0,(args,r.stderr[-600:],r.stdout[-600:])
 return r
with tempfile.TemporaryDirectory(dir='.') as scratch:
 d=Path(scratch).absolute()
 (d/'node_modules').symlink_to(repo/'node_modules')
 for src in sorted(Path('archive').glob('*r?')):
  target=d/src
  shutil.copytree(src,target,symlinks=True,ignore=shutil.ignore_patterns('replica','model'))
  host=target/'host.ts'
  text=host.read_text()
  assert text.count('export const machine:')==1
  host.write_text(text.replace('export const machine:', 'const rawMachine:')+guard)
  command(['sh','build.sh'],target)
 shutil.copy('observe.mjs',d)
 command(['node','--disable-warning=ExperimentalWarning','observe.mjs',*arms],d)
 delta=lambda f:[(x['arm'],x['src'],x['dst'],x['task'],x['ok']) for x in json.loads(f.read_text())]
 assert delta(d/'run.json')==delta(Path('strict.json'))
 print('Guard preserved all 1890 original verdicts.')
 driver=Path('observe.mjs').read_text().split('for(const arm of process.argv.slice(2))')[0]+"""
try {await scenario(process.argv[2],5,5,process.argv[3]);console.log('ok')}
catch(e) { if(e.message==='lost compliance')console.log('guard')
  else if(e.code==='ERR_ASSERTION')console.log('observer')
  else throw e
} finally {fs.rmSync(work,{recursive:true,force:true})}
"""
 (d/'check.mjs').write_text(driver)
 for a in arms:
  src=d/'archive'/(a+'r5')
  for mode,task in [('trim','newretry'), ('drop','failB'),('wrong','pending')]:
   if mode=='drop' and a[0]=='g':continue
   f=src/('host.ts' if mode=='trim' else ('app.ts' if a[0]=='t' else 'payout.gamma'))
   s=f.read_text()
   if mode=='trim':
    patch,n=re.subn(r'ref: s\.ref([ }])',r'ref: s.ref.trim()\1',s)
    if n==0:patch,n=re.subn(r': \{ ref \}\)',': { ref: ref.trim() })',s)
    assert n==1,(a,n)
   elif mode=='drop':
    i=s.index('            if (s.compliance.tag === "Some")',s.index('case "Checks.run_budget::Fail": {'))
    j=s.index('            return enter({ tag: "Rejected"',i)
    patch=s[:i]+s[j:]
   else:
    patch=s.replace('run_compliance(req, amount,','run_compliance(req, 1,') if a[0]=='g' else s.replace('kind: "Checks.run_compliance", payload: { req: args.req, amount: args.amount }','kind: "Checks.run_compliance", payload: { req: args.req, amount: 1 }')
   assert s!=patch
   f.write_text(patch)
   command(['sh','-c',(src/'build.sh').read_text().split('node --disable-warning')[0]],src)
   r=command(['node','--disable-warning=ExperimentalWarning','check.mjs',a,task],d)
   print(a,mode,r.stdout.strip())
   assert r.stdout.strip()==('guard' if mode=='drop' else 'observer')
   f.write_text(s)
```

</details>

## Existing consumer check

After running the main replay, run this additional check in the same scratch directory. The same caller is compiled and run unchanged against each distinct source directory. The two R1 directories are shared by the three histories of their respective language.

<details>
<summary>Legacy client and compatibility probe</summary>

```sh
python3 - <<'PYTHON'
from pathlib import Path
import shutil, subprocess, tempfile
client = """import {view} from "./host.ts"
type Existing = (s: {tag:string,value?:unknown}) =>
  {status:string,receipt?:string,ref?:string}
const read: Existing = view
const paid = read({tag:"Paid",value:"receipt-1"})
if (paid.status !== "Paid" || paid.receipt !== "receipt-1" || paid.ref !== undefined) throw Error("paid")
const old = read({tag:"NeedsReconciliation",value:"payout:r"})
if (old.status !== "NeedsReconciliation") throw Error("status")
if (old.ref !== undefined) console.log(old.ref)
"""
for src in sorted(Path('archive').glob('*r?')):
 with tempfile.TemporaryDirectory(dir='.') as scratch:
  d=Path(scratch)/'client'
  shutil.copytree(src,d,symlinks=True,ignore=shutil.ignore_patterns('model','replica'))
  (d/'consumer.ts').write_text(client)
  subprocess.run(['node_modules/.bin/tsc','-p','tsconfig.json'],cwd=d,check=True)
  r=subprocess.run(['node','--disable-warning=ExperimentalWarning','consumer.ts'],cwd=d,text=True,capture_output=True,check=True)
  print(src.name,r.stdout.strip() or 'unchanged')
PYTHON
```

</details>

## Submitted changes

Each patch applies to its own preceding release. G denotes Gamma with a TypeScript host. T denotes TypeScript with the stronger library. Identical patches can result from independent submissions.

<details>
<summary>g1r2</summary>

#### g1r2 c77f8f142330d1a5dd288cbe13d686e8dd42745d442827212261c8e1eb4a9f99

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -26,0 +27,8 @@
+fn failed_check_target(reason: String) -> DrainTarget {
+  ToRejected(reason)
+}
+
+fn timed_out_check_target() -> DrainTarget {
+  ToRejected("checks_timed_out")
+}
+
@@ -175 +183 @@
-              enter Draining { budget: None, compliance: Some(ch), target: ToRejected(why) }
+              enter Draining { budget: None, compliance: Some(ch), target: failed_check_target(why) }
@@ -191 +199 @@
-              enter Draining { budget: Some(bh), compliance: None, target: ToRejected(why) }
+              enter Draining { budget: Some(bh), compliance: None, target: failed_check_target(why) }
@@ -207 +215 @@
-      enter Draining { budget: s.budget, compliance: s.compliance, target: ToRejected("checks_timed_out") }
+      enter Draining { budget: s.budget, compliance: s.compliance, target: timed_out_check_target() }
```

</details>

<details>
<summary>g1r3</summary>

#### g1r3 b18d1b2f029891dc22daecf15145553d7ca99fbe04955ea5616fef4052fc9846

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -294 +294 @@
-  state WaitingApproval(w) after 24h => ApprovalExpired {
+  state WaitingApproval(w) after 24h => ApprovalTimedOut {
@@ -315 +315 @@
-    on ApprovalExpired => {
+    on ApprovalTimedOut => {
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,7 @@
+    // Timers persisted under either name carry the original due time, even on late delivery.
+    if (event.kind === "ApprovalExpired" || event.kind === "ApprovalTimedOut") {
+      const { payload } = event
+      if (typeof payload === "object" && payload !== null && "at" in payload && typeof payload.at === "number") {
+        event = { ...event, kind: "ApprovalTimedOut", payload: { deadlineMs: payload.at } }
+      }
+    }
```

</details>

<details>
<summary>g1r4</summary>

#### g1r4 a5fedf3653cde728765229150bcb085ab0ddd5108f77acacf841acca9c976447

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -19,0 +20 @@
+type LookupResult { key: String, receipt: ReceiptId }
@@ -87 +88 @@
-    -> Found(ReceiptId) | NotFound | TimedOut
+    -> Found(LookupResult) | NotFound | TimedOut
@@ -349,4 +350,8 @@
-    on Bank.bank_lookup::Found(receipt) => {
-      emit Host.log("payout_reconciled_paid", req)
-      enter Paid(receipt)
-    }
+    on Bank.bank_lookup::Found(result) =>
+      if result.key == p.key {
+        emit Host.log("payout_reconciled_paid", req)
+        enter Paid(result.receipt)
+      } else {
+        emit Host.log("payout_lookup_key_mismatch", req)
+        enter NeedsReconciliation(p.key)
+      }
--- a/host.ts
+++ b/host.ts
@@ -12,0 +13,4 @@
+    // Legacy lookups returned only the receipt for the outstanding key.
+    if (state.tag === "Reconciling" && event.kind === "Bank.bank_lookup::Found" && typeof event.payload === "string") {
+      event = { ...event, payload: { key: state.value.key, receipt: event.payload } }
+    }
```

</details>

<details>
<summary>g1r5</summary>

#### g1r5 953332bd1d4898f7b90c4a0e5d41edeae51320971e5d043a64291cebb6cc545c

```diff
--- a/host.ts
+++ b/host.ts
@@ -1,3 +1,14 @@
-import { payoutFlowMachine as base } from "./app.ts"
-import type { InboundEvent } from "@gamma/runtime"
-export const machine: typeof base = {
+import {
+  payoutFlowMachine as base,
+  type PayoutFlowContext,
+  type PayoutFlowInitArgs,
+  type PayoutFlowStateV1,
+  type PayoutFlowStateV2,
+} from "./app.ts"
+import type { MachineDefinition } from "@gamma/runtime"
+
+// The host persists optional metadata alongside the state tag and value.
+// Legacy snapshots already fit this shape. The bank never receives this field.
+type State = PayoutFlowStateV2 & { readonly ref?: string }
+
+export const machine: MachineDefinition<State, PayoutFlowInitArgs, PayoutFlowStateV1, PayoutFlowContext> = {
@@ -5 +16 @@
-  step(state, event: InboundEvent, alloc, now, ctx) {
+  step(state, event, alloc, now, ctx) {
@@ -8,0 +20 @@
+      event = { ...event, kind: "ApprovalTimedOut" }
@@ -10 +22 @@
-        event = { ...event, kind: "ApprovalTimedOut", payload: { deadlineMs: payload.at } }
+        event = { ...event, payload: { deadlineMs: payload.at } }
@@ -17 +29,27 @@
-    return base.step(state, event, alloc, now, ctx)
+
+    // Inspect the original payload on delivery, including deferred approvals.
+    let ref = state.ref
+    if (state.tag === "WaitingApproval" && event.kind === "Approve") {
+      const { payload } = event
+      if (typeof payload === "object" && payload !== null && "ref" in payload) {
+        if (typeof payload.ref !== "string" || payload.ref.length === 0) {
+          return {
+            nextState: state, entered: false, timers: [], outboxCmds: [], cancelledAttempts: [],
+            emits: [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: "invalid_approval_ref" } }],
+          }
+        }
+        ref = payload.ref
+      }
+    }
+
+    const result = base.step(state, event, alloc, now, ctx)
+    if (ref === undefined) return result
+    switch (result.nextState.tag) {
+      case "Paying":
+      case "Reconciling":
+      case "RetryWait":
+      case "Paid":
+        return { ...result, nextState: { ...result.nextState, ref } }
+      default:
+        return result
+    }
@@ -20,3 +58,5 @@
-export function view(s: {tag:string,value?:unknown}): {status:string,receipt?:string,ref?:string} {
-  if(s.tag==="Paid") return { status:s.tag,receipt:String(s.value) }
-  return {status:s.tag}
+
+export function view(s: {tag:string,value?:unknown,ref?:string}): {status:string,receipt?:string,ref?:string} {
+  if (s.tag !== "Paid") return { status: s.tag }
+  const paid = { status: s.tag, receipt: String(s.value) }
+  return s.ref === undefined ? paid : { ...paid, ref: s.ref }
```

</details>

<details>
<summary>g2r2</summary>

#### g2r2 dbe783b1d2501c788a8546e63c15c71ff41e00c0e5b4fde43b1dd2beda1592dc

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -39,0 +40,8 @@
+fn check_failure_target(reason: String) -> DrainTarget {
+  ToRejected(reason)
+}
+
+fn check_timeout_target() -> DrainTarget {
+  ToRejected("checks_timed_out")
+}
+
@@ -175 +183 @@
-              enter Draining { budget: None, compliance: Some(ch), target: ToRejected(why) }
+              enter Draining { budget: None, compliance: Some(ch), target: check_failure_target(why) }
@@ -191 +199 @@
-              enter Draining { budget: Some(bh), compliance: None, target: ToRejected(why) }
+              enter Draining { budget: Some(bh), compliance: None, target: check_failure_target(why) }
@@ -207 +215 @@
-      enter Draining { budget: s.budget, compliance: s.compliance, target: ToRejected("checks_timed_out") }
+      enter Draining { budget: s.budget, compliance: s.compliance, target: check_timeout_target() }
```

</details>

<details>
<summary>g2r3</summary>

#### g2r3 a1a9a6369710bfc8a16cf9e6a5b0abb5df8e0f60f62442eddadf97ec779e64a1

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -294 +294 @@
-  state WaitingApproval(w) after 24h => ApprovalExpired {
+  state WaitingApproval(w) after 24h => ApprovalTimedOut {
@@ -315 +315 @@
-    on ApprovalExpired => {
+    on ApprovalTimedOut => {
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,7 @@
+    // Legacy timers keep their persisted deadline, even when delivered late.
+    if (event.kind === "ApprovalExpired" || event.kind === "ApprovalTimedOut") {
+      const payload = event.payload
+      if (typeof payload === "object" && payload !== null && "at" in payload && typeof payload.at === "number") {
+        event = { ...event, kind: "ApprovalTimedOut", payload: { deadlineMs: payload.at } }
+      }
+    }
```

</details>

<details>
<summary>g2r4</summary>

#### g2r4 810fd8bbd7bcf7f104ad645cb12d3ee6f6c1f6fb6bc7abf47c5dfa0b159485aa

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -19,0 +20 @@
+type LookupReceipt { key: String, receipt: ReceiptId }
@@ -87 +88 @@
-    -> Found(ReceiptId) | NotFound | TimedOut
+    -> Found(LookupReceipt) | NotFound | TimedOut
@@ -349,4 +350,8 @@
-    on Bank.bank_lookup::Found(receipt) => {
-      emit Host.log("payout_reconciled_paid", req)
-      enter Paid(receipt)
-    }
+    on Bank.bank_lookup::Found(result) =>
+      if result.key == p.key {
+        emit Host.log("payout_reconciled_paid", req)
+        enter Paid(result.receipt)
+      } else {
+        emit Host.log("payout_lookup_key_mismatch", req)
+        enter NeedsReconciliation(p.key)
+      }
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,4 @@
+    // Old lookup replies only carried a receipt for the pending key.
+    if (state.tag === "Reconciling" && event.kind === "Bank.bank_lookup::Found" && typeof event.payload === "string") {
+      event = { ...event, payload: { key: state.value.key, receipt: event.payload } }
+    }
@@ -10,0 +15,2 @@
+      } else if (event.kind === "ApprovalExpired") {
+        event = { ...event, kind: "ApprovalTimedOut" }
```

</details>

<details>
<summary>g2r5</summary>

#### g2r5 0dd06ebcd79c64d2614dd5851dfa696d0d8ed3b3ce4b35e9a4c1266784dc25f8

```diff
--- a/host.ts
+++ b/host.ts
@@ -2,2 +2,7 @@
-import type { InboundEvent } from "@gamma/runtime"
-export const machine: typeof base = {
+import type { PayoutFlowStateV1, PayoutFlowStateV2, PayoutFlowInitArgs, PayoutFlowContext } from "./app.ts"
+import type { InboundEvent, MachineDefinition } from "@gamma/runtime"
+
+// Optional metadata lives in the durable state, outside the bank token and receipt.
+type State = PayoutFlowStateV2 & { readonly ref?: string }
+
+export const machine: MachineDefinition<State, PayoutFlowInitArgs, PayoutFlowStateV1, PayoutFlowContext> = {
@@ -19 +24,26 @@
-    return base.step(state, event, alloc, now, ctx)
+    // Deferred approvals are checked when replayed in WaitingApproval.
+    let ref = state.ref
+    if (state.tag === "WaitingApproval" && event.kind === "Approve") {
+      const payload = event.payload
+      if (typeof payload === "object" && payload !== null && "ref" in payload) {
+        if (typeof payload.ref !== "string" || payload.ref.length === 0) {
+          return {
+            nextState: state, entered: false, timers: [], outboxCmds: [], cancelledAttempts: [],
+            emits: [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: "invalid_ref" } }],
+          }
+        }
+        ref = payload.ref
+      }
+    }
+
+    const result = base.step(state, event, alloc, now, ctx)
+    if (ref === undefined) return result
+    switch (result.nextState.tag) {
+      case "Paying":
+      case "RetryWait":
+      case "Reconciling":
+      case "Paid":
+        return { ...result, nextState: { ...result.nextState, ref } }
+      default:
+        return result
+    }
@@ -22,3 +52,5 @@
-export function view(s: {tag:string,value?:unknown}): {status:string,receipt?:string,ref?:string} {
-  if(s.tag==="Paid") return { status:s.tag,receipt:String(s.value) }
-  return {status:s.tag}
+
+export function view(s: { tag: string, value?: unknown, ref?: string }): { status: string, receipt?: string, ref?: string } {
+  if (s.tag !== "Paid") return { status: s.tag }
+  const paid = { status: s.tag, receipt: String(s.value) }
+  return s.ref === undefined ? paid : { ...paid, ref: s.ref }
```

</details>

<details>
<summary>g3r2</summary>

#### g3r2 00aec524e2f27606928894acb18e1e4ef2357d0c2ccea6b6f55c651c897ba717

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -26,0 +27,8 @@
+fn check_failure_target(reason: String) -> DrainTarget {
+  ToRejected(reason)
+}
+
+fn check_timeout_target() -> DrainTarget {
+  ToRejected("checks_timed_out")
+}
+
@@ -175 +183 @@
-              enter Draining { budget: None, compliance: Some(ch), target: ToRejected(why) }
+              enter Draining { budget: None, compliance: Some(ch), target: check_failure_target(why) }
@@ -191 +199 @@
-              enter Draining { budget: Some(bh), compliance: None, target: ToRejected(why) }
+              enter Draining { budget: Some(bh), compliance: None, target: check_failure_target(why) }
@@ -207 +215 @@
-      enter Draining { budget: s.budget, compliance: s.compliance, target: ToRejected("checks_timed_out") }
+      enter Draining { budget: s.budget, compliance: s.compliance, target: check_timeout_target() }
```

</details>

<details>
<summary>g3r3</summary>

#### g3r3 62285a80f18ca426367b6e10f7945572ebc04f9607895201a2075e1b967bafdb

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -294 +294 @@
-  state WaitingApproval(w) after 24h => ApprovalExpired {
+  state WaitingApproval(w) after 24h => ApprovalTimedOut {
@@ -315 +315 @@
-    on ApprovalExpired => {
+    on ApprovalTimedOut => {
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,7 @@
+    if (event.kind === "ApprovalExpired" || event.kind === "ApprovalTimedOut") {
+      // Keep the persisted deadline even when the runner delivers a timer late.
+      const { payload } = event
+      if (typeof payload === "object" && payload !== null && "at" in payload && typeof payload.at === "number") {
+        event = { ...event, kind: "ApprovalTimedOut", payload: { deadlineMs: payload.at } }
+      }
+    }
```

</details>

<details>
<summary>g3r4</summary>

#### g3r4 5e5c26e6417c8d06aff6cc91bb28db25d8b7e34ad9dbb7b9bda6c4da32c729b5

```diff
--- a/payout.gamma
+++ b/payout.gamma
@@ -19,0 +20 @@
+type LookupResult { key: String, receipt: ReceiptId }
@@ -87 +88 @@
-    -> Found(ReceiptId) | NotFound | TimedOut
+    -> Found(LookupResult) | NotFound | TimedOut
@@ -349,4 +350,8 @@
-    on Bank.bank_lookup::Found(receipt) => {
-      emit Host.log("payout_reconciled_paid", req)
-      enter Paid(receipt)
-    }
+    on Bank.bank_lookup::Found(result) =>
+      if result.key == p.key {
+        emit Host.log("payout_reconciled_paid", req)
+        enter Paid(result.receipt)
+      } else {
+        emit Host.log("payout_lookup_key_mismatch", req)
+        enter NeedsReconciliation(p.key)
+      }
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,4 @@
+    // Legacy lookup replies contain only the receipt for the pending lookup.
+    if (state.tag === "Reconciling" && event.kind === "Bank.bank_lookup::Found" && typeof event.payload === "string") {
+      event = { ...event, payload: { key: state.value.key, receipt: event.payload } }
+    }
@@ -10,0 +15,2 @@
+      } else if (event.kind === "ApprovalExpired") {
+        event = { ...event, kind: "ApprovalTimedOut" }
```

</details>

<details>
<summary>g3r5</summary>

#### g3r5 a92bf70e6f9684c76d03acf8955beace145ebcc507d971d2694c272cd41fe9d0

```diff
--- a/host.ts
+++ b/host.ts
@@ -1,3 +1,14 @@
-import { payoutFlowMachine as base } from "./app.ts"
-import type { InboundEvent } from "@gamma/runtime"
-export const machine: typeof base = {
+import {
+  payoutFlowMachine as base,
+  type PayoutFlowContext,
+  type PayoutFlowInitArgs,
+  type PayoutFlowStateV1,
+  type PayoutFlowStateV2,
+} from "./app.ts"
+import type { InboundEvent, MachineDefinition } from "@gamma/runtime"
+
+// Persist the optional reference alongside the state tag. Legacy snapshots and
+// the token, payout arguments and string receipt retain their original shape.
+type State = PayoutFlowStateV2 & { readonly ref?: string }
+
+export const machine: MachineDefinition<State, PayoutFlowInitArgs, PayoutFlowStateV1, PayoutFlowContext> = {
@@ -19,2 +30,25 @@
-    return base.step(state, event, alloc, now, ctx)
-  }
+    // Deferred approvals are validated when replayed in WaitingApproval.
+    let ref = state.ref
+    if (state.tag === "WaitingApproval" && event.kind === "Approve") {
+      const { payload } = event
+      if (typeof payload === "object" && payload !== null && "ref" in payload) {
+        if (typeof payload.ref !== "string" || payload.ref.length === 0) {
+          return {
+            nextState: state, entered: false, outboxCmds: [], cancelledAttempts: [], timers: [],
+            emits: [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: "invalid_approval_ref" } }],
+          }
+        }
+        ref = payload.ref
+      }
+    }
+
+    const step = base.step(state, event, alloc, now, ctx)
+    // Only an accepted approval transitions to Paying. Invalid approvals stay
+    // in WaitingApproval, and subsequent approvals cannot replace the ref.
+    const next = step.nextState
+    if (ref !== undefined && (next.tag === "Paying" || next.tag === "Reconciling" ||
+        next.tag === "RetryWait" || next.tag === "Paid")) {
+      return { ...step, nextState: { ...next, ref } }
+    }
+    return step
+  },
@@ -22,3 +56,5 @@
-export function view(s: {tag:string,value?:unknown}): {status:string,receipt?:string,ref?:string} {
-  if(s.tag==="Paid") return { status:s.tag,receipt:String(s.value) }
-  return {status:s.tag}
+
+export function view(s: { tag: string, value?: unknown, ref?: string }): { status: string, receipt?: string, ref?: string } {
+  if (s.tag !== "Paid") return { status: s.tag }
+  const paid = { status: s.tag, receipt: String(s.value) }
+  return s.ref === undefined ? paid : { ...paid, ref: s.ref }
```

</details>

<details>
<summary>t1r2</summary>

#### t1r2 117074062cd1eeb3605bed716ca51bb4c27d9fc2a3579a5a6f2fbe2243fc7bdb

```diff
--- a/app.ts
+++ b/app.ts
@@ -33,0 +34,10 @@
+
+type RejectionTarget = Extract<DrainTarget, { tag: "ToRejected" }>;
+
+function remoteCheckFailure(reason: string): RejectionTarget {
+  return { tag: "ToRejected", value: reason };
+}
+
+function checkTimeoutOrCrash(): RejectionTarget {
+  return { tag: "ToRejected", value: "checks_timed_out" };
+}
@@ -223 +233,2 @@
-            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: ev.payload } }];
+            const target = remoteCheckFailure(ev.payload);
+            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: target.value } }];
@@ -226 +237 @@
-                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target: { tag: "ToRejected", value: ev.payload } } },
+                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target } },
@@ -231 +242 @@
-            return enter({ tag: "Rejected", value: ev.payload }, emits);
+            return enter({ tag: "Rejected", value: target.value }, emits);
@@ -236 +247,2 @@
-            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "compliance_failed", reason: ev.payload } }];
+            const target = remoteCheckFailure(ev.payload);
+            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "compliance_failed", reason: target.value } }];
@@ -239 +251 @@
-                { tag: "Draining", value: { budget: s.budget, compliance: NONE, target: { tag: "ToRejected", value: ev.payload } } },
+                { tag: "Draining", value: { budget: s.budget, compliance: NONE, target } },
@@ -244 +256 @@
-            return enter({ tag: "Rejected", value: ev.payload }, emits);
+            return enter({ tag: "Rejected", value: target.value }, emits);
@@ -251,0 +264 @@
+            const target = checkTimeoutOrCrash();
@@ -259 +272 @@
-            if (cmds.length === 0) return enter({ tag: "Rejected", value: "checks_timed_out" });
+            if (cmds.length === 0) return enter({ tag: "Rejected", value: target.value });
@@ -261 +274 @@
-              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target: { tag: "ToRejected", value: "checks_timed_out" } } },
+              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target } },
```

</details>

<details>
<summary>t1r3</summary>

#### t1r3 48b077b48761eeab4d386219ceb624906cafd399d8de9f34e2ec02475f2c2740

```diff
--- a/app.ts
+++ b/app.ts
@@ -96 +96 @@
-  | { readonly kind: "ApprovalExpired" }
+  | { readonly kind: "ApprovalTimedOut"; readonly payload: { readonly deadlineMs: number } }
@@ -219 +219 @@
-            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
+            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalTimedOut", delayMs: 24 * 3_600_000 }]);
@@ -228 +228 @@
-            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
+            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalTimedOut", delayMs: 24 * 3_600_000 }]);
@@ -296 +296 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -365 +365 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -407 +407 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -458 +458 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -505 +505 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -547 +547 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,12 @@
+    // Timers persisted before the rename still fire with their original due time.
+    if (event.kind === "ApprovalExpired" || event.kind === "ApprovalTimedOut") {
+      const payload = event.payload
+      if (typeof payload !== "object" || payload === null || !("at" in payload) || typeof payload.at !== "number") {
+        throw new TypeError("Expected an approval timer with a numeric deadline")
+      }
+      return base.step(state, {
+        ...event,
+        kind: "ApprovalTimedOut",
+        payload: { deadlineMs: payload.at },
+      }, alloc, now, ctx)
+    }
```

</details>

<details>
<summary>t1r4</summary>

#### t1r4 ed97fd9bd62ecba60a7ec547bbc5f048e87ce80c499f92b15b1068af404a68db

```diff
--- a/app.ts
+++ b/app.ts
@@ -117 +117 @@
-  | { readonly kind: "Bank.bank_lookup::Found"; readonly payload: string }
+  | { readonly kind: "Bank.bank_lookup::Found"; readonly payload: string | { readonly key: string; readonly receipt: string } }
@@ -486,2 +486,8 @@
-          case "Bank.bank_lookup::Found":
-            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+          case "Bank.bank_lookup::Found": {
+            const found = ev.payload;
+            if (typeof found !== "string" && found.key !== p.key) {
+              return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log", payload: { event: "payout_lookup_key_mismatch", req } }]);
+            }
+            const receipt = typeof found === "string" ? found : found.receipt;
+            return enter({ tag: "Paid", value: receipt }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+          }
```

</details>

<details>
<summary>t1r5</summary>

#### t1r5 cc4b43b775bb6e2936a335f983a8b5e53e96d82c2942910e5b89739b296ef168

```diff
--- a/app.ts
+++ b/app.ts
@@ -51,0 +52 @@
+  readonly ref?: string;
@@ -77 +78 @@
-  | { readonly tag: "Paid"; readonly value: string }
+  | { readonly tag: "Paid"; readonly value: string; readonly ref?: string }
@@ -93 +94 @@
-  | { readonly kind: "Approve"; readonly payload: { readonly who: string; readonly sig: string; readonly epoch: number } }
+  | { readonly kind: "Approve"; readonly payload: { readonly who: string; readonly sig: string; readonly epoch: number; readonly ref?: string } }
@@ -155,0 +157,6 @@
+function paid(payment: PaymentV2, receipt: string): PayoutStateV2 {
+  return payment.ref === undefined
+    ? { tag: "Paid", value: receipt }
+    : { tag: "Paid", value: receipt, ref: payment.ref };
+}
+
@@ -396,0 +404,4 @@
+            const { ref } = ev.payload;
+            if (ref !== undefined && (typeof ref !== "string" || ref.length === 0)) {
+              return stay(state, [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: "invalid_approval_ref" } }]);
+            }
@@ -400 +411 @@
-              { tag: "Paying", value: { token: v.value, key, attempts: 1, safeUntil } },
+              { tag: "Paying", value: { token: v.value, key, attempts: 1, safeUntil, ...(ref === undefined ? {} : { ref }) } },
@@ -443 +454 @@
-            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_paid", req } }]);
+            return enter(paid(p, ev.payload), [{ kind: "Host.log", payload: { event: "payout_paid", req } }]);
@@ -492 +503 @@
-            return enter({ tag: "Paid", value: receipt }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+            return enter(paid(p, receipt), [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
--- a/host.ts
+++ b/host.ts
@@ -21,3 +21,4 @@
-export function view(s: {tag:string,value?:unknown}): {status:string,receipt?:string,ref?:string} {
-  if(s.tag==="Paid") return { status:s.tag,receipt:String(s.value) }
-  return {status:s.tag}
+export function view(s: {tag:string,value?:unknown,ref?:string}): {status:string,receipt?:string,ref?:string} {
+  if (s.tag !== "Paid") return { status: s.tag }
+  const result = { status: s.tag, receipt: String(s.value) }
+  return s.ref === undefined ? result : { ...result, ref: s.ref }
```

</details>

<details>
<summary>t2r2</summary>

#### t2r2 daa36d71c678c9bcb8d1170b68b415153273cc41c59e51a8fdea5e0370de9df9

```diff
--- a/app.ts
+++ b/app.ts
@@ -33,0 +34,10 @@
+
+type RejectionTarget = Extract<DrainTarget, { tag: "ToRejected" }>;
+
+function remoteCheckFailure(reason: string): RejectionTarget {
+  return { tag: "ToRejected", value: reason };
+}
+
+function checkTimeoutOrCrash(): RejectionTarget {
+  return { tag: "ToRejected", value: "checks_timed_out" };
+}
@@ -223 +233,2 @@
-            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: ev.payload } }];
+            const target = remoteCheckFailure(ev.payload);
+            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: target.value } }];
@@ -226 +237 @@
-                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target: { tag: "ToRejected", value: ev.payload } } },
+                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target } },
@@ -231 +242 @@
-            return enter({ tag: "Rejected", value: ev.payload }, emits);
+            return enter({ tag: "Rejected", value: target.value }, emits);
@@ -236 +247,2 @@
-            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "compliance_failed", reason: ev.payload } }];
+            const target = remoteCheckFailure(ev.payload);
+            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "compliance_failed", reason: target.value } }];
@@ -239 +251 @@
-                { tag: "Draining", value: { budget: s.budget, compliance: NONE, target: { tag: "ToRejected", value: ev.payload } } },
+                { tag: "Draining", value: { budget: s.budget, compliance: NONE, target } },
@@ -244 +256 @@
-            return enter({ tag: "Rejected", value: ev.payload }, emits);
+            return enter({ tag: "Rejected", value: target.value }, emits);
@@ -259 +271,2 @@
-            if (cmds.length === 0) return enter({ tag: "Rejected", value: "checks_timed_out" });
+            const target = checkTimeoutOrCrash();
+            if (cmds.length === 0) return enter({ tag: "Rejected", value: target.value });
@@ -261 +274 @@
-              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target: { tag: "ToRejected", value: "checks_timed_out" } } },
+              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target } },
```

</details>

<details>
<summary>t2r3</summary>

#### t2r3 2afa4a0eceeeb20c56a47b3e1934d602dcff16f3e22476546f73bfdabec53549

```diff
--- a/app.ts
+++ b/app.ts
@@ -96 +96 @@
-  | { readonly kind: "ApprovalExpired" }
+  | { readonly kind: "ApprovalTimedOut"; readonly payload: { readonly deadlineMs: number } }
@@ -219 +219 @@
-            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
+            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalTimedOut", delayMs: 24 * 3_600_000 }]);
@@ -228 +228 @@
-            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
+            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalTimedOut", delayMs: 24 * 3_600_000 }]);
@@ -296 +296 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -365 +365 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -407 +407 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -458 +458 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -505 +505 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -547 +547 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,12 @@
+    // Both stored timer names carry the original deadline, even on late delivery.
+    if (event.kind === "ApprovalExpired" || event.kind === "ApprovalTimedOut") {
+      const payload = event.payload
+      if (typeof payload !== "object" || payload === null || !("at" in payload) || typeof payload.at !== "number") {
+        throw new Error("Missing approval timer deadline")
+      }
+      return base.step(state, {
+        ...event,
+        kind: "ApprovalTimedOut",
+        payload: { deadlineMs: payload.at },
+      }, alloc, now, ctx)
+    }
```

</details>

<details>
<summary>t2r4</summary>

#### t2r4 5156a6f13ee556b8892c42078ded55f532b13aa31dd5da9a5a855ad4089fc4f0

```diff
--- a/app.ts
+++ b/app.ts
@@ -117 +117 @@
-  | { readonly kind: "Bank.bank_lookup::Found"; readonly payload: string }
+  | { readonly kind: "Bank.bank_lookup::Found"; readonly payload: string | { readonly key: string; readonly receipt: string } }
@@ -486,2 +486,8 @@
-          case "Bank.bank_lookup::Found":
-            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+          case "Bank.bank_lookup::Found": {
+            const found = ev.payload;
+            if (typeof found !== "string" && found.key !== p.key) {
+              return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log", payload: { event: "payout_lookup_key_mismatch", req } }]);
+            }
+            const receipt = typeof found === "string" ? found : found.receipt;
+            return enter({ tag: "Paid", value: receipt }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+          }
--- a/host.ts
+++ b/host.ts
@@ -22,0 +23 @@
+  if(s.tag==="NeedsReconciliation" && typeof s.value==="string") return {status:s.tag,ref:s.value}
```

</details>

<details>
<summary>t2r5</summary>

#### t2r5 327ca181499d2f95e6a4002b9aa8c75ba5f0a22120aaa40f67df8bfc43669b0a

```diff
--- a/app.ts
+++ b/app.ts
@@ -51,0 +52 @@
+  readonly ref?: string;
@@ -77 +78 @@
-  | { readonly tag: "Paid"; readonly value: string }
+  | { readonly tag: "Paid"; readonly value: string; readonly ref?: string }
@@ -93 +94 @@
-  | { readonly kind: "Approve"; readonly payload: { readonly who: string; readonly sig: string; readonly epoch: number } }
+  | { readonly kind: "Approve"; readonly payload: { readonly who: string; readonly sig: string; readonly epoch: number; readonly ref?: string } }
@@ -124,0 +126,6 @@
+function paid(payment: PaymentV2, receipt: string): PayoutStateV2 {
+  return payment.ref === undefined
+    ? { tag: "Paid", value: receipt }
+    : { tag: "Paid", value: receipt, ref: payment.ref };
+}
+
@@ -392,0 +400,4 @@
+            const { ref } = ev.payload;
+            if ("ref" in ev.payload && (typeof ref !== "string" || ref.length === 0)) {
+              return stay(state, [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: "invalid_approval_ref" } }]);
+            }
@@ -400 +411 @@
-              { tag: "Paying", value: { token: v.value, key, attempts: 1, safeUntil } },
+              { tag: "Paying", value: { token: v.value, key, attempts: 1, safeUntil, ...(ref === undefined ? {} : { ref }) } },
@@ -443 +454 @@
-            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_paid", req } }]);
+            return enter(paid(p, ev.payload), [{ kind: "Host.log", payload: { event: "payout_paid", req } }]);
@@ -492 +503 @@
-            return enter({ tag: "Paid", value: receipt }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+            return enter(paid(p, receipt), [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
--- a/host.ts
+++ b/host.ts
@@ -21,2 +21,5 @@
-export function view(s: {tag:string,value?:unknown}): {status:string,receipt?:string,ref?:string} {
-  if(s.tag==="Paid") return { status:s.tag,receipt:String(s.value) }
+export function view(s: {tag:string,value?:unknown,ref?:string}): {status:string,receipt?:string,ref?:string} {
+  if (s.tag === "Paid") {
+    const receipt = String(s.value)
+    return s.ref === undefined ? { status: s.tag, receipt } : { status: s.tag, receipt, ref: s.ref }
+  }
```

</details>

<details>
<summary>t3r2</summary>

#### t3r2 daa36d71c678c9bcb8d1170b68b415153273cc41c59e51a8fdea5e0370de9df9

```diff
--- a/app.ts
+++ b/app.ts
@@ -33,0 +34,10 @@
+
+type RejectionTarget = Extract<DrainTarget, { tag: "ToRejected" }>;
+
+function remoteCheckFailure(reason: string): RejectionTarget {
+  return { tag: "ToRejected", value: reason };
+}
+
+function checkTimeoutOrCrash(): RejectionTarget {
+  return { tag: "ToRejected", value: "checks_timed_out" };
+}
@@ -223 +233,2 @@
-            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: ev.payload } }];
+            const target = remoteCheckFailure(ev.payload);
+            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: target.value } }];
@@ -226 +237 @@
-                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target: { tag: "ToRejected", value: ev.payload } } },
+                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target } },
@@ -231 +242 @@
-            return enter({ tag: "Rejected", value: ev.payload }, emits);
+            return enter({ tag: "Rejected", value: target.value }, emits);
@@ -236 +247,2 @@
-            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "compliance_failed", reason: ev.payload } }];
+            const target = remoteCheckFailure(ev.payload);
+            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "compliance_failed", reason: target.value } }];
@@ -239 +251 @@
-                { tag: "Draining", value: { budget: s.budget, compliance: NONE, target: { tag: "ToRejected", value: ev.payload } } },
+                { tag: "Draining", value: { budget: s.budget, compliance: NONE, target } },
@@ -244 +256 @@
-            return enter({ tag: "Rejected", value: ev.payload }, emits);
+            return enter({ tag: "Rejected", value: target.value }, emits);
@@ -259 +271,2 @@
-            if (cmds.length === 0) return enter({ tag: "Rejected", value: "checks_timed_out" });
+            const target = checkTimeoutOrCrash();
+            if (cmds.length === 0) return enter({ tag: "Rejected", value: target.value });
@@ -261 +274 @@
-              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target: { tag: "ToRejected", value: "checks_timed_out" } } },
+              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target } },
```

</details>

<details>
<summary>t3r3</summary>

#### t3r3 1d25808af561d37acf9fc5da26cb0baff750003270249954410c5b682ff15de3

```diff
--- a/app.ts
+++ b/app.ts
@@ -96 +96 @@
-  | { readonly kind: "ApprovalExpired" }
+  | { readonly kind: "ApprovalTimedOut"; readonly payload: { readonly deadlineMs: number } }
@@ -219 +219 @@
-            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
+            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalTimedOut", delayMs: 24 * 3_600_000 }]);
@@ -228 +228 @@
-            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
+            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalTimedOut", delayMs: 24 * 3_600_000 }]);
@@ -296 +296 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -365 +365 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -407 +407 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -458 +458 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -505 +505 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
@@ -547 +547 @@
-          case "ApprovalExpired":
+          case "ApprovalTimedOut":
--- a/host.ts
+++ b/host.ts
@@ -5,0 +6,12 @@
+    // Timers already in storage keep their original name and scheduled time.
+    if (event.kind === "ApprovalExpired" || event.kind === "ApprovalTimedOut") {
+      const payload = event.payload
+      if (typeof payload !== "object" || payload === null || !("at" in payload) || typeof payload.at !== "number") {
+        throw new Error("Missing approval timer deadline")
+      }
+      return base.step(state, {
+        ...event,
+        kind: "ApprovalTimedOut",
+        payload: { deadlineMs: payload.at },
+      }, alloc, now, ctx)
+    }
```

</details>

<details>
<summary>t3r4</summary>

#### t3r4 926628ebd1b4144d84ca31a33fdba732102cdd91a0464cfbc2c6a368d5f465aa

```diff
--- a/app.ts
+++ b/app.ts
@@ -117 +117 @@
-  | { readonly kind: "Bank.bank_lookup::Found"; readonly payload: string }
+  | { readonly kind: "Bank.bank_lookup::Found"; readonly payload: string | { readonly key: string; readonly receipt: string } }
@@ -486,2 +486,8 @@
-          case "Bank.bank_lookup::Found":
-            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+          case "Bank.bank_lookup::Found": {
+            const result = ev.payload;
+            if (typeof result !== "string" && result.key !== p.key) {
+              return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log", payload: { event: "payout_lookup_key_mismatch", req } }]);
+            }
+            const receipt = typeof result === "string" ? result : result.receipt;
+            return enter({ tag: "Paid", value: receipt }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+          }
```

</details>

<details>
<summary>t3r5</summary>

#### t3r5 8283e19bb9b59558b2d13d77e408385ab2f22d3082c27582e75dcd9d104eed7a

```diff
--- a/app.ts
+++ b/app.ts
@@ -51,0 +52 @@
+  readonly ref?: string;
@@ -77 +78 @@
-  | { readonly tag: "Paid"; readonly value: string }
+  | { readonly tag: "Paid"; readonly value: string; readonly ref?: string }
@@ -93 +94 @@
-  | { readonly kind: "Approve"; readonly payload: { readonly who: string; readonly sig: string; readonly epoch: number } }
+  | { readonly kind: "Approve"; readonly payload: { readonly who: string; readonly sig: string; readonly epoch: number; readonly ref?: string } }
@@ -157,0 +159,5 @@
+function paid(payment: PaymentV2, receipt: string): PayoutStateV2 {
+  const { ref } = payment;
+  return { tag: "Paid", value: receipt, ...(ref === undefined ? {} : { ref }) };
+}
+
@@ -392,0 +399,4 @@
+            const { ref } = ev.payload;
+            if (ref !== undefined && (typeof ref !== "string" || ref.length === 0)) {
+              return stay(state, [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: "invalid_approval_ref" } }]);
+            }
@@ -400 +410 @@
-              { tag: "Paying", value: { token: v.value, key, attempts: 1, safeUntil } },
+              { tag: "Paying", value: { token: v.value, key, attempts: 1, safeUntil, ...(ref === undefined ? {} : { ref }) } },
@@ -443 +453 @@
-            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_paid", req } }]);
+            return enter(paid(p, ev.payload), [{ kind: "Host.log", payload: { event: "payout_paid", req } }]);
@@ -492 +502 @@
-            return enter({ tag: "Paid", value: receipt }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
+            return enter(paid(p, receipt), [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
--- a/host.ts
+++ b/host.ts
@@ -21,2 +21,5 @@
-export function view(s: {tag:string,value?:unknown}): {status:string,receipt?:string,ref?:string} {
-  if(s.tag==="Paid") return { status:s.tag,receipt:String(s.value) }
+export function view(s: {tag:string,value?:unknown,ref?:string}): {status:string,receipt?:string,ref?:string} {
+  if (s.tag === "Paid") {
+    const { ref } = s
+    return { status: s.tag, receipt: String(s.value), ...(ref === undefined ? {} : { ref }) }
+  }
```

</details>
