// What bench/shots.mjs decides before and after its launches, kept apart so tests can run it:
// which launches a choice of phases or pictures needs, which pictures a run replaces (only those
// it took again, and after a complete run what is left over), how the index of the folder takes
// a run in, and what the Chinese pictures cut short that the English
// do not. The pictures themselves are listed in src/bench/shots-states.ts, which the check
// takes its numbers from.

import { SHOT_LIST, SHOT_SCHEMES, shotFile } from "../src/bench/shots-states.ts"

/** The launches, in the order they run. */
export const PHASES = SHOT_LIST.map((listed) => listed.phase)

/**
 * Launches on one database, each building on the one before (the runner changes the sample
 * between them): choosing one runs those before it too.
 */
const CHAIN = ["main", "states", "git-missing"]

/** The interface's languages; English pictures keep the names they always had. */
export const LANGUAGES = ["en", "zh-Hans"]

/** What a picture's file name starts with in a language: nothing in English. */
export const prefixOf = (language) => (language === "en" ? "" : `${language}-`)

/** The language a picture is in, by its file name. */
export function languageOfFile(file) {
  for (const language of LANGUAGES)
    if (language !== "en" && file.startsWith(prefixOf(language))) return language
  return "en"
}

/**
 * The launches to make for a choice of phases (`undefined`: all of them), in their order, with
 * what each one builds on. Throws on a phase that does not exist.
 */
export function phasesToRun(only) {
  if (only === undefined || only.length === 0) return [...PHASES]
  const unknown = only.filter((phase) => !PHASES.includes(phase))
  if (unknown.length > 0)
    throw new Error(`no such phase: ${unknown.join(", ")} (there are ${PHASES.join(", ")})`)
  const chosen = new Set(only)
  const last = Math.max(...CHAIN.map((phase, index) => (chosen.has(phase) ? index : -1)))
  for (const phase of CHAIN.slice(0, last + 1)) chosen.add(phase)
  return PHASES.filter((phase) => chosen.has(phase))
}

/**
 * Every listed picture, phase by phase and state by state, light before dark: its phase, scheme,
 * number, page and state, `name` (`sessions-drawer`), `numbered` (`85-sessions-drawer`), `file`
 * (before any language) and why it varies from run to run, if it does.
 */
export function listedPictures() {
  return SHOT_LIST.flatMap((listed) =>
    listed.shots.flatMap((shot, at) => {
      const number = listed.first + at + 1
      const name = `${shot.page}-${shot.state}`
      return SHOT_SCHEMES.map((scheme) => ({
        phase: listed.phase,
        scheme,
        number,
        page: shot.page,
        state: shot.state,
        name,
        numbered: `${String(number).padStart(2, "0")}-${name}`,
        file: shotFile(scheme, number, shot.page, shot.state),
        ...(shot.varies === undefined ? {} : { varies: shot.varies }),
      }))
    })
  )
}

/** `--shot`'s patterns: comma-separated, spaces around them ignored. */
export const splitPatterns = (text) =>
  text
    .split(",")
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern !== "")

/**
 * A `--shot` pattern as it is matched: without `.png`, without the run's language in front
 * (`zh-Hans-`), its scheme (`light-` or `dark-` in front) apart.
 */
function readPattern(pattern, language) {
  let rest = pattern.endsWith(".png") ? pattern.slice(0, -".png".length) : pattern
  const prefix = prefixOf(language)
  if (prefix !== "" && rest.startsWith(prefix)) rest = rest.slice(prefix.length)
  const scheme = SHOT_SCHEMES.find((each) => rest.startsWith(`${each}-`))
  if (scheme !== undefined) rest = rest.slice(scheme.length + 1)
  return { rest, scheme }
}

const escapeRegExp = (text) => text.replaceAll(/[.+?^$|()[\]{}\\]/g, "\\$&")
const globToRegExp = (glob) => new RegExp(`^${glob.split("*").map(escapeRegExp).join(".*")}$`)

/**
 * Whether a `--shot` pattern names a picture: its state's name with or without the number in
 * front (`sessions-drawer`, `85-sessions-drawer`), `*` for any run of characters; a number
 * alone names every picture with that number; `light-` or `dark-` in front keeps to that
 * scheme; `.png` and the run's language in front are allowed (a file name as printed).
 */
export function matches(pattern, picture, language = "en") {
  const { rest, scheme } = readPattern(pattern, language)
  if (scheme !== undefined && scheme !== picture.scheme) return false
  if (/^\d+$/.test(rest)) return Number(rest) === picture.number
  const glob = globToRegExp(rest)
  return glob.test(picture.name) || glob.test(picture.numbered)
}

/** Edits between two strings (Levenshtein). */
function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, at) => at)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1)
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    previous = row
  }
  return previous[b.length]
}

