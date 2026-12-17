// A value is published only with an exhaustive read proof for the
// version and a matching generated example for each state.
import {show} from "./decision-formula-text.mjs";
import {same} from "./load.mjs";
import {readAnswer} from "./read-formula.mjs";
import {checkedReads} from "./read-safety.mjs";

function checked({state,evidence:{formula,probes:p}}) {
  if (!formula || !p?.digest || !(p.count>0) || p.example?.state?.tag!==state) return false;
  return same(readAnswer(formula,p.example.state),p.example.actual);
}

export function checkedAnswers(report,digest) {
  return checkedReads(report,digest).filter(v=>v.arms.every(checked));
}

export function answerText(x) {
  if (x.from) return x.from;
  if (Object.hasOwn(x,"literal")) return JSON.stringify(x.literal);
  if (x.calc) return show(x.calc);
  if (x.join) return x.join.map(answerText).join(" + ");
  if (x.record) return "{ "+x.record.map(({name,value})=>name+" = "+answerText(value)).join(", ")+" }";
  if (x.tag) return x.tag+(x.payload?"("+answerText(x.payload)+")":"");
  return "match "+x.match+" { "+x.cases.map(({tag,value})=>tag+" → "+answerText(value)).join(" | ")+" }";
}

export function answerLines(report,digest) {
  const lines=[];
  for (const {view,arms} of checkedAnswers(report,digest)) {
    const groups=new Map();
    let n=0;
    for (const {state,evidence:{formula,probes}} of arms) {
      const key=JSON.stringify(formula);
      if (!groups.has(key)) groups.set(key,{formula,states:[]});
      groups.get(key).states.push(state);
      n+=probes.count;
    }
    lines.push(view+" from each stored state. saved is that state's payload. "+
      n+" validated examples, possibly unreachable.");
    for (const {formula,states} of groups.values()) {
      const label="  "+states.join(", ")+" → ";
      const value=answerText(formula);
      if (value.length>2048) lines.push(label+"see the full formula in evidence.readSafety");
      else if (formula.match && label.length+value.length>126) {
        lines.push(label+"match "+formula.match);
        for (const {tag,value} of formula.cases) lines.push("    "+tag+" → "+answerText(value));
      } else lines.push(label+value);
    }
  }
  return lines;
}
