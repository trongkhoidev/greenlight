import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const WRONG = new URL("../../examples/wasm/payout_split_wrong.wasm", import.meta.url).pathname;

async function useTestWallet(page: Page) {
  await page.getByText("Connect", { exact: true }).click();
  await page.getByRole("button", { name: "Use a test wallet" }).click();
  await expect(page.locator("summary.mono")).toBeVisible();
}

test("the home page runs the suite and lists testnet bounties", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Run the buggy code" }).click();
  await expect(page.getByText(/Case \d+ fails\./)).toBeVisible();
  await page.getByRole("button", { name: "Run the correct code" }).click();
  await expect(page.getByText("All 16 cases pass.")).toBeVisible();
  await expect(page.locator(".bounty").first()).toBeVisible();
});

test("post, check, commit and export a job on testnet", async ({ page }) => {
  await page.goto("/");
  await useTestWallet(page);
  await page.getByRole("link", { name: "Post a bounty" }).first().click();
  await page.getByRole("button", { name: "Advanced: use your own test module" }).click();

  await page.getByLabel("Reward in XLM").fill("0");
  await page.getByRole("button", { name: /and post/ }).click();
  await expect(page.getByText("The reward must be more than zero")).toBeVisible();

  await page.getByLabel("Title").fill("Web test bounty");
  await page.getByLabel("Reward in XLM").fill("1.5");
  await page.getByLabel("Open for (days)").fill("1");
  const keyFile = page.waitForEvent("download");
  await page.getByRole("button", { name: /and post/ }).click();
  expect((await keyFile).suggestedFilename()).toMatch(/\.key$/);

  await expect(page.getByRole("heading", { name: "Web test bounty" })).toBeVisible();
  await expect(page.getByText("1.5 XLM")).toBeVisible();

  const commit = page.getByRole("button", { name: "Commit", exact: true });
  await page.locator("input[type=file]").first().setInputFiles(WRONG);
  await expect(page.getByText(/Case \d+ gave a wrong answer/)).toBeVisible();
  await expect(commit).toBeDisabled();

  await page.getByRole("button", { name: "Payout split, correct" }).click();
  await expect(page.getByText(/All 16 cases pass/)).toBeVisible();
  await commit.click();
  const exportJob = page.getByRole("button", { name: "Download job.json" });
  await expect(exportJob).toBeVisible();
  const jobFile = page.waitForEvent("download");
  await exportJob.click();
  const job = JSON.parse(readFileSync(await (await jobFile).path(), "utf8"));
  expect(job).toMatchObject({ cases: 16, fuelPerCase: 1_000_000 });
  expect(job.seed).toMatch(/^[0-9a-f]{64}$/);

  // A made-up proof is refused by the contract, with a reason a person can read.
  await page.locator(".drop input").setInputFiles([
    { name: "delivery.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(100) },
    { name: "seal.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(260) },
  ]);
  await page.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(
    page.getByText("The proof does not match this bounty, commitment and seed."),
  ).toBeVisible();
});

test("a client posts a rule in plain words and a solver reads it from Stellar", async ({
  page,
}) => {
  await page.goto("/#/post");
  await page.getByRole("button", { name: "Bulk discount" }).click();

  // A problem is named at the field that has it.
  await page.getByLabel("Name").first().fill("");
  await page.getByRole("button", { name: "Next: set the rule" }).click();
  await expect(page.getByLabel("Name").first()).toBeFocused();
  await page.getByLabel("Name").first().fill("unit price");
  // A new input has no rule yet, so the next step is where it is missed.
  await page.getByRole("button", { name: "Add an input" }).click();
  await page.getByLabel("Name").last().fill("distance");
  await page.getByRole("button", { name: "Next: set the rule" }).click();
  await page.getByRole("button", { name: "Next: check the tests" }).click();
  await expect(page.getByRole("alert")).toContainText("distance is not used");
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Remove input distance" }).click();
  await page.getByRole("button", { name: "Next: set the rule" }).click();

  const formula = page.getByLabel("Rule 1, answer");
  await formula.fill("unit price * cost");
  await page.getByRole("button", { name: "Next: check the tests" }).click();
  await expect(page.locator(".field-error")).toContainText("cost");
  await formula.fill("unit price * quantity * 80%");
  await page.getByRole("button", { name: "Next: check the tests" }).click();

  // Nobody gets past this step without reading the answers and seeing the evidence.
  const next = page.getByRole("button", { name: "Next: set the reward" });
  await expect(page.getByText("Passes all 20 runs")).toBeVisible();
  await expect(page.getByText(/solutions tried in this tab/)).toBeVisible();
  await expect(page.locator(".checks .bad-text")).toHaveCount(0);
  await expect(page.locator(".checks li", { hasText: "Memorised" })).toContainText(
    "Caught in all 20 runs",
  );
  await expect(next).toBeDisabled();
  await page.getByLabel("I read these answers").check();
  await next.click();

  await page.getByRole("button", { name: "Make a test wallet" }).click();
  await page.getByLabel("Title").fill("Guided web test");
  await page.getByLabel("Reward in XLM").fill("1.5");
  const keyFile = page.waitForEvent("download");
  await page.getByRole("button", { name: /and post/ }).click();
  await keyFile;

  await expect(page.getByRole("heading", { name: "Guided web test" })).toBeVisible();
  await expect(page.getByText(/byte for byte/)).toBeVisible();
  await expect(page.locator(".rules")).toContainText("When quantity is at least 10");
  await page.getByText("Input and answer format, for developers").click();
  const starter = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download the starter file" }).click();
  expect(readFileSync(await (await starter).path(), "utf8")).toContain("fn answer(");
  await page.getByText("See what these tests catch").click();
  await page.getByRole("button", { name: "Try wrong solutions" }).click();
  await expect(page.getByText("Passes all 20 runs")).toBeVisible();
});

test("an unknown bounty is explained", async ({ page }) => {
  await page.goto("/#/bounty/999999");
  await expect(page.getByRole("alert")).toContainText("This bounty does not exist.");
});

test("nothing overflows on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of ["/", "/#/post", "/#/bounty/0"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0);
  }
});
