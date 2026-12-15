import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Multipart from "effect/http/Multipart";
import * as Schema from "effect/Schema";

import { Document } from "./document.ts";
import { FeedDisconnected } from "./feed-disconnected.ts";
import { ExampleHttpAuthorization } from "./http-api.ts";
import { ReplayExpired } from "./replay-expired.ts";
import { RevisionConflict } from "./revision-conflict.ts";
import { TitleRejected } from "./title-rejected.ts";

export const FeedEvent = Schema.Struct({
  sequence: Schema.Int,
  message: Schema.String,
});

export const FeedScenario = Schema.Literals([
  "normal",
  "disconnect",
  "gap",
  "expired",
]);

export class Reading extends Schema.Class<
  Reading,
  { readonly brand: unique symbol }
>("Reading")({
  id: Schema.Int,
  observedAt: Schema.DateFromString,
  value: Schema.Int,
}) {}

export const Room = Schema.Literals(["lab", "office"]);
const Readings = Schema.Struct({ readings: Schema.Array(Reading) });

export const uploadLimits = {
  maxFileSize: "64 KiB",
  maxFieldSize: "4 KiB",
  maxParts: 2,
} as const;

export const UploadPayload = Schema.Struct({
  title: Schema.String,
  file: Multipart.SingleFileSchema,
}).pipe(HttpApiSchema.asMultipart(uploadLimits));

export const workflowsApi = HttpApi.make("WorkflowsApi")
  .add(
    HttpApiGroup.make("documents").add(
      HttpApiEndpoint.get("read", "/workflows/document", { success: Document }),
      HttpApiEndpoint.post("write", "/workflows/document", {
        headers: { "if-match": Schema.String },
        payload: Schema.Struct({ title: Schema.String }),
        success: Document,
        error: [
          RevisionConflict.pipe(HttpApiSchema.status("PreconditionFailed")),
          TitleRejected.pipe(HttpApiSchema.status("UnprocessableEntity")),
        ],
      }).middleware(ExampleHttpAuthorization)
    ),
    HttpApiGroup.make("feeds").add(
      HttpApiEndpoint.get("sse", "/workflows/sse", {
        success: HttpApiSchema.StreamSse({ data: FeedEvent }),
      }),
      HttpApiEndpoint.get("ndjson", "/workflows/ndjson", {
        success: HttpApiSchema.StreamNdjson({
          schema: FeedEvent,
          maxElementBytes: "4 KiB",
        }),
      }),
      HttpApiEndpoint.get("events", "/workflows/events", {
        query: { after: Schema.Int, scenario: FeedScenario },
        success: HttpApiSchema.StreamSse({
          data: FeedEvent,
          error: Schema.Union([FeedDisconnected, ReplayExpired]),
        }),
      }),
      HttpApiEndpoint.get("snapshot", "/workflows/snapshot", {
        success: Schema.Struct({ cursor: Schema.Int }),
      })
    ),
    HttpApiGroup.make("uploads").add(
      HttpApiEndpoint.post("upload", "/workflows/upload", {
        payload: UploadPayload,
        success: Schema.Struct({
          title: Schema.String,
          fileName: Schema.String,
          bytes: Schema.Int,
        }),
      })
    ),
    HttpApiGroup.make("readings").add(
      HttpApiEndpoint.get("read", "/workflows/readings", {
        query: { room: Room },
        success: Readings,
      }),
      HttpApiEndpoint.post("change", "/workflows/readings", {
        payload: Schema.Struct({ room: Room }),
        success: HttpApiSchema.NoContent,
      }).middleware(ExampleHttpAuthorization)
    )
  )
  .prefix("/api");
