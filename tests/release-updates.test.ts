import { execFileSync } from "node:child_process"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  PLATFORM,
  RELEASE_CONFIG,
  assetProblems,
  assetUrl,
  enableUpdates,
  formatJson,
  isRepository,
  latestJson,
  parsePublicKey,
  updatesOf,
  verifySignature,
} from "../scripts/release/updates.ts"
import { INSTALL_HEADING, releaseNotes } from "../scripts/release/version.ts"

// In-app updates on the release side (scripts/release/updates.ts): the public key that turns them
// on, checking a signature the way the app's updater does, the configuration that one command
// writes, and the release's latest.json. Every key here is made up for the test.

const root = resolve(import.meta.dirname, "..")
const b64 = (text: string | Buffer) => Buffer.from(text).toString("base64")

/** A minisign key pair made here, and the public key as Tauri writes it. */
function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url")
  const keyId = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  const line = b64(Buffer.concat([Buffer.from("Ed"), keyId, raw]))
  const pubkey = b64(`untrusted comment: minisign public key: 0807060504030201\n${line}\n`)
  /** A `.sig` file's contents for `data`, as the Tauri CLI writes one (prehashed). */
  const signFile = (data: Buffer, comment: string) => {
    const signature = sign(null, createHash("blake2b512").update(data).digest(), privateKey)
    const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey)
    return b64(
      [
        "untrusted comment: signature from tauri secret key",
        b64(Buffer.concat([Buffer.from("ED"), keyId, signature])),
        `trusted comment: ${comment}`,
        b64(global),
        "",
      ].join("\n")
    )
  }
  return { pubkey, signFile }
}

const folders: Array<string> = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const run = (...args: Array<string>) =>
  execFileSync("node", [join(root, "scripts/release/enable-updates.ts"), ...args], {
    encoding: "utf8",
  })

describe("the public key", () => {
  it("is read as Tauri writes it, with minisign's key id", () => {
    const { pubkey } = keyPair()
    expect(parsePublicKey(pubkey)).toMatchObject({ keyId: "0807060504030201" })
  })

  it("is refused when it is not one", () => {
    const problems = [
      "not base64!",
      b64("just one line"),
      b64("untrusted comment: x\nAAAA\n"),
      b64(`untrusted comment: x\n${b64(Buffer.alloc(42))}\n`),
    ].map((text) => parsePublicKey(text))
    expect(problems.every((each) => "problem" in each)).toBe(true)
  })
})

describe("a signature", () => {
  // minisign-verify's own test vector (a prehashed signature of "test"), in Tauri's wrapping:
  // checks this code against the format's reference rather than only against itself.
  const referenceKey = b64(
    "untrusted comment: minisign public key E7620F1842B4E81F\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n"
  )
  const referenceSignature = b64(
    [
      "untrusted comment: signature from minisign secret key",
      "RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=",
      "trusted comment: timestamp:1556193335\tfile:test",
      "y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==",
    ].join("\n")
  )

  it("holds for the format's reference vector, and not for other data", () => {
    // The key id as minisign itself prints it in the key's comment.
    expect(parsePublicKey(referenceKey)).toMatchObject({ keyId: "E7620F1842B4E81F" })
    expect(verifySignature(Buffer.from("test"), referenceSignature, referenceKey)).toEqual({
      trustedComment: "timestamp:1556193335\tfile:test",
      signedVersion: null,
    })
    expect(verifySignature(Buffer.from("Test"), referenceSignature, referenceKey)).toEqual({
      problem: "the signature does not match the file",
    })
  })

  it("gives the version the CLI signed for", () => {
    const { pubkey, signFile } = keyPair()
    const data = Buffer.from("an update")
    const signature = signFile(data, "timestamp:1\tfile:gitool.app.tar.gz\tversion:1.2.3")
    expect(verifySignature(data, signature, pubkey)).toMatchObject({ signedVersion: "1.2.3" })
  })

  it("is refused from another key, or with a trusted comment changed after signing", () => {
    const mine = keyPair()
    const theirs = keyPair()
    const data = Buffer.from("an update")
    const signature = theirs.signFile(data, "timestamp:1\tversion:1.2.3")
    // Same key id, other key: the signature does not hold.
    expect(verifySignature(data, signature, mine.pubkey)).toEqual({
      problem: "the signature does not match the file",
    })
    expect(verifySignature(data, referenceSignatureOf(signature), mine.pubkey)).toMatchObject({
      problem: expect.stringContaining("signed with key") as unknown,
    })
    const lines = Buffer.from(mine.signFile(data, "timestamp:1\tversion:1.2.3"), "base64")
      .toString("utf8")
      .replace("version:1.2.3", "version:9.9.9")
    expect(verifySignature(data, b64(lines), mine.pubkey)).toEqual({
      problem: "the signature's trusted comment is not signed",
    })
  })
})

