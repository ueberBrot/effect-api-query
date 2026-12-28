import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Schema from "effect/Schema";

import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "#effect-api-query";
import type { UtilsConfiguration } from "#effect-api-query";
import { acquireQueryOwner, prepareInput } from "#effect-api-query/advanced";

import { captureFailure } from "../fixtures/async";
import { group, makeClient } from "../fixtures/effect-rpc";
import {
  makeStubHttpClient,
  makeUnusedHttpClient,
} from "../fixtures/http-client";
import { makeQueryClient } from "../fixtures/query-cache";

it.effect("reuses unaffected configured branches in a sparse snapshot", () =>
  Effect.gen(function* reusesBranches() {
    const client = yield* makeClient();

    const base = configureUtils(
      createRpcQueryUtils(group, { client, keyPrefix: ["sparse-snapshot"] }),
      { query: { staleTime: 100 } }
    );

    const input = prepareInput(base.users.get, { id: 9 });
    const settings = { query: { staleTime: 200 } };

    const configured = configureUtils(base, {
      paths: {
        "users.get": settings,
      },
    });

    settings.query.staleTime = 999;

    const later = configureUtils(configured, {
      query: { gcTime: 500 },
    });

    const queryClient = yield* makeQueryClient();
    expect({
      sameHealth: configured.health === base.health,
      sameEvents: configured.events === base.events,
      sameUsers: configured.users === base.users,
      laterSameHealth: later.health === configured.health,
      frozen: [configured, configured.users, configured.users.get].every(
        Object.isFrozen
      ),
    }).toStrictEqual({
      sameHealth: true,
      sameEvents: true,
      sameUsers: false,
      laterSameHealth: false,
      frozen: true,
    });
    expect(later.users.get.queryOptions({ input })).toMatchObject({
      staleTime: 200,
      gcTime: 500,
    });
    expect(
      queryClient.defaultQueryOptions(base.users.get.queryOptions({ input }))
        .staleTime
    ).toBe(100);
    expect(
      yield* Effect.promise(
        async () =>
          await queryClient.query(later.users.get.queryOptions({ input }))
      )
    ).toStrictEqual({ id: 9, locale: "en", name: "Ada" });
    expect(
      yield* Effect.promise(
        async () => await queryClient.query(later.health.ping.queryOptions())
      )
    ).toBeNull();
  })
);

it.effect("keeps the frozen tree for empty configuration scopes", () =>
  Effect.gen(function* keepsEmptyConfiguration() {
    const client = yield* makeClient();

    const base = createRpcQueryUtils(group, {
      client,
      keyPrefix: ["empty-configuration"],
    });

    const configured = configureUtils(base, {
      query: { interceptors: [] },
      paths: {
        "users.get": {},
      },
    });

    expect(configured).toBe(base);
  })
);

