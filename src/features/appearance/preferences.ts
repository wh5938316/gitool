import { useSyncExternalStore } from "react"

/**
 * How the app looks: its colour scheme and whether it moves, each following the system
 * unless chosen in Settings (Magpie's Appearance and Reduce motion). Kept in the web view's
 * local storage, which is read before the first paint; a self-test keeps them in memory
 * instead (`keepPreferencesInMemory`), since that storage is the person's own.
 */
export type ColorScheme = "system" | "light" | "dark"
export type Motion = "system" | "reduce"
export type Preferences = { colorScheme: ColorScheme; motion: Motion }

const DEFAULTS: Preferences = { colorScheme: "system", motion: "system" }
/** "theme" is the key the colour scheme was kept under before there was a setting. */
const KEYS = { colorScheme: "theme", motion: "motion" } as const
const SCHEMES: ReadonlyArray<string> = ["system", "light", "dark"] satisfies Array<ColorScheme>
const MOTIONS: ReadonlyArray<string> = ["system", "reduce"] satisfies Array<Motion>

type Storage = { get: (key: string) => string | null; set: (key: string, value: string) => void }

const webStorage: Storage = {
  get: (key) => localStorage.getItem(key),
  set: (key, value) => {
    localStorage.setItem(key, value)
  },
}

let storage = webStorage

const isScheme = (value: string | null): value is ColorScheme =>
  value !== null && SCHEMES.includes(value)
const isMotion = (value: string | null): value is Motion =>
  value !== null && MOTIONS.includes(value)

function read(): Preferences {
  const scheme = storage.get(KEYS.colorScheme)
  const motion = storage.get(KEYS.motion)
  return {
    colorScheme: isScheme(scheme) ? scheme : "system",
    motion: isMotion(motion) ? motion : "system",
  }
}

let current: Preferences = read()
const listeners = new Set<() => void>()

function publish(next: Preferences) {
  current = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The preferences now, re-rendering when they change. */
export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, () => current)
}

export function preferences(): Preferences {
  return current
}

/** Chooses one of them, keeps it and applies it. */
export function setPreference<K extends keyof Preferences>(key: K, value: Preferences[K]) {
  storage.set(KEYS[key], value)
  publish({ ...current, [key]: value })
}

/**
 * For self-tests: from now on the preferences live in memory only, starting from the
 * defaults, so a test that picks one never changes what the person chose, and a person's
 * choice (dark, less motion) never changes what a test sees.
 */
export function keepPreferencesInMemory() {
  const kept = new Map<string, string>()
  storage = { get: (key) => kept.get(key) ?? null, set: (key, value) => kept.set(key, value) }
  publish({ ...DEFAULTS })
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"

/**
 * Whether to keep still: chosen in Settings (or set by a self-test on the document), or
 * asked by the system. CSS animations and transitions follow the same two (index.css);
 * motion driven from script (`Element.animate`, a spring stepped each frame) asks here,
 * since the stylesheet cannot reach it.
 */
export function calm(): boolean {
  return (
    document.documentElement.dataset["motion"] === "reduce" ||
    window.matchMedia(REDUCED_MOTION).matches
  )
}
