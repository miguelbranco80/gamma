// Conditional results about a finite model. Keep them separate from the
// induction, actual starts and executable failure inventory.
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runTlc,tlcSummary } from "../../tlc.mjs";
import { hash,requireThat } from "../model/load.mjs";
import { finite } from "./finite.mjs";
import { commandBounds } from "./counts.mjs";
import { measure } from "./evidence.mjs";
import { response } from "./fair.mjs";
import { transactions } from "./groups.mjs";
import { races } from "./races.mjs";
import { cycles } from "./cycles.mjs";
import { propose,refinement,replayScope } from "./separate.mjs";
import { matchHistory } from "./history.mjs";
import { schedule } from "./schedule.mjs";
import { config,properties,render } from "./tla.mjs";
import { compareGraph,counterexample } from "./tlc-graph.mjs";

export function interpret(g,property,log,status,dot) {
  const result = tlcSummary(log,status);
  const count = log.match(/Checking (?:(\d+) branches of )?temporal properties for the complete state space with ([\d,]+) total distinct states/);
  const complete = log.includes("Finished checking temporal properties") &&
    log.includes("0 states left on queue.") && Number(count?.[1] ?? 1) === (g.branches ?? 1) &&
    Number(count?.[2].replaceAll(",","")) === result.states*(g.branches ?? 1);
  const violation = status === 13 && log.includes("Error: Temporal property "+property.name+" was violated.") &&
    log.includes("Error: The following behavior constitutes a counter-example:") &&
    (log.match(/^Error:/gm) ?? []).length === 2;
  requireThat(complete && (result.success || violation),
    "Incomplete temporal run for "+property.key+"\n"+log.slice(-420));
  const graph = compareGraph(g,dot);
  requireThat(graph.nodes === result.states,"Different TLC state count");
  const r = response(g,property);
  requireThat(r.counterexample === violation,"Temporal verdict disagreement for "+property.key);
  const cycle = violation ? counterexample(g,property,log) : {};
  return {...property,graph,active:r.triggerStates,pending:r.pendingStates,extendible:r.fairStates,
    status:violation ? "counterexample" : !r.triggerStates ? "vacuous" : "holds",...cycle};
}

