// End-to-end tests for the view in browser mode (the same UI the desktop app
// loads). Run with `bun run e2e`. The desktop app itself has its own smoke
// test: `bun run e2e:desktop` (e2e/desktop/run.ts, WebDriver + tauri-driver).
//
// Spec files are named *.e2e.ts so `bun test` doesn't pick them up.

import { defineConfig, devices } from "@playwright/test";

const PORT = 4831;

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    viewport: { width: 420, height: 760 },
    permissions: ["clipboard-read", "clipboard-write"],
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 420, height: 760 } } }],
  webServer: {
    command: `bun e2e/serve.ts ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
