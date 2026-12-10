// Types for launch.mjs, for the tests that import it.
import type { ChildProcess } from "node:child_process"
import type { Readable } from "node:stream"

export const RESULT_MARKER: string
export const ONE_DISPLAY_ENV: string
export const NOT_LAUNCHED_EXIT: number

export type Lid = "open" | "closed"
export interface DisplayProbe {
  lid?: Lid | undefined
  online?: number
  mirrored?: boolean
  problem?: string
}
export interface DisplayVerdict {
  launch: boolean
  reason: string
}
export function parseClamshell(text: string): Lid | undefined
export function parseDisplays(text: string): { online: number; mirrored: boolean } | undefined
export function probeDisplays(): DisplayProbe
export function displayVerdict(
  probe: DisplayProbe | undefined,
  env: Record<string, string | undefined> | undefined
): DisplayVerdict
export interface GateOptions {
  probe?: () => DisplayProbe
  env?: Record<string, string | undefined>
  exit?: (code: number) => never
  log?: (line: string) => void
}
export function gateLaunch(options: GateOptions & { name: string }): DisplayVerdict

export function eachLine(stream: Readable, onLine: (line: string) => void): void
export function findReport(lines: ReadonlyArray<string>): Record<string, unknown> | undefined
export function policyProblem(report: Record<string, unknown> | undefined): string | undefined
export function policyLine(report: Record<string, unknown> | undefined): string
export function judgePolicy<R extends Record<string, unknown>>(report: R): R & { error?: string }
export function launchApp(options: {
  app: string
  env: Record<string, string | undefined>
  check?: string
  limitMs?: number
  killAfterMs?: number
  onLine?: (line: string) => void
  onSpawn?: (child: ChildProcess) => void
  echo?: boolean
  indent?: string
  gate?: GateOptions
}): Promise<Record<string, unknown>>
export function voidReason(report: unknown): string | undefined
export function frozenVoid(
  report: Record<string, unknown>,
  frozen: ReadonlyArray<{ at: string; seconds: number }>,
  lastStep: string
): Record<string, unknown>
export const VOID_EXIT: number
export function failedBeforeVoid(report: unknown): Array<string>
export function voidLine(name: string, reports: ReadonlyArray<unknown>): string
