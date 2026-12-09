import { describe, expect, it } from "vitest"

import {
  actionOf,
  busySentence,
  failureSentence,
  progressOf,
  showsPill,
  stateSentence,
  versionOf,
} from "@/features/update/model"
import type { UpdateRelease } from "@/lib/bindings/UpdateRelease"
import type { UpdateState } from "@/lib/bindings/UpdateState"

const release: UpdateRelease = { version: "0.2.0", notes: null, date: null }

const EVERY: ReadonlyArray<UpdateState> = [
  { state: "disabled", reason: "localBuild" },
  { state: "idle" },
  { state: "checking" },
  { state: "upToDate", checkedAt: Date.UTC(2026, 11, 8, 14, 5) },
  { state: "available", release },
  { state: "downloading", release, received: 0, total: null },
  { state: "verifying", release },
  { state: "ready", release },
  { state: "installing", release },
  { state: "failed", failure: { step: "check", reason: "network", detail: "" }, release: null },
  { state: "failed", failure: { step: "download", reason: "network", detail: "x" }, release },
  { state: "cannotReplace", reason: "translocated", release },
]

const downloading = (received: number, total: number | null): UpdateState => ({
  state: "downloading",
  release,
  received,
  total,
})

describe("the one button", () => {
  it("is there in every state of a build that updates itself, and shows what comes next", () => {
    expect(EVERY.map((state) => actionOf(state))).toEqual([
      null,
      { action: "check", enabled: true },
      { action: "check", enabled: false },
      { action: "check", enabled: true },
      { action: "download", enabled: true },
      { action: "restart", enabled: false },
      { action: "restart", enabled: false },
      { action: "restart", enabled: true },
      { action: "restart", enabled: false },
      { action: "retry", enabled: true },
      { action: "retry", enabled: true },
      { action: "releasePage", enabled: true },
    ])
  })
})

describe("the sidebar's pill", () => {
  it("shows while a newer version is known, also when its download failed", () => {
    expect(EVERY.filter(showsPill).map((state) => state.state)).toEqual([
      "available",
      "downloading",
      "verifying",
      "ready",
      "installing",
      "failed",
      "cannotReplace",
    ])
    expect(EVERY.map(versionOf).filter((version) => version !== null)).toHaveLength(7)
  })
})

describe("the line", () => {
  it("says every state in one sentence", () => {
    for (const state of EVERY) expect(stateSentence(state)).not.toMatch(/^update\./)
  })

  it("counts a download in percent when its size is known, else in megabytes", () => {
    expect(stateSentence(downloading(0, null))).toBe("Downloading gitool 0.2.0: 0%")
    expect(stateSentence(downloading(4_500_000, 9_000_000))).toBe("Downloading gitool 0.2.0: 50%")
    expect(stateSentence(downloading(3_200_000, null))).toBe("Downloading gitool 0.2.0: 3.2 MB")
    expect(progressOf(downloading(10, 0))).toBeNull()
    expect(progressOf(downloading(12, 10))).toBe(1)
  })

  it("tells a failed check from a failed download", () => {
    expect(failureSentence({ step: "check", reason: "network", detail: "" }, null)).toBe(
      "Could not reach GitHub to check for updates."
    )
    expect(failureSentence({ step: "download", reason: "network", detail: "" }, "0.2.0")).toBe(
      "The download of gitool 0.2.0 stopped: GitHub could not be reached."
    )
    expect(failureSentence({ step: "install", reason: "other", detail: "" }, "0.2.0")).toBe(
      "gitool 0.2.0 could not be installed; this copy is unchanged."
    )
  })
})

describe("a restart held back", () => {
  it("names each running operation once", () => {
    expect(busySentence(["pull", "commit", "pull"])).toBe(
      "Not restarted: waiting for a pull and a commit to finish"
    )
  })
})
