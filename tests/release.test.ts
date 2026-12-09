import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  INSTALL_HEADING,
  INSTALL_STEPS,
  PLACES,
  changesOnly,
  checkVersions,
  compareVersions,
  decide,
  isReleaseVersion,
  readVersions,
  releaseNotes,
  setVersion,
} from "../scripts/release/version.ts"

// The app's version (scripts/release/version.ts): the five places agree, the version is one a
// release takes, the script that changes it changes nothing else, and the decision the release
// workflow makes from it and the tags.

const root = resolve(import.meta.dirname, "..")
const FILES = [...new Set(PLACES.map((place) => place.file))]

const copies: Array<string> = []
afterEach(() => {
  for (const copy of copies.splice(0)) rmSync(copy, { recursive: true, force: true })
})

/** The files that hold the version, copied into a fresh temporary folder. */
function copyOfVersionFiles(): string {
  const copy = mkdtempSync(join(tmpdir(), "gitool-version-"))
  copies.push(copy)
  for (const file of FILES) {
    mkdirSync(dirname(join(copy, file)), { recursive: true })
    cpSync(join(root, file), join(copy, file))
  }
  return copy
}

/** The lines of `file` that differ between the repository and `copy` (same line count). */
function changedLines(copy: string, file: string): Array<string> {
  const before = readFileSync(join(root, file), "utf8").split("\n")
  const after = readFileSync(join(copy, file), "utf8").split("\n")
  expect(after.length).toBe(before.length)
  return after.filter((line, index) => line !== before[index])
}

describe("the version in the repository", () => {
  it("is the same release version in every place", () => {
    const checked = checkVersions()
    expect(checked.problems).toEqual([])
    expect(readVersions().map((reading) => reading.version)).toEqual(
      PLACES.map(() => checked.version)
    )
  })
})

describe("release versions", () => {
  it("takes MAJOR.MINOR.PATCH with digits only", () => {
    for (const good of ["0.1.0", "1.0.0", "10.20.30", "0.0.0"])
      expect(isReleaseVersion(good)).toBe(true)
    for (const bad of [
      "",
      "1",
      "1.0",
      "v1.0.0",
      "01.0.0",
      "1.00.0",
      "1.0.0-beta.1",
      "1.0.0+5",
      " 1.0.0",
    ])
      expect(isReleaseVersion(bad)).toBe(false)
  })

  it("compares by number, not by text", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0)
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0)
    expect(compareVersions("1.2.3", "1.10.0")).toBeLessThan(0)
    expect(compareVersions("2.0.0", "1.99.99")).toBeGreaterThan(0)
  })
})

describe("setting the version", () => {
  it("writes it in every place and changes no other line", () => {
    const copy = copyOfVersionFiles()
    expect(setVersion("12.34.56", copy).toSorted()).toEqual(FILES.toSorted())
    expect(checkVersions(copy)).toEqual({ version: "12.34.56", problems: [] })
    expect(changedLines(copy, "src-tauri/tauri.conf.json")).toEqual(['  "version": "12.34.56",'])
    expect(changedLines(copy, "package.json")).toEqual(['  "version": "12.34.56",'])
    expect(changedLines(copy, "Cargo.toml")).toEqual(['version = "12.34.56"'])
    expect(changedLines(copy, "Cargo.lock")).toEqual([
      'version = "12.34.56"',
      'version = "12.34.56"',
    ])
  })

  it("refuses a version a release does not take, and writes nothing", () => {
    const copy = copyOfVersionFiles()
    expect(() => setVersion("1.0.0-beta.1", copy)).toThrow(/not a release version/)
    for (const file of FILES) expect(changedLines(copy, file)).toEqual([])
  })

  it("writes nothing when one place is missing", () => {
    const copy = copyOfVersionFiles()
    const lock = join(copy, "Cargo.lock")
    writeFileSync(
      lock,
      readFileSync(lock, "utf8").replace('name = "gitool-core"', 'name = "renamed"')
    )
    expect(() => setVersion("2.0.0", copy)).toThrow(/gitool-core package found 0 times/)
    for (const file of ["src-tauri/tauri.conf.json", "package.json", "Cargo.toml"])
      expect(changedLines(copy, file)).toEqual([])
  })

  it("is what the command does, run from another folder", () => {
    const copy = copyOfVersionFiles()
    const script = join(root, "scripts/release/set-version.ts")
    const run = (args: Array<string>) =>
      execFileSync(process.execPath, [script, "--root", copy, ...args], {
        cwd: tmpdir(),
        encoding: "utf8",
      })
    expect(run(["3.2.1"])).toMatch(/-> 3\.2\.1: /)
    expect(run(["--check"])).toBe("3.2.1\n")
    expect(run(["3.2.1"])).toBe("already 3.2.1 everywhere\n")
  })

  it("reports places that disagree", () => {
    const copy = copyOfVersionFiles()
    setVersion("1.0.0", copy)
    const cargo = join(copy, "Cargo.toml")
    writeFileSync(
      cargo,
      readFileSync(cargo, "utf8").replace('version = "1.0.0"', 'version = "1.0.1"')
    )
    const checked = checkVersions(copy)
    expect(checked.version).toBeNull()
    expect(checked.problems).toEqual([
      "Cargo.toml ([workspace.package] version) has 1.0.1, src-tauri/tauri.conf.json has 1.0.0",
    ])
  })
})

