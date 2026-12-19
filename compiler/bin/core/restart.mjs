// Each cut supplies a complete SQLite backup and the actual inputs
// following it. First show the earlier program can continue unchanged.
// The candidate never selects a more convenient reply or a new prefix.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { difference } from "./compare.mjs";
import { observable,saved } from "./saved.mjs";

const digest = value=>hash(JSON.stringify(value));

function unchanged(a,b,where) {
  requireThat(same(a,b),"Changed "+(difference(a,b,where) ?? where));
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

export async function continuations(dir,cuts,earlier,candidate) {
  requireThat(cuts.length,"Empty release history");
  const rows = [], observations = {};
  function index(read) {
    const id = digest(read);
    observations[id] = read;
    return id;
  }
  for (const [i,{image}] of cuts.entries()) {
    const control = await resume(dir,cuts,i,earlier);
    const next = control.error ? undefined : await resume(dir,cuts,i,candidate,control);
    const error = control.error ?? next?.error;
    const row = {after:i+1,suffix:cuts.length-i-1,status:control.error ? "open" : error ? "changed" : "matched",
      before:digest(image),control:control.path.map(index),candidate:next?.path.map(index),
      reopened:!!(control.reopened && next?.reopened)};
    if (error) row.error = error;
    rows.push(row);
  }
  return {history:cuts.map(({action,image})=>({action,image})),observations,rows};
}
