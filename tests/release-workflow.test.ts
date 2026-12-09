import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { SIGNING_SECRETS, updatesOf } from "../scripts/release/updates.ts"

// The release workflow (.github/workflows/release.yml) and the release build's configuration
// (src-tauri/tauri.release.conf.json): what must hold however they change. Nothing here runs the
// workflow; it reads the file as text, written in the shape this repository uses (two-space
// indents, jobs at two, their keys at four), and fails when it cannot find what it looks for.

const root = resolve(import.meta.dirname, "..")
const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8")
const lines = workflow.split("\n")

/** Each job's name and lines (its header excluded). */
function jobs(): Map<string, Array<string>> {
  const start = lines.indexOf("jobs:")
  expect(start).toBeGreaterThan(-1)
  const found = new Map<string, Array<string>>()
  let current: Array<string> | undefined
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break
    const header = line.match(/^ {2}([a-z][a-z0-9_-]*):$/)
    if (header?.[1] !== undefined) {
      current = []
      found.set(header[1], current)
    } else current?.push(line)
  }
  return found
}

/** The value of a job's own key (four spaces in), or undefined. */
function jobKey(body: ReadonlyArray<string>, key: string): string | undefined {
  for (const line of body) {
    const match = line.match(new RegExp(`^ {4}${key}:(.*)$`))
    if (match?.[1] !== undefined) return match[1].trim()
  }
  return undefined
}

/** The keys of a mapping under a job's own key (`outputs:`, `permissions:`). */
function jobMapping(body: ReadonlyArray<string>, key: string): Map<string, string> {
  const start = body.findIndex((line) => line === `    ${key}:`)
  const mapping = new Map<string, string>()
  if (start === -1) return mapping
  for (const line of body.slice(start + 1)) {
    const entry = line.match(/^ {6}([A-Za-z_-]+):\s*(.*)$/)
    if (entry?.[1] === undefined) break
    mapping.set(entry[1], entry[2] ?? "")
  }
  return mapping
}

/** A job's steps (six spaces in), each with its lines, by name (or `uses:` when it has none). */
function stepsOf(body: ReadonlyArray<string>): Array<{ name: string; lines: Array<string> }> {
  const steps: Array<{ name: string; lines: Array<string> }> = []
  for (const line of body) {
    if (line.startsWith("      - ")) steps.push({ name: "", lines: [] })
    const step = steps.at(-1)
    if (step === undefined) continue
    step.lines.push(line)
    const name = line.match(/^ {6}(?:- | {2})name: (.*)$/)
    if (name?.[1] !== undefined) step.name = name[1]
  }
  return steps
}

