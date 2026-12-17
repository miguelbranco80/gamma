// Several scalar assignments can be one decision about a whole record.
// Keep the equations as the proof obligations. Only group exact copies of
// corresponding members, including a field retained on just one branch.
import {show} from "./decision-formula-text.mjs";
import {and} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";

const order=["<",">","<=",">="];
const parent=k=>k.slice(0,k.lastIndexOf("."));

// The caller first checks the complete wire layout. Here require every
// source and the destination to have the very same scalar coordinates.
export function recordChoice(h,cell) {
  requireThat(h.routes.length===1 && !cell.entered && cell.to===h.from && !cell.queue &&
    !cell.unknown.length && !Object.keys(h.slots).length,"Expected a plain record update");
  const changed=cell.values.filter(v=>!same(v.value,{key:v.field}));
  requireThat(changed.length>=2 && changed.every(v=>v.value.formula?.[0]==="ite"),
    "Expected conditional assignments");
  const field=parent(changed[0].field);
  const members=cell.values.filter(v=>parent(v.field)===field);
  const schema=members.map(v=>[v.field.slice(field.length+1),v.type]);
  requireThat(/^saved(?:\.\w+)*$/.test(field) && changed.every(v=>parent(v.field)===field) &&
    schema.every(([name])=>/^\w+$/.test(name)),"Unrelated record assignments");
  const sources=new Set();
  let fuel=32;
  function group(terms) {
    requireThat(--fuel>0,"Too many record choices");
    const choices=terms.filter(x=>x[0]==="ite");
    if (choices.length) {
      let test=choices[0][1];
      requireThat(choices.every(x=>same(x[1],test)),"Independent record tests");
      const side=i=>group(terms.map(x=>x[0]==="ite"?x[i]:x));
      let yes=side(2),no=side(3);
      while (test?.[0]==="not") {
        test=test[1];
        [yes,no]=[no,yes];
      }
      return {test,yes,no};
    }
    const copies=terms.map(([op,key],i)=>{
      const [name,type]=schema[i];
      requireThat(op==="field" && key.endsWith("."+name) && h.shape[key]===type,"Not a matching member");
      const from=parent(key);
      sources.add(from);
      return {from,name};
    });
    const groups=Map.groupBy(copies,v=>v.from);
    const [from]=[...groups.keys()].sort((a,b)=>groups.get(b).length-groups.get(a).length);
    return {from,overrides:copies.filter(v=>v.from!==from)};
  }
  const tree=group(members.map(v=>v.value.formula??["field",v.value.key]));
  for (const key of [field,...sources]) {
    const leaves=Object.entries(h.shape).filter(([k])=>k.startsWith(key+"."))
      .map(([k,t])=>[k.slice(key.length+1),t]);
    requireThat(same(leaves,schema),"Incomplete record copy");
  }
  return {field,tree,sources:[...sources],names:schema.map(([name])=>name)};
}

// Include the outcome of an inner test even if an earlier one bypasses
// it. This can expose an update lost despite a strictly larger input.
// The solver checks that all the tests are safe and drops empty regions.
export function recordPaths({tree}) {
  const tests=new Map(), add=x=>tests.set(JSON.stringify(x),x);
  function orders(x) {
    if (!Array.isArray(x)) return;
    if (order.includes(x[0])) add(x);
    else x.slice(1).forEach(orders);
  }
  function visit(node) {
    if (node.from) return;
    add(node.test);
    orders(node.test);
    visit(node.yes);
    visit(node.no);
  }
  visit(tree);
  let paths=[{rule:[]}];
  for (const test of tests.values()) {
    const [op,a,b]=test;
    const parts=order.includes(op) ? ["<","=",">"].map(sign=>[[sign,a,b],op.includes(sign)]) :
      [[test,true],[["not",test],false]];
    requireThat(paths.length*parts.length<=64,"Too many record comparisons");
    paths=paths.flatMap(({rule,take})=>parts.map(([x,result])=>({rule:[...rule,x],take:take??result})));
  }
  return paths;
}

// On equal scores, try distinct copies of every other member. This
// preference never narrows a proof or displaces the ordinary model.
export function recordPreference(h,{names,sources},rule) {
  const fixed=new Set(rule.filter(t=>t[0]==="=").flatMap(t=>t.slice(1).map(v=>v?.[1])));
  const terms=[];
  for (const name of names) {
    const keys=sources.map(x=>x+"."+name);
    if (keys.length>1 && !keys.some(k=>fixed.has(k)))
      terms.push("(distinct "+keys.map(k=>h.vars[k]).join(" ")+")");
  }
  if (terms.length) return and(terms);
}

// Group a run of same-name equalities only under conjunction. Leave a
// crossed field, a negation or an alternative as its own comparison.
function condition(test) {
  const split=x=>x?.[0]==="and" ? x.slice(1).flatMap(split) : [x];
  const groups=[];
  for (const part of split(test)) {
    const [,a,b]=Array.isArray(part)?part:[];
    if (part?.[0]==="=" && a?.[0]==="field" && b?.[0]==="field") {
      const left=parent(a[1]),right=parent(b[1]), name=a[1].slice(left.length+1);
      if (name && b[1]===right+"."+name) {
        const prev=groups.at(-1);
        if (prev?.left===left && prev.right===right) prev.names.push(name);
        else groups.push({part,left,right,names:[name]});
        continue;
      }
    }
    groups.push({part});
  }
  if (!groups.some(g=>g.names?.length>1)) return show(test);
  return groups.map(g=>g.names?.length>1 ? g.left+" matches "+g.right+" on "+g.names.join(", ") :
    show(g.part,false,"and")).join("\n        and ");
}

export function recordText({field,tree}) {
  function value(x) {
    if (x.from) {
      const edits=x.overrides.map(v=>v.name+" = "+v.from+"."+v.name);
      return x.from+(edits.length?" with { "+edits.join(", ")+" }":"");
    }
    const yes=x.yes.from ? value(x.yes) : "("+value(x.yes)+")";
    const [op,a,b]=x.test;
    // Put the incoming value first even if the helper asks whether to
    // keep the old value. Reversing the operands also reverses the order.
    if (yes===field && x.no.from && order.includes(op) && a?.[0]==="field" && b?.[0]==="field" &&
        parent(a[1])===field && parent(b[1])===x.no.from) {
      const opposite=op.length===1?op+"=":op[0];
      return value(x.no)+" if "+show([opposite,b,a])+", else "+yes;
    }
    const head=yes+" if "+condition(x.test), tail=value(x.no);
    const split=!x.no.from || head.length+tail.length>98;
    return head+(split?",\n        else ":", else ")+tail;
  }
  return field.replace(/^saved/,"next")+" = "+value(tree);
}
