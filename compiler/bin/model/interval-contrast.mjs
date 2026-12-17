// A start that commits can still leave a later state out of reach.
// Keep the inductive exclusion distinct from two concrete histories.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {bounds,intervals,proveInterval} from "./interval-contrast-proof.mjs";
import {auditInterval,replayInterval,trial} from "./interval-contrast-run.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));

function inventory(plan,machine) {
  const {init,states}=machine.source;
  const dispatch=Object.entries(states).flatMap(([tag,s])=>Object.entries(s.on).map(([event,line])=>[tag,event,line]));
  const ordered=xs=>xs.map(x=>JSON.stringify(x)).sort();
  check(same(ordered([[null,null,init],...dispatch]),ordered(plan.handlers.map(h=>[h.from,h.event,h.line]))) &&
    same(new Set(plan.states.filter(s=>s.terminal).map(s=>s.tag)),machine.terminalTags) &&
    same(new Set(plan.states.map(x=>x.tag)),new Set([...Object.keys(states),...machine.terminalTags])),
    "Changed interval handler inventory");
}

export async function intervalContrast(compiler,file,digest,e,out) {
  const facts=e?.currentInduction;
  if (!digest || facts?.digest!==digest || facts.status!=="proved" || !facts.proof?.digest) return;
  const rows=[],aligned=[],gaps=new Set(),explored={pairs:0,examples:0,decisions:0,stores:0};
  const report={digest,bounds,explored,rows,aligned,
    scope:"For successful decisions from fresh starts, the listed states require a saved integer between two launch fields. For aligned intervals, every nonterminal start leaves at least one integer between the endpoints under the listed comparisons alone. Each contrast changes one launch value in two SQLite examples.",
    limits:"Trust the checked projection, Z3 and runtime. No import, migration or earlier versions. Bounded examples with simulated replies, no writes or replay. No claim of progress, sufficient conditions or business intent."};
  try {
    const pairs=intervals(facts);
    if (!pairs.length) return;
    const plan=inductionPlan(compiler,file,digest);
    requireThat(!plan.gaps.length,"Incomplete interval projection");
    const p=await enforcedProgram(compiler,file);
    requireThat(!p.machine.local && p.info.digest===digest,"Need the same standalone machine");
    inventory(plan,p.machine);
    const rules=[...checkedRules(e.eventRules,digest,{direct:true}),...checkedRemoteRules(e.remoteRules,digest)];
    let fresh;
    for (const pair of pairs) {
      if (explored.pairs===bounds.pairs) {gaps.add("Pair budget");break;}
      explored.pairs++;
      const tags=new Set(pair.states.map(x=>x.tag));
      const seeds=rules.filter(r=>!tags.has(r.state)).flatMap(r=>r.examples)
        .filter(x=>!x.batch && tags.has(x.state?.tag));
      if (!seeds.length) {gaps.add("No direct entry example");continue;}
      const {script,proof,aligned:ordered}=proveInterval(plan,pair);
      for (const example of seeds) {
        if (explored.examples===bounds.examples || explored.decisions===bounds.decisions) {
          gaps.add("Example budget");break;
        }
        explored.examples++;
        try {
          const paths=trial(p,pair,example,explored,ordered);
          if (!paths) continue;
          if (!fresh) {
            fresh=await enforcedProgram(compiler,file,p);
            inventory(plan,fresh.machine);
          }
          const row=await replayInterval(fresh,pair,paths,explored);
          check(ordered===!row.blocked,"A nonterminal SQLite start refutes the endpoint order");
          if (out) {
            proof.file="interval-contrast-"+explored.pairs+".smt2";
            writeFileSync(join(out,proof.file),script,{flag:"wx"});
          }
          (ordered?aligned:rows).push({...row,proof});
          break;
        } catch (err) {
          if (err instanceof RequestMismatch || err instanceof CoverageError) throw err;
          gaps.add(err.message.slice(0,160));
        }
      }
    }
    report.status=rows.length?"sampled":aligned.length===pairs.length?"proved":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

function checked(report,digest) {
  try {
    if (!digest || report?.digest!==digest || !["sampled","proved"].includes(report.status) ||
        report.evidence!==stamp(report)) return;
    for (const [list,empty] of [[report.rows,true],[report.aligned,false]]) {
      for (const row of list) {
        if (!!row.blocked!==empty || !row.proof?.digest ||
            !same(row.proof.expected,[empty?"sat":"unsat","sat","unsat"])) return;
        auditInterval(row);
      }
    }
    return report;
  } catch { return; }
}

export function checkedIntervalContrasts(report,digest) {
  return checked(report,digest)?.rows??[];
}

export function checkedAlignedIntervals(report,digest) {
  return checked(report,digest)?.aligned??[];
}
