// A terminal result is equivalent to one guard when no other cell
// can produce it. Use the checked partition directly. Matching some
// fields in a SQLite example alone would give neither implication.
import {show} from "./decision-formula-text.mjs";
import {observed} from "./invariant-samples.mjs";
import {same,wireKey} from "./load.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";

const field=x=>Array.isArray(x) && x[0]==="field" ? x[1] : undefined;
const scalar=x=>["string","boolean"].includes(typeof x) || Number.isSafeInteger(x);
const direct=x=>scalar(x) || /^(?:now|(?:input|saved|start)(?:\.\w+)*)$/.test(field(x));
const operation=r=>r.event.split("::")[0];
const wire=k=>k.split(".").map(wireKey).join(".");

function conjunction(c) {
  const flatten=t=>t[0]==="and" ? t.slice(1).flatMap(flatten) : [t];
  const terms=c?.rule?.flatMap(flatten) ?? c?.all?.map(({op,left,right,literal})=>
    [op==="=="?"=":op==="!="?"distinct":op,["field",left],right?["field",right]:literal]);
  if (terms?.every(t=>Array.isArray(t) && t.length===3 &&
    ["=","distinct","<","<=",">",">="].includes(t[0]) && t.slice(1).every(direct))) return terms;
}

// Sometimes every route enters the same state. Name a literal field
// only when every other cell proves a different literal for that field.
function outcome(c,others) {
  if (others.every(x=>x.to!==c.to)) return {text:c.to,selector:{to:c.to}};
  if (others.some(x=>x.to!==c.to)) return;
  for (const {field,value} of c.values) if (/^saved(?:\.\w+)*$/.test(field) &&
    scalar(value.literal) && others.every(x=>{
      const v=x.values.find(a=>a.field===field)?.value;
      return scalar(v?.literal) && v.literal!==value.literal;
    })) return {text:field.replace(/^saved/,"next")+" = "+JSON.stringify(value.literal),
      selector:{to:c.to,field,literal:value.literal}};
}

// Restrict the compact form to direct comparisons. Keep every extra
// requirement, including inequalities on coordinates of the same record.
function describe(rule,c,terms,result) {
  const fields=terms.flatMap(t=>t.slice(1).map(field).filter(Boolean));
  const saved=[...new Set(fields.filter(k=>/^saved(\.|$)/.test(k)))].sort();
  const pairs=new Map();
  let input;
  for (const t of terms) {
    const [a,b]=t.slice(1).map(field).sort();
    if (!/^input(\.|$)/.test(a) || !/^(saved|start)(\.|$)/.test(b) || !["=","distinct"].includes(t[0])) continue;
    input??=a;
    if (!b.startsWith("saved.") || t[0]!=="=") continue;
    const suffix=b.slice("saved".length);
    if (a.endsWith(suffix) && !suffix.slice(1).includes(".")) pairs.set(t,a.slice(0,-suffix.length));
  }
  if (!input) return;
  const root=pairs.values().next().value??input.replace(/\.\w+$/,"");
  const group=[...pairs.keys()].filter(t=>pairs.get(t)===root);
  const matched=group.map(t=>t.slice(1).map(field).sort()[0].slice(root.length+1));
  const test=group.length<2?terms.map(t=>show(t)):
    [root+" = saved on {"+matched.join(", ")+"}",...terms.filter(t=>!group.includes(t)).map(t=>show(t))];
  // A concrete payload only names coordinates to point out. Absence
  // from the *entire* guard, not a sample, establishes the omission.
  const used=new Set(fields.map(wire)), path=wire(root);
  const examples=rule.examples.map(e=>observed({input:e.inputs.at(-1).event.payload},root));
  const keys=scalar(examples[0])?[]:Object.keys(examples[0]??{});
  const omitted=keys.filter(k=>/^\w+$/.test(k) && !used.has(path+"."+k) &&
    examples.every(x=>scalar(x?.[k]))).sort();
  const names=omitted.join(", ");
  const qualify=omitted.length===1 || fields.some(k=>omitted.includes(wire(k).split(".").at(-1)));
  const list=qualify?path+"."+(omitted.length===1?names:"{"+names+"}"):names;
  const skip=list?"Omits "+list+(/[A-Z]/.test(list)?" (wire names)":"")+".":"";
  return {to:c.to,result,terms,test:test.join(" and "),saved,root,skip};
}

