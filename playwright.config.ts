import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  outputDir: "tmp/playwright",
  fullyParallel: true,
  workers: 4,
  use: { baseURL: "http://localhost:5199", channel: "chrome" },
  webServer: { command: "npm run dev", url: "http://localhost:5199", reuseExistingServer: true },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { ...devices["Pixel 7"], channel: "chrome" } },
  ],
});
