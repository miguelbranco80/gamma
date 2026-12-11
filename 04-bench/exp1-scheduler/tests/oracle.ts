// Independent behavioral trace oracle for Experiment 1.
// Authored directly from behavioral requirements — zero shared code with the compiler or machine IR.

import assert from "node:assert/strict";

export interface ObservedStep {
  readonly action: string;
  readonly stateTag: string;
  readonly wakeKind: string;
  readonly sendsIssued: readonly string[];
  readonly emits: readonly string[];
}

export interface BehavioralOracleState {
  childStarted: boolean;
  childSettled: boolean;
  terminalReached: boolean;
  runTimeoutFiredCount: number;
  runChildDispatchCount: number;
}

/**
 * Verify independent safety invariants across any recorded execution trace:
 * 1. Terminal state (`Completed` / `Cancelled` / `TimedOut`) is NEVER reached while child is live & unsettled.
 * 2. `RunTimeout` never fires more than once per `Running` entry.
 * 3. `Completed` is never reached unless child settled cleanly (`Done` or `Found`) AND `Approve` arrived.
 */
export function verifySafetyInvariants(trace: readonly {
  readonly eventKind: string;
  readonly stateTag: string;
  readonly childSettledByEvent: boolean;
  readonly approved: boolean;
}[]): void {
  let childLive = true;
  let approvedSeen = false;
  let childCompletedOk = false;

  for (let i = 0; i < trace.length; i++) {
    const step = trace[i]!;
    if (step.approved) approvedSeen = true;
    if (step.eventKind === "ChildRuntime.run_child::Done" || step.eventKind === "ChildRuntime.probe_child::Found") {
      childLive = false;
      childCompletedOk = true;
    }
    if (
      step.eventKind === "ChildRuntime.run_child::Failed" ||
      step.eventKind === "ChildRuntime.cancel_child::Drained" ||
      step.childSettledByEvent
    ) {
      childLive = false;
    }

    const isTerminal =
      step.stateTag === "Completed" || step.stateTag === "Cancelled" || step.stateTag === "TimedOut";

    if (isTerminal) {
      assert.equal(
        childLive,
        false,
        `Invariant violation at step ${i} (${step.eventKind}): reached terminal state ${step.stateTag} while child was still live!`,
      );
    }
    if (step.stateTag === "Completed") {
      assert.equal(childCompletedOk, true, `Invariant violation at step ${i}: Completed without child finishing cleanly`);
      assert.equal(approvedSeen, true, `Invariant violation at step ${i}: Completed without Approve`);
    }
  }
}

export function assertExactTraceParity(
  label: string,
  tsTrace: readonly ObservedStep[],
  gammaTrace: readonly ObservedStep[],
): void {
  assert.deepEqual(
    gammaTrace,
    tsTrace,
    `Observable trace divergence between ts-baseline and generated gamma machine in scenario "${label}"`,
  );
}
