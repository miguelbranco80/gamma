"""Generate from rule declarations. Compare with the separate Rust apply function."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
JAR = Path(os.environ.get("TLC_JAR", HERE.parents[1] / "tools/tla2tools.jar")).resolve()

HEADER = r"""---- MODULE Embedded ----
EXTENDS Integers, Sequences
VARIABLES p, head, last
vars == <<p, head, last>>
Init == p = <<"Empty", "Empty">> /\ head = 0 /\ last = <<"Init", 0, "None">>
"""

def generate(rows):
    actions, names = [], []
    for number, row in enumerate(rows):
        event, before, peer, gate, after, move, out = row.split()
        name = f"{event}{number}(i)"
        names.append(name)
        guard = {"Free": "TRUE", "Idle": "head = 0", "Mine": "head = i"}[gate]
        test = {"Any": "TRUE", "Alone": 'p[3-i] # "Queued"', "Include": 'p[3-i] = "Queued"',
                "More": 'p[3-i] = "Writing"', "Last": 'p[3-i] # "Writing"'}[peer]
        extra = ', ![3-i] = "Writing"' if peer == "Include" else ""
        new = {"Keep": "head", "Take": "i", "Advance": "3-i", "Clear": "0"}[move]
        actions.append(rf"""
{name} ==
    /\ p[i] = "{before}" /\ {guard} /\ {test}
    /\ p' = [p EXCEPT ![i] = "{after}"{extra}]
    /\ head' = {new}
    /\ last' = <<"{event}", i, "{out}">>
""")
    return (HEADER + "".join(actions) + "\nNext ==\n" +
            "".join("    \\/ \\E i \\in 1..2 : " + n + "\n" for n in names) +
            "Spec == Init /\\ [][Next]_vars /\\ WF_vars(Next)\n\n" +
            (HERE / "policy.tla.in").read_text() + "====\n")

def check(folder, spec, expect=None):
    folder.mkdir(exist_ok=True)
    (folder / "Embedded.tla").write_text(spec)
    (folder / "Embedded.cfg").write_text(
        "SPECIFICATION Spec\nCHECK_DEADLOCK FALSE\nINVARIANT Safe\n"
        "INVARIANT Admits\nPROPERTY Correct\nPROPERTY Live\n")
    cmd = ["java", "-XX:+UseParallelGC", "-Xmx512m", "-cp", str(JAR), "tlc2.TLC",
           "-workers", "1", "-cleanup", "-fp", "0", "-dump", "dot", "graph.dot", "Embedded"]
    run = subprocess.run(cmd, cwd=folder, text=True, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, timeout=120)
    (folder / "tlc.log").write_text(run.stdout)
    ok = (run.returncode == 0 and "No error has been found" in run.stdout if not expect
          else run.returncode != 0 and expect in run.stdout)
    if not ok:
        raise RuntimeError(run.stdout[-3000:])
    print(folder.name, expect or "safety, required inputs and progress OK")

def rust_graph(path):
    # Extend every reachable control state with the most recent input and effect.
    start = ("Empty", "Empty", 0, "Init", 0, "None")
    by_source = {}
    for row in path.read_text().splitlines():
        a, b, h, event, i, x, y, k, out = row.split()
        dest = (x, y, int(k), event, int(i), out)
        by_source.setdefault((a, b, int(h)), []).append(dest)
    nodes, edges, stack = {start}, set(), [start]
    while stack:
        s = stack.pop()
        for t in by_source.get(s[:3], []):
            if t not in nodes:
                nodes.add(t)
                stack.append(t)
            edges.add((s, t))
    return nodes, edges

def dot_graph(path):
    nodes, edges = {}, set()
    for line in path.read_text().splitlines():
        edge = re.match(r"(-?\d+) -> (-?\d+)", line)
        node = re.match(r'(-?\d+) \[label=("(?:[^"\\]|\\.)*")', line)
        if edge:
            edges.add(edge.groups())
        elif node:
            obj = {}
            for binding in json.loads(node[2]).split("/\\")[1:]:
                key, value = binding.strip().split(" = ", 1)
                obj[key] = json.loads(value.replace("<<", "[").replace(">>", "]"))
            nodes[node[1]] = (*obj["p"], obj["head"], *obj["last"])
    if not nodes or not edges:
        raise ValueError("unrecognized TLC graph")
    return set(nodes.values()), {(nodes[s], nodes[t]) for s, t in edges}

def main(root):
    rules = subprocess.check_output([root / "core", "rules"], text=True).splitlines()
    original = generate(rules)
    check(root / "reference", original)
    actual = dot_graph(root / "reference/graph.dot")
    expected = rust_graph(root / "graph")
    for title, a, b in zip(("states", "edges"), actual, expected):
        print(title, len(a), "symmetric difference", len(a ^ b))
        if a != b:
            raise ValueError(next(iter(a ^ b)))
    # Remove a real alternative even though the bank can still lose the reply.
    check(root / "missing-ack", generate([r for r in rules if not r.startswith("Ack ")]),
          "Invariant Admits is violated")
    # Keep the peer after finishing the head, but forget who can advance it.
    check(root / "lost-owner", generate([r.replace("Advance", "Clear") for r in rules]),
          "Invariant Safe is violated")
    check(root / "repay", generate([r.replace("Keep Lookup", "Keep Pay") for r in rules]),
          "Action property Correct is violated")

if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