it.effect(
  "inherits sseOptions on HTTP SSE keys and options with local override precedence",
  () =>
    Effect.gen(function* inheritsSseOptions() {
      const eventSchema = Schema.Struct({
        event: Schema.String,
        data: Schema.String,
      });

      const api = HttpApi.make("configured-sse").add(
        HttpApiGroup.make("events").add(
          HttpApiEndpoint.get("watch", "/watch", {
            success: HttpApiSchema.StreamSse({
              events: eventSchema,
            }),
          }),
          HttpApiEndpoint.get("channel", "/channels/:id", {
            params: { id: Schema.String },
            success: HttpApiSchema.StreamSse({
              events: eventSchema,
            }),
          })
        )
      );

      const sseBody =
        "event: state\n\nevent: state\ndata: one\n\nevent: state\ndata: two\n\n";

      const client = yield* makeStubHttpClient(
        api,
        () =>
          new Response(sseBody, {
            headers: { "content-type": "text/event-stream" },
            status: HttpStatus.fromLiteral("OK"),
          })
      );

      const base = createHttpApiQueryUtils(api, {
        client,
        keyPrefix: ["configured-sse"],
      });

      const inheritedSse = {
        maxEventSize: 128,
        dispatchEmptyNamedEvents: true,
      };

      const callerSse = { ...inheritedSse };

      const overrideSse = {
        maxEventSize: 64,
        dispatchEmptyNamedEvents: false,
      };

      const policy = {
        paths: {
          "events.watch": {
            streamed: { maxChunks: 3, sseOptions: callerSse },
            live: { sseOptions: callerSse },
          },
          "events.channel": {
            streamed: { maxChunks: 3, sseOptions: callerSse },
            live: { sseOptions: callerSse },
          },
        },
      } satisfies UtilsConfiguration<typeof base>;

      const configured = configureUtils(base, policy);
      callerSse.maxEventSize = 256;
      callerSse.dispatchEmptyNamedEvents = false;
      const channelInput = { params: { id: "alpha" } };
      const queryClient = yield* makeQueryClient();

      const inheritedStreamedOptions =
        configured.events.watch.streamedOptions();

      const inheritedStreamedResult = yield* Effect.promise(
        async () => await queryClient.query(inheritedStreamedOptions)
      );

      expect({
        key: inheritedStreamedOptions.queryKey,
        configuredKey: configured.events.watch.streamedKey(),
        result: inheritedStreamedResult,
        cached: queryClient.getQueryData(configured.events.watch.streamedKey()),
      }).toStrictEqual({
        key: base.events.watch.streamedKey({
          maxChunks: 3,
          sseOptions: inheritedSse,
        }),
        configuredKey: base.events.watch.streamedKey({
          maxChunks: 3,
          sseOptions: inheritedSse,
        }),
        result: [
          { event: "state", data: "" },
          { event: "state", data: "one" },
          { event: "state", data: "two" },
        ],
        cached: [
          { event: "state", data: "" },
          { event: "state", data: "one" },
          { event: "state", data: "two" },
        ],
      });

      const overrideStreamedOptions = configured.events.watch.streamedOptions({
        sseOptions: overrideSse,
      });

      const overrideStreamedResult = yield* Effect.promise(
        async () => await queryClient.query(overrideStreamedOptions)
      );

      expect({
        key: overrideStreamedOptions.queryKey,
        configuredKey: configured.events.watch.streamedKey({
          sseOptions: overrideSse,
        }),
        result: overrideStreamedResult,
        cached: queryClient.getQueryData(
          configured.events.watch.streamedKey({ sseOptions: overrideSse })
        ),
      }).toStrictEqual({
        key: base.events.watch.streamedKey({
          maxChunks: 3,
          sseOptions: overrideSse,
        }),
        configuredKey: base.events.watch.streamedKey({
          maxChunks: 3,
          sseOptions: overrideSse,
        }),
        result: [
          { event: "state", data: "one" },
          { event: "state", data: "two" },
        ],
        cached: [
          { event: "state", data: "one" },
          { event: "state", data: "two" },
        ],
      });

      const inheritedLiveOptions = configured.events.watch.liveOptions();

      const inheritedLiveResult = yield* Effect.promise(
        async () => await queryClient.query(inheritedLiveOptions)
      );

      expect({
        key: inheritedLiveOptions.queryKey,
        configuredKey: configured.events.watch.liveKey(),
        result: inheritedLiveResult,
        overrideKey: configured.events.watch.liveKey({
          sseOptions: overrideSse,
        }),
        resetKey: configured.events.watch.liveKey({ sseOptions: undefined }),
      }).toStrictEqual({
        key: base.events.watch.liveKey({ sseOptions: inheritedSse }),
        configuredKey: base.events.watch.liveKey({
          sseOptions: inheritedSse,
        }),
        result: { event: "state", data: "two" },
        overrideKey: base.events.watch.liveKey({ sseOptions: overrideSse }),
        resetKey: base.events.watch.liveKey(),
      });

      const channelStreamedOptions = configured.events.channel.streamedOptions({
        input: channelInput,
      });

      const channelOverrideLiveOptions = configured.events.channel.liveOptions({
        input: channelInput,
        sseOptions: overrideSse,
      });

      expect({
        streamedKey: configured.events.channel.streamedKey({
          input: channelInput,
        }),
        streamedOptionsKey: channelStreamedOptions.queryKey,
        streamedOverrideKey: configured.events.channel.streamedKey({
          input: channelInput,
          sseOptions: overrideSse,
        }),
        liveKey: configured.events.channel.liveKey({ input: channelInput }),
        liveOverrideKey: configured.events.channel.liveKey({
          input: channelInput,
          sseOptions: overrideSse,
        }),
        liveOverrideOptionsKey: channelOverrideLiveOptions.queryKey,
      }).toStrictEqual({
        streamedKey: base.events.channel.streamedKey({
          input: channelInput,
          maxChunks: 3,
          sseOptions: inheritedSse,
        }),
        streamedOptionsKey: base.events.channel.streamedKey({
          input: channelInput,
          maxChunks: 3,
          sseOptions: inheritedSse,
        }),
        streamedOverrideKey: base.events.channel.streamedKey({
          input: channelInput,
          maxChunks: 3,
          sseOptions: overrideSse,
        }),
        liveKey: base.events.channel.liveKey({
          input: channelInput,
          sseOptions: inheritedSse,
        }),
        liveOverrideKey: base.events.channel.liveKey({
          input: channelInput,
          sseOptions: overrideSse,
        }),
        liveOverrideOptionsKey: base.events.channel.liveKey({
          input: channelInput,
          sseOptions: overrideSse,
        }),
      });
    })
);

