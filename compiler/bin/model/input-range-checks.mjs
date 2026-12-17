// Execute declaration proofs and validator controls against the same build.
import {spawnSync} from "node:child_process";
import {ArithmeticError,ProtocolError,RefinementError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {compile,hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

export const mismatch = (ok,message)=>{ if (!ok) throw new RequestMismatch(message); };

export function projection(compiler,file,digest,allInputs=false) {
  const scope=allInputs ? "input" : "launch";
  const r = spawnSync(compiler,[allInputs ? "__input-plan" : "__launch-plan",file],{encoding:"utf8",timeout:12000,maxBuffer:16<<20});
  if (r.error) throw r.error;
  requireThat(r.status===0 && !r.stderr.trim(),r.stderr.trim() || "Missing "+scope+" declarations");
  const {source,...plan} = JSON.parse(r.stdout);
  plan.digest = hash(source);
  requireThat(digest===undefined || plan.digest===digest,"Changed "+scope+" projection");
  return plan;
}

export async function validationBuild(compiler,file,digest,scope="launch") {
  const p = await enforcedProgram(compiler,file);
  const fresh = await compile(compiler,file);
  requireThat(digest===p.info.digest && digest===fresh.digest,"Changed "+scope+" validator build");
  const [machine,other] = Object.entries(fresh.bindings)
    .filter(([k,v])=>k.endsWith("Machine") && v?.protocol).map(([,v])=>v);
  requireThat(!other && machine?.name===p.info.machine && machine.version===p.info.version,"Unmatched "+scope+" validator");
  return {p,fresh,machine};
}

export function validate(check) {
  try { check(); return {accepted:true}; }
  catch (e) {
    if (!(e instanceof RefinementError || e instanceof ProtocolError || e instanceof ArithmeticError)) throw e;
    return {accepted:false,error:e.name};
  }
}

export function boundaries(intervals) {
  // The two immediate neighbors of the safe-integer domain are exactly
  // representable doubles. They too must be refused at the wire boundary.
  const values = new Set(intervals.flatMap(([a,b])=>[a-1,a,b,b+1]));
  return [...values].sort((a,b)=>a-b).map(value=>({
    value,accepted:intervals.some(([a,b])=>a<=value && value<=b),
  }));
}

export function checkType(bindings,alias,intervals,scope="launch",input=value=>value) {
  const validateType = bindings["assert"+alias];
  requireThat(typeof validateType==="function","Missing generated assertion for "+alias);
  const changed=scope==="launch" ? "Launch assertion changed its input" : "Input assertion changed its input";
  return boundaries(intervals).map(({value,accepted})=>{
    const sample = input(value);
    const result = validate(()=>mismatch(same(validateType(structuredClone(sample)),sample),changed));
    mismatch(result.accepted===accepted,"Generated "+alias+" and "+scope+" proof differ at "+value);
    return {value,...result};
  });
}
