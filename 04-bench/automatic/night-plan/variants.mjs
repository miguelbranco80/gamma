import assert from "node:assert/strict";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";

export function variants(base=readFileSync(join(import.meta.dirname,"main.gamma"),"utf8")) {
  const guard='s.request == code && s.sky == target && s.minutes >= minimum &&\n         (s.autoGuide || s.manualGuide)';
  assert.equal(base.split(guard).length,3);
  const lookup=key=>{
    const n=base.lastIndexOf(guard);
    return base.slice(0,n)+key+base.slice(n+guard.length);
  };
  const helper='fn usable(s: Slot, code: String, target: Target, minimum: Nat) -> Bool {\n  '+
    'minimum <= s.minutes && (s.manualGuide || s.autoGuide) &&\n'+
    '  code == s.request && target.filter == s.sky.filter && target.catalog == s.sky.catalog\n}\n\n';
  const variants={
    main:base,
    a:lookup(guard.replace('s.sky == target','s.sky.catalog == target.catalog')),
    b:base.replaceAll('s.request == code && ',''),
    c:base.replace('external Scheduler {',helper+'external Scheduler {')
      .replaceAll(guard,'usable(s, code, target, minimum)'),
    d:base.replace('code, target, minimum, timeout:','code, target with { filter: target.catalog }, minimum, timeout:'),
    e:base.replace('s.minutes >= minimum','s.minutes > minimum'),
    f:lookup(guard.slice(0,guard.indexOf(' &&\n')))
  };
  assert.equal(new Set(Object.values(variants)).size,7);
  return variants;
}

if (import.meta.main) {
  const dir=process.argv[2];
  assert.ok(dir,"Give a directory for the seven programs");
  mkdirSync(dir,{recursive:true});
  for (const [name,source] of Object.entries(variants()))
    writeFileSync(join(dir,name+".gamma"),source,{flag:"wx"});
}
