import { dehydrateQueries } from "@ueberbrot/effect-api-query";

import { notFound } from "../fixtures/next-navigation.ts";
import { http, makeQueryClient, registry } from "./docs-nextjs-api.ts";
import { Hydrate } from "./docs-nextjs-providers.tsx";
import { UserCard } from "./docs-nextjs-user-card.tsx";

export default async function UserPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id)) {
    notFound();
  }
  const queryClient = makeQueryClient();
  await queryClient.prefetchQuery(
    http.users.get.queryOptions({ input: { params: { id } } })
  );
  const state = await dehydrateQueries(queryClient, registry);
  return (
    <Hydrate state={state}>
      <UserCard id={id} />
    </Hydrate>
  );
}
