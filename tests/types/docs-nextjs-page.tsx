// fallow-ignore-file unused-export
import { dehydrateQueries } from "@ueberbrot/effect-api-query";

import { http, makeQueryClient, registry } from "./docs-nextjs-api.ts";
import { HydrateQueries } from "./docs-nextjs-providers.tsx";
import { UserCard } from "./docs-nextjs-user-card.tsx";

export default async function UserPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const id = Number((await params).id);
  const queryClient = makeQueryClient();
  await queryClient.prefetchQuery(
    http.users.get.queryOptions({ input: { params: { id } } })
  );
  const state = await dehydrateQueries(queryClient, registry);
  return (
    <HydrateQueries state={state}>
      <UserCard id={id} />
    </HydrateQueries>
  );
}
