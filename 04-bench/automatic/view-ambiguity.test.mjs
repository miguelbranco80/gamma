import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { invoke,stripped } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const desk=readFileSync(resolve(import.meta.dirname,"../../compiler/starter/main.gamma"),"utf8");
const pickup=stripped("compiler/starter/machine/main.gamma");

function review(t,source,brief=false) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-equal-answers-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,source);
  const result=invoke(dir,bin,["review","main.gamma","--out","audit",...(brief?["--brief"]:[])]);
  assert.equal(result.status,0,result.stdout+result.stderr);
  const {evidence:e,status}=JSON.parse(readFileSync(join(dir,"audit/report.json")));
  assert.equal(status,"analyzed");
  assert.equal(e.currentExecutions.status,"sampled");
  const r=e.currentExecutions.viewAmbiguity;
  if (r) assert.equal(r.status,"sampled",r.error);
  return {dir,file,text:result.stdout,r,questions:r?.questions,completion:e.currentExecutions.viewCompletion};
}

test("printing and printed give the same answer on one ticket, even after reopening",async t=>{
  const {file,dir,text,questions:[q]}=review(t,desk,true);
  assert.match(text,/v1 returned "Printing label" both while in Printing and after Desk.issue::Printed/);
  assert.equal(q.allVersions,true);
  assert.equal(q.at,1);
  const {history:h}=q;
  assert.deepEqual(h.inputs.map(i=>i.event?.kind),[undefined,"Desk.check::Ready","Desk.issue::Printed"]);
  assert.deepEqual(h.calls.map(c=>[c.kind,c.attemptId,c.readonly]),[["Desk.check",1,true],["Desk.issue",2,false]]);
  assert.deepEqual(h.readings.map(r=>[r.done,r.views.v1]),
    [[false,"Checking parcel"],[false,"Printing label"],[true,"Printing label"]]);

  // Independently run through the generated public API. The shipped
  // sample adapter prefixes labels. Here we use the broader String reply.
  const {bindings:{openDispatch}}=await compile(bin,file);
  const [scope,id]=JSON.parse(h.inputs[0].init.operation);
  const {parcel}=h.inputs[0].init;
  const db=join(dir,"tickets.sqlite");
  const answer=h.inputs[2].event.payload;
  let printed=0;
  const open=()=>openDispatch({db,externals:{Desk:{
    check:()=>({tag:"Ready"}),
    issue:body=>{assert.equal(body.parcel,parcel);printed++;return {tag:"Printed",value:answer};},
    lookup:()=>{throw Error("unexpected recovery");},
  }}});
  let service=open();
  try {
    const ticket=service.for(scope).submit(id,{parcel});
    assert.equal(await service.step(),1);
    const before=ticket.status("v1");
    assert.equal(printed,0);
    assert.equal(await service.step(),1);
    assert.equal(printed,1);
    assert.equal(ticket.status("v1"),before);
    await service.close();
    service=open();
    assert.equal(service.for(scope).resume(id).status("v1"),before);
    assert.equal(await service.step(),0);
    assert.equal(printed,1);
  } finally {await service.close();}
});

test("change an earlier caller field, compare a whole view and keep versions separate",t=>{
  const typed=pickup+`
type Answer { text: String, finished: Bool }
view v2 -> Answer {
  Expected => Answer { text: "In transit", finished: false }
  Ready(shelf) => Answer { text: shelf, finished: false }
  Collected(shelf) => Answer { text: "Collected", finished: true }
}
`;
  const {questions,completion,text}=review(t,typed);
  assert.match(text,/v1 returned "Collected" both while in Ready and after Collect/);
  assert.equal(questions.length,1);
  assert.equal(questions[0].allVersions,false);
  assert.equal(questions[0].history.inputs[1].event.payload.shelf,"Collected");
  assert.deepEqual(completion.versions[1].paths,["v2.finished"]);
  const both=review(t,typed.replace("finished: true","finished: false"));
  assert.deepEqual(both.questions.map(q=>q.version),["v1","v2"]);
  assert.deepEqual(both.questions[1].answer,{text:"Collected",finished:false});
  assert.ok(both.questions.every(q=>q.allVersions));
});

const find=`module Find
version 1
external Desk {
  send readonly find(ticket: String, timeout: Duration) -> Found(String) | TimedOut
}
task Find(ticket: String) -> String key ticket uses Desk {
  let answer: String = await Desk.find(ticket, timeout: 3s) as Looking {
    Found(code) => resume code
    TimedOut => retry
  }
  return answer
}
view v1 -> String {
  Looking => "Pending"
  Returned(answer) => answer
}
`;

