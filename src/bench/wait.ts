import { backend } from "@/lib/backend"

/** Bounded waits for the self-tests: every wait has a limit and names what it waited for. */

export const seconds = (ms: number) => `${(ms / 1000).toFixed(0)} s`

/**
 * Resolves after about `ms`. A window that is not drawn (the screen locked) may still say
 * it is visible while its timers are slowed to about one a minute; round trips to the
 * backend are not slowed, so the backend keeps the time too and the first to answer wins.
 */
export function sleep(ms: number): Promise<void> {
  return Promise.race([
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
    backend.selftestWait(ms).then(() => undefined),
  ])
}

export const late: unique symbol = Symbol("late")

/** `promise`, or an error naming `what` once `ms` have passed. */
export async function within<T>(
  what: string,
  promise: Promise<T>,
  ms: number
): Promise<Awaited<T>> {
  const result = await Promise.race([promise, sleep(ms).then((): typeof late => late)])
  if (result === late) throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
  return result
}

/**
 * Polls `condition` (which may ask the backend) every `intervalMs` until it holds; false
 * once `ms` have passed. No animation frames, so it also runs while the window is not drawn.
 */
export async function pollUntil(
  condition: () => Promise<boolean> | boolean,
  ms: number,
  intervalMs = 50
): Promise<boolean> {
  // One deadline for the whole wait (each backend wait holds a thread until it is due),
  // raced with every poll, so a condition that never answers ends the wait as well.
  const deadline = sleep(ms).then((): typeof late => late)
  const until = performance.now() + ms
  for (;;) {
    const result = await Promise.race([Promise.resolve().then(condition), deadline])
    if (result === true) return true
    if (result === late || performance.now() >= until) return false
    await sleep(intervalMs)
  }
}

/**
 * Waits for running transitions and animations to end (a page sliding in, a popover
 * fading), at most `ms`: a place or a picture taken next is where things rest. Infinite
 * ones, like a spinner, are left alone; a window that is not drawn never ends them, hence
 * the limit. Says whether they all ended.
 */
export async function animationsEnded(ms = 2000): Promise<boolean> {
  const running = document
    .getAnimations()
    .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
    .map((animation) => animation.finished.catch(() => undefined))
  const ended = Promise.all(running).then(() => true)
  return Promise.race([ended, sleep(ms).then(() => false)])
}
