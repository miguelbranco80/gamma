"""Cumulative scripted releases. No editor agents or timing measurements."""
from collections import Counter
from difflib import unified_diff
from pathlib import Path
import subprocess
import sys

here = Path(__file__).resolve().parent
root = Path(sys.argv[1]).resolve()
files = {name: (here / name).read_text() for name in
         ["core.rs", "host.ts", "decisions.ts", "providers.ts", "tsconfig.json"]}
files["adapter.ts"] = """import { Service, type Receipt } from "./host.ts";
import type { Slot, Decide } from "./decisions.ts";
import type { Providers } from "./providers.ts";

export function open(path: string, decide: Decide) {
  return new Service(path, decide, 1);
}
export function accept(service: Service, provider: Providers, i: Slot, message: Receipt) {
  return service.worker(i, "Confirm", message);
}
"""
files["probe.ts"] = (here / "release-test.ts.in").read_text()

def edit(name, before, after):
    if files[name].count(before) != 1:
        raise ValueError((name, before))
    files[name] = files[name].replace(before, after)

def change(release):
    if release == 2:
        edit("core.rs", """next.head = match movement {
            Move::Keep => self.head,
            Move::Take => i,
            Move::Advance => j,
            Move::Clear => 0,
        };""", "next.head = self.successor(movement, i);")
        edit("core.rs", "impl State {", """impl State {
    fn successor(self, movement: Move, i: usize) -> usize {
        match movement {
            Move::Keep => self.head,
            Move::Take => i,
            Move::Advance => 3 - i,
            Move::Clear => 0,
        }
    }
""")
        edit("decisions.ts", 's[j] === "Writing" ? j : 0', "successor(s, i)")
        edit("decisions.ts", "export const native:", """function successor(s: State, i: Slot) {
  const j = other(i);
  return s[j] === "Writing" ? j : 0;
}

export const native:""")
    if release == 3:
        edit("adapter.ts", "new Service(path, decide, 1)", "new Service(path, decide, 2)")
    if release == 4:
        edit("adapter.ts", "  return service.worker", """  const actual = provider.db.prepare("SELECT * FROM ledger WHERE op=?").get(message.operation);
  if (!actual || actual.posting !== message.posting || actual.entry !== message.entry) return false;
  return service.worker""")
    if release == 5:
        edit("host.ts", "type Order = {", "type Order = { reference?: string,")
        edit("host.ts", "return { id, payee, gross, currency, owner,", """const meta = order.reference === undefined ? {} : { reference: order.reference };
  return { ...meta, id, payee, gross, currency, owner,""")
        edit("host.ts", "JSON.stringify(items)",
             "JSON.stringify(items.map(({ reference, ...publicItem }) => publicItem))")
        edit("host.ts", 'return { status: "Paid", receipt: job.posting, entry: job.entry };',
             """const meta = job.reference === undefined ? {} : { reference: job.reference };
          return { ...meta, status: "Paid", receipt: job.posting, entry: job.entry };""")

def build(v):
    folder = root / f"r{v}"
    folder.mkdir()
    prior = files.copy()
    change(v)
    patch, lines = [], {}
    for name, text in files.items():
        (folder / name).write_text(text)
        if text != prior[name]:
            diff = list(unified_diff(prior[name].splitlines(), text.splitlines(), name, name, lineterm=""))
            lines[name] = sum(row.startswith(("+", "-")) for row in diff[2:])
            patch.extend(diff)
    (folder / "changes.diff").write_text("\n".join(patch) + "\n")
    (folder / "package.json").write_text('{"type":"module"}')
    cmd = ["tsc", "-p", "tsconfig.json", "--typeRoots", str(here.parents[1] / "node_modules/@types")]
    subprocess.run(cmd, check=True, cwd=folder)
    subprocess.run(["rustc", "--edition=2021", "-D", "warnings", "core.rs"], cwd=folder, check=True)
    graph = subprocess.check_output([folder / "core"])
    (folder / "graph").write_bytes(graph)
    if graph != (root / "graph").read_bytes():
        raise ValueError("decision graph changed")
    print("release", v, lines, flush=True)

def probe(v, base, arm, phase, start, end, fault):
    cmd = ["node", "--disable-warning=ExperimentalWarning", "probe.ts", str(base), arm,
           phase, str(start), str(end), fault]
    return subprocess.check_output(cmd, cwd=root / f"r{v}", text=True, timeout=30).strip()

for v in range(1, 6):
    build(v)
for arm in ["table", "native"]:
    results = Counter()
    for end in range(1, 6):
        for start in range(1, end + 1):
            for fault in ["healthy", "swapped"]:
                base = root / f"{arm}-{start}-{end}-{fault}"
                probe(start, base, arm, "start", start, end, fault)
                result = probe(end, base, arm, "finish", start, end, fault)
                results[result or "healthy"] += 1
    print(arm, dict(results))
