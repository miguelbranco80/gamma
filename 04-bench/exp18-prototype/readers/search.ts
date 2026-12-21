// Inputs are admitted, sorted arrays of non-negative safe integers.
export function lowerBound(xs: readonly number[], key: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = lo + Math.trunc((hi - lo) / 2);
    if (xs[mid] < key) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}