/** The listed states nearest a pattern that names none (`85-sessions-drawer` style), at most `count`. */
export function nearNames(pattern, pictures, { count = 6, language = "en" } = {}) {
  const core = readPattern(pattern, language).rest.replace(/^\d+-/, "").replaceAll("*", "")
  const words = core.split("-").filter((word) => word.length >= 3)
  const seen = new Map()
  for (const picture of pictures) seen.set(picture.numbered, picture.name)
  return [...seen]
    .map(([numbered, name]) => ({
      numbered,
      score: distance(core, name) - 4 * words.filter((word) => name.includes(word)).length,
    }))
    .toSorted((a, b) => a.score - b.score || a.numbered.localeCompare(b.numbered))
    .slice(0, count)
    .map((near) => near.numbered)
}

/**
 * The pictures `--shot` (patterns, or undefined for every one) and `--scheme` (undefined for
 * both) ask for, among the phases `--only` names (undefined for all; the phases they build on
 * are not searched), in the list's order. `unmatched`: each pattern that names none of them,
 * with the nearest names and how many pictures it names outside `--only` or the scheme.
 * Throws on a phase or scheme that does not exist.
 */
export function chooseTargets({ patterns, only, scheme, language = "en" }) {
  if (only !== undefined) phasesToRun(only)
  if (scheme !== undefined && !SHOT_SCHEMES.includes(scheme))
    throw new Error(`no such scheme: ${scheme} (there are ${SHOT_SCHEMES.join(", ")})`)
  const all = listedPictures()
  const pool = all.filter(
    (picture) =>
      (only === undefined || only.length === 0 || only.includes(picture.phase)) &&
      (scheme === undefined || picture.scheme === scheme)
  )
  if (patterns === undefined) return { targets: pool, unmatched: [] }
  const chosen = new Set()
  const unmatched = []
  for (const pattern of patterns) {
    const named = pool.filter((picture) => matches(pattern, picture, language))
    for (const picture of named) chosen.add(picture.file)
    if (named.length > 0) continue
    const elsewhere = all.filter((picture) => matches(pattern, picture, language)).length
    unmatched.push({ pattern, near: nearNames(pattern, pool, { language }), elsewhere })
  }
  return { targets: pool.filter((picture) => chosen.has(picture.file)), unmatched }
}

/**
 * The launches for a set of targets: the phases that have any, with those they build on, and
 * for each launched phase the file names it is to save (none for a phase only built on).
 */
export function planLaunches(targets) {
  const phases = phasesToRun([...new Set(targets.map((picture) => picture.phase))])
  const files = new Map(phases.map((phase) => [phase, []]))
  for (const picture of targets) files.get(picture.phase).push(picture.file)
  return { phases, files }
}

/** What `--list` prints: each phase's states in the order they are taken, the chosen only. */
export function listLines(pictures) {
  const lines = []
  for (const phase of PHASES) {
    const ofPhase = pictures.filter((picture) => picture.phase === phase)
    if (ofPhase.length === 0) continue
    const listed = SHOT_LIST.find((each) => each.phase === phase)
    const schemes = new Set(ofPhase.map((picture) => picture.scheme))
    const builds = CHAIN.includes(phase) ? CHAIN.slice(0, CHAIN.indexOf(phase)) : []
    lines.push(
      `${phase}: ${new Set(ofPhase.map((picture) => picture.name)).size} of ${listed.shots.length} states, ${[...schemes].join(" and ")}${builds.length > 0 ? `; builds on ${builds.join(", ")}` : ""}`
    )
    const seen = new Set()
    for (const picture of ofPhase) {
      if (seen.has(picture.numbered)) continue
      seen.add(picture.numbered)
      lines.push(
        `  ${picture.numbered}${picture.varies === undefined ? "" : `  (varies: ${picture.varies})`}`
      )
    }
  }
  return lines
}

/**
 * An index as it was written, every picture with its phase and language. Indexes written before
 * pictures carried them list the pictures in launch order, each launch's report with how many
 * it took, so the phase of each follows from the counts.
 */
export function normalizeIndex(index) {
  const reports = (index?.reports ?? []).map((report) => ({
    ...report,
    language: report.language ?? "en",
  }))
  const phases = reports.flatMap((report) =>
    Array.from({ length: typeof report.shots === "number" ? report.shots : 0 }, () => report.phase)
  )
  const shots = (index?.shots ?? []).map((shot, at) => ({
    ...shot,
    phase: shot.phase ?? phases[at],
    language: shot.language ?? languageOfFile(shot.file),
  }))
  return { shots, reports }
}

/**
 * A launch's report as the index keeps it: `partial: true` when the launch did not walk its whole
 * phase (pictures chosen with --shot or --scheme, an error, a picture the list has that it did
 * not take, or VOID), so it does not stand for the phase.
 */
