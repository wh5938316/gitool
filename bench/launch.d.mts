// Types for launch.mjs, for the tests that import it.
import type { Readable } from "node:stream"

export const RESULT_MARKER: string
export function eachLine(stream: Readable, onLine: (line: string) => void): void
export function findReport(lines: ReadonlyArray<string>): Record<string, unknown> | undefined
export function voidReason(report: unknown): string | undefined
export function frozenVoid(
  report: Record<string, unknown>,
  frozen: ReadonlyArray<{ at: string; seconds: number }>,
  lastStep: string
): Record<string, unknown>
export const VOID_EXIT: number
export function failedBeforeVoid(report: unknown): Array<string>
export function voidLine(name: string, reports: ReadonlyArray<unknown>): string
