import { afterEach, describe, expect, it, vi } from "vitest"

import { parsePatch } from "@/features/diff/patch"
import type { DiffSession } from "@/features/diff/session"
import { i18n } from "@/i18n"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"

vi.mock("@/lib/backend", () => ({
  backend: {
    operationRunNow: vi.fn<() => Promise<never>>(() =>
      Promise.reject(new Error("not asked in these tests"))
    ),
    stagingStagedLines: vi.fn<() => Promise<never>>(() =>
      Promise.reject(new Error("not asked in these tests"))
    ),
  },
}))

const { StagingController } = await import("@/features/staging/controller")
const { checkoutOf, localRepo } = await import("@/features/machines/where")

const HEAD = "a".repeat(40)
const WORK = "b".repeat(40)
const [parsed] = parsePatch(`diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
index ${HEAD}..${WORK}
--- a/run.sh
+++ b/run.sh
@@ -1 +1 @@
-old
+new
`)
if (parsed === undefined) throw new Error("the sample patch did not parse")
const { fileDiff } = parsed

/** run.sh: its line and its permissions changed, nothing staged. */
const list: Uncommitted = {
  folder: "/r",
  head: HEAD,
  branch: "main",
  files: [
    {
      path: "run.sh",
      status: "modified",
      untracked: false,
      whole: null,
      staged: "none",
      lines: { removed: 1, added: 1, stagedRemoved: 0, stagedAdded: 0 },
      mode: { old: "100644", new: "100755", staged: false },
      stagedLines: null,
      stagedLinesOnRequest: false,
      headBlob: HEAD,
      worktreeBlob: WORK,
      fingerprint: "f0",
    },
  ],
  hidden: [],
  blockers: [],
}

/** A controller over run.sh, its file drawn in a viewer that counts what it lays out again. */
function controllerOverRunSh() {
  const rerenders = { count: 0 }
  const rendered = [
    {
      type: "diff",
      item: { fileDiff },
      instance: {
        rerender: () => {
          rerenders.count += 1
        },
      },
    },
  ]
  const session = {
    shownItem: (id: string) =>
      id === "diff:run.sh" ? { path: "run.sh", header: parsed?.header ?? "", fileDiff } : undefined,
    itemIdOf: (asked: unknown) => (asked === fileDiff ? "diff:run.sh" : undefined),
    viewer: () => ({ getRenderedItems: () => rendered }),
  }
  const controller = new StagingController(
    checkoutOf(localRepo(1), "/r"),
    () => Promise.resolve(list),
    true
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in with the methods the controller calls
  controller.attach(session as unknown as DiffSession)
  controller.setData(list)
  return { controller, rerenders }
}

afterEach(async () => {
  await i18n.changeLanguage("en")
})

describe("the rows of words above a file's lines", () => {
  it("are worked out again in another language, and the files on screen laid out again", async () => {
    const { controller, rerenders } = controllerOverRunSh()
    const textOf = () => {
      const above = controller.marksFor(fileDiff)?.above
      return above?.kind === "mode" ? above.text : undefined
    }
    expect(textOf()).toBe("Permissions 100644 → 100755")
    const before = rerenders.count
    await i18n.changeLanguage("zh-Hans")
    controller.languageChanged()
    expect(rerenders.count).toBe(before + 1)
    expect(textOf()).toBe(
      i18n.getFixedT("zh-Hans")("staging.row.mode", { old: "100644", now: "100755" })
    )
    await i18n.changeLanguage("en")
    controller.languageChanged()
    expect(textOf()).toBe("Permissions 100644 → 100755")
  })
})