it.effect(
  "resolves literal HTTP identifiers and rejects only ambiguous selected paths",
  () =>
    Effect.gen(function* resolvesDottedPaths() {
      const api = HttpApi.make("dotted-policies").add(
        HttpApiGroup.make("user.accounts").add(
          HttpApiEndpoint.get("get.user", "/accounts/user", {
            success: Schema.Int,
          }),
          HttpApiEndpoint.get("get.team", "/accounts/team", {
            success: Schema.Int,
          })
        ),
        HttpApiGroup.make("user").add(
          HttpApiEndpoint.get("accounts.get.user", "/user", {
            success: Schema.Int,
          })
        ),
        HttpApiGroup.make("root", { topLevel: true }).add(
          HttpApiEndpoint.get("admin.toString", "/admin", {
            success: Schema.Int,
          }),
          HttpApiEndpoint.get("toString", "/name", { success: Schema.Int })
        )
      );

      const client = yield* makeUnusedHttpClient(api);
      const base = createHttpApiQueryUtils(api, { client });

      const policy = {
        paths: {
          "user.accounts.get.team": { query: { staleTime: 200 } },
          "user.accounts": { query: { staleTime: 100 } },
          "admin.toString": { query: { staleTime: 300 } },
          toString: { query: { staleTime: 400 } },
        },
      } satisfies UtilsConfiguration<typeof base>;

      const configured = configureUtils(base, policy);
      expect(configured.user).toBe(base.user);
      expect({
        team: configured["user.accounts"]["get.team"].queryOptions(),
        user: configured["user.accounts"]["get.user"].queryOptions(),
        admin: configured["admin.toString"].queryOptions(),
        name: configured.toString.queryOptions(),
      }).toMatchObject({
        team: { staleTime: 200 },
        user: { staleTime: 100 },
        admin: { staleTime: 300 },
        name: { staleTime: 400 },
      });
      expect(() =>
        configureUtils(base, {
          paths: { "user.accounts.get.user": { query: { staleTime: 500 } } },
        })
      ).toThrow("Ambiguous utility path: user.accounts.get.user");

      const branch = configureUtils(configured["user.accounts"], {
        paths: { "get.user": { query: { staleTime: 600 } } },
      });

      expect(branch["get.user"].queryOptions()).toMatchObject({
        staleTime: 600,
      });
    })
);

it.effect(
  "validates JavaScript policy maps before returning configured utilities",
  () =>
    Effect.gen(function* rejectsInvalidSettings() {
      const client = yield* makeClient();
      const base = createRpcQueryUtils(group, { client });

      const unknownPath = Object.fromEntries([
        ["paths", { "users.missing": {} }],
      ]);

      const unknownEmptyPath = Object.fromEntries([
        ["paths", { "users.missing": undefined }],
      ]);

      const unknownOption = Object.fromEntries([
        ["paths", { "users.get": { query: { retrry: false } } }],
      ]);

      const leafPaths = Object.fromEntries([["paths", {}]]);
      expect(() =>
        configureUtils<typeof base, object>(base, unknownPath)
      ).toThrow("Unknown utility path: users.missing");
      expect(() =>
        configureUtils<typeof base, object>(base, unknownEmptyPath)
      ).toThrow("Unknown utility path: users.missing");
      expect(() =>
        configureUtils<typeof base, object>(base, unknownOption)
      ).toThrow("Unknown query configuration option: retrry");
      expect(() =>
        configureUtils<typeof base.users.get, object>(base.users.get, leafPaths)
      ).toThrow("Unknown utility configuration option: paths");

      const undefinedPath = Object.fromEntries([
        ["paths", { "users.get": undefined }],
      ]);

      expect(configureUtils<typeof base, object>(base, undefinedPath)).toBe(
        base
      );
    })
);

it.effect("rejects copied leaves that were not generated", () =>
  Effect.gen(function* rejectsCopies() {
    const client = yield* makeClient();
    const rpc = createRpcQueryUtils(group, { client });
    const copy = { ...rpc.users.get };
    expect(() => configureUtils(copy, { query: { staleTime: 1 } })).toThrow(
      new TypeError("Expected a generated utility leaf")
    );

    const failure = yield* Effect.promise(async () => {
      const outcome = await captureFailure(
        acquireQueryOwner(
          async (setup) => await Promise.resolve(setup.trackUtils(copy))
        )
      );

      return outcome;
    });

    expect(failure).toStrictEqual(
      new TypeError("Expected a generated utility leaf")
    );
  }).pipe(Effect.scoped)
);
