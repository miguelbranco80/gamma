// Every successful fresh launch in the checked batch fragment. Follow
// positions through successful replies, including ignored unit replies.
// No claim about successful delivery or a particular command body.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runTlc, tlcSummary } from "../../tlc.mjs";
import { auditAttempts, idleTrace } from "./batch-attempts-graph.mjs";
import { hash, read, requireThat, same } from "./load.mjs";

const config = "SPECIFICATION Spec\nINVARIANT Bound\nPROPERTY EveryAttempt\n";

// A stay preserves the tag and can only shrink the queue or replace one
// attempt. A younger replacement is a repeatable self-loop in this model.
// Without one, replies avoiding the head and entry strictly shrink the
// queue. Any continuing service then suffices. Paths use zero-based slots.
function inspect({initial,nodes,tags,edges,idle,maxPending}) {
  requireThat(initial.entered && initial.to===nodes[0].tag && initial.sends===nodes[0].pending &&
    initial.sends>=2 && maxPending===Math.max(...nodes.map(n=>n.pending)) && maxPending<=4 &&
    tags.length && new Set(tags).size===tags.length,"Incomplete batch start or replies");
  const budget = n=>n.done ? 1 : n.steps.reduce((s,e)=>s+n.pending+nodes[e.to].pending+1,0);
  const paths = new Map([[0,[]]]), empty = [];
  let starvation, choices=0, transitions=budget(nodes[0]);
  for (const [id,path] of paths) {
    const n = nodes[id], seen = new Set();
    requireThat(Number.isInteger(n.pending) && n.pending>=0 && typeof n.done==="boolean" &&
      (!n.done || !n.pending),"Invalid queue or terminal");
    if (!n.done && !n.pending) empty.push(id);
    for (const {slot,reply,entered,keep,sends,to} of n.steps) {
      const action = {slot,reply}, code=slot*tags.length+tags.indexOf(reply);
      requireThat(Number.isInteger(slot) && slot>=0 && slot<n.pending && tags.includes(reply) &&
        !seen.has(code) && Number.isInteger(to) && typeof entered==="boolean" &&
        keep.length===(entered?0:n.pending-1) && Number.isInteger(sends) && sends>=0 &&
        keep.length+sends===nodes[to].pending,"Missing or invalid batch choice");
      seen.add(code);
      if (!paths.has(to)) paths.set(to,[...path,action]);
      if (!starvation && slot>0 && !entered && to===id && keep[0]===0)
        starvation={node:id,tag:n.tag,prefix:path,repeat:action};
      // At most one successor marking per answer when watching a slot,
      // or every next marking when unmarked. Account for both turn bits.
      transitions+=2*budget(nodes[to]);
      choices++;
    }
    requireThat(seen.size===tags.length*n.pending,"Missing slot or reply");
  }
  requireThat(paths.size===nodes.length && choices===edges && same(empty,idle),
    "Inconsistent reachable or idle nodes");
  return {starvation,transitions};
}

// Numeric constants only. The model gets one source rule per state and
// reply. Never derive its transition relation from the edges under test.
function render({nodes,handlers,initial,tags,maxPending},any) {
  const names = [...new Set(nodes.map(n=>n.tag))], id = tag=>names.indexOf(tag)+1;
  const done = new Set(nodes.filter(n=>n.done).map(n=>id(n.tag)));
  const active = new Set(nodes.filter(n=>n.pending).map(n=>n.tag));
  const seen = new Set();
  const rules = handlers.filter(h=>active.has(h.from)).map(h=>{
    const src=id(h.from), dest=id(h.to), answer=tags.indexOf(h.reply)+1;
    const key=src+"/"+answer;
    requireThat(src && dest && answer && !done.has(src) && !seen.has(key) &&
      typeof h.entered==="boolean" && Number.isInteger(h.sends) && h.sends>=0 &&
      (h.entered ? h.sends<=4 : dest===src && h.sends<=1),"Invalid batch rule");
    seen.add(key);
    return "[src |-> "+src+", answer |-> "+answer+", dest |-> "+dest+
      ", enter |-> "+Number(h.entered)+", sends |-> "+h.sends+"]";
  });
  requireThat(rules.length===active.size*tags.length,"Missing batch rule");
  const table = ["AnyReply == "+(any?"TRUE":"FALSE"),"Start == "+id(initial.to),"Launch == "+initial.sends,
    "Done == {"+[...done].join(",")+"}","MaxPending == "+maxPending,
    "Rules == {\n    "+rules.join(",\n    ")+"\n}"].join("\n");
  const source = read(new URL("./BatchAttempts.tla.in",import.meta.url))
    .replace("@TABLE@",table);
  return {source,names:{states:names,replies:tags}};
}

