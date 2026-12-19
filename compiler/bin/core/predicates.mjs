// Translate a solver interpretation into *closed* expressions over the
// declared fields. Never splice solver output into certification queries.
import { requireThat } from "../model/load.mjs";

function read(text) {
  const tokens = text.match(/[()]|[^\s()]+/g) ?? [];
  requireThat(tokens.length <= 65536,"Interpretation too large");
  let i = 0;
  function next(depth) {
    requireThat(depth < 96 && i < tokens.length,"Truncated or deep interpretation");
    const token = tokens[i++];
    requireThat(token !== ")","Unexpected close");
    if (token !== "(") return token;
    const result = [];
    while (tokens[i] !== ")") result.push(next(depth+1));
    i++;
    return result;
  }
  const root = next(0);
  requireThat(Array.isArray(root) && i === tokens.length,"Expected one interpretation");
  return root;
}

function identifier(name) {
  return typeof name === "string" && /^[A-Za-z_][A-Za-z_!\d]*$/.test(name) && !["true","false"].includes(name);
}

function resultSort(op,args) {
  const all = type=>args.every(x=>x.type === type);
  const n = args.length;
  if (op === "ite" && n === 3 && args[0].type === "Bool" && args[1].type === args[2].type) return args[1].type;
  if (["=","distinct"].includes(op) && n >= 2 && all(args[0].type)) return "Bool";
  if (all("Bool")) {
    if (op === "not" && n === 1 || ["and","or","=>","xor"].includes(op) && n >= 2) return "Bool";
  }
  if (all("Int")) {
    if (["<",">","<=",">="].includes(op) && n >= 2) return "Bool";
    if (op === "-" && n >= 1 || ["+","*"].includes(op) && n >= 2 ||
      ["div","mod"].includes(op) && n === 2) return "Int";
  }
  throw new Error("Unknown or ill-typed predicate operation");
}

function expression(tree,env) {
  if (typeof tree === "string") {
    if (env.has(tree)) return env.get(tree);
    if (["true","false"].includes(tree)) return {type:"Bool",node:tree,size:1};
    requireThat(/^(0|[1-9]\d*)$/.test(tree) && tree.length < 64,"Unexpected constant or free symbol");
    return {type:"Int",node:tree,size:1};
  }
  const [op,...rest] = tree;
  if (op === "let") {
    requireThat(rest.length === 2 && Array.isArray(rest[0]),"Invalid let");
    const scope = new Map(env), used = new Set();
    for (const pair of rest[0]) {
      requireThat(Array.isArray(pair) && pair.length === 2 && identifier(pair[0]) && !used.has(pair[0]),
        "Invalid let binding");
      used.add(pair[0]);
      // SMT let binds in parallel. No sibling is visible in its RHS.
      scope.set(pair[0],expression(pair[1],env));
    }
    return expression(rest[1],scope);
  }
  const args = rest.map(t=>expression(t,env));
  const size = args.reduce((n,a)=>n+a.size,1);
  requireThat(size <= 4096,"Expanded predicate too large");
  return {type:resultSort(op,args),node:[op,...args.map(a=>a.node)],size};
}

export function decode(signatures,source) {
  const names = new Map([...signatures].map(([tag,{name,args}])=>[name,{tag,args}]));
  const predicates = new Map();
  for (const row of read(source)) {
    requireThat(Array.isArray(row) && row.length === 5 && row[0] === "define-fun" &&
      row[3] === "Bool" && names.has(row[1]),"Unexpected relation definition");
    const {tag,args} = names.get(row[1]);
    names.delete(row[1]);
    requireThat(Array.isArray(row[2]) && row[2].length === args.length,"Wrong relation arity");
    const env = new Map();
    for (const [i,formal] of row[2].entries()) {
      const {key,type} = args[i];
      requireThat(Array.isArray(formal) && formal.length === 2 && identifier(formal[0]) &&
        !env.has(formal[0]) && formal[1] === type,"Invalid relation parameter");
      env.set(formal[0],{type,node:{field:key},size:1});
    }
    const {type,node} = expression(row[4],env);
    requireThat(type === "Bool","Expected predicate");
    if (node !== "true") predicates.set(tag,node);
  }
  requireThat(!names.size,"Missing relation definition");
  return predicates;
}

export function instantiate(node,vars) {
  if (Array.isArray(node)) return "("+node[0]+" "+node.slice(1).map(a=>instantiate(a,vars)).join(" ")+")";
  if (typeof node === "string") return node;
  requireThat(Object.hasOwn(vars,node.field),"Missing predicate argument");
  return vars[node.field];
}
