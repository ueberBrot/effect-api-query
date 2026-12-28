// fallow-ignore-file unused-export
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import { createQueryUtilsContext } from "@ueberbrot/effect-api-query/react";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./docs-readme-http-contract.ts";

export const startUserOwner = (baseUrl: string) =>
  acquireQueryOwner(async (setup) => {
    const http = await setup.acquire(
      () =>
        createHttpApiQueryUtils(AppApi, {
          baseUrl,
          layer: FetchHttpClient.layer,
        }),
      async (acquired) => acquired.dispose()
    );
    return setup.trackUtils(http);
  });

export type UserOwner = Awaited<ReturnType<typeof startUserOwner>>;

export const { Provider: UserOwnerProvider, useQueryUtils: useUserUtils } =
  createQueryUtilsContext<UserOwner["resources"]>();
