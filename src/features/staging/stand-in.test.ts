import { describe, expect, it } from "vitest"

import { parseSection } from "@/features/diff/patch"
import { isPlaceholder, withoutPlaceholderLine } from "@/features/diff/placeholder"
import { prepareFile, standInText } from "@/features/staging/stand-in"
import { i18n } from "@/i18n"

const section = (lines: Array<string>) => parseSection(`${lines.join("\n")}\n`)

describe("the stand-in line of a file with no lines to click", () => {
  it("says what the file is", () => {
    const binary = section([
      "diff --git a/logo.png b/logo.png",
      "index 1111111..2222222 100644",
      "Binary files a/logo.png and b/logo.png differ",
    ])
    const modeOnly = section(["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755"])
    const emptyAdded = section([
      "diff --git a/empty.txt b/empty.txt",
      "new file mode 100644",
      "index 0000000..e69de29",
    ])
    const emptyDeleted = section([
      "diff --git a/gone.txt b/gone.txt",
      "deleted file mode 100644",
      "index e69de29..0000000",
    ])
    expect([binary, modeOnly, emptyAdded, emptyDeleted].map(standInText)).toEqual([
      "Binary file",
      "Permissions 100644 → 100755",
      "Empty file, added",
      "Empty file, deleted",
    ])
    // A deleted file's stand-in is a removed line: it has no added side.
    expect(prepareFile(emptyDeleted).fileDiff.deletionLines).toEqual(["Empty file, deleted\n"])
    expect(isPlaceholder(prepareFile(modeOnly).fileDiff)).toBe(true)
  })

  it("is in the interface's language, and made again from the file as it came", async () => {
    const modeOnly = section(["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755"])
    const english = prepareFile(modeOnly)
    expect(withoutPlaceholderLine(english.fileDiff)).toBe(modeOnly)
    try {
      await i18n.changeLanguage("zh-Hans")
      const chinese = i18n.getFixedT("zh-Hans")("staging.row.mode", {
        old: "100644",
        now: "100755",
      })
      expect(standInText(modeOnly)).toBe(chinese)
      const again = withoutPlaceholderLine(english.fileDiff)
      expect(again === undefined ? undefined : prepareFile(again).fileDiff.additionLines).toEqual([
        `${chinese}\n`,
      ])
    } finally {
      await i18n.changeLanguage("en")
    }
    expect(standInText(modeOnly)).toBe("Permissions 100644 → 100755")
  })

  it("is not given to a file with lines, one over the size limit, or a conflict", () => {
    const text = section([
      "diff --git a/a.txt b/a.txt",
      "index 1111111..2222222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-one",
      "+two",
    ])
    const tooLarge = section([
      "diff --git a/big.txt b/big.txt",
      "index 1111111..2222222 100644",
      "--- a/big.txt",
      "+++ b/big.txt",
    ])
    const conflict = section(["diff --cc both.txt", "index 1111111,2222222..0000000"])
    for (const file of [text, tooLarge, conflict]) {
      expect(standInText(file)).toBeUndefined()
      expect(prepareFile(file)).toBe(file)
    }
  })
})
