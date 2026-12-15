import { expect } from "@playwright/test";
import * as HttpStatus from "effect/http/HttpStatus";

import {
  exampleTest as test,
  prepareExampleApplication,
  recordsRpc,
} from "./example-application.ts";

test.describe("plain Vite React application", () => {
  test.beforeEach(async ({ exampleUrl, page }) => {
    await prepareExampleApplication(page, exampleUrl);
  });

  test("loads the initial query, reuses its cache, and survives reload", async ({
    page,
  }) => {
    await expect(
      page.getByText("Edsger Dijkstra", { exact: true })
    ).toBeVisible();
    await expect(page.getByText("Featured: Ada Lovelace")).toBeVisible();

    let listRequests = 0;
    page.on("request", (request) => {
      if (recordsRpc(request.postData(), "users.list")) {
        listRequests += 1;
      }
    });
    await page.getByRole("button", { name: "Read cached directory" }).click();
    await expect(page.getByText("Cached directory: 12 users")).toBeVisible();
    expect(listRequests).toBe(0);

    await page.reload();
    await expect(page.getByText("Ada Lovelace", { exact: true })).toBeVisible();
  });

  test("reports failed pagehide persistence without an unhandled cleanup rejection", async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    const cleanupReports: string[] = [];
    page.on("pageerror", (error) => {
      pageErrors.push(error);
    });
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        message.text().startsWith("Vite resource cleanup failed")
      ) {
        cleanupReports.push(message.text());
      }
    });
    await page.evaluate(() => {
      const setItem = Object.getOwnPropertyDescriptor(
        Storage.prototype,
        "setItem"
      );

      if (setItem === undefined) {
        throw new Error("Storage.setItem is missing");
      }

      try {
        Storage.prototype.setItem = () => {
          throw new Error("Session storage write failed");
        };

        globalThis.dispatchEvent(new Event("pagehide"));
        globalThis.dispatchEvent(new Event("pagehide"));
      } finally {
        Object.defineProperty(Storage.prototype, "setItem", setItem);
      }
    });
    await expect.poll(() => cleanupReports.length + pageErrors.length).toBe(1);
    expect(pageErrors).toStrictEqual([]);
    expect(cleanupReports).toHaveLength(1);
    await expect(page.locator("#root")).toBeEmpty();
  });

  test("keeps the application running when the page enters the back-forward cache", async ({
    page,
  }) => {
    await expect(
      page.getByText("Edsger Dijkstra", { exact: true })
    ).toBeVisible();
    await page.evaluate(() => {
      globalThis.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true })
      );
    });
    await page.getByRole("button", { name: "Read cached directory" }).click();
    await expect(page.getByText("Cached directory: 12 users")).toBeVisible();
  });

  test("loads and accumulates infinite-query pages", async ({ page }) => {
    await expect(
      page.getByText("4 of 12 loaded", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("Page 1: 4 users", { exact: true })
    ).toBeVisible();

    const nextPageResponse = page.waitForResponse(
      (response) =>
        response.ok() && recordsRpc(response.request().postData(), "users.page")
    );

    await page.getByRole("button", { name: "Load next 4 users" }).click();
    await nextPageResponse;

    await expect(
      page.getByText("Page 2: 4 users", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("8 of 12 loaded", { exact: true })
    ).toBeVisible();
  });

  test("renders accumulated and live stream values", async ({ page }) => {
    await expect(page.getByText("4 updates retained")).toBeVisible();
    await expect(page.getByText("Current state: Ready")).toBeVisible();

    const history = page.getByRole("region", {
      name: "Accumulated stream history",
    });

    await page.getByRole("button", { name: "Replay newest 2" }).click();
    await expect(history.getByRole("listitem")).toHaveText([
      /Workspace synchronized$/u,
      /Ready$/u,
    ]);
    await expect(page.getByText("2 updates retained")).toBeVisible();
    await expect(page.getByText("Current state: Ready")).toBeVisible();

    await page.getByRole("button", { name: "Replay full history" }).click();
    await expect(page.getByText("4 updates retained")).toBeVisible();
    await expect(history.getByRole("listitem")).toHaveCount(4);
  });

  test("mutates users and explicitly invalidates through generated keys", async ({
    page,
  }) => {
    await page.getByLabel("Name", { exact: true }).fill("Grace Hopper");
    await page.getByRole("button", { name: "Add user", exact: true }).click();
    await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();
    await expect(page.getByText("13 users in one response")).toBeVisible();

    const listResponse = page.waitForResponse(
      (response) =>
        response.ok() && recordsRpc(response.request().postData(), "users.list")
    );

    await page.getByRole("button", { name: "Invalidate user queries" }).click();
    await listResponse;
    await expect(
      page.getByText("Directory queries invalidated and refetched")
    ).toBeVisible();
  });

  test("renders the complete declared failure", async ({ page }) => {
    await page
      .getByRole("button", { name: "Trigger declared failure" })
      .click();

    const failure = page.getByRole("alert");
    await expect(failure).toContainText("EffectRpcQueryError");
    await expect(failure).toContainText("diagnostics.fail");
    await expect(failure).toContainText("DiagnosticFailure");
  });

  test("cancels a pending command and reconciles progress without stopping another command", async ({
    page,
  }) => {
    const first = page.getByRole("region", { name: "Command 1", exact: true });
    const second = page.getByRole("region", { name: "Command 2", exact: true });
    await first.getByRole("button", { name: "Start command" }).click();
    await second.getByRole("button", { name: "Start command" }).click();
    await expect(first.getByText("Server state: running")).toBeVisible();
    await expect(first.getByText(/^Progress: [1-9]\d* \/ 40$/u)).toBeVisible();
    await expect(first.getByText("Start mutation: pending")).toBeVisible();
    await first.getByRole("button", { name: "Cancel command" }).click();
    await expect(first.getByText("Cancel mutation: success")).toBeVisible();
    await expect(first.getByText("Start mutation: success")).toBeVisible();
    await expect(first.getByText("Server state: cancelled")).toBeVisible();
    const stoppedProgress = await first.getByText(/^Progress:/u).textContent();

    if (stoppedProgress === null) {
      throw new Error("The cancelled command must display its progress");
    }

    await expect(second.getByText("Server state: completed")).toBeVisible();
    await expect(second.getByText("Progress: 40 / 40")).toBeVisible();
    await expect(first.getByText(/^Progress:/u)).toHaveText(stoppedProgress);
  });

  test("backs off command status requests and recovers on manual refresh", async ({
    page,
  }) => {
    const attempts: number[] = [];
    let statusAvailable = false;
    await page.route("**/rpc/", async (route) => {
      if (!recordsRpc(route.request().postData(), "commands.status")) {
        await route.continue();

        return;
      }

      attempts.push(performance.now());
      await (statusAvailable
        ? route.continue()
        : route.fulfill({
            status: HttpStatus.fromLiteral("ServiceUnavailable"),
          }));
    });

    const command = page.getByRole("region", {
      name: "Command 1",
      exact: true,
    });

    await command.getByRole("button", { name: "Start command" }).click();
    const refresh = command.getByRole("button", { name: "Refresh status" });
    await expect(refresh).toBeEnabled();
    expect(attempts).toHaveLength(4);

    const intervals = attempts
      .slice(1)
      .map((time, index) => time - (attempts[index] ?? time));

    expect(intervals[0]).toBeGreaterThanOrEqual(200);
    expect(intervals[1]).toBeGreaterThanOrEqual(450);
    expect(intervals[2]).toBeGreaterThanOrEqual(900);

    await expect(command.getByText("Start mutation: success")).toBeVisible();
    expect(attempts).toHaveLength(4);

    statusAvailable = true;
    await refresh.click();
    await expect(command.getByText("Server state: completed")).toBeVisible();
    await expect(refresh).toHaveCount(0);
    expect(attempts).toHaveLength(5);
  });
});
