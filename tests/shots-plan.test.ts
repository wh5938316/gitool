import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

import {
  type Index,
  PHASES,
  chooseTargets,
  compareCuts,
  isComplete,
  languageOfFile,
  launchRecord,
  listLines,
  listedPictures,
  matches,
  mergeIndex,
  normalizeIndex,
  notTakenAgain,
  phasesToRun,
  picturesToDrop,
  planLaunches,
  splitPatterns,
} from "../bench/shots-plan.mjs"

// The choices bench/shots.mjs makes around its launches: which to make, which pictures a run
// replaces, how the index takes a run in, what the Chinese pictures cut short that the English
// do not. The launches themselves need a window and are not run here.

/** An index as an English run wrote it before pictures carried their phase and language. */
const OLD: Index = {
  shots: [
    { file: "light-01-home-empty.png" },
    { file: "dark-01-home-empty.png" },
    { file: "light-41-repository-missing.png" },
    { file: "light-121-operations-menu.png" },
  ],
  reports: [
    { phase: "main", shots: 2 },
    { phase: "states", shots: 1 },
    { phase: "git-missing", shots: 0 },
    { phase: "operations", shots: 1 },
  ],
}

const shot = (file: string, phase: string, language = "en") => ({ file, phase, language })
const cut = (at: string, text: string) => ({ at, near: "", width: 80, scrollWidth: 120, text })

describe("the shots runner's plan", () => {
  it("runs every phase unless told which", () => {
    expect(phasesToRun(undefined)).toEqual(PHASES)
    expect(phasesToRun([])).toEqual(PHASES)
  })

  it("brings the phases a chosen one builds on, and only those", () => {
    expect(phasesToRun(["git-missing"])).toEqual(["main", "states", "git-missing"])
    expect(phasesToRun(["states"])).toEqual(["main", "states"])
    expect(phasesToRun(["main"])).toEqual(["main"])
    expect(phasesToRun(["sessions"])).toEqual(["sessions"])
    // In launch order, whatever order they were named in.
    expect(phasesToRun(["staging", "states", "operations"])).toEqual([
      "main",
      "states",
      "operations",
      "staging",
    ])
    expect(() => phasesToRun(["mian"])).toThrow(/no such phase: mian/)
  })

  it("tells a picture's language by its name", () => {
    expect(languageOfFile("light-01-home-empty.png")).toBe("en")
    expect(languageOfFile("zh-Hans-light-01-home-empty.png")).toBe("zh-Hans")
  })

  it("reads an index written before pictures carried their phase", () => {
    const { shots, reports } = normalizeIndex(OLD)
    expect(shots.map((s) => [s.file, s.phase, s.language])).toEqual([
      ["light-01-home-empty.png", "main", "en"],
      ["dark-01-home-empty.png", "main", "en"],
      ["light-41-repository-missing.png", "states", "en"],
      ["light-121-operations-menu.png", "operations", "en"],
    ])
    expect(reports.every((report) => report.language === "en")).toBe(true)
    expect(normalizeIndex(undefined)).toEqual({ shots: [], reports: [] })
  })

  it("keeps in the index what this run did not take again", () => {
    const merged = mergeIndex(OLD, {
      language: "en",
      shots: [shot("light-121-operations-menu.png", "operations")],
      reports: [{ phase: "operations", language: "en", shots: 1, check: "shots" }],
    })
    expect(merged.shots.map((s) => s.file)).toEqual(OLD.shots?.map((s) => s.file))
    expect(merged.reports.map((r) => r.phase)).toEqual([
      "main",
      "states",
      "git-missing",
      "operations",
    ])
    expect(merged.reports.at(-1)?.["check"]).toBe("shots")

    // A Chinese run beside the English one: both stay, English first.
    const both = mergeIndex(merged, {
      language: "zh-Hans",
      shots: [
        shot("zh-Hans-light-01-home-empty.png", "main", "zh-Hans"),
        shot("zh-Hans-dark-01-home-empty.png", "main", "zh-Hans"),
      ],
      reports: [{ phase: "main", language: "zh-Hans", shots: 2 }],
    })
    expect(both.shots.map((s) => s.file)).toEqual([
      ...(OLD.shots ?? []).map((s) => s.file),
      "zh-Hans-light-01-home-empty.png",
      "zh-Hans-dark-01-home-empty.png",
    ])
    expect(both.reports.map((r) => [r.language, r.phase].join(":"))).toEqual([
      "en:main",
      "en:states",
      "en:git-missing",
      "en:operations",
      "zh-Hans:main",
    ])
  })

  it("finds what only the Chinese picture cuts short, by where it is", () => {
    const index: Index = {
      shots: [
        {
          ...shot("light-01-home-empty.png", "main"),
          truncated: [cut("body>div:1", "A long name")],
        },
        {
          ...shot("zh-Hans-light-01-home-empty.png", "main", "zh-Hans"),
          truncated: [cut("body>div:1", "很长的名字"), cut("body>p:2", "一句被截断的话")],
          english: [{ near: "[data-x]", text: "Fetch" }],
        },
        { ...shot("zh-Hans-dark-01-home-empty.png", "main", "zh-Hans"), truncated: [] },
      ],
    }
    expect(compareCuts(index, "zh-Hans")).toEqual([
      {
        file: "zh-Hans-light-01-home-empty.png",
        english: "light-01-home-empty.png",
        truncated: 2,
        onlyHere: [cut("body>p:2", "一句被截断的话")],
        englishLeft: [{ near: "[data-x]", text: "Fetch" }],
      },
      // No English picture to compare with.
      {
        file: "zh-Hans-dark-01-home-empty.png",
        english: null,
        truncated: 0,
        onlyHere: null,
        englishLeft: [],
      },
    ])
  })
})

