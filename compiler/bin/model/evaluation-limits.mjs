// Environmental premises for a checked expression, shared by both profiles.
import { constants } from "node:buffer";

export const clock = (now, ms) => "(<= (- " + (Number.MAX_SAFE_INTEGER - ms) + ") " + now + " " +
  (Number.MAX_SAFE_INTEGER - ms) + ")";

// If L bounds every string read by this expression, the compiler
// supplied fixed + copies * L bounds the longest intermediate. Keep
// this environmental premise separate from the scalar failure goal.
export function checkText(item) {
  const { row, text } = item;
  if (!text || !["proved","clock-margin"].includes(row.status)) return;
  const { fixed, copies, joins } = text;
  const limit = constants.MAX_STRING_LENGTH;
  if (![fixed,copies,joins,limit].every(n => Number.isSafeInteger(n) && n >= 0) || !joins || fixed > limit) {
    row.status = "unsupported";
    delete row.marginMs;
    return;
  }
  const maxInput = copies ? Math.floor((limit - fixed) / copies) : limit;
  row.text = { fixed, copies, joins, limit, maxInput };
  if (maxInput < limit) row.status = "string-margin";
  item.tooLong = "(> (+ " + fixed + " (* " + copies + " " + maxInput + ")) " + limit + ")";
}
