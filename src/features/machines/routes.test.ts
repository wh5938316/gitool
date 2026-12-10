import { describe, expect, it } from "vitest"

import {
  archiveLink,
  branchLink,
  branchesLink,
  machineLink,
  sessionsLink,
} from "@/features/machines/routes"
import { localRepo, machineRepo, thereFrom } from "@/features/machines/where"

const THERE = thereFrom("m-7", "h-1")

describe("the links to a repository's pages", () => {
  it("keeps this Mac's as they were", () => {
    expect(branchesLink(localRepo(4))).toEqual({ to: "/repos/$repoId", params: { repoId: "4" } })
    expect(branchLink(localRepo(4), { branch: "main" })).toEqual({
      to: "/repos/$repoId/branch",
      params: { repoId: "4" },
      search: { branch: "main" },
    })
    expect(sessionsLink(localRepo(4), "branches")).toEqual({
      to: "/repos/$repoId/sessions",
      params: { repoId: "4" },
      search: { view: "branches" },
    })
    expect(archiveLink(null)).toEqual({ to: "/archive" })
  })

  it("puts another machine's under that machine, and never names its helper", () => {
    expect(branchesLink(machineRepo(THERE, 4))).toEqual({
      to: "/machines/$machineId/repos/$repoId",
      params: { machineId: "m-7", repoId: "4" },
    })
    expect(branchLink(machineRepo(THERE, 4), { location: "/w/x" })).toEqual({
      to: "/machines/$machineId/repos/$repoId/branch",
      params: { machineId: "m-7", repoId: "4" },
      search: { location: "/w/x" },
    })
    expect(sessionsLink(machineRepo(THERE, 4), "branches")).toEqual({
      to: "/machines/$machineId/repos/$repoId/sessions",
      params: { machineId: "m-7", repoId: "4" },
      search: { view: "branches" },
    })
    expect(machineLink("m-7")).toEqual({
      to: "/machines/$machineId",
      params: { machineId: "m-7" },
    })
    expect(archiveLink("m-7")).toEqual({
      to: "/machines/$machineId/archive",
      params: { machineId: "m-7" },
    })
    expect(JSON.stringify(branchesLink(machineRepo(THERE, 4)))).not.toContain("h-1")
  })
})
