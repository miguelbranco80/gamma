// Only discovery uses this module. Crash and restart workers import
// recover-runtime directly, with the same decision and all rules intact.
export * from "./recover-runtime.mjs";
export { arithmetic, sameValue } from "./value-probe.mjs";
