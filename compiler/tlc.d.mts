import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";
export function runTlc(args: string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>;
export function tlcSummary(log: string, status: number | null): { states: number, success: boolean };
