// Each helper has a hand-calculated answer or first error for 0, 1
// and 2. Run both orders, including negative zero, and compare the
// solver's conclusion with every pair of actual SQLite decisions.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gamma} from './choice-cases.mjs';
import {compile} from '../../compiler/bin/model/load.mjs';
const inputs=[-0,0,1,2];
const max=Number.MAX_SAFE_INTEGER, div='/', pos='Positive(0)', neg='Positive(-1)', other='Other(0)';
const cases=[
  ['p',[0,1,2]],
  ['quotient(p)',[div,12,6]],
  ['quotient(2 - p)',[6,12,div]],
  ['guard(p, p)',[pos,12,6]],
  ['guard(p, 12 / p)',[div,12,6]],
  ['guard(checked(p), 12 / p)',[pos,12,6]],
  ['guard(1, p)',[other,12,12]],
  ['natural(p - 1)',['natural.n',0,1]],
  ['as_nat(p)',['as_nat.result',0,1]],
  ['refine_num(p)',[neg,pos,1]],
  ['tricky(p)',[div,12,pos]],
  ['mixed(p)',[pos,div,12]],
  ['nested(p)',[other,pos,div]],
  ['if p == 0 { checked(p) } else { quotient(p) }',[pos,12,6]],
  ['shift(p)',[neg,pos,1]],
  ['giant(p)',[max,'+','+']],
];
const base=[
 'module Order','version 1','type Count = Nat where self <= 2',
 'type Positive = Nat where self > 0','type Other = Nat where self > 0',
 'fn checked(n: Positive) -> Int { n }',
 'fn other(n: Other) -> Int { n }',
 'fn quotient(n: Count) -> Int { 12 / n }',
 'fn guard(x: Positive, y: Other) -> Int { 12 / x }',
 'fn natural(n: Nat) -> Int { n }',
 'fn as_nat(n: Count) -> Nat { n - 1 }',
 'fn refine_num(n: Count) -> Positive { n - 1 }',
 'fn tricky(n: Count) -> Positive { if n == 2 { n - 2 } else { 12 / n } }',
 'fn mixed(n: Count) -> Int { if n == 0 { checked(n) } else { 12 / (n - 1) } }',
 'fn nested(n: Count) -> Int { if n == 0 { other(n) } else { mixed(n - 1) } }',
 'fn shift(n: Count) -> Int { checked(n - 1) }',
 'fn giant(n: Count) -> Int { 9007199254740991 + n }',
];
function source(a,b,shared,moved){
 const call='right('+(shared?'copy':'bound')+')';
 return [...base,'fn left(p: Count) -> Int { '+a+' }','fn right(p: Count) -> Int { '+b+' }',
  'event { Submit(Count) }','states v1 { Ready terminal Less terminal More }',
  'machine Order(bound: Count) { init() => enter Ready state Ready { on Submit(n) => {',
  'let copy = n',moved?'let r = '+call:'',
  'if left(n) < '+(moved?'r':call)+' { enter Less } else { enter More }','} } }'].join('\n');
}
function capture(fn){
 try{return fn()}catch(e){
  if(e.name==='ProtocolError') return e.path;
  if(e.name==='ArithmeticError')return e.operator;
  if(e.name==='RefinementError')return e.typeName+'('+e.value+')';
  throw e;
 }
}
async function check(shared,files) {
 let counts={pairs:0,proved:0,changed:0,unverified:0,pairedSQLite:0};
 for(let i=0;i<cases.length;i++) for(let j=i;j<cases.length;j++){
  const [a,A]=cases[i],[b,B]=cases[j];
  let unequal=false;
  for(const [m,file] of files.entries()){
   writeFileSync(file,source(a,b,shared,m));
   const {bindings}=await compile(gamma,file);
   const machine=bindings.createOrder({db:':memory:',nowMs:()=>0,externals:{}});
   try {
    let count=0;
    for(const n of inputs)for(const bound of inputs){
      const id=String(count++), left=A[n], right=B[shared?n:bound];
      const success=left<right?'Less':'More';
      const before=typeof left==='string'?left:typeof right==='string'?right:success;
      const after=typeof right==='string'?right:typeof left==='string'?left:success;
      unequal ||= before!==after;
      machine.create(id,{bound});
      const got=capture(()=>machine.submit(id,n).state.tag);
      assert.equal(got,m?after:before,[i,j,n,bound,m].join('/'));
      if(!['Less','More'].includes(got))assert.equal(machine.get(id).state.tag,'Ready');
      if(m)counts.pairedSQLite++;
    }
   }finally{await machine.close()}
  }
  const r=spawnSync(gamma,['refine',...files,'--json'],{encoding:'utf8',timeout:90000});
  assert.ifError(r.error);
  assert.equal(r.status,unequal?1:0,r.stderr);
  const proof=JSON.parse(r.stdout);
  assert.equal(proof.status,unequal?'changed':'proved',JSON.stringify({i,j,shared,error:proof.error,obligations:proof.obligations}));
  counts.pairs++;counts[proof.status]++;
 }
 assert.equal(counts.pairs,136);
 assert.equal(counts.pairedSQLite,2176);
 console.log({shared,...counts});
}

const dir=mkdtempSync(join(tmpdir(),'gamma-nested-'));
try {
  const files=['old','next'].map(name=>join(dir,name+'.gamma'));
  for (const shared of [false,true]) await check(shared,files);
} finally { rmSync(dir,{recursive:true,force:true}); }
