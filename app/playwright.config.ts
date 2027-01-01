import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 45_000 },
  workers: 2,
  // These tests talk to the real testnet, which has slow moments.
  retries: 1,
  use: { baseURL: "http://localhost:4173", channel: "chrome", acceptDownloads: true },
  webServer: {
    command: "npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
  },
});
