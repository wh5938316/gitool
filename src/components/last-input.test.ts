import { describe, expect, it } from "vitest"

import { inputOfKey, lastInput } from "@/components/last-input"

describe("the last input", () => {
  it("starts as the pointer's", () => {
    expect(lastInput()).toBe("pointer")
  })

  it("is the keyboard's after any key but a modifier alone", () => {
    for (const key of ["Tab", "Enter", "Escape", " ", "a", "ArrowDown", "CapsLock", "Process"])
      expect(inputOfKey(key)).toBe("keyboard")
  })

  it("is left as it was by a modifier pressed alone", () => {
    for (const key of ["Shift", "Meta", "Alt", "Control"]) expect(inputOfKey(key)).toBeUndefined()
  })
})
