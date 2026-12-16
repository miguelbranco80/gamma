// Select short examples by wire path or an unambiguous shared leaf.
// Never ask a reviewer to infer intent from type or spelling alone.
const read = (x,path)=>path ? path.split(".").reduce((v,k)=>v[k],x) : x;
const where = row=>row.event+" in "+row.state+" → "+row.to+" (L"+row.lines.join(", L")+")";
const pair = f=>f.request===f.answer ? f.request : f.request+" → "+(f.answer || "reply value");
export function answerExamples(result) {
  if (result?.status!=="analyzed") return [];
  const examples=[];
  for (const row of result.rows) {
    if (row.excluded || row.witness===undefined) continue;
    const keys = row.fields.filter(f=>f.selection==="name" || f.selection==="path");
    const matches = row.fields.filter(f=>f.comparison==="equal" && f.examples?.equal!==undefined);
    for (const f of keys) {
      if (f.examples?.different===undefined) continue;
      const witness = result.traces[f.examples.different];
      examples.push({row,field:f,matches,witness,rank:f.comparison==="different" ? 0 : matches.length ? 1 : 3});
    }
    if (matches.length) examples.push({row,matches,rank:2});
  }
  return examples.sort((a,b)=>a.rank-b.rank || b.matches.length-a.matches.length ||
    Number(a.row.state===a.row.to)-Number(b.row.state===b.row.to));
}

export function answerMessage(example,value=JSON.stringify) {
  const {row,field:f,witness:w,matches} = example;
  if (!f) return where(row)+". The reply must match the request on "+
    matches.slice(0,4).map(pair).join(", ")+(matches.length>4 ? " and more" : "")+".";
  const left = value(read(w.call.payload,f.request)), right = value(read(w.answer,f.answer));
  const claim = f.comparison==="different" ? "must differ" : "can differ";
  const sample = " Sent "+f.request+" "+left+", received "+(f.answer || "reply value")+" "+right+" on attempt "+w.call.attemptId+".";
  return where(row)+". The "+pair(f)+" values "+claim+"."+sample;
}

export function printAnswers(result,value) {
  if (!result) return;
  if (result.status==="unverified") console.log("  Could not compare requests with their answers.",result.error);
  if (result.recovery?.error) console.log("  Restart comparison unavailable.",result.recovery.error);
  const example = answerExamples(result)[0];
  if (!example || example.rank>2) return;
  console.log(" ",answerMessage(example,value));
  const w = example.witness ?? result.traces[example.row.witness];
  if (w?.recovery?.outcomeIndex!==undefined) console.log("    This example ran after a worker restart.");
  if (example.field) console.log("    Should this answer take that transition? The example uses a simulated adapter.");
}
