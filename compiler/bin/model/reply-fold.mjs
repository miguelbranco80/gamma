// Compose checkedRemoteRules and checkedAnswers from the same build.
// The induction determines the entire numeric payload at every prefix,
// including the empty inbox. The read consumes that final payload. No
// part of the intermediate reply is visible while the inbox drains.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {hash} from "./load.mjs";
import {answerText} from "./read-answers.mjs";
import {readAnswer} from "./read-formula.mjs";
import {checkFold} from "./remote-fold-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

export function foldAnswers(p,row,answers) {
  const {claim,commit,examples,buffered}=row;
  if (!answers.length || row.status!=="proved" || commit?.status!=="proved" || !commit.fold) return [];
  checkFold(row,p.info.digest);
  check(claim.cells.length===1 && examples.length && buffered.length,"Incomplete FIFO read histories");
  const [{to:state}]=claim.cells;
  const histories=[...examples,...buffered,...commit.extended];
  return answers.map(({view,dispatch,arms})=>{
    const formula=arms.find(a=>a.state===state)?.evidence.formula;
    const read=p.views[view];
    check(formula && typeof read==="function" && hash(Function.prototype.toString.call(read))===dispatch,
      "Different FIFO view or destination for "+view);
    for (const t of histories) {
      check(t.state.tag===state && Object.hasOwn(t.views??{},view),"Missing committed FIFO result for "+view);
      let expected,actual;
      try {
        expected=readAnswer(formula,t.state);
        actual=read(structuredClone(t.state));
      } catch (e) {
        throw new RequestMismatch("Reading the committed FIFO result failed for "+view+" · "+e.message);
      }
      check(same(expected,t.views[view]) && same(expected,actual),"Different committed FIFO result for "+view);
    }
    return {view,state,formula,examples:histories.length};
  });
}

export function foldAnswerLine({view,state,formula}) {
  const value=answerText(formula);
  return "At commit · "+view+(value.length<=2048?" = "+value:" · see evidence.readSafety")+
    ". Here saved is the final "+state+" payload.";
}
