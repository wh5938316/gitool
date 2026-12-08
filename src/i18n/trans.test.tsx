import { renderToStaticMarkup } from "react-dom/server"
import { Trans } from "react-i18next"
import { afterEach, describe, expect, it } from "vitest"

import { i18n, t } from "@/i18n"

// Words around a component come out as they did when they were written in JSX: the same text
// on each side of the component, with nothing added or lost at the joins.

afterEach(async () => {
  await i18n.changeLanguage("en")
})

describe("<Trans>", () => {
  it("puts a component in for a named self-closing tag, keeping the words around it", () => {
    const html = renderToStaticMarkup(
      <Trans i18nKey="settings.path.loginShell" components={{ shell: <code>/bin/zsh</code> }} />
    )
    expect(html).toBe("From your login shell, <code>/bin/zsh</code>, at this launch.")
  })

  it("counts with the grouping formatCount gave, a plural chosen by the count", () => {
    expect(t("sessions.scan.folders", { count: 1234 })).toBe("1,234 folders")
    expect(t("sessions.scan.folders", { count: 1 })).toBe("1 folder")
    expect(t("sessions.scan.folders", { count: 0 })).toBe("0 folders")
    const html = renderToStaticMarkup(
      <Trans
        i18nKey="sessions.scan.last"
        count={1234}
        values={{ added: "12", duration: "340 ms" }}
        components={{ when: <span>3 h ago</span> }}
      />
    )
    expect(html).toBe(
      "<span>3 h ago</span>: 1,234 sessions in the index; this scan added 12 and took 340 ms."
    )
    expect(
      renderToStaticMarkup(
        <Trans
          i18nKey="sessions.scan.last"
          count={1}
          values={{ added: "1", duration: "2.5 s" }}
          components={{ when: <span>just now</span> }}
        />
      )
    ).toBe("<span>just now</span>: 1 session in the index; this scan added 1 and took 2.5 s.")
  })

  it("keeps the space between a colon and the component after it", () => {
    // It once had none ("folders:/bin/zsh"); the join without a space is the one after
    // `<when/>` above.
    const html = renderToStaticMarkup(
      <Trans i18nKey="settings.path.fallback" components={{ shell: <code>/bin/zsh</code> }} />
    )
    expect(html).toBe(
      "A fixed list of the usual folders: <code>/bin/zsh</code> could not be asked."
    )
  })

  it("counts the folders of PATH in the singular and the plural", () => {
    expect(t("settings.path.folders", { count: 1 })).toBe(
      "1 folder, where git and the programs git runs are found."
    )
    expect(t("settings.path.folders", { count: 7 })).toBe(
      "7 folders, where git and the programs git runs are found."
    )
  })

  it("in Chinese, leaves none of the marks the spacing puts around values", () => {
    void i18n.changeLanguage("zh-Hans")
    const withValues = renderToStaticMarkup(
      <Trans
        i18nKey="sessions.scan.last"
        count={1234}
        values={{ added: "12", duration: "340 ms" }}
        components={{ when: <span>3天前</span> }}
      />
    )
    const withoutValues = renderToStaticMarkup(
      <Trans i18nKey="settings.path.loginShell" components={{ shell: <code>/bin/zsh</code> }} />
    )
    for (const html of [withValues, withoutValues]) expect(html).not.toMatch(/[\uE000\uE001]/)
    expect(withValues).toContain("1,234")
    expect(withValues).toContain("<span>3天前</span>")
    expect(withoutValues).toContain("<code>/bin/zsh</code>")
  })
})
