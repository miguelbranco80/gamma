// A typed counterexample to a migration is not a saved checkpoint.
// Generate inputs for the *old* machine, then reopen two copies of its
// actual database. Never install a solver-provided state or context.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { delta } from "./compare.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat, same } from "./load.mjs";
import { migrationInputs } from "./migration-targets.mjs";
import { inputsFor, valid, fault } from "./source-inputs.mjs";
import { prefixLimits } from "./source-prefix.mjs";
import { ExtraCall, NoPartial, nextClaim, program, session } from "./upgrade-store.mjs";
import { compareCopies, continueAfter, defaults, writeCheckpoint } from "./upgrade.mjs";
import { ContractError } from "../../../runtime/src/index.ts";

const bounds = { ...defaults, ...prefixLimits, suffixDepth:3, continuations:12,
  questions:4, literals:128, decisions:192, checkpoints:12, startMs:"symbolic", preferSmallStart:true };
const rejected = e => e instanceof ContractError || e instanceof ExtraCall || fault(e);

// A caller may submit ordinary events. For everything else, the real
// runner must supply the timer or claim the intended pending request.
function action(p,frame,input,gaps,last) {
  const { event,atMs } = input;
  if (!event || p.machine.inputs.events.has(event.kind)) return input;
  if (event.timerId) return { atMs,pump:true,replies:[] };
  const [op,tag] = event.kind.split("::");
  const cmd = frame.pending.find(c => c.kind === op && c.attemptId === event.attemptId);
  if (cmd?.status !== "Pending" || ["UncertainCrash","TimedOut","Expired"].includes(tag)) {
    gaps.add("Need a pending request and an ordinary reply");
    return;
  }
  const reply = event.payload === undefined ? { tag } : { tag,value:event.payload };
  if (frame.pending.length === 1) return { atMs,pump:true,replies:[reply] };
  // Stop immediately after this answer. A later old decision would
  // require a different model of the outstanding adapter and its clock.
  if (last && frame.pending.length === 2 && !frame.timers.some(t => t.due <= atMs) &&
      frame.pending.every(c => c.status === "Pending" && (c.safeUntilMs === null || atMs < c.safeUntilMs))) {
    const other = frame.pending.find(c => c !== cmd);
    return { atMs,partial:{ settled:nextClaim(cmd),reply,outstanding:nextClaim(other) } };
  }
  gaps.add("Need one request or a final ordinary reply from a pair");
}

async function attempt(p,prefix,input,step,gaps) {
  const run = session(p,":memory:",undefined,gaps);
  try {
    for (const a of prefix) await run.apply(a);
    await run.apply(input);
    if (input.pump && run.calls().length !== input.replies.length) return;
    const { state } = run.privateState();
    if (state.tag !== step.to) return;
    const { pending,timers } = run.snapshot([]);
    const context = p.machine.extractContext((prefix[0] ?? input).init);
    return { state,context,pending,now:input.atMs,timers:timers.map(t => ({name:t.name,due:t.dueAtMs})) };
  } catch (e) {
    if (e instanceof NoPartial) { gaps.add(e.message); return; }
    if (!rejected(e)) throw e;
    gaps.add("Old execution rejected a proposed input");
  } finally { run.close(); }
}

function effect([old,next],{ state,context }) {
  try {
    const after = next.machine.migrate(old.info.version,state,context);
    next.machine.protocol.state(next.info.version,after);
    return delta(state,after,"state");
  } catch (e) {
    if (!fault(e)) throw e;
    return { error:e.name,message:e.message };
  }
}

