// What does a two-answer decision *do*? No desired winner, tie policy or
// result formula is supplied. Try simple names for what the code computes
// and require a refutation check for each one, over both arrival orders.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and,or } from "./induction-logic.mjs";
import { hash,requireThat } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const operators = ["<","=",">"];
const facts = (a,b) => [
  {name:"0",term:"0",eval:()=>0n},
  {name:"B - A",term:"(- "+b+" "+a+")",eval:(x,y)=>y-x},
  {name:"A - B",term:"(- "+a+" "+b+")",eval:(x,y)=>x-y},
  {name:"A + B",term:"(+ "+a+" "+b+")",eval:(x,y)=>x+y},
  {name:"A",term:a,eval:x=>x},
  {name:"B",term:b,eval:(_,y)=>y}
];
function fits(sample,f) {
  return Number.isSafeInteger(sample.state.value) &&
    BigInt(sample.state.value)===f.eval(...sample.inputs.map(BigInt));
}
function example(hit,op) {
  if (!hit) return;
  const {candidate,state,left} = hit;
  const inputs = candidate.pair.map(s=>s.event.payload);
  const [a,b] = inputs;
  if (!inputs.every(Number.isSafeInteger) || op!==(a<b?"<":a>b?">":"=")) return;
  return {inputs,state,path:candidate.path,pair:candidate.pair,views:left.outcome.views};
}

export async function replyOutcomes({q,head,bounds,row,parent,tryGoal,contradiction,out}) {
  const explored = {decisions:0,executions:0,compared:0};
  const cases = [], gaps = new Set(), expected = [];
  const {a,b,results} = q.readings;
  const answers = {events:row.events,parentCheck:row.check,cases,explored,
    scope:"Integer reply payloads A on #1 and B on #2. Same conditions as the parent proof. State facts cover both orders. Views are examples."};
  let script = head;
  function query(goals) {
    const part = goals.map(isolated).join("");
    requireThat(script.length+part.length<=bounds.bytes,"Value rule budget");
    const replies = solve(head+part,bounds).split("\n");
    requireThat(replies.length===goals.length && replies.every(x=>["sat","unsat","unknown"].includes(x)),
      "Incomplete value checks");
    script+=part;
    return replies.map(value=>({value,index:expected.push(value)-1}));
  }
  try {
    for (const op of operators) {
      const item = {relation:"A "+op+" B",status:"open"};
      cases.push(item);
      const goal = and([q.possible,"("+op+" "+a+" "+b+")"]);
      const [feasible] = query([goal]);
      item.possible = feasible.index;
      if (feasible.value!=="sat") {
        if (feasible.value==="unsat") item.status="excluded";
        continue;
      }
      // Prefer small, positive examples on a fresh clock when admitted.
      // The refutation checks below never assume those values.
      const simple = and([q.instant,"(= "+a+" "+(op===">"?2:1)+")","(= "+b+" "+(op==="<"?2:1)+")"]);
      const sample = example(await tryGoal(goal,explored,gaps,simple),op);
      if (!sample) { gaps.add("unconfirmed example"); continue; }
      item.example = sample;
      const tag = sample.state.tag;
      const different = and([goal,or(results.filter(r=>r.tag!==tag).map(r=>r.when))]);
      const [other] = query([different]);
      item.differentTag = other.index;
      if (other.value!=="unsat") {
        if (other.value==="sat") {
          const alt = example(await tryGoal(different,explored,gaps),op);
          if (alt && alt.state.tag!==tag) {
            item.status = "varies";
            item.other = alt;
          }
        }
        continue;
      }
      item.status = "proved";
      item.tag = tag;
      const routes = results.filter(r=>r.tag===tag);
      if (!routes.length || routes.some(r=>!r.value)) continue;
      const candidates = facts(a,b).filter(f=>fits(sample,f));
      if (!candidates.length) continue;
      const tests = candidates.map(f=>and([goal,or(routes.map(r=>
        and([r.when,"(distinct "+r.value+" "+f.term+")"])))]));
      const checks = query(tests);
      item.tried = candidates.map((f,i)=>({name:f.name,index:checks[i].index}));
      const proof = checks.findIndex(r=>r.value==="unsat");
      if (proof>=0) item.value = candidates[proof].name;
      else {
        // A tempting explanation can fit the sample yet fail for a very
        // narrow input range. Show the exception only if it actually runs.
        const i = checks.findIndex(r=>r.value==="sat");
        if (i<0) continue;
        const alt = example(await tryGoal(tests[i],explored,gaps),op);
        if (alt?.state.tag===tag && Number.isSafeInteger(alt.state.value) && !fits(alt,candidates[i])) {
          item.exception = {to:candidates[i].name,example:alt};
        }
      }
    }
    requireThat(solve(script,bounds)===expected.join("\n"),"Value check replay disagrees");
    const proof = {digest:hash(script),expected,parent};
    if (out) {
      proof.file = "reply-values.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    return {...answers,proof,gaps:[...gaps]};
  } catch (e) {
    if (contradiction(e)) throw e;
    return {explored,error:e.message.slice(0,180),gaps:[...gaps]};
  }
}

export function printReplyOutcomes(result,value) {
  if (!result?.cases?.some(c=>c.example)) return;
  const [a,b] = result.events;
  console.log("  A = "+a+" #1, B = "+b+" #2. State rules cover both orders. Public answers are examples.");
  for (const r of result.cases) {
    const example = x => x.inputs.join(", ")+" gave "+value(Object.keys(x.views).length ? x.views : x.state);
    if (r.status==="proved") {
      const field = r.value ? "("+r.value+")" : r.example.state.value!==undefined ? " (tag only)" : "";
      console.log("    "+r.relation+" → "+r.tag+field+"  ·  "+example(r.example));
      if (r.exception) console.log("      Value differs from "+r.exception.to+" when "+
        r.exception.example.inputs.join(", ")+" give "+r.exception.example.state.value);
    } else if (r.status==="varies") {
      console.log("    "+r.relation+" can give different states  ·  "+[r.example,r.other].map(x=>
        x.inputs.join(", ")+" gave "+x.state.tag).join(" and "));
    } else console.log("    "+r.relation+"  ·  "+(r.status==="excluded" ? "excluded by the source conditions" : "unverified"));
  }
}
