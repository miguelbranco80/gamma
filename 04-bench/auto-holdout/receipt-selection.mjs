// The archived timeout samples supply only prefixes for fresh SQLite runs.
import assert from "node:assert/strict";
import {hash,methodOf,same} from "../../compiler/bin/model/load.mjs";
import {receiptPaths} from "../../compiler/bin/model/receipt-paths.mjs";
import {answer,change} from "../../compiler/bin/model/receipt-run.mjs";

export function receiptRows(report,digest) {
  if (!digest || report?.status!=="sampled" || report.program?.digest!==digest) return [];
  return report.samples.filter(s=>s.control && s.difference).map(s=>{
    const {control:c,write:w}=s, payload=x=>x.direct.history.inputs[0].event.payload;
    assert.deepEqual(s.start.calls.at(-1),w);
    assert.deepEqual(s.direct.history.records,[{method:methodOf(w.kind),payload:w.payload}]);
    for (const x of [s,c]) {
      const a=x.direct.history, b=x.recovered.history, [lost,found]=b.inputs;
      assert.deepEqual([a.reboots,b.reboots,lost.event.kind],[[],[],w.kind+"::TimedOut"]);
      assert.deepEqual([a.inputs[0].atMs,lost.atMs,found.atMs],[w.atMs,w.atMs+w.timeoutMs,w.atMs+w.timeoutMs]);
      assert.deepEqual([a.records,b.records,b.read],[s.direct.history.records,s.direct.history.records,s.recovered.history.read]);
      assert.deepEqual(payload(x),found.event.payload);
    }
    assert.deepEqual(change(payload(s),payload(c),true),c.field);
    assert.deepEqual(change(answer(s.direct.ending),answer(s.recovered.ending)),s.difference);
    assert.deepEqual(["direct","recovered"].filter(k=>!same(answer(s[k].ending),answer(c[k].ending))),[c.changed]);
    return w.kind+" and "+s.recovered.history.read.kind+" after timeout · changing only "+
      (c.field.path.join(".")||"the payload")+" changed only the "+c.changed+" answer.";
  });
}

export async function receiptContrast(compiler,file,digest,e) {
  const archived=e.receiptPaths;
  if (archived?.status!=="sampled") return;
  assert.equal(archived.program.digest,digest);
  const groups=new Map(archived.samples.map(({start},i)=>[i,[start.inputs]]));
  const fresh=await receiptPaths(compiler,file,digest,{groups,gaps:[]},e.afterLoss);
  assert.equal(fresh.status,"sampled",file+" · "+fresh.error);
  const rows=receiptRows(fresh,digest);
  const evidence=hash(JSON.stringify([digest,rows]));
  return {status:rows.length?"sampled":"open",digest,rows,evidence};
}

export function receiptContrastLines(r,digest) {
  return digest && r?.digest===digest && r.status==="sampled" && r.evidence===hash(JSON.stringify([digest,r.rows])) ? r.rows : [];
}
