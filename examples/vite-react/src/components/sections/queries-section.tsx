import type { User } from "@effect-api-query/contracts";
import { ActionButton } from "@effect-api-query/shared/ui/action-button.tsx";
import { ConditionalUserQuery } from "@effect-api-query/shared/ui/conditional-user-query.tsx";
import { EffectErrorDetails } from "@effect-api-query/shared/ui/effect-error-details.tsx";
import { PagedUserDeleteButton } from "@effect-api-query/shared/ui/paged-user-delete-button.tsx";
import { RpcUserPages } from "@effect-api-query/shared/ui/rpc-user-pages.tsx";
import { StreamHistory } from "@effect-api-query/shared/ui/stream-history.tsx";
import {
  noop,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Component, Suspense, useState } from "react";
import type { ReactNode } from "react";

import type { ViteReactApplication } from "../../lib/application.ts";
import { UserList } from "../users/user-list.tsx";

const PAGE_SIZE = 4;

const streamedDiagnosticsOptions = (
  rpcQuery: ViteReactApplication["rpcQuery"],
  bounded: boolean
) =>
  rpcQuery.diagnostics.stream.streamedOptions({
    maxChunks: bounded ? 2 : "unbounded",
  });

const FeaturedUserUnavailable = () => (
  <p className="text-muted-foreground text-sm">Featured user unavailable.</p>
);

class FeaturedUserBoundary extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  constructor(props: { readonly children: ReactNode }) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? (
      <FeaturedUserUnavailable />
    ) : (
      this.props.children
    );
  }
}

const FeaturedUser = ({
  application,
  user,
}: {
  readonly application: ViteReactApplication;
  readonly user: User;
}) => {
  const featured = useSuspenseQuery(
    application.rpcQuery.users.get.queryOptions({ input: { id: user.id } })
  );

  if (featured.data.revision !== user.revision) {
    return <FeaturedUserUnavailable />;
  }

  return (
    <p className="text-muted-foreground text-sm">
      Featured: {featured.data.name}
    </p>
  );
};

const FeaturedUserPanel = ({
  application,
  users,
  isSynced,
  isFetching,
}: {
  readonly application: ViteReactApplication;
  readonly users: readonly User[] | undefined;
  readonly isSynced: boolean;
  readonly isFetching: boolean;
}) => {
  const featuredUser = isSynced
    ? users?.find((user) => user.id > 0)
    : undefined;

  return featuredUser === undefined ? (
    <p className="text-muted-foreground text-sm">
      {isFetching ? "Loading featured user…" : "No featured user."}
    </p>
  ) : (
    <FeaturedUserBoundary key={featuredUser.revision}>
      <Suspense
        fallback={
          <p className="text-muted-foreground text-sm">
            Loading featured user…
          </p>
        }
      >
        <FeaturedUser application={application} user={featuredUser} />
      </Suspense>
    </FeaturedUserBoundary>
  );
};

const InfiniteUserQueries = ({
  application,
  preview,
}: {
  readonly application: ViteReactApplication;
  readonly preview: readonly User[] | undefined;
}) => {
  const { rpcQuery, userWrites } = application;
  const deleteUser = useMutation(userWrites.rpcDelete());
  const previewIds = new Set(preview?.map((user) => user.id));

  const userPages = useInfiniteQuery(
    rpcQuery.users.page.infiniteOptions({
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
      initialPageParam: 0,
      input: (cursor: number) => ({ cursor, pageSize: PAGE_SIZE }),
    })
  );

  return (
    <div className="border-border border-l-brand-600 bg-brand-950/10 border border-l-2 p-5">
      <RpcUserPages
        heading={
          <h3 className="display-heading text-text-primary text-xl font-bold">
            Infinite query
          </h3>
        }
        description={
          <p className="text-muted-foreground mt-2 text-sm leading-6">
            Each bordered block is one RPC response. Loading more appends the
            next page.
          </p>
        }
        pages={userPages}
        pageSize={PAGE_SIZE}
        renderUserAction={(user) => (
          <PagedUserDeleteButton
            user={user}
            previewIds={previewIds}
            transport="rpc"
            disabled={deleteUser.isPending}
            onDelete={({ id, revision }) => {
              deleteUser.mutate({ id, revision });
            }}
          />
        )}
      />
      <EffectErrorDetails error={deleteUser.error} />
    </div>
  );
};

