import { createInstance } from "i18next"
import { describe, expect, it } from "vitest"

import { markValue, settleSpaces, spacingProcessor, valueHook } from "@/i18n/spacing"

const put = (text: string, ...values: Array<string>) =>
  settleSpaces(values.reduce((out, value) => out.replace("@", markValue(value)), text))

describe("settleSpaces", () => {
  it("drops the text's space between Chinese and a value's Chinese edge", () => {
    expect(put("已将会话交给 @", "终端")).toBe("已将会话交给终端")
    expect(put("@ 中有 @。", "2 个文件夹", "3 个仓库")).toBe("2 个文件夹中有 3 个仓库。")
    expect(put("都在 @ 上", "基线")).toBe("都在基线上")
    expect(put("@ 归档", "3天前")).toBe("3天前归档")
  })

  it("keeps it where the value's edge is a Latin letter or a digit", () => {
    expect(put("已将会话交给 @", "Warp")).toBe("已将会话交给 Warp")
    expect(put("都在 @ 上", "origin/main")).toBe("都在 origin/main 上")
    expect(put("提交于 @", "2026年12月6日 02:04")).toBe("提交于 2026年12月6日 02:04")
    expect(put("@ 中有 @。", "2 folders", "3")).toBe("2 folders 中有 3。")
  })

  it("settles a space between two values the same way", () => {
    expect(put("@ @", "最近活跃", "刚刚")).toBe("最近活跃刚刚")
    expect(put("@ @", "最近活跃", "2026年12月6日 02:04")).toBe("最近活跃 2026年12月6日 02:04")
  })

  it("never touches a space inside a value, nor text without values", () => {
    expect(put("移至 @", "功能 分支")).toBe("移至功能 分支")
    expect(put("打开 @ 的文件夹", "我的 项目")).toBe("打开我的 项目的文件夹")
    expect(settleSpaces("中文 中文")).toBe("中文 中文")
    expect(put("Moved @ to @", "我的会话", "main")).toBe("Moved 我的会话 to main")
  })
})

/** An instance set up as the app's, on real keys with texts written for the test. */
function instance(language: "en" | "zh-Hans") {
  const i18n = createInstance()
  void i18n.use(spacingProcessor).init({
    lng: language,
    resources: {
      en: {
        translation: { "sessions.open.handedToTerminal": "Handed the session to {{terminal}}" },
      },
      "zh-Hans": {
        translation: {
          "sessions.open.handedToTerminal": "已将会话交给 {{terminal}}",
          "sessions.scan.folders_other": "{{count, number}} 个文件夹",
        },
      },
    },
    keySeparator: false,
    nsSeparator: false,
    initAsync: false,
    interpolation: { escapeValue: true, escape: valueHook(() => i18n.language !== "zh-Hans") },
    postProcess: [spacingProcessor.name],
  })
  return i18n
}

describe("the spacing in i18next", () => {
  it("leaves English exactly as it was", () => {
    const en = instance("en")
    expect(en.t("sessions.open.handedToTerminal", { terminal: "Terminal" })).toBe(
      "Handed the session to Terminal"
    )
  })

  it("settles Chinese by each value", () => {
    const zh = instance("zh-Hans")
    expect(zh.t("sessions.open.handedToTerminal", { terminal: "终端" })).toBe("已将会话交给终端")
    expect(zh.t("sessions.open.handedToTerminal", { terminal: "Warp" })).toBe("已将会话交给 Warp")
    expect(zh.t("sessions.scan.folders", { count: 1234 })).toBe("1,234 个文件夹")
  })
})
