// @vitest-environment jsdom

import { CommandStatus, SeedUser, User } from "@effect-api-query/contracts";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { makeControlledUserWrites } from "../../../tests/fixtures/optimistic-users.ts";
import {
  startExampleServerFixture,
  startScoped,
} from "../../server/tests/fixtures/example-server.ts";
import { CommandsSection } from "../src/components/sections/commands-section.tsx";
import { HttpSection } from "../src/components/sections/http-section.tsx";
import { QueriesSection } from "../src/components/sections/queries-section.tsx";
import { CreateUserForm } from "../src/components/users/create-user-form.tsx";
import { UserList } from "../src/components/users/user-list.tsx";
import { startViteReactApplication } from "../src/lib/application.ts";
import type { ViteReactApplication } from "../src/lib/application.ts";

const OptimisticUsers = ({
  application,
}: {
  readonly application: ViteReactApplication;
}) => {
  const users = useQuery(
    application.rpcQuery.users.list.queryOptions({ staleTime: Infinity })
  );

  return (
    <>
      <CreateUserForm application={application} />
      <UserList
        application={application}
        isSynced={users.dataUpdatedAt !== 0}
        users={users.data}
      />
    </>
  );
};

describe("optimistic user writes", () => {
  it("shows optimistic creation and removal, then restores a failed deletion beside the created user", async () => {
    const fixture = await Effect.runPromise(makeControlledUserWrites());
    const owned = fixture.application;

    const ada = new User({
      id: 1,
      revision: "user-1",
      name: "Ada",
      locale: "en",
    });

    fixture.seed([ada]);
    owned.queryClient.setQueryData(owned.rpcQuery.users.list.queryKey(), [ada]);
    render(
      <QueryClientProvider client={owned.queryClient}>
        <OptimisticUsers application={owned} />
      </QueryClientProvider>
    );

    try {
      fireEvent.click(screen.getByRole("button", { name: "Delete Ada" }));
      const deletion = await fixture.nextDelete();
      await waitFor(() => {
        expect(screen.queryByText("Ada", { exact: true })).toBeNull();
      });
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Grace" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add user" }));
      const creation = await fixture.nextCreate();
      const pendingGrace = await screen.findByText("Grace", { exact: true });
      expect({
        name: pendingGrace.textContent,
        disabled: screen
          .getByRole("button", { name: "Delete Grace" })
          .hasAttribute("disabled"),
      }).toStrictEqual({ name: "Grace", disabled: true });
      await creation.succeed(
        new User({ id: 2, revision: "user-2", name: "Grace", locale: "en" })
      );
      await expect(screen.findByText("Added Grace")).resolves.toBeDefined();
      await deletion.fail();
      const restoredAda = await screen.findByText("Ada", { exact: true });
      expect({
        restored: restoredAda.textContent,
        created: screen.getByText("Grace", { exact: true }).textContent,
      }).toStrictEqual({ restored: "Ada", created: "Grace" });
      expect(screen.getByRole("alert").textContent).toContain("users.delete");
    } finally {
      cleanup();
      await owned.dispose();
    }
  });
});

describe("featured user", () => {
  it("isolates a missing featured record and renders an empty directory", async () => {
    const { application } = await Effect.runPromise(
      makeControlledUserWrites({
        defaultOptions: { queries: { staleTime: Infinity, retry: false } },
      })
    );

    const list = application.rpcQuery.users.list.queryKey();
    application.queryClient.setQueryData(list, [
      new User({ id: 1, revision: "missing", name: "Missing", locale: "en" }),
    ]);
    render(
      <QueryClientProvider client={application.queryClient}>
        <QueriesSection application={application} />
      </QueryClientProvider>
    );

    try {
      await expect(
        screen.findByText("Featured user unavailable.")
      ).resolves.toBeDefined();
      expect(
        screen.getByRole("heading", { name: "Infinite query" })
      ).toBeDefined();
      application.queryClient.setQueryData(list, []);
      await expect(
        screen.findByText("No featured user.")
      ).resolves.toBeDefined();
      expect(
        screen.getByRole("button", { name: "Invalidate user queries" })
      ).toBeDefined();
    } finally {
      cleanup();
      await application.dispose();
    }
  });
});

