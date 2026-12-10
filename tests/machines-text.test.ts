import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

const root = resolve(import.meta.dirname, "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")

/** A Rust function's text, from its `fn` line to the first line that closes it. */
function rustFn(source: string, name: string): string {
  const start = source.indexOf(`fn ${name}(`)
  if (start === -1) throw new Error(`no fn ${name}`)
  const end = source.indexOf("\n}\n", start)
  return source.slice(start, end)
}

describe("the machines' settings", () => {
  it("shows the core's own default helper folder", () => {
    const words = read("src/features/machines/words.ts")
    const shown = /export const DEFAULT_HELPER_DIR = "([^"]+)"/.exec(words)?.[1] ?? "(none)"
    expect(shown).not.toBe("(none)")
    expect(read("crates/gitool-core/src/remote/ssh.rs")).toContain(
      `pub const DEFAULT_HELPER_DIR: &str = "${shown}";`
    )
  })

  it("asks in the system's dialog before a machine is added or changed, never in a self-test", () => {
    const shell = read("src-tauri/src/machines.rs")
    expect(rustFn(shell, "machine_add")).toContain("confirm_and_change(")
    expect(rustFn(shell, "machine_edit")).toContain("confirm_and_change(")
    const change = rustFn(shell, "confirm_and_change")
    // Checked first (nothing is asked about a form that cannot be saved), then asked, then saved.
    const checked = change.indexOf("listed::check(")
    const asked = change.indexOf("confirmed(")
    const saved = change.indexOf("change_list(")
    expect(checked).toBeGreaterThan(-1)
    expect(asked).toBeGreaterThan(checked)
    expect(saved).toBeGreaterThan(asked)
    // A new name alone is not asked about; a new target or folder is (the owner's call).
    expect(change).toContain("!reached_as_before && !confirmed(")
    const place = rustFn(shell, "same_place")
    expect(place).toContain("a.target == b.target")
    expect(place).toContain("HelperDir::parse(a.helper_dir")
    const confirmed = rustFn(shell, "confirmed")
    expect(confirmed).toContain("selftest::active()")
    expect(confirmed).toContain("blocking_show()")
  })
})
