// The checkout, required questions and assumptions come from CI.
// A saved report has no authority to decide what the next run checks.
import { join } from "node:path";

const cases = [
  {
    id:"payout",name:"Payout",
    file:"04-bench/exp2-payout/payout.gamma",
    options:["--temporal","--lean","--policy","04-bench/exp2-payout/payout.policy",
      "--fixed-window","Bank.bank_payout=6d","--monotone-time"],
    required:["Inv_payment_limit","Reach_fifth_payment_request","peak/Bank.bank_payout/5",
      "issue/Bank.bank_payout/repeat","issue/Bank.bank_payout/sent.key",
      "issue/Bank.bank_payout/sent.amount","send/Bank.bank_payout/authorized_payment",
      "calls/Bank.bank_payout/5","settlements/Bank.bank_payout/5","settlements/Bank.bank_lookup/5",
      "model/Live_settling_eventually_finishes"]
  },
  {
    id:"writer",name:"Writer and caller",
    file:"04-bench/exp4-payments/writer.gamma",
    options:["--temporal","--lean","--joint","--peer","04-bench/exp4-payments/payout-v2.gamma"],
    required:["batch/subject","batch/cursor","batch/reply","caller/Ledger.record/own_receipt",
      "copy/Ledger.record/reply","peer/copy/Ledger.record/return",
      "peak/Storage.write/1","peer/peak/Ledger.record/1","peer/peak/Bank.post/1",
      "calls/Storage.write/1","settlements/Storage.write/1","peer/calls/Bank.post/1","peer/settlements/Bank.post/1",
      "ticket/Storage.watch/repeat","ticket/Storage.watch/sent.batch",
      "ticket/Storage.watch/sent.item.posting","ticket/Storage.watch/sent.item.payment.operation",
      "model/Live_find_receipt","peer/model/Live_resolve_post",
      "joint/flush","joint/Live_resolve_post"]
  },
  {
    id:"upgrade",name:"Payout caller upgrade",
    file:"04-bench/exp4-payments/payout-v2.gamma",
    options:["--peer","04-bench/exp4-payments/writer.gamma","--upgrade-from","04-bench/exp4-payments/payout.gamma"],
    required:["upgrade/schema","upgrade/frames","upgrade/decisions","upgrade/acceptance",
      "upgrade/continuation","upgrade/partial"]
  }
];

export function coreChecks(gate,compiler,out) {
  for (const {id,name,file,options,required} of cases) {
    const args = ["verify",file,"--core",...options,...required.flatMap(n=>["--require",n])];
    const path = join(out,"core-"+id);
    if (gate(name+" verification core",compiler,...args,"--out",path))
      gate(name+" evidence replay",compiler,...args,"--recheck",path);
  }
}
