import { describe, expect, it } from "vitest"

import {
  type StepOutput,
  LINES_KEPT,
  addEvent,
  canConfirm,
  forLookingAgain,
  isOpen,
  keepOffered,
  keepsChanges,
  lastLine,
  menuKinds,
  menuLabel,
  operationFor,
  outcomeLabel,
  outputText,
  pullRequestState,
  pushPull,
  runningLabel,
  verb,
} from "@/features/operations/model"
import { i18n } from "@/i18n"
import zhHans from "@/i18n/zh-Hans.json"
import type { Operation } from "@/lib/bindings/Operation"
import type { Preview } from "@/lib/bindings/Preview"
import type { PullRequest } from "@/lib/bindings/PullRequest"
import type { RunEvent } from "@/lib/bindings/RunEvent"

const out = (index: number, text: string, transient = false): RunEvent => ({
  kind: "output",
  index,
  line: { stream: "stderr", text, transient },
})

const run = (events: Array<RunEvent>) =>
  events.reduce<Array<StepOutput>>((steps, event) => addEvent(steps, event), [])

/** A preview of `operation` with `blockers`, offering `keep`; the rest empty. */
const previewOf = (
  operation: Operation,
  blockers: Array<string>,
  keep: Preview | null
): Preview => ({
  operation,
  title: "",
  summary: [],
  steps: [],
  blockers,
  warnings: [],
  conflicts: [],
  cancellable: false,
  form: null,
  keepChanges: keep,
  expected: {
    repository: "",
    remotes: [],
    branch: null,
    base: null,
    receiving: null,
    merge: null,
    push: null,
    openPullRequest: null,
    checkout: null,
    indexChanges: [],
    commit: null,
    fastForward: null,
  },
})

