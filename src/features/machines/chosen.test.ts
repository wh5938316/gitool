import { describe, expect, it, vi } from "vitest"

vi.mock("@tanstack/react-router", () => ({ useRouterState: () => "/" }))

const { chosenFor } = await import("@/features/machines/chosen")

describe("the machine the sidebar lists", () => {
  it("follows the page, and keeps the last one on a page of no machine", () => {
    expect(chosenFor("/")).toBeNull()
    expect(chosenFor("/machines/m-1")).toBe("m-1")
    expect(chosenFor("/machines/m-1/repos/3/branch")).toBe("m-1")
    expect(chosenFor("/settings")).toBe("m-1")
    expect(chosenFor("/machines/m-2/archive")).toBe("m-2")
    expect(chosenFor("/settings")).toBe("m-2")
    expect(chosenFor("/repos/3")).toBeNull()
    expect(chosenFor("/settings")).toBeNull()
    expect(chosenFor("/archive")).toBeNull()
  })
})
