type Op = "+" | "-" | "*" | "/";

/** The executable integer domain is exactly the safe integers in JS.
 * A rounded intermediate must not escape via a later in-range operation. */
export class ArithmeticError extends RangeError {
  readonly operator: Op;

  constructor(operator: Op, message: string) {
    super("Gamma " + operator + " " + message);
    this.name = "ArithmeticError";
    this.operator = operator;
  }
}

export function arithmetic(op: Op, left: number, right: number): number;
export function arithmetic(op: "+", left: string, right: string): string;
export function arithmetic(op: Op, left: string | number, right: string | number) {
  if (op === "+" && typeof left === "string" && typeof right === "string") return left + right;
  if (typeof left !== "number" || typeof right !== "number" ||
      !Number.isSafeInteger(left) || !Number.isSafeInteger(right)) {
    throw new ArithmeticError(op, "requires safe integer operands");
  }
  let result: number;
  switch (op) {
    case "+": result = left + right; break;
    case "-": result = left - right; break;
    case "*": result = left * right; break;
    case "/":
      if (right === 0) throw new ArithmeticError(op, "division by zero");
      result = Number(BigInt(left) / BigInt(right));
      break;
    default: throw new TypeError("Unknown arithmetic operator");
  }
  if (!Number.isSafeInteger(result)) throw new ArithmeticError(op, "result is outside the safe integer range");
  return result === 0 ? 0 : result;
}
