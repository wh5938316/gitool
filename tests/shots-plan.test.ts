import { describe, expect, it } from "vitest"

import {
  type Index,
  PHASES,
  compareCuts,
  languageOfFile,
  mergeIndex,
  normalizeIndex,
  phasesToRun,
  picturesToDelete,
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

  it("deletes only the pictures a run takes again", () => {
    const files = [
      "light-01-home-empty.png",
      "dark-01-home-empty.png",
      "light-41-repository-missing.png",
      "light-121-operations-menu.png",
      "zh-Hans-light-121-operations-menu.png",
      "light-99-left-over-from-long-ago.png",
      "index.json",
    ]
    expect(picturesToDelete({ files, index: OLD, phases: ["operations"], language: "en" })).toEqual(
      ["light-121-operations-menu.png"]
    )
    expect(
      picturesToDelete({ files, index: OLD, phases: ["main", "states"], language: "en" })
    ).toEqual([
      "light-01-home-empty.png",
      "dark-01-home-empty.png",
      "light-41-repository-missing.png",
    ])
    // Chinese pictures of a phase are not English ones: the index does not list them yet.
    expect(
      picturesToDelete({ files, index: OLD, phases: ["operations"], language: "zh-Hans" })
    ).toEqual([])
    // Every phase in English: every English picture, as a full run always did; none in Chinese.
    expect(picturesToDelete({ files, index: undefined, phases: PHASES, language: "en" })).toEqual(
      files.filter((file) => file.endsWith(".png") && !file.startsWith("zh-Hans-"))
    )
    expect(
      picturesToDelete({ files, index: undefined, phases: PHASES, language: "zh-Hans" })
    ).toEqual(["zh-Hans-light-121-operations-menu.png"])
  })

  it("keeps in the index what this run did not take again", () => {
    const merged = mergeIndex(OLD, {
      language: "en",
      phases: ["operations"],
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
      phases: ["main"],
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
