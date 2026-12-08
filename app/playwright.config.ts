import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts", // ".e2e.ts" so Vitest doesn't try to run these
  timeout: 30_000,
  retries: 0, // no automatic retries: a flaky test should be seen, not hidden
  reporter: process.env.CI ? "list" : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://localhost:8787",
    trace: "retain-on-failure", // keeps a step-by-step recording when a test fails
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // Starts the app locally before the tests, and stops it afterwards.
  webServer: {
    command: "npx wrangler dev --port 8787",
    url: "http://localhost:8787",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});