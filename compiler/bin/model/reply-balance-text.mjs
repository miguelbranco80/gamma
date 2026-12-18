import {join} from "node:path";
import {checkedBalances} from "./reply-balances.mjs";

const value=k=>k==="saved"?"the saved value":k==="input"?"the reply value":k.replace(/^input\./,"reply.");
const slot=terms=>terms.length?terms.map(value).join(" + "):"zero";
const update=c=>c.event+" ("+c.from+" → "+c.to+") "+(c.sign>0?"adds ":"subtracts ")+value(c.field)+".";

export function replyBalanceLines({currentInduction:f,currentExecutions:x},brief=false,out) {
  if (x?.status!=="sampled" || x.program?.digest!==f?.digest || x.program.ignoredEnforcements) return [];
  const lines=[];
  for (const [i,law] of checkedBalances(f,out && join(out,"current")).entries()) {
    const sample=x.explored?.induction?.replyBalances?.[i];
    if (!sample?.steps || sample.updates?.length!==law.changes.length) continue;
    const range=law.capped?"Range 0 to "+law.opening+".":"The opening cap remains unproved.";
    const states=Object.entries(law.carrier);
    if (brief) {
      if (!sample.updates.every(n=>n>0)) continue;
      const to=law.changes[0].to;
      if (!law.changes.every(c=>c.to===to)) continue;
      const split=states.find(([tag,terms])=>tag!==to && terms?.length===2);
      return ["Proved · In "+to+", "+slot(law.carrier[to])+" equals "+law.opening+
        " plus these changes since launch. "+range,...law.changes.map(update),
        ...split?["In "+split[0]+", the same balance is "+slot(split[1])+"."]:[]];
    }
    lines.push("Proved on fresh commits · Start the balance at "+law.opening+". "+range,
      ...law.changes.map(c=>"  "+update(c)),
      "  Count these committed transitions, including replay. Other steps preserve the balance while tracked.",
      ...states.map(([tag,terms])=>terms?"  In "+tag+", the balance is "+slot(terms)+".":
        "  Observation ends on entry to "+tag+"."),
      "  This accounts for committed changes. Physical stock and a limit on total debits remain unproved.");
  }
  return lines;
}
