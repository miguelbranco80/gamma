import {histories} from "./histories.mjs";

// Each override is [row starting at one, attempted target, terminal view].
// Null means no command. Unlisted entries follow the original hand-written cases.
export const overrides={
  base:[],
  b1:[[3,null,"Recorded"],[4,null,"Recorded"]],
  b2:[[6,6,"Recorded"]],
  b3:[],
  b4:[[4,12,"Recorded"],[5,12,"Recorded"],[8,13,"Recorded"]],
  b5:[[1,18,"Check"],[5,3,"Check"],[7,7,"Recorded"],[8,4,"Check"],[9,10,"Check"]],
  b6:[[1,12,"Stopped"],[5,0,"Stopped"],[7,3,"Stopped"],[8,0,"Stopped"],[9,5,"Stopped"]]
};

export function expected(name,index) {
  const spec=overrides[name].find(([row])=>row===index+1);
  return spec?spec.slice(1):histories[index].slice(-2);
}

// Distinct owner rules visibly broken on the frozen histories.
// No command is a failure of queueing. It gives no counterexample to an
// implication conditional on a command or on its positive response.
export const failures={
  base:[],b1:["queue"],b2:["receipt"],b3:[],b4:["source"],b5:["receipt"],b6:["busy"]
};
