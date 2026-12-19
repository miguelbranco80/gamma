// Record a caller at its own commit boundaries. Flush changes the batch
// assignment without changing the caller. The independent queue reader
// checks assignment and head order across those outer transactions.
import { requireThat,same } from "../model/load.mjs";
import { snapshot } from "./replay.mjs";

function cut(runner,id) {
  const image = runner.checkpoint();
  const local = image.tickets.filter(t=>t.route[0] === id).map(({batch,...t})=>t);
  return {...snapshot(runner.store,id),local};
}

export function callerRecorder() {
  const runs = new Map();
  let observed = 0;
  function commit(runner,id,atMs,{init,route}={}) {
    if (init) {
      requireThat(!runs.has(id),"Repeated caller");
      runs.set(id,{id,history:[],checkpoints:[]});
    }
    const {history,checkpoints} = runs.get(id);
    const current = cut(runner,id);
    const issued = current.commands.length-(checkpoints.at(-1)?.commands.length ?? 0);
    const {event,entered} = init ? {entered:true} : runner.callerSteps[observed++];
    requireThat(observed === runner.callerSteps.length,"Unobserved caller decision");
    const input = init ? {init} : route ? {event,route} : event.attemptId ? {event,adapter:true} : {event};
    history.push({input:{atMs,...input},state:current.current.state.tag,issued,entered});
    checkpoints.push(current);
  }
  function reopen(runner) {
    return [...runs.values()].map(run=>{
      const end = run.checkpoints.at(-1);
      requireThat(same(cut(runner,run.id),end),"Caller history changed at restart");
      return {...run,commands:end.commands,state:end.current.state,reopened:true,result:"committed"};
    });
  }
  return {commit,reopen};
}

const unanswered = row=>!Object.hasOwn(row,"answer");

// Re-read the publication independently of the scheduler. In particular
// two callers with the same value can never exchange their routes.
export function checkWait(port,id,cut,previous,input) {
  const before = previous?.local ?? [], rows = cut.local;
  const posted = rows.length-before.length;
  const prior = before.filter(unanswered), waiting = rows.filter(unanswered);
  if (posted < 0 || posted > 1 || waiting.length > 1) return "local ticket count";
  const resume = port.tags.some(t=>input.event?.kind === port.operation+"::"+t);
  if (resume !== !!input.route || resume && (prior.length !== 1 ||
    !same(prior[0].route,input.route))) return "local answer route";
  for (const [i,t] of before.entries()) {
    const expected = resume && t === prior[0] ? {...t,answer:input.event.payload} : t;
    if (!same(expected,rows[i])) return "local publication";
  }
  if (posted) {
    const row = rows.at(-1), [owner,attempt] = row.route;
    if (owner !== id || !Number.isSafeInteger(attempt) || attempt <= 0 || row.operation !== port.operation ||
      !unanswered(row) || before.some(r=>r.route[1] === attempt) ||
      cut.commands.some(c=>c.attemptId === attempt)) return "local ticket identity";
  }
  if (waiting.length && waiting[0].wait !== cut.current.state.tag) return "local wait state";
}

export function waitObservation(cut,previous) {
  if (cut.local) return {waiting:cut.local.some(unanswered),posted:cut.local.length-(previous?.local.length ?? 0)};
  return {};
}
