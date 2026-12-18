// A typed exchange can be broader than every issued request. Before
// discharging that case, consider *all* sends on the same checked build.
// The current predicate need not pass. Its earlier rules must accept.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkEffects} from "./decision-coverage.mjs";
import {cells,guardTerms} from "./guard-terms.mjs";
import {and,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const limits={bytes:4<<20,sites:48};
const ask=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const local=t=>t.replace(/\b([tx]\d+|oldTyped|oldAccepts|newAccepts)\b/g,"guard_$1");

export function atEverySend(plan,check,test,out,index) {
  const {operation,query:q,readonly}=check;
  if (q.queue || q.joins.length) return;
  const {assignments:a,guards:g}=plan;
  checkEffects(plan);
  if (plan.gaps.length || !a?.fields || a.unlisted || a.checked!==a.fields || !a.proof?.digest ||
      !g || g.checked!==g.branches || (g.checked && !g.proof?.digest)) return;
  const sites=[],choices=[];
  let header;
  for (const h of plan.handlers) for (const r of h.routes) for (const send of r.sends) {
    if (send.operation!==operation) continue;
    if (sites.length>=limits.sites || h.openGuard || send.kind!==(readonly?"read":"write") ||
        !h.domain || !h.valid || !r.when || !send.when || Object.keys(send.slots).length) return;
    const fields=new Map([...cells("request",send.shape,send.fields),...cells("context",plan.context,h.vars)]);
    const part=guardTerms(q,fields,plan.strings,1024,local,false,test.active);
    if (!part.linked.some(x=>x.startsWith("request."))) return;
    requireThat(!header || header===part.header,"Different rule definitions across send sites");
    header=part.header;
    choices.push(and([h.domain,h.valid,r.when,send.when,part.condition]));
    sites.push({from:h.from,event:h.event,line:send.line,linked:part.linked});
  }
  if (!sites.length) return;
  const domain=or(choices);
  const requires={digest:plan.digest,assignments:a.proof.digest,guards:g.proof?.digest,sites};
  const script="; Conditions at every "+operation+" send for rule "+test.row.name+"\n; "+
    JSON.stringify(requires)+"\n"+plan.smt+header+ask(domain)+ask(and([domain,local(test.bad)]));
  const expected=solve(script,limits,4000).split("\n");
  if (!same(expected,["sat","unsat"])) return;
  const proof={digest:hash(script),expected};
  if (out) {
    proof.file="rule-sends-"+index+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return {...requires,proof};
}
