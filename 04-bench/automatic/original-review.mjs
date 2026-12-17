// Use the same input as a person with the CLI. The runner histories in
// observed.json stay outside each application directory. Nothing from
// those histories or the owner-side checks enters a review.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const [action,dir] = process.argv.slice(2);
assert.ok(["single","pair","recover","owner"].includes(action) && dir,
  "Use node 04-bench/automatic/original-review.mjs single|pair|recover|owner PROGRAMS");
const where = resolve(dir);
const file = id => join(where,id,"main.gamma");
const comparisons = {timer:"keep-timer",request:"keep-request",idle:"stay-idle",
  refused:"publish",reset:"payout",amount:"payout",cutoff:"payout"};
const ids = action==="pair" ? Object.keys(comparisons) : [...new Set(Object.values(comparisons).concat(Object.keys(comparisons)))];
const root = join(where,action);
mkdirSync(root);

if (action==="owner") owner();
else for (const id of ids) {
  const first = comparisons[id], output = join(root,id);
  const args = ["review"];
  if (action==="pair") args.push(file(first));
  args.push("main.gamma","--brief","--out",output);
  if (action==="recover") {
    args.push("--recover");
    if (id==="publish" || id==="refused") args.push("--peer",join(where,"worker/indexer.gamma"));
  }
  const result = spawnSync(bin,args,{cwd:join(where,id),encoding:"utf8",timeout:240000});
  assert.ifError(result.error);
  const text = result.stdout;
  assert.ok(text,id+" "+result.stderr);
  const r = JSON.parse(readFileSync(join(output,"report.json")));
  writeFileSync(join(output,"brief.txt"),text);
  console.log(id,r.status,r.evidence.recovery?.status ?? "-");
  assert.equal(r.status,action==="pair" ? "changed" : "analyzed",id+" "+text);
  assert.equal(result.status,action==="pair" ? 1 : 0,result.stderr+text);
  if (action!=="pair") requireExample(id,r,text);
}

function requireExample(id,r,text) {
  const e = r.evidence, s = e.currentExecutions;
  assert.equal(e.current.automatic.omittedContractItems,0);
  assert.equal(e.current.automatic.omittedRuntimeRules,0);
  assert.equal(s.status,"sampled");
  if (action==="recover") assert.equal(e.recovery.status,"sampled");
  if (id==="timer" || id==="keep-timer") {
    const [alarm] = e.currentRenewals.timers;
    if (id==="timer") {
      assert.equal(alarm.status,"renewable");
      assert.deepEqual([alarm.sample.start.dueAtMs,...alarm.sample.moves.map(m=>m.dueAtMs)],[30,45,60]);
      assert.equal(alarm.repeat.periodMs,15);
      assert.match(text,/Reset.*15ms.*Elapsed/);
      assert.match(text,/Elapsed first → finished in Done. Reset first → still in Waiting/);
    } else {
      assert.equal(alarm.status,"fixed");
      assert.equal(alarm.keptBy[0].event,"Reset");
      assert.match(text,/Reset leaves an active Elapsed due at the same time/);
      assert.doesNotMatch(text,/keep moving/);
    }
  } else if (id==="request" || id==="keep-request") {
    const [row] = s.restartReads.rows, replace = id==="request";
    assert.equal(row.law.change,replace?"replaced":"kept");
    assert.deepEqual(row.rounds.flatMap(t=>t.late.map(c=>c.attemptId)),replace?[1,2,3]:[]);
    assert.equal(row.current.event.attemptId,replace?4:1);
    assert.match(text,replace?/3 on-time replies to retired requests had no effect/:/original Ok reached Done/);
  } else if (id==="idle" || id==="stay-idle") {
    const [row] = s.liveWork.callerExits.rows;
    if (id==="idle") {
      const {completion:c} = row.exit;
      assert.equal(c.all,true);
      assert.deepEqual([c.trigger,c.to,c.elapsedMs],["Begin","Done",1000]);
      assert.match(text,/Begin in Idle enters Busy/);
      assert.match(text,/Done after 1s/);
    } else {
      assert.equal(row.exit,undefined);
      assert.deepEqual(row.closed.proof.expected,["sat","unsat"]);
      assert.match(text,/SQLite reached Idle with no work pending. No series of calls can leave/);
    }
  } else if (id==="publish" || id==="refused") {
    const [rule] = s.replyDecisions.rows.filter(x=>x.event==="Catalog.publish::Decided");
    assert.equal(rule.status,"proved");
    const expected = id==="publish"?["Conflict","Published"]:["Published","Conflict"];
    assert.deepEqual(rule.cells.map(c=>[c.bits[0],c.variant]),[[false,expected[0]],[true,expected[1]]]);
    assert.ok(text.includes("accepted=false → "+expected[0]+", accepted=true → "+expected[1]));
  } else {
    const days = id==="cutoff" ? 8 : 6, reset = id==="reset";
    const w = e.currentCutoffs.windows.rows.find(x=>x.operation==="Bank.bank_payout");
    assert.equal(w.status,"proved");
    assert.equal(w.offsetMs,days*86_400_000);
    assert.equal(w.example.safeUntilMs-w.example.atMs,w.offsetMs);
    assert.ok(text.includes(days+"d after the first queueing decision"));
    const row = e.afterRead.retryCounts.rows.find(x=>x.operation===w.operation);
    assert.equal(row.limit,5);
    assert.equal(row.counts,!reset);
    assert.deepEqual(row.sample.values,reset?[1,1,1,1,1]:[1,2,3,4,5]);
    assert.equal(row.sample.writes.length,reset?6:5);
    assert.match(text,reset?/6 sends in 75s.*attempts < 5/:/At most 5 queued per fresh run/);
    const bound=e.currentCutoffs.elapsed.rows.find(x=>x.operation===w.operation);
    assert.deepEqual([bound.offsetMs,bound.spacingMs,bound.inclusive,bound.upperBound],
      [w.offsetMs,5000,false,days*17280]);
    if (reset) assert.match(text,/At most 103,680 queued.*5s apart.*clocks never go back.*timers never fire early/);
    else assert.doesNotMatch(text,/At most (103,680|138,240) queued/);
    if (id==="amount") {
      const cases=e.currentExchanges.rows.filter(r=>r.operation===w.operation && r.request==="Checks.run_compliance");
      assert.ok(cases.flatMap(r=>[r.example,...(r.pairs??[]).flatMap(p=>[p.before,p.after])])
        .some(run=>run?.request && run.write && run.request.payload.req===run.write.payload.token.req &&
          run.request.payload.amount===1 && run.write.payload.amount===100));
      assert.match(text,/Checks.run_compliance.amount = 1, then Bank.bank_payout.amount = 100/);
      const rule=e.currentExchanges.requestConditions.rows.find(r=>r.request.operation==="Checks.run_compliance" &&
        r.write.operation===w.operation && r.write.field==="amount");
      assert.deepEqual(rule.whenDifferent,{a:"start.amount",op:"!=",b:1});
      assert.equal(rule.write.lines.length,2);
      assert.match(text,/amount differs exactly when start.amount != 1\./);
    } else {
      assert.doesNotMatch(text,/Checks.run_compliance.amount = 1, then Bank.bank_payout.amount = 100/);
      assert.doesNotMatch(text,/amount differs exactly when/);
    }
  }
}

