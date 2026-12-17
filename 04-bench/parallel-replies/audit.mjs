// Compare *all* TLC successors with the existing slot-by-slot generated
// decisions, including duplicate bodies, ignored replies and terminal loops.
// Only tuples and sets of small unsigned integers appear in this DOT file.
import assert from "node:assert/strict";

const slots = n => Array.from({length:n},(_,i)=>i+1);
const key = ({image,last,watch,turn,billed}) => JSON.stringify([image,last,watch,turn,billed]);

export function audit({batch,images,rules},dot,count) {
  const vertices = new Map(), roots = [], edges = [];
  for (const line of dot.split("\n")) {
    const edge = /^(-?\d+) -> (-?\d+) \[label="Next"/.exec(line);
    if (line.includes(" -> ")) {
      assert.ok(edge,"Unknown TLC edge");
      edges.push(edge.slice(1));
    }
    const node = /^(-?\d+) \[label="([^"]+)"/.exec(line);
    if (!node) continue;
    const fields = node[2].split("\\n").map(field=>{
      const [,name,x] = /^\/\\\\ (\w+) = ([0-9<>{}, ]+)$/.exec(field);
      return [name,JSON.parse(x.replace(/<<|{/g,"[").replace(/>>|}/g,"]"))];
    });
    const s = Object.fromEntries(fields);
    assert.deepEqual(Object.keys(s).sort(),["billed","image","last","turn","watch"]);
    s.image[2].sort((a,b)=>a-b);
    if (line.includes("style = filled")) roots.push(key(s));
    assert.ok(!vertices.has(node[1]));
    vertices.set(node[1],{...s,out:[]});
  }
  assert.equal(vertices.size,count);
  const size = images[0][1].length;
  assert.deepEqual(roots.sort(),[0,...slots(size)].map(watch=>
    key({image:images[0],last:[0,0,0,0,0],watch,turn:0,billed:size})).sort(),"Changed initial images");
  for (const [a,b] of edges) vertices.get(a).out.push(key(vertices.get(b)));
  const ids = new Map(images.map((x,i)=>[JSON.stringify(x),i]));
  assert.equal(ids.size,images.length);
  assert.equal(batch.nodes.reduce((n,s)=>n+s.steps.length,0),batch.edges);
  const visited = new Set();
  for (const s of vertices.values()) {
    const id=ids.get(JSON.stringify(s.image)), n=batch.nodes[id], [state,q]=s.image;
    assert.ok(n,"Unknown control image");
    visited.add(id);
    const want = n.done ? [key(s)] : [];
    for (const {slot,reply,entered,to} of n.steps) {
      const tag=batch.tags.indexOf(reply)+1;
      const rule=rules.find(r=>r[0]===state && r[1]===tag);
      // Keep the actual ordinal of every old attempt still live.
      const keep=entered ? [] : slots(q.length).filter(i=>i!==slot+1);
      const next=images[to][1].length;
      const marks=s.watch ? [keep.indexOf(s.watch)+1] : [0,...slots(next)];
      const last=[slot+1,tag,Number(entered),q[slot],rule[5]];
      const billed=Math.min(5,s.billed+next-keep.length);
      for (const watch of marks) want.push(key({image:images[to],last,watch,turn:1-s.turn,billed}));
    }
    assert.deepEqual(s.out.sort(),want.sort(),"Changed labelled choices for "+key(s));
  }
  assert.equal(visited.size,images.length);
  return {images:images.length,choices:batch.edges,states:vertices.size,edges:edges.length};
}
