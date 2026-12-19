// Each cut supplies a complete SQLite backup and the actual inputs
// following it. First show the earlier program can continue unchanged.
// The candidate never selects a more convenient reply or a new prefix.
import { copyFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { difference } from "./compare.mjs";
import { observable,saved } from "./saved.mjs";

const digest = value=>hash(JSON.stringify(value));

// Report the first changed wire field, never its value. The original
// byte comparison remains authoritative even when the JSON parses alike.
function location(a,b,where) {
  const key = difference(a,b,where);
  const owner = key?.match(/\.owners\[(\d+)\]\./);
  if (owner) {
    const x = a.owners[owner[1]]?.tag, y = b.owners[owner[1]]?.tag;
    const event = a.effects?.steps?.at(-1)?.event;
    if (x && y && x !== y)
      return where+(event ? " · "+event : "")+" · "+x+" → "+y;
  }
  const hit = key?.match(/\.commands\[(\d+)\]\.(\w+)$/);
  if (hit) {
    const x = a.commands?.[hit[1]], y = b.commands?.[hit[1]];
    if (x?.kind && x.kind === y?.kind && x.attempt_id === y.attempt_id) {
      const field = hit[2] === "payload_json" ?
        difference(JSON.parse(x.payload_json),JSON.parse(y.payload_json),"payload") : hit[2];
      if (field) return where+" · "+x.kind+" attempt "+x.attempt_id+" · "+field;
    }
  }
  return key ?? where;
}

export function unchanged(a,b,where) {
  if (!same(a,b)) throw new Error("Changed "+location(a,b,where));
}

// Startup through the service is deliberately separate from scheduled
// execution. Each branch has the same clock and receives identical inputs.
async function again(file,branch) {
  const reads = await branch.open(file);
  const image = saved(file);
  const view = observable(image,branch.programs,branch.previous);
  if (reads) for (const {id,view:expected} of view.owners.filter(o=>o.machine === image.binding.task)) {
    requireThat(reads.has(id),"Missing public ticket "+id);
    unchanged(expected,reads.get(id),"service view for "+id);
  }
  return {image,view};
}

async function resume(dir,cuts,index,branch,control) {
  const seed = cuts[index], file = join(dir,(control ? "candidate-" : "control-")+index+".db");
  copyFileSync(seed.file,file);
  const path = [];
  let stage = "open", at = index, runner;
  try {
    const start = await again(file,branch);
    if (!control) unchanged(seed.image,start.image,"old database on reopen");
    for (;;) {
      const {image,view} = at === index ? start : read();
      path.push({image,view});
      if (control) unchanged(control.path[at-index].view,view,"after input "+(at+1));
      else if (at !== index) {
        // Every actual claim in this suffix belongs to the new boot.
        // Other boot IDs, including earlier settled ones, must survive.
        const expected = structuredClone(cuts[at].image);
        for (const {action:{claim}} of cuts.slice(index+1,at+1)) if (claim) {
          const row = expected.commands.find(c=>c.instance_id === claim.instanceId && c.attempt_id === claim.attemptId);
          requireThat(row?.claim_gen === claim.claimGen,"Missing original claim");
          row.boot_id = "resumed";
        }
        unchanged(expected,image,"earlier continuation after input "+(at+1));
      }
      if (++at === cuts.length) break;
      stage = "continue";
      runner ??= branch.drive(file,seed.action.now);
      await runner.apply(cuts[at].action);
    }
    runner?.close();
    runner = undefined;
    stage = "reopen";
    at = cuts.length-1;
    const end = await again(file,branch);
    unchanged(path.at(-1).image,end.image,"database on second open");
    return {path,reopened:true};
  } catch (error) {
    return {path,error:{stage,at:at+1,reason:error.message.slice(0,256)}};
  } finally { runner?.close(); }

  function read() {
    const image = saved(file);
    return {image,view:observable(image,branch.programs,branch.previous)};
  }
}

// Keep the raw observations once across the forks. Only a successful
// earlier control can turn a discrepancy into an observed change.
export async function compareRestarts(plans,run) {
  const rows = [], observations = {};
  function index(read) {
    const id = digest(read);
    observations[id] = read;
    return id;
  }
  for (const [i,plan] of plans.entries()) {
    const control = await run(plan,i);
    const gap = r=>r.error ?? (r.path.length !== plan.length ? {reason:"Missing restart observation"} :
      !r.reopened ? {reason:"Missing reopen"} : undefined);
    const failed = gap(control);
    const next = failed ? undefined : await run(plan,i,control);
    const error = failed ?? gap(next);
    const status = next?.error && !next.inconclusive ? "changed" : error ? "open" : "matched";
    const row = {...plan.summary,status,
      before:digest(plan.image),control:control.path.map(index),candidate:next?.path.map(index),
      reopened:!!(control.reopened && next?.reopened)};
    if (error) row.error = error;
    if (next?.followUp) {
      const {data,...note} = next.followUp;
      row.followUp = {...note,...(data && {observation:index(data)})};
    }
    rows.push(row);
  }
  return {observations,rows};
}

export async function continuations(dir,cuts,earlier,candidate) {
  requireThat(cuts.length,"Empty release history");
  const plans = cuts.map(({image},i)=>({image,length:cuts.length-i,summary:{after:i+1,suffix:cuts.length-i-1}}));
  const checked = await compareRestarts(plans,(_,i,control)=>
    resume(dir,cuts,i,control ? candidate : earlier,control));
  return {history:cuts.map(({action,image})=>({action,image})),...checked};
}

export function archiveRestarts(runs,scope,out,summarize) {
  const bytes = JSON.stringify(runs,null,2)+"\n";
  if (out) writeFileSync(join(out,"restarts.json"),bytes,{flag:"wx"});
  return {file:"restarts.json",digest:hash(bytes),scope,
    samples:runs.map(({history,observations,rows,...r})=>({...r,
      ...(rows && {cuts:rows.map(summarize)})}))};
}

// A missing prefix or a failure to reproduce the earlier program
// never counts as agreement. Preserve an actual discrepancy even if
// another point was inconclusive.
export function sampledCheck(id,selected,missing,describe) {
  const failed = selected.find(c=>c.status === "changed") ??
    selected.find(c=>c.status !== "matched" || !c.reopened);
  const status = failed?.status === "changed" ? "changed" :
    failed || missing || !selected.length ? "open" : "matched";
  const detail = failed ? describe(failed)+" · "+(failed.error?.reason ?? "Missing reopen") : missing;
  return {id:"upgrade/"+id,kind:"sample",status,count:selected.length,
    ...(status !== "matched" && {reason:detail ?? "No matching restart point"})};
}
