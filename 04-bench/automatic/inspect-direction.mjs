// One source file. No expected values, second release or companion files.
// This research command deliberately keeps proofs and examples separate.
import {mkdirSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {requireThat} from "../../compiler/bin/model/load.mjs";
import {describe} from "../../compiler/bin/model/request-direction-text.mjs";
import {checkedInfluence,replyInfluence} from "../../compiler/bin/model/reply-influence.mjs";
import {influenceExamples} from "../../compiler/bin/model/reply-influence-run.mjs";
import {requestEchoes} from "../../compiler/bin/model/request-echoes.mjs";
import {requestDirections,checkedDirections} from "../../compiler/bin/model/request-direction.mjs";
import {directionTrials} from "../../compiler/bin/model/request-direction-run.mjs";


export async function inspect(compiler,file,out) {
  const facts=sourceFacts(compiler,file);
  const direction=await requestDirections(compiler,file,facts,out);
  const rows=checkedDirections(direction,facts.digest,out);
  requireThat(rows.length,direction?.error??"No supported numeric comparison");
  const echoes=await requestEchoes(compiler,file,facts.digest,out);
  const analysis=echoes && await replyInfluence(compiler,file,facts.digest,out,echoes);
  const checks=checkedInfluence(analysis,facts.digest,out);
  const examples=checks.length?await influenceExamples(compiler,file,analysis,out):undefined;
  const trials=examples?await directionTrials(compiler,file,direction,analysis,examples.results,out):{groups:[],attempts:0};
  const lines=describe(rows,checks,trials);
  if (!checks.length && echoes) lines.push("Reply variation remains open. "+(analysis?.error??echoes.error??"No checked reply."));
  lines.push("Bounds concern successful queues. SQLite handoffs use simulated services. No delivery or authorization claim.");
  return {direction,echoes,analysis,examples,trials,lines};
}

if (process.argv[1] && resolve(process.argv[1])===import.meta.filename) {
  const [, ,file,out]=process.argv;
  requireThat(file,"Pass a Gamma file and, optionally, a new output directory");
  if (out) mkdirSync(out);
  const result=await inspect(resolve(import.meta.dirname,"../../compiler/bin/gamma"),file,out);
  if (out) writeFileSync(join(out,"direction.json"),JSON.stringify(result,null,2)+"\n",{flag:"wx"});
  console.log(result.lines.join("\n"));
}
