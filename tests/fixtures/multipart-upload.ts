import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeUnusedHttpClient } from "./http-client";

export const upload = HttpApiEndpoint.post("upload", "/upload", {
  payload: Schema.Struct({ file: Schema.String }).pipe(
    HttpApiSchema.asMultipart()
  ),
});

const uploads = HttpApi.make("uploads").add(
  HttpApiGroup.make("files").add(upload)
);

export const makeUploadLeaf = Effect.map(
  makeUnusedHttpClient(uploads),
  (client) => createHttpApiQueryUtils(uploads, { client }).files.upload
);
