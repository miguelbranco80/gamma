import { requireThat, wireKey } from "./load.mjs";

const label = key => key.split(".").map(wireKey).join(".");
const ordered = type => ["Int","Nat","Instant","Duration"].includes(type);

// A record nested inside another ordinary record can be the useful unit.
// Avoid ambiguity, optional payloads and alternatives with different tags.
export function named(layout,root,prefix) {
  const paths = new Map();
  let count = 0;
  function walk(t,path,depth) {
    requireThat(depth<=12 && ++count<=160,"Record correspondence budget exceeded");
    if (typeof t==="string") {
      if (!Object.hasOwn(layout.types,t)) return;
      const body = layout.types[t];
      if (body[0]==="record") paths.set(t,paths.has(t) ? null : path);
      return walk(body,path,depth+1);
    }
    if (t?.[0]==="record") for (const [k,v] of Object.entries(t[1])) walk(v,path+"."+k,depth+1);
  }
  walk(root,prefix,0);
  return paths;
}

// Named records suggest trials. Reconstruct all the leaves independently
// from the generated wire schema before equating two *whole* records.
// The scalar plan can silently lack a coordinate at its depth or width cap.
export function leaves(layout,type) {
  const found = new Map();
  let work = 128;
  function visit(t,path,depth) {
    requireThat(--work >= 0 && depth<=12,"Record schema too large");
    if (typeof t==="string") {
      if (Object.hasOwn(layout.types,t)) return visit(layout.types[t],path,depth+1);
      requireThat(ordered(t) || t==="String" || t==="Bool","Unsupported record field "+path);
      found.set(path,t);
    } else if (t?.[0]==="refined") visit(t[1],path,depth+1);
    else {
      requireThat(t?.[0]==="record","Incomplete record at "+path);
      for (const [k,v] of Object.entries(t[1])) visit(v,path ? path+"."+k : k,depth+1);
    }
  }
  visit(type,"",0);
  requireThat(found.size>0,"Empty record");
  return found;
}

export function project(schema,terms,shape,prefix) {
  const fields = new Map();
  for (const [key,type] of Object.entries(shape)) if (label(key).startsWith(prefix+".")) {
    const path = key.split(".").slice(prefix.split(".").length).join(".");
    const name = label(path);
    requireThat(!fields.has(name) && schema.get(name)===type && typeof terms[key]==="string",
      "Missing or ambiguous record field "+name);
    fields.set(name,{path,type,term:terms[key]});
  }
  requireThat(fields.size===schema.size,"Incomplete record at "+prefix);
  return fields;
}
