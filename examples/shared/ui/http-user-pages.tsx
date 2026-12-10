import type { User, UserPage } from "@effect-api-query/contracts";
import type { InfiniteData } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ActionButton } from "./action-button.tsx";
import { EffectErrorDetails } from "./effect-error-details.tsx";
import { PagedUserDeleteButton } from "./paged-user-delete-button.tsx";

export interface HttpUserPagesQuery {
  readonly data: InfiniteData<UserPage, number> | undefined;
  readonly error: unknown;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly fetchNextPage: () => void;
}

export const HttpUserPages = ({
  heading,
  pages,
  previewIds,
  deleting,
  deleteError,
  onDelete,
}: {
  readonly heading: ReactNode;
  readonly pages: HttpUserPagesQuery;
  readonly previewIds: ReadonlySet<number>;
  readonly deleting: boolean;
  readonly deleteError: unknown;
  readonly onDelete: (user: User) => void;
}) => {
  const loaded =
    pages.data?.pages.reduce((count, page) => count + page.users.length, 0) ??
    0;

  return (
    <div className="border-border bg-background space-y-4 border p-5">
      {heading}
      <p>
        HTTP: {String(loaded)} of {String(pages.data?.pages[0]?.total ?? 0)}{" "}
        loaded
      </p>
      <ol className="grid gap-3">
        {pages.data?.pages.map((page, index) => (
          <li
            key={pages.data?.pageParams[index]}
            className="border-border-strong border p-3"
          >
            <p>
              HTTP page {String(index + 1)}: {String(page.users.length)} users
            </p>
            <ul className="text-muted-foreground grid gap-1 text-sm">
              {page.users.map((user) => (
                <li
                  className="flex items-center justify-between gap-3"
                  key={user.id}
                >
                  <span>
                    User {user.id}: {user.name}
                  </span>
                  <PagedUserDeleteButton
                    user={user}
                    previewIds={previewIds}
                    transport="http"
                    disabled={deleting}
                    onDelete={onDelete}
                  />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      <ActionButton
        disabled={!pages.hasNextPage || pages.isFetchingNextPage}
        onClick={() => {
          pages.fetchNextPage();
        }}
        type="button"
      >
        Load next HTTP page
      </ActionButton>
      <EffectErrorDetails error={pages.error ?? deleteError} />
    </div>
  );
};
