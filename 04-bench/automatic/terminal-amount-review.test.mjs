import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {checkedReceiptViews} from "../../compiler/bin/model/receipt-views.mjs";
import {terminalAmountLines} from "../../compiler/bin/model/terminal-amount-text.mjs";
import {checkedAmounts} from "../../compiler/bin/model/terminal-amounts.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";
import {display,recovered} from "./terminal-amount-cases.mjs";

for (const [source,name] of [[display,"both routes"],[recovered,"lookup only"]])
  test("one-file review follows the count through "+name,t=>{
    const {dir}=fixture(t,source);
    assert.deepEqual(readdirSync(dir),["only.gamma"]);
    assert.doesNotMatch(source,/^\s*contract\b/m);
    const text=execFileSync(gamma,["review","only.gamma","--out","report","--brief"],
      {cwd:dir,timeout:180000,encoding:"utf8"});
    const out=join(dir,"report"),current=join(out,"current");
    const report=JSON.parse(readFileSync(join(out,"report.json")));
    const e=report.evidence;
    assert.equal(report.status,"analyzed");
    assert.equal(e.terminalAmounts?.status,"analyzed",e.terminalAmounts?.error);
    const rows=checkedReceiptViews(e,current);
    assert.ok(rows.length,e.receiptViews?.error??JSON.stringify(e.receiptViews?.gaps));
    for (const row of rows) {
      rerunProof(row,current,row.proof.expected);
      assert.equal(row.all,source===display?"equal":"open");
      assert.deepEqual(row.outcomes.map(x=>[x.path,x.relation]),[
        ["v1.stage","equal"],["v1.birds",row.all],["v1.accession","equal"]
      ]);
    }
    const [proof]=checkedAmounts(e,current);
    rerunProof(proof,current,proof.proof.expected);
    const [all,direct,read]=proof.rows[0].groups;
    assert.equal(direct.event,"Atlas.submit::Accepted");
    assert.equal(read.event,"Atlas.find::Found");
    const less={shift:"-1",floor:0};
    assert.deepEqual(read.proved.formula,less);
    const full=terminalAmountLines(e,out).join("\n");
    assert.match(full,/99 after reopening|99 directly and after reopening/);
    assert.ok(text.trim().split("\n").every(x=>x.length<=128));
    if (source===display) {
      assert.match(text,/Proved · Fresh run, successful read in Published .*one earlier queue/);
      assert.deepEqual(all.proved.formula,less);
      assert.deepEqual(direct.proved.formula,less);
      assert.match(text,/Atlas\.submit\.entry\.birds was 100\. v1\.birds\.value was 99 directly and after timeout\./);
      assert.match(text,/v1\.birds\.value = max\(0, Atlas\.submit\.entry\.birds − 1\)/);
    } else {
      assert.deepEqual(all.proved,{below:false,above:true});
      assert.deepEqual(direct.proved.formula,{shift:"0"});
      assert.match(text,/was 100 directly and 99 after lookup/);
      assert.match(full,/On Atlas\.find::Found, Published requires one earlier Atlas\.submit queue\./);
    }
    writeFileSync(join(current,proof.proof.file),"(check-sat)");
    assert.deepEqual(terminalAmountLines(e,out),[]);
    assert.doesNotMatch(brief(report,out),/requires one earlier Atlas\.submit queue|successful read in Published|was 99 directly and after/);
  });
