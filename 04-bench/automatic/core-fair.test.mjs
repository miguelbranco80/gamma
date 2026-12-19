import assert from "node:assert/strict";
import test from "node:test";
import { response,validateCycle } from "../../compiler/bin/core/fair.mjs";

function graph(out) {
  return {
    states:out.map(()=>({online:true})),starts:new Set(out.keys()),
    edges:out.map((edges,i)=>[{to:i,action:"Next"},...edges.map(([to,action])=>({to,action}))]),
    weak:action=>action === "Pump" || action === "Publish",
    strong:p=>p.service ? [(_,e)=>e.action === "Publish"] : [],
    responses:()=>[{trigger:()=>true,goal:i=>i === out.length-1}]
  };
}

test("publication possible over and over differs from continuous readiness",()=>{
  const g = graph([[[1,"Pump"],[2,"Publish"]],[[0,"Pump"]],[]]);
  const p = {service:true}, args = [[0,1],0,["Pump","Pump"]];
  assert.equal(response(g,{}).counterexample,true);
  validateCycle(g,{},...args);
  assert.equal(response(g,p).counterexample,false);
  assert.throws(()=>validateCycle(g,p,...args),/Unfair/);
  // Now the loop can stop visiting state zero without answering.
  g.edges[1][1].action = "Optional";
  assert.equal(response(g,p).counterexample,true);
  validateCycle(g,p,[0,1],1,["Pump","Next"]);
  assert.throws(()=>validateCycle(g,p,...args),/Invalid/);
});

test("remove enabling nodes until every remaining strong obligation is settled",()=>{
  const g = graph([[[1,"A"],[3,"B"]],[[0,"B"],[2,"A"]],[[1,"B"]],[]]);
  g.strong = ()=>["A","B"].map(k=>(_,e)=>e.action === k);
  g.weak = ()=>false;
  // Both actions can be taken internally on this tour.
  validateCycle(g,{},[0,1,2,1],0,["A","A","B","B"]);
  // Only state zero can still do B, and only by reaching the goal.
  // Removing it leaves states one and two with no internal A.
  g.edges[1][1].action = "A";
  g.edges[1][2].action = "Optional";
  g.edges[2][1].action = "Optional";
  assert.equal(response(g,{}).counterexample,true); // state two can now stutter
  g.edges[2].push({to:0,action:"A"});
  assert.equal(response(g,{}).counterexample,false);
});

test("compare weak and strong fairness with every possible recurrent set on three nodes",()=>{
  // All nodes are initial. An unanswered cycle is confined to 0 and 1.
  // It can repeat a singleton or go both ways between the two. Evaluate
  // the definitions directly without a component search.
  const kinds = [null,"Optional","Pump","Publish"];
  for (let mask=0;mask < 4**6;mask++) {
    const rows = [[],[],[]];
    let code = mask;
    for (let i=0;i<3;i++) for (let j=0;j<3;j++) if (i !== j) {
      if (code%4) rows[i].push([j,kinds[code%4]]);
      code >>= 2;
    }
    const g = graph(rows);
    for (const service of [false,true]) {
      const bad = [[0],[1],[0,1]].some(region=>{
        const inside = i=>rows[i].filter(([j])=>region.includes(j));
        if (region.length > 1 && region.some(i=>!inside(i).length)) return false;
        for (const k of ["Pump","Publish"]) {
          const ready = i=>rows[i].some(([,a])=>a === k);
          const needed = service && k === "Publish" ? region.some(ready) : region.every(ready);
          if (needed && !region.some(i=>inside(i).some(([,a])=>a === k))) return false;
        }
        return true;
      });
      assert.equal(response(g,{service}).counterexample,bad,JSON.stringify({rows,service}));
    }
  }
});

test("each conjunct needs its own unanswered trigger",()=>{
  const g = graph([[[1,"Pump"]],[[2,"Pump"]],[]]);
  g.responses = ()=>[{trigger:i=>i === 0,goal:i=>i === 1},{trigger:i=>i === 1,goal:i=>i === 0}];
  assert.deepEqual(response(g,{}),{fairStates:3,triggerStates:2,pendingStates:2,counterexample:true});
  validateCycle(g,{},[0,1,2],2,["Pump","Pump","Next"]);
  g.responses = ()=>[{trigger:i=>i === 0,goal:i=>i === 1},{trigger:i=>i === 1,goal:i=>i === 2}];
  assert.equal(response(g,{}).counterexample,false);
  assert.throws(()=>validateCycle(g,{},[0,1,2],2,["Pump","Pump","Next"]),/unanswered/);
});
