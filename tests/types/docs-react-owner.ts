// fallow-ignore-file unused-export
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import { createQueryUtilsContext } from "@ueberbrot/effect-api-query/react";
import { ManagedRuntime } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { AppApi } from "./docs-readme-http-contract.ts";

export const startUserOwner = (baseUrl: string) =>
  acquireQueryOwner(async (setup) => {
    const runtime = await setup.acquire(
      () => ManagedRuntime.make(FetchHttpClient.layer),
      async (acquired) => acquired.dispose()
    );
    const client = await runtime.runPromise(
      HttpApiClient.make(AppApi, { baseUrl })
    );
    return setup.trackUtils(
      createHttpApiQueryUtils(AppApi, { client, runtime })
    );
  });

export type UserOwner = Awaited<ReturnType<typeof startUserOwner>>;

export const { Provider: UserOwnerProvider, useQueryUtils: useUserUtils } =
  createQueryUtilsContext<UserOwner["resources"]>();
