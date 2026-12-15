import {
  DiagnosticOperationStatus,
  operationSessionPath,
  User,
} from "@effect-api-query/contracts";
import { makeExampleRpcClient } from "@effect-api-query/contracts/client";
import { expect } from "@playwright/test";
import * as Effect from "effect/Effect";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Schema from "effect/Schema";

import { openOperationSession } from "../examples/server/tests/fixtures/operation-session.ts";
import {
  enableDemoWrites,
  isHttpRequest,
  prepareExampleApplication,
  startExampleTest as test,
  recordsRpc,
} from "./example-application.ts";

test("shares the first operation session across tabs and renews it before cancelling", async ({
  page,
  exampleUrl,
}) => {
  const otherTab = await page.context().newPage();

  const issuedSession = async (tab: typeof page) => {
    const response = await tab.waitForResponse(
      (candidate) => new URL(candidate.url()).pathname === operationSessionPath
    );

    expect(response.status()).toBe(HttpStatus.fromLiteral("NoContent"));
    const cookie = await response.headerValue("set-cookie");

    return cookie?.split(".")[0];
  };

  try {
    const initial = Promise.all([issuedSession(page), issuedSession(otherTab)]);
    await Promise.all([
      page.goto(`${exampleUrl}/diagnostics`),
      otherTab.goto(`${exampleUrl}/diagnostics`),
    ]);
    const [primary, secondary] = await initial;
    expect(primary).toBeDefined();
    expect(secondary).toBe(primary);

    await page
      .getByRole("button", { name: "Start slow query", exact: true })
      .click();
    await expect(
      page.getByText("Ready to cancel", { exact: true })
    ).toBeVisible();
    await page.clock.setFixedTime(Date.now() + 31 * 60 * 1000);
    const renewed = issuedSession(page);
    await page
      .getByRole("button", { name: "Cancel query", exact: true })
      .click();
    await expect(renewed).resolves.toBe(primary);
    await expect(
      page.getByText("Server interruptions: 1", { exact: true })
    ).toBeVisible();
  } finally {
    await otherTab.close();
  }
});

test("isolates command cancellation and same-ID reuse on the Start RPC route", async ({
  exampleUrl,
}) => {
  const [first, second] = await Promise.all([
    openOperationSession(exampleUrl),
    openOperationSession(exampleUrl),
  ]);

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* verifyStartRpcOwnership() {
        const rpcUrl = `${exampleUrl}/rpc`;
        const owner = yield* makeExampleRpcClient(rpcUrl, first.fetch);
        const other = yield* makeExampleRpcClient(rpcUrl, second.fetch);
        const input = { operationId: "shared", steps: 1 };
        yield* owner["commands.reserve"](input);
        const foreign = yield* Effect.flip(other["commands.cancel"](input));
        const cancelled = yield* owner["commands.cancel"](input);
        expect({
          foreign,
          owner: yield* owner["commands.start"](input),
          other: yield* other["commands.start"](input),
        }).toMatchObject({
          foreign: "operation-not-found",
          owner: cancelled,
          other: { state: "completed", completedSteps: 1 },
        });
      })
    )
  );
});

