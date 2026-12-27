import { getEventListeners } from "node:events";

import {
  DiagnosticOperationStatus,
  operationSessionPath,
  User,
} from "@effect-api-query/contracts";
import { expect } from "@playwright/test";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Schema from "effect/Schema";

import {
  enableDemoWrites,
  everyBrowser,
  isHttpRequest,
  startExampleTest as test,
  recordsRpc,
} from "./example-application.ts";

const decodeStartServer = Schema.decodeUnknownSync(
  Schema.Struct({
    default: Schema.Struct({
      fetch: Schema.declare(
        (value): value is (request: Request) => Promise<Response> =>
          typeof value === "function"
      ),
    }),
  })
);

test(
  "shares the first operation session across tabs and renews it before cancelling",
  { tag: everyBrowser },
  async ({ page, exampleUrl }) => {
    const otherTab = await page.context().newPage();

    const issuedSession = async (tab: typeof page) => {
      const response = await tab.waitForResponse(
        (candidate) =>
          new URL(candidate.url()).pathname === operationSessionPath
      );

      expect(response.status()).toBe(HttpStatus.fromLiteral("NoContent"));
      const cookie = await response.headerValue("set-cookie");

      return cookie?.split(".")[0];
    };

    try {
      const initial = Promise.all([
        issuedSession(page),
        issuedSession(otherTab),
      ]);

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
  }
);

test.describe("TanStack Start HTTP API example", () => {
  test.beforeEach(async ({ exampleUrl, page }) => {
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
        headers: { origin, "content-type": "application/x-ndjson" },
        data: `${JSON.stringify({
          _tag: "Request",
          id: "1",
          tag: "users.delete",
          payload: { id: second.id, revision: second.revision },
          headers: [],
        })}\n`,
      });

      expect(response.ok()).toBe(true);
      const result: unknown = JSON.parse(await response.text());

      return result;
    };

    const failedSignIn = await page.request.post(`${origin}/api/demo-access`, {
      headers: { origin, authorization: "Bearer invalid-token" },
    });

    expect(failedSignIn.status()).toBe(HttpStatus.fromLiteral("Unauthorized"));
    expect(failedSignIn.headers()["set-cookie"]).toBeUndefined();
    expect(await deleteRpcUser()).toMatchObject({ exit: { _tag: "Failure" } });

    const unauthorized = await page.request.delete(
      `${origin}/api/users/${String(first.id)}?revision=${first.revision}`
    );

    expect(unauthorized.status()).toBe(HttpStatus.fromLiteral("Unauthorized"));
    await enableDemoWrites(page, writeToken);
    expect(await deleteRpcUser()).toMatchObject({ exit: { _tag: "Success" } });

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

  for (const transport of ["http", "rpc"] as const) {
    test(
      `navigation cancels the pending ${transport.toUpperCase()} operation and stops status requests`,
      { tag: everyBrowser },
      async ({ browser, exampleUrl, page }) => {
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
              transport === "http"
                ? "Start slow HTTP query"
                : "Start slow query",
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
      }
    );
  }

  test("omits failed server queries and refetches them in the browser", async ({
    browser,
    exampleUrl,
    page,
  }) => {
    const url = `${exampleUrl}/failure`;
    const context = await browser.newContext({ javaScriptEnabled: false });

    try {
      const serverPage = await context.newPage();
      const response = await serverPage.goto(url);
      expect(response?.ok()).toBe(true);
      await expect(
        serverPage.getByRole("heading", { name: "Refetch failed queries" })
      ).toBeVisible();
      await expect(
        serverPage.getByText("Refetching in the browser…")
      ).toHaveCount(2);
      await expect(serverPage.getByRole("alert")).toHaveCount(0);
      expect(await serverPage.content()).not.toContain("requested-failure");
    } finally {
      await context.close();
    }

    const failures = { http: 0, rpc: 0 };
    page.on("request", (request) => {
      if (isHttpRequest(request, "GET", "/diagnostics/fail")) {
        failures.http += 1;
      }

      if (recordsRpc(request.postData(), "diagnostics.fail")) {
        failures.rpc += 1;
      }
    });
    await page.goto(url);

    await expect(page.getByRole("alert")).toContainText([
      /EffectHttpApiQueryError from diagnostics\.fail \(query\).*DiagnosticFailure/su,
      /EffectRpcQueryError from diagnostics\.fail \(query\).*DiagnosticFailure/su,
    ]);
    expect(failures).toStrictEqual({ http: 1, rpc: 1 });
  });
});

for (const [accept, status] of [
  ["text/html", HttpStatus.fromLiteral("OK")],
  ["application/json", HttpStatus.fromLiteral("NotAcceptable")],
] as const) {
  test(`Start releases the request application after ${String(status)}`, async () => {
    const entry = new URL(
      "../examples/tanstack-start/dist/server/server.js",
      import.meta.url
    );

    const { default: server } = decodeStartServer(await import(entry.href));

    const request = new Request("http://127.0.0.1:3000/details", {
      headers: { accept },
    });

    const response = await server.fetch(request);
    await response.text();
    expect(response.status).toBe(status);
    await expect
      .poll(() => getEventListeners(request.signal, "abort"))
      .toHaveLength(0);
  });
}
