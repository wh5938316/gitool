import { resolve } from "node:path"

import tailwindcss from "@tailwindcss/vite"
import { tanstackRouter } from "@tanstack/router-plugin/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

// The Tauri CLI starts this dev server (see `beforeDevCommand` in src-tauri/tauri.conf.json)
// and expects it on a fixed port.
const DEV_PORT = 1420

export default defineConfig({
  plugins: [
    // Must come before the React plugin: it generates src/routeTree.gen.ts from src/routes.
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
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
