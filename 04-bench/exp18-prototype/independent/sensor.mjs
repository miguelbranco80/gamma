// A one-metre tank reports the whole percentage points filled.
export function sampleFor(mm) {
  return { percent: Math.floor(mm / 10) }
}
