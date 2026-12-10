import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

// The page's content security policy (src-tauri/tauri.conf.json, `app.security.csp`): what must
// hold however it changes. Tauri sends it as a header with every HTML file it serves, adding to
// `script-src` a hash of each script file of the build; the self-tests see what it blocks
// (src/bench/policy.ts, judged in bench/launch.mjs). Read as text, not run. Below it, the
// workers' policy (src-tauri/src/worker_policy.rs), which every other file the app serves gets.

const root = resolve(import.meta.dirname, "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")
const json = (path: string): unknown => JSON.parse(read(path))

/** `value[key]` for a JSON object, or undefined. */
function at(value: unknown, ...keys: ReadonlyArray<string>): unknown {
  let current = value
  for (const key of keys) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined
    const found: unknown = Object.entries(current).find(([name]) => name === key)?.[1]
    current = found
  }
  return current
}

/** A directive's sources, written as one string or a list. */
const words = (sources: unknown): Array<string> =>
  typeof sources === "string"
    ? sources.split(/\s+/).filter((word) => word !== "")
    : Array.isArray(sources)
      ? sources.map(String)
      : []

/** A policy as Tauri takes it (a string, or directives to sources), as directive → sources. */
function directivesOf(csp: unknown): Map<string, Array<string>> {
  const found = new Map<string, Array<string>>()
  if (typeof csp === "string") {
    for (const directive of csp.split(";")) {
      const [name, ...sources] = words(directive)
      if (name !== undefined) found.set(name, sources)
    }
  } else if (typeof csp === "object" && csp !== null) {
    for (const [name, sources] of Object.entries(csp)) found.set(name, words(sources))
  }
  return found
}

/** RFC 7396, as the Tauri CLI merges a `--config` file into tauri.conf.json. */
function mergePatch(target: unknown, patch: unknown): unknown {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return patch
  const merged: Record<string, unknown> =
    typeof target === "object" && target !== null && !Array.isArray(target)
      ? Object.fromEntries(Object.entries(target))
      : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key]
    else merged[key] = mergePatch(merged[key], value)
  }
  return merged
}

const config = json("src-tauri/tauri.conf.json")
const policy = directivesOf(at(config, "app", "security", "csp"))
const sources = (directive: string) => policy.get(directive) ?? []

/** The one host the page may load from, as the core crate names it (avatars.rs). */
const avatarHost =
  /pub const AVATAR_HOST: &str = "([^"]+)";/.exec(read("crates/gitool-core/src/avatars.rs"))?.[1] ??
  "(AVATAR_HOST not found)"

/** A keyword source such as `'self'` or `'none'`. */
const isKeyword = (source: string) => /^'[a-z-]+'$/.test(source)