describe("HTTP user selection", () => {
  it("keeps the selected replacement when a previous revision's delete settles", async () => {
    await using fixture = await startScoped(startExampleServerFixture());
    const { server, seed, writeToken } = fixture;
    const deleted = Deferred.makeUnsafe<boolean>();
    const release = Deferred.makeUnsafe<boolean>();
    let application: ViteReactApplication | undefined;

    try {
      const owned = await startViteReactApplication({
        rpcUrl: server.rpcUrl,
        fetch: async (input, init) => {
          if (init?.method !== "DELETE") {
            return await fetch(input, init);
          }

          const headers = new Headers(init.headers);
          headers.set("authorization", `Bearer ${writeToken}`);
          const response = await fetch(input, { ...init, headers });
          Deferred.doneUnsafe(deleted, Effect.succeed(response.ok));
          await Effect.runPromise(Deferred.await(release));

          return response;
        },
      });

      application = owned;

      const [previous] = await Effect.runPromise(
        seed({ users: [new SeedUser({ name: "Ada" })] })
      );

      if (previous === undefined) {
        throw new Error("Expected a seeded user");
      }

      render(
        <QueryClientProvider client={owned.queryClient}>
          <HttpSection application={owned} />
        </QueryClientProvider>
      );
      await screen.findByRole("option", { name: "HTTP user 1: Ada" });
      const selection = screen.getByLabelText("HTTP user details");
      fireEvent.change(selection, { target: { value: previous.revision } });
      await screen.findByText("HTTP selected: Ada, locale fr");

      fireEvent.click(screen.getByRole("button", { name: "Delete HTTP Ada" }));
      await expect(
        Effect.runPromise(
          Deferred.await(deleted).pipe(Effect.timeout("3 seconds"))
        )
      ).resolves.toBe(true);

      const [replacement] = await Effect.runPromise(
        seed({ users: [new SeedUser({ name: "Grace" })] })
      );

      if (replacement === undefined) {
        throw new Error("Expected a replacement user");
      }

      fireEvent.click(
        screen.getByRole("button", { name: "Invalidate HTTP user queries" })
      );
      await screen.findByRole("option", { name: "HTTP user 1: Grace" });
      fireEvent.change(selection, { target: { value: replacement.revision } });
      await screen.findByText("HTTP selected: Grace, locale fr");

      Deferred.doneUnsafe(release, Effect.succeed(true));
      await screen.findByText("HTTP delete result: undefined");
      expect(screen.getByText("HTTP selected: Grace, locale fr")).toBeDefined();
    } finally {
      Deferred.doneUnsafe(release, Effect.succeed(true));
      cleanup();
      await application?.dispose();
    }
  });
});

const completedCommandStatus = (operationId: string) =>
  new CommandStatus({
    operationId,
    state: "completed",
    completedSteps: 40,
    totalSteps: 40,
  });

describe("cancellable command status", () => {
  it.each(["success", "error"] as const)(
    "reconciles a delayed reservation after a Start mutation settles as %s",
    async (mutationStatus) => {
      const finishStart = Deferred.makeUnsafe<boolean>();
      const deliverReservation = Deferred.makeUnsafe<null>();
      let statusReads = 0;

      const { application } = await Effect.runPromise(
        makeControlledUserWrites(undefined, {
          start: ({ operationId }) =>
            Deferred.await(finishStart).pipe(
              Effect.flatMap(() =>
                mutationStatus === "success"
                  ? Effect.succeed(completedCommandStatus(operationId))
                  : Effect.die(new Error("Start response was lost"))
              )
            ),
          status: ({ operationId }) =>
            Effect.suspend(() => {
              statusReads += 1;

              if (statusReads === 2) {
                return Deferred.await(deliverReservation);
              }

              return Effect.succeed(
                statusReads === 1 ? null : completedCommandStatus(operationId)
              );
            }),
        })
      );

      try {
        render(
          <QueryClientProvider client={application.queryClient}>
            <CommandsSection application={application} />
          </QueryClientProvider>
        );

        const command = within(
          screen.getByRole("region", { name: "Command 1" })
        );

        fireEvent.click(command.getByRole("button", { name: "Start command" }));
        await waitFor(() => {
          expect(statusReads).toBe(2);
        });

        await Effect.runPromise(Deferred.succeed(finishStart, true));
        await waitFor(() => {
          const query = application.queryClient.getQueryCache().find({
            queryKey: application.rpcQuery.commands.status.key(),
            exact: false,
          });

          expect(query?.state.isInvalidated).toBe(true);
        });
        await Effect.runPromise(Deferred.succeed(deliverReservation, null));

        await expect(
          command.findByText(`Start mutation: ${mutationStatus}`)
        ).resolves.toBeDefined();
        await expect(
          command.findByText("Server state: completed")
        ).resolves.toBeDefined();
      } finally {
        await Effect.runPromise(Deferred.succeed(finishStart, true));
        await Effect.runPromise(Deferred.succeed(deliverReservation, null));
        cleanup();
        await application.dispose();
      }
    }
  );
});
