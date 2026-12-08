import { describe, expect, it } from "vitest"

import { fileIconOf, folderIconOf, iconUrl } from "@/features/diff/file-icons"

describe("a file's type icon", () => {
  it("goes by its extension, the longest first", () => {
    expect(fileIconOf("src/main.rs")).toBe("rust")
    expect(fileIconOf("src/app.tsx")).toBe("react-ts")
    expect(fileIconOf("src/types/lib.d.ts")).toBe("ts-types")
    expect(fileIconOf("src/lib.ts")).toBe("ts")
    expect(fileIconOf("config.yml")).toBe("yaml")
    expect(fileIconOf("Cargo.toml")).toBe("gear")
  })

  it("goes by the whole name before the extension", () => {
    expect(fileIconOf("web/package.json")).toBe("node")
    expect(fileIconOf("tsconfig.json")).toBe("tsconfig")
    expect(fileIconOf("pnpm-lock.yaml")).toBe("pnpm")
  })

  it("matches names and extensions whatever their case", () => {
    // Upstream writes some names in capitals ("README.md"), others not ("dockerfile").
    expect(fileIconOf("README.md")).toBe("readme")
    expect(fileIconOf("docs/readme.MD")).toBe("readme")
    expect(fileIconOf("Dockerfile")).toBe("docker")
    expect(fileIconOf("LICENSE")).toBe("license")
    expect(fileIconOf("SRC/MAIN.RS")).toBe("rust")
  })

  it("takes what follows a leading dot as the extension of a name starting with one", () => {
    expect(fileIconOf(".gitignore")).toBe("git")
    expect(fileIconOf("app/.env")).toBe("gear")
  })

  it("reaches the icons the theme gives by language through those languages' extensions", () => {
    expect(fileIconOf("src/server.mts")).toBe("ts")
    // A name the theme knows still comes first.
    expect(fileIconOf("vite.config.mts")).toBe("vite")
    expect(fileIconOf("index.php")).toBe("php")
    expect(fileIconOf("App.vue")).toBe("vue")
    expect(fileIconOf("Makefile")).toBe("gear")
  })

  it("is the plain document for a file it does not know", () => {
    expect(fileIconOf("notes")).toBe("document")
    expect(fileIconOf("data.zzz-unknown")).toBe("document")
    expect(fileIconOf(".hidden-unknown")).toBe("document")
    expect(fileIconOf("trailing.")).toBe("document")
  })
})

describe("a folder's icon and where icons are loaded from", () => {
  it("is the plain folder, open or closed", () => {
    expect(folderIconOf(true)).toBe("folder-open")
    expect(folderIconOf(false)).toBe("folder")
  })

  it("is one of the app's own files", () => {
    expect(iconUrl("rust")).toBe("/file-icons/rust.svg")
  })
})
