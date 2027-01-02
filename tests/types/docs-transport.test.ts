import { getDeclaredError } from "@ueberbrot/effect-api-query";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

import { http } from "./docs-http-token.ts";
import { http as tracedHttp } from "./docs-request-tracing.ts";
import { rpc as quickStartRpc } from "./docs-rpc-quick-start-api.ts";
import { rpc } from "./docs-rpc-token.ts";

const requests: Request[] = [];
let token: string | null = null;

const httpInput = { params: { id: 1 }, query: { locale: "en" } };

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal("sessionStorage", { getItem: () => token });
  vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return request.url.endsWith("/v1/traces")
      ? new Response()
      : new Response("<h1>Bad gateway</h1>", { status: 502 });
  });
});

afterAll(async () => {
  await Promise.all([http.dispose(), rpc.dispose(), quickStartRpc.dispose()]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["HTTP", () => http.users.get.call({ input: httpInput })],
  ["RPC", () => rpc.users.get.call({ input: { id: 1 } })],
])("reads the token before each %s request", async (_name, read) => {
  for (token of [null, "one", "two"]) {
    await read().catch(() => {});
  }

  expect(
    requests.map((request) => request.headers.get("authorization"))
  ).toStrictEqual([null, "Bearer one", "Bearer two"]);
});

it("reports the status of a gateway error over RPC", async () => {
  const error = await quickStartRpc.users.get
    .call({ input: { id: 1 } })
    .catch((cause) => cause);

  expect(getDeclaredError(error)).toMatchObject({
    _tag: "RpcClientError",
    reason: { _tag: "HttpError", kind: "StatusCodeError" },
  });
});

it("exports one span for each request", async () => {
  await tracedHttp.users.get.call({ input: httpInput }).catch(() => {});
  await tracedHttp.dispose();

  const [request, exported] = requests;
  expect(request?.url).toBe("http://localhost:3000/users/1?locale=en");
  expect(exported?.url).toBe("http://localhost:4318/v1/traces");
  await expect(exported?.text()).resolves.toContain("GET /users/:id");
});
