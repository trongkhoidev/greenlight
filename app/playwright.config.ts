import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 45_000 },
  workers: 2,
  // These tests talk to the real testnet, which has slow moments.
  retries: 1,
  use: { baseURL: "http://localhost:4174", channel: "chrome", acceptDownloads: true },
  webServer: {
    command:
      "npx vite build --outDir dist-test && npx vite preview --outDir dist-test --port 4174 --strictPort",
    env: {
      VITE_TESTNET_CONTRACT: "CCWLHQYNY2Z4XO2V7LMFJ42L5IVH7BMPHAPQADPFPJAFTFNRNCT54NH2",
    },
    url: "http://localhost:4174",
    reuseExistingServer: !process.env.CI,
  },
});
