import {join} from "node:path";
import {hash} from "./load.mjs";
import {checkedTotals} from "./reply-totals.mjs";

export function replyTotalLines({currentInduction:f,currentExecutions:x},brief=false,out) {
  if (x?.status!=="sampled" || x.program?.digest!==f?.digest) return [];
  const sections=[];
  for (const [i,row] of checkedTotals(f,out && join(out,"current")).entries()) {
    const sampled=x.explored?.induction?.replyTotals?.[i];
    if (!sampled?.steps || brief && !sampled.counted) continue;
    const slot=tag=>tag+"."+row.carrier[tag].replace(/^saved\./,"");
    const amount=row.amount==="input" ? "reply" : row.amount;
    const route=row.event+" ("+row.from+" → "+row.to+")";
    const rolling=row.mode==="sum";
    const sample=sampled.example;
    let example;
    if (sample && sampled.evidence===hash(JSON.stringify([f.replyTotals.evidence,i,sample])) &&
      sampled.repeated>0 && (row.amount!=="input" || sample.reply===sample.amount) &&
      [sample.opened,sample.before,sample.amount,sample.stored].every(
      v=>Number.isSafeInteger(v) && v>=0) && sample.before<sample.opened && sample.amount>0 &&
      (rolling ? sample.before : sample.opened)-sample.amount===sample.stored) {
      const other=Number.isSafeInteger(sample.reply) && sample.reply!==sample.amount ? "reply "+sample.reply+", " : "";
      example="Generated example · "+row.opening+" "+sample.opened+", "+slot(row.from)+" "+sample.before+
        ", "+other+amount+" "+sample.amount+" → "+slot(row.to)+" "+sample.stored+".";
    }
    const formula=slot(row.to)+" = "+row.opening+" − "+row.mode+"("+amount+" on "+route+").";
    if (brief) {
      const term=rolling ? (row.amount==="input"?"all such replies added up":"the sum of "+amount) :
        "only the latest "+amount;
      const plain="Proved · "+route+" · "+slot(row.to)+" = "+row.opening+" minus "+term+".";
      sections.push(plain.length<=126?plain:"Proved · Since start, "+formula);
      if (example) sections.push(example);
      break;
    }
    const source=row.amount.startsWith("saved.") ? row.amount+" just before the reply" :
      row.amount==="input" ? "the reply value" : row.amount+" in the reply";
    sections.push("Proved on fresh commits · "+formula,
      "  "+(rolling ? "Add "+source+" to the running total." : "Replace the previous reading with "+source+".")+
      " Start at zero. No other transition changes it.",
      "  "+row.opening+" minus "+(rolling?"the running total":"the latest reading")+" equals "+
      Object.keys(row.carrier).map(slot).join(" or ")+" in the respective states.",
      "  "+(rolling ? "The total cannot exceed "+row.opening+"." : "This bounds the latest reading. No sum bound follows.")+
      (row.stop.length ? " Observation ends on entry to "+row.stop.join(" or ")+"." : ""),
      "  Count only these committed replies. Deferred inputs preserve the amount. No guarantee of a reply or physical effect.");
    if (example) sections.push("  "+example);
  }
  return sections;
}
