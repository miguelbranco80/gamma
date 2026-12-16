// Some lookups take just two fields of a larger request. Only follow a
// unique source equation and check it on the actual arguments. Equal
// field names or equal example values cannot select a nested path.
import { sameValue } from "../../../runtime/src/index.ts";
import { same } from "./load.mjs";
import { examples } from "./sample-values.mjs";

function fields(p,type) {
  const shape = typeof type==="string" && Object.hasOwn(p.layout.types,type) ? p.layout.types[type] : type;
  if (shape?.[0]==="record") return shape[1];
}

function projection(p,args,path) {
  const [name,...keys] = path.split(".");
  let a = args.find(x=>x.name===name);
  if (!a || keys.length>4) return;
  for (const key of keys) {
    const types = fields(p,a.type);
    if (!types || !Object.hasOwn(types,key) || !Object.hasOwn(a.value,key)) return;
    a = { type:types[key],value:a.value[key] };
  }
  return a;
}

export function receiptFields(p,proof,write,read,args,lookup) {
  if (proof?.status!=="analyzed" || proof.digest!==p.info.digest || !lookup.length) return;
  const rows = proof.rows.filter(r=>r.write===write.kind && r.operation===read.kind && r.direct && r.kind==="read");
  if (rows.length!==1 || rows[0].fields.length!==lookup.length) return;
  const row = rows[0], result = [];
  for (const item of lookup) {
    if (!["boolean","string","number"].includes(typeof item.value)) return;
    const f = row.fields.find(x=>x.name===item.name);
    if (f?.equal.length!==1) return;
    const { from,via } = f.equal[0];
    if (!["induction","stable-expression"].includes(via) || result.some(m=>m.write===from)) return;
    const original = projection(p,args,from);
    if (!original || !same(original.type,item.type) || !sameValue(original.value,item.value)) return;
    result.push({ write:from,read:item.name,type:item.type,via });
  }
  return result;
}

// Start with the record sent to the service. Then ask what would happen
// if a single field of the returned receipt differed. Never change the
// write or the lookup. A failed guard cannot supply a terminal example.
export function echoVariants(p,type,args,limit) {
  const matching = args.filter(a=>same(type,a.type));
  if (matching.length!==1 || !fields(p,type)) return [];
  const seed = matching[0].value, values = [seed];
  let visited = 0;
  function vary(t,v,copy,depth) {
    if (++visited>64 || depth>4 || values.length>=limit) return;
    const record = fields(p,t);
    if (record) {
      for (const [k,child] of Object.entries(record)) {
        if (visited>=64 || values.length>=limit) break;
        vary(child,v[k],x=>copy({ ...v,[k]:x }),depth+1);
      }
    } else if (["boolean","string","number"].includes(typeof v)) {
      const other = examples(p,t,4).find(x=>typeof v===typeof x && !sameValue(v,x));
      if (other!==undefined) values.push(copy(other));
    }
  }
  vary(type,seed,x=>x,0);
  return values;
}
