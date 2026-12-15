import { MutationObserver, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Multipart from "effect/http/Multipart";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeUnusedHttpClient } from "../fixtures/http-client";

const UploadResult = Schema.Struct({
  url: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  fileName: Schema.String,
  contents: Schema.String,
});

const UploadApi = HttpApi.make("uploads").add(
  HttpApiGroup.make("files").add(
    HttpApiEndpoint.post("upload", "/folders/:id/uploads", {
      params: { id: Schema.FiniteFromString },
      query: { revision: Schema.FiniteFromString },
      headers: { "x-kind": Schema.String },
      payload: Schema.Struct({
        title: Schema.String,
        file: Multipart.SingleFileSchema,
      }).pipe(HttpApiSchema.asMultipart()),
      success: UploadResult,
    })
  )
);

describe("HTTP multipart mutations", () => {
  it("rejects key encoders for retained multipart mutation endpoints", () => {
    const options = {
      client: Effect.runSync(makeUnusedHttpClient(UploadApi)),
      keyPrefix: ["test"],
      keyEncoders: { files: { upload: () => null } },
    };

    // @ts-expect-error Runtime validation rejects key encoders for multipart mutations.
    expect(() => createHttpApiQueryUtils(UploadApi, options)).toThrow(
      expect.objectContaining({
        _tag: "EffectHttpApiQueryConfigError",
        code: "UnknownKeyEncoder",
        apiId: "uploads",
      })
    );
  });

  it("sends a file and text fields with decoded request parts through the ready HTTP client", async () => {
    const client = await Effect.runPromise(
      HttpApiClient.makeWith(UploadApi, {
        baseUrl: "https://example.test",
        httpClient: HttpClient.make((request) =>
          Effect.gen(function* readUploadedFile() {
            const web = yield* HttpClientRequest.toWeb(request).pipe(
              Effect.orDie
            );

            const body = yield* Effect.promise(
              async () => await web.formData()
            );

            const file = body.get("file");

            if (!(file instanceof File)) {
              return yield* Effect.die(new Error("Expected a multipart file"));
            }

            const contents = yield* Effect.promise(
              async () => await file.text()
            );

            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                url: web.url,
                kind: web.headers.get("x-kind"),
                title: body.get("title"),
                fileName: file.name,
                contents,
              })
            );
          })
        ),
      })
    );

    const utils = createHttpApiQueryUtils(UploadApi, {
      client,
      keyPrefix: ["test"],
    });

    const payload = new FormData();
    payload.set("title", "Release notes");
    payload.set(
      "file",
      new File(["first upload"], "notes.txt", { type: "text/plain" })
    );

    const input = {
      params: { id: 7 },
      query: { revision: 3 },
      headers: { "x-kind": "document" },
      payload,
    };

    const result = {
      url: "https://example.test/folders/7/uploads?revision=3",
      kind: "document",
      title: "Release notes",
      fileName: "notes.txt",
      contents: "first upload",
    };

    await expect(utils.files.upload.call({ input })).resolves.toStrictEqual(
      result
    );
    await expect(
      Effect.runPromise(utils.files.upload.effect({ input }))
    ).resolves.toStrictEqual(result);
    const queryClient = new QueryClient();

    try {
      await expect(
        new MutationObserver(
          queryClient,
          utils.files.upload.mutationOptions()
        ).mutate(input)
      ).resolves.toStrictEqual(result);
    } finally {
      queryClient.clear();
    }
  });
});
