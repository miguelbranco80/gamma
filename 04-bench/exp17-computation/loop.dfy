// Independent loop control using the same mathematical specification.
method iterative(s: seq<int>, k: G) returns (r: G)
  requires |s| <= Max && ordered(s)
  ensures split(s,k,r,r)
{
  var lo: G := 0;
  var hi: G := |s|;
  while lo < hi
    invariant split(s,k,lo,hi)
    decreases hi - lo
  {
    var mid: G := checked(lo + quotient(checked(hi - lo), 2));
    if s[mid] < k { lo := checked(mid + 1); }
    else { hi := mid; }
  }
  r := lo;
}

// A client must establish the search precondition. Compare two algorithms
// on the same sorted data, including sequences with repeated elements.
method agree(xs: Chain, k: G)
  requires |values(xs)| <= Max
{
  var ys := sort(xs);
  toOrder(ys);
  var s := values(ys);
  assert |s| == |multiset(s)| == |multiset(values(xs))| == |values(xs)|;
  var i := iterative(s,k);
  var j := lowerBound(ys,k);
  if i < j { assert s[i] >= k && s[i] < k; }
  if j < i { assert s[j] >= k && s[j] < k; }
  assert i == j;
}

lemma undo(b: Book, units: G)
  requires total(b) <= Max && 0 < units <= b.free
  ensures release(reserve(b,units)) == b
{
  var after := reserve(b,units);
  assert after.held == More(Cell(units,b.held));
  assert heldUnits(after.held) == units + heldUnits(b.held);
  assert release(after).held == b.held;
  assert release(after).free == b.free;
}
