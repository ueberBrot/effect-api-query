import { createServer, request as nodeRequest } from "node:http";

import { expect } from "@playwright/test";
import type { Page, Request } from "@playwright/test";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Schema from "effect/Schema";

import {
  enableDemoWrites,
  isHttpRequest,
  prepareExampleApplication,
  startExampleTest as test,
  recordsRpc,
} from "./example-application.ts";

const simulateBackForwardCacheRestore = async (page: Page) => {
  await page.evaluate(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true })
    );
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true })
    );
  });
};

const expectRequestAbortedOnDeparture = async (
  page: Page,
  request: Request
) => {
  const aborted = page.waitForEvent(
    "requestfailed",
    (failed) => failed === request
  );

  await page.evaluate(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: false })
    );
  });
  const failed = await aborted;
  expect(failed.failure()?.errorText).toMatch(/abort|cancel/iu);
};

test("restored Start app can fetch and still disposes on permanent departure", async ({
  exampleUrl,
  page,
}) => {
  await prepareExampleApplication(page, exampleUrl);
  await page.getByRole("button", { name: "Read cached directory" }).click();
  await expect(page.getByText("Cached directory: 12 users")).toBeVisible();
  await simulateBackForwardCacheRestore(page);
  await page.getByRole("button", { name: "Load next 4 users" }).click();
  await expect(page.getByText("8 of 12 loaded")).toBeVisible();

  await page.getByRole("link", { name: "Diagnostics", exact: true }).click();

  const started = page.waitForRequest((request) =>
    recordsRpc(request.postData(), "diagnostics.slow")
  );

  await page.getByRole("button", { name: "Start slow query" }).click();
  const request = await started;
  await expect(page.getByText("Ready to cancel")).toBeVisible();
  await expectRequestAbortedOnDeparture(page, request);
});

test("restored workflows can stream and still dispose on permanent departure", async ({
  exampleUrl,
  page,
}) => {
  await page.goto(`${exampleUrl}/workflows?example=streams`);
  const start = page.getByRole("button", { name: "Start streams" });
  await start.click();
  await expect(
    page.getByText("Latest update: 8", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("Streams idle", { exact: true })).toBeVisible();
  await simulateBackForwardCacheRestore(page);

  await page.getByLabel("HTTP stream format").selectOption("ndjson");
  await start.click();
  await expect(
    page.getByText("Latest update: 8", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("Streams idle", { exact: true })).toBeVisible();

  const started = page.waitForRequest((request) =>
    isHttpRequest(request, "GET", "/workflows/ndjson")
  );

  await start.click();
  const request = await started;
  await expectRequestAbortedOnDeparture(page, request);
});

test("deleting the featured user updates cached navigation and a document reload", async ({
  exampleUrl,
  page,
  writeToken,
}) => {
  await page.goto(`${exampleUrl}/details`);
  await expect(
    page.getByRole("heading", { name: "Ada Lovelace" })
  ).toBeVisible();
  await page.getByRole("link", { name: "HTTP users", exact: true }).click();
  await enableDemoWrites(page, writeToken);
  await page
    .getByRole("button", { name: "Delete HTTP Ada Lovelace", exact: true })
    .click();
  await expect(
    page.getByText("HTTP: Ada Lovelace", { exact: true })
  ).toHaveCount(0);

  await page.getByRole("link", { name: "Featured user", exact: true }).click();
  const missing = page.getByText("The featured user is no longer available.");
  await expect(missing).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ada Lovelace" })).toHaveCount(
    0
  );
  const response = await page.reload();
  expect(response?.status()).toBe(HttpStatus.fromLiteral("NotFound"));
  await expect(missing).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ada Lovelace" })).toHaveCount(
    0
  );
});

test("the featured loader descriptor hydrates without a browser RPC", async ({
  exampleUrl,
  page,
}) => {
  const browserReads: string[] = [];
  page.on("request", (request) => {
    if (recordsRpc(request.postData(), "users.get")) {
      browserReads.push(request.url());
    }
  });
  await page.goto(`${exampleUrl}/details`);
  await expect(
    page.getByRole("heading", { name: "Featured user" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Ada Lovelace" })
  ).toBeVisible();
  expect(browserReads).toStrictEqual([]);
});

test("Start rejects an oversized upload before the sender ends the request", async ({
  exampleUrl,
}) => {
  // oxlint-disable-next-line promise/avoid-new
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const request = nodeRequest(
      `${exampleUrl}/rpc`,
      { method: "POST" },
      (response) => {
        resolve(response.statusCode);
        response.resume();
        request.destroy();
      }
    );

    request.once("error", reject);
    request.write(" ".repeat(1024 * 1024 + 1));
  });

  expect(status).toBe(HttpStatus.fromLiteral("PayloadTooLarge"));
});

