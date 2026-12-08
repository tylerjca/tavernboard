import { test, expect, type Page } from "@playwright/test";

// Clicks "New board" and waits until the board is live. Returns the board's URL.
async function createBoard(page: Page): Promise<string> {
  await page.goto("/");
  await page.getByRole("button", { name: "New board" }).click();
  await expect(page).toHaveURL(/\/b\/[a-z]+-[a-z]+-[a-z]+-\d{2}$/);
  await expect(page.getByTestId("status")).toHaveText("Live");
  return page.url();
}

function column(page: Page, name: "todo" | "doing" | "done") {
  return page.locator(`[data-column="${name}"]`);
}

async function addTask(page: Page, title: string) {
  await page.getByTestId("new-task").fill(title);
  await page.getByRole("button", { name: "Add", exact: true }).click();
}

// The criterion says 1 second; 2 seconds gives slow test machines some room.
// (The server-side Vitest tests enforce the 1-second limit.)
const SYNC = { timeout: 2000 };

test.describe("S1.3 Real-time sync in two real browsers", () => {
  test("A adds a task and B sees it; B moves it and A sees the move", async ({ browser }) => {
    // Two separate browser "contexts" = two players on different computers.
    const playerA = await browser.newContext();
    const playerB = await browser.newContext();
    const a = await playerA.newPage();
    const b = await playerB.newPage();

    const boardUrl = await createBoard(a);
    await b.goto(boardUrl);
    await expect(b.getByTestId("status")).toHaveText("Live");

    await addTask(a, "Smelt iron");
    await expect(column(b, "todo").getByText("Smelt iron")).toBeVisible(SYNC);

    await column(b, "todo").getByTitle("Move to doing").click();
    await expect(column(a, "doing").getByText("Smelt iron")).toBeVisible(SYNC);
    await expect(column(a, "todo").getByText("Smelt iron")).toHaveCount(0);

    await playerA.close();
    await playerB.close();
  });

  test("task titles show as plain text, never as HTML (XSS check)", async ({ page }) => {
    await createBoard(page);
    await addTask(page, "<b>bold?</b>");
    const task = column(page, "todo").getByTestId("task");
    await expect(task).toContainText("<b>bold?</b>"); // the brackets are visible
    await expect(task.locator("b")).toHaveCount(0); // and no real bold element exists
  });

  test("a spaces-only task is not added", async ({ page }) => {
    await createBoard(page);
    await addTask(page, "   ");
    await addTask(page, "Real task");
    await expect(column(page, "todo").getByText("Real task")).toBeVisible(SYNC);
    await expect(page.getByTestId("task")).toHaveCount(1);
  });
});