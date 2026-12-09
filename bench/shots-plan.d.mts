// Types for shots-plan.mjs, for the tests that import it.

export type Phase =
  | "main"
  | "states"
  | "git-missing"
  | "sessions"
  | "operations"
  | "commits"
  | "staging"
export type Language = "en" | "zh-Hans"

/** An element a picture cuts short, as the page recorded it (src/bench/shots-language.ts). */
export interface Cut {
  at: string
  near: string
  width: number
  scrollWidth: number
  text: string
}
export interface Leftover {
  near: string
  text: string
}
export interface Shot {
  file: string
  scheme?: string
  page?: string
  state?: string
  phase?: string
  language?: string
  truncated?: ReadonlyArray<Cut>
  english?: ReadonlyArray<Leftover>
}
export interface Report {
  phase: string
  language?: string
  shots?: number
  partial?: boolean
  [key: string]: unknown
}
export interface Index {
  shots?: ReadonlyArray<Shot>
  reports?: ReadonlyArray<Report>
}
export interface NormalizedIndex {
  shots: Array<Shot & { phase: string | undefined; language: string }>
  reports: Array<Report & { language: string }>
}

/** A listed picture (src/bench/shots-states.ts) with what names it. */
export interface ListedPicture {
  phase: Phase
  scheme: "light" | "dark"
  number: number
  page: string
  state: string
  /** `sessions-drawer` */
  name: string
  /** `85-sessions-drawer` */
  numbered: string
  /** `light-85-sessions-drawer.png`, before any language. */
  file: string
  varies?: string
}
export interface Unmatched {
  pattern: string
  near: Array<string>
  /** Pictures the pattern names outside `--only` or the scheme. */
  elsewhere: number
}

export const PHASES: ReadonlyArray<Phase>
export const LANGUAGES: ReadonlyArray<Language>
export function prefixOf(language: string): string
export function languageOfFile(file: string): Language
export function phasesToRun(only: ReadonlyArray<string> | undefined): Array<Phase>
export function listedPictures(): Array<ListedPicture>
export function splitPatterns(text: string): Array<string>
export function matches(pattern: string, picture: ListedPicture, language?: string): boolean
export function nearNames(
  pattern: string,
  pictures: ReadonlyArray<ListedPicture>,
  options?: { count?: number; language?: string }
): Array<string>
export function chooseTargets(options: {
  patterns: ReadonlyArray<string> | undefined
  only: ReadonlyArray<string> | undefined
  scheme: string | undefined
  language?: string
}): { targets: Array<ListedPicture>; unmatched: Array<Unmatched> }
export function planLaunches(targets: ReadonlyArray<ListedPicture>): {
  phases: Array<Phase>
  files: Map<Phase, Array<string>>
}
export function listLines(pictures: ReadonlyArray<ListedPicture>): Array<string>
export function normalizeIndex(index: Index | undefined): NormalizedIndex
export function launchRecord<R extends { error?: unknown }>(
  report: R,
  options: { targeted: boolean; voided: boolean }
): R & { partial?: true }
export function isComplete(reports: ReadonlyArray<Report>): boolean
export function picturesToDrop(options: {
  files: ReadonlyArray<string>
  language: string
  taken: ReadonlyArray<string>
  complete: boolean
}): Array<string>
export function notTakenAgain(options: {
  expected: ReadonlyArray<string>
  taken: ReadonlyArray<string>
  files: ReadonlyArray<string>
}): { old: Array<string>; absent: Array<string> }
export function mergeIndex(
  previous: Index | undefined,
  run: {
    language: string
    complete?: boolean
    shots: ReadonlyArray<Shot & { phase: string; language: string }>
    reports: ReadonlyArray<Report & { language: string }>
  }
): { shots: Array<Shot>; reports: Array<Report> }
export function compareCuts(
  index: Index | undefined,
  language: string
): Array<{
  file: string
  english: string | null
  truncated: number
  onlyHere: Array<Cut> | null
  englishLeft: ReadonlyArray<Leftover>
}>
