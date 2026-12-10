import { describe, expect, it } from "vitest"

import * as dispatch from "@/features/machines/dispatch"
import { machineRepo, thereFrom } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"

/**
 * Never called: the type checker reads it (`pnpm typecheck`), and each marked line must fail to
 * compile there, or the directive above it fails instead.
 */
function forgettingTheMachine() {
  const there = thereFrom("m1", "h1")
  // @ts-expect-error what changes a repository takes this Mac's only
  void dispatch.pullRequestOpen(machineRepo(there, 1), 7)
  // @ts-expect-error what opens something on this computer takes this Mac only
  void dispatch.sessionOpen(there, 7)
  // @ts-expect-error a repository is a ref that says its machine, never a bare id
  return queryKeys.overview(1)
}

describe("the machine a repository is on", () => {
  it("is checked by the type checker", () => {
    expect(forgettingTheMachine).toBeTypeOf("function")
  })
})
