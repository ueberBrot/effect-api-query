import { directoryLimits, User } from "@effect-api-query/contracts";
import type { QueryKey } from "@tanstack/react-query";
import type { QueryOwner } from "@ueberbrot/effect-api-query/advanced";
import * as Schema from "effect/Schema";

const OwnerIdentity = Schema.Struct({
  tenantId: Schema.NonEmptyString,
  userId: Schema.NonEmptyString,
  sessionGeneration: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  permissionGeneration: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

export type ApplicationOwnerIdentity = typeof OwnerIdentity.Type;

export type DirectoryStorage = Pick<
  Storage,
  "getItem" | "removeItem" | "setItem"
>;

const Directory = Schema.Array(
  Schema.Struct({
    id: User.fields.id,
    revision: User.fields.revision,
    name: User.fields.name,
    locale: User.fields.locale,
  })
);

const PersistedDirectory = Schema.fromJsonString(
  Schema.Struct({
    identity: OwnerIdentity,
    schemaVersion: Schema.Literal(2),
    keyVersion: Schema.Literal(1),
    directories: Schema.Array(
      Schema.Struct({
        adapter: Schema.Literals(["rpc", "http"]),
        data: Directory,
      })
    ),
  })
);

export const captureOwnerIdentity = (
  identity: ApplicationOwnerIdentity
): ApplicationOwnerIdentity =>
  Object.freeze(Schema.decodeSync(OwnerIdentity)(identity));

export const ownerKeyPrefix = ({
  tenantId,
  userId,
  sessionGeneration,
  permissionGeneration,
}: ApplicationOwnerIdentity) =>
  [
    "vite-react",
    tenantId,
    userId,
    sessionGeneration,
    permissionGeneration,
  ] as const;

export const makeOwnerCache = ({
  identity,
  directoryKeys,
  storage,
  lifecycle,
}: {
  readonly identity: ApplicationOwnerIdentity;
  readonly directoryKeys: Readonly<Record<"rpc" | "http", QueryKey>>;
  readonly storage?: DirectoryStorage | undefined;
  readonly lifecycle: Pick<QueryOwner<unknown>, "queryClient" | "dispose">;
}) => {
  const { queryClient } = lifecycle;
  const ownerKey = JSON.stringify(ownerKeyPrefix(identity));
  const storageKey = `effect-api-query:directory:${ownerKey}`;
  let active = true;
  let retirement: Promise<void> | undefined;

  const saveDirectory = () => {
    if (storage === undefined) {
      return;
    }

    if (queryClient.isMutating() > 0) {
      storage.removeItem(storageKey);

      return;
    }

    const directories = (["rpc", "http"] as const).flatMap((adapter) => {
      const data = queryClient.getQueryData(directoryKeys[adapter]);

      return data === undefined
        ? []
        : [{ adapter, data: Schema.decodeUnknownSync(Directory)(data) }];
    });

    storage.setItem(
      storageKey,
      JSON.stringify({
        identity,
        schemaVersion: 2,
        keyVersion: 1,
        directories,
      })
    );
  };

  const persistDirectory = () => {
    if (active) {
      saveDirectory();
    }
  };

  const restoreDirectory = () => {
    if (!active || storage === undefined) {
      return false;
    }

    const json = storage.getItem(storageKey);

    if (json === null) {
      return false;
    }

    try {
      const snapshot = Schema.decodeSync(PersistedDirectory)(json);

      if (JSON.stringify(ownerKeyPrefix(snapshot.identity)) !== ownerKey) {
        storage.removeItem(storageKey);

        return false;
      }

      for (const { adapter, data } of snapshot.directories) {
        queryClient.setQueryData(
          directoryKeys[adapter],
          data.slice(0, directoryLimits.previewSize),
          { updatedAt: 0 }
        );
      }

      return true;
    } catch {
      storage.removeItem(storageKey);

      return false;
    }
  };

  const retire = async ({
    discardPersistence = true,
  }: { readonly discardPersistence?: boolean } = {}) => {
    active = false;

    if (retirement !== undefined) {
      if (discardPersistence) {
        storage?.removeItem(storageKey);
      }

      await retirement;

      return;
    }

    retirement = (async () => {
      try {
        if (discardPersistence) {
          storage?.removeItem(storageKey);
        } else {
          saveDirectory();
        }
      } finally {
        await lifecycle.dispose();
      }
    })();
    await retirement;
  };

  return {
    isActive: () => active,
    persistDirectory,
    restoreDirectory,
    retire,
  };
};
