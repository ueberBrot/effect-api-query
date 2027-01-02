// @vitest-environment jsdom

import { CommandStatus } from "@effect-api-query/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import {
  completedCommand,
  makeControlledUserWrites,
} from "../../../tests/fixtures/optimistic-users.ts";
import type { CommandHandlers } from "../../../tests/fixtures/optimistic-users.ts";
import { CommandsSection } from "../src/components/sections/commands-section.tsx";

const fakePollingTimers = () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
};

const expectPollingStopped = (queryClient: QueryClient) => {
  vi.advanceTimersByTime(1000);
  expect(queryClient.isFetching()).toBe(0);
};

const startCommand = async (
  handlers: CommandHandlers,
  expected?: "success" | "error"
) => {
  const { application } = await Effect.runPromise(
    makeControlledUserWrites(undefined, handlers)
  );

  onTestFinished(async () => {
    await application.dispose();
  });

  const view = render(
    <QueryClientProvider client={application.queryClient}>
      <CommandsSection application={application} />
    </QueryClientProvider>
  );

  const section = within(view.getByRole("region", { name: "Command 1" }));

  const startButton = () =>
    section.getByRole("button", { name: "Start command" });

  fireEvent.click(startButton());

  if (expected !== undefined) {
    await section.findByText(`Start mutation: ${expected}`);
  }

  const status = () =>
    application.queryClient.getQueryCache().find({
      queryKey: application.rpcQuery.commands.status.key(),
      exact: false,
    })?.state;

  return { application, section, startButton, status };
};

describe("Cancellable command recovery", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("stops polling a rejected command and retries with its original operation ID", async () => {
    fakePollingTimers();
    const starts: string[] = [];
    let command: CommandStatus | null = null;

    const { application, section, startButton } = await startCommand(
      {
        start: ({ operationId, steps }) => {
          starts.push(operationId);

          if (starts.length === 1) {
            return Effect.interrupt;
          }

          command = completedCommand(operationId, steps);

          return Effect.succeed(command);
        },
        status: () => Effect.succeed(command),
      },
      "error"
    );

    await waitFor(() => {
      expect(startButton().hasAttribute("disabled")).toBe(false);
      expect(
        application.queryClient.getQueryState(
          application.rpcQuery.commands.status.queryKey({
            input: { operationId: starts[0] ?? "" },
          })
        )
      ).toMatchObject({ status: "success", data: null, fetchStatus: "idle" });
    });
    expectPollingStopped(application.queryClient);
    fireEvent.click(startButton());
    await section.findByText("Server state: completed");
    expect(starts).toHaveLength(2);
    expect(starts[1]).toBe(starts[0]);
  });

  it("continues reconciling accepted work after the start response fails", async () => {
    let command: CommandStatus | null = null;
    let reads = 0;
    let failedReads = 0;

    const { section, startButton } = await startCommand(
      {
        start: ({ operationId, steps }) => {
          command = new CommandStatus({
            operationId,
            state: "running",
            completedSteps: 1,
            totalSteps: steps,
          });

          return Effect.interrupt;
        },
        status: () => {
          if (command !== null && failedReads === 0) {
            failedReads += 1;

            return Effect.interrupt;
          }

          reads += 1;

          if (command !== null && reads >= 3) {
            command = completedCommand(command.operationId, command.totalSteps);
          }

          return Effect.succeed(command);
        },
      },
      "error"
    );

    await section.findByText("Server state: completed");
    expect(startButton().hasAttribute("disabled")).toBe(true);
  });

  it("reads the status again when a missing command is started again", async () => {
    let reservations = 0;
    let command: CommandStatus | null = null;

    const { section, startButton, status } = await startCommand(
      {
        reserve: () =>
          Effect.sync(() => {
            reservations += 1;
          }),
        start: ({ operationId, steps }) => {
          if (reservations === 1) {
            return Effect.interrupt;
          }

          command = completedCommand(operationId, steps);

          return Effect.succeed(command);
        },
        status: () =>
          reservations === 1
            ? Effect.fail("operation-not-found")
            : Effect.succeed(command),
      },
      "error"
    );

    await waitFor(() => {
      expect(status()?.status).toBe("error");
    });

    fireEvent.click(startButton());
    await section.findByText("Server state: completed");
    expect(section.queryByRole("alert")).toBeNull();
  });

  it("stops polling a command missing from the renewed session", async () => {
    fakePollingTimers();

    const { application, section } = await startCommand(
      { status: () => Effect.fail("operation-not-found") },
      "success"
    );

    const alert = await section.findByRole("alert");
    expect(alert.textContent).toContain("commands.status");
    expectPollingStopped(application.queryClient);
  });

  it.each(["success", "error"] as const)(
    "reconciles a delayed reservation after a Start mutation settles as %s",
    async (mutationStatus) => {
      const finishStart = Deferred.makeUnsafe<boolean>();
      const deliverReservation = Deferred.makeUnsafe<null>();
      let statusReads = 0;

      const { section, status } = await startCommand({
        start: ({ operationId }) =>
          Deferred.await(finishStart).pipe(
            Effect.flatMap(() =>
              mutationStatus === "success"
                ? Effect.succeed(completedCommand(operationId, 40))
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
              statusReads === 1 ? null : completedCommand(operationId, 40)
            );
          }),
      });

      try {
        await waitFor(() => {
          expect(statusReads).toBe(2);
        });

        await Effect.runPromise(Deferred.succeed(finishStart, true));
        await waitFor(() => {
          expect(status()?.isInvalidated).toBe(true);
        });
        await Effect.runPromise(Deferred.succeed(deliverReservation, null));

        await section.findByText(`Start mutation: ${mutationStatus}`);
        await section.findByText("Server state: completed");
      } finally {
        await Effect.runPromise(Deferred.succeed(finishStart, true));
        await Effect.runPromise(Deferred.succeed(deliverReservation, null));
      }
    }
  );
});
