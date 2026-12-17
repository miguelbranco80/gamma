// Hand-worked cases. Expected gallery rows below are written separately from event data.
export const order = { tape: "OH-214", length: 130, speaker: "Éloïse" };
export const choosing = "Choose excerpt";
export const publishing = "Publishing";
const waiting = "Awaiting consent";
const live = "Live";
const check = "Check gallery";
const link = "/exhibits/1";

const clip = (start, stop, named = true) => ({ start, stop, named });
const suggestion = (choice, expect = waiting) => ["suggest", { clip: choice }, expect];
const consent = (choice, expect = publishing, who = "Éloïse") => ["consent", { who, clip: choice }, expect];
const withdraw = (expect = "Withdrawn") => ["withdraw", undefined, expect];

const original = clip(12, 31);
const trimmed = clip(13, 31);
const privateCredit = clip(12, 31, false);
const atLimit = clip(30, 120, false);
const last = clip(129, 130);
const tooLong = clip(0, 91);
const empty = clip(27, 27);

const namedRow = ["OH-214", 12, 19, "Éloïse"];
const anonymousRow = ["OH-214", 12, 19, "Anonymous"];
const publish = [suggestion(original), consent(original)];

// Each trace lists the expected public status after each input, final status,
// the single expected call (if any), and the committed link (if any).
export const examples = [
  { name: "named", steps: publish, final: live, row: namedRow, link },
  { name: "anonymous", steps: [suggestion(privateCredit), consent(privateCredit)],
    final: live, row: anonymousRow, link },
  { name: "ninety", steps: [suggestion(atLimit), consent(atLimit)],
    final: live, row: ["OH-214", 30, 90, "Anonymous"], link },
  { name: "lastSecond", steps: [suggestion(last), consent(last)],
    final: live, row: ["OH-214", 129, 1, "Éloïse"], link },
  { name: "empty", steps: [suggestion(empty, choosing), consent(empty, choosing)], final: choosing },
  { name: "reversed", steps: [suggestion(clip(11, 10), choosing)], final: choosing },
  { name: "tooLong", steps: [suggestion(tooLong, choosing)], final: choosing },
  { name: "pastEnd", steps: [suggestion(clip(120, 131), choosing)], final: choosing },
  { name: "revision", steps: [suggestion(original), suggestion(trimmed),
    consent(original, waiting), consent(trimmed)], final: live, row: ["OH-214", 13, 18, "Éloïse"], link },
  { name: "clear", steps: [suggestion(original), suggestion(tooLong, choosing),
    consent(original, choosing)], final: choosing },
  { name: "early", steps: [consent(original, choosing), suggestion(original)], final: waiting },
  { name: "otherPerson", steps: [suggestion(original), consent(original, waiting, "Alex")], final: waiting },
  { name: "creditChange", steps: [suggestion(original), consent(privateCredit, waiting)], final: waiting },
  { name: "trim", steps: [suggestion(original), consent(trimmed, waiting)], final: waiting },
  { name: "shorterEnd", steps: [suggestion(original), consent(clip(12, 30), waiting)], final: waiting },
  { name: "recredit", steps: [suggestion(original), suggestion(privateCredit),
    consent(original, waiting), consent(privateCredit)], final: live, row: anonymousRow, link },
  { name: "withdraw", steps: [suggestion(original), withdraw()], final: "Withdrawn" },
  { name: "withdrawEarly", steps: [withdraw()], final: "Withdrawn" },
  { name: "locked", steps: [...publish, suggestion(trimmed, publishing),
    consent(trimmed), withdraw(publishing)], final: live, row: namedRow, link },
  { name: "refusal", steps: publish, mode: "refuse", final: "Declined", row: namedRow },
  { name: "lostAnswer", steps: publish, mode: "disconnect", final: check, row: namedRow, link },
  { name: "timeout", steps: publish, mode: "silent", final: check, row: namedRow },
];
