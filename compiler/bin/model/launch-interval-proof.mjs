// Optimization proposes the next change of answer. Prove both inclusions
// again with no objective, cursor, sampling assumptions or route conditions.
import {or} from "./induction-logic.mjs";
import {hash,requireThat} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

export const limits = {types:8,intervals:6,bytes:2<<20,calls:48,searchMs:3000,callMs:1200};
const max = Number.MAX_SAFE_INTEGER;
const literal = n=>n<0 ? "(- "+(-n)+")" : String(n);
const ask = test=>"(push 1)\n(assert "+test+")\n(check-sat)\n(pop 1)\n";

export function intervalSolver(explored) {
  const deadline = performance.now()+limits.searchMs;
  return script=>{
    const left = Math.floor(deadline-performance.now());
    requireThat(left>0 && explored.calls<limits.calls,"Launch range search budget");
    explored.calls++;
    return solve(script,limits,Math.min(left,limits.callMs));
  };
}

function first(run,smt,cursor,test) {
  const query = "(assert (<= "+literal(cursor)+" x0 "+max+"))\n(assert "+test+")\n"+
    "(minimize x0)\n(check-sat)\n(get-objectives)\n";
  const answer = run(smt+query);
  if (answer.startsWith("unsat\n")) return;
  const token = answer.match(/^sat\s+\(objectives\s+\(x0\s+(\d+|\(- \d+\))\)\s*\)$/)?.[1];
  const value = Number(token?.replace(/^\(- (\d+)\)$/,"-$1"));
  requireThat(Number.isSafeInteger(value) && value>=cursor,"No exact launch endpoint proposal");
  return value;
}

export function proveIntervals(run,smt,conflict) {
  const intervals = [];
  let cursor = -max;
  while (cursor<=max) {
    const low = first(run,smt,cursor,"admitted");
    if (low===undefined) break;
    requireThat(intervals.length<limits.intervals,"Too many launch intervals");
    const next = first(run,smt,low,"(not admitted)");
    const high = next===undefined ? max : next-1;
    requireThat(high>=low,conflict ?? "Conflicting launch endpoints");
    intervals.push([low,high]);
    if (next===undefined) break;
    cursor = next+1;
  }
  requireThat(intervals.length,"No admitted integer found");
  const union = or(intervals.map(([a,b])=>"(<= "+literal(a)+" x0 "+literal(b)+")"));
  const script = smt+"(define-fun listed () Bool "+union+")\n"+ask("admitted")+
    ask("(and admitted (not listed))")+ask("(and listed (not admitted))");
  const expected = ["sat","unsat","unsat"];
  requireThat(run(script)===expected.join("\n"),conflict ?? "Incomplete launch interval proof");
  return {intervals,script,proof:{expected,digest:hash(script)}};
}
