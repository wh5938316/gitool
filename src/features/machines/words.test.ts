import { describe, expect, it } from "vitest"

import {
  changeErrorWords,
  formProblemWords,
  isChangeError,
  problemWords,
  stateTone,
  stateWords,
} from "@/features/machines/words"
import { i18n } from "@/i18n"
import type { LinkProblem } from "@/lib/bindings/LinkProblem"
import type { MachineEntry } from "@/lib/bindings/MachineEntry"

const t = i18n.getFixedT("en")
const ENTRY: MachineEntry = { id: "m-1", name: "build box", target: "me@box", helperDir: null }

const PROBLEMS: ReadonlyArray<LinkProblem> = [
  "sshMissing",
  "offline",
  "unreachable",
  "hostKeyUnknown",
  "hostKeyChanged",
  "authFailed",
  "sshFailed",
  "helperMissing",
  "helperNotRunnable",
  "helperUnavailable",
  "helperRefused",
  "helperTooOld",
  "appTooOld",
  "busy",
  "stopping",
  "evicted",
  "folderGone",
  "lost",
  "noHeartbeat",
  "protocol",
  "sameAsOther",
  "other",
]

describe("the words of a machine's state", () => {
  it("has a tone and a word for each state", () => {
    expect(stateTone({ state: "waiting" })).toBe("off")
    expect(stateTone({ state: "connecting", attempt: 1 })).toBe("off")
    const helper = { identity: "h", version: "1", platform: "p", protocol: 1, offline: false }
    expect(stateTone({ state: "connected", helper, since: 0 })).toBe("ok")
    const down = { state: "down", problem: "offline", detail: null, since: 0 } as const
    expect(stateTone({ ...down, retryAt: 5 })).toBe("warn")
    expect(stateTone({ ...down, retryAt: null })).toBe("err")
    expect(stateWords({ ...down, retryAt: null }, t)).toBe(t("machines.state.needsYou"))
  })

  it("says why for every reason, and what to do or that it retries", () => {
    const unsaid = PROBLEMS.filter((problem) => {
      const words = problemWords(problem, ENTRY, true, t)
      return (
        words.what === null || [words.why, words.what].some((text) => /machines\.|\{\{/.test(text))
      )
    })
    expect(unsaid).toEqual([])
    // A reason that is retried by itself has nothing more to say once it is not retried.
    expect(problemWords("offline", ENTRY, false, t).what).toBeNull()
    expect(problemWords("authFailed", ENTRY, false, t).what).not.toBeNull()
  })

  it("names the field's problem, and says something for one it does not know", () => {
    expect(formProblemWords("target", "leadingDash", t)).toBe(
      t("machines.formProblem.target.leadingDash")
    )
    expect(formProblemWords("name", "notAbsolute", t)).toBe(t("machines.formProblem.other"))
  })

  it("reads the backend's answers to a change of the list", () => {
    const form = { kind: "form", field: "target", problem: "twoAts" } as const
    expect(isChangeError(form)).toBe(true)
    expect(isChangeError({ kind: "store", message: "disk full" })).toBe(true)
    expect(isChangeError("text")).toBe(false)
    expect(isChangeError({ code: "down", message: "x" })).toBe(false)
    expect(changeErrorWords(form, t)).toBe(t("machines.formProblem.target.twoAts"))
    expect(changeErrorWords({ kind: "store", message: "disk full" }, t)).toBe("disk full")
    expect(changeErrorWords(new Error("gone"), t)).toBe("gone")
  })
})