/** `signature` with its key id replaced by another. */
function referenceSignatureOf(signature: string): string {
  const lines = Buffer.from(signature, "base64").toString("utf8").split("\n")
  const bytes = Buffer.from(lines[1] ?? "", "base64")
  bytes.fill(9, 2, 10)
  lines[1] = bytes.toString("base64")
  return b64(lines.join("\n"))
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * A release configuration with updates off: `text` without the keys enable-updates.ts writes. The
 * repository's own configuration may be either way (the owner turns updates on in it), so tests
 * that need it off start from this, never from the file as it is.
 */
function withoutUpdates(text: string): string {
  const config: unknown = JSON.parse(text)
  if (!isRecord(config) || !isRecord(config["bundle"])) throw new Error("no bundle section")
  const bundle = Object.entries(config["bundle"]).filter(
    ([key]) => key !== "createUpdaterArtifacts"
  )
  const rest = Object.entries(config).filter(([key]) => key !== "plugins")
  return formatJson({ ...Object.fromEntries(rest), bundle: Object.fromEntries(bundle) })
}

/** What a configuration says about updates: off, the key id they are on with, or what is wrong. */
function stateOf(text: string): string {
  const checked = updatesOf(JSON.parse(text))
  if ("problem" in checked) return `problem: ${checked.problem}`
  if (!checked.updates.enabled) return "off"
  const key = parsePublicKey(checked.updates.pubkey)
  return "problem" in key ? `problem: ${key.problem}` : `on, key ${key.keyId}`
}

/** `text` with its updates taken off, then put back with its own key if it had one. */
function offAndOnAgain(text: string): string {
  const checked = updatesOf(JSON.parse(text))
  const pubkey = "updates" in checked && checked.updates.enabled ? checked.updates.pubkey : null
  return pubkey === null ? withoutUpdates(text) : enableUpdates(withoutUpdates(text), pubkey)
}

describe("the release configuration", () => {
  // The repository's, off or on: every test here holds either way.
  const text = readFileSync(join(root, RELEASE_CONFIG), "utf8")
  const off = withoutUpdates(text)

  it("is written back byte for byte by the formatter the enabling command uses", () => {
    expect(formatJson(JSON.parse(text))).toBe(text)
  })

  it("is off, or on with a public key that has a key id, and never half set", () => {
    expect(stateOf(text)).toMatch(/^(?:off|on, key [0-9A-F]{16})$/)
    expect(stateOf(off)).toBe("off")
  })

  it("comes back the same when its updates are taken off and put back with its own key", () => {
    // So `off` is the file as it was, or would be, before enable-updates.ts ran. Also on a copy
    // turned off and one turned on, so both ways are covered whichever way the file is.
    const each = [text, off, enableUpdates(off, keyPair().pubkey)]
    expect(each.map((config) => offAndOnAgain(config))).toEqual(each)
  })

  it("turns updates on with a key, and reads back as on", () => {
    const { pubkey } = keyPair()
    const next = enableUpdates(off, pubkey)
    const parsed: unknown = JSON.parse(next)
    expect(parsed).toMatchObject({
      bundle: { createUpdaterArtifacts: true, macOS: { signingIdentity: "-" } },
      plugins: { updater: { pubkey, requireSignedVersion: true } },
    })
    expect(updatesOf(parsed)).toEqual({
      updates: { enabled: true, pubkey, keyId: "0807060504030201" },
    })
    expect(formatJson(parsed)).toBe(next)
    // Again with another key: replaced, nothing else changes. The same from the file as it is.
    const other = keyPair().pubkey
    expect(enableUpdates(next, other)).toBe(next.replace(pubkey, other))
    expect(enableUpdates(text, other)).toBe(enableUpdates(off, other))
  })

  it("refuses a key that is not one, and changes nothing", () => {
    expect(() => enableUpdates(text, "not a key")).toThrow("not base64")
  })

  it("is off without the key, and a mistake when half set", () => {
    const { pubkey } = keyPair()
    const bundle = { active: true }
    const updater = { pubkey, requireSignedVersion: true }
    expect(updatesOf({ bundle })).toEqual({ updates: { enabled: false } })
    const wrong = [
      { bundle: { ...bundle, createUpdaterArtifacts: true } },
      { bundle, plugins: { updater } },
      { bundle: { ...bundle, createUpdaterArtifacts: false }, plugins: { updater } },
      {
        bundle: { ...bundle, createUpdaterArtifacts: true },
        plugins: { updater: { pubkey, requireSignedVersion: false } },
      },
      {
        bundle: { ...bundle, createUpdaterArtifacts: true },
        plugins: { updater: { ...updater, endpoints: ["https://example.invalid/latest.json"] } },
      },
      {
        bundle: { ...bundle, createUpdaterArtifacts: true },
        plugins: { updater: { ...updater, pubkey: "nope" } },
      },
    ]
    expect(wrong.map((config) => "problem" in updatesOf(config))).toEqual(wrong.map(() => true))
  })

  it("is changed by the command, which says so", () => {
    const folder = mkdtempSync(join(tmpdir(), "gitool-updates-"))
    folders.push(folder)
    mkdirSync(join(folder, "src-tauri"))
    writeFileSync(join(folder, RELEASE_CONFIG), off)
    expect(run("--check", "--root", folder)).toBe("updates are off (no public key)\n")
    const { pubkey } = keyPair()
    expect(run(pubkey, "--root", folder)).toContain("updates are on")
    expect(run("--check", "--root", folder)).toBe("updates are on, key 0807060504030201\n")
    expect(readFileSync(join(folder, RELEASE_CONFIG), "utf8")).toBe(enableUpdates(off, pubkey))
  })
})

describe("latest.json", () => {
  it("is in the updater's format, pointing at this release's update file", () => {
    const url = assetUrl("someone/something", "v1.2.3", "gitool_1.2.3_aarch64.app.tar.gz")
    expect(url).toBe(
      "https://github.com/someone/something/releases/download/v1.2.3/gitool_1.2.3_aarch64.app.tar.gz"
    )
    const parsed: unknown = JSON.parse(
      latestJson({
        version: "1.2.3",
        notes: "Changes since v1.2.2:\n\n- one\n",
        pubDate: new Date("2026-12-08T10:00:00Z"),
        signature: "c2lnbmF0dXJl\n",
        url,
      })
    )
    expect(parsed).toEqual({
      version: "1.2.3",
      notes: "Changes since v1.2.2:\n\n- one\n",
      pub_date: "2026-12-08T10:00:00.000Z",
      platforms: { [PLATFORM]: { signature: "c2lnbmF0dXJl", url } },
    })
    expect(() =>
      latestJson({
        version: "1.2.3",
        notes: "",
        pubDate: new Date(),
        signature: "",
        url: "http://example.invalid/x",
      })
    ).toThrow("not https")
  })

  it("has the release's changes as its notes, not the install steps", () => {
    const manifest = latestJson({
      version: "1.2.3",
      notes: releaseNotes(["Second change", "First change"], "v1.2.2"),
      pubDate: new Date("2026-12-08T10:00:00Z"),
      signature: "c2lnbmF0dXJl\n",
      url: assetUrl("someone/something", "v1.2.3", "gitool_1.2.3_aarch64.app.tar.gz"),
    })
    const parsed: unknown = JSON.parse(manifest)
    expect(parsed).toMatchObject({
      notes: "Changes since v1.2.2:\n\n- Second change\n- First change\n",
    })
    expect(manifest).not.toContain("xattr")
    expect(manifest).not.toContain(INSTALL_HEADING)
  })

  it("takes only owner/name for the repository", () => {
    expect(["someone/something", "a-b/c.d_e"].map(isRepository)).toEqual([true, true])
    expect(["someone", "a/b/c", "-a/b", "a/..", "a/b c", ""].map(isRepository)).toEqual(
      Array.from({ length: 6 }, () => false)
    )
  })
})

describe("the release's files", () => {
  it("are all up only when each is uploaded with its size", () => {
    const files = [
      { name: "a.dmg", size: 10 },
      { name: "latest.json", size: 3 },
    ]
    const up = { assets: files.map((file) => ({ ...file, state: "uploaded" })) }
    expect(assetProblems(up, files)).toEqual([])
    expect(
      assetProblems(
        {
          assets: [
            { name: "a.dmg", size: 9, state: "uploaded" },
            { name: "x", size: 3, state: "uploaded" },
          ],
        },
        files
      )
    ).toEqual(["a.dmg is 9 bytes there, 10 here", "latest.json is not in the release"])
    expect(assetProblems({ assets: [{ name: "a.dmg", size: 10, state: "new" }] }, files)).toEqual([
      "a.dmg is new",
      "latest.json is not in the release",
    ])
  })
})