describe("the page's content security policy", () => {
  it("is there, and refuses everything not named", () => {
    expect(policy.size).toBeGreaterThan(0)
    expect(sources("default-src")).toEqual(["'none'"])
  })

  it("runs only the app's own scripts, and no code made from text", () => {
    const scripts = sources("script-src")
    for (const forbidden of ["'unsafe-inline'", "'unsafe-eval'", "*", "http:", "https:"])
      expect(scripts).not.toContain(forbidden)
    // The app's files, and compiling WebAssembly (the diff highlighter and word diff), which
    // is not eval: nothing else, no address at all.
    expect(scripts).toEqual(["'self'", "'wasm-unsafe-eval'"])
    expect(sources("worker-src")).toEqual(["'self'"])
  })

  it("names no plugins, base address, form target or frame", () => {
    const none = ["object-src", "base-uri", "form-action", "frame-src"]
    expect(none.map((directive) => [directive, sources(directive)])).toEqual(
      none.map((directive) => [directive, ["'none'"]])
    )
  })

  it("loads pictures from the avatar host only, outside the app's own files", () => {
    expect(avatarHost).toBe("avatars.githubusercontent.com")
    const external = sources("img-src").filter((source) => !isKeyword(source))
    // `data:`: the check marks drawn by CSS masks, and the self-tests' synthetic avatars.
    expect(external).toEqual(["data:", `https://${avatarHost}`])
  })

  it("connects to Tauri's ipc: protocol only", () => {
    expect(sources("connect-src")).toEqual(["ipc://localhost"])
  })

  it("names no other address in any directive", () => {
    const allowed = new Map([
      ["img-src", ["data:", `https://${avatarHost}`]],
      ["connect-src", ["ipc://localhost"]],
    ])
    const unexpected = [...policy].flatMap(([directive, listed]) =>
      listed
        .filter((word) => !isKeyword(word) && !(allowed.get(directive) ?? []).includes(word))
        .map((word) => `${directive} ${word}`)
    )
    expect(unexpected).toEqual([])
  })

  it("keeps 'unsafe-inline' for styles working: no nonce or hash beside it", () => {
    // A nonce or hash in the same directive makes browsers ignore 'unsafe-inline'; Tauri adds
    // a style nonce for every <style> in index.html (there must be none, see below).
    expect(sources("style-src").filter((source) => /^'(nonce|sha\d+)-/.test(source))).toEqual([])
    expect(sources("style-src")).not.toContain("'unsafe-eval'")
  })

  it("has no inline script or style in index.html, nor a policy of its own", () => {
    const html = read("index.html")
    expect(html).not.toMatch(/<style\b/i)
    expect(html).not.toMatch(/<script\b(?![^>]*\bsrc=)[^>]*>/i)
    expect(html).not.toMatch(/http-equiv=["']?content-security-policy/i)
  })

  it("is the same in the release build, which merges tauri.release.conf.json", () => {
    const merged = mergePatch(config, json("src-tauri/tauri.release.conf.json"))
    expect(at(merged, "app", "security")).toEqual(at(config, "app", "security"))
    expect(at(json("src-tauri/tauri.release.conf.json"), "app", "security")).toBeUndefined()
  })
})

/** The workers' policy, as the app's shell writes it (worker_policy.rs). */
const workerPolicyText =
  /pub const POLICY: &str = "([^"]+)";/.exec(read("src-tauri/src/worker_policy.rs"))?.[1] ?? ""
const workerPolicy = directivesOf(workerPolicyText)

/** The scripts the app starts its workers from (Vite `?worker&url` imports). */
const WORKER_ENTRIES = [
  "src/lib/highlight-worker.ts",
  "src/features/commits/message-worker.ts",
  "src/bench/policy-worker.ts",
]

/** Every TypeScript file of the page's, tests left out, relative to the repository. */
function pageSources(): Array<string> {
  return readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
    .map((path) => `src/${path}`)
}

describe("the workers' content security policy", () => {
  it("is written in the shell, and refuses everything not named", () => {
    expect(workerPolicyText).not.toBe("")
    expect(workerPolicy.get("default-src")).toEqual(["'none'"])
  })

  it("runs only the app's own scripts and compiles WebAssembly, and allows nothing else", () => {
    // No connection either: the workers fetch nothing (their WebAssembly is inlined).
    expect([...workerPolicy.keys()]).toEqual(["default-src", "script-src"])
    expect(workerPolicy.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"])
    const everything = [...workerPolicy.values()].flat()
    for (const forbidden of ["'unsafe-eval'", "'unsafe-inline'", "blob:", "data:", "*"])
      expect(everything).not.toContain(forbidden)
    expect(everything.filter((source) => !isKeyword(source))).toEqual([])
  })

  it("is never wider than the page's, directive by directive", () => {
    const wider = [...workerPolicy].flatMap(([directive, listed]) => {
      const pages = policy.get(directive) ?? sources("default-src")
      return listed
        .filter((source) => !pages.includes(source))
        .map((source) => `${directive} ${source}`)
    })
    expect(wider).toEqual([])
  })

  it("covers every worker the app starts: the page lets it start, the watch listens first", () => {
    expect(sources("worker-src")).toEqual(["'self'"])
    const starts = pageSources().filter((path) => /\bnew Worker\(/.test(read(path)))
    expect(starts).toEqual(["src/lib/workers.ts"])
    const entries = pageSources()
      .flatMap((path) => [...read(path).matchAll(/from "@\/([^"?]+)\?worker&url"/g)])
      .map((match) => `src/${match[1] ?? ""}`)
      .toSorted()
    expect(entries).toEqual(WORKER_ENTRIES.toSorted())
    const firstImports = WORKER_ENTRIES.map((entry) => [
      entry,
      /^import\b[^\n]*$/m.exec(read(entry))?.[0],
    ])
    expect(firstImports).toEqual(
      WORKER_ENTRIES.map((entry) => [entry, 'import "@/lib/worker-policy-watch"'])
    )
  })
})
