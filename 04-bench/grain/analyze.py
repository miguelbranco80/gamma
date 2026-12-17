"""Measure what information can distinguish candidates without guessing labels."""
from pathlib import Path
import collections, hashlib, json, re, sys

root=Path(sys.argv[1])
blind=Path(sys.argv[2])
frozen=json.loads((root/'freeze.json').read_text())
labels=frozen['applications']
reports=json.loads((root/'inspection/results.json').read_text())
def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()
assert sha(root/'freeze.json')==reports['frozen']
assert sha(blind/'owner.md')==frozen['inputs']['owner.md']
assert sha(root/'expected.json')==frozen['expected']
assert set(reports['reports'])==set(labels)-{'base'}
assert set(p.name for p in blind.iterdir())=={'owner.md'}|{k+'.txt' for k in reports['reports']}
groups=[collections.defaultdict(list) for i in range(2)]
for key,info in reports['reports'].items():
    file=blind/(key+'.txt')
    assert sha(file)==info['sha256']==sha(root/'inspection'/file.name)
    assert sha(root/key/'main.gamma')==labels[key]['sha256']
    assert sha(root/key/'differences.json')==labels[key]['differences']
    raw=file.read_bytes()
    # Allow division and "Replay 1/2" in the body. Never show a source path.
    assert re.fullmatch(rb'[A-Z-]+  main\.gamma',raw.splitlines()[0])
    assert b'/' not in re.sub(rb' / |Replay \d+/\d+',b'',raw)
    assert key.encode() not in raw
    groups[0][raw].append(key)
    groups[1][re.sub(rb'\(line \d+\)',b'(line #)',raw)].append(key)
print('labels',collections.Counter(v['role'] for k,v in labels.items() if k!='base'))
print('exit codes',collections.Counter(v['exit'] for v in reports['reports'].values()))
print('observed scenario differences',sum(v['affected'] for v in labels.values()))
for mode,group in zip(['byte-identical','excluding line numbers'],groups):
    print(mode,'distinct reports',len(group))
    clean=changed=0
    for keys in group.values():
        positives=sum(labels[k]['affected']!=0 for k in keys)
        if 0<positives<len(keys):
            clean+=len(keys)-positives
            changed+=positives
        print(' ',keys,'matching',len(keys)-positives,'differing',positives)
    print('mixed classes contain',clean,'matching',changed,'differing')
