// Challenge the actual two saved amounts with two independent integers.
// The alternative need not be produced by this program. No owner input,
// display names, syntactic split pattern or search bounds enter the proof.
import {expressionTerm} from "./decision-rule.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";
import {splitProposals} from "./split-proposals.mjs";

export const splitHeader="(declare-const splitU Int)\n(declare-const splitV Int)\n";
const no=x=>"(not "+x+")";
const eq=(x,y)=>"(= "+x+" "+y+")";
const add=(x,y)=>"(+ "+x+" "+y+")";
const sub=(x,y)=>"(- "+x+" "+y+")";
const less=(x,y)=>"(< "+x+" "+y+")";
const abs=x=>"(abs "+x+")";
const orders=["balanced-first","balanced-second","first","second"];

function contest(h,r,state,strings,claim) {
  const {parts,target,capacity}=claim, errors=[];
  requireThat(parts.length===2 && parts[0].field!==parts[1].field,"Expected two distinct amounts");
  function amount(field) {
    requireThat(["Nat","Int"].includes(state.shape[field]) && r.updates[field],"Missing amount");
    return r.updates[field];
  }
  function input(x) {
    const [sort,term]=expressionTerm(h,x,strings,errors);
    requireThat(sort==="number","Expected a numeric limit");
    return term;
  }
  const [a,b]=parts.map(x=>amount(x.field));
  const [left,right]=parts.map(x=>input(x.limit)), goal=input(target);
  const total=capacity!==undefined && input(capacity);
  function possible(x,y) {
    return and(["(<= 0 "+x+" "+left+")","(<= 0 "+y+" "+right+")",
      ...total?["(<= "+add(x,y)+" "+total+")"]:[]]);
  }
  const sum=add(a,b), delta=sub(goal,sum);
  const both=and([less(0,a),less(0,b)]), allowed=possible(a,b);
  function better(order) {
    requireThat(orders.includes(order),"Unknown split priority");
    const u="splitU",v="splitV";
    const fore=abs(delta),alt=abs(sub(goal,add(u,v)));
    const priority=order.endsWith("first") ? less(a,u) : less(b,v);
    let tie=priority;
    if (order.startsWith("balanced")) {
      const d=abs(sub(a,b)),other=abs(sub(u,v));
      tie=or([less(other,d),and([eq(d,other),priority])]);
    }
    return and([possible(u,v),or([less(alt,fore),and([eq(alt,fore),tie])])]);
  }
  function residual({field,sign}) {
    requireThat(parts.every(p=>p.field!==field) && [1,-1].includes(sign),"Invalid discrepancy");
    return no(eq(amount(field),sign===1?delta:sub(sum,goal)));
  }
  return {errors,both,allowed,better,residual};
}

export function splitError(plan,h,r,state,claim) {
  const strings=plan.strings;
  const {parts,target,capacity,order,remainder}=claim;
  requireThat(same(claim,{parts,target,...capacity!==undefined && {capacity},order,
    ...remainder && {remainder}}) && parts.every(x=>same(x,{field:x.field,limit:x.limit})),
    "Changed allocation claim");
  // The advertised limits must actually come from this decision.
  // This structural check is additional to proving the property.
  const base={parts,target,...capacity!==undefined && {capacity}};
  requireThat(splitProposals(plan,h,r,state).some(x=>same(x.claim,base) &&
    (!remainder || x.rest.includes(remainder.field) &&
      same(remainder,{field:remainder.field,sign:remainder.sign}))),"Unrelated allocation");
  const x=contest(h,r,state,strings,claim);
  return or([...x.errors,no(x.allowed),x.better(order),...remainder?[x.residual(remainder)]:[]]);
}

// Select a claim using cheap independent queries. A successful proposal
// still requires the final checked decision query above.
export function selectSplit(plan,h,r,state,check) {
  const options=splitProposals(plan,h,r,state), strings=plan.strings;
  const ask=tests=>check(tests.map(t=>and([r.when,t])));
  let miss,result;
  for (const {claim,rest,hints,aligned} of options) {
    const x=contest(h,r,state,strings,claim);
    const [unsafe,exists,outside]=ask([or(x.errors),x.both,no(x.allowed)]);
    if (unsafe || !exists) continue;
    if (outside) {
      if (aligned) miss??={claim,violation:"limits",term:no(x.allowed)};
      continue;
    }
    const answers=ask(orders.map(x.better));
    const order=orders.find((_,i)=>!answers[i]);
    if (!order) continue;
    const fields=rest.flatMap(field=>[1,-1].map(sign=>({field,sign})));
    const differences=fields.length ? ask(fields.map(x.residual)) : [];
    const remainder=fields.find((_,i)=>!differences[i]);
    const split={...claim,order,...remainder && {remainder}};
    if (remainder || !rest.length) return {split};
    result??={split,...hints.length===1 && {question:{claim,violation:"difference",...hints[0],
      term:x.residual(hints[0])}}};
  }
  return result??(miss && {question:miss});
}