// Use the owner's chosen rule in a separate invocation. A bounded pass
// for the policy alone must not stand in for the required additional check.
function owner() {
  const bench = resolve(import.meta.dirname,"..");
  const payment = ["--policy",join(bench,"exp2-payout/payout.policy")];
  const publish = ["--policy",join(bench,"exp5-publish/publish.policy")];
  const count = join(root,"count.policy");
  writeFileSync(count,"contract {\n  invariant payment_limit: always (sent(Bank.bank_payout) <= 5)\n"+
    "  witness fifth_payment_request: sent(Bank.bank_payout) == 5\n}\n");
  function requireRule(id,suffix,args,expected) {
    const output = join(root,id+"-"+suffix);
    const result = spawnSync(bin,["verify","main.gamma",...args,"--json","--out",output],
      {cwd:join(where,"declared",id),encoding:"utf8",timeout:240000,maxBuffer:32<<20});
    assert.ifError(result.error);
    assert.equal(result.status,expected ? 1 : 0,result.stderr+result.stdout.slice(0,400));
    const r = JSON.parse(readFileSync(join(output,"report.json")));
    if (!expected) assert.equal(r.status,"bounded");
    else if (expected.startsWith("E0")) {
      assert.equal(r.status,"unverified");
      assert.equal(r.diagnostics[0].code,expected);
    } else {
      assert.equal(r.status,"counterexample");
      assert.ok(r.claims.some(c=>c.status==="violated" && c.name===expected),id+" "+expected);
      assert.ok(r.trace.length);
    }
    console.log(id,suffix,r.status,expected??"");
  }
  function compare(id,suffix,args,expected) {
    requireRule(comparisons[id],suffix,args);
    requireRule(id,suffix,args,expected);
  }
  compare("timer","live",[],"Live_eventually");
  compare("request","live",[],"Live_settles");
  compare("idle","live",[],"Live_test");
  compare("refused","inline",[]);
  compare("refused","policy",publish,"Inv_publication_lost");
  compare("reset","count",["--policy",count],"Inv_payment_limit");
  compare("reset","policy",payment,"Inv_prior_result_open");
  requireRule("amount","policy",payment);
  requireRule("cutoff","policy",payment);
  compare("amount","send",[...payment,"--require","Send_compliance_order"],"E0825");
  compare("cutoff","window",[...payment,"--fixed-window","Bank.bank_payout=6d"],"E0822");
}
