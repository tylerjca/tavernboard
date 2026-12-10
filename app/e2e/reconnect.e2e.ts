import { test, expect, type Page } from "@playwright/test";

async function createBoard(page: Page): Promise<string> {
  await page.goto("/");
  await page.getByRole("button", { name: "New board" }).click();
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

test.describe("S1.5 Reconnect", () => {
  test("B goes offline: editing is disabled; B comes back: the board catches up", async ({ browser }) => {
    const playerA = await browser.newContext();
    const playerB = await browser.newContext();
    const a = await playerA.newPage();
    const b = await playerB.newPage();

    const boardUrl = await createBoard(a);
    await b.goto(boardUrl);
    await expect(b.getByTestId("status")).toHaveText("Live");

    // B's Wi-Fi drops
    await playerB.setOffline(true);
    await expect(b.getByTestId("status")).toHaveText("Reconnecting...", { timeout: 3000 });
    await expect(b.getByTestId("new-task")).toBeDisabled();

    // A keeps playing while B is away
    await addTask(a, "Added while B was away");
    await expect(column(a, "todo").getByText("Added while B was away")).toBeVisible();

    // B's Wi-Fi comes back
    await playerB.setOffline(false);
    await expect(b.getByTestId("status")).toHaveText("Live", { timeout: 5000 });
    await expect(column(b, "todo").getByText("Added while B was away")).toBeVisible({ timeout: 2000 });
    await expect(b.getByTestId("new-task")).toBeEnabled();

    await playerA.close();
    await playerB.close();
  });
});