test("SSR keeps its RPC destination independent of incoming host headers", async ({
  exampleUrl,
  request,
}) => {
  let redirectedRequests = 0;

  const destination = createServer((_request, response) => {
    redirectedRequests += 1;
    response.writeHead(HttpStatus.fromLiteral("InternalServerError")).end();
  });

  // oxlint-disable-next-line promise/avoid-new
  await new Promise<void>((resolve) => {
    destination.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = Schema.decodeUnknownSync(
      Schema.Struct({ port: Schema.Int })
    )(destination.address());

    const host = `127.0.0.1:${String(address.port)}`;

    const response = await request.get(`${exampleUrl}/details`, {
      headers: {
        host,
        "x-forwarded-host": host,
        "x-forwarded-proto": "http",
      },
    });

    expect(redirectedRequests).toBe(0);
    expect(response.ok()).toBe(true);
    expect(await response.text()).toContain("Ada Lovelace");
  } finally {
    destination.closeAllConnections();
    // oxlint-disable-next-line promise/avoid-new
    await new Promise<void>((resolve, reject) => {
      destination.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
});

test.describe("TanStack Start application", () => {
  test.beforeEach(async ({ exampleUrl, page }) => {
    await prepareExampleApplication(page, exampleUrl);
  });

  test("server-renders and hydrates without a duplicate successful query", async ({
    browser,
    exampleUrl,
    page,
  }) => {
    const serverRenderedContext = await browser.newContext({
      javaScriptEnabled: false,
    });

    try {
      const serverRenderedPage = await serverRenderedContext.newPage();
      const serverRenderedResponse = await serverRenderedPage.goto(exampleUrl);

      expect(serverRenderedResponse?.ok()).toBe(true);
      await expect(
        serverRenderedPage.getByText("Ada Lovelace", { exact: true })
      ).toBeVisible();
      await expect(
        serverRenderedPage.getByText("Edsger Dijkstra", { exact: true })
      ).toBeVisible();
      await expect(
        serverRenderedPage.getByText("Connection opened", { exact: true })
      ).toBeVisible();
      await expect(
        serverRenderedPage.getByText("Current state: Connection opened")
      ).toBeVisible();
    } finally {
      await serverRenderedContext.close();
    }

    let browserListRequests = 0;
    page.on("request", (request) => {
      if (recordsRpc(request.postData(), "users.list")) {
        browserListRequests += 1;
      }
    });

    const response = await page.reload();

    expect(response?.ok()).toBe(true);
    await expect(page.getByText("Ada Lovelace", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Edsger Dijkstra", { exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Read cached directory" }).click();
    await expect(page.getByText("Cached directory: 12 users")).toBeVisible();
    expect(browserListRequests).toBe(0);
  });

  test("hydrates stream snapshots and refetches their remaining values", async ({
    page,
  }) => {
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

  test("selecting the current Users route keeps both stream views usable", async ({
    page,
  }) => {
    await expect(page.getByText("Current state: Ready")).toBeVisible();
    await page.getByRole("link", { name: "Users", exact: true }).click();
    await page.getByRole("button", { name: "Replay newest 2" }).click();
    await expect(page.getByText("2 updates retained")).toBeVisible();
    await expect(page.getByText("Current state: Ready")).toBeVisible();
  });

  test("navigates on the client and reuses the hydrated cache", async ({
    page,
  }) => {
    await page.getByRole("link", { name: "Featured user" }).click();
    await expect(
      page.getByRole("heading", { name: "Featured user" })
    ).toBeVisible();
    await expect(page.getByText("Ada Lovelace", { exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Users", exact: true }).click();
    await expect(
      page.getByRole("heading", {
        name: "Compare full queries, pages, and streams",
      })
    ).toBeVisible();
    let browserListRequests = 0;
    page.on("request", (request) => {
      if (recordsRpc(request.postData(), "users.list")) {
        browserListRequests += 1;
      }
    });
    await page.getByRole("button", { name: "Read cached directory" }).click();
    await expect(page.getByText("Cached directory: 12 users")).toBeVisible();
    expect(browserListRequests).toBe(0);
  });

  test("hydrates and advances an infinite query", async ({
    exampleUrl,
    page,
  }) => {
    await expect(page.getByText("4 of 12 loaded")).toBeVisible();
    await expect(page.getByText("Page 1: 4 users")).toBeVisible();

    const nextPageResponse = page.waitForResponse(
      (response) =>
        response.ok() && recordsRpc(response.request().postData(), "users.page")
    );

    await page.getByRole("button", { name: "Load next 4 users" }).click();
    const rpcResponse = await nextPageResponse;

    const rpcUrl = new URL(rpcResponse.url());
    expect(rpcResponse.request().method()).toBe("POST");
    expect(rpcUrl.origin).toBe(new URL(exampleUrl).origin);
    expect(rpcUrl.pathname).toBe("/rpc/");

    await expect(page.getByText("Page 2: 4 users")).toBeVisible();
    await expect(page.getByText("8 of 12 loaded")).toBeVisible();
  });

  test("mutates, invalidates and server-renders the shared directory", async ({
    page,
  }) => {
    const listResponse = page.waitForResponse(
      (response) =>
        response.ok() && recordsRpc(response.request().postData(), "users.list")
    );

    await page.getByRole("button", { name: "Add Grace Hopper" }).click();
    await listResponse;

    await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();
    await expect(page.getByText("13 users in one response")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();
    await expect(page.getByText("13 users in one response")).toBeVisible();
  });

  test("shows declared failures and externally visible cancellation", async ({
    page,
  }) => {
    await page.getByRole("link", { name: "Diagnostics" }).click();
    await expect(
      page.getByRole("heading", { name: "Failures and cancellation" })
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Trigger declared failure" })
      .click();
    const failure = page.getByRole("alert");
    await expect(failure).toContainText("EffectRpcQueryError");
    await expect(failure).toContainText("DiagnosticFailure");

    await page.getByRole("button", { name: "Start slow query" }).click();
    await expect(page.getByText("Ready to cancel")).toBeVisible();
    await page.getByRole("button", { name: "Cancel query" }).click();
    await expect(page.getByText("Server interruptions: 1")).toBeVisible();
  });
});
