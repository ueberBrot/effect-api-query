import { ActionButton } from "@effect-api-query/shared/ui/action-button.tsx";
import { CreateUserForm } from "@effect-api-query/shared/ui/create-user-form.tsx";
import { EffectErrorDetails } from "@effect-api-query/shared/ui/effect-error-details.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { identity } from "effect/Function";

import type { ViteReactApplication } from "../../lib/application.ts";

export const MutationsSection = ({
  application,
}: {
  readonly application: ViteReactApplication;
}) => {
  const { rpcQuery, userWrites } = application;
  const createUser = useMutation(userWrites.rpcCreate());

  const voidQuery = useQuery(
    rpcQuery.diagnostics.ping.queryOptions({
      enabled: false,
    })
  );

  return (
    <section className="border-border bg-card shadow-shadow/40 space-y-4 border p-6 shadow-2xl">
      <h2 className="display-heading text-foreground text-2xl font-bold">
        Mutations and invalidation
      </h2>
      <CreateUserForm
        adapter="RPC"
        createUser={createUser}
        toVariables={identity}
      />
      <div className="flex flex-wrap gap-3">
        <ActionButton
          onClick={() => {
            void voidQuery.refetch();
          }}
          variant="secondary"
        >
          Run void query
        </ActionButton>
      </div>
      {voidQuery.isSuccess ? (
        <p className="text-sm">Void query result: {String(voidQuery.data)}</p>
      ) : null}
      <EffectErrorDetails error={voidQuery.error} />
    </section>
  );
};
