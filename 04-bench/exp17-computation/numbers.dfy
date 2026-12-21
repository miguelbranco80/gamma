// Handwritten specifications, lemmas and model of numerical safety.
const Max: int := 9007199254740991
type G = x: int | 0 <= x <= Max witness 0

function checked(x: int): int
  requires -Max <= x <= Max
{ x }
