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

export const PHASES: ReadonlyArray<Phase>
export const LANGUAGES: ReadonlyArray<Language>
export function prefixOf(language: string): string
export function languageOfFile(file: string): Language
export function phasesToRun(only: ReadonlyArray<string> | undefined): Array<Phase>
export function normalizeIndex(index: Index | undefined): NormalizedIndex
export function picturesToDelete(options: {
  files: ReadonlyArray<string>
  index: Index | undefined
  phases: ReadonlyArray<string>
  language: string
}): Array<string>
export function mergeIndex(
  previous: Index | undefined,
  run: {
    language: string
    phases: ReadonlyArray<string>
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
