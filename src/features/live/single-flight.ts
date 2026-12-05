/**
 * Runs work one at a time per key. What is asked for while that key's work runs is merged
 * and run once, right after: never two at once, never a request lost, and a burst of
 * requests during a slow run costs one more run, not one per request.
 */
export class SingleFlight<T> {
  private readonly queued = new Map<string, { next: T | undefined }>()
  private readonly merge: (queued: T, incoming: T) => T
  private readonly work: (key: string, value: T) => Promise<void>
  private readonly settled = new Set<() => void>()

  constructor(
    merge: (queued: T, incoming: T) => T,
    work: (key: string, value: T) => Promise<void>
  ) {
    this.merge = merge
    this.work = work
  }

  request(key: string, value: T): void {
    const running = this.queued.get(key)
    if (running !== undefined) {
      running.next = running.next === undefined ? value : this.merge(running.next, value)
      return
    }
    const slot: { next: T | undefined } = { next: undefined }
    this.queued.set(key, slot)
    void this.drain(key, value, slot)
  }

  /** Whether work for `key` is running. */
  busy(key: string): boolean {
    return this.queued.has(key)
  }

  /** Settles once no work is running for any key. */
  idle(): Promise<void> {
    if (this.queued.size === 0) return Promise.resolve()
    return new Promise((resolve) => {
      this.settled.add(resolve)
    })
  }

  private async drain(key: string, first: T, slot: { next: T | undefined }): Promise<void> {
    let value: T | undefined = first
    while (value !== undefined) {
      try {
        await this.work(key, value)
      } catch {
        // A failed run leaves the queries as they were; the next change or focus retries.
      }
      value = slot.next
      slot.next = undefined
    }
    this.queued.delete(key)
    if (this.queued.size === 0) {
      for (const resolve of this.settled) resolve()
      this.settled.clear()
    }
  }
}
