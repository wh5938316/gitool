/**
 * A commit's subject read as a Conventional Commit (https://www.conventionalcommits.org):
 * `type(scope)!: description`. Only that shape is taken apart; anything else (a merge's
 * "Merge branch …", `Revert "…"`, a plain sentence, "Note: …" with a capital, a space before
 * the colon) is shown as written. The subject itself stays what is copied, searched and read
 * out: this only decides how it is drawn.
 */

export type ConventionalSubject = {
  /** As written: always lower case (a capital is a sentence, not a type). */
  type: string
  /** Without its parentheses; null when there is none. */
  scope: string | null
  /** A `!` before the colon: the commit breaks something that used to work. */
  breaking: boolean
  description: string
}

/** A type longer than this is a word of a sentence that happens to end in a colon. */
const MOST_TYPE_CHARS = 12
/** A scope longer than this is not one. */
const MOST_SCOPE_CHARS = 48

/**
 * The type: lower-case letters and digits, words joined by single hyphens, starting with a
 * letter. The scope: anything but parentheses and line breaks. Then an optional `!`, a colon
 * straight after, at least one space, and something after that.
 */
const SHAPE = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:\(([^()\r\n]*)\))?(!)?: +(\S.*)$/s

/** `subject` taken apart, or null when it is not a Conventional Commit's. */
export function parseSubject(subject: string): ConventionalSubject | null {
  const match = SHAPE.exec(subject.trim())
  if (match === null) return null
  const [, type = "", scope, breaking, description = ""] = match
  if (type.length > MOST_TYPE_CHARS) return null
  const trimmedScope = scope?.trim()
  if (trimmedScope !== undefined && (trimmedScope === "" || trimmedScope.length > MOST_SCOPE_CHARS))
    return null
  return {
    type,
    scope: trimmedScope ?? null,
    breaking: breaking === "!",
    description: description.trim(),
  }
}

/**
 * How a type's tag is coloured: one of the palette's own tones (index.css), so both colour
 * schemes have it. The common types share tones by what they mean (new, a fix, speed or a
 * revert, a reshaping or words, the upkeep); a type not in the list is a plain outline.
 */
export type TypeTone = "ok" | "err" | "warn" | "tint" | "neutral" | "plain"

const TYPE_TONES: Readonly<Record<string, TypeTone>> = {
  feat: "ok",
  fix: "err",
  perf: "warn",
  revert: "warn",
  refactor: "tint",
  docs: "tint",
  style: "neutral",
  test: "neutral",
  build: "neutral",
  ci: "neutral",
  chore: "neutral",
}

/** The common types, in the order the tones are listed above. */
export const KNOWN_TYPES: ReadonlyArray<string> = Object.keys(TYPE_TONES)

export function typeTone(type: string): TypeTone {
  return Object.hasOwn(TYPE_TONES, type) ? (TYPE_TONES[type] ?? "plain") : "plain"
}