export const QueriesSection = ({
  application,
}: {
  readonly application: ViteReactApplication;
}) => {
  const { queryClient, rpcQuery } = application;
  const users = useQuery(rpcQuery.users.list.queryOptions());
  const isSynced = users.dataUpdatedAt !== 0;
  const [boundedHistory, setBoundedHistory] = useState(false);

  const diagnostics = useQuery(
    streamedDiagnosticsOptions(rpcQuery, boundedHistory)
  );

  const replayStream = async (bounded: boolean) => {
    setBoundedHistory(bounded);

    await queryClient
      .query(streamedDiagnosticsOptions(rpcQuery, bounded))
      .catch(noop);
  };

  const liveDiagnostic = useQuery(rpcQuery.diagnostics.stream.liveOptions());
  const [cacheMessage, setCacheMessage] = useState<string>();
  const [invalidationMessage, setInvalidationMessage] = useState<string>();

  const reuseCachedUsers = async () => {
    const cached = await queryClient.query({
      ...rpcQuery.users.list.queryOptions(),
      staleTime: Infinity,
    });

    setCacheMessage(`Cached directory: ${String(cached.length)} users`);
  };

  const invalidateUserQueries = async () => {
    await queryClient.invalidateQueries({ queryKey: rpcQuery.users.key() });
    setInvalidationMessage("Directory queries invalidated and refetched");
  };

  return (
    <section className="border-border bg-card shadow-shadow/40 space-y-6 border p-6 shadow-2xl md:col-span-2">
      <div>
        <h2 className="display-heading text-foreground text-3xl font-bold tracking-tight">
          User directory over RPC
        </h2>
        <p className="text-muted-foreground mt-2 max-w-3xl leading-7">
          The ordinary query loads a directory preview. The infinite query loads
          four users per page.
        </p>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <div className="border-border bg-background border p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="display-heading text-text-primary text-xl font-bold">
              Ordinary query
            </h3>
            <span className="border-border-strong bg-muted text-text-tertiary border px-3 py-1 text-sm font-bold">
              {String(users.data?.length ?? 0)} users in one response
            </span>
          </div>
          <p className="text-muted-foreground mt-2 text-sm leading-6">
            The first directory page shares one cache entry.
          </p>
          {users.isPending ? (
            <p className="text-muted-foreground mt-4 text-sm">Loading users…</p>
          ) : null}
          <EffectErrorDetails className="mt-4" error={users.error} />
          <div className="mt-4">
            <UserList
              application={application}
              isSynced={isSynced}
              users={users.data}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <FeaturedUserPanel
              application={application}
              users={users.data}
              isSynced={isSynced}
              isFetching={users.isFetching}
            />
            <ActionButton
              onClick={() => {
                void reuseCachedUsers().catch(noop);
              }}
              variant="secondary"
            >
              Read cached directory
            </ActionButton>
            <ActionButton
              onClick={() => {
                void invalidateUserQueries();
              }}
              variant="secondary"
            >
              Invalidate user queries
            </ActionButton>
          </div>
          {cacheMessage === undefined ? null : (
            <p className="mt-3 text-sm">{cacheMessage}</p>
          )}
          {invalidationMessage === undefined ? null : (
            <p className="mt-3 text-sm">{invalidationMessage}</p>
          )}
        </div>

        <ConditionalUserQuery rpcQuery={rpcQuery} users={users.data ?? []} />

        <InfiniteUserQueries application={application} preview={users.data} />
      </div>

      <div className="border-border border-l-brand-600 bg-brand-950/10 border border-l-2 p-5">
        <h3 className="display-heading text-text-primary text-2xl font-bold">
          Stream history and live state
        </h3>
        <p className="text-muted-foreground mt-2 text-sm leading-6">
          Replay the stream with its full history or only the newest two
          updates. The live query shows the latest state.
        </p>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <StreamHistory
            bounded={boundedHistory}
            error={diagnostics.error}
            isFetching={diagnostics.isFetching}
            onReplay={(bounded) => {
              void replayStream(bounded);
            }}
            updates={diagnostics.data}
          />
          <div className="border-border bg-background border p-5">
            <p className="display-heading text-brand-300 text-sm font-bold">
              Live query: latest only
            </p>
            <p className="display-heading text-foreground mt-5 text-2xl font-black">
              Current state:{" "}
              {liveDiagnostic.data ??
                (liveDiagnostic.isError
                  ? "Unavailable"
                  : "Waiting for an update…")}
            </p>
            <p className="text-text-subtle mt-2 text-sm">
              Earlier states are replaced.
            </p>
            <EffectErrorDetails className="mt-4" error={liveDiagnostic.error} />
          </div>
        </div>
      </div>
    </section>
  );
};