async function explore(dir,pair,report,gaps,proposal,seen) {
  const [old] = pair, { steps,target,digest } = proposal, { explored:x } = report;
  async function checkpoint(frame,prefix) {
    const migration = effect(pair,frame);
    if (!migration) { gaps.add("No migration difference on the reached payload"); return; }
    const id = JSON.stringify(prefix);
    if (seen.has(id)) return;
    seen.add(id);
    const seed = join(dir,++x.checkpoints + ".sqlite");
    await writeCheckpoint(old,seed,prefix,gaps);
    const until = Math.min(Number.MAX_SAFE_INTEGER,prefix[0].atMs + bounds.elapsedMs);
    const limits = { ...bounds,elapsedMs:until };
    const inspect = suffix => compareCopies(dir,seed,pair,frame.now,suffix,limits,gaps);
    const open = await inspect([]);
    requireThat(same(open.state.state,frame.state),"Checkpoint differs from proposed execution");
    const evidence = { target,queryDigest:digest,prefix,state:frame.state,migration };
    if (open.change) return { ...evidence, ...open.change };
    // A changed private value with the same observations is still open.
    report.privateExample ??= evidence;
    const todo = open.actions.map(a => [a]);
    for (let j=0; j<todo.length; j++) {
      if (j >= bounds.continuations) { gaps.add("continuations"); break; }
      x.continuations++;
      let branch;
      try { branch = await inspect(todo[j]); }
      catch (e) {
        if (!rejected(e)) throw e;
        gaps.add("Old continuation rejected");
        continue;
      }
      if (branch.change) return { ...evidence, ...branch.change };
      continueAfter(todo,j,branch,limits,gaps);
    }
  }
  async function visit(frame,prefix) {
    const step = steps[prefix.length];
    const candidates = inputsFor(old,step,frame,gaps);
    if (!candidates.length) gaps.add("No matching input");
    for (const input of candidates) {
      if (x.decisions >= bounds.decisions || x.checkpoints >= bounds.checkpoints) return;
      x.decisions++;
      const start = prefix[0]?.atMs ?? input.atMs;
      if (!Number.isSafeInteger(input.atMs) || input.atMs < 0 ||
          input.atMs - start > bounds.elapsedMs || !valid(old,input)) continue;
      const move = action(old,frame,input,gaps,prefix.length + 1 === steps.length);
      if (!move) continue;
      const next = await attempt(old,prefix,move,{ to:step.to ?? target.state },gaps);
      if (!next) continue;
      const path = [...prefix,move];
      const found = path.length === steps.length ? await checkpoint(next,path) : await visit(next,path);
      if (found) return found;
    }
  }
  return visit(undefined,[]);
}

export async function migrationHistory(compiler,files,e) {
  const { proof,upgrade } = e;
  if (!upgrade || upgrade.change || e.compatibility?.status !== "compatible" ||
      !proof?.migration?.obligations?.some(o => o.status === "model" && o.example?.replayed)) return;
  const report = { status:"unverified", bounds, questions:[],
    explored:{ decisions:0,checkpoints:0,continuations:0 },
    scope:"Reach a changed migration through an old SQLite history. Compare old views, terminal results, active work and selected continuations after reopening.",
    limits:"A private change may be invisible. One instance, no local peer. Selected inputs and times, single pending requests or one ordinary reply from a pair just before restart. No proof of reachability or equivalence from a miss." };
  const gaps = new Set(), seen = new Set();
  let dir;
  try {
    const plan = inductionPlan(compiler,files[0],proof.before.digest);
    const load = async (file,i) => {
      const meta = await program(compiler,file);
      const key = i ? "after" : "before";
      requireThat(!meta.machine.local && meta.info.digest === proof[key].digest &&
        meta.info.digest === upgrade[key]?.digest, "Stale or unsupported migration inputs");
      return program(compiler,file,meta);
    };
    const pair = await Promise.all(files.map(load));
    dir = mkdtempSync(join(tmpdir(),"gamma-migration-targets-"));
    for (const proposal of migrationInputs(compiler,files,proof,plan,report,gaps)) {
      const found = await explore(dir,pair,report,gaps,proposal,seen);
      if (found) {
        // Use fresh ordinary builds, a new old instance, and exactly the
        // same continuation. Confirmation never chooses a replacement.
        const plain = await Promise.all(files.map(load));
        const seed = join(dir,"confirm.sqlite");
        await writeCheckpoint(plain[0],seed,found.prefix,gaps);
        const at = found.prefix.at(-1).atMs;
        const confirm = async suffix => compareCopies(dir,seed,plain,at,suffix,bounds,gaps,true);
        const open = await confirm([]);
        const repeated = found.suffix.length ? await confirm(found.suffix) : open;
        const { kind,path,before,after,operation,suffix } = found;
        requireThat(same(found.state,open.state.state) && same(repeated.change,
          { kind,path,before,after,...(operation && {operation}),suffix }),"Upgrade result did not replay");
        report.change = { ...found,replayed:true };
        delete report.privateExample;
        break;
      }
      const x = report.explored;
      if (x.decisions >= bounds.decisions || x.checkpoints >= bounds.checkpoints) {
        gaps.add("execution budget"); break;
      }
    }
    report.status = report.change ? "changed" : report.privateExample ? "private-only" : "unreplayed";
  } catch (err) { report.error = err.message.slice(0,240); }
  finally { if (dir) rmSync(dir,{ recursive:true,force:true }); }
  return { ...report,gaps:[...gaps] };
}
