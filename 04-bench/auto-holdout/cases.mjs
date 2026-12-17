// Retrospective checks on the frozen examples, separate from review.
// No compiler or reader receives these IDs, classes or expectations.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const between=process.argv.includes("--between");
const [, , root, extra] = process.argv.filter(a=>a!=="--between");
assert(root, "node cases.mjs HISTORY_DIR [CONTRASTS_LOG | --ids] [--between]");
const read = (...parts) => readFileSync(join(root,...parts));
const json = (...parts) => JSON.parse(read(...parts));
const hash = x => createHash("sha256").update(x).digest("hex");
const manifest = json("manifest.json"), score = json("score.json");
assert.equal(hash(JSON.stringify(manifest)), "332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
assert.equal(score.fingerprint, hash(JSON.stringify(manifest)));
assert(score.complete === true && score.rows.length === manifest.length);
const modes = ["single","pair","recover"];
// Pin every verdict at 2fd36b2, including the controls and unrun modes.
assert.equal(hash(JSON.stringify(score.rows.map(r => modes.map(k => r[k])))),
  "4ba0db25c409a6dac376b04aec7ed10d65d1274e70de5e6904ff84fd69160352",
  "A verdict or the cohort changed. Reassess the historical counts first.");

const key = r => r.app + "/" + r.id;
const expected = [], evidence = new Map();
for (const [i,row] of manifest.entries()) {
  const s = score.rows[i];
  for (const k of Object.keys(row)) assert.deepEqual(s[k],row[k],key(row));
  for (const m of modes) {
    if (!row.old[m]) continue;
    const dir = join(m,row.app,row.id);
    const run = json(dir,"run.json"), name = run.args.at(-1);
    assert(["proof","audit"].includes(name));
    const bytes = read(dir,name,"report.json");
    assert.equal(hash(bytes),run.sha256,dir);
    const {status,files,evidence:e} = JSON.parse(bytes);
    assert.equal(status,s[m],dir);
    assert.equal(files.length,m === "pair" ? 2 : 1);
    assert(files.every(f => /^[a-z]+\.gamma$/.test(f)));
    assert.equal(hash(read(dir,files.at(-1))),row.sourceSHA256,dir);
    if (m === "pair") assert.equal(hash(read(dir,files[0])),row.previousSHA256,dir);
    if (m === "single" && status === "analyzed" && row.group === "fault") {
      expected.push(i+1);
      if ([26,28,47,58,65,83,91,97,160,167,170].includes(i+1)) {
        assert.equal(e.currentInduction.digest,e.currentExecutions.program.digest);
        evidence.set(i+1,e);
      }
    }
  }
}

const text = readFileSync(join(import.meta.dirname,"cases.md"),"utf8");
const cases = new Map();
for (const line of text.split("\n").filter(s => /^\| \d+ \|/.test(s))) {
  const [,num,cls,version,check,observation,reason,end] = line.split("|").map(s => s.trim());
  const n = Number(num), r = manifest[n-1];
  assert(!cases.has(n) && /^[ABCD]$/.test(cls) && observation && reason && end === "",line);
  assert.equal(manifest.filter(x=>key(x).startsWith(r.app+"/"+r.id.slice(0,12))).length,1);
  assert.equal(version,"`"+r.app+"/"+r.id.slice(0,12)+"` <!-- "+r.sourceSHA256+" -->");
  cases.set(n,{n,cls,check,r});
}
const sorted = xs => [...xs].sort((a,b)=>a-b);
assert.deepEqual(sorted(cases.keys()),expected);
const entries = [...cases.values()];
for (const [cls,size,roots] of [["A",45,11],["B",31,12],["C",12,6],["D",8,6]]) {
  const part = entries.filter(x => x.cls === cls);
  assert.equal(part.length,size);
  assert.equal(new Set(part.map(x => x.r.previousSHA256)).size,roots);
}
if (extra === "--ids") {
  console.log("row\tclass\tversion\tSHA256\tpreviousSHA256");
  for (const n of expected) {
    const {cls,r} = cases.get(n);
    console.log([n,cls,key(r),r.sourceSHA256,r.previousSHA256].join("\t"));
  }
  process.exit(0);
}
console.log("Checked 191 versions, 460 run records and the source hashes for all 96 classified edits.");

// The seven A rows with earlier evidence. Name the actual fields checked.
// These assertions inspect reports. They neither rerun the solver nor
// demonstrate that a remote service really committed a command.
const eq = assert.deepEqual;
const sample = (n,type) => evidence.get(n).currentExecutions.matchingExamples.questions.find(x=>x.type===type).samples;
const events = trace => trace.map(x=>x.event);
{
  const {ownership,writeBatches:b} = evidence.get(26), d = ownership.fieldSource.dispatch;
  assert(b.status==="explored" && d.status==="replayed" && d.checkedInitialPair);
  const [first,second] = b.bodies, [a,z] = b.pair;
  assert.notEqual(first.code,second.code);
  eq(b.init,d.trace[0].init);
  eq(d.calls.map(c=>[c.attemptId,c.payload]),[[1,first],[2,second],[3,second]]);
  eq(events(d.trace.slice(1)),events(z.answers));
  for (const [i,x] of b.pair.entries()) {
    eq(x.answers.map(y=>[y.event.attemptId,y.body,y.cancelled,y.closes[0].handle]),
      [[1+i,b.bodies[i],[2-i],first],[3,second,[],second]]);
    assert(x.answers.every(y=>y.event.kind==="Desk.return_item::Filed" && y.closes.length===1));
  }
  eq([a.unanswered,z.unanswered],[[],[first]]);
  eq([a.terminal,a.views],[z.terminal,z.views]);
  assert.equal(z.terminal.tag,"Clear");
}
{
  const [x] = sample(83,"lanes"), {cut,english,french} = x.inputs[0].init;
  assert.notEqual(english,french);
  eq(x.claims.map(c=>c.kind),["Catalog.locate.english","Catalog.locate.french"]);
  for (const [i,c] of x.claims.entries()) {
    eq(c.payload,{cut,file:english});
    const reply = x.inputs[i+1].event;
    eq([reply.kind,reply.attemptId,reply.payload.file],[c.kind+"::Found",c.attemptId,english]);
    eq(reply,x.trace[i+1].input.event);
  }
  eq(x.trace.map(t=>t.state),["Checking","Checking","Held"]);
}
{
  const {orders} = evidence.get(91);
  const x = orders.differences.find(d=>d.replayed && d.kind==="reply-reply");
  eq(events(x.before),events(x.after).toReversed());
  const {example:y} = orders.orderCheck.requests.checks.find(c=>c.status==="different");
  eq([y.path,y.calls,events(y.pair)],[x.path,x.calls,events(x.before)]);
  eq(y.orders.map(o=>o.attempts.map(a=>[a.attemptId,a.status])),
    [[[1,"handled"],[2,"handled"]],[[2,"handled"],[1,"handled"]]]);
  eq(y.orders.map(o=>o.requests),x.outcomes.map(o=>o.requests));
  const [a,b] = y.orders.map(o=>o.issued[0]);
  eq([a.kind,a.status,a.payload.shift,b.payload.shift],["Feed.attach","Pending",-1,1]);
  eq({...a,payload:{...a.payload,shift:1}},b);
}
{
  const {requestRecords,remoteRules} = evidence.get(97);
  const read = requestRecords.rows.find(r=>r.event==="Locker.release::TimedOut");
  assert(read.name==="Slot" && read.fields.some(f=>f.path==="lease" && f.different));
  const rule = name => remoteRules.rows.find(r=>r.event===name && r.status==="proved");
  const [a] = rule(read.event).examples;
  const b = rule("Locker.history::Found").examples.find(x=>x.state.tag==="Opened");
  const original = a.source.payload.slot, lookup = a.request.payload.slot;
  assert.notEqual(lookup.lease,original.lease);
  eq(lookup,{...original,lease:original.parcel});
  eq(a.inputs,b.inputs.slice(0,-1));
  eq(a.state,b.prior);
  eq([a.request.attemptId,a.request.payload],[b.source.attemptId,b.source.payload]);
  eq([a.state.value,b.inputs.at(-1).event.payload.slot],[original,original]);
}
{
  const {currentInduction:i,emptySlots,replyWindows,choices} = evidence.get(160);
  const [slot] = emptySlots.rows;
  assert(i.status==="proved" && i.proof.digest===emptySlots.induction);
  eq(i.states.find(s=>s.tag==="Collecting").facts[slot.fact],{a:"saved.hill.#isSome",op:"==",b:false});
  eq(choices.rows.find(c=>c.event==="Select").slots,["pier","hill"]);
  eq(slot.fills.map(f=>f.event).sort(),["Press.quote.hill::Offered","Press.quote.pier::Offered"]);
  for (const f of slot.fills) {
    const window = replyWindows.rows[f.window];
    eq([window.event,window.field,window.sample.points[f.point].outcome],[f.event,"saved.pier","filled"]);
  }
}
{
  const row = evidence.get(167).requestDates.rows.find(r=>r.operation==="Press.book");
  assert.equal(row.status,"proved");
  eq(row.proved,["sent.quote.expires"]);
  const x = row.samples.find(r=>r.first==="sent.quote.ready");
  const {ready,expires} = x.command.payload.quote;
  if (between) {
    eq([x.queued,ready,expires,x.command.safeUntilMs],[10000,10001,10003,10003]);
    eq(x.points.map(p=>[p.atMs,p.status]),[[10000,"adapter"],[10001,"adapter"],[10002,"adapter"],
      [10003,"expired"],[10004,"expired"]]);
  } else {
    eq([x.queued,ready,expires,x.command.safeUntilMs],[10000,10001,10002,10002]);
  }
  eq([ready,expires].map(t=>x.points.find(p=>p.atMs===t).status),["adapter","expired"]);
}
{
  const r = evidence.get(170).eventMultiple.rows.find(r=>r.event==="Revise" && r.status==="proved");
  const [x] = r.examples, [pier,hill] = x.requests;
  const next = x.inputs.at(-1).event.payload.run, prior = x.prior.value.run;
  assert.notDeepEqual(prior,next);
  eq([pier.kind,hill.kind],["Press.quote.pier","Press.quote.hill"]);
  eq([pier.payload.run,hill.payload.run,x.state.value.run],[next,prior,next]);
  eq(x.batch.order.at(-1).queued,[pier.attemptId,hill.attemptId]);
  eq([pier.status,hill.status],["Pending","Pending"]);
}
console.log("Earlier one-file evidence checked for rows 26, 83, 91, 97, 160, 167 and 170.");

// Four counterexamples to reading class B as "no useful evidence".
{
  const x = evidence.get(28).orders.differences.find(d=>d.kind==="reply-reply" && d.replayed);
  eq(events(x.before),events(x.after).toReversed());
  for (const steps of [x.before,x.after]) eq(steps.map(t=>t.status),["handled","retired"]);
  eq(x.outcomes.map(y=>y.views.v1),["Ready","Blocked"]);
  for (const n of [47,58]) {
    const rows = evidence.get(n).repeatedCallers.witnesses;
    eq(rows.map(r=>r.name).sort(),n===47 ? ["Inventory.post"] : ["Declined","Oral","Poster"]);
    for (const r of rows) {
      const [a,dup,b] = r.trace.slice(1);
      eq([a.status,dup.status,b.status],["handled","duplicate","handled"]);
      eq(a.event,dup.event);
      assert.notEqual(a.event.eventId,b.event.eventId);
      eq({...a.event,eventId:b.event.eventId},b.event);
      assert(n===47 ? r.requests[0].kind===r.name : b.state===r.name);
    }
  }
  eq(sample(65,"views").map(s=>[s.state.tag,s.views.v1]),
    [["Oral","Oral"],["Poster","Oral"],["Declined","Declined"]]);
}
console.log("Also checked reply order, repeated callers and the shared screen in B rows 28, 47, 58 and 65.");

if (extra) {
  // Join by full app/id only after the independent run. The log supplies
  // membership. Its text does not prove the interpretation of an example.
  const ids = new Map(manifest.map((r,i)=>[key(r),i+1]));
  const keys = ["clock","stop","ordering","retry","receipt","stage","handle","interval","sibling","endpoint"];
  const observed = new Map(keys.map(k=>[k,[]]));
  for (const line of readFileSync(extra,"utf8").trim().split("\n")) {
    const [app,id,k] = line.split(" ");
    if (!observed.has(k)) continue;
    const n = ids.get(app+"/"+id);
    assert(n,line);
    observed.get(k).push(n);
  }
  for (const [k,ns] of observed) {
    const wanted = entries.filter(c=>c.check.split(" + ").includes(k)).map(c=>c.n);
    if (k==="clock") wanted.push(105); // both language lanes
    eq(sorted(ns),sorted(wanted),k);
  }
  const hits = new Set([...observed.values()].flat());
  assert.equal(hits.size,42);
  eq(sorted(entries.filter(c=>c.cls==="A" && !hits.has(c.n)).map(c=>c.n)),[26,83,91,97,160,167,170]);
  console.log("Ten comparisons, 45 examples on 42 programs. Rows 23 and 46 each have two checks. Row 105 has two lanes.");
}

// Count each newer comparison separately. An unchanged example on
// an edited program cannot explain that edit on its own.
if (extra) for (const [mode,title] of [["match","Caller matches"],["claim","Dispatch dates"]]) {
  const lines=new Map();
  for (const line of readFileSync(extra,"utf8").trim().split("\n")) {
    const [app,id,k,...rest]=line.split(" ");
    if (k!==mode) continue;
    const name=app+"/"+id;
    if (!lines.has(name)) lines.set(name,[]);
    lines.get(name).push(rest.join(" "));
  }
  if (lines.size) {
    const byHash=new Map(manifest.map(r=>[r.sourceSHA256,r]));
    const names=manifest.filter(r=>lines.has(key(r)));
    assert.equal(names.length,lines.size);
    const counts=Object.fromEntries(Object.entries(Object.groupBy(names,r=>r.group)).map(([k,rs])=>[k,rs.length]));
    const text=r=>JSON.stringify(lines.get(key(r))??[]);
    const changed=manifest.flatMap((r,i)=>text(r)!==text(byHash.get(r.previousSHA256))?[i+1]:[]);
    const both=changed.filter(i=>lines.has(key(manifest[i-1])) &&
      lines.has(key(byHash.get(manifest[i-1].previousSHA256))));
    console.log(title,names.length,"programs,",[...lines.values()].flat().length,"examples.",counts);
    for (const [label,ns] of [["Different lines",changed],["With examples on both sides",both]]) {
      console.log(label,"on faults",ns.filter(i=>manifest[i-1].group==="fault").join(", "),
        "and other edits",ns.filter(i=>manifest[i-1].group!=="fault").join(", "));
    }
  }
}
