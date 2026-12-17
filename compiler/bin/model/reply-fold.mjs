// Compose checkedRemoteRules and checkedAnswers from the same build.
// The induction determines the entire numeric payload at every prefix,
// including the empty inbox. The read consumes that final payload. No
// part of the intermediate reply is visible while the inbox drains.
import {checkEarly as check} from "./early-input-run.mjs";
import {answerText} from "./read-answers.mjs";
import {checkFold} from "./remote-fold-run.mjs";
import {readCommit} from "./reply-committed-read.mjs";

export function foldAnswers(p,row,answers) {
  const {claim,commit,examples,buffered}=row;
  if (!answers.length || row.status!=="proved" || commit?.status!=="proved" || !commit.fold) return [];
  checkFold(row,p.info.digest);
  check(claim.cells.length===1 && examples.length && buffered.length,"Incomplete FIFO read histories");
  const [{to:state}]=claim.cells;
  const histories=[...examples,...buffered,...commit.extended];
  return readCommit(p,answers,state,histories,{fifo:true});
}

export function foldAnswerLine({view,state,formula}) {
  const value=answerText(formula);
  return "At commit · "+view+(value.length<=2048?" = "+value:" · see evidence.readSafety")+
    ". Here saved is the final "+state+" payload.";
}