export function launchRecord(report, { targeted, voided }) {
  const partial = targeted || voided || report.error !== undefined
  return partial ? { ...report, partial: true } : report
}

/**
 * Whether a run took every listed picture in its language: every phase launched, each walked
 * whole (no report `partial`). Only such a run clears what no longer belongs in the folder.
 */
export function isComplete(reports) {
  return PHASES.every((phase) =>
    reports.some((report) => report.phase === phase && report.partial !== true)
  )
}

/**
 * The pictures to delete from the folder (`files`, the names in it) after a run in `language`
 * that took `taken`: when the run is `complete`, every picture in that language it did not take
 * (left by earlier runs, under names the list no longer has), so the folder holds what a full
 * run always left; after any other run, none. Pictures are never deleted before they are taken
 * again: a run that stops (NOT LAUNCHED, VOID, an error) leaves the earlier ones where they are.
 */
export function picturesToDrop({ files, language, taken, complete }) {
  if (!complete) return []
  const kept = new Set(taken)
  return files.filter(
    (file) => file.endsWith(".png") && languageOfFile(file) === language && !kept.has(file)
  )
}

/**
 * Of the pictures a run was to take (`expected`), those it did not: `old`, still the earlier
 * picture in the folder (`files`), and `absent`, with none there.
 */
export function notTakenAgain({ expected, taken, files }) {
  const took = new Set(taken)
  const there = new Set(files)
  const left = expected.filter((file) => !took.has(file))
  return {
    old: left.filter((file) => there.has(file)),
    absent: left.filter((file) => !there.has(file)),
  }
}

/** Where a picture or a report goes in the index: by language, then by phase. */
const rank = (item) => LANGUAGES.indexOf(item.language) * PHASES.length + PHASES.indexOf(item.phase)

/**
 * The folder's index after a run: what the run took takes the place of what it replaces, the
 * rest stays. A `complete` run (see `isComplete`) replaces everything in its language, as a full
 * run always did. Any other replaces the pictures it took, each in its place (one it did not
 * take again keeps its entry, as its file stays); a launch's report replaces the phase's reports
 * in that language, or, when `partial`, only the partial ones before it, so a whole phase's
 * report, with its findings, stays until the whole phase is taken again. Sorted by language,
 * then by phase; within a phase, in the order the pictures were taken.
 */
export function mergeIndex(previous, run) {
  const before = normalizeIndex(previous)
  let shots
  let reports
  if (run.complete === true) {
    const replaced = (item) => item.language === run.language
    shots = [...before.shots.filter((shot) => !replaced(shot)), ...run.shots]
    reports = [...before.reports.filter((report) => !replaced(report)), ...run.reports]
  } else {
    const taken = new Map(run.shots.map((shot) => [shot.file, shot]))
    const known = new Set(before.shots.map((shot) => shot.file))
    shots = [
      ...before.shots.map((shot) => taken.get(shot.file) ?? shot),
      ...run.shots.filter((shot) => !known.has(shot.file)),
    ]
    const replaced = (report) =>
      report.language === run.language &&
      run.reports.some(
        (each) => each.phase === report.phase && (each.partial !== true || report.partial === true)
      )
    reports = [...before.reports.filter((report) => !replaced(report)), ...run.reports]
  }
  return {
    shots: shots
      .map((shot, at) => ({ shot, at }))
      .toSorted((a, b) => rank(a.shot) - rank(b.shot) || a.at - b.at)
      .map(({ shot }) => shot),
    reports: reports
      .map((report, at) => ({ report, at }))
      .toSorted((a, b) => rank(a.report) - rank(b.report) || a.at - b.at)
      .map(({ report }) => report),
  }
}

/**
 * For each picture in `language`, what it cuts short (`truncated`, as the page recorded it at
 * the picture) and which of those the same picture in English does not cut short (`onlyHere`,
 * by where the element is: its text differs between the languages), and the English left in
 * it. `english: null` when the English picture is not in the index (nothing to compare with).
 */
export function compareCuts(index, language) {
  const { shots } = normalizeIndex(index)
  const englishByName = new Map(
    shots.filter((shot) => shot.language === "en").map((shot) => [shot.file, shot])
  )
  const prefix = prefixOf(language)
  return shots
    .filter((shot) => shot.language === language)
    .map((shot) => {
      const english = englishByName.get(shot.file.slice(prefix.length))
      const there = new Set((english?.truncated ?? []).map((cut) => cut.at))
      const truncated = shot.truncated ?? []
      return {
        file: shot.file,
        english: english === undefined ? null : english.file,
        truncated: truncated.length,
        onlyHere:
          english?.truncated === undefined ? null : truncated.filter((cut) => !there.has(cut.at)),
        englishLeft: shot.english ?? [],
      }
    })
}
