// A decision table explains one handler. A receipt origin asks which
// handlers, requests and actual payloads can account for a final result.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {receiptTargets} from "./receipt-criteria.mjs";
import {limit} from "./receipt-origin-model.mjs";
import {op,proveReceiptOrigin} from "./receipt-origin-proof.mjs";
import {inspectOrigin,originRuns} from "./receipt-origin-runs.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {checkedReplyContrasts} from "./reply-contrasts.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const mismatch=e=>e instanceof CoverageError || e instanceof RequestMismatch;
const key=({rule:r})=>[r.state,r.event,r.line];
export function originTargets(remote,digest) {
  const targets=receiptTargets(remote,digest), groups=[];
  for (const group of Map.groupBy(targets,t=>JSON.stringify(t.selector)).values()) {
    for (const operation of new Set(group.filter(t=>t.rule.mode==="write").map(t=>op(t.rule)))) {
      const rows=group.filter(t=>t.rule.mode==="read" || op(t.rule)===operation);
      groups.push({operation,targets:rows.toSorted((a,b)=>Number(b.rule.mode==="write")-Number(a.rule.mode==="write"))});
    }
  }
  return groups;
}

export async function receiptOrigins(compiler,file,digest,e,out) {
  const groups=originTargets(e.remoteRules,digest);
  if (!groups.length) return;
  const stats={stores:0}, rows=[], gaps=new Set();
  const report={digest,rows,stats,limit,
    scope:"Fresh successful decisions, including buffered inputs. Compare the receipt on terminal entry with every earlier queue of the named write, excluding new requests from this decision. Uniqueness and other entry routes are checked separately.",
    assumptions:"Trust the compiler projection and Z3. Samples use SQLite and simulated replies. Equality does not identify an attempt. No upgrade, recipient, authorization, lookup key or progress guarantee."};
  try {
    const plan=inductionPlan(compiler,file,digest), p=await enforcedProgram(compiler,file);
    const contrasts=checkedReplyContrasts(e.replyContrasts,digest,e.remoteRules);
    let fresh;
    for (const {operation,targets} of groups.slice(0,limit.origins)) {
      try {
        const {claim,proof,script,stats:induction}=proveReceiptOrigin(plan,p,operation,targets);
        fresh??=await enforcedProgram(compiler,file,p);
        const trials=await originRuns(p,fresh,claim,targets,contrasts,stats,plan);
        if (out) {
          proof.file="receipt-origin-"+(rows.length+1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        rows.push({claim,proof,trials,induction,rules:hash(JSON.stringify(targets))});
      } catch (err) {
        if (mismatch(err)) throw err;
        gaps.add(operation+" · "+err.message.slice(0,140));
      }
    }
    if (groups.length>limit.origins) gaps.add("Receipt limit");
    report.status=rows.length?"analyzed":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=mismatch(err)?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedReceiptOrigins(e,digest) {
  try {
    const r=e.receiptOrigins;
    if (!digest || r?.status!=="analyzed" || r.digest!==digest || r.evidence!==stamp(r) ||
        !r.rows.length || r.rows.length>limit.origins) return [];
    const groups=originTargets(e.remoteRules,digest);
    return r.rows.map(row=>{
      const {claim:c,proof,trials,rules}=row;
      const {targets}=groups.find(g=>g.operation===c.operation && same(c.selector,g.targets[0].selector));
      const answers=proof.expected;
      requireThat(rules===hash(JSON.stringify(targets)) && c.sites.length && proof.digest &&
        same(c.routes.map(r=>[r.state,r.event,r.line]),targets.map(key)) && trials.length===targets.length &&
        same(answers.slice(0,3),["sat","unsat",c.only?"unsat":"sat"]) &&
        answers.every(x=>x==="sat" || x==="unsat"),"Changed receipt origin");
      let i=3;
      const observations=c.routes.map((route,j)=>{
        requireThat(answers[i++]==="sat" && route.prior===(answers[i++]==="unsat") &&
          route.one===(answers[i++]==="unsat") && (!route.one || route.prior) && route.pairs.length &&
          route.pairs.every(p=>p.equal===(answers[i++]==="unsat" && route.prior)) &&
          trials[j].length,"Missing receipt checks");
        return trials[j].flatMap(t=>inspectOrigin(c,route,t,targets[j]));
      });
      requireThat(i===answers.length,"Incomplete receipt evidence");
      return {...row,observations};
    });
  } catch {return [];}
}
