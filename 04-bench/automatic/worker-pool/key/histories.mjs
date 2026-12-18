// Launch, successive replacement targets, occupied leases, stale answer if any.
// Expected target and terminal status for the original owner rule.
export const histories=[
  [12,      [],18, null,18,"Recorded"],
  [ 6,    [24], 5, null,24,"Recorded"],
  [16,     [9], 9, null, 9,"Recorded"],
  [12,     [0], 0, null, 0,"Recorded"],
  [12,     [0], 3, null, 3,"Recorded"],
  [12,  [20,6], 4,    8, 6,"Check"],
  [ 9,     [3], 7,    3, 7,"Check"],
  [ 5,  [13,0], 4, null, 4,"Recorded"],
  [14,  [21,5],10, null,10,"Recorded"],
  [ 0,[512,32],11, null,32,"Recorded"]
];
