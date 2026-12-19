// Kernel input consists of a fixed protocol and closed, data-only instances.
// Audit the actual axiom dependencies of every required theorem.
import { spawnSync } from "node:child_process";
import { existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hash,requireThat } from "../model/load.mjs";
import { queueInstance } from "./queue.mjs";
import { checkBounds,countInstance } from "./counts.mjs";

export const protocol = readFileSync(new URL("./Protocol.lean",import.meta.url),"utf8");
const lemmas = ["Gamma.flatten","Gamma.invariant","Gamma.Queue.history","Gamma.Queue.once",
  "Gamma.Queue.stable","Gamma.Count.bound"];
const local = fileURLToPath(new URL("../../../tools/lean-4.22.0/bin/lean",import.meta.url));

export function audited(log,names) {
  const lines = log.trim().split(/\r?\n/);
  requireThat(names.length === lines.length && new Set(names).size === names.length,"Incomplete Lean audit");
  return names.map((name,i)=>{
    const line = lines[i];
    if (line === "'"+name+"' does not depend on any axioms") return {name,axioms:[]};
    const m = /^'([\w.]+)' depends on axioms: \[([\w., ]+)\]$/.exec(line);
    requireThat(m?.[1] === name,"Expected Lean audit for "+name);
    const axioms = m[2].split(", ");
    requireThat(axioms.every(a=>["propext","Quot.sound"].includes(a)),"Unexpected dependencies for "+name);
    return {name,axioms};
  });
}

export function checkKernel(instances=[],out) {
  const source = [protocol,...instances.map(i=>i.source)].join("\n");
  requireThat(!/\b(?:unsafe|sorry|admit|axiom|assume|native_decide)\b/.test(source),"Unapproved Lean input");
  const names = [...lemmas,...instances.flatMap(i=>i.names)];
  const configured = process.env.LEAN ?? (existsSync(local) ? local : "lean");
  const binary = configured.includes("/") ? resolve(configured) : configured;
  const dir = mkdtempSync(join(tmpdir(),"gamma-check-lean-"));
  const file = "Review.lean", output = "Review.log";
  function run(...args) {
    const r = spawnSync(binary,args,{cwd:dir,env:{...process.env,LEAN_PATH:dir},
      encoding:"utf8",timeout:60000,maxBuffer:8<<20});
    if (r.error) throw r.error;
    return {status:r.status,text:r.stdout+r.stderr};
  }
  try {
    const v = run("--version");
    requireThat(v.status === 0 && /^Lean \(version 4\.22\.0[ ,]/.test(v.text),"Expected Lean 4.22.0");
    writeFileSync(join(dir,file),source);
    if (out) writeFileSync(join(out,file),source,{flag:"wx"});
    const {status,text} = run("-DwarningAsError=true",file);
    if (out) writeFileSync(join(out,output),text,{flag:"wx"});
    const at = Math.max(0,text.indexOf("error:"));
    requireThat(status === 0,"Lean rejected the evidence. "+text.slice(at,at+260));
    return {tool:v.text.trim(),protocol:hash(protocol),file,digest:hash(source),
      output:{file:output,digest:hash(text)},theorems:audited(text,names)};
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

// Only instantiate with fresh evidence. A transaction law by itself
// cannot count as a successful check of a particular application.
export function checkProtocol(units,out,joint) {
  const instances = [],queues = [],bounds = [];
  for (const [subject,u] of units.entries()) if (u.queueRuns) {
    const samples = u.report.traces.filter(t=>t.kind === "pair" && t.reopened);
    const cycles = (source,label)=>(source?.cycles ?? []).filter(c=>c.correspondence)
      .map(c=>({index:label+"/cycle-"+c.index,published:c.published}));
    const traces = [...samples,...cycles(u.report.temporal,"model"),...cycles(joint,"joint")];
    requireThat(traces.length === u.queueRuns.length,"Missing local observations");
    for (const [i,{trace,queue}] of u.queueRuns.entries()) {
      const instance = queueInstance(queues.length,queue);
      const count = phase=>queue.filter(c=>c.phase === phase).length;
      const published = count("publish");
      requireThat(traces[i].index === trace && published === traces[i].published,"Different local publication history");
      queues.push({subject,trace,cuts:queue.length,published,rollbacks:count("rollback"),theorems:instance.names});
      instances.push(instance);
    }
    requireThat(samples.some(q=>q.published),"No reopened queue with an observed publication");
  }
  for (const [subject,u] of units.entries()) if (u.report.temporal) {
    const {projection,bounds:rows} = u.report.temporal;
    requireThat(hash(JSON.stringify(u.countTable)) === projection.digest,"Changed table before Lean check");
    checkBounds(u.countTable,rows);
    for (const r of rows) if (r.status === "bounded") {
      const instance = countInstance(bounds.length,u.countTable,r);
      instances.push(instance);
      bounds.push({subject,table:projection.digest,operation:r.operation,limit:r.limit,theorem:instance.names[0]});
    }
  }
  requireThat(instances.length,"No application evidence to check in Lean");
  return {...checkKernel(instances,out),queues,bounds};
}
