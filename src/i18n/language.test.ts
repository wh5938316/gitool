import { afterEach, describe, expect, it } from "vitest"

import { currentLanguage, i18n, perLanguage, resolveLanguage, t } from "@/i18n"
import { en } from "@/i18n/en"
import zhHans from "@/i18n/zh-Hans.json"

afterEach(async () => {
  await i18n.changeLanguage("en")
})

describe("the language", () => {
  it("starts in English, whatever the machine's language", () => {
    expect(currentLanguage()).toBe("en")
    expect(t("settings.appearance.language")).toBe(en["settings.appearance.language"])
  })

  it("follows the system's first language only, Chinese of any kind as Simplified", () => {
    expect(resolveLanguage("system", ["zh-Hans-CN", "en-US"])).toBe("zh-Hans")
    expect(resolveLanguage("system", ["zh-TW"])).toBe("zh-Hans")
    expect(resolveLanguage("system", ["en-US", "zh-Hans-CN"])).toBe("en")
    expect(resolveLanguage("system", [])).toBe("en")
    expect(resolveLanguage("en", ["zh-Hans-CN"])).toBe("en")
    expect(resolveLanguage("zh-Hans", ["en-US"])).toBe("zh-Hans")
  })

  it("changes at once: the next t() is in the new language, without waiting", () => {
    void i18n.changeLanguage("zh-Hans")
    expect(currentLanguage()).toBe("zh-Hans")
    expect(t("settings.appearance.language")).toBe(zhHans["settings.appearance.language"])
    void i18n.changeLanguage("en")
    expect(t("settings.appearance.language")).toBe("Language")
  })

  it("settles the spaces around Chinese values in the app's own catalog", () => {
    const template = zhHans["sessions.open.handedToTerminal"]
    void i18n.changeLanguage("zh-Hans")
    const toTerminal = t("sessions.open.handedToTerminal", { terminal: "终端" })
    const toWarp = t("sessions.open.handedToTerminal", { terminal: "Warp" })
    void i18n.changeLanguage("en")
    expect(toTerminal).not.toContain(" 终端")
    expect(toTerminal).toBe(template.replace(/ ?\{\{terminal\}\}/, "终端"))
    expect(toWarp).toBe(template.replace("{{terminal}}", "Warp"))
    expect(t("sessions.open.handedToTerminal", { terminal: "终端" })).toBe(
      "Handed the session to 终端"
    )
  })

  it("makes a formatter per language, English keeping its old locale", () => {
    const made: Array<string> = []
    const format = perLanguage("en-US", (locale) => {
      made.push(locale)
      return locale
    })
    expect([format(), format()]).toEqual(["en-US", "en-US"])
    void i18n.changeLanguage("zh-Hans")
    expect(format()).toBe("zh-Hans")
    expect(made).toEqual(["en-US", "zh-Hans"])
  })
})
