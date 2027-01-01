import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeUnusedHttpClient } from "./http-client";

const upload = HttpApiEndpoint.post("upload", "/upload", {
  payload: Schema.Struct({ file: Schema.String }).pipe(
    HttpApiSchema.asMultipart()
  ),
});

export const uploads = HttpApi.make("uploads").add(
  HttpApiGroup.make("files").add(
    upload,
    HttpApiEndpoint.get("list", "/list", { success: Schema.String })
  )
);

export const makeUploadTree = Effect.map(
  makeUnusedHttpClient(uploads),
  (client) => createHttpApiQueryUtils(uploads, { client })
);

export const makeUploadLeaf = makeUploadTree.pipe(
  Effect.map((tree) => tree.files.upload)
);

export const encoderApi = HttpApi.make("maps")
  .add(
    HttpApiGroup.make("forms.v1", { topLevel: true }).add(
      HttpApiEndpoint.post("save.one", "/save", {
        payload: [Schema.String, Schema.Finite],
      }),
      HttpApiEndpoint.get("ping", "/ping"),
      upload
    )
  )
  .add(HttpApiGroup.make("files").add(upload));
