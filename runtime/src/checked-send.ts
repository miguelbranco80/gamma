import type { SendContext, SendReply } from "./types.ts";

type Attempt = Pick<SendContext, "instanceId" | "attemptId" | "claimGen">;
type Send<A, R extends SendReply> = (args: A, context: SendContext) => Promise<R>;

export class EvidenceError extends Error {
  readonly phase: "request" | "reply";
  constructor(phase: "request" | "reply") {
    super("Unverified external " + phase);
    this.name = "EvidenceError";
    this.phase = phase;
  }
}

/** Bind a transport to independent, synchronous application checks.
 * Keep the original attempt and request separate from mutable adapter data.
 * This is a trusted adapter wrapper, not process isolation. */
export function checkedSend<A, R extends SendReply>(
  transport: Send<A, R>,
  checks: {
    authorize(args: NoInfer<A>, attempt: Attempt): boolean;
    verify(args: NoInfer<A>, reply: NoInfer<R>, attempt: Attempt): boolean;
  },
): Send<A, R> {
  return async (args, context) => {
    const { instanceId, attemptId, claimGen } = context;
    const attempt = Object.freeze({ instanceId, attemptId, claimGen });
    const request = structuredClone(args);
    if (checks.authorize(structuredClone(request), attempt) !== true) throw new EvidenceError("request");
    const reply = structuredClone(await transport(structuredClone(request), context));
    if (checks.verify(request, structuredClone(reply), attempt) !== true) throw new EvidenceError("reply");
    return reply;
  };
}
