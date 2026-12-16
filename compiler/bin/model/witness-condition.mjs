// Evaluate the complete witness on the committed state. First use the
// generated decision for search. The reported answer comes from SQLite.
import { handles } from "./witness-handles.mjs";
import { matches } from "./guided-replay.mjs";
import { requireThat, same, wireKey } from "./load.mjs";

function comparison(left, op, right) {
  requireThat(Number.isSafeInteger(right),"Count outside the safe integer range");
  switch (op) {
    case "==": return left === right;
    case "!=": return left !== right;
    case "<=": return left <= right;
    case ">=": return left >= right;
    case "<": return left < right;
    case ">": return left > right;
    default: throw Error("Unsupported comparison " + op);
  }
}

export function answer(views, path) {
  const [version, ...keys] = path.split(".");
  let value = views[version];
  for (const key of keys) value = value?.[wireKey(key)];
  requireThat(value !== undefined,"Missing declared view field " + path);
  return value;
}

export function evaluate(term, { state, terminal, views, trace, pending, sent, obligations }) {
  // An arrival which stayed in the FIFO does not count as handled.
  const handled = trace.filter(t => t.phase !== "Init" && !t.deferred && !t.ignored);
  const last = name => handled.findLastIndex(t => t.event === name);
  const atoms = [];
  function visit(q) {
    const [op,a,b,c] = q;
    if (op === "not") return !visit(a);
    if (["and","or","implies"].includes(op)) {
      // Retain the observed value of BOTH sides, even for disjunction.
      const left = visit(a), right = visit(b);
      return op === "and" ? left && right : op === "or" ? left || right : !left || right;
    }
    let observed, holds;
    switch (op) {
      case "state": observed = state; holds = state === a; break;
      case "terminal": observed = holds = terminal; break;
      case "view": observed = answer(views,a); holds = same(observed,b); break;
      case "linear":
        requireThat(typeof obligations?.live === "boolean","Missing obligation observation");
        observed = holds = obligations.live;
        break;
      case "holds":
        requireThat(state !== a || typeof obligations?.slots?.[wireKey(b)] === "boolean",
          "Missing obligation slot " + a + "." + b);
        observed = holds = state === a && obligations.slots[wireKey(b)];
        break;
      case "seen": observed = holds = last(a) >= 0; break;
      case "since":
        observed = { last:last(a), reset:last(b) };
        holds = observed.last > observed.reset;
        break;
      case "flag":
        observed = handled.filter(t=>t.event===a).map(t=>{
          const p = t.input?.event?.payload;
          const flag = b === "<payload>" ? p : p?.[wireKey(b)];
          requireThat(typeof flag === "boolean","Missing received Boolean");
          return flag;
        });
        holds = observed.includes(c);
        break;
      case "pending": observed = holds = pending.includes(a); break;
      case "sent":
        observed = sent.filter(s=>s===a).length;
        holds = comparison(observed,b,c);
        break;
      default: throw Error("Unsupported witness term " + op);
    }
    atoms.push({ term:q, observed, holds });
    return holds;
  }
  return { holds:visit(term), atoms };
}

export function endpoints(p, state) {
  const views = Object.fromEntries(Object.entries(p.views).map(([name,read])=>[name,read(state)]));
  return { state:state.tag, terminal:p.machine.terminalTags.has(state.tag), views,
    ...(p.linear && {obligations:handles(p,state)}) };
}

export function modelAnswer(want, p, state) {
  if (want.viewVariant && want.viewVariant !== state.value?.tag) return false;
  const { views } = endpoints(p,state);
  return Object.entries(want.views ?? {}).every(([path,val])=>same(val, answer(views,path)));
}

export function modelStep(want, step) {
  return matches(want,step,step.input);
}
