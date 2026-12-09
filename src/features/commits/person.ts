/**
 * The people a commit names (its author, its co-authors), drawn without asking anyone: an
 * agent recognised by its address gets its tool's mark, anyone else their initials on a colour
 * of their own. A picture from elsewhere (GitHub's, later) takes their place when one is known.
 */
import type { CommitPerson } from "@/lib/bindings/CommitPerson"
import type { CommitSummary } from "@/lib/bindings/CommitSummary"

/** Which tool's mark an agent gets (`src/components/brand-icons.tsx`). */
export type AgentMark = "claude"

/**
 * The agents recognised, by the address their commits name them with (compared whatever its
 * case). Only addresses known to be theirs: Claude Code signs its co-authored commits
 * `Co-Authored-By: Claude … <noreply@anthropic.com>`.
 */
export const AGENTS: ReadonlyArray<{ email: string; mark: AgentMark }> = [
  { email: "noreply@anthropic.com", mark: "claude" },
]

export function agentOf(email: string): AgentMark | undefined {
  const address = email.trim().toLowerCase()
  if (address === "") return undefined
  return AGENTS.find((agent) => agent.email === address)?.mark
}

/** The palette's tones a face is drawn in (how each looks is index.css's, per colour scheme). */
export const FACE_TONES = 5

/**
 * A tone for a person that stays theirs: from their address whatever its case (FNV-1a), or
 * their name when they have no address.
 */
export function faceTone(person: Pick<CommitPerson, "name" | "email">): number {
  const key = person.email.trim() === "" ? person.name.trim() : person.email.trim().toLowerCase()
  let hash = 0x811c9dc5
  for (const unit of new TextEncoder().encode(key)) {
    hash ^= unit
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash % FACE_TONES
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const first = (word: string) => graphemes.segment(word)[Symbol.iterator]().next().value?.segment

/** Han, kana and hangul: a name in these is not split into words by spaces. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * Up to two letters for a person's face (`most`: one for a small face): the first of their
 * first and last words ("Ada Lovelace" → "AL"; words without a letter, such as a version, are
 * skipped), one for a single word ("ada" → "A"), the first character of a name in Chinese,
 * Japanese or Korean ("张三" → "张"). Without a name, the address's first letter; without
 * either, "?". Brackets and the like around words are skipped ("dependabot[bot]" → "D").
 */
export function initials(person: Pick<CommitPerson, "name" | "email">, most: 1 | 2 = 2): string {
  const name = person.name.trim()
  if (name !== "" && CJK.test(name)) {
    const letter = first(name.replaceAll(/[^\p{L}\p{N}]/gu, ""))
    if (letter !== undefined) return letter
  }
  const all = name
    .split(/\s+/)
    .map((word) => word.replaceAll(/[^\p{L}\p{N}]/gu, ""))
    .filter((word) => word !== "")
  // A version or a number is no part of a name ("Claude Opus 5.5" → "CO"), unless it is all.
  const lettered = all.filter((word) => /\p{L}/u.test(word))
  const words = lettered.length > 0 ? lettered : all
  const letters = [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((word) => (word === undefined ? undefined : first(word)))
    .filter((letter) => letter !== undefined)
    .slice(0, most)
  if (letters.length > 0) return letters.join("").toLocaleUpperCase()
  const address = first(person.email.trim().replaceAll(/[^\p{L}\p{N}]/gu, ""))
  return address === undefined ? "?" : address.toLocaleUpperCase()
}

/** What a person is called on screen: their name, else their address. */
export function shownName(person: Pick<CommitPerson, "name" | "email">): string {
  return person.name.trim() !== "" ? person.name : person.email
}

/** Everyone a commit names: its author first, then its co-authors as the trailers order them. */
export function peopleOf(commit: Pick<CommitSummary, "author" | "coAuthors">): Array<CommitPerson> {
  return [commit.author, ...commit.coAuthors]
}
