// Written before review. Never passed to Gamma.
// Each row is the initial order, successive absolute corrections, available
// places and expected quantities at the haulier in the order below.
export const names=["main","a","b","c","d","e","f","g","h"];
export const cases=[
  [ 7,     [], 5, [ 5, 5, 5, 5, 5, 7, 5, 5, 7]],
  [11,    [4], 8, [ 4, 8, 4, 4, 8, 4, 4, 8, 8]],
  [ 3,    [9], 5, [ 5, 9, 5, 5, 3, 9, 5, 5, 9]],
  [ 8,  [2,6], 7, [ 6, 7, 6, 6, 7, 6, 6, 7, 7]],
  [ 2,  [7,3], 4, [ 3, 3, 3, 3, 2, 3, 3, 4, 4]],
  [ 2,    [7], 7, [ 7, 7, 7, 6, 2, 7, 7, 7, 7]],
  [ 2, [93,1],96, [ 1, 1, 1, 1, 2, 1, 1,93,96]],
  [94, [1,96], 1, [ 1, 1, 1, 1, 1,96, 1, 1,96]],
  [96,   [96],96, [96,96,96,95,96,96,96,96,96]]
];

// Which owner requirements have a counterexample in the table?
export const failures={
  main:[], a:["order","space"], b:[], c:["source"], d:["order","source"],
  e:["space"], f:[], g:["order","source"], h:["order","space"]
};

export function broken(order,space,actual) {
  const failed=[];
  if (actual>order) failed.push("order");
  if (actual>space) failed.push("space");
  if (actual!==order && actual!==space) failed.push("source");
  return failed;
}
