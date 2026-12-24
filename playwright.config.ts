import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // Every test starts its own app with its own profile, so they can run side by side.
  fullyParallel: true,
  workers: process.env.CI ? 1 : 4,
  reporter: [['list']]
})
