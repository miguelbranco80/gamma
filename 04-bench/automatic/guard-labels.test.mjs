import assert from "node:assert/strict";
import {test} from "node:test";
import {labeledCases,show} from "../../compiler/bin/model/decision-formula-text.mjs";
import {evaluate} from "../../compiler/bin/model/decision-rule.mjs";
import {shorterGuards} from "../../compiler/bin/model/guard-labels.mjs";

const flag=name=>["field",name,"boolean"];
const no=x=>["not",x], when=(...terms)=>["and",...terms];
const choice=(...terms)=>["ite",...terms];
const a=flag("input.skip"), b=flag("input.loop"), quiet=flag("input.quiet");
const present=flag("saved.alternate.#isSome"), blocked=flag("saved.alternate.#Some.blocked");
const late=[">",["+",["field","input.time","number"],1],5];
const repeated=["or",b,when(present,blocked)];
const hold=choice(b,false,choice(present,false,quiet));
const ready=choice(b,false,choice(present,no(blocked),no(quiet)));
const tests=[when(a),when(no(a),repeated),when(no(a),hold),
  when(no(a),ready,late),when(no(a),ready,no(late))];

test("read a conditional guard in evaluation order, including negation and nested comparisons",()=>{
  assert.equal(show(choice(a,false,b)),"not input.skip and input.loop");
  assert.equal(show(choice(a,b,true)),"not input.skip or input.loop");
  assert.equal(show(no(choice(a,false,b))),"input.skip or not input.loop");
  assert.equal(show(choice(no(present),false,blocked)),"saved.alternate is present and saved.alternate.value.blocked");
  assert.equal(show(choice(a,true,b)),"input.skip or input.loop");
  assert.equal(show(choice(a,b,false)),"input.skip and input.loop");
  assert.equal(show(["=",choice(a,false,true),b]),"(not input.skip) = input.loop");
  assert.equal(show(["=",choice(a,["=",b,true],["=",b,false]),quiet]),
    "(input.loop = (true if input.skip, else false)) = input.quiet");
});

test("only a previously rejected guard can be omitted, leaving every distinct outcome visible",()=>{
  const cells=tests.map(([, ...rule],i)=>({index:i,condition:{rule}}));
  const original=structuredClone(cells), rows=labeledCases(cells);
  assert.deepEqual(rows.map(([cell])=>cell),original);
  assert.deepEqual(cells,original);
  assert.deepEqual(rows.map(([,label])=>label),[
    "if input.skip",
    "else if input.loop or (saved.alternate is present and saved.alternate.value.blocked)",
    "else if saved.alternate is absent and input.quiet",
    "else if input.time + 1 > 5",
    "otherwise"
  ]);
  // A repeated comparison where a different one belonged should stay
  // visible, even if the current path makes it redundant.
  const after=structuredClone(cells);
  for (const c of after) c.condition.rule=JSON.parse(JSON.stringify(c.condition.rule)
    .replaceAll(JSON.stringify(blocked),JSON.stringify(b)));
  assert.equal(labeledCases(after)[1][1],"else if input.loop or (saved.alternate is present and input.loop)");
});

test("compare against direct guards on missing inputs, absent payloads and overflowing additions",()=>{
  const labels=shorterGuards(tests);
  const displayed=[a,repeated,when(no(present),quiet),late,true];
  assert.deepEqual(labels.map(x=>show(x)),displayed.map(x=>show(x)));
  const outcomes=new Set(),flags=[true,false,undefined];
  for (const skip of flags) for (const loop of flags) for (const quiet of flags)
    for (const alternate of [undefined,{tag:"None"},...flags.map(blocked=>({tag:"Some",value:{blocked}}))])
      for (const time of [undefined,0,4,5,Number.MAX_SAFE_INTEGER]) {
        const vars={input:{skip,loop,quiet,time},saved:{alternate}};
        let live=true;
        for (const [i,test] of tests.entries()) {
          const actual=evaluate(test,vars);
          if (!live) { assert.notEqual(actual,true); continue; }
          assert.equal(evaluate(labels[i],vars),actual);
          assert.equal(evaluate(displayed[i],vars),actual);
          if (actual!==false) {
            outcomes.add(actual ? i : "unavailable");
            live=false;
          }
        }
      }
  assert.deepEqual(outcomes,new Set([0,1,2,3,4,"unavailable"]));
});

test("a hidden row, failed earlier read or large table forces complete guards",()=>{
  assert.equal(shorterGuards([a,a]),undefined);
  assert.equal(shorterGuards([when(b,a),no(a)]),undefined); // missing b when a is false
  assert.equal(shorterGuards([late,when(no(a),quiet)]),undefined);
  assert.equal(shorterGuards([when(a,no(a)),a]),undefined);
  const wide=when(...Array.from({length:11},(_,i)=>flag("input.control"+i)));
  assert.equal(shorterGuards([a,wide]),undefined);
  const rows=labeledCases([{condition:{rule:[a]}},{condition:{rule:[wide]}}]);
  assert.match(rows[1][1],/^if input\.control0 and /);
  assert.match(rows[1][1],/and input\.control10$/);
});