test.describe("TanStack Start HTTP API example", () => {
  test.beforeEach(async ({ exampleUrl, page }) => {
    await prepareExampleApplication(page, exampleUrl);
    await page.goto(`${exampleUrl}/http`);
    await expect(
      page.getByRole("heading", { name: "HTTP users", exact: true })
    ).toBeVisible();
  });

  test("server-renders HTTP data and hydrates both query shapes without duplicate requests", async ({
    browser,
    exampleUrl,
    page,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });

    try {
      const serverPage = await context.newPage();
      const response = await serverPage.goto(`${exampleUrl}/http`);
      expect(response?.ok()).toBe(true);
      await expect(
        serverPage.getByText("HTTP: Ada Lovelace", { exact: true })
      ).toBeVisible();
      await expect(serverPage.getByText("HTTP page 1: 4 users")).toBeVisible();
      await expect(serverPage.getByText("HTTP: 4 of 12 loaded")).toBeVisible();
    } finally {
      await context.close();
    }

    const requests: string[] = [];
    page.on("request", (request) => {
      if (
        isHttpRequest(request, "GET", "/users") ||
        isHttpRequest(request, "GET", "/users/page")
      ) {
        requests.push(request.url());
      }
    });
    await page.reload();
    await page
      .getByRole("button", { name: "Read cached HTTP directory" })
      .click();
    await expect(
      page.getByText("HTTP cached directory: 12 users")
    ).toBeVisible();
    await expect(page.getByText("HTTP page 1: 4 users")).toBeVisible();
    expect(requests).toEqual([]);

    await page
      .getByRole("link", { name: "Featured user", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Featured user", exact: true })
    ).toBeVisible();
    await page.getByRole("link", { name: "HTTP users", exact: true }).click();
    await expect(
      page.getByText("HTTP: Ada Lovelace", { exact: true })
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Read cached HTTP directory" })
      .click();
    await expect(
      page.getByText("HTTP cached directory: 12 users")
    ).toBeVisible();
    expect(requests).toEqual([]);
  });

  test("skips empty selections and reuses a selected HTTP user", async ({
    page,
  }) => {
    let lookups = 0;
    page.on("request", (request) => {
      if (
        request.method() === "GET" &&
        /\/api\/users\/\d+$/u.test(new URL(request.url()).pathname)
      ) {
        lookups += 1;
      }
    });
    await page.reload();
    await expect(page.getByText("HTTP user query skipped")).toBeVisible();
    expect(lookups).toBe(0);
    const selection = page.getByLabel("HTTP user details");
    await selection.selectOption("2");
    await expect(
      page.getByText("HTTP selected: Edsger Dijkstra, locale fr")
    ).toBeVisible();
    expect(lookups).toBe(1);
    await selection.selectOption("");
    await expect(page.getByText("HTTP user query skipped")).toBeVisible();
    await expect(
      page.getByText("HTTP selected: Edsger Dijkstra, locale fr")
    ).toHaveCount(0);
    await selection.selectOption("2");
    await expect(
      page.getByText("HTTP selected: Edsger Dijkstra, locale fr")
    ).toBeVisible();
    expect(lookups).toBe(1);
  });

  test("advances the hydrated HTTP page through the same-origin host", async ({
    exampleUrl,
    page,
  }) => {
    const nextPage = page.waitForResponse(
      (response) =>
        response.ok() && isHttpRequest(response.request(), "GET", "/users/page")
    );

    await page.getByRole("button", { name: "Load next HTTP page" }).click();
    const response = await nextPage;
    const url = new URL(response.url());
    expect(url.origin).toBe(exampleUrl);
    expect(url.searchParams.get("cursor")).toBe("4");
    await expect(page.getByText("HTTP page 1: 4 users")).toBeVisible();
    await expect(page.getByText("HTTP page 2: 4 users")).toBeVisible();
    await expect(page.getByText("HTTP: 8 of 12 loaded")).toBeVisible();
  });

  test("mutates and invalidates the hydrated HTTP directory", async ({
    page,
    writeToken,
  }) => {
    const { origin } = new URL(page.url());
    const directoryResponse = await page.request.get(`${origin}/api/users`);

    const [first, second] = Schema.decodeUnknownSync(Schema.Array(User))(
      await directoryResponse.json()
    );

    if (first === undefined || second === undefined) {
      throw new Error("Expected two users in the directory");
    }

    const deleteRpcUser = async () => {
      const response = await page.request.post(`${origin}/rpc`, {
        headers: { origin },
        data: [
          {
            _tag: "Request",
            id: "1",
            tag: "users.delete",
            payload: { id: second.id, revision: second.revision },
            headers: [],
          },
        ],
      });

      expect(response.ok()).toBe(true);
      const result: unknown = await response.json();

      return result;
    };

    const failedSignIn = await page.request.post(`${origin}/api/demo-access`, {
      headers: { origin, authorization: "Bearer invalid-token" },
    });

    expect(failedSignIn.status()).toBe(HttpStatus.fromLiteral("Unauthorized"));
    expect(failedSignIn.headers()["set-cookie"]).toBeUndefined();
    expect(await deleteRpcUser()).toMatchObject([
      { exit: { _tag: "Failure" } },
    ]);

    const unauthorized = await page.request.delete(
      `${origin}/api/users/${String(first.id)}?revision=${first.revision}`
    );

    expect(unauthorized.status()).toBe(HttpStatus.fromLiteral("Unauthorized"));
    await enableDemoWrites(page, writeToken);
    expect(await deleteRpcUser()).toMatchObject([
      { exit: { _tag: "Success" } },
    ]);

    const refreshed = page.waitForResponse(
      (response) =>
        response.ok() && isHttpRequest(response.request(), "GET", "/users")
    );

    await page.getByLabel("HTTP name", { exact: true }).fill("Start pioneer");
    await page
      .getByRole("button", { name: "Add HTTP user", exact: true })
      .click();
    await refreshed;
    await expect(
      page.getByText("HTTP: Start pioneer", { exact: true })
    ).toBeVisible();

    const invalidated = page.waitForResponse(
      (response) =>
        response.ok() && isHttpRequest(response.request(), "GET", "/users")
    );

    await page
      .getByRole("button", { name: "Invalidate HTTP user queries" })
      .click();
    await invalidated;

    const deletion = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        /\/api\/users\/\d+$/u.test(new URL(response.url()).pathname)
    );

    await page
      .getByRole("button", { name: "Delete HTTP Start pioneer", exact: true })
      .click();
    const deletionResponse = await deletion;
    expect(deletionResponse.status()).toBe(HttpStatus.fromLiteral("NoContent"));
    await expect(page.getByText("HTTP delete result: undefined")).toBeVisible();
    await expect(
      page.getByText("HTTP: Start pioneer", { exact: true })
    ).toHaveCount(0);
  });

  test("renders HTTP failure metadata and cancels the server operation", async ({
    page,
  }) => {
    await page
      .getByRole("button", { name: "Trigger HTTP declared failure" })
      .click();
    const failure = page.getByRole("alert");
    await expect(failure).toContainText("EffectHttpApiQueryError");
    await expect(failure).toContainText("diagnostics");
    await expect(failure).toContainText("fail");
    await expect(failure).toContainText("DiagnosticFailure");
    await expect(failure).toContainText("requested-failure");

    const started = page.waitForRequest((request) =>
      isHttpRequest(request, "POST", "/diagnostics/slow")
    );

    await page.getByRole("button", { name: "Start slow HTTP query" }).click();
    const request = await started;
    await expect(page.getByText("HTTP: Ready to cancel")).toBeVisible();

    const aborted = page.waitForEvent(
      "requestfailed",
      (failed) => failed === request
    );

    await page.getByRole("button", { name: "Cancel HTTP query" }).click();
    await aborted;
    expect(request.failure()).not.toBeNull();
    await expect(page.getByText("HTTP: Server interruptions: 1")).toBeVisible();
  });

  for (const transport of ["http", "rpc"] as const) {
    test(`navigation cancels the pending ${transport.toUpperCase()} operation and stops status requests`, async ({
      browser,
      exampleUrl,
      page,
    }) => {
      if (transport === "rpc") {
        await page
          .getByRole("link", { name: "Diagnostics", exact: true })
          .click();
      }

      let statusRequests = 0;
      page.on("request", (request) => {
        if (
          new URL(request.url()).pathname.startsWith(
            "/api/diagnostics/operations/"
          ) ||
          recordsRpc(request.postData(), "diagnostics.operationStatus")
        ) {
          statusRequests += 1;
        }
      });

      const started = page.waitForRequest((request) =>
        transport === "http"
          ? isHttpRequest(request, "POST", "/diagnostics/slow")
          : recordsRpc(request.postData(), "diagnostics.slow")
      );

      await page
        .getByRole("button", {
          name:
            transport === "http" ? "Start slow HTTP query" : "Start slow query",
          exact: true,
        })
        .click();
      const request = await started;

      const operationId =
        transport === "http"
          ? new URL(request.url()).searchParams.get("operationId")
          : /"operationId"\s*:\s*"(?<operationId>[^"]+)"/u.exec(
              request.postData() ?? ""
            )?.groups?.["operationId"];

      expect(operationId).toBeTruthy();

      if (operationId === null || operationId === undefined) {
        throw new Error("The started query must include its operation ID");
      }

      await expect(
        page.getByText(
          transport === "http" ? "HTTP: Ready to cancel" : "Ready to cancel",
          {
            exact: true,
          }
        )
      ).toBeVisible();
      expect(statusRequests).toBeGreaterThan(0);
      const statusUrl = `${exampleUrl}/api/diagnostics/operations/${encodeURIComponent(operationId)}`;
      const otherCaller = await browser.newContext();

      try {
        const session = await otherCaller.request.post(
          `${exampleUrl}${operationSessionPath}`,
          {
            headers: { origin: exampleUrl },
          }
        );

        expect(session.status()).toBe(HttpStatus.fromLiteral("NoContent"));

        const [foreign, unknown] = await Promise.all([
          otherCaller.request.get(statusUrl),
          otherCaller.request.get(
            `${exampleUrl}/api/diagnostics/operations/unknown`
          ),
        ]);

        expect(foreign.status()).toBe(HttpStatus.fromLiteral("NotFound"));
        expect(await foreign.text()).toBe(await unknown.text());
      } finally {
        await otherCaller.close();
      }

      const aborted = page.waitForEvent(
        "requestfailed",
        (failed) => failed === request
      );

      await page
        .getByRole("link", { name: "Featured user", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "Featured user", exact: true })
      ).toBeVisible();
      await aborted;
      const requestsAfterNavigation = statusRequests;
      await expect
        .poll(async () => {
          const response = await page.request.get(statusUrl);
          expect(response.ok()).toBe(true);

          return Schema.decodeUnknownSync(DiagnosticOperationStatus)(
            await response.json()
          );
        })
        .toEqual({ started: 1, interrupted: 1, completed: 0 });
      expect(statusRequests).toBe(requestsAfterNavigation);
    });
  }

  test("omits a failed server query and refetches it in the browser", async ({
    browser,
    exampleUrl,
    page,
  }) => {
    const url = `${exampleUrl}/http-failure`;
    const context = await browser.newContext({ javaScriptEnabled: false });

    try {
      const serverPage = await context.newPage();
      const response = await serverPage.goto(url);
      expect(response?.ok()).toBe(true);
      await expect(
        serverPage.getByRole("heading", { name: "Refetch failed HTTP queries" })
      ).toBeVisible();
      await expect(
        serverPage.getByText("Refetching in the browser…")
      ).toBeVisible();
      await expect(serverPage.getByRole("alert")).toHaveCount(0);
      expect(await serverPage.content()).not.toContain("requested-failure");
    } finally {
      await context.close();
    }

    let failures = 0;
    page.on("request", (request) => {
      if (isHttpRequest(request, "GET", "/diagnostics/fail")) {
        failures += 1;
      }
    });
    await page.goto(url);
    const failure = page.getByRole("alert");
    await expect(failure).toContainText(
      "EffectHttpApiQueryError from diagnostics.fail (query)"
    );
    await expect(failure).toContainText("DiagnosticFailure");
    expect(failures).toBe(1);
  });
});
