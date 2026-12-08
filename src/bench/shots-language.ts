import { pollUntil } from "@/bench/wait"
import { setPreference } from "@/features/appearance/preferences"
import { LANGUAGES, type Language } from "@/i18n"
import { PROTECTED } from "@/i18n/rules"
import { backend } from "@/lib/backend"

/**
 * The `shots` self-test in a language (bench/shots.mjs --language): the same walk as
 * shots-check.ts, the interface switched to the language first, each picture named with the
 * language in front (`zh-Hans-light-01-home-empty.png`; English pictures keep their names).
 * Every picture also records what it cuts short and, in Chinese, the English left in it: both
 * only reported, never judged. shots-check.ts is left as it is: every picture it takes goes
 * through `backend.selftestSnapshot`, which is swapped for a wrapper for the run (as
 * hold-still.ts swaps the previews) and put back after.
 */

type Report = Record<string, unknown>

/** An element cut short in a picture: where it is (the same in every language), how much. */
export type Cut = { at: string; near: string; width: number; scrollWidth: number; text: string }
/** Text with English and no Chinese in it, in a picture of the Chinese interface. */
export type Leftover = { near: string; text: string }

/** The language the runner asked for; English when it asked for none. */
export function languageOf(args: Record<string, unknown>): Language {
  const asked = args["language"]
  if (asked === undefined) return "en"
  const found = LANGUAGES.find((language) => language === asked)
  if (found === undefined) throw new Error(`no such language: ${JSON.stringify(asked)}`)
  return found
}

/**
 * Where an element is: its path from <body>, each step its tag and its place among the
 * siblings with that tag. The same in both languages for the same state of a page, so the
 * runner can tell which cuts only the Chinese has; its words differ, so they cannot.
 */
export function locate(element: Element): string {
  const steps: Array<string> = []
  for (let at: Element | null = element; at !== null && at !== document.body;) {
    const parent: Element | null = at.parentElement
    const tag = at.tagName.toLowerCase()
    const index =
      parent === null
        ? 0
        : [...parent.children].filter((sibling) => sibling.tagName === at?.tagName).indexOf(at)
    steps.push(`${tag}:${index}`)
    at = parent
  }
  return ["body", ...steps.toReversed()].join(">")
}

/** Attributes that say a state, not what a thing is. */
const STATE_ATTRIBUTES = new Set([
  "data-open",
  "data-closed",
  "data-side",
  "data-align",
  "data-checked",
  "data-unchecked",
  "data-highlighted",
  "data-orientation",
  "data-disabled",
  "data-pressed",
  "data-popup-open",
  "data-starting-style",
  "data-ending-style",
  "data-instant",
  "data-slot",
])

/** The closest element (itself included) with a `data-*` attribute that names it, for a person. */
function near(element: Element): string {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const named = [...at.attributes].find(
      (attribute) => attribute.name.startsWith("data-") && !STATE_ATTRIBUTES.has(attribute.name)
    )
    if (named !== undefined) return `[${named.name}="${named.value.slice(0, 60)}"]`
    const slot = at.getAttribute("data-slot")
    if (slot !== null) return `[data-slot="${slot}"]`
  }
  return ""
}

const short = (text: string) => text.replaceAll(/\s+/g, " ").trim().slice(0, 120)

/**
 * The elements with text whose content is wider than their box (`scrollWidth > clientWidth`):
 * cut short by `truncate` or overflowing. Boxes that scroll on purpose (overflow auto or
 * scroll: the diff, lists, an operation's output) and boxes a pixel wide (text for screen
 * readers) are not; nor is what the page does not draw.
 */
export function cutShort(root: ParentNode = document.body): Array<Cut> {
  const found: Array<Cut> = []
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    if (element.scrollWidth <= element.clientWidth) continue
    if (element.clientWidth <= 1 || element.clientHeight <= 1) continue
    const text = short(element.textContent)
    if (text === "") continue
    const style = getComputedStyle(element)
    if (style.overflowX === "auto" || style.overflowX === "scroll") continue
    if (style.visibility === "hidden") continue
    found.push({
      at: locate(element),
      near: near(element),
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
      text,
    })
  }
  return found
}

const HAN = /[㐀-鿿]/
/** Text that is code, a path, or in another language on purpose ("English" in Settings). */
const NOT_WORDS = 'code, pre, kbd, samp, script, style, [data-path-label], [lang]:not([lang^="zh"])'

/** Whether a text still has English once names, paths, hashes and numbers are out. */
function hasEnglish(text: string): boolean {
  let rest = ` ${text} `.replaceAll(/\s\S*[/~.\\]\S*(?=\s)/g, " ")
  for (const name of [...PROTECTED, "English"].toSorted((a, b) => b.length - a.length))
    rest = rest.replaceAll(new RegExp(`(?<![A-Za-z])${name}(?:s|es)?(?![A-Za-z])`, "g"), " ")
  rest = rest.replaceAll(/\b[0-9a-f]{7,40}\b/g, " ")
  return /[A-Za-z]{2,}/.test(rest)
}

/**
 * The text nodes the page draws that have English and no Chinese in them, once names, paths
 * and code are set aside. In a picture of the Chinese interface these are words left
 * untranslated, the core's or git's own words, or the sample's (branch names, commit
 * subjects, notes): the report lists them all, for a person to tell apart.
 */
export function englishLeft(root: Node = document.body): Array<Leftover> {
  const found: Array<Leftover> = []
  const seen = new Set<string>()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = short(node.textContent ?? "")
    if (text === "" || HAN.test(text) || !hasEnglish(text)) continue
    const parent = node.parentElement
    if (parent === null || parent.closest(NOT_WORDS) !== null) continue
    if (!parent.checkVisibility()) continue
    const where = near(parent)
    const key = `${where}\u0000${text}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({ near: where, text })
  }
  return found
}

/**
 * Runs `run` (the shots check) in the language `args` asks for; see the top of this file.
 * The report is the check's own, with `language`, and each picture's file name prefixed and
 * its `truncated` (and, in Chinese, `english`) added.
 */
export async function runShotsInLanguage(
  args: Record<string, unknown>,
  run: () => Promise<Report>
): Promise<Report> {
  const language = languageOf(args)
  const prefix = language === "en" ? "" : `${language}-`
  const seen = new Map<string, { truncated: Array<Cut>; english?: Array<Leftover> }>()
  const take = backend.selftestSnapshot
  backend.selftestSnapshot = (name) => {
    // Read as the picture is taken: the page is as the picture shows it.
    seen.set(name, {
      truncated: cutShort(),
      ...(language === "en" ? {} : { english: englishLeft() }),
    })
    return take(`${prefix}${name}`)
  }
  let report: Report
  try {
    if (language !== "en") {
      setPreference("language", language)
      if (!(await pollUntil(() => document.documentElement.lang === language, 5000)))
        throw new Error(`the interface did not switch to ${language}`)
    }
    report = await run()
  } finally {
    backend.selftestSnapshot = take
  }
  report["language"] = language
  const shots: unknown = report["shots"]
  if (Array.isArray(shots))
    for (const shot of shots) {
      if (!isRecord(shot) || typeof shot["file"] !== "string") continue
      const file = shot["file"]
      Object.assign(shot, { file: `${prefix}${file}`, ...seen.get(file) })
    }
  return report
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null
