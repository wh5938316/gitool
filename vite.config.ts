import { createRequire } from "node:module"
import { resolve } from "node:path"

import tailwindcss from "@tailwindcss/vite"
import { tanstackRouter } from "@tanstack/router-plugin/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

// The Tauri CLI starts this dev server (see `beforeDevCommand` in src-tauri/tauri.conf.json)
// and expects it on a fixed port.
const DEV_PORT = 1420

// The Markdown reader (mdast-util-from-markdown, for a commit's message) decodes `&amp;` and
// the like with decode-named-character-reference, whose build for browsers does it by writing
// the reference into an element's `innerHTML`. Its other build looks the names up in a table:
// that one, so that nothing the page shows goes through `innerHTML` (and a content security
// policy can say so). Resolved from the reader's own folder: pnpm keeps it out of the top.
const fromMarkdown = createRequire(import.meta.url).resolve("mdast-util-from-markdown")
const decodeByTable = createRequire(fromMarkdown).resolve("decode-named-character-reference")

export default defineConfig({
  plugins: [
    // Must come before the React plugin: it generates src/routeTree.gen.ts from src/routes.
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: [
      { find: "@", replacement: resolve(import.meta.dirname, "./src") },
      { find: /^decode-named-character-reference$/, replacement: decodeByTable },
    ],
  },
  clearScreen: false,
  server: {
    port: DEV_PORT,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"],
    },
  },
  build: {
    // The app only ever runs in the system WebKit of a recent macOS.
    target: "safari17",
  },
  worker: {
    format: "es",
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    // The interface's words, in English, before any test file runs.
    setupFiles: ["src/i18n/test-setup.ts"],
  },
})