/** The entries of a step's `env:` (ten spaces in). */
function stepEnv(step: ReadonlyArray<string>): Map<string, string> {
  const start = step.indexOf("        env:")
  const env = new Map<string, string>()
  if (start === -1) return env
  for (const line of step.slice(start + 1)) {
    if (/^ {10}#/.test(line)) continue
    const entry = line.match(/^ {10}([A-Z_]+): (.*)$/)
    if (entry?.[1] === undefined) break
    env.set(entry[1], entry[2] ?? "")
  }
  return env
}

const BUILD_STEP = "Build the app and the disk image"
// Developer ID signing and notarization (Tauri's own variable names, plus the API key's text).
const APPLE_SECRETS = [
  "APPLE_CERTIFICATE",
  "APPLE_CERTIFICATE_PASSWORD",
  "APPLE_SIGNING_IDENTITY",
  "APPLE_API_KEY",
  "APPLE_API_ISSUER",
  "APPLE_API_PRIVATE_KEY",
]
const byName = (a: string, b: string) => a.localeCompare(b)

function needsOf(body: ReadonlyArray<string>): Array<string> {
  const needs = jobKey(body, "needs")
  if (needs === undefined) return []
  return needs
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((each) => each.trim())
    .filter((each) => each !== "")
}

describe("the release workflow", () => {
  it("pins every action to a commit of GitHub's own actions, with its version beside it", () => {
    const uses = lines.filter((line) => /^\s*(- )?uses:/.test(line))
    expect(uses.length).toBeGreaterThan(0)
    for (const line of uses)
      expect(line).toMatch(/^\s*(- )?uses: actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/)
  })

  it("gives no permission at the top and each job its own", () => {
    expect(lines).toContain("permissions: {}")
    const given = [...jobs()].map(([name, body]) => ({
      name,
      permissions: Object.fromEntries(jobMapping(body, "permissions")),
    }))
    expect(given).toEqual([
      { name: "decide", permissions: { contents: "read" } },
      { name: "build", permissions: { contents: "read" } },
      { name: "publish", permissions: { contents: "write" } },
    ])
  })

  it("uses no secret but the signing secrets, and those only in the build step's env", () => {
    const build = stepsOf(jobs().get("build") ?? []).find((step) => step.name === BUILD_STEP)
    expect(build).toBeDefined()
    const env = stepEnv(build?.lines ?? [])
    // Each secret under its own name, in that step's env, and nowhere else in the file.
    const secrets = [...SIGNING_SECRETS, ...APPLE_SECRETS]
    for (const secret of secrets) expect(env.get(secret)).toBe(`\${{ secrets.${secret} }}`)
    const uses = [...workflow.matchAll(/secrets\.([A-Za-z_]+)/g)].map((match) => match[1] ?? "")
    expect(uses.toSorted(byName)).toEqual(secrets.toSorted(byName))
    // A signing variable is only read inside that step (its script checks the key is set).
    const outside = lines.filter(
      (line) =>
        /TAURI_SIGNING|PRIVATE_KEY|APPLE_/.test(line) && !(build?.lines ?? []).includes(line)
    )
    expect(outside.filter((line) => !line.startsWith("#"))).toEqual([])
    expect(workflow).not.toMatch(/toJSON\(secrets\)|secrets\[/)
  })

  it("builds the app for this repository and commit, which is where it updates from", () => {
    const build = stepsOf(jobs().get("build") ?? []).find((step) => step.name === BUILD_STEP)
    const env = stepEnv(build?.lines ?? [])
    expect(env.get("GITOOL_RELEASE_REPOSITORY")).toBe("${{ github.repository }}")
    expect(env.get("GITOOL_BUILD_COMMIT")).toBe("${{ github.sha }}")
  })

  it("runs on pushes to main and by hand, never for a pull request or another workflow", () => {
    const on = lines.slice(lines.indexOf("on:"), lines.indexOf("permissions: {}"))
    expect(on.filter((line) => /^ {2}\S/.test(line))).toEqual(["  push:", "  workflow_dispatch:"])
    expect(on).toContain("    branches: [main]")
    expect(workflow).not.toMatch(/pull_request|workflow_run|workflow_call|issue_comment/)
  })

  it("runs one at a time and never cancels a running release", () => {
    const at = lines.indexOf("concurrency:")
    expect(at).toBeGreaterThan(-1)
    expect(lines.slice(at + 1, at + 3)).toEqual([
      "  group: ${{ github.workflow }}",
      "  cancel-in-progress: false",
    ])
  })

  it("gives every job a time limit, and builds and publishes only from main", () => {
    const all = jobs()
    expect([...all.keys()]).toEqual(["decide", "build", "publish"])
    const limits = [...all].map(([name, body]) => [name, jobKey(body, "timeout-minutes")])
    expect(limits.filter(([, limit]) => !/^\d+$/.test(limit ?? ""))).toEqual([])
    const fromMain = "needs.decide.outputs.action == 'release' && github.ref == 'refs/heads/main'"
    expect(jobKey(all.get("build") ?? [], "if")).toBe(fromMain)
    expect(jobKey(all.get("publish") ?? [], "if")).toBe(fromMain)
  })

  it("refers only to outputs that its jobs declare, of jobs they need", () => {
    const all = jobs()
    const wrong: Array<string> = []
    let seen = 0
    for (const [name, body] of all) {
      const text = body.join("\n")
      const needs = needsOf(body)
      for (const [, job = "", output = ""] of text.matchAll(
        /needs\.([a-z_-]+)\.outputs\.([a-z_-]+)/g
      )) {
        seen += 1
        if (!needs.includes(job)) wrong.push(`${name} uses ${job} without needing it`)
        if (!jobMapping(all.get(job) ?? [], "outputs").has(output))
          wrong.push(`${name} uses ${job}.${output}, which ${job} does not declare`)
      }
      for (const [, step = ""] of text.matchAll(/steps\.([a-z_-]+)\.outputs\./g)) {
        seen += 1
        if (!body.includes(`      - id: ${step}`))
          wrong.push(`${name} uses step ${step}, not its own`)
      }
    }
    expect(seen).toBeGreaterThan(0)
    expect(wrong).toEqual([])
  })

  it("puts no expression inside a script", () => {
    // `${{ }}` in `run:` is pasted into the script before it runs; values go through `env:`.
    const scripts: Array<string> = []
    let indent: number | undefined
    for (const line of lines) {
      const width = line.length - line.trimStart().length
      if (indent !== undefined && line.trim() !== "" && width <= indent) indent = undefined
      if (indent !== undefined) scripts.push(line)
      const run = line.match(/^(\s*)(- )?run:(.*)$/)
      if (run !== null) {
        scripts.push(line)
        if (run[3]?.trim() === "|") indent = (run[1] ?? "").length + (run[2] ?? "").length
      }
    }
    expect(scripts.length).toBeGreaterThan(20)
    expect(scripts.filter((line) => line.includes("${{"))).toEqual([])
  })

  it("builds with the release configuration and hands on the files the scripts checked", () => {
    const build = stepsOf(jobs().get("build") ?? []).find((step) => step.name === BUILD_STEP)
    expect(build?.lines).toContain(
      "          pnpm tauri build --bundles app,dmg --config src-tauri/tauri.release.conf.json"
    )
    expect(workflow).toContain(
      '          node scripts/release/ci.ts stage --version "$VERSION" --out "$RUNNER_TEMP/release"'
    )
    expect(workflow).toContain("          path: ${{ runner.temp }}/release/")
    // Published only once every file is checked as uploaded.
    expect(workflow).toContain(
      '            | node scripts/release/ci.ts check-assets --dir "$RUNNER_TEMP/files"'
    )
  })
})

describe("the release build's configuration", () => {
  const config: unknown = JSON.parse(
    readFileSync(join(root, "src-tauri/tauri.release.conf.json"), "utf8")
  )

  it("signs ad hoc and keeps the version where set-version.ts writes it", () => {
    expect(config).toMatchObject({
      bundle: { active: true, targets: ["app", "dmg"], macOS: { signingIdentity: "-" } },
    })
    expect(JSON.stringify(config)).not.toContain('"version"')
  })

  it("either makes no update files, or makes them with a valid public key", () => {
    // Off: no updater key and no update files. On: both, the key a minisign public key and
    // `requireSignedVersion` set (updatesOf says why anything else is refused).
    expect(updatesOf(config)).not.toHaveProperty("problem")
  })
})