describe("deciding whether to release", () => {
  it("releases the first version when there are no tags", () => {
    expect(decide("0.1.0", [])).toEqual({
      action: "release",
      version: "0.1.0",
      tag: "v0.1.0",
      previous: null,
    })
  })

  it("releases a higher version, after the highest released one", () => {
    expect(decide("0.10.0", ["v0.2.0", "v0.9.0", "v0.1.0"])).toEqual({
      action: "release",
      version: "0.10.0",
      tag: "v0.10.0",
      previous: "v0.9.0",
    })
  })

  it("skips quietly when the version is already tagged, even below the highest", () => {
    expect(decide("0.2.0", ["v0.1.0", "v0.2.0"])).toMatchObject({ action: "skip", tag: "v0.2.0" })
    expect(decide("0.1.0", ["v0.1.0", "v0.2.0"])).toMatchObject({ action: "skip", tag: "v0.1.0" })
  })

  it("refuses a version lower than the highest released one", () => {
    expect(decide("0.1.5", ["v0.1.0", "v0.2.0"])).toEqual({
      action: "error",
      reason: "0.1.5 is lower than the highest released version, 0.2.0",
    })
  })

  it("refuses a version a release does not take", () => {
    expect(decide("1.0", [])).toMatchObject({ action: "error" })
    expect(decide("1.0.0-beta.1", [])).toMatchObject({ action: "error" })
  })

  it("ignores tags that are not v<release version>", () => {
    expect(
      decide("0.2.0", ["v9.0", "9.0.0", "v9.0.0-rc.1", "nightly", "v09.0.0", "v0.1.0"])
    ).toEqual({ action: "release", version: "0.2.0", tag: "v0.2.0", previous: "v0.1.0" })
  })
})

describe("release notes", () => {
  it("lists the commit subjects since the previous release", () => {
    const notes = releaseNotes(["Second change", "First change"], "v0.1.0")
    expect(notes.split("\n").slice(0, 4)).toEqual([
      "Changes since v0.1.0:",
      "",
      "- Second change",
      "- First change",
    ])
  })

  it("ends with the install steps, the command in a code block", () => {
    const notes = releaseNotes(["Only change"], "v0.1.0")
    expect(notes).toBe(`Changes since v0.1.0:\n\n- Only change\n\n${INSTALL_STEPS}\n`)
    expect(notes.split("\n")).toContain(INSTALL_HEADING)
    expect(notes).toContain(
      "   ```sh\n   xattr -dr com.apple.quarantine /Applications/gitool.app\n   ```\n"
    )
    expect(notes).toContain("README.md, under “Releases”")
    expect(notes).not.toContain("How to open it anyway")
  })

  it("leaves the install steps out of what the app shows", () => {
    expect(changesOnly(releaseNotes(["Second change", "First change"], "v0.1.0"))).toBe(
      "Changes since v0.1.0:\n\n- Second change\n- First change\n"
    )
    expect(changesOnly(releaseNotes(["Only change"], null))).toBe(
      "First release.\n\n- Only change\n"
    )
  })

  it("passes notes without the install steps through as they are", () => {
    for (const notes of [
      "Changes since v1.2.2:\n\n- one\n",
      "- ## Installing is a subject here\n",
      "",
    ])
      expect(changesOnly(notes)).toBe(notes)
  })

  it("says when it is the first release", () => {
    expect(releaseNotes(["Only change"], null).split("\n").slice(0, 3)).toEqual([
      "First release.",
      "",
      "- Only change",
    ])
  })
})
