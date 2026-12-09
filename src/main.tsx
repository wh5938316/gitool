import { QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider, createRouter } from "@tanstack/react-router"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import { watchLastInput } from "@/components/last-input"
import { ThemeProvider } from "@/components/theme-provider"
import { DiffHighlightProvider } from "@/features/diff/highlight"
import { createQueryClient } from "@/features/repos/query"
import { followLanguagePreference } from "@/i18n/language"
import { routeTree } from "@/routeTree.gen"
import { runSelftest } from "@/selftest"

// Before anything renders: the first paint is already in the chosen language.
followLanguagePreference()
// From the start too: the keyboard's focus ring and a tooltip on focus follow the last input.
watchLastInput()

const router = createRouter({ routeTree })
const queryClient = createQueryClient()

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}

const rootElement = document.querySelector("#root")
if (rootElement === null) throw new Error("index.html has no #root element")

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        {/* Mounted once for the whole app, so highlighting workers stay warm between views. */}
        <DiffHighlightProvider>
          <RouterProvider router={router} />
        </DiffHighlightProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>
)

void runSelftest(router, queryClient)