describe("operations", () => {
  it("offers Open pull request… only where one can be opened", () => {
    expect(menuKinds(true, false)).toEqual(["pull", "push", "merge", "openPullRequest"])
    expect(menuKinds(false, false)).toEqual(["pull", "push", "merge"])
    expect(menuKinds(true, true)).toEqual(["pull", "push", "merge"])
    // Not known yet: offered, and its preview says why it cannot run.
    expect(menuKinds(undefined, false)).toEqual(["pull", "push", "merge", "openPullRequest"])
  })

  it("builds the operations of a branch's menu", () => {
    expect(operationFor("pull", "feat/x")).toEqual({
      kind: "pull",
      branch: "feat/x",
      keepChanges: false,
    })
    expect(operationFor("push", "feat/x")).toEqual({ kind: "push", branch: "feat/x" })
    expect(operationFor("openPullRequest", "feat/x")).toEqual({
      kind: "openPullRequest",
      branch: "feat/x",
      form: null,
    })
  })

  it("lets the main button be pressed (or ⌘↩ press it) only when it can run", () => {
    const commit: Operation = { kind: "commit", message: null }
    const push: Operation = { kind: "push", branch: "main" }
    const ready = {
      operation: commit,
      phase: "preview" as const,
      preview: previewOf(commit, [], null),
      reading: false,
      message: "Fix the tick",
    }
    expect(canConfirm(ready)).toBe(true)
    // The preview not in yet, being read again, or saying something stands in the way.
    expect(canConfirm({ ...ready, preview: null })).toBe(false)
    expect(canConfirm({ ...ready, reading: true })).toBe(false)
    expect(canConfirm({ ...ready, preview: previewOf(commit, ["no"], null) })).toBe(false)
    // A commit without a message (spaces are none).
    expect(canConfirm({ ...ready, message: "" })).toBe(false)
    expect(canConfirm({ ...ready, message: " \n " })).toBe(false)
    // Running, or ended (refused, failed): the button is another, or none.
    expect(canConfirm({ ...ready, phase: "running" })).toBe(false)
    expect(canConfirm({ ...ready, phase: "ended" })).toBe(false)
    // Another operation needs no message.
    expect(
      canConfirm({ ...ready, operation: push, preview: previewOf(push, [], null), message: "" })
    ).toBe(true)
    // While the pull that keeps the changes is offered, its own button is the main one.
    const pull: Operation = { kind: "pull", branch: "main", keepChanges: false }
    const keeping: Operation = { kind: "pull", branch: "main", keepChanges: true }
    expect(
      canConfirm({
        ...ready,
        operation: pull,
        preview: previewOf(pull, [], previewOf(keeping, [], null)),
      })
    ).toBe(false)
  })

  it("offers the pull that keeps the changes in a pull's way only when it can run", () => {
    const keeping: Operation = { kind: "pull", branch: "main", keepChanges: true }
    const plain: Operation = { kind: "pull", branch: "main", keepChanges: false }
    const blocked = ["the pull would overwrite …"]
    const offer = previewOf(keeping, [], null)
    expect(keepOffered(previewOf(plain, blocked, offer))).toBe(true)
    expect(keepOffered(previewOf(plain, blocked, previewOf(keeping, ["no"], null)))).toBe(false)
    expect(keepOffered(previewOf(plain, [], null))).toBe(false)
    expect(verb(keeping)).toBe("Keep changes and pull")
    expect(runningLabel(keeping)).toBe("Pulling…")
    expect(keepsChanges(keeping)).toBe(true)
    expect(keepsChanges(plain)).toBe(false)
    // After a run, looking again starts from the plain pull, which offers keeping again.
    expect(forLookingAgain(keeping)).toEqual(plain)
    const push: Operation = { kind: "push", branch: "main" }
    expect(forLookingAgain(push)).toBe(push)
  })

  it("names the branch a merge goes into, never the base", () => {
    expect(menuLabel("merge", "main")).toBe("Merge into main…")
    expect(menuLabel("merge", undefined)).toBe("Merge…")
    expect(menuLabel("pull", "main")).toBe("Pull")
    expect(menuLabel("openPullRequest", "main")).toBe("Open pull request…")
  })

  it("shows how far a branch is from its upstream only once it was pushed, and only when apart", () => {
    const upstream = { name: "origin/x", ahead: 2, behind: 1, gone: false, ownName: true }
    expect(pushPull(upstream)).toEqual({ ahead: 2, behind: 1 })
    expect(pushPull({ ...upstream, ahead: 0, behind: 0 })).toBeNull()
    expect(pushPull({ ...upstream, gone: true })).toBeNull()
    expect(pushPull(null)).toBeNull()
    // Following origin/main until its first push: its distance is the base's, not a push.
    expect(pushPull({ ...upstream, name: "origin/main", ownName: false })).toBeNull()
  })

  it("collects a run's output by command, progress lines redrawn in place", () => {
    const steps = run([
      { kind: "started", index: 0, display: "git fetch origin" },
      out(0, "Receiving objects:  10%", true),
      out(0, "Receiving objects:  90%", true),
      out(0, "Receiving objects: 100%, done."),
      out(0, "From ../origin"),
      { kind: "ended", index: 0, code: 0 },
      { kind: "skipped", index: 1, reason: "nothing new" },
    ])
    // The line that ends the progress takes its place, as in a terminal.
    expect(steps[0]?.lines.map((line) => line.text)).toEqual([
      "Receiving objects: 100%, done.",
      "From ../origin",
    ])
    expect(steps[0]?.code).toBe(0)
    expect(steps[1]?.skipped).toBe("nothing new")
    expect(lastLine(steps)).toBe("From ../origin")
    expect(outputText(steps)).toContain("$ git fetch origin\nReceiving objects: 100%, done.")
  })

  it("keeps the last lines of a long output", () => {
    const events: Array<RunEvent> = [{ kind: "started", index: 0, display: "git fetch" }]
    for (let line = 0; line < LINES_KEPT + 10; line += 1) events.push(out(0, `line ${line}`))
    const steps = run(events)
    expect(steps[0]?.lines).toHaveLength(LINES_KEPT)
    expect(steps[0]?.lines.at(-1)?.text).toBe(`line ${LINES_KEPT + 9}`)
  })

  it("tells an open pull request from the others", () => {
    const pull: PullRequest = {
      number: 1,
      state: "open",
      title: "x",
      head: "x",
      headCommit: "a",
      base: "main",
      url: "https://github.com/o/r/pull/1",
      crossRepository: false,
      updatedAt: "",
    }
    expect(isOpen(pull)).toBe(true)
    expect(isOpen({ ...pull, state: "draft" })).toBe(true)
    expect(isOpen({ ...pull, state: "merged" })).toBe(false)
    expect(isOpen(null)).toBe(false)
  })

  it("says the words of its tables in the interface's language, read when asked", async () => {
    const push: Operation = { kind: "push", branch: "feat/x" }
    const draft: PullRequest = {
      number: 2,
      state: "draft",
      title: "x",
      head: "x",
      headCommit: "a",
      base: "main",
      url: "https://github.com/o/r/pull/2",
      crossRepository: false,
      updatedAt: "",
    }
    // In English as before: GitHub's own word for a state, the outcome's own name.
    expect([
      verb(push),
      runningLabel(push),
      pullRequestState(draft),
      outcomeLabel("refused"),
    ]).toEqual(["Push", "Pushing…", "draft", "refused"])
    await i18n.changeLanguage("zh-Hans")
    try {
      const chinese: Readonly<Record<string, string>> = zhHans
      expect(verb(push)).toBe(chinese["operations.verb.push"])
      expect(runningLabel(push)).toBe(chinese["operations.running.push"])
      expect(pullRequestState(draft)).toBe(chinese["operations.pullRequest.draft"])
      expect(outcomeLabel("refused")).toBe(chinese["operations.outcome.refused"])
      expect(menuLabel("openPullRequest", "main")).toBe(chinese["operations.menu.openPullRequest"])
      expect(verb(push)).not.toBe("Push")
    } finally {
      await i18n.changeLanguage("en")
    }
    expect(verb(push)).toBe("Push")
  })
})
