// A separate reader for the one-operation, ordered automatic fragment.
// Parse the queue update itself. Never take the report's issue counts
// for granted, particularly on a replacement with unchanged occupancy.
import assert from "node:assert/strict";

// Ignore terminal stutters. An active control cycle has a fair execution
// by always choosing the oldest slot, since no decision reads the slot.
// After deadlock exclusion every transition to active work issues a write.
// A stay that did not replace one could otherwise repeat until empty.
// Peel sinks to obtain both the termination criterion and the exact cost.
function checkBounds(report, vertices, edges, starts) {
  const a = report.automatic, b = a.orderedWrites, [row] = a.requests;
  assert.equal(starts.length, 1);
  assert.equal(a.requests.length, 1);
  const [start] = starts, weights = { Init: start.sends.length };
  const incoming = vertices.map(() => []), left = vertices.map(() => 0);
  const remaining = vertices.map(() => 0);
  for (const e of edges) {
    if (e.label === "TerminalStutter") continue;
    assert.notEqual(e.src, e.dst, "invisible ordered reply");
    const count = e.sends.length;
    assert.ok(count || !vertices[e.dst].pending.length, "active step without a new write");
    if (count) weights[e.label] = count;
    incoming[e.dst].push(e);
    left[e.src]++;
  }
  const ready = left.flatMap((n, i) => n === 0 ? [i] : []);
  for (const i of ready) {
    for (const e of incoming[i]) {
      remaining[e.src] = Math.max(remaining[e.src], e.sends.length + remaining[i]);
      left[e.src]--;
      if (left[e.src] === 0) ready.push(e.src);
    }
  }
  const ends = ready.length === vertices.length;
  assert.equal(b.allFairRunsTerminate, ends, "ordered control cycle");
  assert.deepEqual(row.issueCounts, weights, "ordered issue counts");
  assert.deepEqual(row.remaining, ends ? remaining : null, "ordered remaining costs");
  assert.equal(row.maxSends, ends ? weights.Init + remaining[start.at] : null, "ordered request bound");
}

