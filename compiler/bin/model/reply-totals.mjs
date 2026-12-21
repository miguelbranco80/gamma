// Infer a scalar shared by states, including the state while waiting.
// The history variable exists only in the proof. Decide whether each
// matching reply adds to the history or replaces it with its latest value.
import { isolated } from "../core/solver.mjs";
import {certifyReply,checkedReplyRows,complete,stamp} from "./reply-certificate.mjs";
import {and,or,invariant} from "./induction-logic.mjs";
import {checkEffects} from "./decision-coverage.mjs";
import {requireThat} from "./load.mjs";

const limits={candidates:128,paths:4096,bytes:8<<20};
const fields=(shape,role)=>Object.keys(shape).filter(k=>
  shape[k]==="Nat" && !k.includes("#") && (k===role || k.startsWith(role+".")));
const matches=(law,{h,r})=>law.from===h.from && law.event===h.event && law.to===r.to;

// Search only replies in a cycle. A control path says nothing about the
// feasibility of that cycle. Charge every arm with this same triple.
function cycles(model) {
  const links=Map.groupBy(model.steps,s=>s.h.from),found=new Map();
  for (const {h,r} of model.steps) {
    if (!h.event?.includes("::") || model.terminals.has(r.to)) continue;
    const inputs=fields(h.shape,"input");
    if (!inputs.length) continue;
    const reach=new Set([r.to]);
    for (const tag of reach) for (const s of links.get(tag)??[]) reach.add(s.r.to);
    if (!reach.has(h.from)) continue;
    const key=JSON.stringify([h.from,h.event,r.to]);
    found.set(key,{from:h.from,event:h.event,to:r.to,inputs});
  }
  return [...found.values()];
}

export {cycles as replyCycles,fields as replyFields};

function guesses(plan,model,groups) {
  const launch=plan.handlers.find(h=>h.from===null);
  const origins=[...fields(plan.context,"start"),...fields(launch?.shape??{},"init")];
  if (!origins.length || !groups.length) return [];
  const stop=[],slots=new Map();
  let carriers=[{}];
  for (const {tag,shape,terminal} of plan.states) {
    const options=fields(shape,"saved");
    if (!options.length && terminal) { stop.push(tag); continue; }
    if (!options.length) return [];
    slots.set(tag,options);
    requireThat(carriers.length*options.length<=limits.candidates,"Too many possible state fields");
    carriers=carriers.flatMap(c=>options.map(k=>({...c,[tag]:k})));
  }
  const rows=[];
  for (const {inputs,...route} of groups) for (const opening of origins) for (const carrier of carriers) {
    const saved=slots.get(route.from).filter(field=>field!==carrier[route.from]);
    for (const amount of [...inputs,...saved]) for (const mode of ["sum","last"]) {
      rows.push({...route,opening,carrier,stop,amount,mode});
      requireThat(rows.length<=limits.candidates && rows.length*model.steps.length<=limits.paths,
        "Too many possible reply totals");
    }
  }
  return rows;
}

// At every tracked state the saved scalar plus history equals the start
// field. History is zero before the first counted reply. Entering a
// terminal without a scalar stops observation, never changes the total.
function obligations(model,law) {
  const counted=[],violations=[],starts=[];
  for (const s of model.steps) {
    const {h,r,pre,post,id}=s;
    const init=h.from===null, hits=matches(law,s);
    // An init-only argument is retained by the proof, never by Gamma.
    const opened=!init && law.opening.startsWith("init.") ? "opening" : pre[law.opening];
    const before=init ? opened : pre[law.carrier[h.from]];
    const delta=hits ? pre[law.amount] : "0";
    const prior=init ? "0" : "history";
    requireThat(opened && before && delta && (!hits || h.shape[law.amount]==="Nat") &&
      (!init || h.shape[law.opening]==="Nat") && (!(init||hits) || h.valid),"Missing history input");
    const assumption=and([id,"(>= "+before+" 0)","(>= "+prior+" 0)","(= (+ "+before+" "+prior+") "+opened+")"]);
    if (init) starts.push(and([assumption,h.valid]));
    if (hits) counted.push(and([assumption,h.valid,"(> "+delta+" 0)"]));
    const history=hits ? law.mode==="sum" ? "(+ history "+delta+")" : delta : prior;
    const facts=["(>= "+delta+" 0)","(<= 0 "+history+" "+opened+")"];
    if (!law.stop.includes(r.to)) {
      const after=post[law.carrier[r.to]];
      requireThat(after,"Missing history result");
      facts.push("(>= "+after+" 0)","(= (+ "+after+" "+history+") "+opened+")");
    } else requireThat(!hits && !init && model.terminals.has(r.to),"History stops before a counted step");
    violations.push(and([assumption,"(not "+and(facts)+")"]));
  }
  return [or(starts),or(counted),or(violations)];
}

function certify(plan,header,selected,base,solve,out) {
  let script="; State induction SHA256 "+base.digest+"\n"+header;
  for (const {law,tests} of selected) {
    script+="; "+JSON.stringify(law)+"\n; Abstract start, positive counted reply, violation on any step\n";
    for (const q of tests) script+=isolated(q);
  }
  return certifyReply("replyTotals",plan,base,selected.map(x=>x.law),script,limits.bytes,solve,out);
}

export function replyTotals(plan,model,check,solve,out,base) {
  if (!plan.handlers.some(h=>h.event?.includes("::") && fields(h.shape,"input").length)) return;
  checkEffects(plan);
  try {
    const groups=cycles(model);
    const guessesFound=guesses(plan,model,groups);
    if (!guessesFound.length) return;
    requireThat(!plan.gaps.length && complete(plan),"Incomplete source comparison");
    let header=model.header+"(declare-const history Int)\n(declare-const opening Int)\n";
    for (const s of model.steps) {
      const enabled=and([s.guard,invariant(model.states.get(s.h.from),s.pre)]);
      header+="; "+s.id+" "+JSON.stringify([s.h.from,s.h.event,s.r.to,s.r.line])+"\n"+
        "(define-fun "+s.id+" () Bool "+enabled+")\n";
    }
    const candidates=guessesFound.map(law=>({law,tests:obligations(model,law)}));
    const tests=candidates.flatMap(c=>c.tests);
    requireThat(header.length+tests.join("").length<=limits.bytes,"Reply total queries too large");
    const answers=check(header,tests);
    const selected=candidates.filter((_,i)=>
      answers[3*i]===true && answers[3*i+1]===true && answers[3*i+2]===false);
    const result={status:selected.length?"proved":"open",digest:plan.digest,
      rows:selected.map(x=>x.law),candidates:candidates.length,paths:model.steps.length,
      scope:"Committed decisions from one fresh start, including replay. Count only the named reply transitions, using the input or field saved before that step.",
      limits:"Reaching a counted step, the accuracy of reports and physical effects remain unproved. The scalar stops at the listed terminal states."};
    if (selected.length) result.proof=certify(plan,header,selected,base,solve,out);
    result.evidence=stamp(result);
    return result;
  } catch (e) {
    return {status:"unverified",rows:[],error:e.message.slice(0,200)};
  }
}

export function checkedTotals(facts,dir) {
  return checkedReplyRows("replyTotals",facts,dir);
}
