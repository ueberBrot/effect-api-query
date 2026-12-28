import type { User, UserPage } from "@effect-api-query/contracts";
import type { InfiniteData } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ActionButton } from "./action-button.tsx";
import { EffectErrorDetails } from "./effect-error-details.tsx";

export interface UserPagesQuery {
  readonly data: InfiniteData<UserPage, number> | undefined;
  readonly error: unknown;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly fetchNextPage: () => void;
}

export const UserPages = ({
  heading,
  description,
  pages,
  pageSize,
  transport = "rpc",
  renderUserAction,
}: {
  readonly heading: ReactNode;
  readonly description?: ReactNode;
  readonly pages: UserPagesQuery;
  readonly pageSize: number;
  readonly transport?: "http" | "rpc";
  readonly renderUserAction?: (user: User) => ReactNode;
}) => {
  const loaded =
    pages.data?.pages.reduce((count, page) => count + page.users.length, 0) ??
    0;

  const total = pages.data?.pages[0]?.total ?? 0;
  const pageCount = pages.data?.pages.length ?? 0;
  const isHttp = transport === "http";

  let nextPageLabel = "All users loaded";

  if (isHttp) {
    nextPageLabel = "Load next HTTP page";
  } else if (pages.data === undefined) {
    nextPageLabel = pages.error === null ? "Loading users…" : "No users loaded";
  } else if (pages.isFetchingNextPage) {
    nextPageLabel = "Loading next page…";
  } else if (pages.hasNextPage) {
    const nextPageSize = Math.min(pageSize, Math.max(0, total - loaded));
    nextPageLabel = `Load next ${String(nextPageSize)} users`;
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <span className="border-brand-800 bg-brand-950/80 text-brand-200 border px-3 py-1 text-sm font-bold">
          {isHttp ? "HTTP: " : ""}
          {String(loaded)} of {String(total)} loaded
        </span>
      </div>
      {description}
      <ol className="mt-4 grid gap-3 p-0">
        {pages.data?.pages.map((page, pageIndex) => (
          <li
            className="border-border bg-background list-none border p-4"
            key={pages.data?.pageParams[pageIndex]}
          >
            <p className="display-heading text-brand-300 text-sm font-bold">
              {isHttp ? "HTTP page" : "Page"} {String(pageIndex + 1)}:{" "}
              {String(page.users.length)} users
            </p>
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {page.users.map((user, userIndex) => (
                <li
                  className="border-brand-800 bg-muted/80 text-text-secondary border-l-2 px-3 py-2 text-sm"
                  key={user.id}
                >
                  <strong>{`#${String(pageIndex * pageSize + userIndex + 1)} ${user.name}`}</strong>
                  {renderUserAction?.(user)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <ActionButton
          disabled={!pages.hasNextPage || pages.isFetchingNextPage}
          onClick={() => {
            pages.fetchNextPage();
          }}
        >
          {nextPageLabel}
        </ActionButton>
        <span className="text-muted-foreground text-sm font-medium">
          {String(pageCount)} {pageCount === 1 ? "page" : "pages"} in the cache
        </span>
      </div>
      <EffectErrorDetails className="mt-4" error={pages.error} />
    </>
  );
};
