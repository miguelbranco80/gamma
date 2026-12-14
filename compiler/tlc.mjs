// A progress line may show an empty queue before temporal checking is
// complete. Failed runs still need their state counts for counterexamples.
export function tlcSummary(log, status) {
  const lines = log.split(/\r?\n/);
  const index = lines.findLastIndex(l => l.includes(" distinct states found"));
  const last = lines[index] ?? "";
  const states = Number(/([\d,]+) distinct states found/.exec(last)?.[1].replaceAll(",", "") ?? 0);
  const done = lines.lastIndexOf("Model checking completed. No error has been found.");
  const success = status === 0 && done >= 0 && done < index && !log.includes("Error:") &&
    Number.isSafeInteger(states) && states > 0 &&
    /^[\d,]+ states generated, [\d,]+ distinct states found, 0 states left on queue\.$/.test(last);
  return { states, success };
}