function criterion(rule) {
  const {cells}=rule.claim;
  if (cells.length<2 || !cells.every(c=>c.terminal && c.entered)) return;
  const found=[];
  for (const c of cells) {
    const terms=conjunction(c.condition), result=outcome(c,cells.filter(x=>x!==c));
    const summary=terms && result && describe(rule,c,terms,result.text);
    if (summary) found.push({rule,summary,index:cells.indexOf(c),selector:result.selector});
  }
  if (found.length===1) return found[0];
}

function applicable(remote,digest) {
  return checkedRemoteRules(remote,digest).filter(({claim:c})=>
    !c.fresh && !c.fifo?.decision && !c.peer && !c.boundary?.guarded);
}

// These are proposals for a separate proof over every incoming route.
// A handler-specific criterion cannot exclude a second way to finish.
export function receiptTargets(remote,digest) {
  return applicable(remote,digest).map(criterion).filter(Boolean);
}

// Composition needs all saved operands to survive every intermediate
// decision. It does not require equal replies or equal lookup arguments.
function bridge(rules,from,to,tag,saved) {
  const event=operation(from)+"::"+tag;
  const row=rules.find(r=>r.state===from.state && r.event===event);
  const cells=row?.claim.cells, read=operation(to);
  if (!cells?.every(c=>c.to===to.state && !c.terminal && c.queue?.kind==="read" &&
    c.queue.operation===read && saved.every(k=>c.values.some(v=>v.field===k && same(v.value,{key:k}))))) return;
  const args=cells.map(c=>{
    const sent=c.values.filter(v=>v.field.startsWith("sent."));
    const key=sent[0]?.value.key;
    if (sent.length===1 && key && same(sent[0].value,{key}) && /^(saved|start)(\.|$)/.test(key))
      return {field:sent[0].field.slice(5),key};
  });
  return {tag,arg:args.every(x=>same(x,args[0]))?args[0]:undefined};
}

function connect(rules,write,read,saved) {
  const losses=["TimedOut","UncertainCrash"].map(tag=>bridge(rules,write,read,tag,saved)).filter(Boolean);
  if (!losses.length) return;
  const retry=bridge(rules,read,read,"TimedOut",saved);
  const first=losses.every(x=>same(x.arg,losses[0].arg)) && losses[0].arg;
  const via=losses.map(x=>x.tag).join("/");
  if (first && retry?.arg?.field===first.field && retry.arg.key!==first.key)
    return {via,note:"Retry "+first.field+" = "+retry.arg.key+" (was "+first.key+")."};
  const keys=saved.length===1?saved[0]:"these saved fields";
  const action=retry?"Loss/timeouts keep ":"Loss keeps ";
  return {via,note:saved.length?action+keys+".":retry?"Read timeouts queue "+operation(read)+" again.":""};
}

export function receiptCriteria(remote,digest) {
  const rules=applicable(remote,digest);
  const rows=rules.map(criterion).filter(Boolean), shown=new Set(), results=[];
  const label=r=>remote.rows.some(x=>x!==r && x.event===r.event)?r.state+" + "+r.event:r.event;
  for (const {rule,summary} of rows.toSorted((a,b)=>Number(b.rule.mode==="write")-Number(a.rule.mode==="write"))) {
    if (shown.has(rule)) continue;
    const {result,test,saved,skip}=summary;
    let when=label(rule), link;
    if (rule.mode==="write") for (const x of rows) {
      if (x.rule.mode!=="read" || !same(summary,x.summary)) continue;
      link=connect(rules,rule,x.rule,saved);
      if (link) { when+=" or ("+link.via+" then "+label(x.rule)+")"; shown.add(x.rule); break; }
    }
    const title="Committed "+when+" → "+result+" exactly when";
    const body=[test+".",skip,link?.note].filter(Boolean).join(" ");
    results.push({title,body,joined:!!link,omissions:!!skip,
      lines:title.length+body.length<118?[title+" "+body]:[title,"  "+body]});
  }
  return results;
}

export function receiptCriterionLines(remote,digest) {
  return receiptCriteria(remote,digest).flatMap(x=>x.lines);
}
