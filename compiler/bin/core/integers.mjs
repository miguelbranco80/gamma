// Gamma's host checks every executable result. Proof-only expressions
// can use mathematical integers. Division truncates toward zero in both.
export const safe = x=>"(<= (- 9007199254740991) "+x+" 9007199254740991)";

export function quotient(x,y) {
  if (/^[1-9][0-9]*$/.test(y))
    return "(let ((n "+x+")) (ite (< n 0) (- (div (- n) "+y+")) (div n "+y+")))";
  return "(let ((n "+x+") (d "+y+")) (let ((q (div (abs n) (abs d)))) "+
    "(ite (= (< n 0) (< d 0)) q (- q))))";
}