export function checkModel(g,source,out) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-core-tlc-"));
  const archive = (file,content)=>{
    if (out) writeFileSync(join(out,file),content,{flag:"wx"});
    return {file,digest:hash(content)};
  };
  try {
    const jar = resolve(process.env.TLC_JAR ?? fileURLToPath(new URL("../../../tools/tla2tools.jar",import.meta.url)));
    requireThat(existsSync(jar),"Missing TLC. Set TLC_JAR to a local tla2tools.jar");
    const toolDigest = hash(readFileSync(jar));
    const module = archive("Core.tla",source);
    writeFileSync(join(dir,module.file),source);
    let version,graph;
    const results = [], tasks = g.claims ?? properties(g.table,g.fifo);
    requireThat(tasks.length <= 24,"Too many temporal claims");
    for (const property of tasks) {
      const conditional = property.assumeAnswer || property.assumeReplies;
      const label = (property.service ? "Service_" : conditional ? "Fair_" : "")+property.name;
      const cfg = config(property.name,conditional,property.service);
      const input = archive(label+".cfg",cfg);
      writeFileSync(join(dir,input.file),cfg);
      const args = ["-XX:+UseParallelGC","-Xmx512m","-cp",jar,"tlc2.TLC","-workers","1",
        "-seed","1","-fp","0","-cleanup","-noGenerateSpecTE","-lncheck","final",
        "-dump","dot,actionlabels","Graph.dot","-config",input.file,module.file];
      const run = runTlc(args,{cwd:dir,encoding:"utf8",timeout:60000,maxBuffer:16<<20});
      const log = (run.stdout ?? "")+(run.stderr ?? "");
      const output = archive(label+".log",log);
      if (run.error) throw run.error;
      const banner = log.match(/^TLC2 Version .+$/m)?.[0];
      version ??= banner;
      requireThat(version && version === banner && existsSync(join(dir,"Graph.dot")),
        "Missing TLC graph or tool change. "+log.slice(-360));
      const dot = readFileSync(join(dir,"Graph.dot"),"utf8");
      // Retain one labelled graph. Compare every run as multisets, independent
      // of the traversal order and the fingerprint printed by TLC.
      graph ??= archive("Graph.dot",dot);
      results.push({...interpret(g,property,log,run.status,dot),input,output});
      rmSync(join(dir,"Graph.dot"));
    }
    requireThat(hash(readFileSync(jar)) === toolDigest,"TLC changed during model checking");
    return {version,toolDigest,module,graph,results};
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

async function checkRound(unit,options,root,directory,prior,separator) {
  const out = root && join(root,directory);
  if (out) mkdirSync(out,{mode:0o700});
  const {table,proof,digest} = await finite(unit,out,{splits:separator?.splits});
  if (out) writeFileSync(join(out,"table.json"),JSON.stringify(table),{flag:"wx"});
  const replay = options.fifo && table.shape.deferred.length ? replayScope(unit,table,out) : undefined;
  const scoped = {...options,freshOnly:replay?.excluded};
  const comparison = prior && refinement(prior.table,table,separator.rows,separator.replays,scoped.freshOnly);
  const graph = schedule(table,scoped);
  const tlc = checkModel(graph,render(table,scoped),out);
  const projection = {digest,proof,states:table.states.length,rows:table.moves.length,
    overflowAfter:table.shape.counts,unsupported:table.shape.gaps};
  return {graph,out,report:{directory,projection,comparison,replay,bounds:commandBounds(table),...tlc}};
}

export async function temporal(unit,parent,{ordered=false,peer,fifo=0,goals}={}) {
  const root = parent && join(parent,"temporal");
  const prior = [];
  const options = {ordered,fifo};
  let round = await checkRound(unit,options,root,".");
  for (let i=1;i<=3;i++) {
    const {graph,out,report} = round;
    if (fifo) {
      const rows = report.transactions = await transactions(unit,graph,out,{directory:report.directory});
      // A different proof target must never hide a disagreement with
      // the runner by refining this table before preserving the evidence.
      if (rows.some(r=>r.status === "mismatch" || r.correspondence && r.correspondence.status !== "matched")) break;
    }
    report.separation = propose(unit,graph,report,out,prior);
    const separator = report.separation.find(a=>a.splits);
    if (!separator) break;
    prior.push(report);
    round = await checkRound(unit,options,root,"pass-"+i,graph,separator);
  }
  const {graph,out,report} = round;
  unit.countTable = graph.table;
  if (unit.histories) await measure(unit,graph.table,report.bounds,goals);
  return {
    scope:"Finite model only. Stable host and weak fairness for clock advance, recovery, alarms, claims, handoffs and settlements.",
    local:graph.table.shape.local,fairReplies:graph.table.shape.fairReplies,fifo,
    time:ordered ? "monotone samples" : "clock may regress",operations:graph.labels,capacities:graph.table.shape.capacities,
    limits:["Certified slots for live requests. Payload correlation among siblings can be abstracted.",
      fifo ? "Up to "+fifo+" queued caller inputs. Keep replay order and multiplicity. Payloads are abstracted until replay." :
        "Caller inputs can arrive between decisions. Deferred replay order and payloads are abstracted.",
      "Clock bands model timer eligibility. Data and dispatch cutoffs may lose correlation with time.",
      "Successful publications, implicit stuttering and a single recovering owner. A reply choice can repeat forever.",
      "A local assignment has one or two tickets. No guarantee of external effects or actual receipt truth."],
    ...report,prior,histories:(unit.histories ?? []).map(({trace,run})=>({trace,...matchHistory(unit,graph,run)})),
    transactions:report.transactions ?? await transactions(unit,graph,out),
    races:await races(unit,graph,out),cycles:await cycles(unit,peer,graph,report.results,out)
  };
}
