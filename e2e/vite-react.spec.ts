import { expect } from "@playwright/test";

import {
  everyBrowser,
  exampleTest as test,
  prepareExampleApplication,
  recordsRpc,
} from "./example-application.ts";

test("shows the request errors when the API is unavailable", async ({
  exampleUrl,
  page,
}) => {
  await page.route(/\/(?:api|rpc)(?:\/|$)/u, async (route) => {
    await route.abort();
  });
  await page.goto(exampleUrl);
  await expect(
    page.getByRole("heading", {
      name: "Compare full queries, pages, and streams",
    })
  ).toBeVisible();
  await expect(
    page.getByText(/EffectRpcQueryError from users\.list/u)
  ).toBeVisible();
});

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

  test(
    "reports failed pagehide persistence without an unhandled cleanup rejection",
    { tag: everyBrowser },
    async ({ page }) => {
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
      await expect
        .poll(() => cleanupReports.length + pageErrors.length)
        .toBe(1);
      expect(pageErrors).toStrictEqual([]);
      expect(cleanupReports).toHaveLength(1);
      await expect(page.locator("#root")).toBeEmpty();
    }
  );

  test(
    "keeps the application running when the page enters the back-forward cache",
    { tag: everyBrowser },
    async ({ page }) => {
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
    }
  );

  test("mutates users and explicitly invalidates through generated keys", async ({
    page,
  }) => {
    await page.getByLabel("RPC name", { exact: true }).fill("Grace Hopper");
    await page.getByLabel("RPC locale (optional)", { exact: true }).fill("fr");
    await page
      .getByRole("button", { name: "Add RPC user", exact: true })
      .click();
    await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();
    await expect(page.getByText("User 13, locale fr")).toBeVisible();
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
});