/** The files `--shot` (and `--only`, `--scheme`) choose, in the list's order. */
const chosenFiles = (
  patterns: Array<string>,
  more: { only?: Array<string>; scheme?: string } = {}
) =>
  chooseTargets({ patterns, only: more.only, scheme: more.scheme }).targets.map((each) => each.file)

describe("choosing pictures", () => {
  const all = listedPictures()
  const picture = (file: string) => {
    const found = all.find((each) => each.file === file)
    if (found === undefined) throw new Error(file)
    return found
  }
  const drawer = picture("light-85-sessions-drawer.png")

  it("lists every picture of a full run, light before dark", () => {
    expect(all).toHaveLength(316)
    expect(all.slice(0, 2).map((each) => each.file)).toEqual([
      "light-01-home-empty.png",
      "dark-01-home-empty.png",
    ])
    expect(drawer).toMatchObject({
      phase: "sessions",
      number: 85,
      name: "sessions-drawer",
      numbered: "85-sessions-drawer",
    })
    expect(picture("dark-161-commits-list.png").varies).toMatch(/hash/)
  })

  it("matches a state by its name, with or without its number, a scheme, a file name", () => {
    expect(matches("sessions-drawer", drawer)).toBe(true)
    expect(matches("85-sessions-drawer", drawer)).toBe(true)
    expect(matches("85", drawer)).toBe(true)
    expect(matches("085", drawer)).toBe(true)
    expect(matches("light-85-sessions-drawer.png", drawer)).toBe(true)
    expect(matches("dark-85-sessions-drawer.png", drawer)).toBe(false)
    expect(matches("zh-Hans-light-85-sessions-drawer.png", drawer, "zh-Hans")).toBe(true)
    // Whole names only: a part of one is not it.
    expect(matches("sessions-draw", drawer)).toBe(false)
    expect(matches("drawer", drawer)).toBe(false)
    expect(matches("86-sessions-drawer", drawer)).toBe(false)
  })

  it("takes `*` for any run of characters, and nothing else as special", () => {
    expect(matches("*drawer*", drawer)).toBe(true)
    expect(matches("sessions-*", drawer)).toBe(true)
    expect(matches("8*", drawer)).toBe(true)
    expect(matches("light-*", drawer)).toBe(true)
    expect(matches("sessions.drawer", drawer)).toBe(false)
    expect(chosenFiles(["sessions-page-*"])).toEqual([
      "light-102-sessions-page-branches.png",
      "dark-102-sessions-page-branches.png",
      "light-103-sessions-page-none.png",
      "dark-103-sessions-page-none.png",
      "light-104-sessions-page-gone.png",
      "dark-104-sessions-page-gone.png",
      "light-105-sessions-page-locations.png",
      "dark-105-sessions-page-locations.png",
      "light-114-sessions-page-row-hover.png",
      "dark-114-sessions-page-row-hover.png",
    ])
  })

  it("keeps to --only's phases and --scheme, in the list's order, each picture once", () => {
    expect(chosenFiles(["41"])).toEqual([
      "light-41-update-dialog.png",
      "dark-41-update-dialog.png",
      "light-41-branches-missing.png",
      "dark-41-branches-missing.png",
    ])
    expect(chosenFiles(["41"], { only: ["states"] })).toEqual([
      "light-41-branches-missing.png",
      "dark-41-branches-missing.png",
    ])
    expect(chosenFiles(["sessions-drawer", "85", "*-drawer"], { scheme: "dark" })).toEqual([
      "dark-08-branches-drawer.png",
      "dark-85-sessions-drawer.png",
    ])
    // --scheme alone: every picture of it.
    expect(
      chooseTargets({ patterns: undefined, only: ["commits"], scheme: "light" }).targets
    ).toHaveLength(15)
    expect(splitPatterns(" sessions-drawer, ,85 ,")).toEqual(["sessions-drawer", "85"])
  })

  it("says which patterns name nothing, and what is near them", () => {
    const { targets, unmatched } = chooseTargets({
      patterns: ["sesions-drawr", "sessions-drawer"],
      only: ["commits"],
      scheme: undefined,
    })
    expect(targets).toEqual([])
    expect(unmatched).toHaveLength(2)
    expect(unmatched[0]?.pattern).toBe("sesions-drawr")
    expect(unmatched[0]?.elsewhere).toBe(0)
    // Named outside --only: said so, the nearest from what --only allows.
    expect(unmatched[1]?.elsewhere).toBe(2)
    expect(unmatched[1]?.near.every((name) => name.includes("commits"))).toBe(true)
    const near = chooseTargets({ patterns: ["sesions-drawr"], only: undefined, scheme: undefined })
    expect(near.unmatched[0]?.near[0]).toBe("85-sessions-drawer")
    expect(() => chooseTargets({ patterns: ["x"], only: ["mian"], scheme: undefined })).toThrow(
      /no such phase: mian/
    )
    expect(() => chooseTargets({ patterns: ["x"], only: undefined, scheme: "blue" })).toThrow(
      /no such scheme: blue/
    )
  })

  it("launches the phases with chosen pictures and the ones they build on", () => {
    const plan = planLaunches(
      chooseTargets({
        patterns: ["git-missing-default", "sessions-drawer-moved"],
        only: undefined,
        scheme: "light",
      }).targets
    )
    expect(plan.phases).toEqual(["main", "states", "git-missing", "sessions"])
    expect(Object.fromEntries(plan.files)).toEqual({
      main: [],
      states: [],
      "git-missing": ["light-61-git-missing-default.png"],
      sessions: ["light-90-sessions-drawer-moved.png"],
    })
  })

  it("lists the states phase by phase, with what varies and what a phase builds on", () => {
    const lines = listLines(
      chooseTargets({ patterns: ["82", "41-branches-missing"], only: undefined, scheme: undefined })
        .targets
    )
    expect(lines).toEqual([
      "states: 1 of 6 states, light and dark; builds on main",
      "  41-branches-missing",
      "sessions: 1 of 34 states, light and dark",
      expect.stringMatching(/^ {2}82-sessions-count-tooltip {2}\(varies: an absolute time/),
    ])
    expect(listLines(all).filter((line) => !line.startsWith(" "))).toHaveLength(PHASES.length)
  })
})

/** A launch's report as the runner records it; `void` makes it VOID. */
const record = (
  phase: string,
  more: { error?: string; void?: unknown; shots?: number } = {},
  targeted = false
) =>
  launchRecord(
    { phase, language: "en", shots: 1, ...more },
    { targeted, voided: more.void !== undefined }
  )

/** Each entry's file and the state it was given, to tell this run's from the earlier ones. */
const states = (index: Index) => (index.shots ?? []).map((each) => [each.file, each.state])

describe("replacing pictures only once they are taken again", () => {
  /** An English run's index: main, states and operations whole, and a Chinese picture beside. */
  const before = mergeIndex(undefined, {
    language: "en",
    complete: false,
    shots: [
      { ...shot("light-01-home-empty.png", "main"), state: "before" },
      { ...shot("dark-01-home-empty.png", "main"), state: "before" },
      { ...shot("light-41-repository-missing.png", "states"), state: "before" },
      { ...shot("light-121-operations-menu.png", "operations"), state: "before" },
    ],
    reports: [record("main"), record("states"), record("operations")],
  })
  const withChinese = mergeIndex(before, {
    language: "zh-Hans",
    complete: false,
    shots: [shot("zh-Hans-light-01-home-empty.png", "main", "zh-Hans")],
    reports: [{ ...record("main"), language: "zh-Hans" }],
  })
  const files = [
    "light-01-home-empty.png",
    "dark-01-home-empty.png",
    "light-41-repository-missing.png",
    "light-121-operations-menu.png",
    "light-99-left-over-from-long-ago.png",
    "zh-Hans-light-01-home-empty.png",
    "index.json",
    "index.html",
  ]
  it("tells a launch that walked its phase whole from one that did not", () => {
    expect(record("main")).toEqual({ phase: "main", language: "en", shots: 1 })
    expect(record("main", {}, true).partial).toBe(true)
    expect(record("main", { error: "stopped at a step" }).partial).toBe(true)
    expect(record("main", { void: { reason: "no animation frame" } }).partial).toBe(true)
  })

  it("calls a run complete only when every phase was walked whole", () => {
    const whole = PHASES.map((phase) => record(phase))
    expect(isComplete(whole)).toBe(true)
    // --only, or NOT LAUNCHED before the last launch.
    expect(isComplete(whole.slice(0, -1))).toBe(false)
    expect(isComplete(whole.with(3, record("sessions", { error: "stopped" })))).toBe(false)
    expect(isComplete(whole.with(0, record("main", { void: {} })))).toBe(false)
    // --shot or --scheme.
    expect(isComplete(PHASES.map((phase) => record(phase, {}, true)))).toBe(false)
  })

  it("deletes nothing after a run that was not complete", () => {
    expect(picturesToDrop({ files, language: "en", taken: [], complete: false })).toEqual([])
    expect(
      picturesToDrop({ files, language: "en", taken: ["light-01-home-empty.png"], complete: false })
    ).toEqual([])
  })

  it("leaves a complete run's folder and index as a full run always left them", () => {
    // A full run used to delete every picture in its language first, then take them all.
    const taken = [
      "light-01-home-empty.png",
      "dark-01-home-empty.png",
      "light-41-repository-missing.png",
      "light-121-operations-menu.png",
    ]
    expect(picturesToDrop({ files, language: "en", taken, complete: true })).toEqual([
      "light-99-left-over-from-long-ago.png",
    ])
    expect(picturesToDrop({ files, language: "zh-Hans", taken: [], complete: true })).toEqual([
      "zh-Hans-light-01-home-empty.png",
    ])
    const after = mergeIndex(withChinese, {
      language: "en",
      complete: true,
      shots: [
        shot("light-01-home-empty.png", "main"),
        shot("dark-01-home-empty.png", "main"),
        shot("light-41-repository-missing.png", "states"),
        shot("light-121-operations-menu.png", "operations"),
      ],
      reports: PHASES.map((phase) => record(phase)),
    })
    // Every English entry is this run's, in the order taken; the Chinese one stays.
    expect(states(after)).toEqual([
      ["light-01-home-empty.png", undefined],
      ["dark-01-home-empty.png", undefined],
      ["light-41-repository-missing.png", undefined],
      ["light-121-operations-menu.png", undefined],
      ["zh-Hans-light-01-home-empty.png", undefined],
    ])
    expect(after.reports.map((each) => [each.language, each.phase].join(":"))).toEqual([
      ...PHASES.map((phase) => `en:${phase}`),
      "zh-Hans:main",
    ])
    expect(after.reports.some((each) => each.partial === true)).toBe(false)
  })

  it("keeps what a stopped run did not take again, file and entry, and says which", () => {
    // main walked whole, states VOID before its picture, NOT LAUNCHED before operations.
    const run = {
      language: "en",
      complete: false,
      shots: [shot("light-01-home-empty.png", "main"), shot("dark-01-home-empty.png", "main")],
      reports: [record("main", { shots: 2 }), record("states", { shots: 0, void: {} })],
    }
    expect(isComplete(run.reports)).toBe(false)
    expect(picturesToDrop({ files, language: "en", taken: [], complete: false })).toEqual([])
    const after = mergeIndex(withChinese, run)
    expect(states(after)).toEqual([
      ["light-01-home-empty.png", undefined],
      ["dark-01-home-empty.png", undefined],
      ["light-41-repository-missing.png", "before"],
      ["light-121-operations-menu.png", "before"],
      ["zh-Hans-light-01-home-empty.png", undefined],
    ])
    // main's report is this run's; states keeps its whole one, with the partial one beside it;
    // operations, never launched, keeps its own.
    expect(
      after.reports.map((each) => [each.language, each.phase, each.shots, each.partial ?? false])
    ).toEqual([
      ["en", "main", 2, false],
      ["en", "states", 1, false],
      ["en", "states", 0, true],
      ["en", "operations", 1, false],
      ["zh-Hans", "main", 1, false],
    ])
    expect(
      notTakenAgain({
        expected: [
          "light-01-home-empty.png",
          "dark-01-home-empty.png",
          "light-41-repository-missing.png",
          "light-121-operations-menu.png",
          "light-122-operations-fetch-tooltip.png",
        ],
        taken: ["light-01-home-empty.png", "dark-01-home-empty.png"],
        files,
      })
    ).toEqual({
      old: ["light-41-repository-missing.png", "light-121-operations-menu.png"],
      absent: ["light-122-operations-fetch-tooltip.png"],
    })
  })

  it("replaces chosen pictures in place, and a whole phase's report only by a whole one", () => {
    const chosen = mergeIndex(before, {
      language: "en",
      complete: false,
      shots: [
        { ...shot("dark-01-home-empty.png", "main"), state: "again" },
        shot("dark-02-branches-default.png", "main"),
      ],
      reports: [record("main", { shots: 2 }, true)],
    })
    expect(states(chosen)).toEqual([
      ["light-01-home-empty.png", "before"],
      ["dark-01-home-empty.png", "again"],
      ["dark-02-branches-default.png", undefined],
      ["light-41-repository-missing.png", "before"],
      ["light-121-operations-menu.png", "before"],
    ])
    expect(chosen.reports.map((each) => [each.phase, each.shots, each.partial ?? false])).toEqual([
      ["main", 1, false],
      ["main", 2, true],
      ["states", 1, false],
      ["operations", 1, false],
    ])
    // The next partial one replaces the partial one before it.
    const again = mergeIndex(chosen, {
      language: "en",
      complete: false,
      shots: [],
      reports: [record("main", { shots: 0 }, true)],
    })
    expect(again.reports.map((each) => [each.phase, each.shots, each.partial ?? false])).toEqual([
      ["main", 1, false],
      ["main", 0, true],
      ["states", 1, false],
      ["operations", 1, false],
    ])
    // A whole one (--only main, walked to its end) replaces both.
    const whole = mergeIndex(again, {
      language: "en",
      complete: false,
      shots: [shot("light-01-home-empty.png", "main")],
      reports: [record("main", { shots: 1 })],
    })
    expect(whole.reports.map((each) => [each.phase, each.shots, each.partial ?? false])).toEqual([
      ["main", 1, false],
      ["states", 1, false],
      ["operations", 1, false],
    ])
    expect(states(whole).slice(0, 3)).toEqual([
      ["light-01-home-empty.png", undefined],
      ["dark-01-home-empty.png", "again"],
      ["dark-02-branches-default.png", undefined],
    ])
  })
})

describe("the runner's arguments", () => {
  const runner = resolve(import.meta.dirname, "../bench/shots.mjs")
  // Only arguments that end the runner before it starts or changes anything: never a launch.
  const run = (...args: Array<string>) =>
    spawnSync(process.execPath, [runner, ...args], { encoding: "utf8", timeout: 30_000 })

  // Each case starts node: a generous limit for a busy machine.
  const SPAWNS_MS = 60_000

  it(
    "lists without a folder, and refuses a folder with --list",
    () => {
      const listed = run("--list", "--only", "states")
      expect(listed.status).toBe(0)
      expect(listed.stdout.split("\n")[0]).toBe(
        "states: 6 of 6 states, light and dark; builds on main"
      )
      const refused = run("--list", "somewhere")
      expect(refused.status).toBe(2)
      expect(refused.stderr).toMatch(/^--list takes no folder/)
    },
    SPAWNS_MS
  )

  it(
    "stops before anything is made when a pattern names nothing or an argument is wrong",
    () => {
      const parent = mkdtempSync(join(tmpdir(), "gitool-shots-args-"))
      try {
        const out = join(parent, "pictures")
        const refused = (...args: Array<string>) => {
          const ran = run(...args)
          expect(ran.status).toBe(2)
          return ran.stderr.split("\n")[0]
        }
        expect(refused(out, "--shot", "sesions-drawr")).toMatch(
          /^--shot sesions-drawr: names no picture; nearest: 85-sessions-drawer, /
        )
        expect(refused(out, "--scheme", "blue")).toBe(
          "no such scheme: blue (there are light, dark)"
        )
        expect(refused(out, "--only", "mian")).toMatch(/^no such phase: mian/)
        expect(refused(out, "--language", "fr")).toBe("no such language: fr")
        expect(refused(out, "--shot", ",")).toBe("--shot names no picture")
        expect(refused(out, "--shot", "85", "--against", join(parent, "nowhere"))).toMatch(
          /^--against .*nowhere: no such folder$/
        )
        expect(refused(parent, "--shot", "85", "--against", parent)).toBe(
          "--against names the folder the pictures go to"
        )
        expect(refused()).toBe("no folder to put the pictures in")
        expect(readdirSync(parent)).toEqual([])
      } finally {
        rmSync(parent, { recursive: true, force: true })
      }
    },
    SPAWNS_MS
  )
})