export function ordered(input,vars,domain,capacity) {
  const { report, cfg, tla, batchLog, batchCfg } = input;
  const b = report.automatic.orderedWrites;
  assert.ok(vars.includes("batchAction") && domain.size===1 && capacity>=2 && capacity<=4);
  assert.deepEqual(tla.match(/^RemoveAt\(.+$/gm), [
    "RemoveAt(q, i) == SubSeq(q, 1, i - 1) \\o SubSeq(q, i + 1, Len(q))",
  ], "ordered removal definition");
  assert.match(tla,/^BatchTerminal == <>\(state \\in TerminalStates\)$/m);
  assert.equal(batchCfg, cfg+"PROPERTY BatchTerminal\n");
  const lines = batchLog.split("\n");
  assert.equal(lines[0], report.tlc);
  assert.ok(lines.includes("Semantic processing of module " + input.module), "wrong temporal module");
  const started = lines.findIndex(l => l.startsWith("Checking temporal properties for the complete state space with "));
  const checked = lines.findLastIndex(l => l.startsWith("Finished checking temporal properties in "));
  const end = lines.findLastIndex(l => l.includes(" distinct states found"));
  assert.ok(started>=0 && checked>started && end>checked && lines.slice(end+1).some(l=>l.startsWith("Finished in ")),
    "incomplete temporal check");
  const span = / with ([\d,]+) total distinct states/.exec(lines[started]);
  assert.ok(span && Number(span[1].replaceAll(",",""))===report.inputCoverage.states,"different temporal search");
  const totals = /^([\d,]+) states generated, ([\d,]+) distinct states found, 0 states left on queue\.$/.exec(lines[end]);
  assert.ok(totals, "incomplete temporal summary");
  assert.deepEqual(totals.slice(1).map(n => Number(n.replaceAll(",", ""))),
    [report.inputCoverage.edges + 1, report.inputCoverage.states], "different temporal graph");
  assert.equal(b.fairness,"oldest-or-entry");
  assert.equal(b.slotBase,1);
  assert.equal(b.allFairRunsTerminate,report.automatic.fairActiveLoop===null);
  if (b.allFairRunsTerminate) {
    assert.doesNotMatch(batchLog,/Error:/);
    const done = lines.lastIndexOf("Model checking completed. No error has been found.");
    assert.ok(checked < done && done < end, "missing temporal verdict");
  } else {
    const bad = lines.findIndex(l => /^Error: Temporal (?:property BatchTerminal was|properties were) violated\.$/.test(l));
    const loop = lines.findIndex(l => /^Back to state \d+/.test(l));
    const errors = lines.filter(l=>l.startsWith("Error: "));
    assert.deepEqual(errors,[lines[bad],"Error: The following behavior constitutes a counter-example:"]);
    assert.ok(bad>started && bad<loop && loop<checked,"missing temporal counterexample");
    assert.doesNotMatch(batchLog, /^Model checking completed\./m);
  }
  function queue(text) {
    assert.match(text,/^<<(?:"[\w.]+"(?:, "[\w.]+")*)?>>$/);
    const q = JSON.parse("["+text.slice(2,-2)+"]");
    assert.ok(q.length<=capacity && q.every(x=>domain.has(x)),"invalid ordered queue");
    return q;
  }
  function action(label,init,reply,conditions,value) {
    const text = value("outbox");
    const last = value("batchAction");
    if (label==="TerminalStutter") {
      assert.ok(text===undefined && last===undefined);
      return {keep:true,sends:[]};
    }
    assert.equal(last,JSON.stringify(label),"batch action marker");
    if (init) {
      if (vars.includes("retryTurns")) assert.equal(value("retryTurns"), "{}");
      const sends = queue(text);
      assert.ok(sends.length>=2);
      return {keep:false,sends};
    }
    const position = Number(/__Slot([1-4])$/.exec(label)?.[1]);
    assert.ok(position<=capacity && domain.has(reply),"invalid batch position or route");
    assert.ok(conditions.includes("Len(outbox) >= "+position) &&
      conditions.includes("outbox["+position+"] = "+JSON.stringify(reply)),"missing ordered guard");
    const prefix = "RemoveAt(outbox, "+position+") \\o ";
    const keep = text.startsWith(prefix);
    const sends = queue(keep ? text.slice(prefix.length) : text);
    assert.ok(!keep || sends.length<=1,"growing stay");
    // A repeated reply on the same slot must still change a state variable.
    const retry = sends.length > 0 && conditions.includes("state = " + value("state"));
    if (retry) assert.ok(vars.includes("retryTurns"), "missing retry generation");
    if (vars.includes("retryTurns")) {
      const op = JSON.stringify(reply), set = "{" + sends.map(() => op).join(", ") + "}";
      if (!retry) assert.equal(value("retryTurns"), `retryTurns \\ {${op}}`, "retry reset");
      else if (sends.length === 1) {
        assert.equal(value("retryTurns"), `IF ${op} \\in retryTurns`, "retry generation");
        assert.ok(conditions.includes(`THEN retryTurns \\ ${set} ELSE retryTurns \\cup ${set}`), "retry toggle");
      } else assert.equal(value("retryTurns"),
        `(retryTurns \\ ${set}) \\cup (${set} \\ retryTurns)`, "batch generation");
    }
    return {keep,slot:position-1,sends,remove:keep ? reply : undefined};
  }
  function fair(steps,sections) {
    const expected = new Map();
    for (const step of steps.values()) if (step.reply && (!step.keep || step.slot===0)) {
      if (!expected.has(step.from)) expected.set(step.from,[]);
      expected.get(step.from).push(step.label);
    }
    const groups = [...expected.values()].map(row=>row.join(" \\/ "));
    assert.deepEqual(report.weakFairness,groups,"ordered reply fairness");
    assert.deepEqual(sections.get("Fairness"),groups.map(g=>"  /\\ WF_vars("+g+")"));
  }
  function checkTemporal(vertices,outgoing,edges,starts,images) {
    if (!b.allFairRunsTerminate)
      confirmLoop(lines,report.weakFairness,vertices,outgoing,edges,starts[0].at,images);
  }
  return { capacity, queue, action, fair, checkTemporal, checkBounds: checkBounds.bind(null, report) };
}

// The source-derived control graph knows every unit reply, entry and
// ordered survivor. Check that every automatic state projects to a node,
// every node is reached and the correspondence holds both ways.
export function compareOrdered(g,c) {
  const project = g.vertices.map(v=>c.nodes.findIndex(n=>v.tag===n.tag && v.pending.length===n.pending));
  assert.ok(!project.includes(-1) && new Set(project).size===c.nodes.length && g.starts.length===1 &&
    project[g.starts[0].at]===0,"unmatched ordered node");
  let checked = 0;
  for (const [i,id] of project.entries()) {
    const node = c.nodes[id], outgoing = [...g.outgoing[i].values()].map(j=>g.edges[j]);
    if (node.done) {
      assert.ok(outgoing.length===1 && outgoing[0].label==="TerminalStutter");
      continue;
    }
    assert.equal(outgoing.length,node.steps.length,"incomplete ordered choices");
    for (const step of node.steps) {
      const e = outgoing.find(e=>e.slot===step.slot && e.event===c.operation+"::"+step.reply);
      assert.ok(e && project[e.dst]===step.to && e.entered===step.entered && e.sends.length===step.sends &&
        e.sends.every(op=>op===c.operation),"different ordered reply decision");
      const survivors = e.entered ? [] : g.vertices[i].pending.flatMap((_,j)=>j===e.slot ? [] : [j]);
      assert.deepEqual(survivors,step.keep,"different survivor order");
      checked++;
    }
  }
  return {status:"matched",states:g.vertices.length,choices:checked,controlNodes:c.nodes.length};
}

// A temporal verdict needs the matching path and back edge, including
// the recorded slot. In particular, a younger-only retry cycle is a real
// path but cannot refute a claim made under service of the oldest.
function confirmLoop(lines,fairness,vertices,outgoing,edges,start,images) {
  const states = [], steps = [];
  const first = lines.indexOf("Error: The following behavior constitutes a counter-example:");
  const end = lines.findIndex(l=>l.startsWith("Back to state "));
  assert.ok(first>0 && end>first && lines.filter(l=>l.startsWith("Back to state ")).length===1);
  let at = start;
  function take(label) {
    const e = edges[outgoing[at].get(label)];
    assert.ok(e && e.label!=="TerminalStutter","temporal edge outside the active graph");
    steps.push({at,label});
    at = e.dst;
  }
  let fields, last;
  function check() {
    if (!fields) return;
    const target = images.get(vertices[at].fp);
    assert.deepEqual(fields,target,"different temporal snapshot");
    assert.ok(vertices[at].pending.length,"no pending write on the loop path");
    states.push(at);
  }
  for (const line of lines.slice(first+1,end)) {
    if (!line.trim()) continue;
    if (line.startsWith("State ")) {
      check();
      const event = /^State (\d+): <(\w+).*?>$/.exec(line);
      assert.ok(event && +event[1]===states.length+1,"temporal state number");
      if (states.length) take(event[2]);
      else assert.equal(line,"State 1: <Initial predicate>");
      fields = new Map();
      last = undefined;
    } else if (line.startsWith(" ") && last) {
      fields.set(last,fields.get(last)+" "+line.trim());
    } else {
      const m = /^\/\\ (\w+) = (.+)$/.exec(line);
      assert.ok(fields && m && !fields.has(m[1]),"invalid temporal column");
      fields.set(last=m[1],m[2]);
    }
  }
  check();
  const back = /^Back to state (\d+): <(\w+).*?>$/.exec(lines[end]);
  assert.ok(back,"missing back edge");
  take(back[2]);
  const i = +back[1]-1;
  assert.equal(at,states[i],"temporal loop does not close");
  const cycle = steps.slice(i);
  for (const group of fairness) {
    const fair = group.split(" \\/ ");
    assert.ok(cycle.some(s=>fair.includes(s.label) || !fair.some(a=>outgoing[s.at].has(a))),
      "unfair temporal loop");
  }
}
