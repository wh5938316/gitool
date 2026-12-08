// What bench/shots.mjs decides before and after its launches, kept apart so tests can run it:
// which launches a choice of phases needs, which pictures a run replaces, how the index of the
// folder takes a run in, and what the Chinese pictures cut short that the English do not.

/** The launches, in the order they run. */
export const PHASES = [
  "main",
  "states",
  "git-missing",
  "sessions",
  "operations",
  "commits",
  "staging",
]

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
 * The pictures in the folder (`files`) to delete before a run of `phases` in `language`: those
 * the index says those launches took in that language. When every phase runs, every picture in
 * that language goes, the ones no index lists too (as an English run always did).
 */
export function picturesToDelete({ files, index, phases, language }) {
  const pictures = files.filter((file) => file.endsWith(".png"))
  if (PHASES.every((phase) => phases.includes(phase)))
    return pictures.filter((file) => languageOfFile(file) === language)
  const known = new Set(
    normalizeIndex(index)
      .shots.filter((shot) => shot.language === language && phases.includes(shot.phase))
      .map((shot) => shot.file)
  )
  return pictures.filter((file) => known.has(file))
}

/** Where a picture or a report goes in the index: by language, then by phase. */
const rank = (item) => LANGUAGES.indexOf(item.language) * PHASES.length + PHASES.indexOf(item.phase)

/**
 * The folder's index after a run: what earlier runs took in other phases or languages stays,
 * this run's pictures and reports take the place of the ones they replace. Sorted by language,
 * then by phase; within a phase, in the order the pictures were taken.
 */
export function mergeIndex(previous, run) {
  const before = normalizeIndex(previous)
  const replaced = (item) => item.language === run.language && run.phases.includes(item.phase)
  const shots = [...before.shots.filter((shot) => !replaced(shot)), ...run.shots]
  const reports = [...before.reports.filter((report) => !replaced(report)), ...run.reports]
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
