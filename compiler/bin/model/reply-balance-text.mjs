import {join} from "node:path";
import {checkedBalances} from "./reply-balances.mjs";
import {checkedBalanceSample} from "./reply-balance-audit.mjs";

const value=k=>k==="saved"?"the saved value":k==="input"?"the reply value":k.replace(/^input\./,"reply.");
const slot=terms=>terms.length?terms.map(value).join(" + "):"zero";
const route=c=>c.event+" ("+c.from+" → "+c.to+")";
const update=c=>route(c)+" "+(c.sign>0?"adds ":"subtracts ")+value(c.field)+".";

function illustration(sample) {
  if (!sample?.both && sample?.positive.every(n=>n>0))
    return "Generated runs exercised both directions separately. No single run showed both.";
  if (!sample?.example) return;
  const {opening,added,subtracted,balance}=sample.example;
  return "Generated run · Opened at "+opening+". Total added "+added+
    ", total subtracted "+subtracted+", balance now "+balance+".";
}

export function replyBalanceLines({currentInduction:f,currentExecutions:x},brief=false,out,room=Infinity) {
  if (x?.status!=="sampled" || !x.program?.digest || x.program.digest!==f?.digest || x.program.ignoredEnforcements) return [];
  const lines=[];
  for (const [i,law] of checkedBalances(f,out && join(out,"current")).entries()) {
    const row=x.explored?.induction?.replyBalances?.[i];
    if (!row?.steps || row.updates?.length!==law.changes.length) continue;
    const sample=checkedBalanceSample(f.replyBalances,i,row);
    const example=illustration(sample);
    const range=law.capped?"Range 0 to "+law.opening+".":"The opening cap remains unproved.";
    const states=Object.entries(law.carrier);
    if (brief) {
      if (!sample?.positive.every(n=>n>0)) continue;
      const to=law.changes[0].to;
      if (!law.changes.every(c=>c.to===to)) continue;
      const split=states.find(([tag,terms])=>tag!==to && terms?.length===2);
      const proof=["Proved · In "+to+", "+slot(law.carrier[to])+" equals "+law.opening+
        " plus these changes since launch. "+range,...law.changes.map(update),
        ...split?["In "+split[0]+", the same balance is "+slot(split[1])+"."]:[]];
      if (example && proof.length<room && example.length<=126) proof.push(example);
      return proof;
    }
    lines.push("Proved on fresh commits · Start the balance at "+law.opening+". "+range,
      ...law.changes.map(c=>"  "+update(c)),
      "  Count these committed transitions, including replay. Other steps preserve the balance while tracked.",
      ...states.map(([tag,terms])=>terms?"  In "+tag+", the balance is "+slot(terms)+".":
        "  Observation ends on entry to "+tag+"."),
      "  This accounts for committed changes. Physical stock and a limit on total debits remain unproved.");
    if (!sample) lines.push("  Verified sample counts are unavailable.");
    else {
      for (const [j,c] of law.changes.entries()) if (!sample.positive[j]) {
        lines.push(sample.updates[j]?"  Generated runs used only zero amounts on "+route(c)+".":
          "  Generated runs did not reach "+route(c)+".");
      }
      if (example) lines.push("  "+example);
    }
  }
  return lines;
}
