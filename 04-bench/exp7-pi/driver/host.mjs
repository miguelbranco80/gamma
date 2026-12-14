// One instance, one process. The experiment supplies the same generated
// client to both hosts. The second host understands no application states.
export function drive(create, opts, mode, id) {
  if (mode === "managed" || mode === "missed-release") {
    const client = create(opts);
    return { client, start: () => client.start(), close: () => client.close() };
  }
  let stopped = true, queued = false, alarm;
  const pending = new Set();
  const client = create({ ...opts, onTrace(step) {
    opts.onTrace?.(step);
    if (mode !== "claims-only") schedule();
  } });
  function schedule() {
    if (stopped || queued) return;
    queued = true;
    queueMicrotask(run);
  }
  function run() {
    queued = false;
    clearTimeout(alarm);
    if (stopped) return;
    const wake = client.runner.wake(id);
    if (wake.kind === "DueAt") {
      alarm = setTimeout(schedule, Math.max(1, wake.dueAtMs - Date.now()));
    } else if (wake.kind === "RunnableNow") {
      const pump = client.runner.pump(id)
        .then(schedule, opts.onPumpError)
        .finally(() => pending.delete(pump));
      pending.add(pump);
      // Claims are durable before pump first awaits I/O. Recheck the
      // timer/lease even if no transition was recorded. Never spin on a
      // rejected claim that left the same row immediately runnable.
      if (mode !== "commits-only" && client.runner.wake(id).kind === "DueAt") schedule();
    }
  }
  return {
    client,
    start() { stopped = false; schedule(); },
    async close() {
      stopped = true;
      clearTimeout(alarm);
      await Promise.allSettled([...pending]);
      await client.close();
    },
  };
}