test("a reply rule can forbid the exact example even when rule-free sampling permits it",t=>{
  assert.equal(review(t,find).questions[0].answer,"Pending");
  const guarded=review(t,find+'contract { enforce distinct_label on Desk.find::Found(request, code) => code != "Pending" }');
  assert.deepEqual(guarded.questions,[]);
  assert.ok(guarded.r.proposals>0);
  assert.equal(guarded.r.runs,0);
  assert.doesNotMatch(guarded.text,/both while in Looking/);
  assert.equal(guarded.completion.versions[0].writes[0].status,"open");
});

test("one submission can finish with Cancelled either before dispatch or after printing",async t=>{
  const {file,text,r}=review(t,desk,true);
  const {withoutWrite:a,withWrite:b,answers}=r.terminals.example;
  assert.match(text,/same final answer "Cancelled".*Cancel issued no write.*handed off Desk.issue and got Printed/);
  assert.deepEqual(answers,{v1:"Cancelled"});
  assert.deepEqual(a.inputs[0],b.inputs[0]);
  assert.deepEqual(a.writesIssued,[]);
  assert.equal(b.writesIssued.length,1);
  assert.deepEqual(b.calls.map(c=>c.kind),["Desk.check","Desk.issue"]);
  assert.equal(b.inputs.at(-1).event.kind,"Desk.issue::Printed");
  assert.equal(b.inputs.at(-1).event.payload,"Cancelled");

  const {bindings:{openDispatch}}=await compile(bin,file);
  const [scope,id]=JSON.parse(a.inputs[0].init.operation);
  const body={parcel:a.inputs[0].init.parcel};
  const outputs=[];
  for (const cancel of [true,false]) {
    const labels=[];
    const service=openDispatch({db:":memory:",externals:{Desk:{
      check:()=>({tag:"Ready"}),
      issue:payload=>{labels.push(payload.parcel);return {tag:"Printed",value:"Cancelled"};},
      lookup:()=>{throw Error("unexpected recovery");},
    }}});
    try {
      const ticket=service.for(scope).submit(id,body);
      if (cancel) assert.equal(ticket.cancel(),true);
      else {
        assert.equal(await service.step(),1);
        assert.equal(await service.step(),1);
      }
      assert.equal(await service.step(),0);
      outputs.push({answer:ticket.status("v1"),labels});
    } finally {await service.close();}
  }
  assert.deepEqual(outputs,[{answer:"Cancelled",labels:[]},{answer:"Cancelled",labels:[body.parcel]}]);
});

test("a completion flag alone still merges two terminal outcomes. Distinguishing the result works",t=>{
  const flag=desk.slice(0,desk.indexOf("view v1"))+`
type Status { finished: Bool, text: String }
view v1 -> Status {
  Checking | Printing | Recovering => Status { finished: false, text: "Waiting" }
  Returned(answer) => Status { finished: true, text: answer }
}
`;
  const flagged=review(t,flag);
  assert.deepEqual(flagged.completion.versions[0].paths,["v1.finished"]);
  assert.deepEqual(flagged.questions,[]);
  assert.deepEqual(flagged.r.terminals.example.answers,{v1:{finished:true,text:"Cancelled"}});

  const typed=flag.slice(0,flag.indexOf("type Status"))
    .replace("task Dispatch(","type PrintResult = UnknownParcel | Stopped | Label(String)\ntask Dispatch(")
    .replace("-> String key operation","-> PrintResult key operation")
    .replace('return "Unknown parcel"',"return UnknownParcel")
    .replace('return "Cancelled"',"return Stopped")
    .replace("return label","return Label(label)")+`
type Status { phase: String, label: Option<String> }
view v1 -> Status {
  Checking | Printing | Recovering => Status { phase: "Working", label: None }
  Returned(answer) => match answer {
    UnknownParcel => Status { phase: "Unknown", label: None }
    Stopped => Status { phase: "Cancelled", label: None }
    Label(text) => Status { phase: "Printed", label: Some(text) }
  }
}`;
  const done=review(t,typed);
  assert.deepEqual(done.completion.versions[0].paths,["v1.phase"]);
  assert.ok(done.r.terminals.attempts>0);
  assert.equal(done.r.terminals.example,undefined);
  assert.doesNotMatch(done.text,/same final answer/);
});

test("a reply guard forbidding the conflicting printer text bars the contrast",t=>{
  const ban=desk.replace("contract {",`contract {
  enforce label on Desk.issue::Printed(key, sent, answer) => answer != "Cancelled"`);
  const {r}=review(t,ban);
  assert.ok(r.terminals.attempts>0);
  assert.equal(r.terminals.example,undefined);
  assert.equal(r.questions[0].answer,"Printing label");
});
