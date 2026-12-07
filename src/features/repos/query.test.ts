import { QueryObserver } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"

import { createQueryClient } from "@/features/repos/query"

// The few parts of a page the query client listens to, without a DOM: events and whether
// the page is visible. Set up before the query client's modules look for a window.
const page = vi.hoisted(() => {
  const window = new EventTarget()
  const visibility: { visibilityState: "hidden" | "visible" } = { visibilityState: "hidden" }
  const document = Object.assign(new EventTarget(), visibility)
  vi.stubGlobal("window", window)
  vi.stubGlobal("document", document)
  return { window, document }
})

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 30)
  })

it("refetches what is on screen when the window gains focus, and on nothing else", async () => {
  const client = createQueryClient()
  client.mount()
  let calls = 0
  const observer = new QueryObserver(client, {
    queryKey: ["on-screen"],
    queryFn: () => Promise.resolve((calls += 1)),
  })
  const unsubscribe = observer.subscribe(() => undefined)
  await vi.waitFor(() => {
    expect(calls).toBe(1)
  })

  // The window shown for the first time after its page loaded, with nobody at it; then the
  // network going away and coming back. None of it is a person coming back.
  page.document.visibilityState = "visible"
  page.document.dispatchEvent(new Event("visibilitychange"))
  page.window.dispatchEvent(new Event("offline"))
  page.window.dispatchEvent(new Event("online"))
  await settle()
  expect(calls).toBe(1)

  // A person comes back to the window.
  page.window.dispatchEvent(new Event("focus"))
  await vi.waitFor(() => {
    expect(calls).toBe(2)
  })

  // Away to another app and back again.
  page.window.dispatchEvent(new Event("blur"))
  page.document.dispatchEvent(new Event("visibilitychange"))
  await settle()
  expect(calls).toBe(2)
  page.window.dispatchEvent(new Event("focus"))
  await vi.waitFor(() => {
    expect(calls).toBe(3)
  })
  unsubscribe()
  client.unmount()
})