export function batchAttempts(batch,out) {
  const c = batch?.control;
  if (c?.status!=="proved") return {status:"unsupported",reason:c?.reason ?? "Missing batch proof"};
  let status="disagreement", temporary;
  try {
    requireThat(batch.status==="explored" && /^[a-f0-9]{64}$/.test(c.digest) && c.digest===batch.digest &&
      c.operation===batch.operation && same(c.tags,batch.tags),"Different batch build or replies");
    const {starvation,transitions} = inspect(c);
    const {source,names} = render(c,!starvation);
    status="open";
    requireThat(transitions<=200000,"Marked transition budget exceeded");
    const dir = out ? join(out,"batch-attempts") : (temporary=mkdtempSync(join(tmpdir(),"gamma-attempts-")));
    if (out) mkdirSync(dir);
    const write = (name,data)=>writeFileSync(join(dir,name),data);
    write("BatchAttempts.tla",source);
    write("BatchAttempts.cfg",config);
    const labels=JSON.stringify({digest:c.digest,operation:c.operation,...names},null,2)+"\n";
    write("names.json",labels);
    const jar=resolve(process.env.TLC_JAR ?? fileURLToPath(new URL("../../../tools/tla2tools.jar",import.meta.url)));
    requireThat(existsSync(jar),"TLC unavailable. Set TLC_JAR to a local tla2tools.jar");
    const run=runTlc(["-XX:+UseParallelGC","-Xmx512m","-cp",jar,"tlc2.TLC","-workers","1",
      "-fp","0","-seed","1","-cleanup","-dump","dot,actionlabels","Control.dot","BatchAttempts.tla"],
      {cwd:dir,encoding:"utf8",timeout:60000,maxBuffer:16*1024*1024});
    const log=(run.stdout??"")+(run.stderr??"");
    write("tlc.log",log);
    if (run.error) throw run.error;
    const {success,states}=tlcSummary(log,run.status);
    const inputs={digest:c.digest,model:hash(source),config:hash(config),labels:hash(labels)};
    if (!success && run.status>0 && states>0 && /Error: Deadlock reached/.test(log)) {
      status="disagreement";
      const idle = idleTrace(c,log);
      return {status:"idle",...inputs,idle,reason:"The graph can stop without a live request in "+idle.tag};
    }
    if (!success && /Error: (Temporal propert|Invariant Bound is violated)/.test(log))
      return {status:"disagreement",reason:"TLC found a violation in the attempt monitor"};
    requireThat(success && /^Finished checking temporal properties/m.test(log),
      "TLC did not complete the attempt check. "+log.slice(-120));
    status="disagreement";
    requireThat(!c.idle.length,"Missing expected batch deadlock");
    const summary=log.split(/\r?\n/).findLast(l=>l.includes(" distinct states found"));
    const generated=Number(summary.split(" ")[0].replaceAll(",",""));
    const graph=auditAttempts(c,read(join(dir,"Control.dot")),states,generated);
    return {status:"checked",...inputs,graph,fairness:starvation?"oldest-or-entry":"any-reply",starvation,
      assumption:starvation ?
        "When requests are pending, eventually a reply commits for the oldest or a state entry cancels it." :
        "When requests are pending, eventually some reply commits.",
      scope:"Under this assumption, each attempt after a successful fresh start eventually settles or is cancelled. "+
        "Timeouts count as replies.",
      limits:"Logical choices use zero-based slots. No claim of feasible schedules, machine completion, "+
        "delivery, timing or recipient effects."};
  } catch (e) {
    return {status,reason:e.message.slice(0,200)};
  } finally {
    if (temporary) rmSync(temporary,{recursive:true,force:true});
  }
}
