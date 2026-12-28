import { defineConfig, devices } from "@playwright/test";

const ci = process.env["CI"];

export default defineConfig({
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(ci),
  fullyParallel: true,
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    {
      name: "firefox",
      grep: /@every-browser/u,
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      grep: /@every-browser/u,
      use: { ...devices["Desktop Safari"] },
    },
  ],
  reporter: ci === undefined ? "line" : [["github"], ["line"]],
  retries: 0,
  testDir: `${import.meta.dirname}/e2e`,
  timeout: 30_000,
  use: {
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  workers: ci === undefined ? "50%" : 4,
});
